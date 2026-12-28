import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { createStore, MAX_SETS, pathOf } from '../js/store.js';
import { createSync, createVault, DATA_REPO, ownerFrom } from '../js/sync.js';
import { FakeLocks, FakeStorage, item, record, recordV1, settle } from './helpers.js';

const OWNER = 'example';
const TOKEN = 'github_pat_FAKE_first_0000';
const TOKEN2 = 'github_pat_FAKE_second_1111';
const NOW = Date.UTC(2026, 11, 28, 4);
const TREE_LIMIT = 100_000;

const sha1 = (text) => createHash('sha1').update(text).digest('hex');
const blobSha = (text) => sha1(`blob ${Buffer.byteLength(text)}\0${text}`);

// ── 가짜 GitHub. 상태 코드, 오류 문구, 헤더는 공식 문서와 공개 저장소의 실제 응답을 따랐다. ──

class FakeGitHub {
  constructor(clock) {
    this.clock = clock;
    this.repo = {
      name: DATA_REPO, full_name: `${OWNER}/${DATA_REPO}`, owner: { login: OWNER }, private: true,
      default_branch: 'main', temp_clone_token: 'SERVER_TEMP',
    };
    this.tokens = new Set([TOKEN, TOKEN2]);
    this.readOnly = false;
    this.empty = false;
    this.treeLimit = TREE_LIMIT;
    this.files = new Map();
    this.log = [];
    this.active = 0;
    this.peak = 0;
    this.intercept = () => {};
    this.fetch = this.fetch.bind(this);
  }

  count(method, part = '') {
    return this.log.filter((r) => r.method === method && r.path.includes(part)).length;
  }

  put(rec, text = JSON.stringify(rec)) {
    this.files.set(pathOf(rec), text);
  }

  reply(status, body, headers = {}) {
    const type = { 'content-type': 'application/json; charset=utf-8', 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': '0' };
    return new Response(typeof body === 'string' ? JSON.stringify({ message: body, status: String(status) }) : JSON.stringify(body), {
      status, headers: { ...type, ...headers },
    });
  }

  async fetch(url, init) {
    const { pathname, search, origin } = new URL(url);
    const request = { url, init, origin, method: init.method, path: pathname + search, at: this.clock.t };
    this.log.push(request);
    this.peak = Math.max(this.peak, ++this.active);
    let open = true;
    const close = () => {
      if (open) this.active--;
      open = false;
    };
    try {
      const aborted = new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => (close(), reject(new DOMException('aborted', 'AbortError'))), { once: true });
      });
      aborted.catch(() => {});
      const work = (async () => {
        await settle();
        const planned = await this.intercept(request);
        if (planned === 'lost-request') throw new TypeError('Failed to fetch');
        if (planned && planned !== 'lost-response') return planned;
        const response = this.handle(request);
        request.status = response.status;
        if (planned === 'lost-response') throw new TypeError('Failed to fetch');
        return response;
      })();
      return await Promise.race([work, aborted]);
    } finally {
      close();
    }
  }

  handle({ init, method, path }) {
    const token = init.headers.Authorization?.replace(/^Bearer /, '');
    if (!this.tokens.has(token)) return this.reply(401, 'Bad credentials');
    const root = `/repos/${OWNER}/${DATA_REPO}`;
    if (path === root) return this.reply(200, this.repo);
    const rest = path.slice(root.length);
    if (!path.startsWith(`${root}/`)) return this.reply(404, 'Not Found');
    if (rest.startsWith('/git/trees/')) return this.tree(rest.slice('/git/trees/'.length));
    if (rest.startsWith('/git/blobs/')) {
      const text = [...this.files.values()].find((t) => blobSha(t) === rest.slice('/git/blobs/'.length));
      return text === undefined ? this.reply(404, 'Not Found') : this.reply(200, this.blob(text));
    }
    const file = rest.slice('/contents/'.length);
    const old = this.files.get(file);
    if (method === 'GET') return old === undefined ? this.reply(404, 'Not Found') : this.reply(200, { path: file, type: 'file', ...this.blob(old) });
    if (this.readOnly) return this.reply(403, 'Resource not accessible by personal access token');
    const body = JSON.parse(init.body);
    if (old !== undefined && !body.sha) return this.reply(422, 'Invalid request.\n\n"sha" wasn\'t supplied.');
    const text = Buffer.from(body.content, 'base64').toString('utf8');
    this.files.set(file, text);
    this.empty = false;
    return this.reply(old === undefined ? 201 : 200, { content: { path: file, sha: blobSha(text) }, commit: {} });
  }

  // 실제 응답처럼 base64에 줄바꿈이 있다.
  blob(text) {
    const content = Buffer.from(text).toString('base64').replace(/.{60}/g, '$&\n') + '\n';
    return { sha: blobSha(text), size: Buffer.byteLength(text), content, encoding: 'base64' };
  }

  tree(rest) {
    if (this.empty) return this.reply(409, 'Git Repository is empty.');
    const [ref, query] = rest.split('?');
    const folders = new Set(['']);
    for (const path of this.files.keys()) path.split('/').slice(0, -1).reduce((p, part) => (folders.add(`${p}${part}/`), `${p}${part}/`), '');
    const base = ref === this.repo.default_branch ? '' : [...folders].find((f) => sha1(`tree ${f}`) === ref);
    if (base === undefined) return this.reply(404, 'Not Found');
    const entries = [];
    for (const folder of folders) {
      if (folder !== base && folder.startsWith(base)) entries.push({ path: folder.slice(base.length, -1), mode: '040000', type: 'tree', sha: sha1(`tree ${folder}`) });
    }
    for (const [path, text] of this.files) {
      if (path.startsWith(base)) entries.push({ path: path.slice(base.length), mode: '100644', type: 'blob', sha: blobSha(text), size: Buffer.byteLength(text) });
    }
    entries.sort((x, y) => (x.path < y.path ? -1 : 1)); // 실제 응답처럼 경로 순서라, 잘리면 뒤쪽 폴더가 통째로 빠진다
    if (!query) return this.reply(200, { sha: ref, tree: entries.filter((e) => !e.path.includes('/')), truncated: false });
    return this.reply(200, { sha: ref, tree: entries.slice(0, this.treeLimit), truncated: entries.length > this.treeLimit });
  }
}

// ── 가짜 기기와 탭 ──

const consoleCalls = [];
for (const name of ['log', 'info', 'warn', 'error', 'debug']) {
  const original = console[name];
  console[name] = (...args) => (consoleCalls.push(args), original(...args));
}
const worlds = [];

function world() {
  const clock = { t: NOW };
  const w = { clock, server: new FakeGitHub(clock), tabs: [] };
  worlds.push(w);
  return w;
}

