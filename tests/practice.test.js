import test from 'node:test';
import assert from 'node:assert/strict';
import { answerOf, candidates, createGame, equationOf, hasZero, hintCells, layoutFor, questionOf } from '../js/practice.js';

// 재현 가능한 난수
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function setup(options = {}) {
  const clock = { t: 5000 };
  let id = 0;
  const game = createGame({
    p: 'rabbit',
    kind: 'calc',
    mode: 'add',
    lv: 1,
    random: seeded(options.seed ?? 1),
    now: () => clock.t,
    wall: () => 1_800_000_000_000 + clock.t,
    newId: () => `id-${++id}`,
    ...options,
  });
  const press = (v) => game.answer(v, game.inputToken());
  const wait = (ms) => {
    clock.t += ms;
    game.tick();
  };
  // 시작 잠금을 기다려 wrongs번 틀린 뒤 맞히고, 칭찬이 끝나 다음 화면이 될 때까지 간다.
  const solve = (wrongs = 0) => {
    wait(400);
    for (let i = 0; i < wrongs; i++) {
      assert.equal(press((game.view().answer + 1) % 11), 'wrong');
      wait(800);
    }
    const seen = game.view();
    assert.equal(press(seen.answer), 'correct');
    wait(1000);
    return seen;
  };
  return { game, clock, press, wait, solve };
}

const fixed = (...list) => {
  const queue = [...list];
  return () => queue.shift();
};

test('A2 후보 전수와 0 포함 개수', () => {
  for (const [lim, all, zeros] of [[5, 21, 11], [10, 66, 21]]) {
    for (const t of ['+', '-']) {
      const list = candidates(t, lim);
      assert.equal(list.length, all);
      assert.equal(list.filter(hasZero).length, zeros);
      assert.ok(list.every((p) => p.a >= 0 && p.b >= 0 && answerOf(p) >= 0 && answerOf(p) <= lim && p.a <= lim));
    }
  }
  const has = (t, lim, a, b) => candidates(t, lim).some((p) => p.a === a && p.b === b);
  assert.ok(!has('+', 5, 6, 4) && has('+', 10, 6, 4) && !has('+', 10, 8, 3) && !has('-', 10, 2, 3));
  const answers = [['+', 0, 0], ['+', 5, 0], ['+', 6, 4], ['-', 10, 0], ['-', 10, 10]].map(([t, a, b]) => answerOf({ t, a, b }));
  assert.deepEqual(answers, [0, 5, 10, 10, 0]);
});

test('A2 0을 우선으로 뽑아도 세트별 한도를 지키고 복습은 한도를 쓰지 않는다', () => {
  const zeroFirst = (pool) => pool.find(hasZero);
  for (const lv of [1, 2, 3]) {
    for (const [kind, mode, cap] of [['calc', 'add', 2], ['calc', 'sub', 2], ['calc', 'mix', 1], ['bond', 'split', 2], ['bond', 'join', 2], ['bond', 'mix', 1]]) {
      const { solve } = setup({ kind, mode, lv, pickNew: zeroFirst, seed: lv });
      const count = {};
      for (let i = 0; i < 10; i++) {
        const v = solve(1);
        if (!v.review && hasZero(v.problem)) count[v.problem.t] = (count[v.problem.t] ?? 0) + 1;
      }
      for (const c of Object.values(count)) assert.equal(c, cap);
      assert.equal(Object.keys(count).length, mode === 'mix' ? 2 : 1);
    }
  }
  const { solve } = setup({ mode: 'add', pickNew: zeroFirst });
  const seen = Array.from({ length: 10 }, (_, i) => solve(i < 2 ? 1 : 0));
  assert.equal(seen.filter((v) => v.review && hasZero(v.problem)).length, 2);
  assert.equal(seen.filter((v) => !v.review && hasZero(v.problem)).length, 2);
});

