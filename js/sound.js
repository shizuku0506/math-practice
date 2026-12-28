// 효과음과 배경음. 음원 파일 없이 Web Audio로 그때그때 만든다.
// 소리를 낼 수 없는 환경에서는 아무 일도 하지 않는다. 연습은 소리와 상관없이 이어진다.

export const EFFECTS = [
  { id: 'xylo', name: '실로폰' },
  { id: 'bubble', name: '물방울' },
  { id: 'box', name: '오르골' },
  { id: 'off', name: '끄기' },
];
export const SONGS = [
  { id: 'walk', name: '산책' },
  { id: 'hop', name: '통통' },
  { id: 'star', name: '별밤' },
  { id: 'off', name: '끄기' },
];

const AHEAD = 1; // 배경음은 이만큼(초) 앞서 예약한다
const hz = (key) => 440 * 2 ** ((key - 69) / 12);

// 음색마다 [배음 비율, 세기, 길이 비율]
const TONES = {
  xylo: [[1, 1, 1], [3.93, 0.28, 0.3], [9.2, 0.08, 0.12]],
  box: [[1, 1, 1], [2, 0.35, 0.7], [5.4, 0.14, 0.3]],
  soft: [[1, 1, 1], [2, 0.12, 0.6]],
};

function voice(ctx, out, { from, to, at, length, volume, attack }) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.setValueAtTime(from, at);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, at + length * 0.8);
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(volume, at + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(out);
  osc.start(at);
  osc.stop(at + length + 0.02);
}

function note(ctx, out, tone, key, at, length, volume) {
  for (const [ratio, level, part] of TONES[tone]) {
    const from = hz(key) * ratio;
    if (from < 12_000) voice(ctx, out, { from, at, length: length * part, volume: volume * level, attack: 0.004 });
  }
}

const drop = (ctx, out, key, to, at, length, volume) => voice(ctx, out, { from: hz(key), to: hz(to), at, length, volume, attack: 0.008 });

// tap 누를 때, right 정답, wrong 오답, hint 힌트, done 10문제 완료
const PLAYERS = {
  xylo: {
    tap: (c, o, t) => note(c, o, 'xylo', 79, t, 0.12, 0.22),
    right: (c, o, t) => [72, 76, 79, 84].forEach((k, i) => note(c, o, 'xylo', k, t + i * 0.085, 0.5, 0.3)),
    wrong: (c, o, t) => [64, 60].forEach((k, i) => note(c, o, 'xylo', k, t + i * 0.15, 0.32, 0.24)),
    hint: (c, o, t) => [76, 83].forEach((k, i) => note(c, o, 'xylo', k, t + i * 0.11, 0.4, 0.22)),
    done(c, o, t) {
      [67, 72, 76, 79, 76, 79].forEach((k, i) => note(c, o, 'xylo', k, t + i * 0.11, 0.45, 0.28));
      [72, 76, 79, 84].forEach((k) => note(c, o, 'xylo', k, t + 0.72, 1.3, 0.2));
    },
  },
  bubble: {
    tap: (c, o, t) => drop(c, o, 72, 84, t, 0.09, 0.3),
    right: (c, o, t) => [67, 72, 79].forEach((k, i) => drop(c, o, k, k + 12, t + i * 0.1, 0.16, 0.32)),
    wrong: (c, o, t) => [64, 59].forEach((k, i) => drop(c, o, k, k - 4, t + i * 0.16, 0.2, 0.3)),
    hint: (c, o, t) => [76, 76].forEach((k, i) => drop(c, o, k, k + 7, t + i * 0.13, 0.12, 0.26)),
    done(c, o, t) {
      [60, 64, 67, 72, 76, 79, 84].forEach((k, i) => drop(c, o, k, k + 12, t + i * 0.085, 0.16, 0.28));
      [72, 76, 79].forEach((k) => note(c, o, 'soft', k, t + 0.68, 1.2, 0.18));
    },
  },
  box: {
    tap: (c, o, t) => note(c, o, 'box', 84, t, 0.22, 0.16),
    right: (c, o, t) => [79, 84, 88].forEach((k, i) => note(c, o, 'box', k, t + i * 0.1, 0.9, 0.22)),
    wrong: (c, o, t) => [69, 67].forEach((k, i) => note(c, o, 'box', k, t + i * 0.18, 0.6, 0.2)),
    hint: (c, o, t) => [81, 86].forEach((k, i) => note(c, o, 'box', k, t + i * 0.13, 0.7, 0.18)),
    done(c, o, t) {
      [72, 79, 76, 84, 79, 88].forEach((k, i) => note(c, o, 'box', k, t + i * 0.13, 0.9, 0.2));
      [72, 79, 84, 88].forEach((k) => note(c, o, 'box', k, t + 0.85, 2, 0.15));
    },
  },
};

