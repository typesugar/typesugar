import { defineConfig } from "vitest/config";
import typesugar from "unplugin-typesugar/vite";

export default defineConfig({
  // The sources are built with the transformer, so test them with it too. The
  // tests themselves are not expanded, as in the root config: they call the
  // transformer programmatically, or exercise the runtime stubs on purpose.
  plugins: [typesugar({ exclude: ["**/tests/**"] })],
  test: {
    name: "@typesugar/std",
    include: ["tests/**/*.test.ts"],
  },
});
