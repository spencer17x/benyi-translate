import { untilAborted } from "../shared/abort";
import { createId } from "../shared/id";
import {
  PROTOCOL_VERSION,
  type DisplayMode,
  type PageToPanelMessage,
  type SegmentInput,
  type TaskIdentity,
  type TaskProgress,
  type TaskStatus,
} from "../shared/protocol";
import { PANEL_COMMANDS, type PanelCommand } from "../shared/commands";
import { hashText, isProbablyChinese, shouldSkipText } from "../shared/text";
import { TranslationMemoryCache } from "./cache";
import { preferredDeclaredLanguage } from "./candidates";
import {
  applyDisplayMode,
  applyTranslationColor,
  clearTranslationUi,
  renderTaskNotice,
  renderTranslationNode,
  SCOPE_ATTRIBUTE,
  SOURCE_ATTRIBUTE,
  TASK_NOTICE_ID,
} from "./dom";
import {
  errorCode,
  isAbortError,
  pageNoticeErrorMessage,
  type PageTranslationEngine,
} from "./engine";
import {
  createViewportTracker,
  readCandidateText,
  scanDocumentCandidates,
  scanRootCandidates,
  type ScannedCandidate,
} from "./scanner";
import {
  acceptsDynamicContent,
  defersDynamicContent,
  recordsDynamicContent,
  translationToggleAction,
} from "./task-policy";

const SAMPLE_LIMIT = 4_000;
/** How long a completed task keeps its translator for dynamic content before releasing it. */
export const DEFAULT_MODEL_IDLE_RELEASE_MS = 60_000;
/** Longest wait for one segment; a hung on-device call must not stall the task forever. */
export const DEFAULT_SEGMENT_TIMEOUT_MS = 60_000;
/** Consecutive translator recoveries allowed before the task is reported as failed. */
export const MAX_MODEL_RECOVERIES = 2;

type SegmentStatus = "queued" | "sent" | "translated" | "failed" | "cancelled";

type SegmentState = {
  element: HTMLElement;
  input: SegmentInput;
  status: SegmentStatus;
  translationNode?: HTMLElement;
};

type PageTask = {
  taskId: string;
  sourceLanguage: string;
  targetLanguage: string;
  status: TaskStatus;
  mode: DisplayMode;
  downloadProgress?: number;
  errorCode?: string;
  /** Set when the page is already in the target language; dynamic content is then ignored. */
  sourceMatchesTarget?: boolean;
  /** Set once the page language was approved, so later model preparation skips detection. */
  sourceVerified?: boolean;
  /** Translator recoveries since the last successful segment. */
  modelRecoveries: number;
  segments: Map<string, SegmentState>;
};

export type StartTaskOptions = {
  tabId: number;
  pageId: string;
  taskId: string;
  sourceLanguage: string;
  targetLanguage: string;
  mode: DisplayMode;
};

export type PageTaskControllerOptions = {
  document: Document;
  view: Window;
  supportedSelector: string;
  engine: PageTranslationEngine;
  cache?: TranslationMemoryCache;
  getTranslationColor?: () => string | undefined;
  preferencesReady?: Promise<void>;
  postToPanel?: (message: PageToPanelMessage) => void;
  modelIdleReleaseMs?: number;
  segmentTimeoutMs?: number;
};

export class PageTaskController {
  private pageId = createId();
  private trustedTabId: number | undefined;
  private activeTask: PageTask | undefined;
  /** The last display mode the user chose; it outlives undo so the next task reuses it. */
  private preferredMode: DisplayMode = "bilingual";
  private segmentCounter = 0;
  private taskNoticeTimer: number | undefined;
  private modelReleaseTimer: number | undefined;
  private translationController: AbortController | undefined;
  private processing = false;
  private dynamicInFlight = false;
  private pendingDynamicRoots = new Set<Node>();
  private readonly elementSegments = new WeakMap<HTMLElement, string>();
  private readonly cache: TranslationMemoryCache;
  private readonly viewport;

