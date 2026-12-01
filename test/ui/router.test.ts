// @vitest-environment happy-dom
import { createElement, render } from "preact";
import { useLayoutEffect } from "preact/hooks";
import { act } from "preact/test-utils";
import { expect, it } from "vitest";
import { navigate, paths, useRoute } from "@/ui/router";

function RedirectOnMount() {
  const route = useRoute();

  useLayoutEffect(() => navigate(paths.practices), []);

  return createElement("p", null, route.view);
}

it("shows a navigation that happens between render and subscribing to history", async () => {
  window.history.replaceState(null, "", paths.overview);
  const container = document.createElement("div");

  try {
    await act(() => render(createElement(RedirectOnMount, null), container));
    expect(container.textContent).toBe("practices");
  } finally {
    render(null, container);
  }
});