test('A2-1 모드별로 연산을 지키고 혼합은 5개씩', () => {
  for (const lv of [1, 2, 3]) {
    const add = setup({ mode: 'add', lv, seed: 10 + lv });
    const types = [];
    for (let set = 0; set < 2; set++) {
      for (let i = 0; i < 10; i++) types.push(add.solve(i % 3 === 0 ? 1 : 0).problem.t);
      add.game.again();
    }
    assert.deepEqual(types, Array(20).fill('+'));
    const sub = setup({ mode: 'sub', lv, seed: 20 + lv });
    assert.ok(Array.from({ length: 10 }, () => sub.solve()).every((v) => v.problem.t === '-' && !v.review));
    const mix = setup({ mode: 'mix', lv, seed: 30 + lv });
    const mixed = Array.from({ length: 10 }, () => mix.solve().problem.t);
    assert.equal(mixed.filter((t) => t === '+').length, 5);
  }
  const orders = new Set(Array.from({ length: 200 }, (_, i) => layoutFor({ kind: 'calc', mode: 'mix', lv: 1 }, seeded(i)).map((s) => s.t).join('')));
  assert.ok(orders.size > 100);
});

test('A3 관계도 후보, 답, 순서', () => {
  for (const t of ['s', 'j']) {
    for (const T of [5, 10]) {
      const list = candidates(t, T);
      assert.equal(list.length, T + 1);
      assert.equal(answerOf(list[0]), T);
      assert.equal(answerOf(list[T]), 0);
      assert.equal(hintCells(list[T]).filter((c) => c.target).length, 0);
      for (const p of list) assert.equal(hintCells(p).filter((c) => c.target).length, answerOf(p));
    }
  }
  const counts = (mode, lv) => {
    const { solve } = setup({ kind: 'bond', mode, lv });
    const count = {};
    for (let i = 0; i < 10; i++) {
      const { t, a } = solve().problem;
      count[t + a] = (count[t + a] ?? 0) + 1;
    }
    return count;
  };
  for (const [mode, t] of [['split', 's'], ['join', 'j']]) {
    assert.deepEqual([1, 2, 3].map((lv) => counts(mode, lv)), [{ [`${t}5`]: 10 }, { [`${t}10`]: 10 }, { [`${t}5`]: 5, [`${t}10`]: 5 }]);
  }
  assert.deepEqual([1, 2, 3].map((lv) => counts('mix', lv)), [{ s5: 5, j5: 5 }, { s10: 5, j10: 5 }, { s5: 3, s10: 2, j5: 2, j10: 3 }]);
  const orders = new Set(Array.from({ length: 200 }, (_, i) => layoutFor({ kind: 'bond', mode: 'mix', lv: 1 }, seeded(i)).map((s) => s.t).join('')));
  assert.ok(orders.size > 100);
});

test('전체 5의 가르기만·모으기만은 여섯 문제를 다 낸 뒤 다시 섞고, 바로 이어서 같은 문제를 내지 않는다', () => {
  for (const mode of ['split', 'join']) {
    const rnd = seeded(77);
    const { game, solve } = setup({ kind: 'bond', mode, lv: 1, random: rnd });
    const all = Array.from({ length: 10 }, () => solve().problem.b);
    assert.equal(new Set(all.slice(0, 6)).size, 6);
    assert.deepEqual(all.slice(6).sort(), [1, 2, 3, 4]);
    game.again();
    let last = null;
    for (let set = 0; set < 400; set++) {
      for (let i = 0; i < 10; i++) {
        const v = solve(rnd() < 0.6 ? 1 : 0);
        assert.notDeepEqual(v.problem, last);
        last = v.problem;
      }
      game.again();
    }
  }
});

test('질문의 조사와 완성된 식', () => {
  const q = (t, a, b) => questionOf({ t, a, b });
  assert.equal(q('s', 10, 7), '10을 7과 몇으로 가를까?');
  assert.equal(q('j', 10, 7), '7과 몇을 모으면 10이 될까?');
  assert.equal(q('s', 5, 2), '5를 2와 몇으로 가를까?');
  assert.equal(q('j', 5, 4), '4와 몇을 모으면 5가 될까?');
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((b) => q('s', 10, b).slice(4, 5 + String(b).length)),
    ['0과', '1과', '2와', '3과', '4와', '5와', '6과', '7과', '8과', '9와', '10과']);
  assert.equal(equationOf({ t: 's', a: 10, b: 7 }), '10 − 7 = 3');
  assert.equal(equationOf({ t: 'j', a: 10, b: 7 }), '7 + 3 = 10');
});

