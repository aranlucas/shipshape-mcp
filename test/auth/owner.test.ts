import { describe, expect, it } from "vitest";

import { AllowlistConfigurationError, isAllowedAccount, isOwner } from "@/auth/owner";

describe("owner gate", () => {
  it("matches only the exact shared Auth subject", () => {
    expect(isOwner({ OWNER_SUB: "owner" }, "owner")).toBe(true);
    expect(isOwner({ OWNER_SUB: "owner" }, "Owner")).toBe(false);
  });

  it("fails closed without an owner", () => {
    expect(isOwner({}, "owner")).toBe(false);
    expect(isOwner({ OWNER_SUB: " " }, " ")).toBe(false);
    expect(isOwner({ OWNER_SUB: "" }, "")).toBe(false);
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
