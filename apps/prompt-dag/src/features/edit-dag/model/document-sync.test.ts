import { expect, test, vi } from "vitest";
import { connectDocument, enqueueSync } from "./document-sync";

test("a transient initial sync failure retries with the original subscription", async () => {
  vi.useFakeTimers();
  const unlisten = vi.fn();
  const subscribe = vi.fn(async () => unlisten);
  const synchronize = vi.fn().mockRejectedValueOnce(new Error("lost initial response")).mockResolvedValueOnce(undefined);
  const report = vi.fn();
  const stop = connectDocument(subscribe, synchronize, report);
  try {
    await vi.advanceTimersByTimeAsync(1100);
    expect(report).toHaveBeenCalledTimes(1);
    expect(synchronize).toHaveBeenCalledTimes(2);
    expect(subscribe).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    vi.useRealTimers();
  }
  expect(unlisten).toHaveBeenCalledTimes(1);
});

test("closing before a subscription resolves disposes it without syncing the closed document", async () => {
  let resolve!: (unlisten: () => void) => void;
  const unlisten = vi.fn();
  const subscribe = () => new Promise<() => void>((done) => { resolve = done; });
  const synchronize = vi.fn();
  const stop = connectDocument(subscribe, synchronize, vi.fn());
  stop();
  resolve(unlisten);
  await Promise.resolve();
  expect(synchronize).not.toHaveBeenCalled();
  expect(unlisten).toHaveBeenCalledTimes(1);
});

test("an explicit send flush waits for a pending write, including a failed write", async () => {
  const pending = { current: Promise.resolve() };
  let fail!: (cause: Error) => void;
  const write = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
  const flush = vi.fn(async () => {});
  const send = vi.fn();
  const oldResult = enqueueSync(pending, write);
  const oldFailure = expect(oldResult).rejects.toThrow("stale revision");
  const delivery = enqueueSync(pending, flush).then(send);
  await Promise.resolve();
  expect(write).toHaveBeenCalledTimes(1);
  expect(flush).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  fail(new Error("stale revision"));
  await oldFailure;
  await delivery;
  expect(flush).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
});
