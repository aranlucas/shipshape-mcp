import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { vi } from "vitest";
import { api } from "@/ui/api";
import { App } from "@/ui/app";
import { createQueryClient } from "@/ui/queries";

export interface Dashboard {
  client: QueryClient;
  container: HTMLDivElement;
}

/** Fake timers, a quiet priorities API, a fresh query client and an empty container. */
export function setUpDashboard(): Dashboard {
  vi.useFakeTimers();
  vi.stubGlobal("reportError", vi.fn());
  const client = createQueryClient();
  vi.spyOn(api, "priorities").mockResolvedValue({
    catalog: { sha: null, loadedAt: null },
    actions: [],
    remaining: 0,
    unknown: [],
    accepted: [],
    notNeeded: [],
    unchecked: 0,
    excluded: 0,
  });
  const container = document.createElement("div");
  document.body.replaceChildren(container);

  return { client, container };
}

export async function flushQueries() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
}

export async function mount({ client, container }: Dashboard) {
  render(
    createElement(QueryClientProvider, { client }, createElement(App, { login: "aranlucas" })),
    { container },
  );
  await flushQueries();
  await flushQueries();
}
