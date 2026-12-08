// A small unbounded async queue: `push` from producers, `for await` from one consumer.
//
// Used for a session's event stream, for the prompt stream handed to the SDK, and by the replay
// query. Iterating again after a `break` continues where the last loop stopped (nothing is lost).
// `fail(err)` makes the consumer's next read reject once, after everything pushed before it.

/** @template T @returns {{ push(v: T): void, end(): void, fail(err: Error): void, readonly ended: boolean, [Symbol.asyncIterator](): AsyncIterator<T> }} */
export function createChannel() {
  const items = [];
  const waiters = [];
  let ended = false;
  const FAIL = Symbol("fail");

  function deliver(entry) {
    const w = waiters.shift();
    if (!w) return items.push(entry);
    if (entry && entry[FAIL]) w.reject(entry.error);
    else w.resolve({ value: entry, done: false });
  }

  return {
    push(v) {
      if (!ended) deliver(v);
    },
    fail(error) {
      if (!ended) deliver({ [FAIL]: true, error });
    },
    end() {
      ended = true;
      for (const w of waiters.splice(0)) w.resolve({ value: undefined, done: true });
    },
    get ended() {
      return ended;
    },
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (items.length) {
            const entry = items.shift();
            return entry && entry[FAIL] ? Promise.reject(entry.error) : Promise.resolve({ value: entry, done: false });
          }
          if (ended) return Promise.resolve({ value: undefined, done: true });
          return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
        },
        return() {
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };
}
