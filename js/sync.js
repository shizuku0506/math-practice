// 비공개 GitHub 저장소와 기록을 합친다(SPEC §8). 화면이 없고, 네트워크를 쓰는 유일한 파일이다.
// 토큰은 이 파일의 변수, Authorization 헤더, 봉인된 vault에만 있다. 상태, 저장소, 오류에는 넣지 않는다.
import { canonical, CHARACTER_IDS, isRecord, MAX_SETS, pathOf } from './store.js';

export const DATA_REPO = 'math-practice-data';

const API = 'https://api.github.com';
const API_VERSION = '2026-03-10';
const LOCK = 'mp1:sync';
const TIMEOUT = 30_000;
const WRITE_GAP = 1000;
const SAVE_EVERY = 20; // 받은 파일 이만큼마다 확인한 목록을 저장한다
const MAX_BYTES = 16 * 1024; // 열 문제 기록은 1KB 안팎이다
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const TOKEN = /^github_pat_\w+$/;
const FILE = new RegExp(`^sets/(${CHARACTER_IDS.join('|')})/\\d{4}-\\d{2}/[0-9a-f-]{36}\\.json$`);
const FOLDER = /^sets(\/[^/]+){0,2}$/;
const BAD = '!'; // 확인한 목록에서 격리한 파일의 SHA 앞에 붙인다

export function ownerFrom(hostname) {
  return /^([a-z0-9-]+)\.github\.io$/i.exec(hostname)?.[1] ?? null;
}

// ── 자동 연결용 토큰 봉인 ──

export function createVault({ indexedDB, crypto }) {
  const STORE = 'sealed';
  const settled = (request) =>
    new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

  async function withStore(mode, use) {
    const opening = indexedDB.open('mp1-vault', 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    const db = await settled(opening);
    try {
      const tx = db.transaction(STORE, mode);
      const finished = new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      const [result] = await Promise.all([settled(use(tx.objectStore(STORE))), finished]);
      return result;
    } finally {
      db.close();
    }
  }

  return {
    available: Boolean(indexedDB && crypto?.subtle),

    // 키도 저장할 때마다 새로 만들어 암호문과 한 번에 바꾼다. 탭 둘이 함께 저장해도 짝이 어긋나지 않는다.
    async save(token) {
      try {
        const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token));
        await withStore('readwrite', (sealed) => sealed.put({ key, iv, data }, 'token'));
        return true;
      } catch {
        return false;
      }
    },

    async load() {
      try {
        const { key, iv, data } = await withStore('readonly', (sealed) => sealed.get('token'));
        return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data));
      } catch {
        return null;
      }
    },

    async clear() {
      try {
        await withStore('readwrite', (sealed) => sealed.clear());
        return true;
      } catch {
        return false;
      }
    },
  };
}

// ── 동기화 ──

// 실행을 멈추는 이유. 원래 오류에는 요청 정보가 있을 수 있어 넘기지 않는다.
class Halt {
  constructor(code, status = 0) {
    this.code = code;
    this.status = status;
  }
}

function encode(record) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(record))));
}

// 올바른 기록이 아니거나 경로와 맞지 않으면 null
function decode(content, path) {
  try {
    const bytes = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
    const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return isRecord(record) && pathOf(record) === path ? record : null;
  } catch {
    return null;
  }
}

const monthOf = (path) => path.split('/')[2];
const isBad = (mark) => String(mark).startsWith(BAD);
const countBad = (seen) => Object.values(seen).filter(isBad).length;