const fakeVault = () => ({
  available: true, token: null, fail: false,
  async save(token) {
    if (!this.fail) this.token = token;
    return !this.fail;
  },
  async load() {
    return this.token;
  },
  async clear() {
    this.token = null;
    return true;
  },
});

const device = () => ({ storage: new FakeStorage(), locks: new FakeLocks(), vault: fakeVault(), net: { on: true } });

// 같은 device로 다시 부르면 새 탭이나 재시작이 된다.
function openTab(w, d = device(), options = {}) {
  const runId = `run-${w.tabs.length}`;
  const store = createStore({ storage: d.storage, locks: d.locks, wall: () => w.clock.t, runId, every: () => {} });
  const changes = [];
  const sync = createSync({
    store, vault: d.vault, owner: OWNER, fetch: w.server.fetch, wall: () => w.clock.t, locks: d.locks, online: () => d.net.on,
    sleep: async (ms) => {
      w.clock.t += ms;
      await settle();
    },
    onChange: (state) => changes.push(state),
    ...options,
  });
  const tab = { d, store, sync, changes, results: [] };
  w.tabs.push(tab);
  return tab;
}

async function idle(tab) {
  for (let i = 0; i < 20_000; i++) {
    await settle();
    if (!tab.sync.state().running) return tab.sync.state();
  }
  throw new Error('끝나지 않는다');
}

async function connect(tab, token = TOKEN, remember = false) {
  const result = await tab.sync.connect(token, remember);
  tab.results.push(result);
  await idle(tab);
  return result;
}

function finish(tab, rec = record()) {
  tab.store.saveActive(rec);
  tab.store.close(rec.id);
  return rec;
}

const until = async (ok) => {
  for (let i = 0; i < 20_000; i++) {
    if (ok()) return;
    await settle();
  }
  throw new Error('기다리던 일이 생기지 않았다');
};
const stateOf = (tab, id) => tab.store.get(id)?.state;
const code = (tab) => tab.sync.state().code;
const gate = () => {
  let open;
  const wait = new Promise((resolve) => (open = resolve));
  return { wait, open };
};

// 모든 테스트가 끝난 뒤 지금까지의 요청, 저장소, 상태를 한꺼번에 검사한다.
after(() => {
  const secret = /github_pat_|SERVER_TEMP|Bearer/;
  let requests = 0;
  for (const { server, tabs } of worlds) {
    for (const { url, init, origin } of server.log) {
      requests++;
      const { Authorization, ...others } = init.headers;
      assert.equal(origin, 'https://api.github.com');
      assert.ok(url.startsWith(`https://api.github.com/repos/${OWNER}/${DATA_REPO}`), url);
      assert.match(Authorization, /^Bearer github_pat_\w+$/);
      assert.doesNotMatch(url + JSON.stringify(others) + (init.body ?? ''), secret);
      assert.deepEqual(
        [init.redirect, init.credentials, init.cache, init.referrerPolicy, init.signal instanceof AbortSignal],
        ['manual', 'omit', 'no-store', 'no-referrer', true],
      );
      if (init.method === 'PUT') {
        const body = JSON.parse(init.body);
        assert.deepEqual([Object.keys(body), body.message], [['message', 'content'], 'Add practice record'], 'sha 없이 생성만 한다');
      } else assert.equal(init.method, 'GET');
    }
    assert.ok(server.peak <= 1, `요청이 겹쳤다: ${server.peak}`);
    for (const { d, sync, changes, results } of tabs) {
      const dump = JSON.stringify([[...d.storage.map], sync.state(), changes, results]);
      assert.doesNotMatch(dump, secret);
    }
  }
  assert.ok(requests > 1000);
  assert.deepEqual(consoleCalls, []);
});

// ── 대상과 입력 ──

test('소유자는 name.github.io에서만 알아낸다', () => {
  assert.equal(ownerFrom('example.github.io'), 'example');
  for (const host of ['localhost', 'github.io', '.github.io', 'a.b.github.io', 'example.github.io.evil.com', 'example.com', '']) {
    assert.equal(ownerFrom(host), null, host);
  }
});

test('형식이 다른 입력과 소유자를 모르는 주소는 요청 없이 거절한다', async () => {
  const w = world();
  const tab = openTab(w);
  for (const bad of ['', 'ghp_classic', 'github_pat_', 'github_pat_a b', 'github_pat_한글', 'github_pat_a\r\nX: y', null, undefined]) {
    assert.equal(await tab.sync.connect(bad, true), 'format');
  }
  const local = openTab(w, device(), { owner: null });
  await local.sync.start();
  await local.sync.run();
  assert.equal(await local.sync.connect(TOKEN, true), 'no-owner');
  assert.equal(code(local), 'no-owner');
  assert.equal(w.server.log.length, 0);
  assert.equal(code(tab), 'off');
  assert.equal(await connect(tab, `  ${TOKEN}\n`), 'ok', '붙여넣을 때 따라온 공백은 무시한다');
});

test('A14 공개, 다른 대상, 확인되지 않는 저장소에는 하나도 보내지 않는다', async () => {
  const redirected = { type: 'opaqueredirect', status: 0, ok: false, headers: new Headers(), json: async () => JSON.parse('') };
  const cases = [
    ['public', (s) => (s.repo.private = false)],
    ['public', (s) => delete s.repo.private],
    ['public', (s) => (s.repo.private = 'true')],
    ['target', (s) => (s.repo.full_name = `other/${DATA_REPO}`)],
    ['target', (s) => (s.repo.full_name = `${OWNER}/else`)],
    ['target', (s) => delete s.repo.full_name],
    ['target', (s) => (s.intercept = () => redirected)],
    ['target', (s) => (s.intercept = () => s.reply(301, 'Moved Permanently'))],
    ['empty', (s) => (s.empty = true)],
    ['empty', (s) => (s.repo.default_branch = null)],
  ];
  for (const [expected, change] of cases) {
    // 처음 연결할 때
    const first = world();
    change(first.server);
    const fresh = openTab(first);
    const kept = finish(fresh);
    assert.equal(await connect(fresh, TOKEN, true), expected);
    assert.deepEqual([fresh.sync.state().connected, fresh.d.vault.token, first.server.count('PUT')], [false, null, 0]);
    assert.equal(stateOf(fresh, kept.id), 'pending');

    // 연결한 뒤에 바뀌었을 때
    const w = world();
    const tab = openTab(w);
    await connect(tab);
    change(w.server);
    const rec = finish(tab);
    await tab.sync.run();
    assert.deepEqual([code(tab), w.server.count('PUT'), stateOf(tab, rec.id)], [expected, 0, 'pending']);
  }
});

