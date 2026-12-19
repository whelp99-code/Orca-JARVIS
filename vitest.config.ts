import { vitestCacheDir } from "./scripts/lib/backend-shard-plan.mjs";
import { configDefaults, defineConfig } from "vitest/config";

const gui = ["tests/integration/task33-driver.test.ts", "tests/integration/package-electron-real.test.ts"];
const profile = process.env.JARVIS_TEST_PROFILE ?? "backend";
const pattern = "*.{test,spec}.{ts,mts,cts,tsx,js,mjs,cjs,jsx}";
if (!["backend", "unit", "integration", "gui"].includes(profile)) throw new Error("TEST_PROFILE_INVALID");
const cacheDir = vitestCacheDir();

export default defineConfig({ ...(cacheDir ? { cacheDir } : {}), test: {
  fileParallelism: false,
  // Dozens of tests spawn the compiled CLI, tsc or git and take 2-5s on a busy host, so the 5s default fails at random.
  testTimeout: 30_000,
  setupFiles: ["tests/provider-storage-cleanup.setup.ts"],
  include: profile === "gui" ? gui : [profile === "backend" ? `tests/**/${pattern}` : `tests/${profile}/**/${pattern}`],
  exclude: [...configDefaults.exclude, "dashboard/**", "e2e/**", ".omo/**", ".runtime-tmp/**", ".chatgpt2codex/**",
    ...(profile === "gui" ? [] : gui)],
} });
