// 학습 규칙. 화면, 저장, 네트워크를 모른다. 난수와 시계는 밖에서 받는다.
// 문제는 { t, a, b, lim }이다. t는 '+', '-', 's'(가르기), 'j'(모으기).
// 계산은 a와 b가 두 수, 관계도는 a가 전체이고 b가 주어진 부분이다.

export const SET_SIZE = 10;
export const START_LOCK = 400;
export const WRONG_LOCK = 800;
export const PRAISE = 1000;
export const REVIEW_GAP = 3;

export const TYPE_NAMES = { '+': '덧셈', '-': '뺄셈', s: '가르기', j: '모으기' };

const isBond = (p) => p.t === 's' || p.t === 'j';
export const answerOf = (p) => (p.t === '+' ? p.a + p.b : p.a - p.b);
export const hasZero = (p) => p.a === 0 || p.b === 0 || answerOf(p) === 0;
const keyOf = (p) => `${p.t}:${p.lim}:${p.a}:${p.b}`;

export function candidates(t, lim) {
  const list = [];
  if (t === 's' || t === 'j') {
    for (let b = 0; b <= lim; b++) list.push({ t, a: lim, b, lim });
    return list;
  }
  for (let a = 0; a <= lim; a++) {
    const top = t === '+' ? lim - a : a;
    for (let b = 0; b <= top; b++) list.push({ t, a, b, lim });
  }
  return list;
}

const ONLY = { add: '+', sub: '-', split: 's', join: 'j' };

// 세트의 열 자리에 기본 유형과 범위를 정한다. 혼합은 두 유형을 5개씩,
// 관계도 3단계는 전체 5와 10을 5개씩 넣고 순서를 섞는다.
export function layoutFor({ kind, mode, lv }, random) {
  const pair = kind === 'bond' ? ['s', 'j'] : ['+', '-'];
  const slots = Array.from({ length: SET_SIZE }, (_, i) => ({
    t: ONLY[mode] ?? pair[i < 5 ? 0 : 1],
    lim: lv === 1 ? 5 : kind === 'bond' && lv === 3 ? [5, 10][i % 2] : 10,
  }));
  for (let i = slots.length - 1; i > 0; i--) {
    const k = Math.floor(random() * (i + 1));
    [slots[i], slots[k]] = [slots[k], slots[i]];
  }
  return slots;
}

// 0이 들어간 새 문제의 세트별 한도. 한 유형만 풀면 2개, 섞으면 유형마다 1개다.
// 관계도 3단계에서 한 유형만 풀 때는 전체 5와 10마다 1개다.
function zeroRule({ kind, mode, lv }) {
  if (mode === 'mix') return { cap: 1, group: (p) => p.t };
  if (kind === 'bond' && lv === 3) return { cap: 1, group: (p) => p.lim };
  return { cap: 2, group: (p) => p.t };
}

// 숫자를 한자어로 읽을 때의 받침에 맞춘다. 2, 4, 5, 9만 받침이 없다.
const noFinal = (n) => [2, 4, 5, 9].includes(n);
const eul = (n) => `${n}${noFinal(n) ? '를' : '을'}`;
const gwa = (n) => `${n}${noFinal(n) ? '와' : '과'}`;
const iga = (n) => `${n}${noFinal(n) ? '가' : '이'}`;

export function questionOf(p) {
  if (p.t === '+') return '모두 몇 개일까?';
  if (p.t === '-') return '몇 개 남을까?';
  if (p.t === 's') return `${eul(p.a)} ${gwa(p.b)} 몇으로 가를까?`;
  return `${gwa(p.b)} 몇을 모으면 ${iga(p.a)} 될까?`;
}

export function equationOf(p) {
  const x = answerOf(p);
  if (p.t === '+') return `${p.a} + ${p.b} = ${x}`;
  if (p.t === 'j') return `${p.b} + ${x} = ${p.a}`;
  return `${p.a} − ${p.b} = ${x}`;
}

const zeroText = (t) =>
  t === '+' ? '아무것도 없으면 0이야' : t === 'j' ? '더 넣을 게 없으면 0이야' : '남은 게 없으면 0이야';