test('소유자와 저장소 이름은 대소문자를 구분하지 않고, 빈 저장소는 초기화하면 이어진다', async () => {
  const w = world();
  w.server.repo.full_name = `Example/${DATA_REPO}`;
  const tab = openTab(w);
  await connect(tab);
  w.server.empty = true;
  const rec = finish(tab);
  await tab.sync.run();
  assert.equal(code(tab), 'empty');
  w.server.empty = false;
  await tab.sync.run();
  assert.deepEqual([code(tab), stateOf(tab, rec.id)], ['ok', 'synced']);
});

// ── 보내기 ──

test('오래된 순서로 정해진 경로에 기록만 보내고, 쓰기 사이는 1초 이상이다', async () => {
  const w = world();
  const tab = openTab(w);
  const list = [3, 1, 2].map((n) => finish(tab, record({ at: NOW - n * 1000, count: n })));
  assert.equal(await connect(tab), 'ok');
  const puts = w.server.log.filter((r) => r.method === 'PUT');
  assert.deepEqual(puts.map((r) => r.path.split('/contents/')[1]), [list[0], list[2], list[1]].map(pathOf));
  assert.ok(puts.every((r, i) => i === 0 || r.at - puts[i - 1].at >= 1000));
  for (const rec of list) {
    assert.deepEqual(JSON.parse(w.server.files.get(pathOf(rec))), rec, '기기 전용 상태는 보내지 않는다');
    assert.equal(stateOf(tab, rec.id), 'synced');
  }
  await tab.sync.run();
  assert.equal(w.server.count('PUT'), 3);
  assert.equal(w.server.count('GET', '/git/blobs/'), 0, '내가 보낸 파일을 다시 받지 않는다');
});

test('미완료 세트를 다음 날 처음 연결해 보내도 학습 시작 시각과 경로는 그대로다', async () => {
  const w = world();
  const tab = openTab(w);
  // 한국 시각 2027-01-01 08:30은 UTC로 2026년 12월이다.
  const rec = finish(tab, record({ at: Date.UTC(2026, 11, 31, 23, 30), count: 3 }));
  w.clock.t = rec.at + 24 * 3600 * 1000;
  assert.equal(await connect(tab), 'ok');
  const path = `sets/rabbit/2026-12/${rec.id}.json`;
  assert.deepEqual([...w.server.files.keys()], [path]);
  assert.deepEqual(JSON.parse(w.server.files.get(path)), rec);
  assert.deepEqual([rec.done, stateOf(tab, rec.id)], [0, 'synced']);
});

test('이전 형식의 기록도 그대로 보내고 다른 기기에서 받는다', async () => {
  const w = world();
  const [a, b] = [openTab(w), openTab(w)];
  const [old, now] = [finish(a, recordV1({ at: NOW - 1 })), finish(a, record({ at: NOW }))];
  await connect(a);
  await connect(b);
  assert.deepEqual([b.store.get(old.id).record, b.store.get(now.id).record], [old, now], 'end를 지어내지 않는다');
  assert.deepEqual([b.store.status().total, b.store.status().conflict, code(b)], [2, 0, 'ok']);
});

test('A9 늦은 응답도 원래 캐릭터의 기록에만 반영한다', async () => {
  const w = world();
  const tab = openTab(w);
  await connect(tab);
  const slow = gate();
  w.server.intercept = (r) => (r.method === 'PUT' && r.path.includes('/rabbit/') ? slow.wait : undefined);
  const rabbit = finish(tab, record({ count: 3, p: 'rabbit' }));
  const running = tab.sync.run();
  await until(() => w.server.count('PUT') === 1);
  const whale = record({ count: 1, p: 'whale', at: NOW + 1 });
  tab.store.begin(whale.id);
  tab.store.saveActive(whale);
  slow.open();
  await running;
  assert.deepEqual([stateOf(tab, rabbit.id), stateOf(tab, whale.id)], ['synced', 'active'], '진행 중인 세트는 보내지 않는다');
  assert.deepEqual([...w.server.files.keys()], [pathOf(rabbit)]);
  const full = { ...whale, q: Array.from({ length: 10 }, () => item()), done: 1 };
  tab.store.saveActive(full);
  tab.store.close(whale.id);
  await tab.sync.run();
  assert.deepEqual(JSON.parse(w.server.files.get(pathOf(whale))), full);
});

test('A11 오프라인에서 끝낸 세트는 온라인이 되면 보내고, 응답을 잃어도 파일은 하나다', async () => {
  const w = world();
  const tab = openTab(w);
  await connect(tab, TOKEN, true);
  tab.d.net.on = false;
  const rec = finish(tab);
  const before = w.server.log.length;
  await tab.sync.run();
  assert.deepEqual([code(tab), w.server.log.length, stateOf(tab, rec.id)], ['offline', before, 'pending']);

  // 올라갔지만 응답도, 이어진 확인도 실패했다.
  tab.d.net.on = true;
  w.server.intercept = (r) => (r.path.includes('/contents/') ? (r.method === 'PUT' ? 'lost-response' : 'lost-request') : undefined);
  await tab.sync.run();
  assert.deepEqual([code(tab), w.server.files.size, stateOf(tab, rec.id)], ['offline', 1, 'pending']);

  w.server.intercept = () => {};
  const again = openTab(w, tab.d);
  await again.sync.start();
  assert.deepEqual([code(again), w.server.files.size, stateOf(again, rec.id), w.server.count('PUT')], ['ok', 1, 'synced', 1]);

  // 같은 실행 안에서 바로 확인되는 경우와 요청 자체가 사라진 경우
  w.server.intercept = (r) => (r.method === 'PUT' ? 'lost-response' : undefined);
  const second = finish(again);
  await again.sync.run();
  assert.deepEqual([code(again), stateOf(again, second.id)], ['ok', 'synced']);
  w.server.intercept = (r) => (r.method === 'PUT' ? 'lost-request' : undefined);
  const third = finish(again);
  await again.sync.run();
  assert.deepEqual([code(again), stateOf(again, third.id), w.server.files.size], ['offline', 'pending', 2]);
});

test('A11 이미 있는 파일은 덮어쓰지 않고, 내용이 다르면 양쪽을 남긴다', async () => {
  for (const hidden of [false, true]) {
    const w = world();
    const tab = openTab(w);
    await connect(tab);
    const [same, differ, broken] = [finish(tab), finish(tab), finish(tab)];
    const other = { ...differ, sec: 99 };
    const place = () => {
      w.server.put(same, JSON.stringify(Object.fromEntries(Object.entries(same).reverse()), null, 2));
      w.server.put(other);
      w.server.put(broken, '{깨짐');
    };
    // hidden이면 목록을 읽은 뒤에 다른 기기가 올린 것이라 PUT이 422를 받는다.
    if (hidden) w.server.intercept = (r) => void (r.method === 'PUT' && place());
    else place();
    await tab.sync.run();
    assert.equal(w.server.log.filter((r) => r.status === 422).length, hidden ? 3 : 0);
    assert.deepEqual([same, differ, broken].map((r) => stateOf(tab, r.id)), ['synced', 'conflict', 'conflict']);
    assert.deepEqual(tab.store.get(differ.id).remote, other);
    assert.equal(JSON.parse(w.server.files.get(pathOf(differ))).sec, 99);
    assert.equal(w.server.files.get(pathOf(broken)), '{깨짐');
    const puts = w.server.count('PUT');
    await tab.sync.run();
    assert.deepEqual([w.server.count('PUT'), tab.store.status().conflict, code(tab)], [puts, 2, 'ok'], '충돌은 다시 보내지 않는다');
  }
});

