import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHARACTERS, THEMES, face, star, homeArt, resultArt } from '../js/art.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../css/themes.css');
const design = read('../docs/DESIGN.md');
const themeIds = THEMES.map((t) => t.id);

// 제목 아래 첫 표의 본문 행을 칸 배열로 돌려준다.
function tableAfter(heading) {
  const lines = design.slice(design.indexOf(`\n${heading}\n`) + 1).split('\n');
  const start = lines.findIndex((l) => l.startsWith('|'));
  const end = lines.findIndex((l, i) => i > start && !l.startsWith('|'));
  return lines.slice(start + 2, end).map((l) => l.split('|').slice(1, -1).map((c) => c.trim().replaceAll('`', '')));
}

const blocks = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
  selectors: selector.split(',').map((s) => s.trim()),
  tokens: Object.fromEntries(body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => d.split(/:\s*/))),
}));
const tokensOf = (id) => blocks.find((b) => b.selectors.includes(`[data-theme="${id}"]`)).tokens;

const tokenRows = tableAfter('### 색상 토큰');
const contrastRows = tableAfter('### 대비 계산');

test('목록은 정해진 순서와 이름이다', () => {
  assert.deepEqual(CHARACTERS, [
    { id: 'hedgehog', name: '고슴도치' },
    { id: 'whale', name: '고래' },
    { id: 'turtle', name: '거북이' },
    { id: 'rabbit', name: '토끼' },
  ]);
  assert.deepEqual(THEMES, [
    { id: 'plain', name: '또박또박' },
    { id: 'forest', name: '숲속길' },
    { id: 'sea', name: '잔잔바다' },
    { id: 'night', name: '별밤' },
  ]);
});

test('themes.css의 값은 DESIGN §5와 같고 색과 모서리만 있다', () => {
  assert.equal(tokenRows.length, 13);
  assert.deepEqual(blocks.map((b) => b.selectors), [
    [':root', '[data-theme="plain"]'],
    ['[data-theme="forest"]'],
    ['[data-theme="sea"]'],
    ['[data-theme="night"]'],
  ]);
  const radii = tableAfter('### 테마별 차이').find((r) => r[0] === '모서리').slice(1);
  themeIds.forEach((id, i) => {
    const expected = Object.fromEntries(tokenRows.map((r) => [r[1], r[i + 2]]));
    assert.deepEqual(tokensOf(id), { ...expected, '--radius': `${radii[i]}px` }, id);
  });
});

