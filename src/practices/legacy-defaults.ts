import type { CatalogPractice } from "./catalog-definition";

// The old catalog copied these defaults into Git. When the catalog is missing
// from the installation, an unchanged copy would freeze the previous policy
// forever. Never write back to the saved layer or override an installed catalog.
//
// Each digest is SHA-256 of UTF-8 JSON.stringify([yaml, instructions]) from
// catalog-seed/practices/<id>/ at 1561668ce15709b3735a86eb299fe8829eb5ecbb.
// The files are practice.yml and instructions.md, including their final LF.
const PREVIOUS_DEFAULTS = new Map([
  ["cloudflare-cf-cli", "99dcfb10a08d13150dc7c9afdbf1264332ae6feab4f98ed36ee17b82e90d83a1"],
  ["portless-local-dev", "62e5af1a9120a13b548db466c9128dbf04a54622a8d92b125218860bef2efa5b"],
  ["pr-workflow-efficiency", "455c990d324199fb48733fa728f6a373a4950ee7da8c6cc1ea1d9cc624f2f4bf"],
  ["secret-scanning", "9ef8d0b0f70bd968e431b4828ad636fadbff2b5b82eb832d17f591c2000991cf"],
  ["vitest-test-script", "e629f6c61e96092ef4db9814746e3a93ff55d9403bec9859be897c45bcc89247"],
]);

export async function isLegacyDefault(practice: CatalogPractice): Promise<boolean> {
  const expected = PREVIOUS_DEFAULTS.get(practice.id);

  if (!expected || practice.folder !== practice.id || Object.keys(practice.files).length > 0) {
    return false;
  }

  const source = JSON.stringify([practice.yaml, practice.instructions]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));

  return (
    Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("") ===
    expected
  );
}
