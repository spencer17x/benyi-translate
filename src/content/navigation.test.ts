import { afterEach, describe, expect, it, vi } from "vitest";
import { navigationKey, observePageNavigation } from "./navigation";

type NavigationTestWindow = {
  view: Window;
  navigate(url: string): void;
  dispatch(type: "popstate" | "hashchange"): void;
};

afterEach(() => {
  vi.useRealTimers();
});

describe("observePageNavigation", () => {
  it("reports history-style URL changes through the polling fallback", () => {
    vi.useFakeTimers();
    const testWindow = createTestWindow("https://example.com/start");
    const onNavigate = vi.fn();
    const observer = observePageNavigation(testWindow.view, onNavigate, 250);

    testWindow.navigate("https://example.com/next");
    vi.advanceTimersByTime(250);

    expect(onNavigate).toHaveBeenCalledWith({
      previousUrl: "https://example.com/start",
      currentUrl: "https://example.com/next",
    });

    observer.dispose();
  });

  it("deduplicates event and polling notifications for the same navigation", () => {
    vi.useFakeTimers();
    const testWindow = createTestWindow("https://example.com/start");
    const onNavigate = vi.fn();
    const observer = observePageNavigation(testWindow.view, onNavigate, 250);

    testWindow.navigate("https://example.com/start#/details");
    testWindow.dispatch("hashchange");
    vi.advanceTimersByTime(250);

    expect(onNavigate).toHaveBeenCalledTimes(1);

    observer.dispose();
  });

  it("ignores in-page anchor jumps but reports later real navigations", () => {
    const testWindow = createTestWindow("https://example.com/article");
    const onNavigate = vi.fn();
    const observer = observePageNavigation(testWindow.view, onNavigate, 250);

    testWindow.navigate("https://example.com/article#section-2");
    testWindow.dispatch("hashchange");
    testWindow.navigate("https://example.com/article#section-3");
    testWindow.dispatch("hashchange");
    testWindow.navigate("https://example.com/article");
    testWindow.dispatch("popstate");
    expect(onNavigate).not.toHaveBeenCalled();

    testWindow.navigate("https://example.com/other#section-1");
    testWindow.dispatch("popstate");
    expect(onNavigate).toHaveBeenCalledWith({
      previousUrl: "https://example.com/article",
      currentUrl: "https://example.com/other#section-1",
    });

    observer.dispose();
  });

  it("treats hash-router fragments as navigations", () => {
    expect(navigationKey("https://example.com/app#/inbox")).not.toBe(
      navigationKey("https://example.com/app#/settings"),
    );
    expect(navigationKey("https://example.com/app#!/inbox")).toBe(
      "https://example.com/app#!/inbox",
    );
    expect(navigationKey("https://example.com/doc#intro")).toBe("https://example.com/doc");
    expect(navigationKey("https://example.com/doc")).toBe("https://example.com/doc");
  });

  it("stops listening and polling after disposal", () => {
    vi.useFakeTimers();
    const testWindow = createTestWindow("https://example.com/start");
    const onNavigate = vi.fn();
    const observer = observePageNavigation(testWindow.view, onNavigate, 250);

    observer.dispose();
    testWindow.navigate("https://example.com/next");
    testWindow.dispatch("popstate");
    vi.advanceTimersByTime(500);

    expect(onNavigate).not.toHaveBeenCalled();
  });
  it("uses the native Navigation API without polling when available", () => {
    vi.useFakeTimers();
    const navigationApi = new EventTarget();
    const setIntervalSpy = vi.fn();
    const testWindow = createTestWindow("https://example.com/start", {
      navigation: navigationApi,
      setInterval: setIntervalSpy,
    });
    const onNavigate = vi.fn();
    const observer = observePageNavigation(testWindow.view, onNavigate, 250);

    expect(setIntervalSpy).not.toHaveBeenCalled();

    testWindow.navigate("https://example.com/spa-route");
    navigationApi.dispatchEvent(new Event("currententrychange"));

    expect(onNavigate).toHaveBeenCalledWith({
      previousUrl: "https://example.com/start",
      currentUrl: "https://example.com/spa-route",
    });

    observer.dispose();
    testWindow.navigate("https://example.com/after-dispose");
    navigationApi.dispatchEvent(new Event("currententrychange"));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });
});

function createTestWindow(
  initialUrl: string,
  options?: { navigation?: EventTarget; setInterval?: (...args: unknown[]) => number },
): NavigationTestWindow {
  let currentUrl = initialUrl;
  const listeners = new Map<string, Set<EventListener>>();
  const view = {
    location: {
      get href() {
        return currentUrl;
      },
    },
    ...(options?.navigation ? { navigation: options.navigation } : {}),
    addEventListener(type: string, listener: EventListener) {
      const registered = listeners.get(type) ?? new Set<EventListener>();
      registered.add(listener);
      listeners.set(type, registered);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    setInterval(handler: TimerHandler, timeout?: number) {
      if (options?.setInterval) return options.setInterval(handler, timeout);
      return globalThis.setInterval(handler, timeout) as unknown as number;
    },
    clearInterval(timer: number) {
      globalThis.clearInterval(timer);
    },
  } as unknown as Window;

  return {
    view,
    navigate(url: string) {
      currentUrl = url;
    },
    dispatch(type: "popstate" | "hashchange") {
      for (const listener of listeners.get(type) ?? []) listener(new Event(type));
    },
  };
}
