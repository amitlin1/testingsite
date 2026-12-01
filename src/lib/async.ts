/**
 * A gate that lets at most `limit` tasks run at once; the rest wait their turn, in the
 * order they came. Unlike mapWithConcurrency, the tasks need not be known up front:
 * each call to the returned function joins the same queue.
 */
export function concurrencyLimit(limit: number): <R>(task: () => Promise<R>) => Promise<R> {
  let running = 0;
  const waiting: Array<() => void> = [];
  // A finished task hands its slot straight to the first waiter (`running` stays
  // as it is), so a task arriving meanwhile can neither jump the queue nor make
  // it `limit` + 1. Only with nobody waiting does the slot free.
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running--;
  };
  return async <R>(task: () => Promise<R>): Promise<R> => {
    if (running >= limit) await new Promise<void>((go) => waiting.push(go));
    else running++;
    try {
      return await task();
    } finally {
      release();
    }
  };
}

/** Run `fn` over `items`, at most `limit` at a time; the results keep the items' order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  };
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}
