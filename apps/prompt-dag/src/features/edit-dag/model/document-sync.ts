/** Keep the document subscription across failed handshakes, and dispose one that resolves after unmount. */
export function connectDocument(
  subscribe: (active: () => boolean) => Promise<() => void>,
  synchronize: (active: () => boolean) => Promise<void>,
  reportError: (cause: unknown) => void,
) {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout>;
  const active = () => !disposed;
  async function connect() {
    try {
      if (!unlisten) {
        unlisten = await subscribe(active);
        if (disposed) { unlisten(); return; }
      }
      await synchronize(active);
    } catch (cause) {
      if (disposed) return;
      reportError(cause);
      retry = setTimeout(() => void connect(), 1000);
    }
  }
  void connect();
  return () => {
    disposed = true;
    clearTimeout(retry);
    unlisten?.();
  };
}

/** Both automatic and explicit webview writes share a queue; the failing caller still sees its error. */
export function enqueueSync(pending: { current: Promise<void> }, write: () => Promise<void>) {
  const result = pending.current.then(write);
  pending.current = result.catch(() => {});
  return result;
}
