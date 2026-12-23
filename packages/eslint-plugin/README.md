# @typesugar/eslint-plugin

> 📖 **Full documentation:** [Package reference](https://typesugar.org/reference/packages). The microsite is the canonical reference; this README is a quickstart.

ESLint plugin that runs the typesugar macro transformer before linting.

This allows ESLint to see the expanded code, eliminating false positives from macro syntax like undefined identifiers in `@derive(Eq, Clone)`.

## Installation

```bash
npm install --save-dev eslint typescript-eslint @typesugar/eslint-plugin
```

## Usage

### Flat Config (ESLint 9+)

The plugin is ESM-only and supports flat config only (ESLint 9 or later).

In your `eslint.config.mjs`:

```javascript
import tseslint from "typescript-eslint";
import typesugarPlugin from "@typesugar/eslint-plugin";

export default [
  ...tseslint.configs.recommended, // sets the TypeScript parser
  typesugarPlugin.configs.recommended,
  // ... your other configs
];
```

The plugin's configs apply to `.ts` and `.tsx` files and set no parser. Without
typescript-eslint, ESLint stops at the first type annotation.

### Full Transformation Mode

For more accurate linting with full macro expansion (slower):

```javascript
import tseslint from "typescript-eslint";
import { fullConfig } from "@typesugar/eslint-plugin";

export default [
  ...tseslint.configs.recommended,
  fullConfig,
  // ... your other configs
];
```

## Configurations

### `recommended`

Lightweight pattern-based processing. Fast but may miss some macro expansions.

- Processes all `.ts` and `.tsx` files
- Disables rules that conflict with macro syntax (`no-unused-labels`, `no-labels`)

### `full`

Uses the actual typesugar transformer for complete accuracy.

- Slower due to full TypeScript compilation
- Most accurate - sees exactly what TypeScript sees after transformation

### `strict`

Extends `recommended` with additional checks.

## How It Works

The plugin provides ESLint processors that transform your code before linting:

1. **Lightweight mode**: Pattern-based substitutions for common macro syntax
2. **Full mode**: Runs the complete typesugar transformer pipeline

This prevents false positives like:

- "Eq is not defined" from `@derive(Eq, Clone)`
- "Label 'requires' is unused" from contract blocks
- Type errors from un-expanded macro calls

The full processor lints the text ESLint passes in (including unsaved editor buffers and
stdin), not the file on disk.

### Autofix (`eslint --fix`)

ESLint computes fixes on the transformed text but applies them to your original file. The plugin
maps every fix back and keeps it only when it can prove the fix edits identical text in the
original: every line the fix touches must be unchanged by the transform. Fixes on lines the
transform changed (a macro decorator, a `requires:`/`ensures:` block, an HKT rewrite, macro-expanded
code, or, in full mode, a line the TypeScript printer reformatted) are dropped. The problem is
still reported; it is just not auto-fixed.

## API

### `clearTransformCache()`

Clears the transformation cache. Useful in watch mode when you need to force re-transformation.

```javascript
import { clearTransformCache } from "@typesugar/eslint-plugin";

clearTransformCache();
```

## License

MIT