  constructor(private readonly options: PageTaskControllerOptions) {
    this.cache = options.cache ?? new TranslationMemoryCache();
    this.viewport = createViewportTracker(options.view);
  }

  getPageId(): string {
    return this.pageId;
  }

  getStatus(): TaskStatus {
    return this.activeTask?.status ?? "idle";
  }

  getActiveTaskId(): string | undefined {
    return this.activeTask?.taskId;
  }

  setTrustedTabId(tabId: number): void {
    this.trustedTabId = tabId;
  }

  /** Whether the page should record mutations for this task, including ones to process later. */
  acceptsDynamicMutations(): boolean {
    return this.activeTask !== undefined && taskRecordsDynamicContent(this.activeTask);
  }

  matchesActiveTask(message: TaskIdentity): boolean {
    return (
      this.activeTask !== undefined &&
      this.trustedTabId === message.tabId &&
      this.pageId === message.pageId &&
      this.activeTask.taskId === message.taskId
    );
  }

  isTrustedPageIdentity(tabId: number, pageId: string): boolean {
    return this.trustedTabId !== undefined && tabId === this.trustedTabId && pageId === this.pageId;
  }

  async handlePageCommand(command: PanelCommand): Promise<void> {
    if (this.trustedTabId === undefined) return;

    switch (command) {
      case PANEL_COMMANDS.translatePage:
        if (translationToggleAction(this.activeTask?.status ?? "idle") === "start") {
          await this.startTask({
            tabId: this.trustedTabId,
            pageId: this.pageId,
            taskId: createId(),
            sourceLanguage: "en",
            targetLanguage: "zh",
            mode: this.activeTask?.mode ?? this.preferredMode,
          });
        } else {
          this.undoPage();
        }
        break;
      case PANEL_COMMANDS.togglePause:
        if (this.activeTask?.status === "translating") {
          this.pauseActiveTask();
        } else if (this.activeTask?.status === "paused") {
          await this.resumeTask(this.identity());
        }
        break;
      case PANEL_COMMANDS.cancelTranslation:
        if (this.activeTask) this.cancelTask();
        break;
      case PANEL_COMMANDS.undoTranslation:
        this.undoPage();
        break;
      case PANEL_COMMANDS.cycleDisplayMode:
        if (this.activeTask) {
          const modes: DisplayMode[] = ["original", "bilingual", "translation"];
          const currentIndex = modes.indexOf(this.activeTask.mode);
          const nextMode = modes[(currentIndex + 1) % modes.length] ?? "bilingual";
          this.setDisplayMode(nextMode);
        }
        break;
    }
  }

  async startTask(options: StartTaskOptions): Promise<void> {
    await this.options.preferencesReady;
    if (this.activeTask?.taskId !== options.taskId) this.undoPage(false);
    this.preferredMode = options.mode;

    this.activeTask = {
      taskId: options.taskId,
      sourceLanguage: options.sourceLanguage,
      targetLanguage: options.targetLanguage,
      status: "collecting",
      mode: options.mode,
      modelRecoveries: 0,
      segments: new Map(),
    };
    applyDisplayMode(this.options.document, options.mode);
    applyTranslationColor(this.options.document, this.options.getTranslationColor?.());
    this.sendPageState();

    const candidates = await scanDocumentCandidates(
      this.options.document,
      this.options.view,
      this.options.supportedSelector,
    );
    if (!this.matchesActiveTask(options) || this.activeTask?.status !== "collecting") return;

    this.reconcileCandidates(candidates, true);
    if (this.activeTask.segments.size === 0) {
      this.activeTask.status = "completed";
      this.sendPageState();
      return;
    }

    await this.prepareAndTranslate(options);
  }

  async resumeTask(message: TaskIdentity): Promise<void> {
    if (!this.matchesActiveTask(message) || !this.activeTask) return;
    this.activeTask.errorCode = undefined;
    this.activeTask.downloadProgress = undefined;
    this.activeTask.status = "collecting";
    this.sendPageState();

    const candidates = await scanDocumentCandidates(
      this.options.document,
      this.options.view,
      this.options.supportedSelector,
    );
    if (!this.matchesActiveTask(message) || this.activeTask?.status !== "collecting") return;

    this.reconcileCandidates(candidates, true);
    // Resuming also retries segments that failed earlier (for example after a timeout).
    this.activeTask.modelRecoveries = 0;
    for (const state of this.activeTask.segments.values()) {
      if (state.status === "sent" || state.status === "cancelled" || state.status === "failed") {
        state.status = "queued";
      }
    }

    await this.prepareAndTranslate(message);
  }

