// In-memory stand-in for the Redis commands and Lua scripts the auth code uses.
// Every call is atomic, as in Redis, so concurrent requests can be tested.
type Value = string | Map<string, string> | Set<string>;

export function createFakeRedis() {
  const data = new Map<string, Value>();
  const ttls = new Map<string, number>();

  const hash = (key: string) => {
    if (!data.has(key)) data.set(key, new Map());
    return data.get(key) as Map<string, string>;
  };

  const commands = {
    get: (key: string) => (data.get(key) as string | undefined) ?? null,
    getdel: (key: string) => { const value = commands.get(key); commands.del(key); return value; },
    setex: (key: string, ttl: number, value: string) => { data.set(key, value); ttls.set(key, ttl); return 'OK'; },
    del: (key: string) => { ttls.delete(key); return data.delete(key) ? 1 : 0; },
    expire: (key: string, ttl: number) => { ttls.set(key, ttl); return 1; },
    ttl: (key: string) => ttls.get(key) ?? (data.has(key) ? -1 : -2),
    hset: (key: string, fields: Record<string, unknown>) => {
      Object.entries(fields).forEach(([f, v]) => hash(key).set(f, String(v)));
      return 1;
    },
    hget: (key: string, field: string) => (data.has(key) ? hash(key).get(field) ?? null : null),
    sadd: (key: string, member: string) => { data.set(key, new Set(data.get(key) as Set<string>).add(member)); return 1; },
    srem: (key: string, member: string) => ((data.get(key) as Set<string> | undefined)?.delete(member) ? 1 : 0),
    smembers: (key: string) => [...((data.get(key) as Set<string> | undefined) ?? [])],
  };

  const runScript = (script: string, key: string, arg: string) => {
    if (script.includes("'incr'")) {
      const count = Number(commands.get(key) ?? 0) + 1;
      data.set(key, String(count));
      if (commands.ttl(key) < 0) commands.expire(key, Number(arg));
      return [count, commands.ttl(key)];
    }
    if (script.includes("'hincrby'")) {
      if (!data.has(key)) return null;
      const attempts = Number(commands.hget(key, 'attempts')) + 1;
      commands.hset(key, { attempts });
      if (attempts > Number(arg)) { commands.del(key); return null; }
      return [commands.hget(key, 'userId'), commands.hget(key, 'codeHash')];
    }
    if (script.includes("'hget'")) {
      return commands.hget(key, 'codeHash') === arg ? commands.del(key) : 0;
    }
    throw new Error('fakeRedis: unknown script');
  };

  const transaction = () => {
    const queue: Array<() => unknown> = [];
    const chain: Record<string, unknown> = {
      exec: async () => queue.map((run) => [null, run()]),
    };
    for (const [name, fn] of Object.entries(commands)) {
      chain[name] = (...args: unknown[]) => {
        queue.push(() => (fn as (...a: unknown[]) => unknown)(...args));
        return chain;
      };
    }
    return chain;
  };

  const asyncCommands = Object.fromEntries(
    Object.entries(commands).map(([name, fn]) => [
      name,
      async (...args: unknown[]) => (fn as (...a: unknown[]) => unknown)(...args),
    ]),
  );

  return {
    ...asyncCommands,
    eval: async (script: string, _keys: number, key: string, arg: string) => runScript(script, key, arg),
    multi: transaction,
    pipeline: transaction,
    keys: async (_pattern: string) => [...data.keys()],
    flushall: async () => { data.clear(); ttls.clear(); return 'OK'; },
  };
}