test('만들어졌다고 확인되지 않으면 대기로 두고 다른 기록은 계속 보낸다', async () => {
  for (const [status, body] of [[409, 'Conflict'], [422, 'Validation Failed'], [200, { content: { sha: 'x' } }]]) {
    const w = world();
    const tab = openTab(w);
    await connect(tab);
    const [stuck, fine] = [finish(tab, record({ at: 1000 })), finish(tab, record({ at: 2000 }))];
    w.server.intercept = (r) => (r.method === 'PUT' && r.path.includes(stuck.id) ? w.server.reply(status, body) : undefined);
    await tab.sync.run();
    assert.deepEqual([code(tab), stateOf(tab, stuck.id), stateOf(tab, fine.id)], ['offline', 'pending', 'synced']);
    w.server.intercept = () => {};
    await tab.sync.run();
    assert.deepEqual([code(tab), stateOf(tab, stuck.id)], ['ok', 'synced']);
  }
});

test('실행 중에 생긴 세트는 같은 실행에서 보낸다', async () => {
  const w = world();
  const tab = openTab(w);
  await connect(tab);
  w.server.put(record({ p: 'whale' }));
  const added = [];
  w.server.intercept = (r) => {
    if (r.method === 'PUT' && added.length === 0) added.push(finish(tab)); // 보내는 중
    if (r.path.includes('/git/blobs/') && added.length === 1) added.push(finish(tab)); // 받는 중
  };
  const first = finish(tab);
  await tab.sync.run();
  assert.equal(added.length, 2);
  for (const rec of [first, ...added]) assert.equal(stateOf(tab, rec.id), 'synced');
  assert.deepEqual([code(tab), w.server.count('PUT'), tab.store.pending().length], ['ok', 3, 0]);

  // 실행 중에 run을 여러 번 불러도 끝난 뒤 한 번만 더 확인한다.
  w.server.intercept = () => {};
  const checks = w.server.log.length;
  await Promise.all([tab.sync.run(), tab.sync.run(), tab.sync.run()]);
  assert.equal(w.server.log.length - checks, 4, '저장소와 목록 확인 두 번씩');
});

// ── 받기 ──

test('A12 두 기기의 세트를 합치고 다시 시작해도 집계가 그대로다', async () => {
  const w = world();
  const [a, b] = [openTab(w), openTab(w)];
  const [x, y] = [finish(a, record({ at: NOW })), finish(b, record({ at: NOW, lv: 2 }))];
  a.store.setTheme('rabbit', 'sea');
  await connect(a, TOKEN, true);
  await connect(b, TOKEN2, true);
  await a.sync.run();
  for (let i = 0; i < 2; i++) {
    for (const tab of [a, b]) {
      const again = openTab(w, tab.d);
      await again.sync.start();
      assert.deepEqual([again.store.get(x.id).record, again.store.get(y.id).record], [x, y]);
      assert.deepEqual([again.store.status().total, again.store.status().conflict, code(again)], [2, 0, 'ok']);
    }
  }
  assert.equal(b.store.theme('rabbit'), 'plain', '설정은 기기마다 따로다');
  assert.deepEqual([w.server.files.size, w.server.count('PUT'), w.server.count('GET', '/git/blobs/')], [2, 2, 2]);
});

test('A13 기기 데이터를 지운 뒤 다시 연결하면 기록과 최근 단계를 복원한다', async () => {
  const w = world();
  const old = openTab(w);
  const list = [
    record({ at: Date.UTC(2026, 9, 5), lv: 1 }),
    record({ at: Date.UTC(2026, 11, 2), lv: 3 }),
    record({ at: Date.UTC(2026, 10, 9), lv: 2 }),
    record({ at: Date.UTC(2026, 10, 1), lv: 2, p: 'whale' }),
  ];
  list.forEach((r) => finish(old, r));
  await connect(old);

  const fresh = openTab(w);
  await connect(fresh);
  assert.deepEqual([fresh.store.status().total, fresh.store.level('rabbit'), fresh.store.level('whale')], [4, 3, 2]);
  const blobs = w.server.log.filter((r) => r.path.includes('/git/blobs/')).map((r) => r.path.split('/').at(-1));
  assert.equal(blobs[0], blobSha(JSON.stringify(list[1])), '최신 달부터 받는다');

  // 원격에서 지워도 기기의 기록은 남고 다시 올리지 않는다.
  w.server.files.delete(pathOf(list[0]));
  const puts = w.server.count('PUT');
  await fresh.sync.run();
  assert.deepEqual([fresh.store.status().total, w.server.count('PUT'), code(fresh)], [4, puts, 'ok']);
});

test('A14 잘못된 원격 파일은 한 번만 받아 격리하고 고치면 다시 받는다', async () => {
  const w = world();
  const good = record();
  w.server.put(good);
  const at = (rec, text) => w.server.files.set(pathOf(rec), text);
  const [json, fields, moved, id, big, utf8] = Array.from({ length: 6 }, () => record());
  at(json, '{깨짐');
  at(fields, JSON.stringify({ ...fields, name: 'x' }));
  at(moved, JSON.stringify({ ...moved, at: Date.UTC(2026, 0, 1) }));
  at(id, JSON.stringify(record()));
  at(big, JSON.stringify(big) + ' '.repeat(20_000));
  at(utf8, 'null');
  // 규격에 맞지 않는 경로는 보지 않는다.
  for (const path of ['README.md', `sets/cat/2026-12/${good.id}.json`, `sets/rabbit/${good.id}.json`, `sets/rabbit/2026-12/${good.id}.txt`]) {
    w.server.files.set(path, JSON.stringify(good));
  }
  const tab = openTab(w);
  await connect(tab, TOKEN, true);
  assert.deepEqual([code(tab), tab.sync.state().rejected, tab.store.status().total], ['ok', 6, 1]);
  assert.equal(w.server.count('GET', '/git/blobs/'), 6, '너무 큰 파일은 받지 않는다');

  const again = openTab(w, tab.d);
  assert.equal(again.sync.state().rejected, 6);
  await again.sync.start();
  assert.equal(w.server.count('GET', '/git/blobs/'), 6);

  w.server.put(json);
  w.server.files.delete(pathOf(fields));
  await again.sync.run();
  assert.deepEqual([again.sync.state().rejected, stateOf(again, json.id)], [4, 'synced']);
});

