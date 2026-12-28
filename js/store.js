// 기기 저장. localStorage를 만지는 유일한 파일이다.
// 저장에 실패해도 예외를 밖으로 던지지 않는다. 기록은 이 탭의 메모리에 남긴다.

export const CHARACTER_IDS = ['hedgehog', 'whale', 'turtle', 'rabbit'];
export const THEME_IDS = ['plain', 'forest', 'sea', 'night'];
export const EFFECT_IDS = ['xylo', 'bubble', 'box', 'off'];
export const SONG_IDS = ['walk', 'hop', 'star', 'off'];
const SOUND = { fx: 'xylo', fxVolume: 80, song: 'off', songVolume: 40, inPlay: false }; // 고르기 전의 소리
export const MAX_SETS = 2000;

const META = 'mp1:meta';
const SET = 'mp1:set:';
const REMOTE = 'mp1:remote';
const SYNC = 'mp1:sync';
const STATES = ['active', 'pending', 'synced', 'conflict'];
const BEAT_EVERY = 10_000;
const BEAT_DEAD = 60_000;

// ── 기록 규격 (SPEC §8) ──

const V1_KEYS = ['v', 'id', 'p', 'at', 'kind', 'mode', 'lv', 'q', 'sec', 'done'];
// v 2에서 마지막 정답 시각 end가 생겼다. v 1도 계속 읽는다.
const RECORD_KEYS = { 1: V1_KEYS, 2: [...V1_KEYS, 'end'] };
const ITEM_KEYS = ['t', 'a', 'b', 'w', 'h', 'ds', 'r'];
const MODE_TYPES = {
  calc: { add: ['+'], sub: ['-'], mix: ['+', '-'] },
  bond: { split: ['s'], join: ['j'], mix: ['s', 'j'] },
};
// 가르기와 모으기를 나누기 전의 관계도 기록은 mode가 null이다. 계속 읽는다.
const typesOf = (kind, mode) => {
  if (kind === 'bond' && mode === null) return MODE_TYPES.bond.mix;
  return Object.hasOwn(MODE_TYPES, kind) && Object.hasOwn(MODE_TYPES[kind], mode) ? MODE_TYPES[kind][mode] : null;
};
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const YEAR_9999 = 253_402_300_799_999;

