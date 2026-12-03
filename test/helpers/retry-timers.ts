import { onTestFinished, vi } from "vitest";

/** Exercise the real Octokit retry schedule without waiting for wall-clock backoff. */
export function advanceRetryTimers(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setTimerTickMode("nextTimerAsync");
}
