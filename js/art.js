// 그림. DOM을 모르고 SVG 문자열만 만든다. 규칙은 docs/DESIGN.md §5와 §7을 따른다.

export const CHARACTERS = [
  { id: 'hedgehog', name: '고슴도치' },
  { id: 'whale', name: '고래' },
  { id: 'turtle', name: '거북이' },
  { id: 'rabbit', name: '토끼' },
];

export const THEMES = [
  { id: 'plain', name: '또박또박' },
  { id: 'forest', name: '숲속길' },
  { id: 'sea', name: '잔잔바다' },
  { id: 'night', name: '별밤' },
];

const svg = (w, h, body, attrs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"${attrs} aria-hidden="true" focusable="false">${body}</svg>`;

const round2 = (n) => Math.round(n * 100) / 100;

// 중심에서 각도(도, 위가 0, 시계 방향)와 거리로 점을 구한다.
const polar = (cx, cy, r, deg) => {
  const t = (deg * Math.PI) / 180;
  return [cx + r * Math.sin(t), cy - r * Math.cos(t)];
};

// 모서리를 soft 비율만큼 깎아 둥글린 닫힌 도형. soft가 0이면 뾰족하다.
function softPolygon(points, soft) {
  const at = ([x, y]) => `${round2(x)} ${round2(y)}`;
  if (!soft) return `M${points.map(at).join('L')}Z`;
  const toward = (p, q) => [p[0] + (q[0] - p[0]) * soft, p[1] + (q[1] - p[1]) * soft];
  const n = points.length;
  const corners = points.map((p, i) => {
    const before = toward(p, points[(i + n - 1) % n]);
    const after = toward(p, points[(i + 1) % n]);
    return `${at(before)}Q${at(p)} ${at(after)}`;
  });
  return `M${corners.join('L')}Z`;
}

const spikes = (cx, cy, count, outer, inner, soft) =>
  softPolygon(
    Array.from({ length: count * 2 }, (_, i) => polar(cx, cy, i % 2 ? inner : outer, (i * 180) / count)),
    soft,
  );

// 얼굴 색은 테마와 무관하게 고정한다.
const CREAM = '#FFF3D6';
const BASE = `<circle cx="50" cy="50" r="50" fill="${CREAM}"/>`;

const eye = (x, y, ink) =>
  `<circle cx="${x}" cy="${y}" r="5" fill="${ink}"/><circle cx="${x - 1.5}" cy="${y - 1.8}" r="1.6" fill="${CREAM}"/>`;
const smile = (d, ink) =>
  `<path d="${d}" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;

const FACES = {
  hedgehog: () => {
    const [spine, skin, ink] = ['#8B5E3C', '#F0C795', '#33241B'];
    // 등 쪽에만 가시를 세우고 배 쪽은 평평하게 닫는다.
    const back = Array.from({ length: 15 }, (_, i) => polar(55, 50, i % 2 ? 29 : 39, i * 13.2 - 62));
    return (
      `<g fill="${skin}"><ellipse cx="43" cy="80" rx="8" ry="6"/><ellipse cx="68" cy="80" rx="8" ry="6"/></g>` +
      `<path d="${softPolygon([...back, [74, 79], [38, 79]], 0.14)}" fill="${spine}"/>` +
      `<path d="M41 31C30 33 24 46 11 56C8 60 11 65 16 67C24 77 36 80 52 78C60 66 56 38 41 31Z" fill="${skin}"/>` +
      `<circle cx="46" cy="43" r="6.5" fill="${spine}"/>` +
      `<circle cx="12" cy="58" r="5.5" fill="${ink}"/>` +
      eye(33, 53, ink) +
      smile('M23 66Q30 72 37 66', ink)
    );
  },
  whale: () => {
    const [skin, belly, ink] = ['#3E7CB8', '#CFE3F3', '#16283C'];
    return (
      `<path d="M9 59C9 41 22 33 39 33C56 33 61 48 70 48C74 48 75 44 74 40C67 40 62 36 61 28C68 27 74 29 77 34C80 29 85 27 91 29C90 36 86 40 81 41C84 65 69 82 42 82C21 82 9 73 9 59Z" fill="${skin}"/>` +
      `<path d="M10 65C22 72 41 72 57 66C55 76 47 82 37 82C22 82 12 75 10 65Z" fill="${belly}"/>` +
      `<path d="M39 27V20M39 20C38 13 30 12 27 17M39 20C40 13 48 12 51 17" fill="none" stroke="${skin}" stroke-width="4.5" stroke-linecap="round"/>` +
      eye(29, 53, ink) +
      smile('M15 61Q21 67 28 63', ink)
    );
  },
  turtle: () => {
    const [skin, shell, ink] = ['#9CC25F', '#3F7D4C', '#1D3322'];
    return (
      `<g fill="${skin}"><ellipse cx="43" cy="75" rx="8" ry="10"/><ellipse cx="73" cy="75" rx="8" ry="10"/><path d="M80 66Q92 65 92 73Q86 76 79 73Z"/><circle cx="25" cy="48" r="18"/><path d="M22 62L40 46L46 73L35 73Z"/></g>` +
      `<path d="M31 70C31 44 42 30 58 30C74 30 85 44 85 70Q58 78 31 70Z" fill="${shell}"/>` +
      `<g fill="${skin}"><ellipse cx="59" cy="46" rx="8" ry="7"/><ellipse cx="46" cy="60" rx="6" ry="5"/><ellipse cx="72" cy="60" rx="6" ry="5"/></g>` +
      eye(20, 45, ink) +
      smile('M14 55Q20 61 27 57', ink)
    );
  },
  rabbit: () => {
    const [fur, light, ink] = ['#E08A9B', '#FFE9E6', '#40242C'];
    return (
      `<g fill="${fur}"><ellipse cx="37" cy="29" rx="10" ry="22" transform="rotate(-9 37 29)"/><ellipse cx="63" cy="29" rx="10" ry="22" transform="rotate(9 63 29)"/><ellipse cx="50" cy="64" rx="31" ry="26"/></g>` +
      `<g fill="${light}"><ellipse cx="37" cy="29" rx="4.5" ry="14" transform="rotate(-9 37 29)"/><ellipse cx="63" cy="29" rx="4.5" ry="14" transform="rotate(9 63 29)"/><ellipse cx="50" cy="73" rx="14" ry="11"/></g>` +
      eye(34, 60, ink) +
      eye(66, 60, ink) +
      `<ellipse cx="50" cy="68" rx="4.5" ry="3.2" fill="${ink}"/>` +
      smile('M43 75Q46.5 79 50 75Q53.5 79 57 75', ink)
    );
  },
};

export const face = (id) => svg(100, 100, BASE + (Object.hasOwn(FACES, id) ? FACES[id]() : ''));

// 뾰족한 꼭지는 선이 바깥으로 더 뻗으므로 반지름을 줄여 22 × 22 안에 둔다.
const POINTED = `<path d="${spikes(11, 11.8, 5, 8.9, 4.2, 0)}" stroke-width="1.5" stroke-linejoin="miter"/>`;
const STARS = {
  plain: POINTED,
  forest: `<path d="${spikes(11, 11.8, 5, 11, 5.1, 0.3)}" stroke-width="1.5" stroke-linejoin="round"/>`,
  sea: `<path d="${spikes(11, 11.7, 5, 11.8, 7, 0.4)}" stroke-width="1.5" stroke-linejoin="round"/>`,
  night: POINTED,
};

const pick = (table, themeId) => (Object.hasOwn(table, themeId) ? table[themeId] : table.plain);

export const star = (themeId) => svg(22, 22, pick(STARS, themeId), ' class="star"');

const blade = (d, vein) =>
  `<path d="${d}" fill="#7FA650"/><path d="${vein}" fill="none" stroke="#4F7A3A" stroke-width="2" stroke-linecap="round"/>`;
const wave = (d) => `<path d="${d}" fill="none" stroke="#5FA9BE" stroke-width="5" stroke-linecap="round"/>`;
const littleStar = (cx, cy, r) => `<path d="${spikes(cx, cy, 5, r, r * 0.48, 0.1)}" fill="#F2C14E"/>`;

const HOME = {
  plain: '',
  forest:
    '<path d="M113 60H127L130 92H110Z" fill="#8A5A34"/>' +
    '<g fill="#5E9150"><circle cx="100" cy="46" r="20"/><circle cx="140" cy="46" r="20"/><circle cx="120" cy="28" r="24"/><ellipse cx="120" cy="52" rx="28" ry="16"/></g>' +
    blade('M64 92C48 84 40 66 24 54C50 48 76 66 64 92Z', 'M63 88C60 74 52 64 42 58') +
    blade('M176 92C164 66 190 48 216 54C200 66 192 84 176 92Z', 'M177 88C180 74 188 64 198 58'),
  sea:
    '<path d="M112 74L86 50Q78 42 86 36Q84 24 95 22Q99 11 110 14Q120 6 130 14Q141 11 145 22Q156 24 154 36Q162 42 154 50L128 74Q120 79 112 74Z" fill="#F0A08C"/>' +
    '<path d="M120 66V26M112 64L100 34M128 64L140 34" fill="none" stroke="#FFE3D8" stroke-width="4" stroke-linecap="round"/>' +
    wave('M20 84Q40 72 60 84Q80 96 100 84Q120 72 140 84Q160 96 180 84Q200 72 220 84'),
  night:
    '<path d="M132 12A36 36 0 1 0 152 66A30 30 0 1 1 132 12Z" fill="#F7DE94"/>' +
    littleStar(60, 34, 10) + littleStar(178, 26, 8) + littleStar(192, 66, 11),
};

const RESULT = {
  plain: '',
  forest: blade('M46 112C28 102 22 78 6 64C34 58 62 82 46 112Z', 'M45 107C42 90 34 78 24 70') +
    blade('M194 112C178 82 206 58 234 64C218 78 212 102 194 112Z', 'M195 107C198 90 206 78 216 70'),
  sea: wave('M8 96Q19.25 82 30.5 96Q41.75 110 53 96M188 96Q199.25 82 210.5 96Q221.75 110 233 96'),
  night: littleStar(30, 40, 13) + littleStar(210, 30, 10) + littleStar(204, 86, 14),
};

const scene = (table, themeId, w, h) => {
  const body = pick(table, themeId);
  return body && svg(w, h, body);
};

export const homeArt = (themeId) => scene(HOME, themeId, 240, 96);
export const resultArt = (themeId) => scene(RESULT, themeId, 240, 120);