const isInt = (n, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max;
const hasExactly = (o, keys) =>
  o !== null && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

function isItem(q, { kind, mode, lv }) {
  if (!hasExactly(q, ITEM_KEYS)) return false;
  if (!typesOf(kind, mode).includes(q.t) || !isInt(q.a, 0, 10) || !isInt(q.b, 0, 10)) return false;
  const lim = lv === 1 ? 5 : 10;
  if (q.t === '+') {
    if (q.a + q.b > lim) return false;
  } else if (q.b > q.a || q.a > lim) return false;
  if (kind === 'bond' && !(lv === 3 ? [5, 10] : [lim]).includes(q.a)) return false;
  return isInt(q.w, 0) && isInt(q.h, 0, 2) && !(q.h === 2 && q.w === 0) && isInt(q.ds, 0) && isInt(q.r, 0, 1);
}

export function isRecord(r) {
  return (
    (r?.v === 1 || r?.v === 2) &&
    hasExactly(r, RECORD_KEYS[r.v]) &&
    typeof r.id === 'string' &&
    UUID_V4.test(r.id) &&
    CHARACTER_IDS.includes(r.p) &&
    isInt(r.at, 1, YEAR_9999) &&
    (r.v === 1 || isInt(r.end, r.at, YEAR_9999)) &&
    typesOf(r.kind, r.mode) !== null &&
    isInt(r.lv, 1, 3) &&
    Array.isArray(r.q) &&
    isInt(r.q.length, 1, 10) &&
    r.q.every((q) => isItem(q, r)) &&
    isInt(r.sec, 0) &&
    r.done === (r.q.length === 10 ? 1 : 0)
  );
}

// 필드 순서와 무관하게 같은 기록이면 같은 문자열이 된다.
export const canonical = (r) =>
  JSON.stringify([...RECORD_KEYS[r.v].filter((k) => k !== 'q').map((k) => r[k]), r.q.map((q) => ITEM_KEYS.map((k) => q[k]))]);

export const pathOf = (r) => `sets/${r.p}/${new Date(r.at).toISOString().slice(0, 7)}/${r.id}.json`;

const older = (x, y) => x.record.at - y.record.at || (x.record.id < y.record.id ? -1 : 1);
const isQuota = (e) => /quota/i.test(e?.name ?? '') || e?.code === 22 || e?.code === 1014;

// storage는 localStorage나 null, locks는 navigator.locks나 undefined다.
export function createStore({ storage, locks, wall, runId, every = (fn, ms) => setInterval(fn, ms) }) {
  const memory = new Map(); // 기기에 쓰지 못한 세트
  let memoryMeta = null;
  let healthy = storage !== null;
  const held = new Map(); // 이 탭이 진행 중인 세트 → 잠금을 푸는 함수

  // ── 낮은 수준의 읽기와 쓰기 ──

  function readJson(key) {
    try {
      const text = storage?.getItem(key);
      return text == null ? undefined : JSON.parse(text);
    } catch {
      return null; // 읽을 수 없는 값
    }
  }

  function remove(key) {
    try {
      storage?.removeItem(key);
    } catch {
      /* 지우지 못해도 다음 정리 때 다시 시도한다 */
    }
  }

  // 용량이 모자라면 전송이 확인된 오래된 세트를 필요한 만큼만 지우고 한 번 더 쓴다.
  function write(key, value, { evict = true } = {}) {
    const text = JSON.stringify(value);
    try {
      storage.setItem(key, text);
      healthy = true;
      return true;
    } catch (error) {
      if (storage && evict && isQuota(error)) {
        let need = key.length + text.length;
        for (const old of storedEntries().filter((e) => e.state === 'synced').sort(older)) {
          if (need <= 0) break;
          const oldKey = SET + old.record.id;
          if (oldKey === key) continue;
          need -= oldKey.length + JSON.stringify(old).length;
          remove(oldKey);
        }
        try {
          storage.setItem(key, text);
          healthy = true;
          return true;
        } catch {
          /* 아래에서 실패로 처리한다 */
        }
      }
      healthy = false;
      return false;
    }
  }

  function setKeys() {
    const keys = [];
    try {
      for (let i = 0; i < (storage?.length ?? 0); i++) {
        const key = storage.key(i);
        if (key?.startsWith(SET)) keys.push(key);
      }
    } catch {
      healthy = false;
    }
    return keys;
  }

  const isEntry = (e, id) => STATES.includes(e?.state) && isRecord(e.record) && e.record.id === id;

  function read(id) {
    if (memory.has(id)) return memory.get(id);
    const entry = readJson(SET + id);
    return isEntry(entry, id) ? entry : undefined;
  }

  const storedEntries = () =>
    setKeys()
      .map((key) => [readJson(key), key.slice(SET.length)])
      .filter(([entry, id]) => isEntry(entry, id))
      .map(([entry]) => entry);

  function entries() {
    return [...storedEntries().filter((e) => !memory.has(e.record.id)), ...memory.values()];
  }

  function put(entry, options) {
    const { id } = entry.record;
    if (write(SET + id, entry, options)) {
      memory.delete(id);
      for (const [other, kept] of memory) {
        if (!write(SET + other, kept, { evict: false })) break;
        memory.delete(other);
      }
      return true;
    }
    memory.set(id, entry);
    return false;
  }

  // ── 설정 ──

  function meta() {
    if (memoryMeta) return memoryMeta;
    const raw = readJson(META);
    const profiles = {};
    for (const id of CHARACTER_IDS) {
      const { lv, theme, sound } = raw?.profiles?.[id] ?? {};
      profiles[id] = {};
      if (isInt(lv, 1, 3)) profiles[id].lv = lv;
      if (THEME_IDS.includes(theme)) profiles[id].theme = theme;
      if (sound) profiles[id].sound = soundOf(sound);
    }
    const active = Array.isArray(raw?.active) ? CHARACTER_IDS.filter((id) => raw.active.includes(id)) : [];
    return { v: 1, active: active.length ? active : ['rabbit'], profiles };
  }

  function saveMeta(next) {
    // 더 새로운 앱이 쓴 설정은 덮어쓰지 않는다.
    const newer = readJson(META)?.v > 1;
    memoryMeta = !newer && write(META, next) ? null : next;
  }

  function soundOf(raw) {
    const volume = (n, usual) => (isInt(n, 0, 100) ? n : usual);
    return {
      fx: EFFECT_IDS.includes(raw?.fx) ? raw.fx : SOUND.fx,
      fxVolume: volume(raw?.fxVolume, SOUND.fxVolume),
      song: SONG_IDS.includes(raw?.song) ? raw.song : SOUND.song,
      songVolume: volume(raw?.songVolume, SOUND.songVolume),
      inPlay: raw?.inPlay === true,
    };
  }

  // ── 진행 중인 세트의 잠금 ──

  function closeIfActive(id) {
    const entry = read(id);
    if (entry?.state !== 'active') return false;
    put({ state: 'pending', record: entry.record });
    return true;
  }

  function closeDeadRuns() {
    let closed = false;
    for (const { state, run, beat, record } of storedEntries()) {
      if (state !== 'active' || held.has(record.id) || run === runId) continue;
      if (Math.abs(wall() - (beat ?? 0)) > BEAT_DEAD) closed = closeIfActive(record.id) || closed;
    }
    return closed;
  }

  const store = {
    activeCharacters: () => meta().active,

    // 마지막 하나는 끌 수 없다.
    setCharacterActive(id, on) {
      const next = meta();
      const active = CHARACTER_IDS.filter((c) => (c === id ? on : next.active.includes(c)));
      if (!active.length) return false;
      saveMeta({ ...next, active });
      return true;
    },

    // 고른 단계가 없으면 가장 최근 기록의 단계, 그것도 없으면 1이다.
    level(p) {
      const chosen = meta().profiles[p].lv;
      if (chosen) return chosen;
      const latest = entries().filter((e) => e.record.p === p).sort(older).at(-1);
      return latest?.record.lv ?? 1;
    },

    setLevel(p, lv) {
      const next = meta();
      next.profiles[p].lv = lv;
      saveMeta(next);
    },

    theme: (p) => meta().profiles[p].theme ?? 'plain',

    setTheme(p, theme) {
      const next = meta();
      next.profiles[p].theme = theme;
      saveMeta(next);
    },

    sound: (p) => meta().profiles[p].sound ?? { ...SOUND },

    setSound(p, change) {
      const next = meta();
      next.profiles[p].sound = soundOf({ ...store.sound(p), ...change });
      saveMeta(next);
    },

    // ── 세트 ──

    // 세트를 시작할 때 부른다. 다른 탭이 이 세트를 닫거나 보내지 못하게 한다.
    begin(id) {
      held.set(id, () => {});
      locks
        ?.request(SET + id, () => new Promise((release) => (held.has(id) ? held.set(id, release) : release())))
        .catch(() => {});
    },

    // 문제를 맞힐 때마다 부른다. 'saved', 'memory'(이 탭에만 있음),
    // 'closed'(다른 탭이 이미 닫아 쓰지 않음) 중 하나를 돌려준다.
    saveActive(record) {
      const before = read(record.id);
      if (before && before.state !== 'active') return 'closed';
      const entry = { state: 'active', record };
      if (!locks) Object.assign(entry, { run: runId, beat: wall() });
      return put(entry) ? 'saved' : 'memory';
    },

    // 완료하거나 홈으로 나갈 때 부른다. 보낼 기록이 생기면 true
    close(id) {
      const closed = closeIfActive(id);
      held.get(id)?.();
      held.delete(id);
      store.trim();
      return closed;
    },

    // 앱을 열 때 한 번 부른다. 끝난 탭의 세트를 미완료로 닫고, 닫을 때마다 알린다.
    recover(onClosed) {
      if (locks) {
        for (const { state, record } of storedEntries()) {
          if (state !== 'active') continue;
          locks
            .request(SET + record.id, () => {
              if (closeIfActive(record.id)) onClosed();
            })
            .catch(() => {});
        }
        return;
      }
      const sweep = () => {
        for (const id of held.keys()) {
          const entry = read(id);
          if (entry?.state === 'active') put({ ...entry, run: runId, beat: wall() });
        }
        if (closeDeadRuns()) onClosed();
      };
      sweep();
      every(sweep, BEAT_EVERY);
    },

    // 전송이 확인된 오래된 세트부터 한도를 넘은 만큼만 기기에서 지운다.
    trim() {
      let over = setKeys().length - MAX_SETS;
      if (over <= 0) return;
      for (const old of storedEntries().filter((e) => e.state === 'synced').sort(older)) {
        if (over-- <= 0) break;
        remove(SET + old.record.id);
      }
    },

    // ── 동기화가 쓰는 함수 ──

    get: read,
    pending: () => entries().filter((e) => e.state === 'pending').sort(older).map((e) => e.record),

    markSynced(id) {
      const entry = read(id);
      if (entry) put({ state: 'synced', record: entry.record });
    },

    // 같은 id의 다른 내용은 양쪽을 모두 남긴다. 읽을 수 없는 원격 내용이면 remote는 null이다.
    markConflict(id, remote) {
      const entry = read(id);
      if (entry) put({ state: 'conflict', record: entry.record, remote });
    },

    // 원격에서 받은 올바른 기록을 합친다. 'added', 'same', 'conflict', 'full'(저장 공간 부족)
    mergeRemote(record) {
      const entry = read(record.id);
      if (!entry) {
        if (write(SET + record.id, { state: 'synced', record }, { evict: false })) return 'added';
        return 'full';
      }
      if (canonical(entry.record) === canonical(record)) {
        if (entry.state === 'pending' || entry.state === 'conflict') store.markSynced(record.id);
        return 'same';
      }
      if (entry.state !== 'active') store.markConflict(record.id, record);
      return 'conflict';
    },

    // 확인을 마친 원격 경로 → blob SHA
    remoteShas() {
      const raw = readJson(REMOTE);
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    },
    saveRemoteShas: (map) => write(REMOTE, map),

    // 마지막 상태처럼 비밀이 아닌 값만 넣는다.
    syncState() {
      const raw = readJson(SYNC);
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    },
    saveSyncState: (state) => write(SYNC, state),

    // ── 보호자 화면 ──

    status() {
      const list = entries();
      const count = (state) => list.filter((e) => e.state === state).length;
      return {
        healthy: healthy && memory.size === 0 && memoryMeta === null,
        total: list.length,
        pending: count('pending') + count('active'),
        conflict: count('conflict'),
        damaged: setKeys().length + [...memory.keys()].filter((id) => readJson(SET + id) === undefined).length - list.length,
      };
    },
  };
  return store;
}
