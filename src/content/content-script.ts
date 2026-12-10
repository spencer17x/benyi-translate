import {
  isPanelToPageMessage,
  isPingMessage,
  isSelectionTranslateMessage,
  PROTOCOL_VERSION,
  TASK_PORT_NAME,
  type PageToPanelMessage,
  type PanelToPageMessage,
  type PingResponse,
} from "../shared/protocol";
import { isPageCommandMessage } from "../shared/engine-protocol";
import { normalizeTranslationColor, TRANSLATION_COLOR_STORAGE_KEY } from "../shared/preferences";
import { candidateSelector } from "./candidates";
import { applyTranslationColor, STYLE_ID } from "./dom";
import { createPageTranslationEngine } from "./engine";
import { observePageNavigation } from "./navigation";
import { isExtensionNode } from "./scanner";
import { initializeSelectionTranslation } from "./selection";
import { PageTaskController } from "./task-controller";
import { InferenceScheduler } from "../translation/scheduler";

declare global {
  var __benyiContentScriptInstance: { buildId: string; dispose(): void } | undefined;
}

declare const __BENYI_BUILD_ID__: string;

if (globalThis.__benyiContentScriptInstance?.buildId !== __BENYI_BUILD_ID__) {
  globalThis.__benyiContentScriptInstance?.dispose();
  globalThis.__benyiContentScriptInstance = {
    buildId: __BENYI_BUILD_ID__,
    dispose: initializeContentScript(),
  };
}

function initializeContentScript(): () => void {
  const supportedSelector = candidateSelector(location.hostname);
  // One inference at a time per page, shared by page and selection translation (PAGE-03).
  const inferenceScheduler = new InferenceScheduler();
  const selectionTranslation = initializeSelectionTranslation(document, window, {
    scheduler: inferenceScheduler,
  });
  let activePort: chrome.runtime.Port | undefined;
  let mutationTimer: number | undefined;
  let translationColor: string | undefined;
  const dirtyRoots = new Set<Node>();
  const preferencesReady = loadTranslationColor();

  const controller = new PageTaskController({
    document,
    view: window,
    supportedSelector,
    engine: createPageTranslationEngine(undefined, inferenceScheduler),
    getTranslationColor: () => translationColor,
    preferencesReady,
    postToPanel,
  });

  const handleRuntimeMessage: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (
    message: unknown,
    sender,
    sendResponse,
  ) => {
    if (sender.id !== chrome.runtime.id) return false;

    if (isPageCommandMessage(message)) {
      controller.setTrustedTabId(message.tabId);
      void controller.handlePageCommand(message.command);
      sendResponse({ accepted: true });
      return false;
    }
    if (isPanelToPageMessage(message)) {
      void handlePanelMessage(message);
      return false;
    }
    if (isSelectionTranslateMessage(message)) {
      void selectionTranslation.translate(message.sourceText);
      sendResponse({ accepted: true });
      return false;
    }
    if (!isPingMessage(message)) return false;

    const response: PingResponse = {
      version: PROTOCOL_VERSION,
      type: "BENYI_PONG",
      pageId: controller.getPageId(),
    };
    sendResponse(response);
    return false;
  };

  const handleRuntimeConnect = (port: chrome.runtime.Port): void => {
    if (port.name !== TASK_PORT_NAME) return;

    if (activePort && activePort !== port) activePort.disconnect();
    activePort = port;

    port.onMessage.addListener((message: unknown) => {
      if (!isPanelToPageMessage(message)) return;
      void handlePanelMessage(message);
    });

    port.onDisconnect.addListener(() => {
      if (activePort !== port) return;
      activePort = undefined;
    });
  };

  const handlePreferenceChange: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (
    changes,
    areaName,
  ) => {
    if (areaName !== "local" || !(TRANSLATION_COLOR_STORAGE_KEY in changes)) return;
    translationColor = normalizeTranslationColor(changes[TRANSLATION_COLOR_STORAGE_KEY]?.newValue);
    if (document.getElementById(STYLE_ID)) applyTranslationColor(document, translationColor);
  };

  chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  chrome.runtime.onConnect.addListener(handleRuntimeConnect);
  chrome.storage.onChanged.addListener(handlePreferenceChange);

  const navigationObserver = observePageNavigation(window, () => {
    dirtyRoots.clear();
    controller.invalidateForNavigation();
  });

  const observer = new MutationObserver((mutations) => {
    navigationObserver.check();
    if (!controller.acceptsDynamicMutations()) return;

    let hasPageChange = false;
    for (const mutation of mutations) {
      if (mutation.type === "characterData") {
        if (!isExtensionNode(mutation.target)) {
          dirtyRoots.add(mutation.target);
          hasPageChange = true;
        }
        continue;
      }

      for (const node of mutation.addedNodes) {
        if (!isExtensionNode(node)) {
          dirtyRoots.add(node);
          hasPageChange = true;
        }
      }
      for (const node of mutation.removedNodes) {
        if (!isExtensionNode(node)) {
          if (mutation.target) dirtyRoots.add(mutation.target);
          hasPageChange = true;
        }
      }
    }

    if (!hasPageChange) return;

    window.clearTimeout(mutationTimer);
    mutationTimer = window.setTimeout(() => {
      const batch = Array.from(dirtyRoots);
      dirtyRoots.clear();
      void controller.processDynamicRoots(batch);
    }, 250);
  });

  observer.observe(document.documentElement, {
    characterData: true,
    childList: true,
    subtree: true,
  });

  return dispose;

  function dispose(): void {
    try {
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
      chrome.runtime.onConnect.removeListener(handleRuntimeConnect);
      chrome.storage.onChanged.removeListener(handlePreferenceChange);
    } catch {
      // The previous extension context can already be invalid after a development reload.
    }
    observer.disconnect();
    navigationObserver.dispose();
    window.clearTimeout(mutationTimer);
    dirtyRoots.clear();
    activePort?.disconnect();
    selectionTranslation.dispose();
    controller.dispose();
  }

  async function loadTranslationColor(): Promise<void> {
    try {
      const stored = await chrome.storage.local.get(TRANSLATION_COLOR_STORAGE_KEY);
      translationColor = normalizeTranslationColor(stored[TRANSLATION_COLOR_STORAGE_KEY]);
    } catch {
      translationColor = undefined;
    }
  }

  async function handlePanelMessage(message: PanelToPageMessage): Promise<void> {
    if (message.type === "PANEL_HELLO") {
      controller.setTrustedTabId(message.tabId);
      controller.sendPageState();
      return;
    }

    if (!controller.isTrustedPageIdentity(message.tabId, message.pageId)) return;

    switch (message.type) {
      case "PAGE_COLLECT":
        await controller.startTask(message);
        break;
      case "TRANSLATION_RESUME":
        await controller.resumeTask(message);
        break;
      case "TRANSLATION_PAUSE":
        controller.pauseTask(message);
        break;
      case "TRANSLATION_CANCEL":
        controller.cancelTask(message);
        break;
      case "PAGE_MODE_SET":
        controller.setDisplayMode(message.mode, message);
        break;
      case "PAGE_UNDO":
        controller.undoPage(true, message);
        break;
    }
  }

  function postToPanel(message: PageToPanelMessage): void {
    try {
      activePort?.postMessage(message);
    } catch {
      activePort = undefined;
    }
  }
}
