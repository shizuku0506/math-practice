import test from 'node:test';
import assert from 'node:assert/strict';
import { createSound, EFFECTS, SCORES, SONGS } from '../js/sound.js';
import { EFFECT_IDS, SONG_IDS } from '../js/store.js';

// 예약된 소리만 적는 가짜 오디오
function setup({ state = 'running', prepare } = {}) {
  const made = [];
  const param = () => ({ value: 1, calls: [], setValueAtTime(v, t) { this.calls.push([v, t]); }, linearRampToValueAtTime(v, t) { this.calls.push([v, t]); }, exponentialRampToValueAtTime(v, t) { assert.ok(v > 0); this.calls.push([v, t]); }, setTargetAtTime(v) { this.value = v; } });
  class FakeAudio {
    constructor() {
      Object.assign(this, { state, currentTime: 10, destination: {}, notes: [], gains: [] });
      made.push(this);
      prepare?.(this);
    }
    node(extra) { return { connect: (to) => to, disconnect() { this.off = true; }, ...extra }; }
    createDynamicsCompressor() { return this.node({ threshold: {} }); }
    createGain() { const g = this.node({ gain: param() }); this.gains.push(g); return g; }
    createOscillator() { const n = { at: 0, end: 0 }; this.notes.push(n); return this.node({ frequency: param(), start: (t) => (n.at = t), stop: (t) => (n.end = t) }); }
    async resume() { this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
    async close() { this.state = 'closed'; }
  }
  const timers = new Map();
  let id = 0;
  const sound = createSound({ AudioContext: FakeAudio, every: (fn) => (timers.set(++id, fn), id), stop: (x) => timers.delete(x), later: (fn) => fn() });
  const config = (over) => ({ fx: 'xylo', fxVolume: 80, song: 'off', songVolume: 40, inPlay: false, ...over });
  return { sound, made, timers, config, tick: () => timers.forEach((fn) => fn()) };
}

test('고를 수 있는 소리와 저장하는 이름이 같다', () => {
  assert.deepEqual(EFFECTS.map((e) => e.id), EFFECT_IDS);
  assert.deepEqual(SONGS.map((s) => s.id), SONG_IDS);
  for (const { tune, chords, bar } of Object.values(SCORES)) assert.deepEqual([chords.length, tune.length], [8, bar * 8]);
});

test('효과음 세 벌의 다섯 소리가 모두 짧게 난다', () => {
  for (const fx of ['xylo', 'bubble', 'box']) {
    for (const name of ['tap', 'right', 'wrong', 'hint', 'done']) {
      const { sound, made, config } = setup();
      sound.apply(config({ fx }));
      sound.play(name);
      const { notes } = made[0];
      assert.ok(notes.length > 0 && notes.every((n) => n.at >= 10 && n.end > n.at), `${fx} ${name}`);
      const length = Math.max(...notes.map((n) => n.end)) - 10;
      assert.ok(length < { tap: 0.3, right: 1.2, wrong: 0.9, hint: 1, done: 3 }[name], `${fx} ${name} ${length}`);
    }
  }
});

test('끄거나 크기가 0이면 내지 않고, 멈춰 있던 소리는 쌓아 두지 않는다', () => {
  const off = setup();
  for (const over of [{ fx: 'off' }, { fxVolume: 0 }]) {
    off.sound.apply(off.config(over));
    off.sound.play('right');
  }
  assert.equal(off.made.length, 0);
  // 누르기 전의 브라우저처럼 resume이 끝나지 않는 상태
  const locked = setup({ state: 'suspended' });
  locked.sound.apply(locked.config());
  locked.sound.wake();
  Object.assign(locked.made[0], { state: 'suspended', resume: async () => {} });
  locked.sound.play('tap');
  assert.equal(locked.made[0].notes.length, 0);
});

test('배경음은 이어서 반복하고, 같은 곡이면 끊지 않으며, 끄면 멈춘다', () => {
  const { sound, made, timers, config, tick } = setup();
  sound.apply(config({ song: 'walk' }));
  sound.background(true);
  assert.equal(made.length, 0, '누르기 전에는 시작하지 않는다');
  sound.wake();
  const [ctx] = made;
  assert.ok(ctx.notes.length > 0);
  for (let i = 0; i < 240; i++) {
    ctx.currentTime += 0.25;
    tick();
  }
  const last = Math.max(...ctx.notes.map((n) => n.at));
  assert.ok(last > ctx.currentTime && last < ctx.currentTime + 4, '한 바퀴가 지나도 이어진다');
  sound.background(true);
  assert.equal(timers.size, 1);
  // 타이머가 오래 멈췄다 돌아와도 밀린 마디를 몰아서 내지 않는다.
  const before = ctx.notes.length;
  ctx.currentTime += 600;
  tick();
  assert.ok(ctx.notes.length - before < 80);
  sound.apply(config({ song: 'star' }));
  sound.background(true);
  assert.equal(timers.size, 1);
  sound.background(false);
  assert.equal(timers.size, 0);
});

test('뒤로 간 동안 멈추고, 소리를 만들 수 없어도 오류가 없다', async () => {
  const { sound, made, config } = setup();
  sound.apply(config());
  sound.wake();
  sound.hide(true);
  assert.equal(made[0].state, 'suspended');
  sound.play('tap');
  assert.deepEqual([made[0].state, made[0].notes.length], ['suspended', 0]);
  sound.hide(false);
  assert.equal(made[0].state, 'running');
  for (const AudioContext of [undefined, class { constructor() { throw new Error('막힘'); } }]) {
    const silent = createSound({ AudioContext });
    silent.apply(config({ song: 'hop' }));
    silent.background(true);
    silent.wake();
    silent.play('done');
    silent.hide(true);
  }
});

test('RV2 어느 함수가 실패해도 밖으로 던지지 않고, 고쳐지면 다시 난다', () => {
  const methods = ['createOscillator', 'createGain', 'resume', 'suspend'];
  const use = (sound, config) => {
    sound.apply(config({ song: 'walk' }));
    sound.background(true);
    sound.wake();
    for (const name of ['tap', 'right', 'wrong', 'hint', 'done']) sound.play(name);
    sound.hide(true);
    sound.hide(false);
    sound.apply(config({ song: 'hop' }));
    sound.background(true);
    sound.background(false);
  };
  for (const broken of [...methods.map((m) => [m]), methods]) {
    // 만든 뒤에 고장 난 경우
    const late = setup();
    late.sound.wake();
    for (const m of broken) late.made[0][m] = () => { throw new Error(m); };
    use(late.sound, late.config);
    late.tick();
    assert.equal(late.timers.size, 0, broken.join());
    for (const m of broken) delete late.made[0][m];
    late.sound.apply(late.config());
    late.sound.hide(false);
    const before = late.made[0].notes.length;
    late.sound.play('right');
    assert.ok(late.made[0].notes.length > before, broken.join());
  }
});

test('RV2 약속이 거절돼도 처리하지 않은 오류가 남지 않는다', async () => {
  const lost = [];
  const note = (error) => lost.push(error.message);
  process.on('unhandledRejection', note);
  const refuse = async () => { throw new Error('거절'); };
  const late = setup({ state: 'suspended', prepare: (ctx) => Object.assign(ctx, { resume: refuse, suspend: refuse }) });
  late.sound.apply(late.config({ song: 'walk' }));
  late.sound.background(true);
  late.sound.wake();
  late.sound.hide(true);
  late.sound.hide(false);
  late.sound.play('right');
  const never = setup({ prepare: (ctx) => Object.assign(ctx, { close: refuse, createGain() { throw new Error('고장'); } }) });
  never.sound.apply(never.config());
  never.sound.play('tap');
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.off('unhandledRejection', note);
  assert.deepEqual([lost, late.made.length, never.made.length], [[], 1, 1]);
});

test('RV2 만들다 실패한 장치는 닫고, 배경음은 하나만 나온다', () => {
  const broken = ['createDynamicsCompressor', 'createGain', 'createGain']; // 세 번 다른 곳에서 실패한다
  const contexts = [];
  const { made, timers, sound, config } = setup({
    prepare: (ctx) => {
      contexts.push(ctx);
      const name = broken.shift();
      if (name) ctx[name] = () => { throw new Error('고장'); };
    },
  });
  sound.apply(config({ song: 'walk' }));
  sound.background(true);
  for (let i = 0; i < 3; i++) sound.play('tap');
  assert.deepEqual(contexts.map((c) => c.state), ['closed', 'closed', 'closed']);
  assert.equal(timers.size, 0);
  for (let i = 0; i < 3; i++) sound.play('tap');
  assert.equal(made.length, 4);
  assert.equal(timers.size, 1);
});

test('RV2 배경음 한 마디가 실패해도 되풀이해 쌓지 않고 다음 마디로 간다', () => {
  const { sound, made, config, tick, timers } = setup();
  sound.apply(config({ song: 'walk' }));
  sound.background(true);
  sound.wake();
  const [ctx] = made;
  const make = ctx.createOscillator;
  let calls = 0;
  ctx.createOscillator = () => { calls++; throw new Error('고장'); };
  for (let i = 0; i < 40; i++) {
    ctx.currentTime += 0.25;
    tick();
  }
  assert.ok(calls >= 3 && calls <= 6, `10초에 실패 ${calls}번`);
  ctx.createOscillator = make;
  const before = ctx.notes.length;
  for (let i = 0; i < 12; i++) {
    ctx.currentTime += 0.25;
    tick();
  }
  assert.ok(ctx.notes.length > before);
  assert.equal(timers.size, 1);
});

test('RV3 장치를 멈추지 못해도 숨은 동안 배경음을 이어서 내지 않는다', () => {
  const { sound, made, config, tick } = setup();
  sound.apply(config({ song: 'walk' }));
  sound.background(true);
  sound.wake();
  const [ctx] = made;
  ctx.suspend = () => { throw new Error('고장'); };
  sound.hide(true);
  const before = ctx.notes.length;
  const later = () => {
    for (let i = 0; i < 40; i++) {
      ctx.currentTime += 0.25;
      tick();
    }
  };
  later();
  assert.equal(ctx.notes.length, before);
  sound.hide(false);
  later();
  assert.ok(ctx.notes.length > before);
});

test('RV3 같은 알림이 여러 번 와도 배경음은 하나고, 멈추는 중에 돌아와도 다시 난다', () => {
  const { sound, made, config, timers } = setup();
  sound.apply(config({ song: 'walk' }));
  sound.background(true);
  sound.wake();
  const [ctx] = made;
  const count = ctx.notes.length;
  for (const now of [true, true, false, false, false]) sound.hide(now);
  assert.deepEqual([ctx.state, timers.size, ctx.notes.length], ['running', 1, count]);
  // suspend가 끝나기 전에는 상태가 아직 running이다.
  let resumed = 0;
  ctx.suspend = async () => {};
  ctx.resume = async () => { resumed++; };
  sound.hide(true);
  sound.hide(false);
  assert.equal(resumed, 1);
});
