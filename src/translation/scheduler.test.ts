import { describe, expect, it } from "vitest";
import { InferenceScheduler } from "./scheduler";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe("InferenceScheduler", () => {
  it("runs one inference at a time and lets user work skip queued background work", async () => {
    const scheduler = new InferenceScheduler();
    const order: string[] = [];
    let running = 0;
    let maxRunning = 0;
    const gates = new Map<string, ReturnType<typeof deferred<void>>>();

    const job = (name: string) => async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      order.push(name);
      const gate = deferred<void>();
      gates.set(name, gate);
      await gate.promise;
      running -= 1;
      return name;
    };

    const first = scheduler.run(job("page-1"), { priority: "background" });
    const second = scheduler.run(job("page-2"), { priority: "background" });
    const selection = scheduler.run(job("selection"), { priority: "user" });
    expect(order).toEqual(["page-1"]);
    expect(scheduler.pending).toBe(2);

    gates.get("page-1")?.resolve();
    await first;
    await Promise.resolve();
    expect(order).toEqual(["page-1", "selection"]);

    gates.get("selection")?.resolve();
    await selection;
    await Promise.resolve();
    gates.get("page-2")?.resolve();
    await expect(second).resolves.toBe("page-2");

    expect(order).toEqual(["page-1", "selection", "page-2"]);
    expect(maxRunning).toBe(1);
  });

  it("never starts aborted queued work and frees the slot when running work is aborted", async () => {
    const scheduler = new InferenceScheduler();
    const started: string[] = [];
    const hung = new AbortController();
    const queued = new AbortController();

    const stuck = scheduler.run(
      () => {
        started.push("stuck");
        // Ignores its signal, like a hung on-device call.
        return new Promise<string>(() => undefined);
      },
      { priority: "background", signal: hung.signal },
    );
    const cancelled = scheduler.run(
      async () => {
        started.push("cancelled");
        return "cancelled";
      },
      { priority: "background", signal: queued.signal },
    );
    const next = scheduler.run(
      async () => {
        started.push("next");
        return "next";
      },
      { priority: "user" },
    );

    queued.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(scheduler.pending).toBe(1);

    hung.abort();
    await expect(stuck).rejects.toMatchObject({ name: "AbortError" });
    await expect(next).resolves.toBe("next");
    expect(started).toEqual(["stuck", "next"]);
  });

  it("releases the slot when work fails synchronously or asynchronously", async () => {
    const scheduler = new InferenceScheduler();

    await expect(
      scheduler.run(
        () => {
          throw new Error("sync");
        },
        { priority: "background" },
      ),
    ).rejects.toThrow("sync");
    await expect(
      scheduler.run(async () => Promise.reject(new Error("async")), { priority: "background" }),
    ).rejects.toThrow("async");
    await expect(scheduler.run(async () => "ok", { priority: "user" })).resolves.toBe("ok");
  });

  it("rejects work whose signal is already aborted without queueing it", async () => {
    const scheduler = new InferenceScheduler();
    const controller = new AbortController();
    controller.abort();
    let started = false;

    await expect(
      scheduler.run(
        async () => {
          started = true;
        },
        { priority: "user", signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(started).toBe(false);
    expect(scheduler.pending).toBe(0);
  });
});
