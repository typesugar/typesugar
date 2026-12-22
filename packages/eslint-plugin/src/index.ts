/**
 * @typesugar/eslint-plugin
 *
 * ESLint plugin that runs the typesugar macro transformer before linting.
 * This allows ESLint to see the expanded code, eliminating false positives
 * from macro syntax like undefined identifiers in @derive(Eq, Clone).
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
 * For full macro expansion (slower but more accurate):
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
    // Lightweight processor (pattern-based, fast)
    typesugar: lightweightProcessor,
    // Full processor (actual transformer, slower but accurate)
    "typesugar-full": fullProcessor,
  },

  configs: {},

  rules: {},
};

/**
 * The files the processors handle. ESLint ignores TypeScript files unless some
 * config object selects them.
 */
const TYPESCRIPT_FILES = ["**/*.ts", "**/*.tsx"];

/**
 * A macro label (`requires:`, `let:`, `match:`) is unused to ESLint, and
 * `no-unused-labels --fix` deletes it, which deletes the macro. The full
 * processor needs this too: a file it can't expand keeps its labels.
 */
const LABEL_RULES: Linter.RulesRecord = {
  "no-unused-labels": "off",
  "no-labels": "off",
};

// Flat config presets - Lightweight (fast, pattern-based)
const recommendedConfig: Linter.Config = {
  name: "@typesugar/recommended",
  files: TYPESCRIPT_FILES,
  plugins: {
    "@typesugar": plugin,
  },
  // Process all .ts/.tsx files through the lightweight typesugar processor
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
  files: TYPESCRIPT_FILES,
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
