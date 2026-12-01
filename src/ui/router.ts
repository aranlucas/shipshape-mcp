import { useSyncExternalStore, type MouseEvent } from "react";

import { parseRoute, type Route } from "../dashboard-routes";

export { paths, type Route } from "../dashboard-routes";

interface NavigateOptions {
  replace?: boolean;
}

export function navigate(path: string, options: NavigateOptions = {}): void {
  if (path === window.location.pathname) {
    return;
  }

  if (options.replace) {
    window.history.replaceState(null, "", path);
  } else {
    window.history.pushState(null, "", path);
  }

  window.dispatchEvent(new PopStateEvent("popstate"));
}

function subscribeToPath(update: () => void) {
  window.addEventListener("popstate", update);

  return () => window.removeEventListener("popstate", update);
}

function currentPath(): string {
  return window.location.pathname;
}

export function useRoute(): Route {
  return parseRoute(useSyncExternalStore(subscribeToPath, currentPath));
}

/** Same-origin links navigate in place; modified clicks keep browser behavior. */
export function linkHandler(path: string) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    event.preventDefault();
    navigate(path);
  };
}
