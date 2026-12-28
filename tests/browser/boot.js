// 시험용 시작 코드. 검사 서버가 js/main.js 대신 준다.
// 시계, 문제 순서, 저장소 상태를 정할 수 있다. GitHub 응답은 검사 도구가 가로채서 만든다.
import { browserEnv, createApp } from './app.js';

const setup = JSON.parse(sessionStorage.getItem('test-setup') ?? '{}');
const env = browserEnv();
const test = (window.__test = { queue: setup.queue ?? [], records: () => Object.entries(localStorage).filter(([k]) => k.startsWith('mp1:set:')).map(([, v]) => JSON.parse(v)) });

env.pickNew = () => test.queue.shift();
env.owner = 'someone';
// 낸 효과음과 배경음의 켜짐을 적는다. 소리는 실제로 만든다.
test.sounds = [];
const { play, background } = env.sound;
env.sound.play = (name) => (test.sounds.push(name), play(name));
env.sound.background = (on) => ((test.music = on), background(on));

if (setup.clock) {
  // 멈춰 있는 시계. advance를 부른 만큼만 흐른다.
  let t = 1000;
  let id = 0;
  const timers = new Map();
  env.now = () => t;
  env.setTimeout = (fn, ms) => (timers.set(++id, { at: t + ms, fn }), id);
  env.clearTimeout = (x) => timers.delete(x);
  test.advance = (ms) => {
    const end = t + ms;
    for (;;) {
      const due = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      t = Math.max(t, due[1].at);
      due[1].fn();
    }
    t = end;
  };
}
if (setup.denied) env.storage = { length: 0, key: () => null, getItem: () => null, removeItem() {}, setItem() { throw new DOMException('denied', 'SecurityError'); } };

createApp(document.getElementById('app'), env);
