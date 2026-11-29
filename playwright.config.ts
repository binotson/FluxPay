import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests against the production build (`npm run build` first).
 *
 *   npm run test:e2e
 *
 * The server runs with APP_ENV=test and no integration credentials. The
 * public pages, theming, responsive layout and route protection are
 * covered. Signed-in flows need the Firebase Auth emulator (see TESTING.md).
 */
const PORT = Number(process.env.E2E_PORT ?? 3100);
const baseURL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "node .next/standalone/server.js",
    url: `${baseURL}/api/v1/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      PORT: String(PORT),
      HOSTNAME: "127.0.0.1",
      APP_ENV: "test",
      APP_URL: baseURL,
      LOG_LEVEL: "warn",
      // Public pages never query the database; readiness is not part of these tests.
      DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgresql://e2e:e2e@127.0.0.1:1/fluxpay_e2e_unused",
      HASH_SECRET: "e2e-only-hash-secret-0123456789abcdef",
    },
  },
});