  pauseTask(message: TaskIdentity): void {
    if (!this.matchesActiveTask(message)) return;
    this.pauseActiveTask();
  }

  cancelTask(message?: TaskIdentity): void {
    if (message && !this.matchesActiveTask(message)) return;
    if (!this.activeTask) return;
    this.activeTask.status = "cancelled";
    this.activeTask.downloadProgress = undefined;
    for (const state of this.activeTask.segments.values()) {
      if (state.status === "queued" || state.status === "sent") state.status = "cancelled";
    }
    this.destroyModels();
    this.sendPageState();
  }

  setDisplayMode(mode: DisplayMode, message?: TaskIdentity): void {
    if (message && !this.matchesActiveTask(message)) return;
    if (!this.activeTask) return;
    this.activeTask.mode = mode;
    this.preferredMode = mode;
    applyDisplayMode(this.options.document, mode);
    this.sendPageState();
  }

  undoPage(notify = true, message?: TaskIdentity): void {
    if (message && !this.matchesActiveTask(message)) return;
    this.destroyModels();
    this.viewport.disconnect();
    this.pendingDynamicRoots.clear();
    if (this.activeTask) {
      for (const state of this.activeTask.segments.values()) {
        state.translationNode?.remove();
        state.element.removeAttribute(SOURCE_ATTRIBUTE);
        state.element.removeAttribute(SCOPE_ATTRIBUTE);
      }
    }
    clearTranslationUi(this.options.document);
    this.activeTask = undefined;
    if (notify) this.sendPageState();
  }

  invalidateForNavigation(): void {
    if (this.activeTask && this.trustedTabId !== undefined) {
      this.sendTaskError("PAGE_NAVIGATED");
    }
    this.undoPage(false);
    this.pageId = createId();
    this.sendPageState();
  }

  async processDynamicRoots(roots: Iterable<Node>): Promise<void> {
    for (const root of roots) this.pendingDynamicRoots.add(root);
    if (this.dynamicInFlight) return;

    this.dynamicInFlight = true;
    try {
      while (this.pendingDynamicRoots.size > 0) {
        const task = this.activeTask;
        // Keep changes made while the task collects or prepares; prepareAndTranslate drains them.
        if (task && taskDefersDynamicContent(task)) return;
        if (!task || !taskAcceptsDynamicContent(task)) {
          this.pendingDynamicRoots.clear();
          return;
        }

        const batch = Array.from(this.pendingDynamicRoots);
        this.pendingDynamicRoots.clear();

        const candidates = await scanRootCandidates(
          batch,
          this.options.view,
          this.options.supportedSelector,
        );
        if (this.activeTask !== task || !taskAcceptsDynamicContent(task)) {
          // A task that is collecting or preparing still needs these roots once it translates.
          if (this.activeTask && taskDefersDynamicContent(this.activeTask)) {
            for (const root of batch) this.pendingDynamicRoots.add(root);
          }
          return;
        }

        this.reconcileCandidates(candidates, true);
        const hasQueued = Array.from(task.segments.values()).some(
          (state) => state.status === "queued",
        );
        if (!hasQueued) {
          // Keep the panel's counts current without re-showing the page notice on every mutation.
          this.sendPageState({ renderNotice: false });
          continue;
        }

        await this.prepareAndTranslate(this.identity());
      }
    } finally {
      this.dynamicInFlight = false;
    }
  }

