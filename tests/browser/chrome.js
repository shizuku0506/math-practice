// 외부 라이브러리 없이 Chrome을 조종한다. 검사용 서버와 DevTools 프로토콜만 쓴다.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// 실제 파일을 그대로 주되, js/main.js만 시험용 시작 코드로 바꾼다.
// 서비스 파일에는 시험용 조작 기능이 들어가지 않는다. /real/ 아래에서는 바꾸지 않는다.
export async function serve({ overrides = {} } = {}) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const real = url.pathname.startsWith('/real/');
    let path = url.pathname.replace(/^(\/real)?\/math-practice/, '');
    if (path === '/' || path === '') path = '/index.html';
    if (path === '/js/main.js' && !real) path = '/tests/browser/boot.js';
    try {
      const body = overrides[path] ?? (await readFile(join(ROOT, normalize(path))));
      res.writeHead(200, { 'content-type': `${TYPES[extname(path)] ?? 'text/plain'}; charset=utf-8`, 'cache-control': 'no-store' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://localhost:${server.address().port}`, close: () => server.close() };
}

export async function launch() {
  const profile = await mkdtemp(join(tmpdir(), 'math-practice-'));
  // 이름 찾기를 막아 두어 검사 중에는 바깥 네트워크에 닿을 수 없다.
  // 창이 가려졌다고 보고 화면 그리기를 멈추면 누르기가 끝나지 않으므로 막는다. 검사 중에 소리도 내지 않는다.
  const child = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let log = '';
    child.stderr.on('data', (chunk) => {
      log += chunk;
      const found = log.match(/ws:\/\/\S+/);
      if (found) resolve(found[0]);
    });
    child.once('exit', () => reject(new Error(`Chrome이 시작되지 않았다\n${log}`)));
  });
  const socket = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let nextId = 0;
  const waiting = new Map();
  const listeners = new Map();
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const { resolve, reject, method } = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) reject(new Error(`${method}: ${m.error.message}`));
      else resolve(m.result);
    } else listeners.get(m.sessionId)?.(m.method, m.params);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => reject(new Error(`${method}: 20초 동안 응답이 없다`)), 20_000);
      timer.unref();
      waiting.set(id, { resolve: (x) => (clearTimeout(timer), resolve(x)), reject, method });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });

  return {
    // 저장소가 서로 나뉜 새 창. 같은 context를 넘기면 저장소를 함께 쓴다.
    async page(origin, { context } = {}) {
      const browserContextId = context ?? (await send('Target.createBrowserContext')).browserContextId;
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      return new Page((method, params) => send(method, params, sessionId), (fn) => listeners.set(sessionId, fn), {
        origin, context: browserContextId, close: () => send('Target.closeTarget', { targetId }),
      });
    },
    async close() {
      socket.close();
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGKILL'); // 페이지가 멈춰 있어도 끝낸다
      await gone;
      await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Page {
  constructor(send, listen, { origin, context, close }) {
    Object.assign(this, { send, origin, context, close, problems: [], requests: [] });
    listen((method, params) => {
      if (method === 'Runtime.exceptionThrown') this.problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
      if (method === 'Runtime.consoleAPICalled') this.problems.push(`console.${params.type}: ${params.args.map((a) => a.value ?? a.description).join(' ')}`);
      if (method === 'Log.entryAdded') this.problems.push(`${params.entry.level}: ${params.entry.text} ${params.entry.url ?? ''}`);
      if (method === 'Network.requestWillBeSent') this.requests.push(params.request.url);
      if (method === 'Page.loadEventFired') this.loaded?.();
      if (method === 'Fetch.requestPaused') this.answer(params);
    });
  }

  async open({ width = 393, height = 650, touch = true, reduced = false, path = '/math-practice/' } = {}) {
    if (!this.ready) {
      await Promise.all(['Page', 'Runtime', 'Log', 'Network'].map((d) => this.send(`${d}.enable`)));
      this.ready = true;
    }
    await this.front();
    await this.size(width, height);
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
    await this.go(this.origin + path);
    return this;
  }

  // api.github.com으로 가는 요청을 붙잡아 github(method, path, body, headers)의 답을 돌려준다.
  // null을 돌려주면 응답을 잃은 것처럼 연결을 끊는다.
  async intercept(github) {
    this.github = github;
    await this.send('Fetch.enable', { patterns: [{ urlPattern: '*://api.github.com/*' }] });
  }

  async answer({ requestId, request }) {
    const cors = [
      { name: 'access-control-allow-origin', value: '*' },
      { name: 'access-control-allow-methods', value: 'GET, PUT' },
      { name: 'access-control-allow-headers', value: 'authorization, content-type, accept, x-github-api-version' },
      { name: 'access-control-expose-headers', value: 'retry-after, x-ratelimit-remaining, x-ratelimit-reset' },
    ];
    if (request.method === 'OPTIONS') return this.send('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: cors });
    const { pathname, search } = new URL(request.url);
    const reply = this.github(request.method, pathname + search, request.postData && JSON.parse(request.postData), request.headers);
    if (reply?.wait) return; // 응답이 오지 않는 요청
    if (!reply) return this.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionClosed' });
    const headers = Object.entries(reply.headers ?? {}).map(([name, value]) => ({ name, value: String(value) }));
    return this.send('Fetch.fulfillRequest', {
      requestId, responseCode: reply.status, responseHeaders: [...cors, ...headers], body: Buffer.from(JSON.stringify(reply.data ?? {})).toString('base64'),
    });
  }

  async go(url) {
    const loaded = new Promise((resolve) => (this.loaded = resolve));
    await this.send('Page.navigate', { url });
    await loaded;
    await this.until('document.querySelector(".screen")');
  }

  async reload() {
    const loaded = new Promise((resolve) => (this.loaded = resolve));
    await this.send('Page.reload');
    await loaded;
    await this.until('document.querySelector(".screen")');
  }

  // 뒤에 있는 창에서는 터치 응답이 오지 않는다. 여러 창을 오갈 때 부른다.
  front() {
    return this.send('Page.bringToFront');
  }

  size(width, height) {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true }).then(() => sleep(60));
  }

  async eval(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  async until(expression, ms = 5000) {
    const end = Date.now() + ms;
    while (!(await this.eval(`!!(${expression})`))) {
      if (Date.now() > end) throw new Error(`기다리다 끝남: ${expression}`);
      await sleep(15);
    }
  }

  async center(selector) {
    const at = await this.eval(`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!at) throw new Error(`없는 대상: ${selector}`);
    return at;
  }

  touch(type, points) {
    return this.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  }

  // 앱은 화면이 바뀐 직후 같은 자리를 또 누르면 두 번 탭으로 보고 버린다. 그럴 때는 사람처럼 사이를 둔다.
  async tap(selector) {
    const at = await this.center(selector);
    const screen = await this.eval('document.documentElement.dataset.screen');
    const { last } = this;
    if (last && last.screen !== screen && Math.hypot(at.x - last.at.x, at.y - last.at.y) < 60) await sleep(Math.max(0, 450 - (Date.now() - last.time)));
    await this.touch('touchStart', [at]);
    await this.touch('touchEnd', []);
    this.last = { at, screen, time: Date.now() }; // 앱은 손을 뗀 때부터 잰다
  }

  // 손가락으로 밀 수 있는 상자만 움직여 대상을 화면 안에 넣고 누른다.
  async scrollTap(selector) {
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      for (const box of [document.querySelector('.stage'), document.scrollingElement])
        if (box === document.scrollingElement || /auto|scroll/.test(getComputedStyle(box).overflowY)) box.scrollTop += el.getBoundingClientRect().top - innerHeight / 2;
    })()`);
    const at = await this.center(selector);
    const height = await this.eval('innerHeight');
    if (at.y < 0 || at.y > height) throw new Error(`화면 안에 넣을 수 없음: ${selector} y=${Math.round(at.y)}`);
    await this.tap(selector);
  }

  async key(key, type, autoRepeat = false) {
    const code = { Enter: 13, Tab: 9, ' ': 32 }[key];
    await this.send('Input.dispatchKeyEvent', { type, key, autoRepeat, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: code, text: type === 'keyDown' && key === 'Enter' ? '\r' : undefined });
  }
  async press(key) {
    await this.key(key, 'keyDown');
    await this.key(key, 'keyUp');
  }

  async shot(path, options = {}) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', ...options });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path, Buffer.from(data, 'base64'));
  }
}
