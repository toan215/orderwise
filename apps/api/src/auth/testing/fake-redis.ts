/** In-memory stand-in for the few ioredis commands SessionService uses (unit tests only). */
export class FakeRedis {
  private kv = new Map<string, string>();
  private sets = new Map<string, Set<string>>();

  async exists(key: string) {
    return this.kv.has(key) ? 1 : 0;
  }
  async getdel(key: string) {
    const v = this.kv.get(key) ?? null;
    this.kv.delete(key);
    return v;
  }
  async del(...keys: string[]) {
    let n = 0;
    for (const k of keys) {
      if (this.kv.delete(k)) n++;
      if (this.sets.delete(k)) n++;
    }
    return n;
  }
  async smembers(key: string) {
    return [...(this.sets.get(key) ?? [])];
  }
  multi() {
    const ops: Array<() => void> = [];
    const chain = {
      set: (k: string, v: string) => (ops.push(() => void this.kv.set(k, v)), chain),
      sadd: (k: string, ...m: string[]) =>
        (ops.push(() => {
          const s = this.sets.get(k) ?? new Set<string>();
          m.forEach((x) => s.add(x));
          this.sets.set(k, s);
        }),
        chain),
      expire: () => chain,
      exec: async () => {
        ops.forEach((op) => op());
        return [];
      },
    };
    return chain;
  }
}
