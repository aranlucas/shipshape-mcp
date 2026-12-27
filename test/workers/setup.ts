import { beforeEach } from "vitest";
import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";

interface TestEnv extends Cloudflare.Env {
  TEST_MIGRATIONS: D1Migration[];
}

// SAFETY: vitest.config.ts passes the readD1Migrations result as the TEST_MIGRATIONS binding.
await applyD1Migrations(env.DB, (env as TestEnv).TEST_MIGRATIONS);

// Keep cleanup independent of a test's deliberate DB.prepare failure injection.
const prepare = env.DB.prepare.bind(env.DB);

const batch = env.DB.batch.bind(env.DB);

// Job state spans deliveries within a test, but must not leak into the next test.
beforeEach(async () => {
  await batch([
    prepare("DELETE FROM evaluation_jobs"),
    prepare("DELETE FROM evaluation_heads"),
    prepare("DELETE FROM evaluation_runs"),
  ]);
});