test('힌트 그림의 모양', () => {
  const shapes = (p) => hintCells(p).map((c) => (c.shape ? `${c.shape}${c.grouped ? '*' : ''}${c.target ? '!' : ''}` : '-'));
  assert.deepEqual(shapes({ t: '+', a: 2, b: 1, lim: 5 }), ['dot!', 'dot!', 'tri!', '-', '-']);
  assert.deepEqual(shapes({ t: '-', a: 4, b: 1, lim: 5 }), ['dot!', 'dot!', 'dot!', 'struck', '-']);
  assert.deepEqual(shapes({ t: 's', a: 5, b: 3, lim: 5 }), ['dot*', 'dot*', 'dot*', 'dot!', 'dot!']);
  assert.deepEqual(shapes({ t: 'j', a: 5, b: 3, lim: 5 }), ['dot', 'dot', 'dot', 'ring!', 'ring!']);
  assert.equal(hintCells({ t: '+', a: 1, b: 1, lim: 10 }).length, 10);
});

test('A4 잠금, 체크, 초기화, 세 자리 뒤 복습', () => {
  const { game, press, wait, solve } = setup({ kind: 'bond', mode: 'mix', lv: 2, pickNew: fixed({ t: 's', a: 10, b: 6, lim: 10 }) });
  wait(200);
  assert.equal(press(4), 'ignored');
  assert.ok(game.openHint());
  assert.ok(game.check(6) && game.check(7));
  assert.ok(!game.check(7) && !game.check(0), '재탭과 대상 외 탭은 무시');
  assert.equal(game.view().checked.size, 2);
  wait(200);
  assert.equal(press(3), 'wrong');
  wait(300);
  assert.equal(press(4), 'ignored');
  wait(500);
  assert.equal(game.view().checked.size, 2);
  assert.equal(press(4), 'correct');
  assert.equal(game.view().stars, 1);
  wait(1000);
  const next = game.view();
  assert.deepEqual([next.pos, next.hint, next.checked.size, next.wrong, next.feedback, next.reveal], [2, false, 0, 0, null, false]);
  assert.deepEqual(game.record().q[0], { t: 's', a: 10, b: 6, w: 1, h: 1, ds: 0, r: 0 });
  solve();
  solve();
  const again = game.view();
  assert.ok(again.review);
  assert.deepEqual([again.pos, again.problem.b], [4, 6]);
});

test('누르기 시작이 잠금 중이거나 문제가 바뀌면 버린다', () => {
  const { game, clock, wait } = setup({ pickNew: fixed({ t: '+', a: 2, b: 1, lim: 5 }, { t: '+', a: 2, b: 1, lim: 5 }) });
  const early = game.inputToken();
  assert.equal(early, null);
  wait(400);
  assert.equal(game.answer(3, early), 'ignored');
  const token = game.inputToken();
  assert.equal(game.answer(9, token), 'wrong');
  wait(800);
  assert.equal(game.answer(3, token), 'ignored', '잠금 전에 누른 표는 쓸 수 없다');
  const held = game.inputToken();
  game.pause();
  clock.t += 100;
  game.resume();
  assert.equal(game.answer(3, held), 'ignored', '중단 전 누른 입력은 취소');
  assert.equal(game.answer(3, game.inputToken()), 'correct');
});