// 힌트 칸. shape: dot ●, tri ▲, ring ○, struck 빗금 점, null 빈칸
export function hintCells(p) {
  const x = answerOf(p);
  return Array.from({ length: p.lim }, (_, i) => {
    if (p.t === '+') {
      if (i < p.a) return { shape: 'dot', target: true };
      if (i < p.a + p.b) return { shape: 'tri', target: true };
    } else if (p.t === '-') {
      if (i < x) return { shape: 'dot', target: true };
      if (i < p.a) return { shape: 'struck', target: false };
    } else if (p.t === 's') {
      return i < p.b ? { shape: 'dot', grouped: true, target: false } : { shape: 'dot', target: true };
    } else {
      return i < p.b ? { shape: 'dot', target: false } : { shape: 'ring', target: true };
    }
    return { shape: null, target: false };
  });
}

// 홈에서 시작해 홈으로 돌아갈 때까지의 진행.
// now는 단조 증가 밀리초, wall은 UTC 밀리초를 돌려준다.
// pickNew(후보, 자리)는 시험에서 새 문제를 지정할 때만 쓴다.
export function createGame({ p, kind, mode, lv, random, now, wall, newId, pickNew }) {
  let pausedAt = null;
  let pausedTotal = 0;
  const active = () => (pausedAt ?? now()) - pausedTotal;

  let n = 0; // 홈에서 시작한 뒤의 연속 번호
  const due = new Map(); // 연속 번호 → 복습 문제
  const zero = zeroRule({ kind, mode, lv });
  let layout, used, zeros, record, setStart, recordStart;
  let phase; // ask, praise, result
  let cur; // 현재 문제의 상태
  let until; // 잠금이나 칭찬이 끝나는 시각
  let pos;
  let firstTry; // 첫 유효 입력이 정답인 자리 수. 기록이 나뉘어도 세트 전체를 센다.
  let serial = 0; // 잠금, 문제 전환, 중단마다 바뀐다. 누르던 입력을 버리는 데 쓴다.

  function newRecord(startedAt) {
    recordStart = startedAt;
    const at = wall();
    record = { v: 2, id: newId(), p, at, end: at, kind, mode, lv, q: [], sec: 0, done: 0 };
  }

  function startSet() {
    layout = layoutFor({ kind, mode, lv }, random);
    used = new Set();
    zeros = {};
    pos = 0;
    firstTry = 0;
    setStart = active();
    newRecord(setStart);
    showNext();
  }

  function drawNew(slot) {
    const waiting = new Set([...due.values()].map(keyOf));
    const all = candidates(slot.t, slot.lim);
    const last = cur && keyOf(cur.problem); // 방금 푼 문제를 바로 또 내지 않는다
    const left = () =>
      all.filter((c) => {
        const key = keyOf(c);
        return key !== last && !used.has(key) && !waiting.has(key) && !(hasZero(c) && zeros[zero.group(c)] >= zero.cap);
      });
    let pool = left();
    if (!pool.length) {
      // 전체 5의 가르기만이나 모으기만은 후보가 6개뿐이라 열 자리를 채우지 못한다. 다 냈으면 다시 쓴다.
      for (const c of all) used.delete(keyOf(c));
      pool = left();
    }
    const picked = pickNew?.(pool, pos) ?? pool[Math.floor(random() * pool.length)];
    used.add(keyOf(picked));
    if (hasZero(picked)) zeros[zero.group(picked)] = (zeros[zero.group(picked)] ?? 0) + 1;
    return picked;
  }

  function showNext() {
    n += 1;
    pos += 1;
    const review = due.has(n);
    const problem = review ? due.get(n) : drawNew(layout[pos - 1]);
    due.delete(n);
    phase = 'ask';
    until = active() + START_LOCK;
    serial += 1;
    cur = { problem, review, openAt: until, wrong: 0, hint: false, h: 0, ds: null, checked: new Set() };
  }

  const locked = () => pausedAt !== null || phase !== 'ask' || active() < until;

  function feedback() {
    if (phase !== 'ask') return { ok: true, text: '잘했어!' };
    if (cur.wrong === 0) return null;
    if (cur.wrong === 1) return { ok: false, text: '다시 생각해 볼까?' };
    if (answerOf(cur.problem) === 0) return { ok: false, text: zeroText(cur.problem.t) };
    return { ok: false, text: cur.wrong === 2 ? '하나씩 짚어 보자' : '같은 숫자를 눌러 봐' };
  }

  const game = {
    // 지금 누르기 시작할 수 있으면 표를, 잠겨 있으면 null을 준다.
    inputToken: () => (locked() ? null : serial),

    answer(value, token) {
      if (token === null || token !== serial || locked()) return 'ignored';
      const at = active();
      if (cur.ds === null) cur.ds = Math.floor((at - cur.openAt) / 100);
      serial += 1;
      if (value !== answerOf(cur.problem)) {
        cur.wrong += 1;
        if (cur.wrong >= 2) cur.hint = true;
        until = at + WRONG_LOCK;
        return 'wrong';
      }
      const { t, a, b } = cur.problem;
      record.q.push({ t, a, b, w: cur.wrong, h: cur.h, ds: cur.ds, r: cur.review ? 1 : 0 });
      record.end = Math.max(record.end, wall()); // 기기 시계가 도중에 뒤로 가도 줄어들지 않는다
      record.sec = Math.floor((at - recordStart) / 1000);
      record.done = record.q.length === SET_SIZE ? 1 : 0;
      cur.solvedAt = at;
      if (cur.wrong === 0) firstTry += 1;
      if (!cur.review && cur.wrong > 0) due.set(n + REVIEW_GAP, cur.problem);
      phase = 'praise';
      until = at + PRAISE;
      return 'correct';
    },

    openHint() {
      if (phase !== 'ask' || pausedAt !== null || cur.hint) return false;
      cur.hint = true;
      cur.h = cur.wrong === 0 ? 1 : 2;
      return true;
    },

    check(i) {
      if (phase !== 'ask' || pausedAt !== null || !cur.hint) return false;
      if (!hintCells(cur.problem)[i]?.target || cur.checked.has(i)) return false;
      cur.checked.add(i);
      return true;
    },

    // 칭찬 시간이 끝났으면 다음 문제나 결과로 넘어간다.
    tick() {
      if (pausedAt !== null || phase !== 'praise' || active() < until) return false;
      if (pos === SET_SIZE) phase = 'result';
      else showNext();
      return true;
    },

    // 다음 화면 변화까지 남은 시간. 기다릴 것이 없으면 null
    msToNext() {
      if (pausedAt !== null || phase === 'result') return null;
      const left = until - active();
      if (phase === 'praise') return Math.max(0, left);
      return left > 0 ? left : null;
    },

    pause() {
      if (pausedAt !== null) return;
      pausedAt = now();
      serial += 1;
    },

    resume() {
      if (pausedAt === null) return;
      pausedTotal += now() - pausedAt;
      pausedAt = null;
    },

    again() {
      if (phase === 'result') startSet();
    },

    // 다른 탭이 세트를 이미 닫았을 때, 방금 푼 문제부터 새 기록에 담는다.
    splitRecord() {
      const last = record.q.at(-1);
      newRecord(cur.solvedAt);
      record.q.push(last);
      return game.record();
    },

    record: () => structuredClone(record),

    view: () => ({
      phase,
      pos,
      review: cur.review,
      problem: cur.problem,
      answer: answerOf(cur.problem),
      stars: pos - (phase === 'ask' ? 1 : 0),
      locked: locked(),
      wrong: cur.wrong,
      solved: phase !== 'ask',
      reveal: phase === 'ask' && cur.wrong >= 3,
      hint: cur.hint,
      checked: cur.checked,
      feedback: feedback(),
      line:
        isBond(cur.problem) && (phase !== 'ask' || cur.wrong >= 3) ? equationOf(cur.problem) : questionOf(cur.problem),
      firstTry,
      elapsed: active() - setStart,
      seconds: Math.floor(((cur.solvedAt ?? active()) - setStart) / 1000), // 마지막 정답까지
    }),
  };

  startSet();
  return game;
}
