// 가짜 저장소, 잠금, 기록. 실제 서비스 파일에서는 쓰지 않는다.
import { randomUUID } from 'node:crypto';

export class FakeStorage {
  constructor({ capacity = Infinity, denied = false } = {}) {
    this.map = new Map();
    this.capacity = capacity;
    this.denied = denied;
  }
  get length() {
    return this.map.size;
  }
  key(i) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k) {
    return this.map.get(k) ?? null;
  }
  setItem(k, v) {
    if (this.denied) throw new DOMException('denied', 'SecurityError');
    let used = k.length + v.length;
    for (const [key, value] of this.map) if (key !== k) used += key.length + value.length;
    if (used > this.capacity) throw new DOMException('full', 'QuotaExceededError');
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

// navigator.locks처럼 이름마다 한 번에 하나씩 차례로 준다.
export class FakeLocks {
  constructor() {
    this.tails = new Map();
  }
  request(name, options, fn = options) {
    const run = (this.tails.get(name) ?? Promise.resolve()).then(() => fn({ name }));
    this.tails.set(name, run.catch(() => {}));
    return run;
  }
}

export const item = (over = {}) => ({ t: '+', a: 1, b: 2, w: 0, h: 0, ds: 12, r: 0, ...over });

export function record({ count = 10, at = Date.UTC(2026, 11, 28, 3), ...over } = {}) {
  const q = Array.from({ length: count }, () => item());
  return {
    v: 2, id: randomUUID(), p: 'rabbit', at, end: at + 90_000, kind: 'calc', mode: 'add', lv: 1,
    q, sec: 60, done: count === 10 ? 1 : 0, ...over,
  };
}

export const settle = () => new Promise((resolve) => setImmediate(resolve));

// end가 생기기 전의 형식
export const recordV1 = (over) => {
  const { end, ...rest } = record(over);
  return { ...rest, v: 1 };
};
