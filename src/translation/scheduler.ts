import { abortError } from "../shared/abort";

/** `user` work (selection translation) runs before queued `background` work (page segments). */
export type InferencePriority = "user" | "background";

export type InferenceRunOptions = {
  priority: InferencePriority;
  signal?: AbortSignal;
};

type QueueEntry = {
  priority: InferencePriority;
  start(): void;
};

/**
 * Runs on-device inference one request at a time within a page (PAGE-03), so selection and page
 * translation never compete for the local model. A request that is aborted while queued never
 * starts; one aborted while running frees the slot immediately, because an engine that ignores
 * its signal must not block every later request.
 */
export class InferenceScheduler {
  private running = false;
  private readonly queue: QueueEntry[] = [];

  get pending(): number {
    return this.queue.length;
  }

  run<T>(work: () => Promise<T>, options: InferenceRunOptions): Promise<T> {
    const { priority, signal } = options;
    if (signal?.aborted) return Promise.reject(abortError());

    return new Promise<T>((resolve, reject) => {
      let started = false;
      let released = false;

      const release = (): void => {
        if (released) return;
        released = true;
        signal?.removeEventListener("abort", onAbort);
        this.running = false;
        this.next();
      };

      const entry: QueueEntry = {
        priority,
        start: () => {
          started = true;
          let result: Promise<T>;
          try {
            result = work();
          } catch (error) {
            result = Promise.reject(error);
          }
          result.then(resolve, reject).finally(release);
        },
      };

      const onAbort = (): void => {
        reject(abortError());
        if (started) {
          release();
          return;
        }
        const index = this.queue.indexOf(entry);
        if (index !== -1) this.queue.splice(index, 1);
        signal?.removeEventListener("abort", onAbort);
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      this.enqueue(entry);
      this.next();
    });
  }

  private enqueue(entry: QueueEntry): void {
    if (entry.priority === "background") {
      this.queue.push(entry);
      return;
    }
    const firstBackground = this.queue.findIndex((item) => item.priority === "background");
    if (firstBackground === -1) this.queue.push(entry);
    else this.queue.splice(firstBackground, 0, entry);
  }

  private next(): void {
    if (this.running) return;
    const entry = this.queue.shift();
    if (!entry) return;
    this.running = true;
    entry.start();
  }
}
