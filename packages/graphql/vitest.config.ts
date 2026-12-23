import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@typesugar/graphql",
    globals: true,
    environment: "node",
    // Each test builds real programs.
    testTimeout: 60_000,
  },
});