function luminance(hex) {
  assert.match(hex, /^#[0-9A-F]{6}$/i);
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('대비 80개 조합이 반올림 없이 기준을 넘고 문서의 값과 같다', () => {
  const variable = Object.fromEntries(tokenRows.map((r) => [r[0], r[1]]));
  let count = 0;
  for (const [pair, limit, ...documented] of contrastRows) {
    const [front, back] = pair.split(' / ').map((name) => variable[name]);
    assert.ok(front && back, pair);
    themeIds.forEach((id, i) => {
      const ratio = contrast(tokensOf(id)[front], tokensOf(id)[back]);
      assert.ok(ratio >= Number(limit), `${id} ${pair}: ${ratio}`);
      assert.equal((Math.floor(ratio * 100) / 100).toFixed(2), documented[i], `${id} ${pair}`);
      count++;
    });
  }
  assert.equal(count, 80);
});

const drawings = [
  ...CHARACTERS.map(({ id }) => [`face ${id}`, face(id), '0 0 100 100']),
  ...themeIds.flatMap((id) => [
    [`star ${id}`, star(id), '0 0 22 22'],
    [`homeArt ${id}`, homeArt(id), '0 0 240 96'],
    [`resultArt ${id}`, resultArt(id), '0 0 240 120'],
  ]),
].filter(([, s]) => s);

test('모든 SVG는 크기와 안전 규칙을 지킨다', () => {
  assert.equal(drawings.length, 4 + 4 + 3 + 3);
  for (const [name, s, viewBox] of drawings) {
    assert.match(s, /^<svg [^>]*>.*<\/svg>$/s, name);
    const root = s.slice(0, s.indexOf('>') + 1);
    assert.ok(root.includes(`viewBox="${viewBox}"`), name);
    assert.ok(root.includes('aria-hidden="true"') && root.includes('focusable="false"'), name);
    assert.ok(Buffer.byteLength(s) <= 5 * 1024, `${name}: ${Buffer.byteLength(s)}B`);
    const tags = new Set([...s.matchAll(/<([a-zA-Z]+)/g)].map((m) => m[1]));
    for (const tag of tags) assert.ok(['svg', 'g', 'path', 'circle', 'ellipse'].includes(tag), `${name}: ${tag}`);
    assert.doesNotMatch(s, /\s(id|style|href|xlink:href|on\w+)=|url\(|NaN|undefined/, name);
    assert.doesNotMatch(s.replace('xmlns="http://www.w3.org/2000/svg"', ''), /https?:|\/\//, name);
    assert.equal(s.replace(/<[^>]*>/g, ''), '', `${name}: 글자 없음`);
    const opened = [...s.matchAll(/<(\w+)[^>]*[^/]>/g)].length;
    assert.equal(opened, [...s.matchAll(/<\/\w+>/g)].length, `${name}: 닫는 태그`);
  }
});

test('얼굴은 바탕 원과 색 3개 이하이고 서로 다르다', () => {
  for (const { id } of CHARACTERS) {
    const body = face(id).replace(/^<svg[^>]*>/, '');
    const base = body.match(/^<circle cx="50" cy="50" r="50" fill="(#[0-9A-F]{6})"\/>/);
    assert.ok(base, id);
    assert.ok(luminance(base[1]) > 0.8, '밝은 바탕');
    const colors = new Set([...body.matchAll(/(?:fill|stroke)="(#[^"]+)"/g)].map((m) => m[1]));
    colors.delete(base[1]);
    assert.ok(colors.size >= 1 && colors.size <= 3, `${id}: ${[...colors]}`);
  }
  assert.equal(new Set(CHARACTERS.map(({ id }) => face(id))).size, 4);
});

// art.js가 쓰는 절대 좌표 명령만 읽어 하위 경로별 점으로 바꾼다. A는 끝점만 본다.
function flatten(d) {
  assert.doesNotMatch(d, /[a-z]/, '절대 좌표만 쓴다');
  const paths = [];
  let at;
  for (const [, cmd, rest] of d.matchAll(/([A-Z])([^A-Z]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    if (cmd === 'Z') continue;
    const size = { M: 2, L: 2, Q: 4, C: 6, A: 7, H: 1, V: 1 }[cmd];
    assert.ok(size && n.length && n.length % size === 0, `${cmd}${rest}`);
    for (let i = 0; i < n.length; i += size) {
      const v = n.slice(i, i + size);
      if (cmd === 'M') paths.push([]);
      const to = cmd === 'H' ? [v[0], at[1]] : cmd === 'V' ? [at[0], v[0]] : v.slice(-2);
      const control = cmd === 'Q' || cmd === 'C' ? [at, ...v.reduce((p, x, k) => (k % 2 ? p : [...p, [x, v[k + 1]]]), [])] : null;
      if (control) {
        for (let t = 1; t < 24; t++) {
          let pts = control;
          while (pts.length > 1) pts = pts.slice(1).map((q, k) => pts[k].map((x, j) => x + ((q[j] - x) * t) / 24));
          paths.at(-1).push(pts[0]);
        }
      }
      paths.at(-1).push(to);
      at = to;
    }
  }
  return paths;
}

const starInfo = (id) => {
  const s = star(id);
  assert.match(s, /^<svg [^>]*class="star"/);
  assert.equal(s.match(/<path /g).length, 1);
  assert.equal(s.match(/<(?!svg|\/svg|path)/), null);
  assert.doesNotMatch(s, /\s(fill|stroke)=/, '색은 화면 CSS가 정한다');
  const attr = (name) => s.match(new RegExp(`\\s${name}="([^"]+)"`))[1];
  return { d: attr('d'), width: Number(attr('stroke-width')), join: attr('stroke-linejoin') };
};

test('별은 테마에 맞는 모양이고 선이 22 × 22 안에 있다', () => {
  const info = Object.fromEntries(themeIds.map((id) => [id, starInfo(id)]));
  for (const id of ['plain', 'night']) {
    assert.equal(info[id].join, 'miter');
    assert.doesNotMatch(info[id].d, /[QCA]/);
  }
  for (const id of ['forest', 'sea']) {
    assert.equal(info[id].join, 'round');
    assert.match(info[id].d, /Q/);
  }
  assert.equal(info.plain.d, info.night.d);
  assert.notEqual(info.forest.d, info.sea.d);

  for (const id of themeIds) {
    const { d, width, join } = info[id];
    const [pts] = flatten(d);
    const half = width / 2;
    pts.forEach((p, i) => {
      let reach = [[p[0] - half, p[1] - half], [p[0] + half, p[1] + half]];
      if (join === 'miter') {
        const unit = (q) => {
          const v = [q[0] - p[0], q[1] - p[1]];
          return v.map((x) => x / Math.hypot(...v));
        };
        const u = unit(pts.at(i - 1));
        const w = unit(pts[(i + 1) % pts.length]);
        const cos = u[0] * w[0] + u[1] * w[1];
        const ratio = 1 / Math.sqrt((1 - cos) / 2);
        assert.ok(ratio < 4, '기본 miterlimit 안이라 꼭지가 잘리지 않는다');
        const mid = [u[0] + w[0], u[1] + w[1]];
        const len = Math.hypot(...mid);
        reach = [[p[0] - (mid[0] / len) * half * ratio, p[1] - (mid[1] / len) * half * ratio]];
      }
      for (const v of reach.flat()) assert.ok(v >= 0 && v <= 22, `${id}: ${v}`);
    });
  }

  // 별이 차지하는 상자 대비 면적으로 통통함을 비교한다.
  const plump = (id) => {
    const [pts] = flatten(info[id].d);
    const area = Math.abs(pts.reduce((sum, p, i) => sum + pts.at(i - 1)[0] * p[1] - p[0] * pts.at(i - 1)[1], 0)) / 2;
    const span = (k) => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]));
    return area / (span(0) * span(1));
  };
  assert.ok(plump('sea') > plump('forest') && plump('forest') > plump('plain'));
});

test('plain에는 그림이 없고 모르는 테마는 plain과 같다', () => {
  for (const id of ['plain', 'unknown', '', undefined, null, 'constructor', '__proto__']) {
    assert.equal(homeArt(id), '');
    assert.equal(resultArt(id), '');
    assert.equal(star(id), star('plain'));
  }
});

const countOf = (s, color) => s.split(`fill="${color}"`).length - 1;

test('홈과 결과 그림의 개수는 DESIGN §5와 같다', () => {
  const leaf = '#7FA650';
  const wave = /<path [^>]*stroke="#5FA9BE"/g;
  const smallStar = '#F2C14E';
  assert.equal(countOf(homeArt('forest'), '#8A5A34'), 1, '나무');
  assert.equal(countOf(homeArt('forest'), leaf), 2, '풀잎');
  assert.equal(countOf(homeArt('sea'), '#F0A08C'), 1, '조개');
  assert.equal(homeArt('sea').match(wave).length, 1, '물결선');
  assert.equal(countOf(homeArt('night'), '#F7DE94'), 1, '초승달');
  assert.equal(countOf(homeArt('night'), smallStar), 3, '작은 별');
  assert.equal(countOf(resultArt('forest'), leaf), 2, '풀잎');
  assert.equal(resultArt('sea').match(wave).length, 1, '물결선');
  assert.equal(countOf(resultArt('night'), smallStar), 3, '작은 별');
});

test('결과 그림은 가운데 x 60~180을 비우고 잘리지 않는다', () => {
  for (const id of ['forest', 'sea', 'night']) {
    const s = resultArt(id);
    assert.doesNotMatch(s, /<(circle|ellipse|g)|transform=/, '경로만 검사한다');
    let left = 0;
    let right = 0;
    for (const [tag] of s.matchAll(/<path [^>]*>/g)) {
      const half = Number(tag.match(/stroke-width="([^"]+)"/)?.[1] ?? 0) / 2;
      for (const pts of flatten(tag.match(/\sd="([^"]+)"/)[1])) {
        const xs = pts.map((p) => p[0]);
        const ys = pts.map((p) => p[1]);
        const [x0, x1] = [Math.min(...xs) - half, Math.max(...xs) + half];
        assert.ok(x0 >= 0 && x1 <= 240 && Math.min(...ys) - half >= 0 && Math.max(...ys) + half <= 120, id);
        assert.ok(x1 <= 60 || x0 >= 180, `${id}: ${x0}~${x1}`);
        if (x1 <= 60) left++;
        else right++;
      }
    }
    assert.ok(left && right, `${id}: 양옆`);
  }
});
