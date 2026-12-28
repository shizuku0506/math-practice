import test from 'node:test';
import assert from 'node:assert/strict';
import { canonical, createStore, isRecord, MAX_SETS, pathOf } from '../js/store.js';
import { FakeLocks, FakeStorage, item, record, recordV1, settle } from './helpers.js';

const make = (options = {}) =>
  createStore({ storage: new FakeStorage(), locks: new FakeLocks(), wall: () => 1_800_000_000_000, runId: 'run-a', every: () => {}, ...options });
const raw = (storage, id) => JSON.parse(storage.getItem(`mp1:set:${id}`));

test('기록 규격 검사', () => {
  assert.ok(isRecord(record()));
  assert.ok(isRecord(record({ count: 3 })));
  const bond = (lv, a) => record({ kind: 'bond', mode: 'split', lv, count: 1, q: [item({ t: 's', a, b: 2 })] });
  assert.ok(isRecord(bond(1, 5)) && isRecord(bond(2, 10)) && isRecord(bond(3, 5)) && isRecord(bond(3, 10)));
  assert.ok(isRecord(recordV1()) && isRecord({ ...recordV1({ kind: 'bond', lv: 2, count: 1, q: [item({ t: 's', a: 10, b: 2 })] }), mode: null }), '이전 형식의 기록');
  assert.ok(isRecord(record({ at: 5000, end: 5000 })));
  const one = (over) => record({ count: 1, q: [item(over)] });
  const bad = {
    '빈 세트': record({ count: 0 }),
    '열한 문제': record({ count: 11 }),
    '완료 표시 불일치': record({ count: 3, done: 1 }),
    '모르는 필드': { ...record(), name: 'x' },
    '빠진 필드': (({ sec, ...rest }) => rest)(record()),
    '새 버전': record({ v: 3 }),
    'end 없는 v 2': { ...recordV1(), v: 2 },
    'end 있는 v 1': record({ v: 1 }),
    '시작보다 이른 종료': record({ at: 5000, end: 4999 }),
    '글자로 적힌 버전': record({ v: '2' }),
    'v4가 아닌 id': record({ id: '00000000-0000-1000-8000-000000000000' }),
    '모르는 캐릭터': record({ p: 'cat' }),
    '모드 없는 계산': record({ mode: null }),
    '가르기만에 모으기': record({ kind: 'bond', mode: 'split', lv: 1, count: 1, q: [item({ t: 'j', a: 5, b: 2 })] }),
    '종류와 다른 모드': record({ mode: 'split' }),
    '글자로 적힌 null': record({ kind: 'bond', mode: 'null', lv: 2, count: 1, q: [item({ t: 's', a: 10, b: 2 })] }),
    '모르는 종류': record({ kind: 'toString' }),
    '상속된 이름의 모드': record({ mode: 'constructor' }),
    '모드에 없는 연산': one({ t: '-', a: 2, b: 1 }),
    '상한 초과': one({ a: 3, b: 3 }),
    '음수 답': record({ mode: 'sub', count: 1, q: [item({ t: '-', a: 1, b: 2 })] }),
    '전체가 다른 관계도': bond(1, 10),
    '소수': one({ ds: 1.5 }),
    '문자열 수': one({ w: '1' }),
    '오답 없는 h=2': one({ h: 2, w: 0 }),
    '배열': [],
    null: null,
  };
  for (const [name, value] of Object.entries(bad)) assert.equal(isRecord(value), false, name);
});

test('경로는 UTC 월을 쓰고 비교는 필드 순서와 무관하다', () => {
  const r = record({ at: Date.UTC(2026, 11, 31, 23, 59) });
  assert.equal(pathOf(r), `sets/rabbit/2026-12/${r.id}.json`);
  const shuffled = Object.fromEntries(Object.entries(r).reverse());
  assert.equal(canonical(shuffled), canonical(r));
  assert.notEqual(canonical({ ...r, sec: 61 }), canonical(r));
  assert.notEqual(canonical({ ...r, end: r.end + 1 }), canonical(r));
  const v1 = recordV1();
  assert.equal(canonical(Object.fromEntries(Object.entries(v1).reverse())), canonical(v1));
});

test('A1 처음은 토끼만 켜고 캐릭터별 단계와 테마를 기억한다', () => {
  const storage = new FakeStorage();
  const store = make({ storage });
  assert.deepEqual(store.activeCharacters(), ['rabbit']);
  assert.equal(store.setCharacterActive('rabbit', false), false);
  store.setCharacterActive('whale', true);
  store.setLevel('rabbit', 2);
  store.setTheme('whale', 'sea');
  const again = make({ storage });
  assert.deepEqual(again.activeCharacters(), ['whale', 'rabbit']);
  assert.deepEqual([again.level('rabbit'), again.level('whale')], [2, 1]);
  assert.deepEqual([again.theme('rabbit'), again.theme('whale')], ['plain', 'sea']);
  again.setCharacterActive('whale', false);
  again.setCharacterActive('whale', true);
  assert.equal(make({ storage }).theme('whale'), 'sea', '껐다 켜도 설정이 남는다');
});

