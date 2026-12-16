import { describe, expect, it } from "vitest";

import { AllowlistConfigurationError, isAllowedAccount, isOwner } from "@/auth/owner";

describe("owner gate", () => {
  it("matches the configured numeric GitHub id", () => {
    expect(isOwner({ OWNER_GITHUB_ID: "1001" }, { login: "aranlucas", userId: 1001 })).toBe(true);
    expect(isOwner({ OWNER_GITHUB_ID: "1001" }, { login: "aranlucas", userId: 1002 })).toBe(false);
  });

  it("locks everyone out when the owner id is unconfigured", () => {
    expect(isOwner({ OWNER_GITHUB_ID: "0" }, { login: "aranlucas", userId: 0 })).toBe(false);
    expect(isOwner({ OWNER_GITHUB_ID: "" }, { login: "aranlucas", userId: 1001 })).toBe(false);
  });
});

describe("isAllowedAccount", () => {
  const env = { ALLOWED_INSTALLATION_ACCOUNTS: " 6351530, 343125132 ,," };

  it("matches allowlisted account IDs, ignoring spaces and blanks", () => {
    expect(isAllowedAccount(env, 6351530)).toBe(true);
    expect(isAllowedAccount(env, 343125132)).toBe(true);
  });

  it("rejects other account IDs and an empty allowlist", () => {
    expect(isAllowedAccount(env, 9)).toBe(false);
    expect(isAllowedAccount(env, 635153)).toBe(false);
    expect(isAllowedAccount({ ALLOWED_INSTALLATION_ACCOUNTS: "" }, 6351530)).toBe(false);
  });

  // A renamed account's login can be registered by anyone, so a login entry must not match.
  it.each(["aranlucas", "6351530,sidequest-labs", "0", "-5", "12.5"])(
    "refuses a non-ID allowlist entry in %j instead of matching it",
    (configured) => {
      expect(() =>
        isAllowedAccount({ ALLOWED_INSTALLATION_ACCOUNTS: configured }, 6351530),
      ).toThrow(AllowlistConfigurationError);
    },
  );
});
