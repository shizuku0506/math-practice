// 실제 Chrome에서 하는 인수 검사. `npm run test:browser`로 실행한다.
// SHOTS=폴더 를 주면 눈으로 볼 화면을 PNG로 남긴다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { after, before, test as nodeTest } from 'node:test';
import { launch, serve, sleep } from './chrome.js';

const THEMES = ['plain', 'forest', 'sea', 'night'];
const SIZES = [
  // 폭, 높이, 열, 숫자 버튼의 최소 크기
  [360, 600, 1, 48],
  [393, 650, 1, 52],
  [640, 300, 2, 48],
  [852, 330, 2, 48],
  [800, 1100, 1, 64],
  [1280, 600, 2, 64],
  [1472, 780, 2, 64],
];
const PRAISE_AND_LOCK = 1400;
const BOND = '[data-kind="bond"] [data-mode="mix"]';
const Q = (t, a, b, lim = 10) => ({ t, a, b, lim });
const answerOf = (p) => (p.t === '+' ? p.a + p.b : p.a - p.b);
const metaOf = (profiles, active = Object.keys(profiles)) => ({ v: 1, active, profiles });

const test = (name, run) => nodeTest(name, { timeout: 240_000 }, run);

let server;
let chrome;
before(async () => {
  server = await serve();
  chrome = await launch();
  if (process.env.SHOTS) await mkdir(process.env.SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close();
  server?.close();
});

// ── 조작 ──

// 저장소를 채운 새 창에서 캐릭터 선택 화면을 연다. 창이 쌓이면 터치 입력이 멈추므로
// 저장소를 함께 쓰는 창(context)을 열 때가 아니면 이전 창을 닫는다.
let opened = [];
async function fresh({ setup = { clock: true }, meta, context, ...view } = {}) {
  if (!context) await Promise.all(opened.splice(0).map((old) => old.close()));
  const p = await chrome.page(server.origin, { context });
  opened.push(p);
  await p.open(view);
  await p.eval(`sessionStorage.setItem('test-setup', ${JSON.stringify(JSON.stringify(setup))})`);
  if (meta) await p.eval(`localStorage.setItem('mp1:meta', ${JSON.stringify(JSON.stringify(meta))})`);
  await p.reload();
  return p;
}
const advance = (p, ms) => p.eval(`__test.advance(${ms})`);
const screenOf = (p) => p.eval('document.documentElement.dataset.screen');
const text = (p, selector) => p.eval(`document.querySelector(${JSON.stringify(selector)})?.textContent`);
const choose = (p, id = 'rabbit') => p.tap(`[data-id="${id}"]`);
const press = (p, n) => p.tap(`[data-n="${n}"]`);

async function play(queue, { theme = 'plain', lv = 2, mode, ...view } = {}) {
  const p = await fresh({ setup: { clock: true, queue }, meta: metaOf({ rabbit: { lv, theme } }), ...view });
  await choose(p);
  await p.tap(mode ? `[data-mode="${mode}"]` : BOND);
  await advance(p, 400);
  return p;
}
async function wrong(p, value) {
  await press(p, value);
  await advance(p, 800);
}
async function solve(p, value) {
  await press(p, value);
  await advance(p, PRAISE_AND_LOCK);
}
// 화면에 보이는 문제를 읽어 답한다.
const readAnswer = (p) =>
  p.eval(`(() => {
    const eq = document.querySelector('.eq');
    if (eq) { const [a, sign, b] = [...eq.children].map((x) => x.textContent); return sign === '+' ? Number(a) + Number(b) : a - b; }
    return document.querySelector('.whole').textContent - document.querySelector('.part-left').textContent;
  })()`);
async function finish(p, { wrongs = 0, count = 10 } = {}) {
  for (let i = 0; i < count; i++) {
    const answer = await readAnswer(p);
    if (i < wrongs) await wrong(p, (answer + 1) % 11);
    await solve(p, answer);
  }
}
async function openGuardian(p) {
  const at = await p.center('.guardian-open');
  await p.touch('touchStart', [at]);
  await advance(p, 3000);
  await p.touch('touchEnd', []);
  assert.equal(await screenOf(p), 'guardian');
}
const quiet = (p) => {
  const found = p.problems.filter((x) => !x.startsWith('verbose:'));
  assert.deepEqual(found, [], '콘솔 오류');
};
async function shot(p, name) {
  if (process.env.SHOTS) await p.shot(`${process.env.SHOTS}/${name}.png`);
}

// ── 측정 ──

// 스크롤, 잘림, 겹침, 줄바꿈, 작은 조작 대상을 찾아 글로 돌려준다.
const LAYOUT = `(() => {
  const found = [];
  for (const box of [document.documentElement, document.querySelector('.stage')])
    if (box.scrollHeight > box.clientHeight || box.scrollWidth > box.clientWidth) found.push('스크롤 ' + box.scrollWidth + 'x' + box.scrollHeight);
  const shown = (el) => el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0;
  const name = (el) => (el.getAttribute('class') || el.tagName) + ':' + el.textContent.trim().slice(0, 14);
  const items = [...document.querySelectorAll('.screen button, .screen input, .screen h1, .screen h2, .screen p, .screen .face, .screen .stars, .screen .box, .screen .eq, .screen .cells, .screen .sample, .screen .theme-art svg, .screen .arrows')]
    .filter((el) => shown(el) && (el.textContent.trim() || el.querySelector('svg') || el.matches('svg, input')));
  const rects = new Map(items.map((el) => [el, el.getBoundingClientRect()]));
  for (const [el, r] of rects) {
    if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) found.push('잘림 ' + name(el));
    if (el.matches('button') && (r.width < 44 || r.height < 44)) found.push('작음 ' + name(el) + ' ' + r.width + 'x' + r.height);
    if (el.matches('h1, h2, p, button') && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 6)) found.push('넘침 ' + name(el));
  }
  for (const [x, a] of rects) for (const [y, b] of rects) {
    if (x === y || x.contains(y) || y.contains(x) || !(x.compareDocumentPosition(y) & 4)) continue;
    if (x.matches('.theme-art svg') && y.matches('.result .face')) continue;
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w > 0.5 && h > 0.5) found.push('겹침 ' + name(x) + ' / ' + name(y) + ' ' + w.toFixed(1) + 'x' + h.toFixed(1));
  }
  const walker = document.createTreeWalker(document.querySelector('.screen'), NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.data.trim() || !shown(node.parentElement) || node.parentElement.closest('.guardian')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if (range.getClientRects().length > 1) found.push('줄바꿈 ' + node.data);
  }
  return found;
})()`;
const checkLayout = async (p, where) => assert.deepEqual(await p.eval(LAYOUT), [], where);

const KEYS = `[...document.querySelectorAll('.key')].map((k) => { const r = k.getBoundingClientRect(); return [Number(k.dataset.n), r.x, r.y, r.width, r.height]; })`;
const BUTTONS = `[...document.querySelectorAll('.screen button')].map((k) => { const r = k.getBoundingClientRect(); return [k.textContent, r.x, r.y, r.width, r.height]; })`;
function same(actual, expected, where) {
  assert.equal(actual.length, expected.length, where);
  actual.forEach((a, i) => a.forEach((v, k) => (k ? assert.ok(Math.abs(v - expected[i][k]) <= 1, `${where}: ${a} ≠ ${expected[i]}`) : assert.equal(v, expected[i][k]))));
}

// 두 화살표의 끝점, 도착 상자, 간격, 화살촉 크기를 화면 좌표로 잰다(디자인 §4).
const ARROWS = `(() => {
  const rect = (s) => document.querySelector(s).getBoundingClientRect();
  const svg = [...document.querySelectorAll('.links svg')].filter((x) => x.checkVisibility());
  const m = svg[0].getScreenCTM();
  const at = (x, y) => { const q = new DOMPoint(x, y).matrixTransform(m); return [q.x, q.y]; };
  const box = svg[0].getBoundingClientRect();
  const lines = [...svg[0].querySelectorAll('path:not(.head)')];
  const heads = [...svg[0].querySelectorAll('.head')].map((h) => h.getAttribute('d').match(/-?[\\d.]+/g).map(Number));
  const slot = getComputedStyle(document.querySelector('.slot'));
  return {
    svgs: svg.length, lines: lines.length, heads: heads.length,
    whole: rect('.whole').toJSON(), left: rect('.part-left').toJSON(), right: rect('.part-right').toJSON(), box: box.toJSON(),
    arrows: lines.map((line, i) => {
      const a = line.getPointAtLength(0);
      const [tx, ty, x1, y1, x2, y2] = heads[i];
      const css = getComputedStyle(line);
      return { from: at(a.x, a.y), tip: at(tx, ty), wings: [at(x1, y1), at(x2, y2)], width: parseFloat(css.strokeWidth) * m.a, dash: css.strokeDasharray, color: css.stroke, fill: getComputedStyle(svg[0].querySelectorAll('.head')[i]).fill };
    }),
    text: getComputedStyle(document.body).color, border: slot.borderTopStyle, hidden: !!document.querySelector('.bond').closest('[aria-hidden="true"]'),
  };
})()`;
async function checkArrows(p, splitting, where) {
  const m = await p.eval(ARROWS);
  const close = (a, b, message) => assert.ok(Math.abs(a - b) <= 1, `${where} ${message}: ${a} ≠ ${b}`);
  assert.deepEqual([m.svgs, m.lines, m.heads], [1, 2, 2], where);
  // 가르기는 전체가 위, 모으기는 두 부분이 위다. 화살표는 언제나 위에서 아래로 간다.
  const rows = splitting ? m.left.top - m.whole.bottom : m.whole.top - m.left.bottom;
  assert.ok(rows >= 20, `${where} 두 행 간격 ${rows}`);
  m.arrows.forEach((arrow, i) => {
    const part = i ? m.right : m.left;
    const [wholeEnd, partEnd] = splitting ? [arrow.from, arrow.tip] : [arrow.tip, arrow.from];
    close(wholeEnd[0], m.whole.left + m.whole.width * (i ? 0.75 : 0.25), '전체 상자 쪽 끝');
    close(partEnd[0], part.left + part.width / 2, '부분 상자 쪽 끝');
    for (const gap of splitting ? [wholeEnd[1] - m.whole.bottom, part.top - partEnd[1]] : [partEnd[1] - part.bottom, m.whole.top - wholeEnd[1]]) assert.ok(gap >= 1.99 && gap <= 4.01, `${where} 간격 ${gap}`);
    const [w1, w2] = arrow.wings;
    const base = [(w1[0] + w2[0]) / 2, (w1[1] + w2[1]) / 2];
    assert.ok(Math.hypot(w1[0] - w2[0], w1[1] - w2[1]) >= 7.99, `${where} 화살촉 밑변`);
    assert.ok(Math.hypot(arrow.tip[0] - base[0], arrow.tip[1] - base[1]) >= 7.99, `${where} 화살촉 길이`);
    // 화살촉은 선 방향으로 놓이고 그림 밖으로 나가지 않는다.
    const turn = (base[0] - arrow.from[0]) * (arrow.tip[1] - arrow.from[1]) - (base[1] - arrow.from[1]) * (arrow.tip[0] - arrow.from[0]);
    assert.ok(Math.abs(turn) < 3, `${where} 화살촉 방향`);
    for (const [x, y] of [arrow.tip, w1, w2]) assert.ok(x >= m.box.left && x <= m.box.right && y >= m.box.top && y <= m.box.bottom, `${where} 화살촉 잘림`);
    assert.ok(arrow.width >= 2, `${where} 선 굵기 ${arrow.width}`);
    assert.deepEqual([arrow.dash, arrow.color, arrow.fill], ['none', m.text, m.text], where);
  });
  assert.ok(m.arrows[0].from[0] < m.arrows[1].from[0] && m.arrows[0].tip[0] < m.arrows[1].tip[0], `${where} 선 교차`);
  assert.equal(m.border, splitting ? 'solid' : 'dashed', where);
  assert.ok(m.hidden, where);
  return m;
}

// ── 검사 ──

test('A1 캐릭터 켜기, 단계, 중간에 나가기, 새로고침', async () => {
  const p = await fresh();
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('.who-card')].map((x) => x.textContent)`), ['토끼']);
  await choose(p);
  await openGuardian(p);
  await p.tap('[data-level="2"]');
  await p.tap('[data-character="whale"]');
  await p.tap('header > button');
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('.mode')].map((x) => x.firstChild.textContent)`), ['덧셈만', '뺄셈만', '혼합', '가르기만', '모으기만', '혼합']);
  await p.tap('[data-mode="add"]');
  await advance(p, 400);
  await press(p, await readAnswer(p));
  await advance(p, 500);
  await p.tap('.quit');
  await advance(p, 5000);
  assert.equal(await screenOf(p), 'home');
  await p.reload();
  assert.equal(await screenOf(p), 'who');
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('.who-card')].map((x) => x.dataset.id)`), ['whale', 'rabbit']);
  const [entry] = await p.eval('__test.records()');
  assert.equal(entry.state, 'pending');
  assert.deepEqual([entry.record.p, entry.record.lv, entry.record.q.length, entry.record.done], ['rabbit', 2, 1, 0]);
  for (const [id, lv] of [['rabbit', '2'], ['whale', '1']]) {
    await choose(p, id);
    await openGuardian(p);
    assert.equal(await p.eval(`document.querySelector('[data-level][aria-pressed="true"]').dataset.level`), lv);
    await p.tap('header > button');
    await p.tap('.face-button');
  }
  quiet(p);
});

test('A2-1 고른 계산 모드만 나온다', async () => {
  for (const lv of [1, 2, 3]) {
    const p = await fresh({ meta: metaOf({ rabbit: { lv } }) });
    await choose(p);
    const signs = [];
    const run = async () => {
      await advance(p, 400);
      for (let i = 0; i < 10; i++) {
        signs.push(await p.eval(`document.querySelector('.eq').children[1].textContent`));
        await solve(p, await readAnswer(p));
      }
      assert.equal(await screenOf(p), 'result');
      return signs.splice(0).join('');
    };
    await p.tap('[data-mode="add"]');
    assert.equal(await run(), '++++++++++');
    await p.tap('.result .fill-button');
    assert.equal(await run(), '++++++++++');
    await p.tap('.result .plain-button');
    await p.tap('[data-mode="sub"]');
    assert.equal(await run(), '−−−−−−−−−−');
    await p.tap('.result .plain-button');
    await p.tap('[data-mode="mix"]');
    assert.equal([...(await run())].sort().join(''), '+++++−−−−−');
    quiet(p);
  }
});

test('A4 잠금, 힌트, 체크, 다음 문제 초기화, 세 자리 뒤 복습', async () => {
  const p = await fresh({ setup: { clock: true, queue: [Q('s', 10, 6), Q('s', 10, 2), Q('s', 10, 3)] }, meta: metaOf({ rabbit: { lv: 2 } }) });
  await choose(p);
  await p.tap(BOND);
  await advance(p, 200);
  await press(p, 4);
  await p.tap('.hint-open');
  await p.tap('.cell:nth-child(7)');
  await p.tap('.cell:nth-child(8)');
  await p.tap('.cell:nth-child(8)');
  await advance(p, 250);
  await press(p, 3);
  await advance(p, 300);
  await press(p, 4);
  assert.equal(await text(p, '.count b'), '2');
  assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 0);
  assert.equal(await text(p, '.feedback'), '↻다시 생각해 볼까?');
  await advance(p, 500);
  await press(p, 4);
  assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 1);
  assert.equal(await text(p, '.line'), '10 − 6 = 4');
  assert.equal(await text(p, '.feedback'), '✓잘했어!');
  await advance(p, PRAISE_AND_LOCK);
  assert.equal(await text(p, '.hint'), '힌트 보기');
  assert.equal(await text(p, '.feedback'), '');
  assert.equal(await p.eval(`document.querySelectorAll('.reveal, .cell').length`), 0);
  await solve(p, 8);
  await solve(p, 7);
  assert.equal(await text(p, '.line'), '10을 6과 몇으로 가를까?');
  quiet(p);
});

test('A5 연타와 세 번째 오답, 0이 답인 문구', async () => {
  for (const manual of [false, true]) {
    const p = await play([Q('j', 10, 7)]);
    if (manual) await p.tap('.hint-open');
    for (let i = 0; i < 4; i++) await press(p, 10);
    assert.equal(await text(p, '.feedback'), '↻다시 생각해 볼까?');
    assert.equal(await p.eval(`document.querySelectorAll('.cell').length`), manual ? 10 : 0);
    await advance(p, 800);
    await wrong(p, 10);
    assert.equal(await p.eval(`document.querySelectorAll('.cell[data-shape="ring"]').length`), 3);
    assert.equal(await text(p, '.feedback'), '↻하나씩 짚어 보자');
    await wrong(p, 10);
    assert.equal(await text(p, '.line'), '7 + 3 = 10');
    assert.equal(await text(p, '.feedback'), '↻같은 숫자를 눌러 봐');
    assert.deepEqual(await p.eval(`[...document.querySelectorAll('.reveal')].map((x) => x.textContent)`), ['3', '3']);
    await advance(p, 60_000);
    assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 0);
    await press(p, 3);
    assert.equal(await p.eval(`document.querySelectorAll('.key.reveal').length`), 0);
    assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 1);
    quiet(p);
  }
  for (const [q, words] of [[Q('+', 0, 0), '아무것도 없으면 0이야'], [Q('-', 5, 5), '남은 게 없으면 0이야'], [Q('s', 10, 10), '남은 게 없으면 0이야'], [Q('j', 10, 10), '더 넣을 게 없으면 0이야']]) {
    const p = await play([q]);
    await wrong(p, 1);
    await wrong(p, 1);
    assert.equal(await text(p, '.feedback'), `↻${words}`);
    assert.equal(await text(p, '.count b'), '0');
    await wrong(p, 1);
    assert.equal(await text(p, '.feedback'), `↻${words}`);
    assert.equal(await text(p, '.key.reveal'), '0');
    quiet(p);
  }
});

test('A7 숨김 동안 잠금과 전환이 멈춘다, 첫 오답 3자리', async () => {
  const p = await play([Q('+', 2, 3)], { mode: 'add' });
  const hide = (on) => p.eval(`Object.defineProperty(document, 'hidden', { configurable: true, value: ${on} }); document.dispatchEvent(new Event('visibilitychange'))`);
  const locked = () => p.eval(`document.querySelector('.pad').classList.contains('locked')`);
  await press(p, 1);
  await advance(p, 300);
  await hide(true);
  await advance(p, 10_000);
  await hide(false);
  await advance(p, 490);
  assert.equal(await locked(), true);
  await advance(p, 20);
  assert.equal(await locked(), false);
  // 누른 채 숨기면 그 입력은 버린다.
  await p.touch('touchStart', [await p.center('[data-n="5"]')]);
  await hide(true);
  await hide(false);
  await p.touch('touchEnd', []);
  assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 0);
  await press(p, 5);
  await advance(p, 600);
  await hide(true);
  await advance(p, 10_000);
  await hide(false);
  await advance(p, 390);
  assert.equal(await text(p, '.feedback'), '✓잘했어!');
  await advance(p, 20);
  assert.equal(await text(p, '.feedback'), '');
  await advance(p, 400);
  await finish(p, { wrongs: 2, count: 9 });
  assert.equal(await text(p, '.result p'), '한 번에 맞힌 문제 7개');
  // 숨긴 시간과 마지막 칭찬은 걸린 시간에 넣지 않는다.
  const [{ record }] = await p.eval('__test.records()');
  assert.equal(await text(p, '.result p + p'), `걸린 시간 ${record.sec}초`);
  quiet(p);
});

test('A8-1~4, D1, D15 네 테마와 모든 크기에서 배치와 화살표', async () => {
  for (const [width, height, columns, key] of SIZES) {
    const first = {};
    for (const theme of THEMES) {
      for (const [b, x] of [[7, 3], [10, 0]]) {
        const where = `${width}x${height} ${theme} b=${b}`;
        const p = await play([Q('s', 10, b), Q('j', 10, b), Q('s', 10, 0)], { theme, width, height });
        const keys = await p.eval(KEYS);
        for (const [n, , , w, h] of keys) assert.ok(w >= key && h >= key, `${where} ${n} ${w}x${h}`);
        const split = await checkArrows(p, true, `${where} 가르기`);
        const typeAt = await p.center('.type');
        await solve(p, x);
        const join = await checkArrows(p, false, `${where} 모으기`);
        for (const box of ['whole', 'left', 'right']) for (const k of ['x', 'width', 'height']) assert.ok(Math.abs(split[box][k] - join[box][k]) <= 1, where);
        assert.ok(Math.abs(split.whole.y - join.left.y) <= 1 && Math.abs(split.left.y - join.whole.y) <= 1, `${where} 두 유형의 자리`);
        assert.ok(Math.abs((await p.center('.type')).y - typeAt.y) <= 1);
        const step = async (name) => {
          await checkLayout(p, `${where} ${name}`);
          same(await p.eval(KEYS), keys, `${where} ${name}`);
          await checkArrows(p, false, `${where} ${name}`);
          if (theme !== 'plain' && b === 7) same(await p.eval(BUTTONS), first[name], `${where} ${name} 테마 차이`);
          else if (b === 7) first[name] = await p.eval(BUTTONS);
        };
        await step('초기');
        if (b === 7) await shot(p, `${theme}-${width}x${height}-ask`);
        await p.tap('.hint-open');
        await step('힌트');
        if (b === 7) await p.tap('.cell:nth-child(8)');
        for (const i of [1, 2, 3]) {
          await wrong(p, 9);
          await step(`오답 ${i}`);
        }
        if (b === 7) await shot(p, `${theme}-${width}x${height}-wrong3`);
        await press(p, x);
        await step('정답');
        await advance(p, PRAISE_AND_LOCK);
        await checkLayout(p, `${where} 다음 문제`);
        same(await p.eval(KEYS), keys, `${where} 다음 문제`);
        const [hint, firstKey] = [await p.center('.hint'), keys[0]];
        assert.equal(firstKey[1] > hint.x + 100, columns === 2, `${where} 열`);
        quiet(p);
      }
    }
  }
});

test('A8-1 식 화면과 힌트가 모든 크기에 들어간다', async () => {
  for (const [width, height] of SIZES) {
    for (const [q, mode] of [[Q('+', 6, 4), 'add'], [Q('-', 10, 10), 'sub'], [Q('+', 2, 3, 5), 'add']]) {
      const p = await play([q], { mode, width, height });
      const where = `${width}x${height} ${q.a}${q.t}${q.b}`;
      const size = await p.eval(`parseFloat(getComputedStyle(document.querySelector('.eq')).fontSize)`);
      assert.ok(size >= (width > height ? 28 : 40), where);
      await checkLayout(p, where);
      for (let i = 0; i < 3; i++) await wrong(p, 1);
      await checkLayout(p, `${where} 오답 3`);
      const cell = await p.eval(`document.querySelector('.cell').getBoundingClientRect().width`);
      assert.ok(cell >= 44);
    }
  }
});

test('A8-5 회전해도 진행을 유지하고, 누르던 버튼은 채점하지 않는다', async () => {
  const p = await play([Q('j', 10, 7), Q('j', 10, 6)]);
  await p.tap('.hint-open');
  await p.tap('.cell:nth-child(9)');
  await wrong(p, 9);
  for (const [w, h] of [[852, 330], [640, 300]]) {
    await p.size(w, h);
    await checkLayout(p, `${w}x${h}`);
    assert.equal(await text(p, '.count b'), '1');
    assert.equal(await text(p, '.line'), '7과 몇을 모으면 10이 될까?');
  }
  // 버튼을 누른 채 회전. 도구의 터치는 창 크기를 바꾸면 끊기므로 이벤트를 직접 보내 같은 버튼 안에서 뗀다.
  const pointer = (type) => p.eval(`(() => { const k = document.querySelector('[data-n="3"]'); const r = k.getBoundingClientRect(); k.dispatchEvent(new PointerEvent('${type}', { bubbles: true, isPrimary: true, pointerId: 77, clientX: r.x + 9, clientY: r.y + 9 })); })()`);
  await pointer('pointerdown');
  await p.size(393, 650);
  await pointer('pointerup');
  assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 0);
  await p.size(640, 300);
  await p.touch('touchStart', [await p.center('[data-n="3"]')]);
  await p.size(393, 650);
  await p.touch('touchEnd', []);
  assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 0);
  await p.size(640, 300);
  await wrong(p, 9);
  await wrong(p, 9);
  assert.equal(await text(p, '.key.reveal'), '3');
  await checkLayout(p, '가로 오답 3');
  await press(p, 3);
  await p.size(393, 650);
  await advance(p, PRAISE_AND_LOCK);
  assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 1);
  assert.equal(await text(p, '.line'), '6과 몇을 모으면 10이 될까?');
  await advance(p, 10_000);
  assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 1);
  quiet(p);
});

test('A8-6 빠른 두 번 탭과 길게 누르기', async () => {
  const p = await fresh({ setup: { queue: [Q('j', 10, 7), Q('j', 10, 6)] }, meta: metaOf({ rabbit: { lv: 2 } }) });
  await choose(p);
  await p.tap(BOND);
  await sleep(450);
  await p.eval(`window.menus = 0; addEventListener('contextmenu', (e) => { if (!e.defaultPrevented) menus++; })`);
  await press(p, 9);
  await sleep(300);
  await press(p, 9);
  await sleep(900);
  assert.equal(await text(p, '.feedback'), '↻다시 생각해 볼까?');
  await p.touch('touchStart', [await p.center('[data-n="9"]')]);
  await sleep(1000);
  await p.touch('touchEnd', []);
  assert.equal(await text(p, '.feedback'), '↻하나씩 짚어 보자');
  assert.deepEqual(await p.eval(`[menus, visualViewport.scale, String(getSelection())]`), [0, 1, '']);
  assert.equal(await p.eval(`[...document.querySelectorAll('button')].every((b) => getComputedStyle(b).userSelect === 'none')`), true);
  // 헤드리스 Chrome은 길게 눌러도 선택 메뉴를 열지 않으므로 이벤트를 직접 보낸다.
  assert.equal(await p.eval(`[...document.querySelectorAll('button')].every((b) => !b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))`), true);
  assert.equal(await p.eval(`[...document.querySelectorAll('html, body, body *')].every((e) => getComputedStyle(e).touchAction === 'manipulation')`), true);
  assert.equal(await p.eval(`[...document.querySelectorAll('.screen, .screen *')].every((e) => getComputedStyle(e).userSelect === 'none')`), true);
  assert.equal(await p.eval(`/user-scalable|maximum-scale/.test(document.querySelector('meta[name=viewport]').content)`), false);
  // 버튼 밖에서 떼면 채점하지 않는다.
  const at = await p.center('[data-n="3"]');
  await sleep(850);
  await p.touch('touchStart', [at]);
  await p.touch('touchMove', [{ x: at.x, y: at.y - 200 }]);
  await p.touch('touchEnd', []);
  assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 0);
  quiet(p);
});

test('화면이 바뀐 뒤 같은 자리를 이어서 두드려도 한 단계만 간다', async () => {
  for (const [width, height] of [[393, 650], [360, 600], [852, 330]]) {
    const p = await fresh({ width, height });
    const twice = async (selector) => {
      const at = await p.center(selector);
      for (let i = 0; i < 2; i++) {
        await p.touch('touchStart', [at]);
        await p.touch('touchEnd', []);
        await sleep(120);
      }
      await sleep(400);
      return screenOf(p);
    };
    const where = `${width}x${height}`;
    assert.equal(await twice('.who-card'), 'home', where);
    assert.equal(await twice('[data-mode="add"]'), 'play', where);
    assert.equal(await p.eval(`document.querySelectorAll('.cell').length`), 0, `${where} 힌트`);
    assert.equal(await twice('.quit'), 'home', where);
    await p.tap('[data-mode="sub"]');
    await advance(p, 400);
    await finish(p);
    assert.equal(await twice('.result .plain-button'), 'home', where);
    // 화면이 그대로면 빠르게 눌러도 모두 받는다.
    assert.equal((await p.eval('__test.records()')).length, 1);
    quiet(p);
  }
});

test('두 손가락: 나중에 누른 숫자 하나만 채점한다', async () => {
  const p = await play([Q('j', 10, 7)]);
  const [thumb, finger] = [await p.center('[data-n="0"]'), await p.center('[data-n="3"]')];
  await p.touch('touchStart', [{ ...thumb, id: 1 }]);
  await p.touch('touchStart', [{ ...thumb, id: 1 }, { ...finger, id: 2 }]);
  await p.touch('touchEnd', []);
  assert.equal(await text(p, '.feedback'), '✓잘했어!');
  assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 1);
  await advance(p, PRAISE_AND_LOCK);
  assert.equal(await text(p, '.feedback'), '');
  quiet(p);
});

test('보호자 화면은 끝까지 내려 연결 버튼에 닿는다', async () => {
  // Safari 18.4 전에는 container-type이 배치 격리(contain: layout)를 함께 건다. 그 상태로도 확인한다.
  for (const [width, height] of SIZES) {
    const p = await fresh({ width, height });
    await p.eval(`document.querySelector('.stage').style.contain = 'layout size style'`);
    await choose(p);
    await openGuardian(p);
    assert.equal(await p.eval(`document.querySelector('.connect-form').checkVisibility()`), false, '연결 칸은 고를 때만 펼친다');
    await p.scrollTap('.connect-open');
    await p.scrollTap('.connect-form .fill-button');
    assert.equal(await p.eval('document.activeElement.id'), 'token', `${width}x${height}`);
    await p.scrollTap('.guardian header button');
    assert.equal(await screenOf(p), 'home', `${width}x${height}`);
  }
});

test('A8-8 키보드만으로 끝까지', async () => {
  const p = await fresh({ touch: false, setup: { clock: true, queue: [Q('j', 10, 7)] }, meta: metaOf({ rabbit: { lv: 2 } }) });
  const focused = () => p.eval(`(() => { const e = document.activeElement; return e.dataset.n ?? e.getAttribute('aria-label') ?? e.textContent; })()`);
  const tabTo = async (want) => {
    const passed = [];
    for (let i = 0; i < 40; i++) {
      await p.press('Tab');
      const now = await focused();
      passed.push(now);
      if (/^\d+$/.test(want) ? now === want : now.startsWith(want)) {
        const ring = await p.eval(`getComputedStyle(document.activeElement).outlineStyle + parseFloat(getComputedStyle(document.activeElement).outlineWidth)`);
        assert.equal(ring, 'solid3', `${want} 초점 표시`);
        return passed;
      }
    }
    assert.fail(`${want}에 닿지 못함: ${passed}`);
  };
  await tabTo('토끼');
  await p.press('Enter');
  await tabTo('설정');
  await p.press('Enter');
  await tabTo('숲속길');
  await p.press('Enter');
  assert.equal(await p.eval('document.documentElement.dataset.theme'), 'forest');
  await tabTo('닫기');
  await p.press('Enter');
  await tabTo('모으기만');
  await p.press('Enter');
  await advance(p, 400);
  await tabTo('힌트 보기');
  await p.press('Enter');
  assert.equal(await focused(), '8번째 칸 세기');
  await p.press('Enter');
  assert.equal(await text(p, '.count b'), '1');
  const passed = await tabTo('10');
  assert.deepEqual(passed, ['9번째 칸 세기', '10번째 칸 세기', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '10']);
  // 누르고 있어도 한 번만 채점한다.
  await p.key('Enter', 'keyDown');
  for (let i = 0; i < 3; i++) await p.key('Enter', 'keyDown', true);
  await p.key('Enter', 'keyUp');
  // 잠긴 동안 누르기 시작했으면 풀린 뒤에 떼어도 채점하지 않는다.
  await p.key('Enter', 'keyDown');
  await advance(p, 800);
  await p.key('Enter', 'keyDown', true);
  await p.key('Enter', 'keyUp');
  assert.equal(await text(p, '.feedback'), '↻다시 생각해 볼까?');
  for (let i = 0; i < 10; i++) {
    const answer = String(await readAnswer(p));
    if ((await focused()) !== answer) await tabTo(answer);
    await p.press(' ');
    await advance(p, PRAISE_AND_LOCK);
  }
  assert.equal(await screenOf(p), 'result');
  await tabTo('끝내기');
  await p.press('Enter');
  assert.equal(await screenOf(p), 'home');
  quiet(p);
});

test('A9 캐릭터별 기록과 설정', async () => {
  const p = await fresh({ meta: metaOf({ rabbit: { lv: 2, theme: 'sea' }, whale: { lv: 1 } }) });
  await choose(p);
  await p.tap('[data-mode="add"]');
  await advance(p, 400);
  await finish(p, { count: 3 });
  await p.reload();
  await p.until(`__test.records()[0].state === 'pending'`);
  await choose(p, 'whale');
  await p.tap('[data-mode="sub"]');
  await advance(p, 400);
  await finish(p);
  const records = (await p.eval('__test.records()')).map(({ state, record: r }) => [r.p, r.lv, r.mode, r.q.length, r.done, state]).sort();
  assert.deepEqual(records, [['rabbit', 2, 'add', 3, 0, 'pending'], ['whale', 1, 'sub', 10, 1, 'pending']]);
  await p.tap('.result .plain-button');
  await openGuardian(p);
  await p.tap('[data-character="rabbit"]');
  await p.tap('[data-character="whale"]'); // 마지막 하나는 꺼지지 않는다
  assert.equal(await p.eval(`document.querySelector('[data-character="whale"]').getAttribute('aria-pressed')`), 'true');
  await p.tap('[data-character="rabbit"]');
  await p.tap('[data-character="whale"]'); // 지금 쓰는 캐릭터를 끄면 선택 화면으로 간다
  assert.equal(await screenOf(p), 'who');
  await choose(p);
  assert.equal(await p.eval('document.documentElement.dataset.theme'), 'sea');
  await openGuardian(p);
  assert.equal(await p.eval(`document.querySelector('[data-level][aria-pressed="true"]').dataset.level`), '2');
  quiet(p);
});

test('A9 다른 탭이 풀고 있는 세트는 닫지 않는다', async () => {
  const one = await fresh();
  await choose(one);
  await one.tap('[data-mode="add"]');
  await advance(one, 400);
  await finish(one, { count: 2 });
  const two = await fresh({ context: one.context });
  await sleep(200);
  assert.deepEqual((await two.eval('__test.records()')).map((e) => [e.state, e.record.q.length]), [['active', 2]]);
  await one.front();
  await solve(one, await readAnswer(one));
  assert.deepEqual((await two.eval('__test.records()')).map((e) => [e.state, e.record.q.length]), [['active', 3]]);
  opened = [two];
  await one.close();
  await two.front();
  await two.until(`__test.records()[0].state === 'pending'`);
  quiet(two);
});

test('A10 저장을 막아도 연습하고 보호자에게만 알린다', async () => {
  const p = await fresh({ setup: { clock: true, denied: true } });
  await choose(p);
  await p.tap('[data-mode="add"]');
  await advance(p, 400);
  await finish(p);
  assert.equal(await text(p, '.result h1'), '10문제 완료!');
  assert.equal(await p.eval(`/저장/.test(document.body.textContent)`), false);
  await p.tap('.result .plain-button');
  await openGuardian(p);
  assert.match(await text(p, '.status-trouble'), /저장하지 못하고 있어요/);
  assert.match(await text(p, '.status-records'), /기록 1세트/);
  quiet(p);
});

// ── 동기화: 실제 fetch, CORS, 보안 정책, IndexedDB를 거치고 응답만 만든다 ──

const TOKEN = 'github_pat_TESTONLY0000000000';
function fakeGitHub() {
  const files = new Map();
  const blob = (data) => createHash('sha1').update(data).digest('hex');
  const hub = { files, calls: [], private: true, token: TOKEN, lose: 0 };
  hub.handle = (method, path, body, headers) => {
    hub.calls.push({ method, path, body });
    const auth = headers.Authorization ?? headers.authorization;
    if (auth !== `Bearer ${hub.token}`) return { status: 401, data: { message: 'Bad credentials' } };
    const rest = path.replace(/^\/repos\/someone\/math-practice-data/, '');
    if (rest === '') return { status: 200, data: { full_name: 'someone/math-practice-data', private: hub.private, default_branch: 'main' } };
    if (rest.startsWith('/git/trees/')) return { status: 200, data: { truncated: false, tree: [...files].map(([f, c]) => ({ path: f, type: 'blob', sha: blob(c), size: c.length })) } };
    if (rest.startsWith('/git/blobs/')) {
      const found = [...files.values()].find((c) => blob(c) === rest.slice(11));
      return found ? { status: 200, data: { content: found, encoding: 'base64' } } : { status: 404 };
    }
    const file = rest.replace(/^\/contents\//, '');
    if (method === 'GET') return files.has(file) ? { status: 200, data: { content: files.get(file), sha: blob(files.get(file)) } } : { status: 404 };
    if (files.has(file)) return { status: 422, data: { message: 'sha was not supplied' } };
    files.set(file, body.content);
    return hub.lose-- > 0 ? null : { status: 201, data: { content: { sha: blob(body.content) } } };
  };
  return hub;
}
async function connect(p, remember) {
  if (await p.eval(`document.querySelector('.connect-form').hidden`)) await p.scrollTap('.connect-open');
  await p.eval(`document.querySelector('#token').focus()`);
  await p.send('Input.insertText', { text: TOKEN });
  if (remember) await p.scrollTap('label[for="remember"]');
  await p.scrollTap('.connect-form .fill-button');
  assert.equal(await p.eval(`document.querySelector('#token').value`), '');
}
const leaks = (p) =>
  p.eval(`(async () => {
    const stores = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, document.documentElement.outerHTML]);
    const db = await new Promise((r) => { const q = indexedDB.open('mp1-vault'); q.onsuccess = () => r(q.result); });
    const sealed = db.objectStoreNames.length ? await new Promise((r) => { const q = db.transaction('sealed').objectStore('sealed').getAll(); q.onsuccess = () => r(q.result); }) : [];
    db.close();
    const bytes = sealed.map((s) => new TextDecoder('latin1').decode(s.data)).join();
    return { found: (stores + bytes).includes('github_pat_TESTONLY'), sealed: sealed.length, exportable: sealed.map((s) => s.key.extractable) };
  })()`);

test('A11, A13 연결, 응답 유실, 자동 연결, 만료, 복원', async () => {
  const hub = fakeGitHub();
  const setup = {};
  const p = await fresh({ setup });
  await p.intercept(hub.handle);
  await choose(p);
  await p.tap('[data-mode="add"]');
  await sleep(450);
  await press(p, await readAnswer(p));
  await p.tap('.quit');
  const hold = async (page) => {
    await page.touch('touchStart', [await page.center('.guardian-open')]);
    await sleep(3100);
    await page.touch('touchEnd', []);
  };
  await hold(p);
  hub.lose = 1;
  await connect(p, true);
  await p.until(`__test.records()[0].state === 'synced'`);
  assert.equal(hub.files.size, 1);
  const sent = JSON.parse(Buffer.from([...hub.files.values()][0], 'base64'));
  assert.ok(sent.v === 2 && sent.end - sent.at >= 400 && sent.end <= Date.now(), '시작과 종료 시각을 함께 보낸다');
  assert.equal(hub.calls.filter((c) => c.method === 'PUT').length, 1);
  await p.until(`document.querySelector('.status-sync').textContent === '연결됐어요.'`);
  assert.deepEqual(await leaks(p), { found: false, sealed: 1, exportable: [false] });
  assert.ok(hub.calls.every((c) => !JSON.stringify(c).includes('TESTONLY')), '토큰이 주소나 본문에 있음');

  // 새로 열면 보관한 토큰으로 이어서 연결한다. 이미 받은 파일은 다시 받지 않는다.
  hub.calls.length = 0;
  await p.reload();
  await p.until(`JSON.parse(localStorage['mp1:sync'] ?? '{}').code === 'ok'`);
  for (let i = 0; i < 100 && hub.calls.length < 2; i++) await sleep(20);
  assert.deepEqual(hub.calls.map((c) => c.method), ['GET', 'GET']);

  // 만료되면 토큰을 지우고 다시 요청하지 않는다.
  hub.token = 'changed';
  await p.reload();
  await p.until(`JSON.parse(localStorage['mp1:sync']).code === 'auth'`);
  await sleep(100);
  assert.equal((await leaks(p)).sealed, 0);
  hub.calls.length = 0;
  await p.reload();
  await sleep(300);
  assert.equal(hub.calls.length, 0);
  await choose(p);
  await hold(p);
  assert.match(await text(p, '.status-sync'), /만료됐거나/);

  // 기록이 없는 다른 기기에서 연결하면 원격 기록과 단계를 되살린다.
  hub.token = TOKEN;
  const [path, content] = [...hub.files][0];
  const other = JSON.parse(Buffer.from(content, 'base64'));
  hub.files.set(path.replace(other.id, '11111111-1111-4111-8111-111111111111'), Buffer.from(JSON.stringify({ ...other, id: '11111111-1111-4111-8111-111111111111', at: other.at + 1, lv: 3 })).toString('base64'));
  hub.files.set('sets/rabbit/2026-01/22222222-2222-4222-8222-222222222222.json', Buffer.from('{"v":9}').toString('base64'));
  const q = await fresh({ setup });
  await q.intercept(hub.handle);
  await choose(q);
  await hold(q);
  await connect(q, false);
  await q.until(`__test.records().length === 2`);
  await q.until(`/읽을 수 없는 기록 1개/.test(document.querySelector('.status-trouble').textContent)`);
  assert.equal(await q.eval(`document.querySelector('[data-level][aria-pressed="true"]').dataset.level`), '3');
  assert.equal((await leaks(q)).sealed, 0);
  // 토큰은 콘솔에도 남지 않는다. 실패한 응답을 브라우저가 적는 줄은 있을 수 있다.
  assert.ok(![...p.problems, ...q.problems].join().includes('TESTONLY'));
  assert.deepEqual([...p.problems, ...q.problems].filter((x) => !/^(verbose|error: Failed to load resource)/.test(x)), []);
});

test('A13-1 연결 실패와 만료에는 미전송 수를 숨기고, 입력란은 접고 펼 수 있다', async () => {
  const hub = fakeGitHub();
  const p = await fresh();
  await p.intercept(hub.handle);
  await choose(p);
  await p.tap('[data-mode="add"]');
  await advance(p, 400);
  await finish(p, { count: 1 });
  await p.tap('.quit');
  await openGuardian(p);
  const shown = () =>
    p.eval(`(() => {
      const seen = (s) => document.querySelector(s).checkVisibility();
      return { records: document.querySelector('.status-records').textContent, open: seen('.connect-open'), expanded: document.querySelector('.connect-open').getAttribute('aria-expanded'), form: seen('.connect-form') };
    })()`);
  const says = (pattern) => p.until(`${pattern}.test(document.querySelector('.status-sync').textContent)`);
  const local = '이 기기의 기록 1세트';
  const folded = { records: local, open: true, expanded: 'false', form: false };
  const unfolded = { records: local, open: true, expanded: 'true', form: true };
  assert.deepEqual(await shown(), folded);

  // 최초 연결이 401로 거절된다. 안내는 남고, 접었다가 다시 펼 수 있다.
  hub.token = 'other';
  await connect(p, true);
  await says('/올바르지 않아요/');
  assert.deepEqual(await shown(), unfolded);
  await p.scrollTap('.connect-open');
  assert.deepEqual(await shown(), folded);
  assert.match(await text(p, '.status-sync'), /올바르지 않아요/);

  // 다시 연결하면 보내고, 연결된 동안에만 미전송 수를 보인다.
  hub.token = TOKEN;
  await connect(p, true);
  await p.until(`__test.records()[0].state === 'synced'`);
  await advance(p, 1000); // 쓰기 사이의 간격
  await says('/^연결됐어요/');
  assert.deepEqual(await shown(), { records: `${local} · 아직 보내지 않은 기록 0세트`, open: false, expanded: 'false', form: false });

  // 보호자 화면을 연 채 만료된 경우와, 만료된 뒤 다시 연 경우. 둘 다 입력란을 펼쳐 두되 접을 수 있다.
  hub.token = 'other';
  await p.scrollTap('.guardian .row button');
  await says('/만료됐거나/');
  assert.deepEqual(await shown(), unfolded);
  await p.reload();
  await choose(p);
  await openGuardian(p);
  await says('/만료됐거나/');
  assert.deepEqual(await shown(), unfolded);
  await p.scrollTap('.connect-open');
  assert.deepEqual(await shown(), folded);

  // 만료 뒤 재연결하고 해제하면 처음처럼 접힌다.
  hub.token = TOKEN;
  await connect(p, false);
  await says('/^연결됐어요/');
  assert.equal((await shown()).records, `${local} · 아직 보내지 않은 기록 0세트`);
  await p.scrollTap('.guardian .row button:last-child');
  assert.deepEqual(await shown(), folded);
  assert.equal(hub.files.size, 1);
});

test('A13-3 처음 연결이 네트워크나 요청 제한으로 실패하면 토큰을 다시 넣으라고 알린다', async () => {
  const again = '연결하지 못했어요. 잠시 뒤 토큰을 다시 넣어 주세요.';
  for (const [what, reply] of [['차단', null], ['서버 오류', { status: 503 }], ['요청 제한', { status: 429, headers: { 'retry-after': '60' } }]]) {
    const hub = fakeGitHub();
    let broken = true;
    let asked = 0;
    const p = await fresh();
    await p.intercept((...request) => (asked++, broken ? reply : hub.handle(...request)));
    await choose(p);
    await openGuardian(p);
    const shown = () =>
      p.eval(`({ says: document.querySelector('.status-sync').textContent, records: document.querySelector('.status-records').textContent, form: document.querySelector('.connect-form').checkVisibility(), token: document.querySelector('#token').value })`);
    const failed = { says: again, records: '이 기기의 기록 0세트', form: true, token: '' };
    await connect(p, true);
    await p.until(`document.querySelector('.status-sync').textContent && !/확인하고/.test(document.querySelector('.status-sync').textContent)`);
    assert.deepEqual(await shown(), failed, what);
    await p.scrollTap('.connect-open');
    assert.deepEqual(await shown(), { ...failed, form: false }, what);
    await p.scrollTap('.connect-open');
    assert.deepEqual(await shown(), failed, what);
    // 버린 토큰으로 저절로 다시 보내지 않는다.
    const before = asked;
    await p.eval(`window.dispatchEvent(new Event('online'))`);
    await advance(p, 120_000);
    await sleep(200);
    assert.equal(asked, before, what);
    // 제한 시간은 실제 시계로 잰다. 기다린 셈 치고 지운다.
    await p.eval(`localStorage.removeItem('mp1:sync')`);
    await p.reload();
    await choose(p);
    await openGuardian(p);

    // 연결된 뒤의 같은 장애는 토큰을 다시 요구하지 않는다.
    broken = false;
    await connect(p, true);
    await p.until(`/^연결됐어요/.test(document.querySelector('.status-sync').textContent)`);
    broken = true;
    await p.scrollTap('.guardian .row button');
    await p.until(`/자동으로 다시 보내요/.test(document.querySelector('.status-sync').textContent)`);
    const kept = await shown();
    assert.deepEqual([kept.form, kept.records], [false, '이 기기의 기록 0세트 · 아직 보내지 않은 기록 0세트'], what);
    assert.doesNotMatch(kept.says, /토큰을 다시 넣어/, what);
  }

  // 만료된 뒤 다시 넣은 토큰이 네트워크 문제로 실패해도 입력란은 펼쳐 둔다.
  const hub = fakeGitHub();
  let broken = false;
  const p = await fresh();
  await p.intercept((...request) => (broken ? null : hub.handle(...request)));
  await choose(p);
  await openGuardian(p);
  await connect(p, true);
  await p.until(`/^연결됐어요/.test(document.querySelector('.status-sync').textContent)`);
  hub.token = 'other';
  await p.scrollTap('.guardian .row button');
  await p.until(`/만료됐거나/.test(document.querySelector('.status-sync').textContent)`);
  broken = true;
  await connect(p, true);
  await p.until(`document.querySelector('.status-sync').textContent === '${again}'`);
  assert.equal(await p.eval(`document.querySelector('.connect-form').checkVisibility()`), true);
});

test('A14 공개 저장소에는 아무것도 보내지 않는다', async () => {
  const hub = fakeGitHub();
  hub.private = false;
  const p = await fresh();
  await p.intercept(hub.handle);
  await choose(p);
  await p.tap('[data-mode="add"]');
  await advance(p, 400);
  await finish(p, { count: 1 });
  await p.tap('.quit');
  await openGuardian(p);
  await connect(p, true);
  await p.until(`/공개 상태/.test(document.querySelector('.status-sync').textContent)`);
  assert.deepEqual(hub.calls.map((c) => c.method), ['GET']);
  assert.equal((await leaks(p)).sealed, 0);
  assert.equal((await p.eval('__test.records()'))[0].state, 'pending');
});

// ── 디자인 검사 ──

test('D2 화면에 적용된 색의 대비', async () => {
  const p = await fresh();
  const pairs = [['text', 'bg', 4.5], ['text', 'surface', 4.5], ['text', 'shade', 4.5], ['on-primary', 'primary', 4.5], ['correct', 'bg', 4.5], ['correct', 'surface', 4.5], ['retry', 'bg', 4.5], ['retry', 'surface', 4.5], ['dot-a', 'surface', 3], ['dot-a', 'shade', 3], ['dot-b', 'surface', 3], ['dot-b', 'shade', 3], ['border', 'bg', 3], ['border', 'surface', 3], ['border', 'shade', 3], ['focus', 'bg', 3], ['focus', 'surface', 3], ['primary', 'bg', 3], ['primary', 'surface', 3], ['star', 'bg', 3]];
  for (const theme of THEMES) {
    const values = await p.eval(`(() => { document.documentElement.dataset.theme = '${theme}'; const probe = document.body.appendChild(document.createElement('i')); const out = {}; for (const k of ${JSON.stringify([...new Set(pairs.flatMap((x) => x.slice(0, 2)))])}) { probe.setAttribute('class', ''); probe.style.color = 'var(--' + k + ')'; out[k] = getComputedStyle(probe).color.match(/\\d+/g).map(Number); } probe.remove(); return out; })()`);
    const light = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    for (const [a, b, least] of pairs) {
      const [x, y] = [light(values[a]), light(values[b])].sort((m, n) => n - m);
      assert.ok((x + 0.05) / (y + 0.05) >= least, `${theme} ${a}/${b}`);
    }
  }
});

test('D3, D4 문제 화면은 10초 동안 변하지 않고 장식이 없다', async () => {
  const p = await fresh({ setup: {}, meta: metaOf({ rabbit: { theme: 'forest' } }) });
  await choose(p);
  await p.tap('[data-mode="mix"]');
  await sleep(700);
  await p.eval(`window.changes = 0; new MutationObserver((list) => (changes += list.length)).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })`);
  const before = await p.send('Page.captureScreenshot');
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    assert.equal(await p.eval('document.getAnimations().length'), 0);
  }
  assert.equal(await p.eval('changes'), 0);
  // 같은 화면도 다시 그릴 때 테두리 픽셀 몇 개가 조금 달라질 수 있어 눈에 띄는 차이만 센다.
  const after = await p.send('Page.captureScreenshot');
  const changed = await p.eval(`(async () => {
    const pixels = async (data) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const [a, b] = [await pixels('${before.data}'), await pixels('${after.data}')];
    return a.length === b.length ? a.filter((v, i) => Math.abs(v - b[i]) > 16).length : -1;
  })()`);
  assert.equal(changed, 0);
  assert.deepEqual(
    await p.eval(`[document.querySelectorAll('.theme-art').length, document.querySelectorAll('.face').length, document.querySelector('.face').getBoundingClientRect().width, document.querySelectorAll('img, canvas, video, audio').length]`),
    [0, 1, 28, 0],
  );
  assert.equal(await p.eval(`[...document.querySelectorAll('html, body, #app, .stage, .screen, .question')].every((e) => getComputedStyle(e).backgroundImage === 'none')`), true);
  quiet(p);
});

test('D5 정답 1초 뒤 전환하고 잠금 모습이 이어진다', async () => {
  const p = await play([Q('j', 10, 7), Q('j', 10, 6)]);
  await press(p, 3);
  const seen = [];
  for (let t = 0; t < 1500; t += 50) {
    seen.push(await p.eval(`[document.querySelector('.pad').classList.contains('locked'), document.querySelector('.whole').nextSibling.nextSibling.textContent, document.querySelectorAll('.stars .on').length].join()`));
    await advance(p, 50);
  }
  assert.deepEqual([...new Set(seen)], ['true,7,1', 'true,6,1', 'false,6,1']);
  assert.equal(seen.lastIndexOf('true,7,1') + 1, 1000 / 50);
  assert.equal(seen.lastIndexOf('true,6,1') + 1, 1400 / 50);
});

test('D6 움직임 줄이기', async () => {
  const still = `[...document.querySelectorAll('*')].every((e) => ['', '::before', '::after'].every((s) => { const c = getComputedStyle(e, s); return c.transitionDuration.split(', ').every((d) => d === '0s') && c.animationName === 'none'; }))`;
  const p = await play([], { reduced: true, mode: 'mix' });
  assert.equal(await p.eval(still), true);
  await press(p, await readAnswer(p));
  await advance(p, 990);
  assert.equal(await text(p, '.feedback'), '✓잘했어!');
  await advance(p, 410);
  await finish(p, { count: 9 });
  assert.equal(await screenOf(p), 'result');
  assert.equal(await p.eval(still), true);
  assert.equal(await p.eval('document.getAnimations().length'), 0);
  await p.tap('.result .plain-button');
  await p.touch('touchStart', [await p.center('.guardian-open')]);
  assert.equal(await p.eval(`getComputedStyle(document.querySelector('.hold-message')).visibility + document.querySelector('.hold-message').textContent`), 'visible3초 동안 눌러요');
  await p.touch('touchEnd', []);
});

test('D7 결과 문구, 걸린 시간, 한 번 나타나는 캐릭터', async () => {
  for (const first of [0, 7, 10]) {
    const p = await play([], { mode: 'add' });
    if (first === 0) await advance(p, 60_000);
    // 처음부터 끝까지 틀리면 복습도 틀린다. 셋만 틀릴 때 복습은 맞힌다.
    await finish(p, { wrongs: 10 - first });
    const animations = await p.eval(`document.getAnimations().map((a) => [a.effect.getTiming().iterations, a.effect.getTiming().duration])`);
    assert.equal(animations.length, 1);
    assert.ok(animations[0][0] === 1 && animations[0][1] <= 600);
    assert.equal(await p.eval(`document.querySelector('.screen').innerText.replace(/\\s+/g, ' ').trim()`), `10문제 완료! 한 번에 맞힌 문제 ${first}개 걸린 시간 ${{ 0: '1분 21초', 7: '15초', 10: '13초' }[first]} 한 번 더 끝내기`);
    assert.equal(await p.eval(`document.querySelectorAll('.stars .on').length`), 10);
    quiet(p);
  }
});

test('D9, D12 다른 화면의 배치와 조작 대상 크기', async () => {
  for (const [width, height] of SIZES) {
    const first = {};
    for (const theme of THEMES) {
      const p = await fresh({ width, height, meta: metaOf({ hedgehog: {}, whale: {}, turtle: {}, rabbit: { theme } }) });
      const step = async (name) => {
        const where = `${width}x${height} ${theme} ${name}`;
        await checkLayout(p, where);
        const buttons = await p.eval(BUTTONS);
        first[name] ??= buttons;
        same(buttons, first[name], where);
        await shot(p, `${theme}-${width}x${height}-${name}`);
      };
      await step('who');
      assert.ok(await p.eval(`[...document.querySelectorAll('.who-card')].every((c) => c.offsetWidth >= 120 && c.offsetHeight >= 120)`));
      await choose(p);
      await step('home');
      assert.ok(await p.eval(`[...document.querySelectorAll('.mode')].every((c) => c.offsetHeight >= 64)`));
      assert.ok(await p.eval(`document.querySelector('.theme-art').offsetHeight <= innerHeight * 0.2`));
      await p.tap('nav button');
      await step('settings');
      await p.tap('[data-tab="sound"]');
      await step('sound');
      assert.ok(await p.eval(`[...document.querySelectorAll('.volume input, .sound-panel .check-row')].every((e) => e.offsetHeight >= 44)`));
      await p.tap('header > button');
      if (theme === 'plain') {
        await openGuardian(p);
        await shot(p, `guardian-${width}x${height}`);
        await p.scrollTap('.connect-open');
        assert.deepEqual((await p.eval(LAYOUT)).filter((x) => !/^(스크롤|잘림)/.test(x) || /스크롤 \d+/.test(x) && Number(x.match(/\d+/)[0]) > width), [], `${width}x${height} 보호자`);
        assert.ok(await p.eval(`[...document.querySelectorAll('.guardian label.check-row, #token')].every((e) => e.offsetHeight >= 44)`));
        await p.scrollTap('header > button');
      }
      await p.tap('[data-mode="add"]');
      await advance(p, 400);
      await finish(p);
      await p.eval(`document.getAnimations().forEach((a) => a.finish())`);
      await step('result');
      assert.ok(await p.eval(`document.querySelector('.result-art').getBoundingClientRect().height <= innerHeight * 0.25 + 0.01 && [...document.querySelectorAll('.result button')].every((b) => b.offsetHeight >= 56)`));
      quiet(p);
    }
  }
});

test('D10 캐릭터별 테마와 모르는 테마 값', async () => {
  const p = await fresh({ meta: metaOf({ whale: { theme: 'night' }, turtle: { theme: 'autumn' }, rabbit: { theme: 'sea' } }) });
  await p.eval(`window.seen = []; const look = () => { const d = document.documentElement.dataset; const now = d.screen + ':' + d.theme; if (seen.at(-1) !== now) seen.push(now); requestAnimationFrame(look); }; look()`);
  for (const id of ['whale', 'turtle', 'rabbit']) {
    await choose(p, id);
    await sleep(60);
    await p.tap('.face-button');
    await sleep(60);
  }
  assert.deepEqual(await p.eval('seen'), ['who:plain', 'home:night', 'who:plain', 'home:plain', 'who:plain', 'home:sea', 'who:plain']);
  await choose(p, 'turtle');
  await p.tap('nav button');
  await p.tap('[data-theme="forest"].theme-card');
  assert.equal(await screenOf(p), 'settings');
  assert.equal(await p.eval('document.documentElement.dataset.theme'), 'forest');
  await p.tap('header > button');
  assert.equal(await screenOf(p), 'home');
  await p.reload();
  await choose(p, 'turtle');
  assert.equal(await p.eval('document.documentElement.dataset.theme'), 'forest');
});

test('D11 시험용 코드 없이 실제 앱을 끝까지, 다른 도메인 요청 없음', async () => {
  const p = await chrome.page(server.origin);
  await p.open({ path: '/real/math-practice/' });
  await p.eval(`window.sounds = 0; window.Audio = new Proxy(class {}, { construct() { sounds++; return {}; } }); navigator.vibrate = () => sounds++`);
  await choose(p);
  await p.tap('[data-mode="join"]');
  await sleep(450);
  for (let i = 0; i < 10; i++) {
    await press(p, await readAnswer(p));
    await sleep(1450);
  }
  assert.equal(await text(p, '.result p'), '한 번에 맞힌 문제 10개');
  assert.equal(await p.eval('sounds'), 0);
  assert.equal(await p.eval('typeof __test'), 'undefined');
  // github.io가 아닌 주소에서는 토큰을 받지 않는다.
  await p.scrollTap('.result button:last-of-type');
  await p.touch('touchStart', [await p.center('.guardian-open')]);
  await sleep(3100);
  await p.touch('touchEnd', []);
  assert.equal(await screenOf(p), 'guardian');
  assert.ok(await p.eval(`['.connect-open', '.connect-form', '#token'].every((s) => !document.querySelector(s).checkVisibility())`));
  assert.deepEqual(p.requests.filter((url) => !url.startsWith(server.origin) && !url.startsWith('data:')), []);
  assert.ok(p.requests.every((url) => !url.startsWith('http') || new URL(url).pathname.startsWith('/real/math-practice/')), '상대 경로가 아닌 요청');
  quiet(p);
});

test('D16 소리를 고르고 크기를 바꾸면 캐릭터마다 기억하고, 문제 화면의 배경음은 고른 때만 튼다', async () => {
  const p = await fresh({ setup: { clock: true, queue: [Q('+', 3, 2), Q('+', 1, 2)] }, meta: metaOf({ rabbit: { lv: 2 }, whale: {} }) });
  const sounds = () => p.eval('__test.sounds.splice(0)');
  const saved = (id = 'rabbit') => p.eval(`JSON.parse(localStorage['mp1:meta']).profiles.${id}.sound`);
  await choose(p);
  await sounds();
  await p.tap('[data-mode="add"]');
  assert.equal(await p.eval('__test.music'), false);
  await sounds();
  await press(p, 5); // 시작 잠금
  assert.deepEqual(await sounds(), []);
  await advance(p, 400);
  await p.tap('.hint-open');
  await press(p, 9);
  assert.deepEqual(await sounds(), ['tap', 'hint', 'tap', 'wrong']);
  await advance(p, 800);
  await press(p, 5);
  await advance(p, 1400);
  await finish(p, { count: 9 });
  assert.deepEqual((await sounds()).slice(0, 2), ['tap', 'right']);
  assert.equal(await screenOf(p), 'result');
  await p.tap('.result .plain-button');

  await p.tap('nav button');
  await p.tap('[data-tab="sound"]');
  await p.tap('[data-group="fx"] [data-sound="bubble"]');
  assert.deepEqual((await sounds()).slice(-2), ['tap', 'right'], '고르면 바로 들려준다');
  assert.ok(await p.eval(`document.querySelector('#songVolume').disabled && document.querySelector('#in-play').disabled`));
  await p.tap('[data-group="song"] [data-sound="hop"]');
  const bar = await p.eval(`(() => { const r = document.querySelector('#fxVolume').getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, w: r.width }; })()`);
  await p.touch('touchStart', [{ x: bar.x + bar.w * 0.3, y: bar.y }]);
  await p.touch('touchEnd', []);
  const now = await saved();
  assert.ok(now.fxVolume >= 20 && now.fxVolume <= 40, `크기 ${now.fxVolume}`);
  assert.deepEqual({ ...now, fxVolume: 0 }, { fx: 'bubble', fxVolume: 0, song: 'hop', songVolume: 40, inPlay: false });
  await p.tap('header > button');
  assert.equal(await p.eval('__test.music'), true);
  await p.tap('[data-mode="add"]');
  assert.equal(await p.eval('__test.music'), false);
  await advance(p, 400);
  await p.tap('.quit');
  await p.tap('nav button');
  await p.tap('[data-tab="sound"]');
  await p.tap('label[for="in-play"]');
  await p.tap('header > button');
  await p.tap('[data-mode="add"]');
  assert.equal(await p.eval('__test.music'), true);
  await p.tap('.quit');
  await p.tap('.face-button');
  assert.equal(await p.eval('__test.music'), false, '캐릭터를 고르는 화면은 조용하다');

  await p.reload();
  await choose(p, 'whale');
  await p.tap('nav button');
  await p.tap('[data-tab="sound"]');
  const chosen = () => p.eval(`[...document.querySelectorAll('.sound-choice[aria-pressed="true"]')].map((b) => b.dataset.sound)`);
  assert.deepEqual(await chosen(), ['xylo', 'off']);
  await p.tap('header > button');
  await p.tap('.face-button');
  await choose(p, 'rabbit');
  await p.tap('nav button');
  await p.tap('[data-tab="sound"]');
  assert.deepEqual(await chosen(), ['bubble', 'hop']);
  quiet(p);
});

// 소리 장치의 함수가 부를 때마다 실패하게 한다. 실제로 몇 번 실패했는지 센다.
const breakAudio = (p, names) =>
  p.eval(`window.faults ??= {}; for (const name of ${JSON.stringify(names)}) AudioContext.prototype[name] = () => { faults[name] = (faults[name] ?? 0) + 1; throw new Error('소리 고장'); }`);
const setHidden = (p, on, events = ['visibilitychange']) =>
  p.eval(`Object.defineProperty(document, 'hidden', { configurable: true, value: ${on} }); for (const type of ${JSON.stringify(events)}) (type === 'visibilitychange' ? document : window).dispatchEvent(new Event(type))`);
const SOUND_ON = { fx: 'xylo', fxVolume: 80, song: 'walk', songVolume: 40, inPlay: true };

test('A7-1 소리가 고장 나도 채점, 저장, 전환, 시간 정지와 결과가 그대로다', async () => {
  for (const [when, names] of [
    ['재생 중', ['createOscillator']],
    ['재생 중 전부', ['createOscillator', 'createGain', 'resume', 'suspend']],
    ['처음부터', ['createOscillator', 'createGain', 'resume', 'suspend']],
  ]) {
    const p = await fresh({ setup: { clock: true, queue: [Q('+', 3, 2), Q('+', 1, 2)] }, meta: metaOf({ rabbit: { lv: 2, sound: SOUND_ON } }) });
    const progress = () => p.eval(`({ stars: document.querySelectorAll('.stars .on').length, saved: __test.records().map((x) => x.record.q.length), eq: document.querySelector('.eq')?.textContent })`);
    if (when === '처음부터') await breakAudio(p, names);
    await choose(p);
    await p.tap('[data-mode="add"]');
    await advance(p, 500);
    if (when !== '처음부터') await breakAudio(p, names);
    await p.tap('.hint-open');
    await press(p, 9);
    assert.match(await text(p, '.feedback'), /다시 생각해 볼까/, when);
    // 잠금 0.8초 중 0.3초만 지나고 숨긴다. 숨긴 동안은 흐르지 않는다.
    await advance(p, 300);
    await setHidden(p, true);
    await advance(p, 10_000);
    await setHidden(p, false);
    const locked = () => p.eval(`document.querySelector('.pad').classList.contains('locked')`);
    assert.equal(await locked(), true, when);
    await advance(p, 500);
    assert.equal(await locked(), false, when);
    await press(p, 5);
    assert.deepEqual(await progress(), { stars: 1, saved: [1], eq: '3+2=5' }, `${when} 첫 정답`);
    await advance(p, PRAISE_AND_LOCK);
    assert.equal((await progress()).eq, '1+2=?', `${when} 다음 문제`);
    await finish(p, { count: 9 });
    assert.equal(await screenOf(p), 'result', when);
    const [{ record, ...rest }] = await p.eval('__test.records()');
    assert.deepEqual([record.q.length, record.done, record.q[0].w, record.q[0].h, rest.state], [10, 1, 1, 1, 'pending'], when);
    await p.tap('.result .plain-button');
    assert.equal(await screenOf(p), 'home', when);
    assert.ok(Object.values(await p.eval('faults')).some((n) => n > 0), `${when} 실제로 고장 났다`);
    quiet(p);
  }
});

test('A7-1 정답을 놓는 순간 한 번만 고장 나도 정답은 한 번 저장된다', async () => {
  const p = await fresh({ setup: { clock: true, queue: [Q('+', 3, 2)] }, meta: metaOf({ rabbit: { lv: 2 } }) });
  await choose(p);
  await p.tap('[data-mode="add"]');
  await advance(p, 500);
  await p.touch('touchStart', [await p.center('[data-n="5"]')]);
  await p.eval(`window.faults = 0; AudioContext.prototype.createOscillator = function () { delete AudioContext.prototype.createOscillator; faults++; throw new Error('소리 고장'); }`);
  await p.touch('touchEnd', []);
  await advance(p, PRAISE_AND_LOCK);
  assert.deepEqual(await p.eval(`[faults, document.querySelectorAll('.stars .on').length, __test.records().map((x) => x.record.q.length), document.querySelector('.slot').textContent]`), [1, 1, [1], '?']);
  quiet(p);
});

test('A7-2 돌아왔다는 알림이 빠져도 소리가 다시 나고, 숨은 동안은 나지 않는다', async () => {
  for (const events of [['pageshow'], ['focus'], ['pageshow', 'focus', 'visibilitychange'], []]) {
    const p = await fresh({ meta: metaOf({ rabbit: { sound: SOUND_ON } }) });
    await p.eval(`window.made = []; window.notes = 0; { const make = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { notes++; return make.call(this); }; } AudioContext.prototype.createDynamicsCompressor = function () { made.push(this); return new DynamicsCompressorNode(this); }`);
    await choose(p);
    const state = (want) => p.until(`made.length === 1 && made[0].state === '${want}'`);
    await state('running');
    await setHidden(p, true);
    await state('suspended');
    for (const type of ['focus', 'pageshow']) await setHidden(p, true, [type]);
    await sleep(100);
    await state('suspended');
    await setHidden(p, false, events);
    if (!events.length) await p.tap('nav button'); // 알림이 모두 빠지면 다음에 누를 때 되살린다
    await state('running');
    const before = await p.eval('notes');
    await p.until(`notes > ${before} + 3`); // 배경음이 실제로 이어진다
    quiet(p);
  }

  // 문제를 풀다가 알림이 모두 빠져도 누르면 이어진다. 화면 읽기 프로그램은 click만 보낸다.
  for (const how of ['tap', 'click']) {
    const p = await fresh({ setup: { clock: true, queue: [Q('+', 3, 2)] }, meta: metaOf({ rabbit: { lv: 2 } }) });
    await choose(p);
    await p.tap('[data-mode="add"]');
    await advance(p, 500);
    await setHidden(p, true);
    await advance(p, 10_000);
    await setHidden(p, false, []);
    if (how === 'tap') await press(p, 5);
    else await p.eval(`document.querySelector('[data-n="5"]').click()`);
    assert.deepEqual(await p.eval(`[document.querySelectorAll('.stars .on').length, __test.records().map((x) => x.record.sec)]`), [1, [0]], how);
    quiet(p);
  }
});

test('A13-3 먼저 넣은 토큰의 늦은 결과가 새 연결의 안내를 바꾸지 않는다', async () => {
  const hub = fakeGitHub();
  const p = await fresh();
  let hold = true;
  await p.intercept((method, path, body, headers) => (hold ? { status: 200, data: {}, wait: true } : hub.handle(method, path, body, headers)));
  await choose(p);
  await openGuardian(p);
  await connect(p, false);
  await p.until(`/확인하고/.test(document.querySelector('.status-sync').textContent)`);
  hold = false;
  await connect(p, false);
  await p.until(`/^연결됐어요/.test(document.querySelector('.status-sync').textContent)`);
  await p.scrollTap('.guardian .row button:last-child');
  assert.deepEqual(await p.eval(`[document.querySelector('.connect-form').checkVisibility(), document.querySelector('.status-sync').textContent]`), [false, '']);
});

test('D13 보호자 버튼은 3초를 이어서 눌러야 열린다', async () => {
  const p = await fresh();
  await choose(p);
  const at = await p.center('.guardian-open');
  await p.touch('touchStart', [at]);
  await advance(p, 2900);
  await p.touch('touchEnd', []);
  assert.equal(await screenOf(p), 'home');
  assert.equal(await text(p, '.hold-message'), '3초 동안 눌러요');
  await p.touch('touchStart', [at]);
  await advance(p, 2000);
  await p.touch('touchMove', [{ x: at.x - 150, y: at.y + 60 }]);
  await p.touch('touchMove', [at]);
  await advance(p, 2000);
  assert.equal(await screenOf(p), 'home');
  await p.touch('touchEnd', []);
  await openGuardian(p);
  assert.equal(await p.eval('visualViewport.scale'), 1);
  await p.tap('header > button');
  await p.eval(`document.querySelector('.guardian-open').focus()`);
  await p.key('Enter', 'keyDown');
  await advance(p, 2900);
  assert.equal(await screenOf(p), 'home');
  await advance(p, 100);
  await p.key('Enter', 'keyUp');
  assert.equal(await screenOf(p), 'guardian');
  quiet(p);
});

test('D14 모든 질문과 안내가 한 줄에 들어간다', async () => {
  for (const [width, height] of SIZES) {
    for (const t of ['s', 'j']) {
      const p = await play([Q(t, 10, 7)], { width, height });
      const found = await p.eval(`(async () => {
        const { questionOf, equationOf, candidates } = await import('./js/practice.js');
        const [box, line, feedback] = ['.question h1', '.line', '.feedback'].map((s) => document.querySelector(s));
        const bad = [];
        const fits = (el, inner, text) => { inner.textContent = text; const range = document.createRange(); range.selectNodeContents(inner); const r = range.getBoundingClientRect(); const o = el.getBoundingClientRect(); if (r.right > o.right + 0.5 || range.getClientRects().length > 1) bad.push(text); };
        for (const lim of [5, 10]) for (const q of candidates('${t}', lim)) { fits(box, line, questionOf(q)); fits(box, line, equationOf(q)); }
        for (const w of ['다시 생각해 볼까?', '하나씩 짚어 보자', '같은 숫자를 눌러 봐', '아무것도 없으면 0이야', '남은 게 없으면 0이야', '더 넣을 게 없으면 0이야', '잘했어!']) fits(feedback, feedback.lastChild, w);
        return bad;
      })()`);
      assert.deepEqual(found, [], `${width}x${height} ${t}`);
    }
  }
});