  sendPageState(options: { renderNotice?: boolean } = {}): void {
    if (this.trustedTabId === undefined) return;
    const message: PageToPanelMessage = this.activeTask
      ? {
          version: PROTOCOL_VERSION,
          type: "PAGE_STATE",
          tabId: this.trustedTabId,
          pageId: this.pageId,
          taskId: this.activeTask.taskId,
          status: this.activeTask.status,
          mode: this.activeTask.mode,
          progress: getProgress(this.activeTask),
          ...(this.activeTask.downloadProgress !== undefined
            ? { downloadProgress: this.activeTask.downloadProgress }
            : {}),
          ...(this.activeTask.errorCode ? { errorCode: this.activeTask.errorCode } : {}),
        }
      : {
          version: PROTOCOL_VERSION,
          type: "PAGE_STATE",
          tabId: this.trustedTabId,
          pageId: this.pageId,
          status: "idle",
          mode: this.preferredMode,
          progress: emptyProgress(),
        };

    this.options.postToPanel?.(message);
    if (options.renderNotice === false) return;
    this.options.view.clearTimeout(this.taskNoticeTimer);
    renderTaskNotice(this.options.document, message.status, message.progress, {
      downloadProgress: message.downloadProgress,
      errorMessage: message.errorCode ? pageNoticeErrorMessage(message.errorCode) : undefined,
    });
    if (message.status === "completed" || message.status === "cancelled") {
      this.taskNoticeTimer = this.options.view.setTimeout(() => {
        this.options.document.getElementById(TASK_NOTICE_ID)?.remove();
      }, 2_400);
    }
  }

  dispose(): void {
    this.options.view.clearTimeout(this.taskNoticeTimer);
    this.undoPage(false);
  }

  /** Whether a translator is currently held for this page (exposed for lifecycle tests). */
  holdsModels(): boolean {
    return this.options.engine.hasTranslator();
  }

  private pauseActiveTask(): void {
    if (!this.activeTask || this.activeTask.status !== "translating") return;
    this.activeTask.status = "paused";
    this.translationController?.abort();
    this.sendPageState();
  }

  private async prepareAndTranslate(message: TaskIdentity): Promise<void> {
    if (!this.activeTask || !this.matchesActiveTask(message)) return;
    const task = this.activeTask;
    this.cancelModelRelease();

    try {
      if (!this.options.engine.hasTranslator()) {
        // A task whose language was already approved re-prepares quietly after an idle release;
        // download progress (if the model was evicted) is still shown.
        const quiet = task.sourceVerified === true;
        task.status = "preparing";
        task.downloadProgress = undefined;
        this.sendPageState({ renderNotice: !quiet });

        const states = Array.from(task.segments.values()).sort(
          (left, right) => left.input.priority - right.input.priority,
        );
        const sourceSample = states
          .map((state) => state.input.sourceText)
          .join("\n")
          .slice(0, SAMPLE_LIMIT);
        const declaredLanguage = preferredDeclaredLanguage(
          states.map((state) => state.element),
          this.options.document.documentElement.lang || undefined,
        );

        let lastProgressReport = -1;
        const approved = await this.options.engine.prepare({
          sourceSample,
          declaredLanguage,
          detectLanguage: !task.sourceVerified,
          onDownloadProgress: (loaded) => {
            if (this.activeTask !== task || task.status !== "preparing") return;
            const rounded = Math.round(loaded * 100);
            if (rounded === lastProgressReport) return;
            lastProgressReport = rounded;
            task.downloadProgress = loaded;
            this.sendPageState();
          },
        });
        if (!this.matchesActiveTask(message) || this.activeTask?.status !== "preparing") return;

        task.downloadProgress = undefined;
        if (!approved) {
          // Already in the target language: skip collected segments instead of leaving them
          // queued, which would make every later mutation prepare the models again.
          task.sourceMatchesTarget = true;
          for (const state of task.segments.values()) {
            if (state.status === "queued") state.status = "cancelled";
          }
          task.status = "completed";
          this.destroyModels();
          this.sendPageState();
          return;
        }
        task.sourceVerified = true;
      }

      task.status = "translating";
      this.sendPageState();
      // Page changes recorded while collecting or preparing are scanned alongside the queue.
      if (this.pendingDynamicRoots.size > 0) void this.processDynamicRoots([]);
      await this.processPendingSegments();
    } catch (error) {
      this.failTask(task, error);
    }
  }