// 이 앱을 위해 지은 여덟 마디 가락. 한 칸은 beat초, 0은 쉼. 화음은 마디마다 [밑음, 나머지].
export const SCORES = {
  walk: {
    tone: 'xylo', beat: 0.3, bar: 8, length: 0.5,
    tune: [
      64, 0, 67, 0, 69, 67, 64, 0, 60, 0, 64, 0, 69, 0, 67, 0, 65, 0, 69, 0, 72, 69, 65, 0, 67, 0, 0, 62, 64, 0, 62, 0,
      64, 0, 67, 0, 72, 0, 69, 67, 69, 0, 67, 64, 60, 0, 62, 0, 65, 0, 64, 0, 62, 0, 67, 0, 60, 0, 0, 0, 0, 0, 0, 0,
    ],
    chords: [[48, 64, 67], [45, 60, 64], [41, 60, 65], [43, 59, 62], [48, 64, 67], [45, 60, 64], [43, 59, 65], [48, 60, 64]],
  },
  hop: {
    tone: 'soft', beat: 0.22, bar: 8, length: 0.2,
    tune: [
      72, 0, 72, 76, 79, 0, 76, 0, 74, 0, 74, 77, 81, 0, 77, 0, 79, 0, 76, 0, 72, 0, 76, 0, 74, 76, 74, 0, 67, 0, 0, 0,
      72, 0, 72, 76, 79, 0, 84, 0, 81, 0, 77, 0, 74, 0, 77, 0, 79, 76, 74, 0, 71, 0, 74, 0, 72, 0, 79, 0, 72, 0, 0, 0,
    ],
    chords: [[48, 64, 67], [50, 65, 69], [48, 64, 67], [43, 62, 65], [48, 64, 67], [41, 65, 69], [43, 62, 65], [48, 64, 67]],
  },
  star: {
    tone: 'box', beat: 0.42, bar: 6, length: 1.5,
    tune: [
      76, 0, 79, 0, 0, 74, 72, 0, 0, 76, 0, 0, 69, 0, 72, 0, 0, 76, 74, 0, 0, 0, 0, 0,
      76, 0, 79, 0, 0, 83, 84, 0, 0, 79, 0, 0, 77, 0, 76, 0, 74, 0, 72, 0, 0, 0, 0, 0,
    ],
    chords: [[48, 55, 64], [45, 52, 60], [41, 53, 60], [43, 50, 59], [48, 55, 64], [45, 52, 64], [43, 53, 59], [48, 55, 64]],
  },
};

function playBar(ctx, out, { tone, beat, bar, length, tune, chords }, index, at) {
  const half = (bar / 2) * beat;
  tune.slice(index * bar, (index + 1) * bar).forEach((key, i) => key && note(ctx, out, tone, key, at + i * beat, length, 0.3));
  const [low, ...rest] = chords[index];
  note(ctx, out, 'soft', low, at, half * 0.95, 0.3);
  note(ctx, out, 'soft', low + (bar === 8 ? 7 : 0), at + half, half * 0.9, 0.2);
  for (const key of rest) for (const start of [half / 2, half * 1.5]) note(ctx, out, 'soft', key, at + start, beat * 1.6, 0.07);
}

// 귀에는 크기가 제곱에 가깝게 들린다.
const loudness = (volume, most) => most * (volume / 100) ** 2;

// 소리는 덤이다. 소리 장치의 오류는 여기서 끝내고 채점, 저장, 화면으로 넘기지 않는다.
const safely =
  (fn) =>
  (...args) => {
    try {
      fn(...args);
    } catch {
      /* 이번 소리만 포기한다 */
    }
  };