test('소리는 캐릭터마다 기억하고 모르는 값은 기본값으로 읽는다', () => {
  const storage = new FakeStorage();
  const usual = { fx: 'xylo', fxVolume: 80, song: 'off', songVolume: 40, inPlay: false };
  let store = make({ storage });
  assert.deepEqual(store.sound('rabbit'), usual);
  store.setSound('rabbit', { fx: 'box', fxVolume: 0 });
  store.setSound('rabbit', { song: 'star', inPlay: true });
  store.setTheme('rabbit', 'sea');
  store = make({ storage });
  assert.deepEqual(store.sound('rabbit'), { ...usual, fx: 'box', fxVolume: 0, song: 'star', inPlay: true });
  assert.deepEqual([store.sound('whale'), store.theme('rabbit')], [usual, 'sea']);
  storage.setItem('mp1:meta', JSON.stringify({ v: 1, active: ['rabbit'], profiles: { rabbit: { sound: { fx: 'drum', fxVolume: 101, song: 3, songVolume: '5', inPlay: 1 } } } }));
  assert.deepEqual(make({ storage }).sound('rabbit'), usual);
});

test('D10 모르는 설정 값은 기본값으로 읽고, 새 버전의 설정은 덮어쓰지 않는다', () => {
  const storage = new FakeStorage();
  storage.setItem('mp1:meta', JSON.stringify({ v: 1, active: ['cat'], profiles: { rabbit: { lv: 9, theme: 'neon' } } }));
  let store = make({ storage });
  assert.deepEqual([store.activeCharacters(), store.level('rabbit'), store.theme('rabbit')], [['rabbit'], 1, 'plain']);
  storage.setItem('mp1:meta', '{깨짐');
  store = make({ storage });
  assert.equal(store.theme('rabbit'), 'plain');
  store.setTheme('rabbit', 'night');
  assert.equal(make({ storage }).theme('rabbit'), 'night');
  const newer = JSON.stringify({ v: 2, active: ['whale'], profiles: {} });
  storage.setItem('mp1:meta', newer);
  store = make({ storage });
  store.setTheme('whale', 'sea');
  assert.equal(store.theme('whale'), 'sea');
  assert.equal(storage.getItem('mp1:meta'), newer);
});

test('단계를 고르지 않았으면 최근 기록에서 복원한다', () => {
  const store = make();
  store.mergeRemote(record({ lv: 2, at: 2000 }));
  store.mergeRemote(record({ lv: 3, at: 3000, q: [item()], done: 0 }));
  store.mergeRemote(record({ lv: 1, at: 1000 }));
  store.mergeRemote(record({ p: 'whale', lv: 2, at: 9000 }));
  assert.equal(store.level('rabbit'), 3);
  store.setLevel('rabbit', 1);
  assert.equal(store.level('rabbit'), 1);
});

test('A9 진행 중인 세트는 끝난 탭의 것만 미완료로 닫는다', async () => {
  const storage = new FakeStorage();
  const locks = new FakeLocks();
  const first = make({ storage, locks });
  const r = record({ count: 3 });
  first.begin(r.id);
  await settle();
  assert.equal(first.saveActive(r), 'saved');

  let closed = 0;
  const second = make({ storage, locks });
  second.recover(() => closed++);
  await settle();
  assert.equal(raw(storage, r.id).state, 'active', '살아 있는 탭의 세트는 그대로');
  assert.deepEqual(second.pending(), []);

  first.close(r.id);
  await settle();
  assert.equal(closed, 0, '원래 탭이 이미 닫았다');
  assert.deepEqual(second.pending(), [r]);

  const orphan = record({ count: 2 });
  storage.setItem(`mp1:set:${orphan.id}`, JSON.stringify({ state: 'active', record: orphan }));
  make({ storage, locks }).recover(() => closed++);
  await settle();
  assert.deepEqual([closed, raw(storage, orphan.id).state], [1, 'pending']);
});

test('잠금 기능이 없으면 60초 동안 소식이 없는 탭의 세트만 닫는다', () => {
  const storage = new FakeStorage();
  const clock = { t: 1_800_000_000_000 };
  const sweeps = [];
  const tab = (runId) => make({ storage, locks: undefined, runId, wall: () => clock.t, every: (fn) => sweeps.push(fn) });
  const a = tab('a');
  const b = tab('b');
  const r = record({ count: 1 });
  a.begin(r.id);
  a.saveActive(r);
  a.recover(() => {});
  b.recover(() => {});
  for (let i = 0; i < 9; i++) {
    clock.t += 10_000;
    sweeps.forEach((fn) => fn());
  }
  assert.equal(raw(storage, r.id).state, 'active');
  clock.t += 60_000;
  sweeps[1]();
  assert.equal(raw(storage, r.id).state, 'active', '정확히 60초는 아직 살아 있다');
  clock.t += 1;
  sweeps[1]();
  assert.equal(raw(storage, r.id).state, 'pending');
  assert.equal(a.saveActive({ ...r, q: [...r.q, item()] }), 'closed', '닫힌 세트에 다시 쓰지 않는다');
  assert.equal(raw(storage, r.id).record.q.length, 1);
  sweeps[0]();
  assert.equal(raw(storage, r.id).state, 'pending');
});