  private reconcileCandidates(candidates: ScannedCandidate[], pruneDisconnected: boolean): void {
    if (!this.activeTask) return;
    const task = this.activeTask;

    // Separate DOM reads (already completed in scanner) from DOM writes to avoid layout thrashing.
    const toRender: Array<{ state: SegmentState; translatedText: string }> = [];

    for (const candidate of candidates) {
      const existingId = this.elementSegments.get(candidate.element);
      const existing = existingId ? task.segments.get(existingId) : undefined;

      if (existing) {
        if (existing.input.contentHash !== candidate.contentHash) {
          existing.translationNode?.remove();
          existing.translationNode = undefined;
          existing.input = this.createSegmentInput(existing.input.segmentId, candidate);
          const cached = this.cache.get(existing.input);
          if (cached) {
            existing.status = "translated";
            toRender.push({ state: existing, translatedText: cached });
          } else {
            existing.status = "queued";
          }
        }
      } else {
        const segmentId = `segment-${++this.segmentCounter}`;
        const input = this.createSegmentInput(segmentId, candidate);
        const cached = this.cache.get(input);
        const state: SegmentState = {
          element: candidate.element,
          input,
          status: cached ? "translated" : "queued",
        };
        task.segments.set(segmentId, state);
        this.elementSegments.set(candidate.element, segmentId);
        this.viewport.observe(candidate.element);
        if (cached) toRender.push({ state, translatedText: cached });
      }
    }

    for (const item of toRender) {
      this.renderTranslation(item.state, item.translatedText);
    }

    if (pruneDisconnected) {
      for (const [segmentId, state] of task.segments) {
        if (state.element.isConnected) continue;
        this.removeSegment(segmentId, state);
      }
    }
  }

  private async processPendingSegments(): Promise<void> {
    if (
      this.processing ||
      !this.activeTask ||
      this.activeTask.status !== "translating" ||
      !this.options.engine.hasTranslator()
    ) {
      return;
    }

    this.processing = true;
    const task = this.activeTask;
    let stoppedByAbort = false;
    let recovery: { error: unknown } | undefined;
    try {
      while (this.activeTask === task && task.status === "translating") {
        const state = this.selectNextQueuedSegment(task);
        if (!state) break;

        state.status = "sent";
        const controller = new AbortController();
        this.translationController = controller;
        const expectedHash = state.input.contentHash;
        const expectedSegmentId = state.input.segmentId;
        let timedOut = false;
        const timeoutTimer = this.options.view.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, this.options.segmentTimeoutMs ?? DEFAULT_SEGMENT_TIMEOUT_MS);

        try {
          // Stop waiting as soon as the work is aborted, even if the engine ignores the signal,
          // so a pause, restart or timeout never leaves this loop holding the processing flag.
          const translatedText = await untilAborted(
            this.options.engine.translate(state.input.sourceText, controller.signal),
            controller.signal,
          );
          task.modelRecoveries = 0;
          this.applySegmentOutcome(expectedSegmentId, expectedHash, {
            status: "translated",
            translatedText,
          });
        } catch (error) {
          if (timedOut) {
            // The segment is reported as failed (resume retries it). The on-device call may still
            // be busy, so replace the translator before continuing with the queue.
            this.applySegmentOutcome(expectedSegmentId, expectedHash, { status: "failed" });
            recovery = { error: new DOMException("Segment timed out", "TimeoutError") };
            break;
          }
          if (controller.signal.aborted) {
            if (state.status === "sent") state.status = "queued";
            stoppedByAbort = true;
            break;
          }
          if (isTranslatorLostError(error)) {
            // Chrome destroyed or evicted the model: requeue and prepare a new translator (TR-07).
            if (state.status === "sent") state.status = "queued";
            recovery = { error };
            break;
          }
          // An abort the controller did not request is a per-segment failure, not a stop signal.
          this.applySegmentOutcome(expectedSegmentId, expectedHash, { status: "failed" });
        } finally {
          this.options.view.clearTimeout(timeoutTimer);
          if (this.translationController === controller) this.translationController = undefined;
        }
      }

      if (
        !recovery &&
        this.activeTask === task &&
        task.status === "translating" &&
        !Array.from(this.activeTask.segments.values()).some(
          (state) => state.status === "queued" || state.status === "sent",
        )
      ) {
        this.activeTask.status = "completed";
        // Completed tasks keep translating dynamic content; keep the translator for a while so
        // feeds do not recreate models (and re-detect the language) for every new item.
        this.scheduleModelRelease();
        this.sendPageState();
      }
    } finally {
      this.processing = false;
    }