export function createSync({ store, vault, owner, fetch, wall, sleep, locks, online, onChange }) {
  const saved = store.syncState();
  let session = null; // 연결된 토큰 { token, remembered, cut, dead, controller }
  let candidate = null; // 아직 확인 중인 토큰
  let code = saved.code ?? 'ok';
  let halted = saved.code === 'access';
  let waitUntil = 0;
  let rejected = countBad(store.remoteShas());
  let looping = null;
  let again = false;

  const save = (change) => store.saveSyncState({ ...store.syncState(), ...change });
  const notify = () => queueMicrotask(() => onChange?.(state()));

  // cut은 연결을 해제한 횟수다. 다른 탭에서 해제하면 값이 달라진다.
  const open = (token, remembered = false) => ({ token, remembered, cut: store.syncState().cut, dead: false });
  const kill = (s) => {
    if (!s) return;
    s.dead = true;
    s.controller?.abort();
  };

  // 응답을 기다린 뒤에는 반드시 확인한다. 끊긴 연결의 늦은 응답은 버린다.
  function check(s) {
    refresh();
    if (s.dead) throw new Halt('off');
  }

  // 기기 시계가 크게 틀렸던 적이 있어도 하루 넘게 막지 않는다.
  function limitUntil() {
    const until = Math.max(waitUntil, Number(store.syncState().waitUntil) || 0);
    return until > wall() && until <= wall() + DAY ? until : 0;
  }

  function noteLimit(headers, spent) {
    const after = Number(headers.get('retry-after')) * 1000;
    const reset = Number(headers.get('x-ratelimit-reset')) * 1000 - wall();
    const wait = after || (spent ? Math.min(Math.max(reset || 0, MINUTE), HOUR) : MINUTE);
    waitUntil = wall() + Math.min(wait, DAY);
    save({ waitUntil });
  }

  // ── 요청 ──

  // 실패는 모두 Halt로 바꾼다. missing이면 404를 null로 돌려준다.
  async function call(s, path, { method = 'GET', body, missing = false } = {}) {
    check(s);
    if (limitUntil()) throw new Halt('limited');
    if (!online()) throw new Halt('offline');
    const controller = new AbortController();
    s.controller = controller;
    const timer = setTimeout(() => controller.abort(), TIMEOUT);
    let response;
    let data;
    try {
      response = await fetch(`${API}/repos/${owner}/${DATA_REPO}${path}`, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${s.token}`,
          'X-GitHub-Api-Version': API_VERSION,
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
      data = await response.json().catch(() => null);
    } catch {
      check(s);
      throw new Halt('offline');
    } finally {
      clearTimeout(timer);
    }
    check(s);

    const { status, headers, type } = response;
    const spent = headers.get('x-ratelimit-remaining') === '0';
    const limited =
      status === 429 || (status === 403 && (spent || headers.has('retry-after') || /rate limit|abuse/i.test(data?.message)));
    if (limited || spent) noteLimit(headers, spent);
    if (limited) throw new Halt('limited', status);
    if (type === 'opaqueredirect' || (status >= 300 && status < 400)) throw new Halt('target', status);
    if (response.ok && data) return { status, data };
    if (status === 404 && missing) return null;
    throw new Halt({ 401: 'auth', 403: 'access', 404: 'access' }[status] ?? 'offline', status);
  }

  // 기록을 보내도 되는 저장소인지 확인하고 기본 브랜치 이름을 돌려준다.
  async function inspect(s) {
    const { data } = await call(s, '');
    if (String(data.full_name).toLowerCase() !== `${owner}/${DATA_REPO}`.toLowerCase()) throw new Halt('target');
    if (data.private !== true) throw new Halt('public');
    if (!data.default_branch) throw new Halt('empty');
    return data.default_branch;
  }

  async function tree(s, ref, query = '') {
    try {
      const { data } = await call(s, `/git/trees/${encodeURIComponent(ref)}${query}`);
      if (!Array.isArray(data.tree)) throw new Halt('offline');
      return data;
    } catch (error) {
      // 빈 저장소도 기본 브랜치 이름은 알려 주지만 Git 자료를 읽으면 409다.
      throw error.status === 409 ? new Halt('empty', 409) : error;
    }
  }

  // 기본 브랜치의 기록 파일. 경로 → { sha, size }
  async function list(s, branch) {
    const files = new Map();
    async function walk(ref, prefix) {
      const whole = await tree(s, ref, '?recursive=1');
      const { tree: entries } = whole.truncated ? await tree(s, ref) : whole;
      for (const entry of entries) {
        const path = prefix + entry.path;
        if (entry.type === 'blob' && FILE.test(path)) files.set(path, entry);
        if (whole.truncated && entry.type === 'tree' && FOLDER.test(path)) await walk(entry.sha, `${path}/`);
      }
    }
    await walk(branch, '');
    return files;
  }

  // ── 보내기 ──

  // 새 파일만 만든다. 만든 것이 확인되면 blob SHA, 결과를 알 수 없으면 null
  async function create(s, path, record) {
    const body = { message: 'Add practice record', content: encode(record) };
    const { status, data } = await call(s, `/contents/${path}`, { method: 'PUT', body });
    return status === 201 ? (data.content?.sha ?? null) : null;
  }

  // 원격에 이미 있는 파일과 비교한다. 파일이 없으면 false
  async function compare(s, path, record, seen) {
    const file = await call(s, `/contents/${path}`, { missing: true });
    if (!file) return false;
    const remote = decode(file.data.content, path);
    if (remote && canonical(remote) === canonical(record)) store.markSynced(record.id);
    else store.markConflict(record.id, remote);
    if (remote) seen[path] = file.data.sha;
    return true;
  }

  // 모두 확인되면 true. 실행 중에 새로 생긴 기록도 이어서 보낸다.
  async function send(s, files, seen, tried) {
    let done = true;
    for (;;) {
      const record = store.pending().find((r) => !tried.has(r.id));
      if (!record) return done;
      tried.add(record.id);
      const path = pathOf(record);
      let created = null;
      let failure = null;
      if (!files.has(path)) {
        try {
          created = await create(s, path, record);
          if (created) {
            store.markSynced(record.id);
            seen[path] = created;
          }
        } catch (error) {
          failure = error;
        }
        await sleep(WRITE_GAP); // 실패했거나 연결이 끊겨도 다음 쓰기까지 간격을 지킨다
        if (failure && failure.code !== 'offline') throw failure;
        if (created) continue;
      }
      // 응답을 잃었거나 이미 있는 파일이다. 같은 경로를 읽어 확인한다.
      if (await compare(s, path, record, seen)) continue;
      done = false;
      if (failure && ![409, 422].includes(failure.status)) throw failure;
    }
  }

  // ── 받기 ──

  // 다 받으면 true, 기기에 공간이 없어 멈추면 false
  async function receive(s, files, seen) {
    for (const [path, mark] of Object.entries(seen)) {
      if (isBad(mark) && mark !== BAD + files.get(path)?.sha) delete seen[path]; // 원격에서 고쳤거나 지웠다
    }
    const sorted = [...files]
      .filter(([path, { sha }]) => seen[path] !== BAD + sha)
      .sort(([x], [y]) => monthOf(y).localeCompare(monthOf(x)));
    // 보관 한도 밖의 옛 달은 받아도 바로 정리되므로 받지 않는다.
    const oldest = sorted.length > MAX_SETS ? monthOf(sorted[MAX_SETS - 1][0]) : '';
    const wanted = sorted.filter(([path, { sha }]) => seen[path] !== sha && monthOf(path) >= oldest);
    let count = 0;
    for (const [path, { sha, size }] of wanted) {
      let record = null;
      if (!(size > MAX_BYTES)) {
        const file = await call(s, `/git/blobs/${sha}`, { missing: true });
        if (typeof file?.data.content !== 'string') continue; // 내용을 받지 못했다. 다음 실행 때 다시 받는다.
        record = decode(file.data.content, path);
      }
      if (record && store.mergeRemote(record) === 'full') return false;
      seen[path] = record ? sha : BAD + sha;
      if (++count % SAVE_EVERY === 0) store.saveRemoteShas(seen);
    }
    return true;
  }

  // ── 실행 ──

  async function once(s) {
    const seen = store.remoteShas();
    const tried = new Set();
    let result;
    try {
      const files = await list(s, await inspect(s));
      const sent = await send(s, files, seen, tried);
      const received = await receive(s, files, seen);
      result = !received ? 'storage' : sent ? 'ok' : 'offline';
      if (store.pending().some((r) => !tried.has(r.id))) again = true; // 받는 동안 생긴 기록
    } catch (error) {
      result = error instanceof Halt ? error.code : 'offline';
    }
    refresh();
    if (s.dead) return;
    store.saveRemoteShas(seen);
    store.trim();
    rejected = countBad(seen);
    code = result;
    halted = result === 'access';
    if (result === 'auth') await expire(s);
    else save({ code });
  }

  // 401. 다른 탭이 새 토큰으로 바꿔 봉인했다면 그것은 지우지 않는다.
  async function expire(s) {
    kill(s);
    session = null;
    const sealed = await vault.load();
    if (sealed !== null && sealed !== s.token) return;
    save({ code: 'auth' });
    await vault.clear();
  }

  // 이 탭에서는 loop 하나만 돌고, 다른 탭과는 잠금으로 겹치지 않게 한다.
  const exclusive = (work) => (locks ? locks.request(LOCK, work) : work());
  const ready = () => session !== null && candidate === null && !halted;

  async function loop() {
    notify();
    while (again && ready()) {
      again = false;
      try {
        await exclusive(() => (ready() ? once(session) : undefined));
      } catch {
        code = 'offline';
      }
    }
  }

  function run() {
    again = true;
    if (!ready()) return Promise.resolve(); // 확인 중이면 connect가 끝나고 부른다
    looping ??= loop().finally(() => {
      looping = null;
      notify();
      return again && ready() ? run() : undefined;
    });
    return looping;
  }

  function recheck() {
    halted = false;
    return run();
  }

  async function start() {
    if (!owner) return;
    // 해제하거나 만료된 뒤에 지우지 못한 토큰이 남았을 수 있다.
    if (['off', 'auth'].includes(store.syncState().code)) {
      await vault.clear();
      return;
    }
    const c = (candidate = open(null, true));
    const token = await vault.load();
    if (c.dead) return;
    candidate = null;
    if (token === null) return;
    c.token = token;
    session = c;
    notify();
    await run();
  }

  // 새 토큰은 확인이 끝나야 쓴다. 실패하면 버리고 원래 연결을 이어 간다.
  async function connect(input, remember = false) {
    if (!owner) return 'no-owner';
    const token = String(input ?? '').trim();
    if (!TOKEN.test(token)) return 'format';
    kill(candidate);
    const c = (candidate = open(token));
    if (session) {
      kill(session); // 진행 중이던 실행만 멈춘다
      session = { ...session, dead: false, controller: null };
    }
    notify();
    let result = 'ok';
    try {
      await tree(c, await inspect(c));
      c.remembered = Boolean(remember) && (await vault.save(token));
      if (!c.remembered) await vault.clear();
      check(c);
      session = c;
      halted = false;
      code = 'ok';
      save({ code });
    } catch (error) {
      result = error instanceof Halt ? error.code : 'offline';
      if (c.remembered) await vault.clear(); // 봉인하는 사이에 연결을 해제했다
    }
    if (candidate === c) candidate = null;
    notify();
    if (session) run();
    return result;
  }

  async function disconnect() {
    kill(candidate);
    kill(session);
    candidate = session = null;
    code = 'off';
    save({ code, cut: (store.syncState().cut ?? 0) + 1 });
    notify();
    await vault.clear();
  }

  function refresh() {
    const { cut } = store.syncState();
    for (const s of [candidate, session]) if (s && s.cut !== cut) kill(s);
    if (candidate?.dead) candidate = null;
    if (!session?.dead) return;
    session = null;
    code = 'off';
    notify();
  }

  function state() {
    let shown = code;
    if (!owner) shown = 'no-owner';
    else if (!session && code !== 'auth') shown = 'off';
    return {
      code: shown,
      connected: session !== null,
      remembered: session !== null && session.remembered,
      running: looping !== null || candidate !== null,
      waitUntil: limitUntil(),
      rejected,
    };
  }

  return { start, connect, run, recheck, disconnect, refresh, state };
}
