import { describe, expect, it } from "vitest";
import { isAbortError, untilAborted } from "./abort";

describe("untilAborted", () => {
  it("settles with the work when not aborted", async () => {
    const controller = new AbortController();
    await expect(untilAborted(Promise.resolve("done"), controller.signal)).resolves.toBe("done");
    await expect(
      untilAborted(Promise.reject(new Error("boom")), controller.signal),
    ).rejects.toThrow("boom");
  });

  it("rejects with an AbortError as soon as the signal aborts, even if the work never settles", async () => {
    const controller = new AbortController();
    const waiting = untilAborted(new Promise<string>(() => undefined), controller.signal);
    controller.abort();
    const error = await waiting.catch((reason: unknown) => reason);
    expect(isAbortError(error)).toBe(true);
  });

  it("rejects immediately for an already aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await untilAborted(Promise.resolve(1), controller.signal).catch(
      (reason: unknown) => reason,
    );
    expect(isAbortError(error)).toBe(true);
  });
});
