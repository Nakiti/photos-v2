/**
 * Limits `run` to one call per key per `intervalMs`: the first call runs immediately,
 * later ones are merged into a single call at the end of the interval.
 */
export const createCoalescer = (run: (key: string) => void, intervalMs: number) => {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const pending = new Set<string>();

  const fire = (key: string) => {
    run(key);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      if (pending.delete(key)) fire(key);
    }, intervalMs));
  };

  return {
    request: (key: string) => {
      if (timers.has(key)) pending.add(key);
      else fire(key);
    },
    cancel: () => {
      timers.forEach(timer => clearTimeout(timer));
      timers.clear();
      pending.clear();
    },
  };
};
