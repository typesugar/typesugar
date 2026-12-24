import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@typesugar/schema-provider",
    globals: true,
    environment: "node",
  },
});
