// eslint-disable-next-line import/no-extraneous-dependencies
import { defineConfig, devices } from '@playwright/test';

/** Autoplay is allowed, as for a viewer who has used the site before. */
const browsers = {
  chromium: {
    ...devices['Desktop Chrome'],
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
  },
  firefox: { ...devices['Desktop Firefox'], launchOptions: { firefoxUserPrefs: { 'media.autoplay.default': 0 } } },
  webkit: devices['Desktop Safari'],
};

// E2E_BROWSER=firefox or webkit runs the suite there; install it first with `pnpm playwright install <browser>`.
const name = (process.env.E2E_BROWSER || 'chromium') as keyof typeof browsers;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 4 : undefined,
  reporter: [['html'], ['list']],
  // Hard cap per test so a hung network call never blocks the suite indefinitely.
  timeout: 90_000,
  // Hard cap for the entire suite run; Playwright will exit with a non-zero
  // code once this is reached, preventing the process from hanging forever.
  globalTimeout: process.env.CI ? 20 * 60_000 : 0,

  use: {
    // Serve from repo root so importmap paths (./packages/*/dist/) resolve correctly.
    baseURL: 'http://localhost:4173',
    trace: 'on-first-retry',
  },

  projects: [{ name, use: browsers[name] }],

  webServer: {
    // Serve the entire repo root as static files; no bundling step needed.
    command: 'node_modules/.bin/serve . --listen 4173 --no-clipboard',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
