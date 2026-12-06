export const NAVIGATION_POLL_INTERVAL_MS = 1_000;

export type PageNavigationChange = {
  previousUrl: string;
  currentUrl: string;
};

export type PageNavigationObserver = {
  check(): void;
  dispose(): void;
};

type NavigationApiLike = EventTarget;

export function observePageNavigation(
  view: Window,
  onNavigate: (change: PageNavigationChange) => void,
  pollIntervalMs = NAVIGATION_POLL_INTERVAL_MS,
): PageNavigationObserver {
  let currentUrl = view.location.href;

  const check = (): void => {
    const nextUrl = view.location.href;
    if (nextUrl === currentUrl) return;

    const previousUrl = currentUrl;
    currentUrl = nextUrl;
    onNavigate({ previousUrl, currentUrl: nextUrl });
  };

  const navigationApi = (view as Window & { navigation?: NavigationApiLike }).navigation;
  navigationApi?.addEventListener("currententrychange", check);
  view.addEventListener("popstate", check);
  view.addEventListener("hashchange", check);
  const pollTimer = navigationApi ? undefined : view.setInterval(check, pollIntervalMs);

  return {
    check,
    dispose() {
      navigationApi?.removeEventListener("currententrychange", check);
      view.removeEventListener("popstate", check);
      view.removeEventListener("hashchange", check);
      if (pollTimer !== undefined) view.clearInterval(pollTimer);
    },
  };
}
