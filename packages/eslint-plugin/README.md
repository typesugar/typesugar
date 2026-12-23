# @typesugar/eslint-plugin

> 📖 **Full documentation:** [Package reference](https://typesugar.org/reference/packages). The microsite is the canonical reference; this README is a quickstart.

ESLint reads your source before typesugar expands it. On macro code it stops at decorators it
doesn't allow, reports labels and names that only a macro uses, and with `--fix` deletes them.
This plugin prevents that.

| Source                                             | ESLint alone                                                                       | With this plugin |
| -------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------- |
| `@derive(Eq) interface Point {}`                   | "Decorators are not valid here"; the file isn't linted                             | linted           |
| `requires: { amount <= limit; }`                   | unused label and unused expression; `--fix` deletes the label, and so the contract | clean            |
| `match: switch (s) {}`                             | unused label; `--fix` turns it into a plain `switch`                               | clean            |
| `/** @derive(Pretty) */` with an imported `Pretty` | unused import                                                                      | clean            |
| `n.clamp(0, 10)` with an imported `clamp`          | unused import                                                                      | clean            |

The TypeScript language service plugin doesn't help here: ESLint parses files itself.

## Installation

```bash
npm install --save-dev eslint typescript-eslint @typesugar/eslint-plugin
```

typescript-eslint needs TypeScript 6 in the project: npm refuses to install it next to 7.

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

The plugin's configs set no parser. Without
typescript-eslint, ESLint stops at the first type annotation.

## Configurations

### `recommended`

Lints your code as you wrote it, without expanding macros. It handles `.ts`, `.tsx`, `.mts` and
`.cts` files, and turns off `no-unused-labels` and `no-labels`.

- **Decorators** on an interface, function, type alias, variable, enum or namespace are commented
  out before parsing.
- **Contract, `let:`/`yield:` and `match:` blocks** are linted. Reports that misread them (an unused
  expression in `requires:`, a constant condition in a guarded `case`) are hidden.
- **Unused names** are not reported when a macro uses them: names in those decorators and in
  `@derive` and `@impl` comments, `@extension` imports, imports called as a method, and every import from typesugar's
  own packages.
- **`F<A>` type parameters** are rewritten so that type-aware rules see a type.

Names are matched by their text, so an unused `map` import goes unreported in a file that calls
`xs.map(f)`. The other way round, an import that only the type checker can tie to its use is
still reported: an instance behind `p.show()`, or a function in an `import * as` namespace called
as `p.dist(q)`. For that reason `--fix` and editor suggestions never remove an import, or turn one
into `import type`, while this preset is on.

ESLint can't parse a block used as a value, `const r = let: { … }`, and reports a parsing error.
Use `full` for those files, or exclude them.

### `full`

Expands the macros and lints the result, for `.ts` and `.tsx` files.

```javascript
import tseslint from "typescript-eslint";
import typesugarPlugin from "@typesugar/eslint-plugin";

export default [...tseslint.configs.recommended, typesugarPlugin.configs.full];
```

It parses `const r = let: { … }`, but it also reports problems in generated code: each `@derive` gives
a `no-namespace` error under typescript-eslint's recommended rules. It is slower, and uses the
`tsconfig.json` at or above the directory ESLint runs in. Without one, nothing is expanded.

### Autofix (`eslint --fix`)

ESLint computes fixes on the transformed text but applies them to your original file. The plugin
maps every fix back and keeps it only when it can prove the fix edits identical text in the
original: every line the fix touches must be unchanged by the transform. Fixes on lines the
transform changed (a commented-out decorator, an HKT rewrite or, in full mode, macro-expanded code
and lines the TypeScript printer reformatted) are dropped. The problem is
still reported; it is just not auto-fixed.

## API

### `clearTransformCache()`

Clears the `full` processor's cache. Useful in watch mode when you need to force re-transformation.

```javascript
import { clearTransformCache } from "@typesugar/eslint-plugin";

clearTransformCache();
```

## License

MIT
