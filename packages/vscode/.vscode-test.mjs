import { defineConfig } from "@vscode/test-cli";

export default defineConfig({
  files: "out/test/integration/**/*.test.js",
  version: "stable",
  workspaceFolder: "./test-fixtures/sample-project",
  extensionDevelopmentPath: ".",
  mocha: {
    ui: "tdd",
    timeout: 60000,
    // Without these, a glob that matches nothing and a test that skips itself both pass.
    failZero: true,
    forbidPending: true,
  },
});