    if (recovery && this.activeTask === task && task.status === "translating") {
      await this.recoverTranslator(task, recovery.error);
      return;
    }

    // A resumed or restarted task may have asked to process segments while this loop was still
    // unwinding from the abort; its request returned early, so continue the work here.
    if (
      (stoppedByAbort || this.activeTask !== task) &&
      this.activeTask?.status === "translating" &&
      Array.from(this.activeTask.segments.values()).some((state) => state.status === "queued")
    ) {
      await this.processPendingSegments();
    }
  }

  private async recoverTranslator(task: PageTask, error: unknown): Promise<void> {
    task.modelRecoveries += 1;
    if (task.modelRecoveries > MAX_MODEL_RECOVERIES) {
      this.failTask(task, error);
      return;
    }
    // Release only the translator; the task keeps its status and segments, and prepares again
    // (quietly, without language detection) before continuing with the queue.
    this.cancelModelRelease();
    this.options.engine.destroy();
    if (this.trustedTabId === undefined) return;
    await this.prepareAndTranslate(this.identity());
  }

  private selectNextQueuedSegment(task: PageTask): SegmentState | undefined {
    let bestVisible: SegmentState | undefined;
    let bestOther: SegmentState | undefined;

    for (const state of task.segments.values()) {
      if (state.status !== "queued") continue;
      if (this.viewport.isVisible(state.element)) {
        if (!bestVisible || state.input.priority < bestVisible.input.priority) {
          bestVisible = state;
        }
      } else if (!bestOther || state.input.priority < bestOther.input.priority) {
        bestOther = state;
      }
    }

    return bestVisible ?? bestOther;
  }

  private applySegmentOutcome(
    segmentId: string,
    expectedHash: string,
    outcome: { status: "translated"; translatedText: string } | { status: "failed" },
  ): void {
    if (!this.activeTask || this.activeTask.status !== "translating") return;

    const state = this.activeTask.segments.get(segmentId);
    if (!state || state.input.contentHash !== expectedHash) return;

    if (!state.element.isConnected) {
      this.removeSegment(segmentId, state);
      this.sendProgress();
      return;
    }

    const currentText = readCandidateText(state.element, this.options.supportedSelector);
    const currentHash = hashText(currentText);
    if (currentHash !== expectedHash) {
      state.translationNode?.remove();
      state.translationNode = undefined;
      if (shouldSkipText(currentText) || isProbablyChinese(currentText)) {
        this.removeSegment(segmentId, state);
      } else {
        state.input = {
          ...state.input,
          sourceText: currentText,
          contentHash: currentHash,
        };
        const cached = this.cache.get(state.input);
        if (cached) {
          this.renderTranslation(state, cached);
          state.status = "translated";
        } else {
          state.status = "queued";
        }
      }
      this.sendProgress();
      return;
    }

    if (outcome.status === "translated") {
      this.renderTranslation(state, outcome.translatedText);
      this.cache.set(state.input, outcome.translatedText);
      state.status = "translated";
    } else {
      state.status = "failed";
    }

    this.sendProgress();
  }

  private createSegmentInput(segmentId: string, candidate: ScannedCandidate): SegmentInput {
    if (!this.activeTask) throw new Error("No active page task");
    return {
      segmentId,
      sourceText: candidate.sourceText,
      contentHash: candidate.contentHash,
      sourceLanguage: this.activeTask.sourceLanguage,
      targetLanguage: this.activeTask.targetLanguage,
      priority: candidate.priority,
    };
  }

  private renderTranslation(state: SegmentState, translatedText: string): void {
    state.translationNode?.remove();
    state.translationNode = renderTranslationNode(
      this.options.document,
      state.element,
      state.input.segmentId,
      translatedText,
      this.options.supportedSelector,
    );
  }

  private removeSegment(segmentId: string, state: SegmentState): void {
    this.viewport.unobserve(state.element);
    state.translationNode?.remove();
    state.translationNode = undefined;
    state.element.removeAttribute(SOURCE_ATTRIBUTE);
    state.element.removeAttribute(SCOPE_ATTRIBUTE);
    this.activeTask?.segments.delete(segmentId);
  }

  private failTask(task: PageTask, error: unknown): void {
    // Ignore late failures from a task that was replaced, undone or already cancelled.
    if (this.activeTask !== task || task.status === "cancelled" || isAbortError(error)) return;
    const code = errorCode(error);
    task.status = "failed";
    task.downloadProgress = undefined;
    task.errorCode = code;
    this.sendTaskError(code);
    this.destroyModels();
    this.sendPageState();
  }

  private scheduleModelRelease(): void {
    this.cancelModelRelease();
    this.modelReleaseTimer = this.options.view.setTimeout(() => {
      this.modelReleaseTimer = undefined;
      // Only release an idle task; one that resumed work reschedules when it completes again.
      if (this.activeTask?.status === "completed") this.options.engine.destroy();
    }, this.options.modelIdleReleaseMs ?? DEFAULT_MODEL_IDLE_RELEASE_MS);
  }

  private cancelModelRelease(): void {
    if (this.modelReleaseTimer === undefined) return;
    this.options.view.clearTimeout(this.modelReleaseTimer);
    this.modelReleaseTimer = undefined;
  }

  private destroyModels(): void {
    this.cancelModelRelease();
    this.translationController?.abort();
    this.translationController = undefined;
    this.options.engine.destroy();
  }

  private sendProgress(): void {
    if (!this.activeTask || this.trustedTabId === undefined) return;
    const progress = getProgress(this.activeTask);
    this.options.postToPanel?.({
      version: PROTOCOL_VERSION,
      type: "TASK_PROGRESS",
      ...this.identity(),
      progress,
    });
    renderTaskNotice(this.options.document, this.activeTask.status, progress);
  }

  private sendTaskError(code: string): void {
    if (!this.activeTask || this.trustedTabId === undefined) return;
    this.options.postToPanel?.({
      version: PROTOCOL_VERSION,
      type: "TASK_ERROR",
      ...this.identity(),
      errorCode: code,
    });
  }

  private identity(): TaskIdentity {
    if (!this.activeTask || this.trustedTabId === undefined) {
      throw new Error("No active task identity");
    }
    return {
      tabId: this.trustedTabId,
      pageId: this.pageId,
      taskId: this.activeTask.taskId,
    };
  }
}

/** Errors Chrome raises when a translator was destroyed or its model is no longer usable. */
function isTranslatorLostError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "InvalidStateError";
}

function taskAcceptsDynamicContent(task: PageTask): boolean {
  return !task.sourceMatchesTarget && acceptsDynamicContent(task.status);
}

function taskDefersDynamicContent(task: PageTask): boolean {
  return !task.sourceMatchesTarget && defersDynamicContent(task.status);
}

function taskRecordsDynamicContent(task: PageTask): boolean {
  return !task.sourceMatchesTarget && recordsDynamicContent(task.status);
}

function getProgress(task: PageTask): TaskProgress {
  let completed = 0;
  let failed = 0;
  let skipped = 0;
  for (const state of task.segments.values()) {
    if (state.status === "translated") completed += 1;
    if (state.status === "failed") failed += 1;
    if (state.status === "cancelled") skipped += 1;
  }
  return { total: task.segments.size, completed, failed, skipped };
}

function emptyProgress(): TaskProgress {
  return { total: 0, completed: 0, failed: 0, skipped: 0 };
}
