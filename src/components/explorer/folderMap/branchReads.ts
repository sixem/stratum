// Bound simultaneous listings across both maps, including native reads already in flight after leaving.
const waiting = new Set<() => void>();
let active = 0;

export function readMapBranch<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => { waiting.delete(start); reject(signal.reason); };
    const start = async () => {
      waiting.delete(start);
      signal.removeEventListener("abort", cancel);
      active++;
      try {
        resolve(await read());
      } catch (error) {
        reject(error);
      } finally {
        active--;
        waiting.values().next().value?.();
      }
    };
    if (active < 2) start();
    else {
      waiting.add(start);
      signal.addEventListener("abort", cancel, { once: true });
    }
  });
}
