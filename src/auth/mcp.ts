import { createMcpProtectedRequestHandler } from "@better-auth/mcp";
import { metadataResponse } from "@better-auth/oauth-provider";
import { hostHeaderValidationResponse } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { parseAccessTokenAuthorization } from "better-auth/oauth2";
import { z } from "zod";

import { MCP_SCOPE } from "../config";
import type { AppEnv } from "../env";
import { createPracticesServer } from "../mcp";
import { callbackUrl } from "../oauth";
import { requeueIfBuiltInsChanged } from "../queue";
import { accessTokenOptions, authSettings, accessIdentity } from "./better-auth";
import { isOwner } from "./owner";

const OriginSchema = z.url().refine((value) => new URL(value).origin === value);

function withCors(response: Response, origin: string, methods = "GET, HEAD, OPTIONS") {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Methods", methods);
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Session-Id",
  );
  headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
  headers.set("Cache-Control", "no-store");
  headers.append("Vary", "Origin");

  return new Response(response.body, { status: response.status, headers });
}

export function resourceMetadata(request: Request, env: AppEnv) {
  if (request.method === "OPTIONS") {
    return withCors(new Response(null), "*");
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return withCors(
      new Response(null, { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } }),
      "*",
    );
  }

  const response = metadataResponse({
    resource: new URL("/mcp", callbackUrl(request, env, "/")).href,
    authorization_servers: [authSettings(env).issuer],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Shipshape MCP",
  });

  return withCors(request.method === "HEAD" ? new Response(null, response) : response, "*");
}

export async function protectedMcp(request: Request, env: AppEnv, ctx: ExecutionContext) {
  const resource = new URL("/mcp", callbackUrl(request, env, "/")).href;
  const resourceUrl = new URL(resource);

  const configuredOrigins = z
    .array(OriginSchema)
    .parse(JSON.parse(env.MCP_ALLOWED_ORIGINS ?? "[]"));

  const allowedOrigins = [...new Set([resourceUrl.origin, ...configuredOrigins])];
  const origin = request.headers.get("Origin");

  if (origin !== null && !allowedOrigins.includes(origin)) {
    return new Response("Origin not allowed", { status: 403 });
  }

  const hostRejection = hostHeaderValidationResponse(request, [resourceUrl.hostname]);

  if (hostRejection) {
    return hostRejection;
  }

  const corsOrigin = origin ?? resourceUrl.origin;
  const methods = "GET, POST, DELETE, OPTIONS";

  if (request.method === "OPTIONS") {
    return withCors(new Response(null), corsOrigin, methods);
  }

  const options = accessTokenOptions(env, resource);
  const authorization = parseAccessTokenAuthorization(request.headers.get("Authorization"));

  const handler = createMcpProtectedRequestHandler(
    {
      issuer: options.verifyOptions.issuer,
      audience: resource,
      jwksUrl: options.jwksUrl,
      jwtVerifyOptions: options.verifyOptions,
      requiredScopes: options.requiredScopes,
    },
    (verifiedRequest, claims) => {
      if (claims.github_id === undefined && claims.github_login === undefined) {
        return new Response("Link your GitHub account in central Auth, then reconnect Shipshape.", {
          status: 403,
        });
      }

      const identity = accessIdentity(claims);

      if (!identity || !isOwner(env, identity.subject)) {
        return new Response("Forbidden", { status: 403 });
      }

      if (!authorization?.token) {
        return new Response("Unauthorized", { status: 401 });
      }

      ctx.waitUntil(requeueIfBuiltInsChanged(env));

      return createMcpHandler(() => createPracticesServer(env), {
        route: "/mcp",
        legacy: "stateless",
        authContext: { props: identity.identity },
        allowedHostnames: [resourceUrl.hostname],
        allowedOriginHostnames: allowedOrigins.map((allowed) => new URL(allowed).hostname),
      }).fetch(verifiedRequest, {
        authInfo: {
          token: authorization.token,
          clientId: identity.clientId,
          scopes: identity.scopes,
          expiresAt: identity.expiresAt,
          resource: resourceUrl,
        },
      });
    },
  );

  const response = await handler(request);
  const challenge = response.headers.get("WWW-Authenticate");

  // Better Auth uses the same Bearer challenge for absent and rejected credentials.
  if (
    authorization?.scheme === "Bearer" &&
    response.status === 401 &&
    challenge?.startsWith("Bearer ") &&
    !challenge.includes('error="')
  ) {
    response.headers.set("WWW-Authenticate", `${challenge}, error="invalid_token"`);
  }

  return withCors(response, corsOrigin, methods);
}
