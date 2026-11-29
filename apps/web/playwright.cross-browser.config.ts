import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./test/visual",
  timeout: 45_000,
  fullyParallel: true,
  retries: 1,
  workers: 6,
  use: {
    baseURL: "http://127.0.0.1:8310",
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  },
  projects: [
    { name: "firefox", use: { browserName: "firefox" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: {
    command: "node test/visual/static-server.mjs",
    port: 8310,
    reuseExistingServer: false,
  },
});
