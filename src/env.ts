import type { OAuthStateStore } from "./oauth-security";

export interface EvaluationMessage {
  jobId: string;
  repo: string;
  installationId: number;
  reason: "push" | "catalog" | "sweep" | "manual" | "installation";
  /** Retries target one practice without repeating completed evaluations. */
  practiceId?: string;
}

export interface AppEnv {
  OAUTH_KV: OAuthStateStore & KVNamespace;
  BETTER_AUTH_ISSUER: string;
  BETTER_AUTH_JWKS_URL: string;
  MCP_ALLOWED_ORIGINS?: string;
  /** Static dashboard bundle (public/app); absent in unit tests. */
  ASSETS?: Fetcher;
  DB: D1Database;
  /** Set in cloudflare.config.ts, which also uses it for the cron trigger. */
  DAILY_SWEEP_CRON: string;
  EVALUATIONS: Queue<EvaluationMessage>;
  WEBHOOKS: Queue<WebhookMessage>;
  PREVIEW_READ_ONLY?: string;
  GITHUB_APP_ID: string;
  GITHUB_APP_PRIVATE_KEY: string;
  GITHUB_WEBHOOK_SECRET: string;
  OWNER_SUB?: string;
  CATALOG_REPO: string;
  /** Comma-separated numeric GitHub account IDs whose App installations Shipshape reads. */
  ALLOWED_INSTALLATION_ACCOUNTS: string;
  GITHUB_API_VERSION?: string;
  PUBLIC_ORIGIN?: string;
}

export type WebhookMessage =
  | {
      deliveryId: string;
      event: "push";
      repository: string;
      installationId: number;
      ref: string;
      defaultBranch: string;
    }
  | { deliveryId: string; event: "repository"; repository: string; installationId: number }
  | { deliveryId: string; event: "installation" | "installation_repositories" };