test('잘린 트리는 하위 폴더를 따로 읽어 모두 받는다', async () => {
  const w = world();
  const list = [];
  for (const p of ['rabbit', 'whale']) {
    for (const month of [9, 10, 11]) for (let i = 0; i < 5; i++) list.push(record({ p, at: Date.UTC(2026, month, 1 + i), count: 1 }));
  }
  list.forEach((r) => w.server.put(r));
  for (let i = 0; i < 30; i++) w.server.files.set(`other/${i}/x.txt`, `${i}`);
  w.server.treeLimit = 6;
  const tab = openTab(w);
  await connect(tab);
  assert.deepEqual([tab.store.status().total, code(tab)], [30, 'ok']);
  assert.equal(w.server.count('GET', sha1('tree other/')), 0, '기록이 없는 폴더는 읽지 않는다');
  const mine = finish(tab);
  await tab.sync.run();
  assert.equal(stateOf(tab, mine.id), 'synced');
});

test('받는 도중 끊겨도 진행한 만큼 남고 나머지만 다시 받는다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); // 닫힌 탭의 제한 시간이 테스트를 붙잡지 않게 한다
  const w = world();
  for (let i = 0; i < 50; i++) w.server.put(record({ at: NOW - i * 1000, count: 1 }));
  const d = device();
  let writes = 0;
  const setItem = d.storage.setItem.bind(d.storage);
  d.storage.setItem = (k, v) => {
    if (k === 'mp1:remote') writes++;
    setItem(k, v);
  };
  const tab = openTab(w, d);
  w.server.intercept = (r) => {
    if (w.server.count('GET', '/git/blobs/') === 45 && r.path.includes('/git/blobs/')) d.storage.denied = true; // 탭이 갑자기 닫힌 것처럼
    if (d.storage.denied) return new Promise(() => {});
  };
  await tab.sync.connect(TOKEN, true);
  await until(() => d.storage.denied);
  const partial = writes;
  assert.ok(partial <= 3, `목록 저장 ${partial}번`);
  assert.equal(Object.keys(tab.store.remoteShas()).length, 40);

  d.storage.denied = false;
  w.server.intercept = () => {};
  w.server.active = 0;
  const before = w.server.count('GET', '/git/blobs/');
  d.locks = new FakeLocks();
  const again = openTab(w, d);
  await again.sync.start();
  assert.equal(w.server.count('GET', '/git/blobs/') - before, 10);
  assert.deepEqual([again.store.status().total, code(again)], [50, 'ok']);
});

test('기기 공간이 모자라면 받기를 멈추고, 받지 못한 파일은 확인한 것으로 적지 않는다', async () => {
  const w = world();
  for (let i = 0; i < 10; i++) w.server.put(record({ at: NOW - i * 1000 }));
  const tab = openTab(w);
  const mine = finish(tab, record({ at: NOW + 1 }));
  tab.d.storage.capacity = 5000;
  await connect(tab);
  assert.deepEqual([code(tab), stateOf(tab, mine.id)], ['storage', 'synced'], '보내기는 받기보다 먼저 끝난다');
  const tried = w.server.count('GET', '/git/blobs/');
  assert.ok(tried > 1 && tried < 10);
  assert.equal(Object.keys(tab.store.remoteShas()).length, 1 + (tried - 1), '내가 보낸 하나와 저장에 성공한 것만');
  tab.d.storage.capacity = Infinity;
  await tab.sync.run();
  assert.deepEqual([code(tab), w.server.count('GET', '/git/blobs/')], ['ok', 11], '멈춘 파일만 한 번 더 받는다');
});

test('보관 한도를 넘는 옛 달은 받지 않고, 정리한 세트를 다시 받지 않는다', async () => {
  const w = world();
  const month = (m, n) => {
    for (let i = 0; i < n; i++) w.server.put(record({ at: Date.UTC(2026, m, 1, 0, 0, i), count: 1 }));
  };
  month(5, 30);
  month(6, 100);
  month(7, MAX_SETS - 50);
  const tab = openTab(w);
  await connect(tab);
  assert.equal(w.server.count('GET', '/git/blobs/'), MAX_SETS + 50, '한도에 걸친 달까지만');
  assert.deepEqual([tab.store.status().total, code(tab)], [MAX_SETS, 'ok']);
  await tab.sync.run();
  assert.equal(w.server.count('GET', '/git/blobs/'), MAX_SETS + 50);
});

// ── 오류 ──

test('A13 401이면 토큰을 지우고, 다시 시작해도 요청하지 않으며, 교체하면 대기분을 보낸다', async () => {
  const w = world();
  const tab = openTab(w);
  await connect(tab, TOKEN, true);
  assert.deepEqual([tab.d.vault.token, tab.sync.state().remembered], [TOKEN, true]);
  w.server.tokens.delete(TOKEN);
  const rec = finish(tab);
  await tab.sync.run();
  assert.deepEqual([tab.sync.state().code, tab.sync.state().connected, tab.d.vault.token], ['auth', false, null]);
  const before = w.server.log.length;
  await tab.sync.run();
  await tab.sync.recheck();
  // 지우기에 실패해 봉인이 남아 있더라도 쓰지 않는다.
  tab.d.vault.token = TOKEN;
  const again = openTab(w, tab.d);
  await again.sync.start();
  await again.sync.run();
  assert.deepEqual([code(again), w.server.log.length, tab.d.vault.token], ['auth', before, null]);
  assert.equal(stateOf(again, rec.id), 'pending');
  assert.equal(await connect(again, TOKEN2, true), 'ok');
  assert.deepEqual([code(again), stateOf(again, rec.id), tab.d.vault.token], ['ok', 'synced', TOKEN2]);
});

test('옛 토큰을 쓰던 탭의 401이 다른 탭의 새 토큰을 지우지 않는다', async () => {
  const w = world();
  const a = openTab(w);
  await connect(a, TOKEN, true);
  const b = openTab(w, a.d);
  await connect(b, TOKEN2, true);
  w.server.tokens.delete(TOKEN);
  await a.sync.run();
  assert.deepEqual([code(a), a.d.vault.token], ['auth', TOKEN2]);
  const again = openTab(w, a.d);
  await again.sync.start();
  assert.equal(code(again), 'ok');
});

