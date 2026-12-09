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
  let currentKey = navigationKey(currentUrl);

  const check = (): void => {
    const nextUrl = view.location.href;
    if (nextUrl === currentUrl) return;

    const previousUrl = currentUrl;
    const nextKey = navigationKey(nextUrl);
    currentUrl = nextUrl;
    // In-page anchor jumps (for example a table-of-contents link) keep the same document.
    if (nextKey === currentKey) return;

    currentKey = nextKey;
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

/**
 * Identifies the logical page behind a URL. Plain fragments such as `#section` are in-page
 * anchors and are ignored; hash-router fragments (`#/route`, `#!/route`) are kept so that
 * hash-based single-page applications still start a new page lifecycle.
 */
export function navigationKey(url: string): string {
  const hashIndex = url.indexOf("#");
  if (hashIndex === -1) return url;
  const fragment = url.slice(hashIndex + 1);
  return fragment.startsWith("/") || fragment.startsWith("!") ? url : url.slice(0, hashIndex);
}
