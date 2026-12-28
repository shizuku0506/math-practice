// 화면과 이벤트. 학습 규칙(practice), 기기 저장(store), 동기화(sync)를 연결한다.
import { createGame, hintCells, SET_SIZE, TYPE_NAMES } from './practice.js';
import { createStore } from './store.js';
import { createSync, createVault, DATA_REPO, ownerFrom } from './sync.js';
import { CHARACTERS, THEMES, face, homeArt, resultArt, star } from './art.js';
import { createSound, EFFECTS, SONGS } from './sound.js';

const HOLD = 3000;
const DOUBLE_TAP = 400; // 화면을 바꾼 탭 뒤 이 시간 안에
const SAME_PLACE = 48; // 이 거리 안을 또 누르면 두 번 탭으로 본다

const PRACTICES = [
  { kind: 'calc', name: '덧셈과 뺄셈', modes: [['add', '덧셈만'], ['sub', '뺄셈만'], ['mix', '혼합']] },
  { kind: 'bond', name: '가르기와 모으기', modes: [['split', '가르기만'], ['join', '모으기만'], ['mix', '혼합']] },
];

const LEVELS = [
  [1, '5까지'],
  [2, '10까지'],
  [3, '10까지, 5와 10 섞기'],
];

const SYNC_TEXT = {
  off: '',
  ok: '연결됐어요.',
  offline: '지금은 GitHub에 닿지 않아요. 다음에 자동으로 다시 보내요.',
  auth: '토큰이 만료됐거나 올바르지 않아요. 새 토큰을 넣어 주세요.',
  access: '저장소를 찾을 수 없거나 권한이 부족해요. Contents 읽기·쓰기 권한을 확인해 주세요.',
  public: '저장소가 공개 상태라 보내지 않았어요. 비공개로 바꾼 뒤 다시 확인해 주세요.',
  target: '저장소의 소유자나 이름이 달라 연결하지 않았어요.',
  empty: '저장소가 비어 있어요. GitHub에서 README를 만든 뒤 다시 확인해 주세요.',
  limited: 'GitHub 요청 한도에 닿았어요. 잠시 뒤 자동으로 다시 보내요.',
  storage: '기기 공간이 부족해 다른 기기의 기록을 받지 못했어요.',
  format: 'github_pat_로 시작하는 fine-grained 토큰만 쓸 수 있어요.',
  'no-owner': '다른 기기와 기록을 합치는 기능은 GitHub Pages 주소로 열었을 때만 쓸 수 있어요.',
};

// 처음 연결하는 중에 실패하면 토큰을 버리므로 저절로 다시 보내지 않는다.
const NOT_CONNECTED = '연결하지 못했어요. 잠시 뒤 토큰을 다시 넣어 주세요.';
const CONNECT_TEXT = { ...SYNC_TEXT, offline: NOT_CONNECTED, limited: NOT_CONNECTED };

const nameOf = (list, id) => list.find((x) => x.id === id).name;

// svg에는 이 저장소에 있는 고정 그림만 넣는다. 받은 값은 항상 글자로 넣는다.
function h(tag, { svg, on, ...attrs } = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === true) el.setAttribute(key, '');
    else if (value !== false && value != null) el.setAttribute(key, value);
  }
  for (const [type, fn] of Object.entries(on ?? {})) el.addEventListener(type, fn);
  if (svg) el.innerHTML = svg;
  el.append(...children.filter((c) => c != null));
  return el;
}

const button = (attrs, ...children) => h('button', { type: 'button', ...attrs }, ...children);

const inside = (el, { clientX: x, clientY: y }) => {
  const r = el.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
};

// ── 고정 그림 ──

