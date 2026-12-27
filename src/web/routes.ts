import { parseRoute } from "../dashboard-routes";
import { isOwner } from "../auth/owner";
import { methodNotAllowed, notFoundResponse } from "../landing";
import { CALLBACK_PATH, callbackUrl, type OAuthEnv } from "../oauth";
import {
  appendSetCookie,
  clearCookie,
  escapeHtml,
  makeCookie,
  securityHeaders,
} from "../oauth-security";
import { renderMissingBundlePage, renderSignInPage } from "./placeholder";
import { apiHandler } from "../api/routes";
import type { AppEnv } from "../env";
import {
  loginCookieName,
  LOGIN_STATE_TTL_SECONDS,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  createSession,
  deleteSession,
  readSession,
} from "./session";
import { completeDashboardLogin, startDashboardLogin } from "./login";

const APP_PATH = "/app" as const;

const WEB_CALLBACK_PATH = CALLBACK_PATH;

const APP_CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const SHELL_PATH = "/app/index.html";

const LOGIN_META = /<meta name="shipshape-login" content="[^"]*"\s*\/?>/u;

/** Serves the built shell with the signed-in login, or explains how to build it. */
async function dashboardShell(request: Request, env: OAuthEnv, login: string): Promise<Response> {
  const shell = env.ASSETS
    ? await env.ASSETS.fetch(new Request(new URL(SHELL_PATH, request.url)))
    : null;

  if (!shell?.ok) {
    return html(renderMissingBundlePage(login));
  }

  const page = await shell.text();

  return html(
    page.replace(LOGIN_META, `<meta name="shipshape-login" content="${escapeHtml(login)}">`),
  );
}

export function isWebPath(pathname: string): boolean {
  return (
    pathname === APP_PATH || pathname.startsWith(`${APP_PATH}/`) || pathname === WEB_CALLBACK_PATH
  );
}

function appHeaders(contentType: string): Headers {
  const headers = securityHeaders();
  // Under "no-referrer", browsers send "Origin: null" with the sign-out form, which sameOrigin() refuses.
  headers.set("Referrer-Policy", "same-origin");
  headers.set("Content-Security-Policy", APP_CONTENT_SECURITY_POLICY);
  headers.set("Content-Type", contentType);
  headers.set("Cache-Control", "no-store");

  return headers;
}

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: appHeaders("text/html; charset=utf-8") });
}

function redirect(location: string, status: 302 | 303 = 302): Response {
  const headers = securityHeaders();
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");

  return new Response(null, { status, headers });
}

function isDashboardApiPath(pathname: string): boolean {
  const parts = pathname.split("/").filter(Boolean).slice(2);

  return (
    (parts.length === 1 && ["overview", "priorities", "refresh"].includes(parts[0] ?? "")) ||
    (parts.length === 3 && parts[0] === "repos") ||
    (parts.length === 5 && parts[0] === "repos" && parts[3] === "exceptions") ||
    (parts.length === 2 && parts[0] === "practices") ||
    (parts.length === 3 && parts[0] === "practices" && parts[2] === "reset")
  );
}

function publicOrigin(request: Request, env: OAuthEnv): string {
  return callbackUrl(request, env, "/").origin;
}

function sameOrigin(request: Request, env: OAuthEnv): boolean {
  const site = request.headers.get("Sec-Fetch-Site");

  return (
    request.headers.get("Origin") === publicOrigin(request, env) &&
    (site === null || site === "same-origin")
  );
}

async function startLogin(request: Request, env: OAuthEnv): Promise<Response> {
  const { authorize, browser, state } = await startDashboardLogin(request, env);
  const response = redirect(authorize.toString());
  appendSetCookie(
    response.headers,
    makeCookie(loginCookieName(state), browser, { maxAge: LOGIN_STATE_TTL_SECONDS }),
  );

  return response;
}

async function finishLogin(request: Request, env: OAuthEnv): Promise<Response> {
  const cookieName = loginCookieName(new URL(request.url).searchParams.get("state"));
  let login;

  try {
    login = await completeDashboardLogin(request, env);
  } catch {
    login = null;
  }

  if (login === null) {
    const response = html(
      renderSignInPage("GitHub sign-in could not be completed. Please try again."),
      400,
    );

    appendSetCookie(response.headers, clearCookie(cookieName));

    return response;
  }

  if (!isOwner(env, login.subject)) {
    const response = html(
      renderSignInPage("This Shipshape instance belongs to another Auth account."),
      403,
    );

    appendSetCookie(response.headers, clearCookie(cookieName));

    return response;
  }

  const secret = await createSession(
    env.OAUTH_KV,
    { ...login.identity, subject: login.subject },
    login.expiresAt,
  );

  const response = redirect(APP_PATH);
  appendSetCookie(response.headers, clearCookie(cookieName));
  appendSetCookie(
    response.headers,
    makeCookie(SESSION_COOKIE_NAME, secret, {
      maxAge: Math.min(SESSION_TTL_SECONDS, login.expiresAt - Math.floor(Date.now() / 1000)),
    }),
  );

  return response;
}

export async function webHandler(
  request: Request,
  env: OAuthEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  const { pathname } = new URL(request.url);

  if (pathname === "/app/login") {
    return request.method === "GET" ? startLogin(request, env) : methodNotAllowed();
  }

  if (pathname === WEB_CALLBACK_PATH) {
    return request.method === "GET" ? finishLogin(request, env) : methodNotAllowed();
  }

  const storedSession = await readSession(env.OAUTH_KV, request);

  const session =
    storedSession !== null && isOwner(env, storedSession.subject) ? storedSession : null;

  if (pathname.startsWith(`${APP_PATH}/api/`)) {
    if (!isDashboardApiPath(pathname)) {
      return notFoundResponse();
    }

    if (session === null) {
      return new Response(JSON.stringify({ error: "Authentication required" }), {
        status: 401,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && !sameOrigin(request, env)) {
      return new Response(JSON.stringify({ error: "Cross-origin request refused." }), {
        status: 403,
        headers: appHeaders("application/json; charset=utf-8"),
      });
    }

    // SAFETY: this fallback implements the sole ExecutionContext method used by the API handler.
    const executionContext =
      ctx ??
      ({
        waitUntil(promise: Promise<unknown>) {
          void promise.catch(() => null);
        },
      } as ExecutionContext);

    // SAFETY: OAuthEnv is the AppEnv subset carried by web requests; API handlers only use these bindings.
    return apiHandler(request, env as AppEnv, session, executionContext);
  }

  if (
    (pathname === APP_PATH || pathname.startsWith(`${APP_PATH}/`)) &&
    parseRoute(pathname).view !== "missing"
  ) {
    if (request.method !== "GET") {
      return methodNotAllowed();
    }

    return session ? dashboardShell(request, env, session.login) : html(renderSignInPage());
  }

  if (pathname === "/app/logout") {
    if (request.method !== "POST") {
      return methodNotAllowed("POST");
    }

    if (!sameOrigin(request, env)) {
      return new Response(JSON.stringify({ error: "Cross-origin request refused." }), {
        status: 403,
        headers: appHeaders("application/json; charset=utf-8"),
      });
    }

    await deleteSession(env.OAUTH_KV, request);
    const response = redirect(APP_PATH, 303);
    appendSetCookie(response.headers, clearCookie(SESSION_COOKIE_NAME));

    return response;
  }

  return notFoundResponse();
}
