import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// Run the e2e suite against the deployed Worker instead of the local preview.
export default defineConfig({
  ...base,
  webServer: undefined,
  use: { baseURL: "https://heimenchat.aomona.workers.dev" },
});
