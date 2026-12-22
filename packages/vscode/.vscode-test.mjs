import { defineConfig } from "@vscode/test-cli";

export default defineConfig({
  files: "out/test/integration/**/*.test.js",
  version: "stable",
  workspaceFolder: "./test-fixtures/sample-project",
  extensionDevelopmentPath: ".",
  mocha: {
    ui: "tdd",
    timeout: 60000,
    // Without these, a run passes when a glob matches nothing, a test skips itself, or a
    // `.only` hides the rest.
    failZero: true,
    forbidPending: true,
    forbidOnly: true,
  },
});