test('A10 저장이 거부되면 메모리에 남기고 계속한다', () => {
  for (const storage of [null, new FakeStorage({ denied: true })]) {
    const store = make({ storage });
    const r = record({ count: 1 });
    store.begin(r.id);
    assert.equal(store.saveActive(r), 'memory');
    assert.equal(store.saveActive({ ...r, q: [item(), item()] }), 'memory');
    store.close(r.id);
    assert.equal(store.pending()[0].q.length, 2);
    store.setTheme('rabbit', 'sea');
    assert.equal(store.theme('rabbit'), 'sea');
    const status = store.status();
    assert.deepEqual([status.healthy, status.total, status.pending, status.damaged], [false, 1, 1, 0]);
  }
});

test('A10 용량이 모자라면 확인된 오래된 것만 필요한 만큼 지운다', () => {
  const storage = new FakeStorage();
  const store = make({ storage });
  const old = [1, 2, 3, 4].map((at) => record({ at }));
  storage.setItem('other-app', 'keep');
  storage.setItem(`mp1:set:${old[0].id}`, JSON.stringify({ state: 'pending', record: old[0] }));
  old.slice(1).forEach((r) => store.mergeRemote(r));
  storage.capacity = [...storage.map].reduce((n, [k, v]) => n + k.length + v.length, 0) + 10;
  const next = record({ at: 5 });
  assert.equal(store.saveActive(next), 'saved');
  assert.equal(store.get(old[1].id), undefined);
  assert.ok(store.get(old[0].id) && store.get(old[2].id) && store.get(old[3].id));
  assert.equal(storage.getItem('other-app'), 'keep');

  storage.capacity = 0;
  storage.map.forEach((v, k) => k.startsWith('mp1:set:') && JSON.parse(v).state === 'synced' && storage.map.delete(k));
  const stuck = record({ at: 6 });
  assert.equal(store.saveActive(stuck), 'memory');
  assert.equal(store.status().healthy, false);
  storage.capacity = Infinity;
  store.saveActive(record({ at: 7 }));
  assert.equal(raw(storage, stuck.id).record.at, 6, '공간이 생기면 메모리에 있던 세트도 저장한다');
  assert.equal(store.status().healthy, true);
});

test('A10 2,001개면 전송이 확인된 가장 오래된 하나만 지운다', () => {
  const storage = new FakeStorage();
  const store = make({ storage });
  const list = Array.from({ length: MAX_SETS + 1 }, (_, i) => record({ at: 1000 + i, count: 1 }));
  list.forEach((r, i) => storage.setItem(`mp1:set:${r.id}`, JSON.stringify({ state: i === 0 ? 'pending' : 'synced', record: r })));
  store.trim();
  assert.equal(store.status().total, MAX_SETS);
  assert.ok(store.get(list[0].id), '미전송분은 남긴다');
  assert.equal(store.get(list[1].id), undefined);
  assert.ok(store.get(list[2].id));
});

test('A12 같은 기록은 한 번만 합치고 다른 내용은 양쪽을 남긴다', () => {
  const storage = new FakeStorage();
  const store = make({ storage });
  const r = record();
  assert.equal(store.mergeRemote(r), 'added');
  assert.equal(store.mergeRemote(structuredClone(r)), 'same');
  assert.equal(store.status().total, 1);
  const changed = { ...r, sec: 99 };
  assert.equal(store.mergeRemote(changed), 'conflict');
  const kept = raw(storage, r.id);
  assert.deepEqual([kept.state, kept.record.sec, kept.remote.sec], ['conflict', 60, 99]);
  assert.equal(store.status().conflict, 1);
  const waiting = record();
  store.saveActive(waiting);
  store.close(waiting.id);
  assert.equal(store.mergeRemote(waiting), 'same');
  assert.deepEqual(store.pending(), []);
});

test('손상된 세트는 지우지 않고 건너뛴다', () => {
  const storage = new FakeStorage();
  storage.setItem('mp1:set:x', '{깨짐');
  storage.setItem('mp1:set:y', JSON.stringify({ state: 'pending', record: { v: 9 } }));
  const store = make({ storage });
  store.mergeRemote(record());
  assert.deepEqual([store.status().total, store.status().damaged, store.pending()], [1, 2, []]);
  store.trim();
  assert.ok(storage.getItem('mp1:set:x') && storage.getItem('mp1:set:y'));
});
