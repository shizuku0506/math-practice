import test from 'node:test';
import assert from 'node:assert/strict';
import { createSound, EFFECTS, SCORES, SONGS } from '../js/sound.js';
import { EFFECT_IDS, SONG_IDS } from '../js/store.js';

// 예약된 소리만 적는 가짜 오디오
function setup({ state = 'running' } = {}) {
  const made = [];
  const param = () => ({ value: 1, calls: [], setValueAtTime(v, t) { this.calls.push([v, t]); }, linearRampToValueAtTime(v, t) { this.calls.push([v, t]); }, exponentialRampToValueAtTime(v, t) { assert.ok(v > 0); this.calls.push([v, t]); }, setTargetAtTime(v) { this.value = v; } });
  class FakeAudio {
    constructor() {
      Object.assign(this, { state, currentTime: 10, destination: {}, notes: [], gains: [] });
      made.push(this);
    }
    node(extra) { return { connect: (to) => to, disconnect() { this.off = true; }, ...extra }; }
    createDynamicsCompressor() { return this.node({ threshold: {} }); }
    createGain() { const g = this.node({ gain: param() }); this.gains.push(g); return g; }
    createOscillator() { const n = { at: 0, end: 0 }; this.notes.push(n); return this.node({ frequency: param(), start: (t) => (n.at = t), stop: (t) => (n.end = t) }); }
    async resume() { this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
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
