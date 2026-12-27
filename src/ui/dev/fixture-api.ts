import { rankPriorities } from "../../practices/priorities";
import { parsePractice } from "../../practices/schema";
import { practiceVersion } from "../../practices/exceptions";
import type {
  ApiErrorResponse,
  RefreshRequest,
  SaveExceptionRequest,
  SavePracticeRequest,
} from "../../api/contract.ts";
import {
  createStore,
  currentCell,
  failingChecks,
  pairKey,
  overview,
  practiceDetail,
  repoDetail,
  practiceSeed,
  originalPracticeSeed,
} from "./fixtures.ts";

const store = createStore();

interface FixtureResult {
  status: number;
  body: unknown;
}

function error(
  status: number,
  message: string,
  issues?: ApiErrorResponse["issues"],
): FixtureResult {
  // JSON serialization drops an undefined issues key.
  const body: ApiErrorResponse = { error: message, issues };

  return { status, body };
}

/** Mirrors the /app/api routes closely enough to build the UI against. */
export function handleFixtureRequest(method: string, url: string, body: string): FixtureResult {
  const { pathname } = new URL(url, "http://fixture.local");

  const parts = pathname
    .replace(/^\/app\/api\//u, "")
    .split("/")
    .map(decodeURIComponent);

  if (method === "GET" && parts[0] === "overview") {
    return { status: 200, body: overview(store) };
  }

  if (method === "GET" && parts[0] === "priorities") {
    const { catalog, practices, repos } = overview(store);

    const results = [...store.results].flatMap(([repo, row]) =>
      [...row].map(([practiceId, value]) => ({
        repo,
        practiceId,
        checks: value.checks,
        cell: currentCell(store, repo, practiceId, value),
      })),
    );

    return {
      status: 200,
      body: {
        catalog: { sha: catalog.sha, loadedAt: catalog.loadedAt },
        ...rankPriorities({ practices, repos, results }),
      },
    };
  }

  if (method === "GET" && parts[0] === "repos" && parts.length === 3) {
    const detail = repoDetail(store, `${parts[1]}/${parts[2]}`);

    return detail ? { status: 200, body: detail } : error(404, "Repository not found");
  }

  if (parts[0] === "repos" && parts[3] === "exceptions" && parts.length === 5) {
    const repo = `${parts[1]}/${parts[2]}`;
    const id = parts[4];

    if (method === "DELETE") {
      return { status: 200, body: { removed: store.exceptions.delete(pairKey(repo, id)) } };
    }

    // SAFETY: development-only fixture; the dashboard sends SaveExceptionRequest bodies.
    const request = JSON.parse(body) as SaveExceptionRequest;
    const seed = store.practices.find((item) => item.summary.id === id);
    const version = seed ? practiceVersion(seed.definition) : null;
    const value = store.results.get(repo)?.get(id);

    if (!version || value?.cell.state !== "fail" || value.cell.checkedAt !== request.checkedAt) {
      return error(409, "This result changed since you opened it.");
    }

    const acceptedAt = new Date().toISOString();

    store.exceptions.set(pairKey(repo, id), {
      reason: request.reason,
      until: request.until,
      practiceVersion: version,
      acceptedChecks: failingChecks(value.checks).map(({ position }) => position),
      acceptedAt,
    });

    return {
      status: 200,
      body: {
        exception: {
          reason: request.reason,
          until: request.until,
          acceptedAt,
          status: "active",
        },
      },
    };
  }

  if (parts[0] === "practices" && parts.length === 2) {
    const id = parts[1];

    if (method === "GET") {
      const detail = practiceDetail(store, id);

      return detail ? { status: 200, body: detail } : error(404, "Practice not found");
    }

    if (method === "PUT") {
      // SAFETY: development-only fixture; the dashboard sends SavePracticeRequest bodies.
      const request = JSON.parse(body) as SavePracticeRequest;

      const parsed = parsePractice(request.yaml, id);

      if (!parsed.ok) {
        return error(400, "Practice is invalid", parsed.issues);
      }

      const index = store.practices.findIndex((item) => item.summary.id === id);
      const previous = store.practices[index];

      if (
        request.createOnly &&
        (previous || store.disabled.some((item) => item.summary.id === id))
      ) {
        return error(
          409,
          `A practice with the id ${id} already exists. Open it to edit, or choose another id.`,
        );
      }

      const saved = practiceSeed({
        id,
        folder: id,
        yaml: request.yaml,
        parsed,
        instructions: request.instructions ?? null,
        files: request.files
          ? Object.fromEntries(request.files.map((file) => [`files/${file.path}`, file.content]))
          : (previous?.definition.files ?? {}),
        origin: previous && previous.summary.origin !== "custom" ? "override" : "custom",
      });

      if (previous) {
        store.practices[index] = saved;
      } else {
        store.practices.push(saved);
      }

      store.catalogSha = crypto.randomUUID().replaceAll("-", "").padEnd(40, "0").slice(0, 40);

      return { status: 200, body: { catalogSha: store.catalogSha } };
    }

    if (method === "DELETE") {
      const index = store.practices.findIndex((item) => item.summary.id === id);

      if (index === -1) {
        return error(404, "Practice not found");
      }

      const [removed] = store.practices.splice(index, 1);

      // A built-in is turned off rather than deleted, so it can be turned back on.
      if (removed && removed.summary.origin !== "custom") {
        store.disabled.push({
          ...removed,
          summary: { ...removed.summary, origin: "built-in", matchesBuiltIn: false },
        });
      }

      return { status: 200, body: { catalogSha: store.catalogSha } };
    }
  }

  if (method === "POST" && parts[0] === "practices" && parts[2] === "reset") {
    const id = parts[1];
    const disabledIndex = store.disabled.findIndex((item) => item.summary.id === id);
    const seed = store.practices.find((item) => item.summary.id === id);

    if (disabledIndex !== -1) {
      store.disabled.splice(disabledIndex, 1);
      const original = originalPracticeSeed(id);

      if (original) {
        store.practices.push(original);
      }
    } else if (seed?.summary.origin === "override") {
      const original = originalPracticeSeed(id);

      if (original) {
        store.practices[store.practices.indexOf(seed)] = original;
      }
    } else {
      return error(404, "No catalog copy of this built-in practice to remove");
    }

    return { status: 200, body: { catalogSha: store.catalogSha } };
  }

  if (method === "POST" && parts[0] === "refresh") {
    // SAFETY: development-only fixture; the dashboard sends RefreshRequest bodies.
    const request = (body ? JSON.parse(body) : {}) as RefreshRequest;
    const queued = request.repo ? 1 : store.repos.length;
    store.pending = queued;
    setTimeout(() => {
      store.pending = 0;
    }, 4_000);

    return { status: 202, body: { queued } };
  }

  return error(404, "Not found");
}
