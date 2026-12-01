// @vitest-environment happy-dom
import { createElement, useLayoutEffect } from "react";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { navigate, paths, useRoute } from "@/ui/router";

function RedirectOnMount() {
  const route = useRoute();

  useLayoutEffect(() => navigate(paths.practices), []);

  return createElement("p", null, route.view);
}

it("shows a navigation that happens between render and subscribing to history", () => {
  window.history.replaceState(null, "", paths.overview);
  const { container, unmount } = render(createElement(RedirectOnMount));

  try {
    expect(container.textContent).toBe("practices");
  } finally {
    unmount();
  }
});
