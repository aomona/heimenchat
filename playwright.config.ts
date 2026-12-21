import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "e2e",
  workers: 1,
  webServer: {
    command: "pnpm preview --port 4182",
    url: "http://localhost:4182",
  },
  use: { baseURL: "http://localhost:4182" },
});