export function createSound({ AudioContext, session, every = (fn, ms) => setInterval(fn, ms), stop = (id) => clearInterval(id), later = (fn, ms) => setTimeout(fn, ms) }) {
  let ctx = null;
  let master;
  let effects;
  let config = { fx: 'off', fxVolume: 0, song: 'off', songVolume: 0 };
  let wanted = 'off'; // 지금 화면에서 나와야 할 곡
  let music = null; // 나오고 있는 곡 { id, out, timer, at, bar }
  let hidden = false;

  const resume = safely(() => ctx.resume().catch(() => {}));

  // 끝까지 만들었을 때만 쓴다. 도중에 실패하면 닫고 다음에 누를 때 다시 만든다.
  function build() {
    const made = new AudioContext();
    try {
      master = made.createDynamicsCompressor(); // 소리가 겹쳐도 찢어지지 않게 한다
      master.threshold.value = -10;
      master.connect(made.destination);
      effects = made.createGain();
      effects.gain.value = loudness(config.fxVolume, 1.4);
      effects.connect(master);
      ctx = made;
    } catch (error) {
      made.close().catch(() => {});
      throw error;
    }
  }

  // 브라우저는 누른 뒤에만 소리를 허락한다. 누를 때마다 불러 멈춘 소리를 되살린다.
  const wake = safely(() => {
    if (hidden || !AudioContext) return;
    if (!ctx) {
      safely(() => session && (session.type = 'ambient'))(); // 무음 모드를 따르고 다른 앱의 소리를 끊지 않는다
      build();
    }
    if (ctx.state !== 'running') resume();
    follow();
  });

  function follow() {
    if (!ctx || (music?.id ?? 'off') === wanted) return;
    if (music) {
      const { out, timer } = music;
      music = null;
      stop(timer);
      later(safely(() => out.disconnect()), 500);
      safely(() => out.gain.setTargetAtTime(0, ctx.currentTime, 0.06))();
    }
    if (wanted === 'off') return;
    const out = ctx.createGain();
    out.gain.value = loudness(config.songVolume, 0.9);
    out.connect(master);
    music = { id: wanted, out, at: ctx.currentTime + 0.1, bar: 0, timer: every(safely(fill), 250) };
    fill();
  }

  function fill() {
    if (hidden) return; // 장치를 멈추지 못했어도 숨은 동안 이어서 내지 않는다
    const score = SCORES[music.id];
    if (music.at < ctx.currentTime) music.at = ctx.currentTime + 0.05; // 타이머가 늦었으면 밀린 마디를 몰아서 내지 않는다
    while (music.at < ctx.currentTime + AHEAD) {
      const { at, bar } = music;
      music.at += score.bar * score.beat; // 먼저 넘긴다. 실패한 마디를 되풀이해 쌓지 않는다
      music.bar = (bar + 1) % score.chords.length;
      playBar(ctx, music.out, score, bar, at);
    }
  }

  return {
    wake,

    // 캐릭터를 고르거나 설정을 바꿀 때 부른다. 크기는 바로 반영한다.
    apply: safely((next) => {
      config = next;
      if (!ctx) return;
      effects.gain.setTargetAtTime(loudness(config.fxVolume, 1.4), ctx.currentTime, 0.03);
      music?.out.gain.setTargetAtTime(loudness(config.songVolume, 0.9), ctx.currentTime, 0.03);
    }),

    // 화면이 바뀔 때 부른다. 같은 곡이면 끊지 않고 이어 간다.
    background: safely((on) => {
      wanted = on ? config.song : 'off';
      follow();
    }),

    play: safely((name) => {
      const player = PLAYERS[config.fx];
      if (!player || !config.fxVolume) return;
      wake();
      // 아직 소리가 멈춰 있으면 버린다. 쌓아 두었다가 한꺼번에 내지 않는다.
      if (ctx?.state === 'running') player[name](ctx, effects, ctx.currentTime + 0.005);
    }),

    // 앱이 뒤로 가면 멈추고 돌아오면 잇는다. 같은 값으로 여러 번 불러도 된다.
    hide: safely((now) => {
      hidden = now;
      if (!ctx) return;
      if (hidden) ctx.suspend().catch(() => {});
      else {
        resume(); // 멈추는 중이면 아직 running으로 보이므로 상태를 따지지 않는다
        follow();
      }
    }),
  };
}