test('A5 오답 단계와 0 전용 문구', () => {
  for (const manual of [false, true]) {
    const { game, press, wait } = setup({ kind: 'bond', mode: 'mix', lv: 2, pickNew: fixed({ t: 'j', a: 10, b: 7, lim: 10 }) });
    wait(400);
    if (manual) game.openHint();
    assert.equal(press(10), 'wrong');
    assert.equal(press(10), 'ignored');
    assert.deepEqual([game.view().wrong, game.view().feedback.text, game.view().hint], [1, '다시 생각해 볼까?', manual]);
    wait(800);
    press(10);
    let v = game.view();
    assert.deepEqual([v.hint, v.feedback.text, v.reveal, v.line], [true, '하나씩 짚어 보자', false, '7과 몇을 모으면 10이 될까?']);
    assert.equal(hintCells(v.problem).filter((c) => c.shape === 'ring').length, 3);
    wait(800);
    press(10);
    v = game.view();
    assert.deepEqual([v.reveal, v.line, v.answer, v.feedback.text], [true, '7 + 3 = 10', 3, '같은 숫자를 눌러 봐']);
    wait(800);
    assert.equal(press(10), 'wrong');
    assert.equal(game.view().stars, 0);
    wait(800);
    assert.equal(press(3), 'correct');
    assert.deepEqual([game.view().reveal, game.view().line], [false, '7 + 3 = 10']);
    assert.deepEqual([game.record().q[0].w, game.record().q[0].h], [4, manual ? 1 : 0]);
  }
  const zero = [
    [{ t: '+', a: 0, b: 0, lim: 5 }, '아무것도 없으면 0이야'],
    [{ t: '-', a: 5, b: 5, lim: 5 }, '남은 게 없으면 0이야'],
    [{ t: 's', a: 5, b: 5, lim: 5 }, '남은 게 없으면 0이야'],
    [{ t: 'j', a: 5, b: 5, lim: 5 }, '더 넣을 게 없으면 0이야'],
  ];
  for (const [p, text] of zero) {
    const { game, press, wait } = setup({ pickNew: fixed(p) });
    wait(400);
    press(1);
    assert.equal(game.view().feedback.text, '다시 생각해 볼까?');
    wait(800);
    press(1);
    assert.equal(game.view().feedback.text, text);
    wait(800);
    press(1);
    assert.deepEqual([game.view().feedback.text, game.view().reveal, game.view().answer], [text, true, 0]);
  }
});

test('첫 오답 뒤에 연 수동 힌트는 2로 남는다', () => {
  const { game, press, wait } = setup({ pickNew: fixed({ t: '+', a: 2, b: 1, lim: 5 }) });
  wait(400);
  press(9);
  game.openHint();
  wait(800);
  press(3);
  assert.equal(game.record().q[0].h, 2);
});

test('A6 복습 자리와 세트 경계', () => {
  const { game, solve } = setup({ mode: 'add', lv: 1, seed: 7 });
  const first = Array.from({ length: 10 }, (_, i) => solve([2, 5, 8, 9, 10].includes(i + 1) ? 1 : 0));
  assert.equal(game.view().phase, 'result');
  assert.ok(first[4].review);
  assert.deepEqual(first[4].problem, first[1].problem);
  assert.ok([6, 7, 8, 9, 10].every((pos) => !first[pos - 1].review && first[pos - 1].problem.t === '+'));
  assert.equal(game.view().firstTry, 5);
  const firstId = game.record().id;
  game.again();
  assert.notEqual(game.record().id, firstId);
  assert.equal(game.record().q.length, 0);
  const second = Array.from({ length: 10 }, (_, i) => solve(i < 3 ? 1 : 0));
  assert.deepEqual(second.slice(0, 3).map((v) => v.problem), first.slice(7).map((v) => v.problem));
  assert.ok(second.slice(3).every((v) => !v.review), '복습 오답은 다시 예약하지 않는다');
});

test('A7 숨김 시간 제외와 남은 잠금 유지', () => {
  const { game, clock, press, wait } = setup();
  for (let i = 0; i < 9; i++) {
    wait(400);
    press(game.view().answer);
    wait(1000);
  }
  const spent = 9 * 1400;
  wait(1000);
  game.pause();
  clock.t += 10_000;
  assert.equal(game.msToNext(), null);
  assert.equal(game.inputToken(), null);
  game.resume();
  wait(125_800 - spent - 1000);
  assert.equal(press(game.view().answer), 'correct');
  assert.equal(game.view().elapsed, 125_800);
  assert.deepEqual([game.record().sec, game.record().done], [125, 1]);
  wait(1000);
  assert.equal(game.view().phase, 'result');
  assert.deepEqual([game.record().sec, game.view().seconds], [125, 125]);

  const b = setup();
  b.wait(400);
  b.press((b.game.view().answer + 1) % 11);
  b.wait(300);
  b.game.pause();
  b.clock.t += 60_000;
  b.game.resume();
  assert.equal(b.game.msToNext(), 500);
  b.wait(500);
  b.press(b.game.view().answer);
  b.wait(600);
  b.game.pause();
  b.clock.t += 60_000;
  assert.equal(b.game.tick(), false);
  b.game.resume();
  assert.equal(b.game.msToNext(), 400);
  b.wait(399);
  assert.equal(b.game.view().pos, 1);
  b.wait(1);
  assert.equal(b.game.view().pos, 2);
});