const check = (d, width) => `<path class="check" d="${d}" fill="none" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const SHAPES = {
  dot: '<circle class="fill-a" cx="22" cy="22" r="15"/>',
  tri: '<path class="fill-b" d="M22 6 38.5 35.5h-33z"/>',
  ring: '<circle class="line-b" cx="22" cy="22" r="13.5" fill="none" stroke-width="3"/>',
  struck:
    '<circle class="line-a" cx="22" cy="22" r="13.5" fill="none" stroke-width="3"/><path class="line-a" d="M12 28 28 12M16 33 33 16" fill="none" stroke-width="3"/>',
};
const shapeSvg = (shape) =>
  `<svg viewBox="0 0 44 44" aria-hidden="true" focusable="false">${shape ? SHAPES[shape] + (shape === 'tri' ? check('M16.5 27.5l4 4 7.5-8.5', 3.5) : check('M12 23l7 7 14-15', 5)) : ''}</svg>`;

// 위 상자에서 아래 상자로 내려가는 독립된 두 화살표. 전체 상자 쪽은 변의 25%·75%,
// 부분 상자 쪽은 변의 가운데에 잇는다. 가르기는 전체가 위, 모으기는 부분이 위다.
function arrows(cls, { box, reach, height, gap, head }, splitting) {
  const mid = reach + box / 2;
  const one = (side) => {
    const whole = mid + (side * box) / 4;
    const part = mid + side * reach;
    const from = [splitting ? whole : part, gap];
    const tip = [splitting ? part : whole, height - gap];
    const length = Math.hypot(tip[0] - from[0], tip[1] - from[1]);
    const ux = (tip[0] - from[0]) / length;
    const uy = (tip[1] - from[1]) / length;
    const base = [tip[0] - ux * head, tip[1] - uy * head];
    const wing = head / 2;
    const at = (x, y) => `${x.toFixed(2)} ${y.toFixed(2)}`;
    return (
      `<path d="M${at(...from)}L${at(...base)}" fill="none" stroke="currentColor" stroke-width="2.5"/>` +
      `<path class="head" d="M${at(...tip)}L${at(base[0] - uy * wing, base[1] + ux * wing)}L${at(base[0] + uy * wing, base[1] - ux * wing)}z" fill="currentColor"/>`
    );
  };
  return `<svg class="arrows ${cls}" viewBox="0 0 ${mid * 2} ${height}" aria-hidden="true" focusable="false">${one(-1)}${one(1)}</svg>`;
}
const TALL = { box: 72, reach: 50, height: 44, gap: 3, head: 11 };
const LOW = { box: 56, reach: 34, height: 24, gap: 2.5, head: 9 };

// 홈 카드의 축약 그림. 문제 화면과 같은 방향이다.
const mini = (five, boxes, lines, heads) =>
  '<svg class="mini" viewBox="0 0 64 48" aria-hidden="true" focusable="false">' +
  `<text x="32" y="${five}" text-anchor="middle" font-size="18" font-weight="700" fill="currentColor">5</text>` +
  `<path d="M6 ${boxes}h17v13H6zM41 ${boxes}h17v13H41z${lines}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>` +
  `<path d="${heads}" fill="currentColor"/></svg>`;
const MINI_SPLIT = mini(15, 33, 'M26 18 18 27M38 18l8 9', 'M14.5 31l1.5-7.5 5.5 5zM49.5 31l-1.5-7.5-5.5 5z');
const MINI_JOIN = mini(46, 2, 'M17 18l8 9M47 18l-8 9', 'M28.5 31l-1.5-7.5-5.5 5zM35.5 31l1.5-7.5 5.5 5z');
const SAMPLES = { add: '3 + 2', sub: '5 − 2', split: MINI_SPLIT, join: MINI_JOIN };
const sampleOf = (kind, mode) =>
  kind === 'calc' ? h('span', { class: 'sample', 'aria-hidden': 'true' }, SAMPLES[mode] ?? '+ −') : h('span', { class: 'sample', svg: SAMPLES[mode] ?? MINI_SPLIT + MINI_JOIN });

const timeText = (seconds) => (seconds < 60 ? `${seconds}초` : `${Math.floor(seconds / 60)}분 ${String(seconds % 60).padStart(2, '0')}초`);

// ── 실행 환경 ──

export function browserEnv() {
  let storage = null;
  try {
    storage = window.localStorage;
  } catch {
    /* 쿠키와 사이트 데이터를 막은 브라우저. 메모리로만 계속한다. */
  }
  let indexedDB;
  try {
    indexedDB = window.indexedDB;
  } catch {
    /* 위와 같다 */
  }
  return {
    storage,
    indexedDB,
    crypto: window.crypto,
    locks: navigator.locks,
    owner: ownerFrom(location.hostname),
    fetch: (...args) => window.fetch(...args),
    random: Math.random,
    now: () => performance.now(),
    wall: () => Date.now(),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
    online: () => navigator.onLine,
    sound: createSound({ AudioContext: window.AudioContext ?? window.webkitAudioContext, session: navigator.audioSession }),
  };
}

