import { z } from "zod";

import type { AppEnv } from "../env";

export interface OwnerIdentity {
  login: string;
  userId: number;
}

const OwnerIdSchema = z.coerce.number().int().positive();

const AccountIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/u)
  .transform(Number)
  .pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER));

export class AllowlistConfigurationError extends Error {
  constructor(entry: string) {
    super(
      `ALLOWED_INSTALLATION_ACCOUNTS must list numeric GitHub account IDs; "${entry}" is not one`,
    );
    this.name = "AllowlistConfigurationError";
  }
}

/**
 * Account IDs from ALLOWED_INSTALLATION_ACCOUNTS. Logins are refused rather than matched:
 * after a rename, anyone can register the old login and install the public App under it.
 */
export function allowedAccountIds(env: Pick<AppEnv, "ALLOWED_INSTALLATION_ACCOUNTS">): Set<number> {
  const ids = new Set<number>();

  for (const entry of env.ALLOWED_INSTALLATION_ACCOUNTS.split(",")) {
    const trimmed = entry.trim();

    if (trimmed.length === 0) {
      continue;
    }

    const parsed = AccountIdSchema.safeParse(trimmed);

    if (!parsed.success) {
      throw new AllowlistConfigurationError(trimmed);
    }

    ids.add(parsed.data);
  }

  return ids;
}

/** True when an App installation's account (user or organization ID) is allowlisted. */
export function isAllowedAccount(
  env: Pick<AppEnv, "ALLOWED_INSTALLATION_ACCOUNTS">,
  accountId: number,
): boolean {
  return allowedAccountIds(env).has(accountId);
}

export function isOwner(env: Pick<AppEnv, "OWNER_GITHUB_ID">, identity: OwnerIdentity): boolean {
  const configured = OwnerIdSchema.safeParse(env.OWNER_GITHUB_ID);

  return configured.success && configured.data === identity.userId;
}