test('A14 권한이 부족하면 다시 시작해도 멈춰 있고 보호자가 확인하면 이어진다', async () => {
  const breaks = [
    (s) => (s.readOnly = true),
    (s) => (s.intercept = (r) => (r.path.endsWith(DATA_REPO) ? s.reply(404, 'Not Found') : undefined)),
    (s) => (s.intercept = (r) => (r.path.includes('/git/trees/') ? s.reply(403, 'Resource not accessible by personal access token') : undefined)),
  ];
  for (const breakIt of breaks) {
    const w = world();
    const tab = openTab(w);
    await connect(tab, TOKEN, true);
    breakIt(w.server);
    const rec = finish(tab);
    await tab.sync.run();
    assert.equal(code(tab), 'access');
    const before = w.server.log.length;
    await tab.sync.run();
    const again = openTab(w, tab.d);
    await again.sync.start();
    await again.sync.run();
    assert.deepEqual([code(again), again.sync.state().connected, w.server.log.length], ['access', true, before]);
    await again.sync.recheck();
    assert.equal(code(again), 'access');
    w.server.readOnly = false;
    w.server.intercept = () => {};
    await again.sync.recheck();
    assert.deepEqual([code(again), stateOf(again, rec.id)], ['ok', 'synced']);
  }
});

test('A14 요청 제한은 정해진 시각까지 재시작, 재확인, 재연결에도 요청하지 않는다', async () => {
  const secondary = 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.';
  const reset = (w, ms) => ({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String((w.clock.t + ms) / 1000) });
  const cases = [
    [120_000, (w) => w.server.reply(403, secondary, { 'retry-after': '120' })],
    [120_000, (w) => w.server.reply(429, 'Too many requests', { 'retry-after': '120' })],
    [600_000, (w) => w.server.reply(403, 'API rate limit exceeded', reset(w, 600_000))],
    [600_000, (w) => w.server.reply(429, 'API rate limit exceeded', reset(w, 600_000))],
    [60_000, (w) => w.server.reply(403, secondary)],
    [60_000, (w) => w.server.reply(429, '')],
    // 기기 시계가 두 시간 느려도 한 시간 구간보다 오래 기다리지 않는다.
    [3_600_000, (w) => w.server.reply(403, 'API rate limit exceeded', reset(w, 7_200_000))],
  ];
  for (const [wait, limited] of cases) {
    const w = world();
    const tab = openTab(w);
    await connect(tab, TOKEN, true);
    w.server.intercept = (r) => (r.method === 'PUT' ? limited(w) : undefined);
    const rec = finish(tab);
    const start = w.clock.t;
    await tab.sync.run();
    const { waitUntil } = tab.sync.state();
    assert.deepEqual([code(tab), waitUntil - start], ['limited', wait]);
    w.server.intercept = () => {};
    const before = w.server.log.length;
    const again = openTab(w, tab.d);
    w.clock.t = waitUntil - 1;
    await again.sync.start();
    await again.sync.recheck();
    assert.equal(await connect(again, TOKEN2, true), 'limited');
    assert.deepEqual([code(again), again.sync.state().waitUntil, w.server.log.length], ['limited', waitUntil, before]);
    assert.deepEqual([again.sync.state().connected, tab.d.vault.token, stateOf(again, rec.id)], [true, TOKEN, 'pending']);
    w.clock.t = waitUntil;
    await again.sync.run();
    assert.deepEqual([code(again), again.sync.state().waitUntil, stateOf(again, rec.id)], ['ok', 0, 'synced']);
  }
});

test('남은 횟수가 0이라고 알려 온 성공 응답은 처리하고 그다음부터 기다린다', async () => {
  const w = world();
  const tab = openTab(w);
  await connect(tab);
  const [first, second] = [finish(tab, record({ at: 1000 })), finish(tab, record({ at: 2000 }))];
  const handle = w.server.handle.bind(w.server);
  w.server.handle = (r) => {
    const response = handle(r);
    if (r.method === 'PUT') response.headers.set('x-ratelimit-remaining', '0');
    if (r.method === 'PUT') response.headers.set('x-ratelimit-reset', String((w.clock.t + 300_000) / 1000));
    return response;
  };
  await tab.sync.run();
  assert.deepEqual([code(tab), stateOf(tab, first.id), stateOf(tab, second.id)], ['limited', 'synced', 'pending']);
  assert.equal(w.server.count('PUT'), 1);
});

test('네트워크와 서버 오류는 기록을 남기고 다음 실행 때 이어진다', async () => {
  const w = world();
  const faults = [() => 'lost-request', () => w.server.reply(500, 'x'), () => w.server.reply(502, 'x'), () => new Response('<html>', { status: 200 })];
  for (const fault of faults) {
    for (const part of [DATA_REPO, '/git/trees/', '/contents/', '/git/blobs/']) {
      const tab = openTab(w);
      await connect(tab);
      const rec = finish(tab);
      const remote = record({ p: 'whale' });
      w.server.put(remote);
      w.server.intercept = (r) => (part === DATA_REPO ? r.path.endsWith(part) : r.path.includes(part)) ? fault() : undefined;
      await tab.sync.run();
      assert.equal(code(tab), 'offline');
      assert.ok(tab.store.get(rec.id));
      w.server.intercept = () => {};
      await tab.sync.run();
      assert.deepEqual([code(tab), stateOf(tab, rec.id), stateOf(tab, remote.id), tab.sync.state().rejected], ['ok', 'synced', 'synced', 0]);
    }
  }
});

test('응답이 없으면 30초 뒤 요청을 끊는다', async (t) => {
  const w = world();
  const tab = openTab(w);
  await connect(tab);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  w.server.intercept = () => new Promise(() => {});
  const running = tab.sync.run();
  const before = w.server.log.length;
  await until(() => w.server.log.length > before);
  t.mock.timers.tick(29_999);
  await settle();
  assert.equal(tab.sync.state().running, true);
  t.mock.timers.tick(1);
  await running;
  assert.equal(code(tab), 'offline');
});

// ── 연결과 해제 ──

test('확인에 실패한 토큰은 남기지 않고, 이미 연결돼 있으면 원래 연결을 이어 간다', async () => {
  const w = world();
  w.server.tokens.delete(TOKEN2);
  const empty = openTab(w);
  assert.equal(await connect(empty, TOKEN2, true), 'auth');
  assert.deepEqual([empty.d.vault.token, empty.sync.state().connected, code(empty)], [null, false, 'off']);
  empty.d.net.on = false;
  assert.equal(await connect(empty, TOKEN, true), 'offline');
  assert.deepEqual([empty.d.vault.token, empty.sync.state().connected], [null, false]);
  const before = w.server.log.length;
  await empty.sync.run();
  assert.equal(w.server.log.length, before);

  const tab = openTab(w);
  await connect(tab, TOKEN, true);
  const rec = finish(tab);
  assert.equal(await connect(tab, TOKEN2, true), 'auth');
  assert.deepEqual([tab.d.vault.token, code(tab), stateOf(tab, rec.id)], [TOKEN, 'ok', 'synced']);
});

