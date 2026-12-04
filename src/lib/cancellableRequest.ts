// Register before starting so cancellation can also stop a queued request.
export async function cancellableRequest<T>(
  signal: AbortSignal,
  begin: () => Promise<string>,
  run: (id: string) => Promise<T>,
  cancel: (id: string) => Promise<unknown>,
): Promise<T> {
  signal.throwIfAborted();
  const id = await begin();
  const cancelRequest = () => { void cancel(id).catch(() => {}); };
  signal.addEventListener("abort", cancelRequest, { once: true });
  try {
    signal.throwIfAborted();
    return await run(id);
  } catch (error) {
    cancelRequest();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancelRequest);
  }
}