test('첫 답까지의 시간은 숫자판이 열린 때부터 숨김을 빼고 잰다', () => {
  const { game, clock, press, wait } = setup({ pickNew: fixed({ t: '+', a: 1, b: 1, lim: 5 }) });
  wait(400 + 1250);
  game.pause();
  clock.t += 9000;
  game.resume();
  press(5);
  wait(5000);
  press(2);
  assert.equal(game.record().q[0].ds, 12);
});

test('같은 세트의 새 문제는 겹치지 않고 후보가 떨어지지 않는다', () => {
  for (const lv of [1, 2, 3]) {
    for (const [kind, mode] of [['calc', 'add'], ['calc', 'sub'], ['calc', 'mix'], ['bond', 'mix'], ...(lv > 1 ? [['bond', 'split'], ['bond', 'join']] : [])]) {
      const rnd = seeded(lv * 100);
      const { game, solve } = setup({ kind, mode, lv, random: rnd });
      for (let set = 0; set < 300; set++) {
        const fresh = new Set();
        for (let i = 0; i < 10; i++) {
          const v = solve(rnd() < 0.5 ? 1 : 0);
          if (v.review) continue;
          const key = JSON.stringify(v.problem);
          assert.ok(!fresh.has(key));
          fresh.add(key);
        }
        game.again();
      }
    }
  }
});

test('학습 종료 시각은 마지막 정답 시각이고, 숨긴 시간도 포함한다', () => {
  let wall = 1_800_000_000_000;
  const { game, clock, press, wait } = setup({ wall: () => wall });
  const pass = (ms) => ((wall += ms), wait(ms));
  const start = game.record().at;
  assert.equal(start, wall);
  pass(2000);
  press((game.view().answer + 1) % 11);
  assert.equal(game.record().end, start, '오답은 바꾸지 않는다');
  pass(3000);
  game.pause();
  wall += 600_000;
  clock.t += 600_000;
  game.resume();
  press(game.view().answer);
  assert.deepEqual([game.record().end - start, game.record().sec], [605_000, 5]);
  pass(1000);
  pass(400);
  assert.equal(game.record().end - start, 605_000, '칭찬과 다음 문제 표시는 바꾸지 않는다');
  wall = start - 60_000; // 기기 시계가 뒤로 갔다
  assert.equal(press(game.view().answer), 'correct');
  assert.equal(game.record().end - start, 605_000);
  const split = game.splitRecord();
  assert.ok(split.end >= split.at);
  pass(1000);
  while (game.view().phase !== 'result') {
    pass(400);
    press(game.view().answer);
    pass(1000);
  }
  game.again();
  assert.deepEqual([game.record().at, game.record().end], [wall, wall], '한 번 더는 새 시각으로 시작한다');
});

test('기록이 나뉘면 방금 푼 문제부터 새 기록에 남는다', () => {
  const { game, solve, wait, press } = setup();
  solve();
  solve();
  wait(400);
  press(game.view().answer);
  const before = game.record();
  const split = game.splitRecord();
  assert.notEqual(split.id, before.id);
  assert.deepEqual(split.q, before.q.slice(2));
  wait(1000);
  for (let i = 0; i < 7; i++) solve();
  assert.deepEqual([game.view().phase, game.view().firstTry], ['result', 10]);
  assert.deepEqual([game.record().q.length, game.record().done], [8, 0]);
});