test('기억하지 않기로 연결하거나 봉인에 실패하면 예전 봉인도 지운다', async () => {
  const w = world();
  const tab = openTab(w);
  await connect(tab, TOKEN, true);
  await connect(tab, TOKEN2, false);
  assert.deepEqual([tab.d.vault.token, tab.sync.state().connected, tab.sync.state().remembered], [null, true, false]);
  await connect(tab, TOKEN, true);
  tab.d.vault.fail = true;
  assert.equal(await connect(tab, TOKEN2, true), 'ok');
  assert.deepEqual([tab.d.vault.token, tab.sync.state().remembered], [null, false]);
  const again = openTab(w, tab.d);
  await again.sync.start();
  assert.deepEqual([code(again), again.sync.state().connected], ['off', false]);
});

test('실행 중에 해제하면 요청을 끊고 늦은 응답도 저장하지 않는다', async () => {
  for (const part of ['/git/trees/', '/contents/', '/git/blobs/']) {
    const w = world();
    const tab = openTab(w);
    await connect(tab, TOKEN, true);
    const rec = finish(tab);
    w.server.put(record({ p: 'whale' }));
    const slow = gate();
    w.server.intercept = (r) => (r.path.includes(part) ? slow.wait : undefined);
    const running = tab.sync.run();
    await until(() => w.server.count(part === '/contents/' ? 'PUT' : 'GET', part) > (part === '/git/trees/' ? 2 : 0));
    const requests = w.server.log.length;
    const total = tab.store.status().total;
    await tab.sync.disconnect();
    assert.equal(w.server.log.at(-1).init.signal.aborted, true);
    slow.open();
    await running;
    await idle(tab);
    assert.deepEqual([w.server.log.length, tab.store.status().total, code(tab), tab.d.vault.token], [requests, total, 'off', null]);
    if (part !== '/git/blobs/') assert.equal(stateOf(tab, rec.id), 'pending');

    // 해제한 뒤에는 재시작해도 연결되지 않고, 다시 연결하면 하나로 합쳐진다.
    tab.d.vault.token = TOKEN;
    const again = openTab(w, tab.d);
    await again.sync.start();
    assert.deepEqual([code(again), w.server.log.length, tab.d.vault.token], ['off', requests, null]);
    w.server.intercept = () => {};
    await connect(again);
    assert.deepEqual([stateOf(again, rec.id), w.server.files.size, again.store.status().conflict], ['synced', 2, 0]);
  }
});

test('중단을 무시하고 돌아온 늦은 성공 응답도 버린다', async () => {
  const w = world();
  const slow = gate();
  let late = false;
  const stubborn = async (url, init) => {
    if (init.method !== 'PUT') return w.server.fetch(url, init);
    await slow.wait;
    late = true;
    return w.server.fetch(url, { ...init, signal: new AbortController().signal });
  };
  const tab = openTab(w, device(), { fetch: stubborn });
  await connect(tab);
  const rec = finish(tab);
  const running = tab.sync.run();
  await settle();
  await until(() => w.server.count('GET', '/git/trees/') === 3);
  await settle();
  await tab.sync.disconnect();
  slow.open();
  await running;
  assert.deepEqual([late, w.server.files.size, stateOf(tab, rec.id)], [true, 1, 'pending']);
});

test('다른 탭에서 해제하면 이 탭의 토큰도 버린다', async () => {
  for (const notified of [true, false]) {
    const w = world();
    const a = openTab(w);
    await connect(a, TOKEN, true);
    const b = openTab(w, a.d);
    await b.sync.start();
    assert.equal(b.sync.state().connected, true);
    await a.sync.disconnect();
    const before = w.server.log.length;
    const rec = finish(b);
    if (notified) {
      b.sync.refresh();
      assert.equal(b.sync.state().connected, false);
    }
    await b.sync.run(); // 알림을 받지 못했어도 요청 전에 알아챈다
    assert.deepEqual([b.sync.state().connected, code(b), w.server.log.length, stateOf(b, rec.id)], [false, 'off', before, 'pending']);
    await connect(b, TOKEN2);
    assert.deepEqual([code(b), stateOf(b, rec.id)], ['ok', 'synced']);
    b.sync.refresh();
    assert.equal(b.sync.state().connected, true);
  }
});

test('연결을 확인하거나 봉인하는 사이에 해제하면 연결되지 않는다', async () => {
  for (const other of [false, true]) {
    const w = world();
    const tab = openTab(w);
    const rival = other ? openTab(w, tab.d) : tab;
    const slow = gate();
    w.server.intercept = () => slow.wait;
    const checking = tab.sync.connect(TOKEN, true);
    await until(() => w.server.log.length === 1);
    await rival.sync.disconnect();
    slow.open();
    assert.equal(await checking, 'off');
    assert.deepEqual([tab.sync.state().connected, tab.d.vault.token], [false, null]);

    const { vault } = tab.d;
    const save = vault.save.bind(vault);
    vault.save = async (token) => {
      await rival.sync.disconnect();
      return save(token);
    };
    assert.equal(await tab.sync.connect(TOKEN, true), 'off');
    assert.deepEqual([tab.sync.state().connected, vault.token], [false, null]);
  }
});

test('실행 중에 토큰을 바꾸면 옛 실행은 멈추고 새 토큰으로 이어진다', async () => {
  const w = world();
  const tab = openTab(w);
  await connect(tab);
  const list = [1, 2, 3].map((n) => finish(tab, record({ at: n * 1000 })));
  const slow = gate();
  w.server.intercept = (r) => (r.method === 'PUT' && r.init.headers.Authorization.includes(TOKEN) ? slow.wait : undefined);
  tab.sync.run();
  await until(() => w.server.count('PUT') === 1);
  const mark = w.server.log.length;
  assert.equal(await connect(tab, TOKEN2), 'ok');
  slow.open();
  await idle(tab);
  assert.ok(w.server.log.slice(mark).every((r) => r.init.headers.Authorization.includes(TOKEN2)));
  assert.deepEqual(list.map((r) => stateOf(tab, r.id)), ['synced', 'synced', 'synced']);
  assert.equal(w.server.files.size, 3);
});

test('두 탭이 함께 실행해도 요청이 겹치지 않고 파일은 하나씩이다', async () => {
  const w = world();
  const a = openTab(w);
  await connect(a, TOKEN, true);
  const b = openTab(w, a.d);
  await b.sync.start();
  const list = Array.from({ length: 5 }, (_, i) => finish(i % 2 ? a : b, record({ at: 1000 + i })));
  await Promise.all([a.sync.run(), b.sync.run(), a.sync.run()]);
  assert.deepEqual([w.server.count('PUT'), w.server.files.size, w.server.peak], [5, 5, 1]);
  const puts = w.server.log.filter((r) => r.method === 'PUT');
  assert.ok(puts.every((r, i) => i === 0 || r.at - puts[i - 1].at >= 1000));
  for (const rec of list) assert.equal(stateOf(a, rec.id), 'synced');
});

