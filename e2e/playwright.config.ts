import { defineConfig } from "@playwright/test";
import { getE2EConfig, resolveChromiumExecutablePath } from "./src/config";

const config = getE2EConfig();
const executablePath = resolveChromiumExecutablePath();

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ["list"],
    ["html", { open: "never" }],
  ],
  use: {
    baseURL: config.baseUrl,
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [
    {
      name: "chromium",
      use: {
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
});
