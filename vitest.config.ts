import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte()],
  // Client build of svelte, so component tests can mount() (jsdom).
  resolve: { conditions: ["browser"] },
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
    // NFR-TEST-02: arm the guard that turns a real reflect spawn into a failure.
    setupFiles: ["tests/support/no-real-spawn.ts"],
  },
});