test('기기 저장이 막혀도 메모리의 기록을 보내고 예외를 던지지 않는다', async () => {
  const w = world();
  w.server.put(record());
  const tab = openTab(w, { ...device(), storage: null });
  tab.d.storage = new FakeStorage(); // 마지막 검사에서 읽을 빈 저장소
  const rec = finish(tab);
  assert.equal(await connect(tab), 'ok');
  assert.deepEqual([code(tab), stateOf(tab, rec.id), w.server.files.size], ['storage', 'synced', 2]);
  await tab.sync.disconnect();
  assert.equal(code(tab), 'off');
});

// ── 뒤섞인 장애 ──

test('장애가 무작위로 이어져도 끝나면 기록마다 파일 하나, 기기마다 한 건이다', async () => {
  for (let seed = 1; seed <= 30; seed++) {
    let x = seed;
    const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
    const w = world();
    const tabs = [openTab(w), openTab(w)];
    for (const tab of tabs) await connect(tab, TOKEN, true);
    w.server.intercept = () => {
      const r = random();
      if (r < 0.1) return 'lost-request';
      if (r < 0.2) return 'lost-response';
      if (r < 0.25) return w.server.reply(503, 'x');
      if (r < 0.3) return w.server.reply(409, 'x');
      if (r < 0.33) return w.server.reply(403, 'secondary rate limit', { 'retry-after': '30' });
    };
    const all = [];
    for (let step = 0; step < 12; step++) {
      const i = random() < 0.5 ? 0 : 1;
      all.push(finish(tabs[i], record({ at: NOW - Math.floor(random() * 9e9), count: 1 + Math.floor(random() * 10) })));
      if (random() < 0.2) tabs[i] = openTab(w, tabs[i].d);
      if (random() < 0.2) await connect(tabs[i], TOKEN2, true);
      await (tabs[i].sync.state().connected ? tabs[i].sync.run() : tabs[i].sync.start());
      for (const tab of tabs) await idle(tab);
      w.clock.t += 20_000;
    }
    w.server.intercept = () => {};
    w.clock.t += 86_400_000;
    for (let i = 0; i < 2; i++) for (const tab of tabs) await (tab.sync.state().connected ? tab.sync.recheck() : connect(tab));
    assert.equal(w.server.files.size, all.length, `seed ${seed}`);
    for (const rec of all) {
      assert.deepEqual(JSON.parse(w.server.files.get(pathOf(rec))), rec);
      for (const tab of tabs) assert.deepEqual(tab.store.get(rec.id), { state: 'synced', record: rec }, `seed ${seed}`);
    }
    for (const tab of tabs) assert.deepEqual([tab.store.status().total, tab.sync.state().rejected, code(tab)], [all.length, 0, 'ok']);
  }
});

// ── 봉인 ──

// 실제 IndexedDB처럼 값을 복제해 두는 최소한의 가짜. 실제 브라우저 확인은 따로 한다.
function fakeIndexedDB() {
  const rows = new Map();
  const later = (fill) => {
    const request = {};
    setImmediate(() => fill(request));
    return request;
  };
  const answer = (result) => later((r) => ((r.result = result), r.onsuccess?.()));
  const objectStore = () => ({
    put: (value, key) => answer(rows.set(key, structuredClone(value)) && key),
    get: (key) => answer(rows.get(key)),
    clear: () => answer(rows.clear()),
  });
  const db = {
    createObjectStore: () => {},
    close: () => {},
    transaction: () => {
      const tx = { objectStore };
      setImmediate(() => setImmediate(() => tx.oncomplete?.()));
      return tx;
    },
  };
  return {
    rows,
    open: () => later((r) => ((r.result = db), r.onupgradeneeded?.(), r.onsuccess?.())),
  };
}

test('봉인은 내보낼 수 없는 키와 암호문만 남기고 저장할 때마다 IV가 다르다', async () => {
  const indexedDB = fakeIndexedDB();
  const vault = createVault({ indexedDB, crypto: webcrypto });
  assert.equal(vault.available, true);
  assert.equal(await vault.load(), null);
  const ivs = new Set();
  for (let i = 0; i < 20; i++) {
    assert.equal(await vault.save(TOKEN), true);
    const row = indexedDB.rows.get('token');
    assert.deepEqual(Object.keys(row).sort(), ['data', 'iv', 'key']);
    assert.deepEqual([row.key.extractable, row.key.algorithm.name, row.iv.length], [false, 'AES-GCM', 12]);
    assert.equal(Buffer.from(row.data).includes('github_pat_'), false);
    ivs.add(Buffer.from(row.iv).toString('hex'));
  }
  assert.equal(ivs.size, 20);
  assert.equal(await createVault({ indexedDB, crypto: webcrypto }).load(), TOKEN);

  new Uint8Array(indexedDB.rows.get('token').data)[3] ^= 1;
  assert.equal(await vault.load(), null, '손상된 봉인');
  indexedDB.rows.set('token', { iv: 1 });
  assert.equal(await vault.load(), null);
  await vault.save(TOKEN2);
  await vault.clear();
  assert.deepEqual([indexedDB.rows.size, await vault.load()], [0, null]);
});

test('봉인할 수 없는 환경에서는 예외 없이 메모리만 쓴다', async () => {
  const broken = { open: () => { throw new DOMException('no', 'SecurityError'); } };
  const environments = [
    [{ indexedDB: undefined, crypto: webcrypto }, false],
    [{ indexedDB: fakeIndexedDB(), crypto: {} }, false],
    [{ indexedDB: fakeIndexedDB(), crypto: undefined }, false],
    [{ indexedDB: broken, crypto: webcrypto }, true],
  ];
  for (const [environment, available] of environments) {
    const vault = createVault(environment);
    assert.deepEqual([vault.available, await vault.save(TOKEN), await vault.load()], [available, false, null]);
    await vault.clear();
    const w = world();
    const tab = openTab(w, { ...device(), vault });
    assert.equal(await connect(tab, TOKEN, true), 'ok');
    assert.deepEqual([tab.sync.state().connected, tab.sync.state().remembered], [true, false]);
    await tab.sync.disconnect();
  }
});

test('실제 봉인으로 자동 연결하고 해제하면 남지 않는다', async () => {
  const w = world();
  const indexedDB = fakeIndexedDB();
  const d = { ...device(), vault: createVault({ indexedDB, crypto: webcrypto }) };
  await connect(openTab(w, d), TOKEN, true);
  const again = openTab(w, d);
  await again.sync.start();
  assert.deepEqual([code(again), again.sync.state().remembered], ['ok', true]);
  await again.sync.disconnect();
  assert.equal(indexedDB.rows.size, 0);
});