// crypto.randomUUID는 https에서만 있어서 직접 만든다.
function uuid(crypto) {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

export function createApp(root, env) {
  const newId = () => uuid(env.crypto);
  const store = createStore({ storage: env.storage, locks: env.locks, wall: env.wall, runId: newId() });
  const vault = createVault({ indexedDB: env.indexedDB, crypto: env.crypto });
  const sync = createSync({
    store,
    vault,
    owner: env.owner,
    fetch: env.fetch,
    wall: env.wall,
    sleep: (ms) => new Promise((resolve) => env.setTimeout(resolve, ms)),
    locks: env.locks,
    online: env.online,
    onChange: () => onSyncChange(),
  });

  let player = null; // 고른 캐릭터
  let game = null;
  let timer = null; // 다음 화면 변화
  let draw = null; // 문제 화면 갱신
  let press = null; // 누르고 있는 숫자 버튼
  let hold = null; // 누르고 있는 보호자 버튼을 취소하는 함수
  let ignoreClick = false; // 길게 눌러 연 뒤 손을 뗄 때 생기는 클릭은 새 화면에 닿지 않게 한다
  let refreshGuardian = null;
  let retry = null; // 요청 제한이 풀릴 때의 재시도

  let tapped = null; // 마지막 탭의 자리와 시각
  let entered = null; // 지금 화면을 연 탭
  let away = false; // 앱이 뒤로 갔고 아직 돌아온 것을 모른다

  const { sound } = env;
  const stage = h('div', { class: 'stage' });
  root.replaceChildren(stage);

  function show(name, ...children) {
    hold?.();
    refreshGuardian = null;
    draw = null;
    press = null;
    const screen = h('main', { class: `screen ${name}`, tabindex: '-1' }, ...children);
    document.documentElement.dataset.screen = name;
    stage.replaceChildren(screen);
    stage.scrollTop = 0;
    entered = tapped;
    screen.focus({ preventScroll: true });
    followMusic();
    return screen;
  }

  // 배경음은 홈, 설정, 결과에서 나온다. 문제 화면은 고른 경우에만 튼다.
  function followMusic() {
    const { screen } = document.documentElement.dataset;
    sound.background(player !== null && (['home', 'settings', 'result'].includes(screen) || (screen === 'play' && store.sound(player).inPlay)));
  }

  const setTheme = (theme) => {
    document.documentElement.dataset.theme = theme;
  };

  // ── 캐릭터 선택 ──

  function showWho() {
    player = null;
    setTheme('plain');
    const active = store.activeCharacters();
    show(
      'who',
      h('h1', {}, '누가 할까?'),
      h(
        'div',
        { class: 'who-cards' },
        ...CHARACTERS.filter((c) => active.includes(c.id)).map((c) =>
          button({ class: 'card who-card', 'data-id': c.id, on: { click: () => choose(c.id) } }, h('span', { class: 'face', svg: face(c.id) }), c.name),
        ),
      ),
    );
  }

  function choose(id) {
    player = id;
    setTheme(store.theme(id));
    sound.apply(store.sound(id));
    showHome();
  }

  // ── 홈 ──

  function showHome() {
    const message = h('p', { class: 'hold-message', role: 'status' });
    const guardian = button({ class: 'plain-button guardian-open' }, '보호자', h('span', { class: 'hold-ring', svg: '<svg aria-hidden="true" focusable="false"><rect width="100%" height="100%" pathLength="1"/></svg>' }));
    onHold(guardian, showGuardian, message);
    show(
      'home',
      button({ class: 'face-button', 'aria-label': `${nameOf(CHARACTERS, player)}, 캐릭터 바꾸기`, on: { click: showWho } }, h('span', { class: 'face', svg: face(player) })),
      h('nav', {}, button({ class: 'plain-button', on: { click: showSettings } }, '설정'), guardian),
      h('div', { class: 'theme-art', svg: homeArt(store.theme(player)) }),
      h('h1', {}, '무엇을 해 볼까?'),
      h(
        'div',
        { class: 'modes' },
        ...PRACTICES.map(({ kind, name, modes }) =>
          h(
            'section',
            { role: 'group', 'aria-label': name, 'data-kind': kind },
            h('h2', {}, name),
            h('div', { class: 'mode-row' }, ...modes.map(([mode, label]) => button({ class: 'card mode', 'data-mode': mode, on: { click: () => start(kind, mode) } }, h('span', {}, label), sampleOf(kind, mode)))),
          ),
        ),
      ),
      message,
    );
  }

  // 3초를 이어서 눌러야 열린다. 떼거나 벗어나면 처음부터 다시 센다.
  function onHold(el, done, message) {
    const stop = (early) => {
      if (!hold) return;
      env.clearTimeout(hold.timer);
      hold = null;
      el.classList.remove('holding');
      if (early) Object.assign(message, { className: 'hold-message', textContent: '3초 동안 눌러요' });
    };
    const begin = () => {
      if (hold) return;
      hold = () => stop(false);
      hold.timer = env.setTimeout(() => {
        stop(false);
        ignoreClick = true;
        tapped = null;
        done();
      }, HOLD);
      el.classList.add('holding');
      // 움직임 줄이기를 켠 기기에서는 차오르는 테두리 대신 글로 알린다.
      Object.assign(message, { className: 'hold-message while-holding', textContent: '3초 동안 눌러요' });
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.isPrimary && e.button === 0) begin();
    });
    el.addEventListener('pointermove', (e) => {
      if (!inside(el, e)) stop(true);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'blur']) el.addEventListener(type, () => stop(true));
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (!e.repeat) begin();
    });
    el.addEventListener('keyup', (e) => {
      if (e.key === 'Enter') stop(true);
    });
  }

  // ── 설정: 테마만 ──

  function showSettings() {
    const cards = THEMES.map((t) =>
      button(
        {
          class: 'theme-card',
          'data-theme': t.id,
          on: {
            click: () => {
              store.setTheme(player, t.id);
              setTheme(t.id);
              mark();
            },
          },
        },
        h('span', { class: 'theme-name' }, t.name),
        h('span', { class: 'theme-sample', 'aria-hidden': 'true' }, h('span', { class: 'key' }, '5'), h('span', { svg: shapeSvg('dot') }), h('span', { svg: shapeSvg('tri') })),
        h('span', { class: 'theme-using' }, '사용 중'),
      ),
    );
    const mark = () => cards.forEach((c) => c.setAttribute('aria-pressed', c.dataset.theme === store.theme(player)));
    mark();

    const panels = { theme: h('div', { class: 'theme-cards' }, ...cards), sound: soundPanel() };
    const tabs = [['theme', '테마'], ['sound', '소리']].map(([id, name]) => button({ class: 'tab', 'data-tab': id, on: { click: () => open(id) } }, name));
    const open = (id) => {
      tabs.forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === id));
      for (const [key, panel] of Object.entries(panels)) panel.hidden = key !== id;
    };
    open('theme');
    show('settings', h('header', {}, h('h1', {}, '설정'), h('div', { class: 'tabs' }, ...tabs), button({ class: 'plain-button', on: { click: showHome } }, '닫기')), ...Object.values(panels));
  }

  // 고르거나 크기를 바꾸면 바로 들려준다.
  function soundPanel() {
    const change = (next) => {
      store.setSound(player, next);
      sound.apply(store.sound(player));
      followMusic();
      refresh();
    };
    const group = (title, list, key, volumeKey, after) => {
      const choices = list.map(({ id, name }) =>
        button({ class: 'sound-choice', 'data-sound': id, on: { click: () => (change({ [key]: id }), after?.()) } }, h('b', {}, name), h('span', { class: 'chosen', 'aria-hidden': 'true' }, '✓')),
      );
      const slider = h('input', {
        type: 'range', min: 0, max: 100, step: 10, id: volumeKey,
        on: { input: () => sound.apply({ ...store.sound(player), [volumeKey]: Number(slider.value) }), change: () => (change({ [volumeKey]: Number(slider.value) }), after?.()) },
      });
      const show = (now) => {
        choices.forEach((b) => b.setAttribute('aria-pressed', b.dataset.sound === now[key]));
        slider.value = now[volumeKey];
        slider.disabled = now[key] === 'off';
      };
      const box = h('section', { role: 'group', 'aria-label': title, 'data-group': key }, h('h2', {}, title), h('div', { class: 'sound-choices' }, ...choices), h('label', { class: 'volume', for: volumeKey }, '크기', slider));
      return { box, show };
    };
    const effects = group('효과음', EFFECTS, 'fx', 'fxVolume', () => sound.play('right'));
    const songs = group('배경음', SONGS, 'song', 'songVolume');
    const inPlay = h('input', { type: 'checkbox', id: 'in-play', on: { change: () => change({ inPlay: inPlay.checked }) } });
    songs.box.append(h('label', { class: 'check-row', for: 'in-play' }, inPlay, '문제 풀 때도 틀기'));
    const refresh = () => {
      const now = store.sound(player);
      effects.show(now);
      songs.show(now);
      inPlay.checked = now.inPlay;
      inPlay.disabled = now.song === 'off';
    };
    refresh();
    return h('div', { class: 'sound-panel' }, effects.box, songs.box);
  }

  // ── 보호자 ──

  function showGuardian() {
    const levels = LEVELS.map(([lv, about]) =>
      button({ class: 'choice', 'data-level': lv, on: { click: () => (store.setLevel(player, lv), refresh()) } }, h('b', {}, `${lv}단계`), h('span', {}, about)),
    );
    const characters = CHARACTERS.map((c) =>
      button(
        {
          class: 'choice',
          'data-character': c.id,
          on: {
            click: () => {
              store.setCharacterActive(c.id, !store.activeCharacters().includes(c.id));
              if (store.activeCharacters().includes(player)) refresh();
              else showWho();
            },
          },
        },
        h('b', {}, c.name),
        h('span', {}),
      ),
    );

    const records = h('p', { class: 'status-records' });
    const trouble = h('p', { class: 'status-trouble' });
    const connection = h('p', { class: 'status-sync', role: 'status' });

    // 비밀번호 칸으로 두면 브라우저가 토큰을 비밀번호 관리자에 저장하자고 할 수 있어, 글자 칸을 가려서 쓴다.
    const masked = CSS.supports('-webkit-text-security', 'disc') ? 'text' : 'password';
    const token = h('input', { type: masked, id: 'token', autocorrect: 'off', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'github_pat_…' });
    const remember = h('input', { type: 'checkbox', id: 'remember', disabled: !vault.available });
    let opened = null; // 보호자가 연결 칸을 펼치거나(true) 접었다(false). null이면 만료됐거나 방금 실패했을 때만 펼친다
    let failed = null; // 방금 연결하지 못한 이유
    let tries = 0;
    let unsealed = false; // 자동 연결을 골랐지만 토큰을 보관하지 못했다
    const connect = async () => {
      const value = token.value.trim();
      token.value = '';
      if (!value) return token.focus();
      failed = null;
      const turn = ++tries;
      const code = await sync.connect(value, remember.checked);
      if (turn !== tries) return; // 기다리는 사이 다른 토큰을 넣었다
      if (code === 'ok') opened = null;
      else failed = code === 'off' ? 'offline' : code; // off는 확인하는 사이 다른 탭에서 연결을 해제한 경우다
      unsealed = code === 'ok' && remember.checked && !sync.state().remembered;
      refreshGuardian?.();
    };
    token.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') connect();
    });

    const recheck = button({ class: 'plain-button', on: { click: () => sync.recheck() } }, '다시 확인');
    const disconnect = button({ class: 'plain-button', on: { click: () => sync.disconnect() } }, '이 기기 연결 해제');
    const open = button({ class: 'plain-button connect-open', on: { click: () => ((opened = form.hidden), refresh()) } }, '다른 기기와 기록 합치기 (선택)');
    const form = h(
      'div',
      { class: 'connect-form' },
      h('p', {}, '여러 기기의 기록을 한곳에 모으고 싶을 때만 쓰세요. 기기마다 한 번 연결하면 돼요.'),
      h('p', {}, `GitHub에서 비공개 저장소 ${DATA_REPO} 하나만 고르고, Contents 읽기·쓰기 권한과 만료일을 정한 fine-grained 토큰을 만들어 넣어 주세요.`),
      h('label', { for: 'token' }, '토큰'),
      token,
      h('label', { class: 'check-row', for: 'remember' }, remember, '이 기기에서 자동 연결'),
      h(
        'ul',
        { class: 'risks' },
        h('li', {}, '자동 연결을 켜면 토큰을 암호화해 이 브라우저에 보관해요. 그래도 같은 github.io 주소에서 열리는 다른 페이지의 스크립트는 토큰과 기록을 쓸 수 있어요. 믿을 수 없는 페이지와 주소를 함께 쓴다면 켜지 마세요.'),
        h('li', {}, vault.available ? '켜지 않으면 앱을 새로 열 때마다 다시 넣어야 해요.' : '이 브라우저에서는 자동 연결을 쓸 수 없어요. 앱을 새로 열 때마다 다시 넣어야 해요.'),
        h('li', {}, '학습 기록은 이 기기에 암호화하지 않고 저장돼요. 보낸 기록은 나중에 지워도 Git 이력에 남을 수 있어요.'),
      ),
      button({ class: 'fill-button', on: { click: connect } }, '연결'),
    );

    function refresh() {
      const lv = store.level(player);
      levels.forEach((b) => b.setAttribute('aria-pressed', Number(b.dataset.level) === lv));
      const active = store.activeCharacters();
      characters.forEach((b) => {
        const on = active.includes(b.dataset.character);
        b.setAttribute('aria-pressed', on);
        b.setAttribute('aria-disabled', on && active.length === 1);
        b.lastChild.textContent = on ? '켜짐' : '꺼짐';
      });
      const s = store.status();
      const state = sync.state();
      const code = state.connected ? state.code : (failed ?? state.code);
      records.textContent = `이 기기의 기록 ${s.total}세트${state.connected ? ` · 아직 보내지 않은 기록 ${s.pending}세트` : ''}`;
      const notes = [];
      if (!s.healthy) notes.push('이 기기에 저장하지 못하고 있어요. 앱을 닫으면 저장하지 못한 기록이 사라져요.');
      if (s.conflict) notes.push(`다른 기기와 내용이 다른 기록 ${s.conflict}세트를 따로 보관하고 있어요.`);
      if (s.damaged + (state.rejected ?? 0)) notes.push(`읽을 수 없는 기록 ${s.damaged + (state.rejected ?? 0)}개는 건너뛰었어요.`);
      trouble.textContent = notes.join(' ');
      connection.dataset.code = code;
      connection.textContent = state.running ? '확인하고 있어요…' : (state.connected ? SYNC_TEXT : CONNECT_TEXT)[code];
      if (state.connected && unsealed) connection.append(' 이 브라우저에 토큰을 보관하지 못했어요.');
      if (state.connected && !state.remembered) connection.append(' 앱을 새로 열면 토큰을 다시 넣어야 해요.');
      open.hidden = state.connected || code === 'no-owner';
      form.hidden = open.hidden || !(opened ?? (code === 'auth' || failed !== null));
      open.setAttribute('aria-expanded', !form.hidden);
      recheck.hidden = !state.connected;
      disconnect.hidden = !state.connected;
    }

    show(
      'guardian',
      h('header', {}, h('h1', {}, '보호자'), button({ class: 'plain-button', on: { click: showHome } }, '닫기')),
      h('section', {}, h('h2', {}, `${nameOf(CHARACTERS, player)}의 단계`), h('div', { class: 'choices' }, ...levels)),
      h('section', {}, h('h2', {}, '선택 화면에 보일 캐릭터'), h('p', {}, '기기마다 같은 아이가 같은 캐릭터를 쓰게 해 주세요. 꺼도 기록은 남아요.'), h('div', { class: 'choices' }, ...characters)),
      h('section', {}, h('h2', {}, '학습 기록'), h('p', {}, '푼 문제는 이 기기에 저절로 쌓여요.'), records, trouble, connection, open, form, h('div', { class: 'row' }, recheck, disconnect)),
    );
    refresh();
    refreshGuardian = refresh;
  }

  function onSyncChange() {
    const { code, waitUntil } = sync.state();
    env.clearTimeout(retry);
    if (code === 'limited' && waitUntil) retry = env.setTimeout(() => sync.run(), Math.max(1000, waitUntil - env.wall()));
    refreshGuardian?.();
  }

  // ── 문제 ──

  function start(kind, mode) {
    game = createGame({
      p: player, kind, mode, lv: store.level(player),
      random: env.random, now: env.now, wall: env.wall, newId, pickNew: env.pickNew,
    });
    store.begin(game.record().id);
    if (document.hidden) game.pause();
    showPlay();
  }

  function schedule() {
    env.clearTimeout(timer);
    const ms = game?.msToNext();
    if (ms == null) return;
    timer = env.setTimeout(() => {
      game.tick();
      if (game.view().phase === 'result') {
        showResult();
        return sound.play('done');
      }
      draw();
      schedule();
    }, Math.ceil(ms));
  }

  function leave() {
    env.clearTimeout(timer);
    if (store.close(game.record().id)) sync.run();
    game = null;
    showHome();
  }

  function submit(value, inputToken) {
    const result = game.answer(value, inputToken);
    if (result === 'ignored') return;
    if (result === 'correct') keep();
    draw();
    schedule();
    sound.play(result === 'correct' ? 'right' : 'wrong');
  }

  function keep() {
    let record = game.record();
    if (store.saveActive(record) === 'closed') {
      store.close(record.id);
      record = game.splitRecord();
      store.begin(record.id);
      store.saveActive(record);
    }
    if (game.view().pos === SET_SIZE && store.close(record.id)) sync.run();
  }

  const starRow = (theme) => Array.from({ length: SET_SIZE }, () => h('span', { svg: star(theme) }));
  const fillStars = (row, box, count) => {
    row.forEach((el, i) => el.classList.toggle('on', i < count));
    box.setAttribute('aria-label', `${SET_SIZE}문제 중 ${count}문제 완료`);
  };

  function showPlay() {
    const row = starRow(store.theme(player));
    const stars = h('div', { class: 'stars', role: 'img' }, ...row);
    const type = h('span', { class: 'type' });
    const line = h('span', { class: 'line' });
    const body = h('div', { class: 'problem' });
    const mark = h('span', { class: 'mark', 'aria-hidden': 'true' });
    const words = h('span');
    const feedback = h('p', { class: 'feedback', role: 'status' }, mark, words);
    const hint = h('div', { class: 'hint' });
    const pad = h('div', { class: 'pad' });
    const keys = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 10].map((n) => button({ class: 'key', 'data-n': n }, String(n)));
    pad.append(...keys.slice(0, 10), h('span', { class: 'blank' }), keys[10]);
    listenPad(pad);

    let shownPos = 0; // 지금 그려 둔 문제의 자리
    let slot = null; // 물음표 칸
    let cells = null; // 열린 힌트의 칸
    let count = null;

    const update = () => {
      const v = game.view();
      if (shownPos !== v.pos) {
        shownPos = v.pos;
        slot = drawProblem(body, v.problem);
        cells = null;
        const focused = hint.contains(document.activeElement);
        hint.replaceChildren(button({ class: 'plain-button hint-open', on: { click: openHint } }, '힌트 보기'));
        if (focused) hint.firstChild.focus();
      }
      fillStars(row, stars, v.stars);
      type.textContent = TYPE_NAMES[v.problem.t];
      line.textContent = v.line;
      slot.textContent = v.solved || v.reveal ? v.answer : '?';
      slot.classList.toggle('reveal', v.reveal);
      feedback.dataset.kind = v.feedback ? (v.feedback.ok ? 'ok' : 'retry') : '';
      mark.textContent = v.feedback ? (v.feedback.ok ? '✓' : '↻') : '';
      words.textContent = v.feedback?.text ?? '';
      if (v.hint) {
        if (!cells) drawHint(v);
        cells.forEach((cell, i) => cell.matches('button') && cell.setAttribute('aria-pressed', v.checked.has(i)));
        count.textContent = v.checked.size;
      }
      hint.querySelectorAll('button').forEach((b) => b.setAttribute('aria-disabled', v.solved));
      pad.classList.toggle('locked', v.locked);
      keys.forEach((k) => {
        k.setAttribute('aria-disabled', v.locked);
        k.classList.toggle('reveal', v.reveal && Number(k.dataset.n) === v.answer);
      });
    };

    function openHint() {
      const focused = hint.contains(document.activeElement);
      if (!game.openHint()) return;
      update();
      sound.play('hint');
      if (focused) (hint.querySelector('button') ?? pad.querySelector('button')).focus();
    }

    function drawHint(v) {
      cells = hintCells(v.problem).map((c, i) => {
        const attrs = { class: `cell${c.grouped ? ' grouped' : ''}`, 'data-shape': c.shape, svg: shapeSvg(c.shape) };
        if (!c.target) return h('span', attrs);
        return button({ ...attrs, 'aria-label': `${i + 1}번째 칸 세기`, on: { click: () => game.check(i) && update() } });
      });
      count = h('b', {}, '0');
      hint.replaceChildren(h('div', { class: 'cells' }, ...cells), h('p', { class: 'count', role: 'status' }, h('span', {}, '센 수'), count));
    }

    show(
      'play',
      h('div', { class: 'top' }, button({ class: 'quit', 'aria-label': '그만하고 홈으로', on: { click: leave } }, '그만'), stars, h('span', { class: 'face small', svg: face(player) })),
      h('div', { class: 'question' }, h('h1', {}, type, ' ', line), body, feedback),
      hint,
      pad,
    );
    draw = update;
    draw();
    schedule();
  }

  function listenPad(pad) {
    const down = (key, id) => {
      cancelPress();
      press = { key, id, token: game.inputToken() };
      key.classList.add('down');
    };
    pad.addEventListener('pointerdown', (e) => {
      const key = e.target.closest('.key');
      // 기기를 쥔 엄지가 다른 버튼에 닿아 있어도 풀 수 있게, 나중에 누른 하나만 받는다.
      if (key && e.button === 0) down(key, e.pointerId);
    });
    pad.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const key = e.target.closest('.key');
      if (!key) return;
      e.preventDefault();
      if (!e.repeat) down(key, 'keyboard');
    });
    pad.addEventListener('keyup', (e) => {
      if (press?.id !== 'keyboard' || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      release(e.target.closest('.key') === press.key);
    });
    // 화면 읽기 프로그램은 누르기 없이 click만 보낸다.
    pad.addEventListener('click', (e) => {
      const key = e.target.closest('.key');
      if (key && e.detail === 0) submit(Number(key.dataset.n), game.inputToken());
    });
  }

  function cancelPress() {
    press?.key.classList.remove('down');
    press = null;
  }

  function release(ok) {
    const { key, token } = press;
    cancelPress();
    if (ok && game) submit(Number(key.dataset.n), token);
  }

  // ── 결과 ──

  function showResult() {
    const theme = store.theme(player);
    const row = starRow(theme);
    const stars = h('div', { class: 'stars', role: 'img' }, ...row);
    fillStars(row, stars, SET_SIZE);
    const again = () => {
      game.again();
      store.begin(game.record().id);
      showPlay();
    };
    show(
      'result',
      stars,
      h('div', { class: 'result-art' }, h('div', { class: 'theme-art', svg: resultArt(theme) }), h('span', { class: 'face', svg: face(player) })),
      h(
        'div',
        { class: 'result-text' },
        h('h1', {}, `${SET_SIZE}문제 완료!`),
        h('p', {}, `한 번에 맞힌 문제 ${game.view().firstTry}개`),
        h('p', {}, `걸린 시간 ${timeText(game.view().seconds)}`),
        button({ class: 'fill-button', on: { click: again } }, '한 번 더'),
        button({ class: 'plain-button', on: { click: leave } }, '끝내기'),
      ),
    );
  }

  // ── 화면 전체의 이벤트 ──

  window.addEventListener('pointerup', (e) => {
    if (press?.id === e.pointerId) release(inside(press.key, e));
  });
  window.addEventListener('pointercancel', (e) => {
    if (press?.id === e.pointerId) cancelPress();
  });
  // 돌아왔다는 알림이 모두 빠졌어도 누르면 문제와 소리를 잇는다.
  for (const type of ['pointerdown', 'keydown', 'click']) root.addEventListener(type, () => away && followVisibility(), true);
  root.addEventListener(
    'pointerdown',
    (e) => {
      ignoreClick = false;
      const pressed = e.target.closest('button');
      if (pressed && pressed.getAttribute('aria-disabled') !== 'true') sound.play('tap');
    },
    true,
  );
  // iPhone은 손을 뗄 때부터 소리를 허락한다.
  for (const type of ['pointerup', 'click', 'keydown']) root.addEventListener(type, () => sound.wake(), true);
  root.addEventListener('keydown', () => (ignoreClick = false), true);
  root.addEventListener(
    'click',
    (e) => {
      const again = entered && e.detail > 0 && e.timeStamp - entered.at < DOUBLE_TAP && Math.hypot(e.clientX - entered.x, e.clientY - entered.y) < SAME_PLACE;
      if (ignoreClick || again) {
        e.stopPropagation();
        e.preventDefault();
      } else tapped = { x: e.clientX, y: e.clientY, at: e.timeStamp };
      ignoreClick = false;
    },
    true,
  );
  root.addEventListener('contextmenu', (e) => {
    if (e.target.closest('button')) e.preventDefault();
  });

  let width = window.innerWidth;
  window.addEventListener('resize', () => {
    // 주소창이 접히며 높이만 바뀔 때는 누르던 버튼을 취소하지 않는다.
    if (window.innerWidth !== width) cancelPress();
    width = window.innerWidth;
  });
  window.addEventListener('blur', () => {
    cancelPress();
    hold?.();
  });
  const followVisibility = () => {
    away = document.hidden;
    if (game) {
      if (document.hidden) game.pause();
      else game.resume();
      if (draw) {
        draw();
        schedule();
      }
    }
    sound.hide(document.hidden);
  };
  document.addEventListener('visibilitychange', () => {
    cancelPress();
    hold?.();
    followVisibility();
  });
  // 돌아왔다는 알림이 빠져도 숫자판이 잠기거나 소리가 멈춘 채 남지 않게 한다.
  for (const type of ['pageshow', 'focus']) window.addEventListener(type, followVisibility);
  window.addEventListener('online', () => sync.run());
  window.addEventListener('storage', (e) => {
    if (e.key === 'mp1:sync' || e.key === null) sync.refresh();
  });

  store.recover(() => sync.run());
  showWho();
  sync.start();
}

// 식이나 관계도를 그리고 물음표 칸을 돌려준다.
function drawProblem(body, p) {
  const slot = h('b', { class: 'slot' }, '?');
  if (p.t === '+' || p.t === '-') {
    body.replaceChildren(h('p', { class: 'eq' }, h('span', {}, p.a), h('span', {}, p.t === '+' ? '+' : '−'), h('span', {}, p.b), h('span', {}, '='), slot));
    return slot;
  }
  const splitting = p.t === 's';
  slot.classList.add('box', 'part-right');
  slot.classList.toggle('dashed', !splitting);
  body.replaceChildren(
    h(
      'div',
      { class: `bond ${splitting ? 'split' : 'join'}`, 'aria-hidden': 'true' },
      h('b', { class: 'box whole' }, p.a),
      h('span', { class: 'links', svg: arrows('tall', TALL, splitting) + arrows('low', LOW, splitting) }),
      h('b', { class: 'box part-left' }, p.b),
      slot,
    ),
  );
  return slot;
}
