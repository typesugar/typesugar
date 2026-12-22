/**
 * @typesugar/eslint-plugin
 *
 * Lets ESLint parse and lint files with typesugar macros, without false
 * reports on macro syntax and without `--fix` deleting it.
 *
 * Usage in eslint.config.mjs:
 *
 *   import tseslint from "typescript-eslint";
 *   import typesugarPlugin from "@typesugar/eslint-plugin";
 *
 *   export default [
 *     ...tseslint.configs.recommended, // sets the TypeScript parser
 *     typesugarPlugin.configs.recommended,
 *     // ... your other configs
 *   ];
 *
 * To lint the expanded code instead (slower, and reports generated code):
 *
 *   import tseslint from "typescript-eslint";
 *   import { fullConfig } from "@typesugar/eslint-plugin";
 *
 *   export default [
 *     ...tseslint.configs.recommended,
 *     fullConfig,
 *     // ... your other configs
 *   ];
 */

import type { Linter, ESLint } from "eslint";
import { createProcessor } from "./processor.js";
import { createFullProcessor, clearTransformCache } from "./full-processor.js";
import { PLUGIN_VERSION } from "./version.js";

const lightweightProcessor = createProcessor();
const fullProcessor = createFullProcessor();

const plugin: ESLint.Plugin = {
  meta: {
    name: "@typesugar/eslint-plugin",
    version: PLUGIN_VERSION,
  },

  processors: {
    // Lightweight processor (no macro expansion, fast)
    typesugar: lightweightProcessor,
    // Full processor (actual transformer, slower but accurate)
    "typesugar-full": fullProcessor,
  },

  configs: {},

  rules: {},
};

// The files each processor handles. ESLint ignores TypeScript files unless some
// config object selects them.
const FULL_FILES = ["**/*.ts", "**/*.tsx"];
const LIGHTWEIGHT_FILES = [...FULL_FILES, "**/*.mts", "**/*.cts"];

/**
 * A macro label (`requires:`, `let:`, `match:`) is unused to ESLint, and
 * `no-unused-labels --fix` deletes it, which deletes the macro. The full
 * processor needs this too: a file it can't expand keeps its labels.
 */
const LABEL_RULES: Linter.RulesRecord = {
  "no-unused-labels": "off",
  "no-labels": "off",
};

// Lightweight: no type checker, no macro expansion
const recommendedConfig: Linter.Config = {
  name: "@typesugar/recommended",
  files: LIGHTWEIGHT_FILES,
  plugins: {
    "@typesugar": plugin,
  },
  processor: "@typesugar/typesugar",
  languageOptions: {
    parserOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
  },
  rules: LABEL_RULES,
};

// Full config - uses actual typesugar transformer (slower but accurate)
const fullConfig: Linter.Config = {
  name: "@typesugar/full",
  files: FULL_FILES,
  plugins: {
    "@typesugar": plugin,
  },
  processor: "@typesugar/typesugar-full",
  languageOptions: {
    parserOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
  },
  rules: LABEL_RULES,
};

// Strict config - enables additional checks
const strictConfig: Linter.Config = {
  ...recommendedConfig,
  name: "@typesugar/strict",
  rules: {
    ...recommendedConfig.rules,
  },
};

// Add configs to the plugin object
(plugin.configs as Record<string, Linter.Config>) = {
  recommended: recommendedConfig,
  full: fullConfig,
  strict: strictConfig,
};

export default plugin;

// Named exports for ESM
export { plugin, recommendedConfig, fullConfig, strictConfig, clearTransformCache };
export type { Linter, ESLint };
