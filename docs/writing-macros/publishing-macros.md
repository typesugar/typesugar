# Publishing Macros

This guide covers packaging and distributing typesugar macros. For the full background
(runtime vs. macro entries, `.d.ts` metadata, zero-cost runtime libraries), see
[Authoring & Shipping a typesugar Library](../guides/authoring-libraries.md).

## Package Structure

A macro package has two entries:

- `.` (the runtime entry): the placeholders users import. It must not import
  `typescript` or `@typesugar/core`, or they end up in the app bundle.
- `./macros` (the macro entry): the definitions and their `globalRegistry.register(...)`
  calls. Only the transformer loads it, at build time.

```
my-macro-package/
  package.json
  tsconfig.json
  tsup.config.ts
  src/
    index.ts          # Runtime entry: placeholders
    macros.ts         # Macro entry: definitions + registration
  tests/
    my-macro.test.ts
  dist/
    index.js / index.cjs / index.d.ts
    macros.js / macros.cjs / macros.d.ts
```

## Package Configuration

### package.json

```json
{
  "name": "my-macro-package",
  "version": "1.0.0",
  "description": "My custom typesugar macros",
  "type": "module",
  "main": "./dist/index.cjs",
  "module": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js",
      "require": "./dist/index.cjs"
    },
    "./macros": {
      "types": "./dist/macros.d.ts",
      "import": "./dist/macros.js",
      "require": "./dist/macros.cjs"
    }
  },
  "typesugar": {
    "macros": "./macros"
  },
  "files": ["dist"],
  "scripts": {
    "build": "tsup",
    "test": "vitest run",
    "prepublishOnly": "npm run build && npm test"
  },
  "keywords": ["typesugar", "macro", "typescript"],
  "peerDependencies": {
    "@typesugar/core": ">=0.4.0",
    "typescript": "*"
  },
  "peerDependenciesMeta": {
    "typescript": { "optional": true }
  },
  "devDependencies": {
    "@typesugar/core": "^0.6.0",
    "@typesugar/testing": "^0.4.0",
    "@typesugar/transformer": "^0.6.0",
    "tsup": "^8.0.0",
    "typescript": "^6.0.0",
    "vitest": "^2.0.0"
  }
}
```

The `typesugar.macros` field is what makes the transformer load your `./macros` entry.
See [Getting Discovered](#getting-discovered).

### Your macros' TypeScript

A user's project can be on TypeScript 7, which has no compiler API for macros. So typesugar gives
your macros its own TypeScript 6: `import * as ts from "typescript"` in the macros entry, and in the
files it loads, finds that one.

- **Keep the peer dependency optional, and any version (`"*"`).** Whatever the range leaves out, npm
  refuses to install next to your package: 7 for `<7.0.0`, and 5.9 for `>=6.0.0`. The peer is for the places where macros still load the project's
  TypeScript: Node.js before 22.15, and typesugar's VS Code extension.
- **Use only the public methods of the type checker.** With [`checker: "project"`](../reference/config.md#checker),
  `ctx.typeChecker` asks the project's TypeScript 7.1. It has the methods, types, symbols and signatures of TypeScript 6's
  checker, but an undocumented member of one, or a method 7.1 doesn't have, is the error [TS9706](../errors/TS9706.md).
- **Bundle any library that loads `typescript`,** such as a code printer. It isn't a macro package,
  so it would find the project's.

### tsconfig.json

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "ignoreDeprecations": "6.0"
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist", "tests"]
}
```

`ignoreDeprecations` is for tsup: it sets `baseUrl` when it writes declarations, which
TypeScript 6 otherwise rejects with TS5101.

### tsup.config.ts

```typescript
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/macros.ts"],
  format: ["cjs", "esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  external: ["@typesugar/core", "typescript"],
});
```

Build both formats. The transformer loads the macro entry with `require()`, so the
`require` condition of `./macros` must work.

This config doesn't expand macros: the macro entry defines them and the runtime entry
holds placeholders. If your runtime entry also _uses_ macros (a `/** @typeclass */`, a
`@derive`), wrap the config in `withTypesugar()` from `typesugar/tsup`, so the JavaScript
and the `.d.ts` files are expanded ([With tsup](../getting-started/environments/esbuild.md#with-tsup)).

## Source Structure

### src/index.ts

```typescript
// The runtime entry: placeholders only. No typescript, no @typesugar/core.

export interface MyMacroOptions {
  verbose?: boolean;
}

export function myMacro(value: number, options?: MyMacroOptions): number {
  throw new Error(
    "myMacro() should be compiled away. Make sure the typesugar transformer is configured."
  );
}
```

### src/macros.ts

```typescript
// The macro entry: loaded by the transformer at build time.
import { defineExpressionMacro, globalRegistry } from "@typesugar/core";
import * as ts from "typescript";

export const myMacro = defineExpressionMacro({
  name: "myMacro",
  module: "my-macro-package", // only expand myMacro() imported from this package
  mustExpand: true,
  expand(ctx, callExpr, args) {
    const arg = args[0];
    if (!arg) {
      ctx.reportError(callExpr, "myMacro() requires an argument");
      return callExpr;
    }
    // value + value
    return ctx.factory.createBinaryExpression(
      ctx.factory.createParenthesizedExpression(arg),
      ts.SyntaxKind.PlusToken,
      ctx.factory.createParenthesizedExpression(arg)
    );
  },
});

globalRegistry.register(myMacro);
```

Set `module` to your package name. A user who imports `myMacro` from
`"my-macro-package"` (or from a barrel that re-exports it) gets the expansion; an
unrelated function that happens to be called `myMacro` is left alone.

## Getting Discovered

The transformer only `require()`s a package's macro entry if that package's own
`package.json` declares it:

```json
{ "typesugar": { "macros": "./macros" } }
```

`"./macros"` resolves through your own `exports` map, to `my-macro-package/macros`. There
is no other way for a published package to get its macros loaded: no list to be added to,
no naming convention, and no transformer option that names macro modules. The transformer
finds your package when a file it compiles imports it, so the user's
`import { myMacro } from "my-macro-package"` is what triggers loading.

What happens next depends on your package's name:

- **`@typesugar/*` packages** (and the `typesugar` umbrella package) are trusted and load
  automatically. This scope is reserved for typesugar's own packages.
- **Any other name** must be approved by the consumer. The first build that sees your
  package fails with:

  ```
  The following package(s) declare a "typesugar.macros" entry but are not @typesugar/*-scoped and have not been approved:
    - my-macro-package

  Run `typesugar approve-macros` to review and approve them.
  ```

  Running `typesugar approve-macros` lists the new packages, asks for confirmation and
  records them in the consumer's `typesugar.config.ts`:

  ```typescript
  import { defineConfig } from "@typesugar/core";

  export default defineConfig({
    security: {
      allowedMacroPackages: ["my-macro-package"], // exact names, or "@scope/*"
    },
  });
  ```

  The file is committed, so later builds (local or CI) don't ask again. This is
  deliberate: compiling code that imports your package runs your package's code at build
  time. See [Security](../SECURITY.md).

Say this in your README, so consumers aren't surprised by the first failed build.

The same mechanism works for macros inside your own repository: put them in a workspace
package with a `typesugar.macros` field, depend on it from the app, and approve it once.

An import by relative path counts too: when `import { myMacro } from "../src/index.js"`
(your package's own examples or tests) or `"../my-macro-package/src/index.js"` lands in a
package whose `package.json` declares `typesugar.macros`, that package's macro entry is
loaded. A package reached by a relative path outside `node_modules` is project code: it
loads with no approval and no warning, whatever its `package.json` calls itself (see
[Security](../SECURITY.md#what-typesugar-trusts)). It is loaded by its real path, not under
its name, so it never stands in for a dependency of the same name. A relative path _into_
`node_modules` counts as a bare import of the package it names there, and is approved (or
not) by that name.

Which package a bare import names is decided as Node decides it, from the importing file, so
a pnpm workspace package's own `node_modules` is used for its files.

A project can have two versions of your package, for example where another macro package depends
on an older one. Then each file runs the macros of the version that it imports, also through a
package that re-exports them. A version is known by the `typesugar.macros` field of its
`package.json`. Two copies with one version number count as one, as they do for
TypeScript. A JSDoc tag runs the version that the loader finds for the file,
whichever package its name is imported from. If a version's macros weren't loaded, its functions
are ordinary calls in the files that import them. The macros of `@typesugar/macros`, which come
with `typesugar` itself, are always those of the transformer: [TS9708](../errors/TS9708.md).

The entry is the built one (`./macros` through your `exports` map), so build the package
first; in a file inside the package itself a missing build is silent (it is the package's
own build), anywhere else it is a warning.

## Documentation

### README.md

````markdown
# my-macro-package

Custom typesugar macros for X.

## Installation

```bash
npm install my-macro-package
npx typesugar approve-macros   # once: allow this package's macros to run at build time
```

## Requirements

Requires the typesugar transformer to be configured (for example `unplugin-typesugar`).

## Usage

```typescript
import "typesugar/required"; // a build without the transformer fails here
import { myMacro } from "my-macro-package";

const result = myMacro(21); // Compiles to: (21) + (21)
```

## API

### myMacro(value)

Doubles the value at compile time.

**Parameters:**

- `value` - Any numeric expression

**Returns:** The doubled value

**Example:**

```typescript
myMacro(5); // → (5) + (5)
myMacro(x); // → (x) + (x)
```

## Requirements

- TypeScript 6 or 7
- @typesugar/core and the typesugar transformer
````

## Testing Before Publish

```bash
# Build
npm run build

# Test
npm test

# Check package contents
npm pack --dry-run

# Local install test
npm link
cd /path/to/test/project
npm link my-macro-package
npx typesugar approve-macros
```

In the test project, check that a call actually expands. If a build leaves `myMacro(21)`
in the output and the placeholder throws at runtime, the macro entry was not loaded: check
the `typesugar.macros` field and the `./macros` export.

## Publishing

### First Time

```bash
npm login
npm publish
```

### Updates

```bash
# Patch version (1.0.0 -> 1.0.1)
npm version patch

# Minor version (1.0.0 -> 1.1.0)
npm version minor

# Major version (1.0.0 -> 2.0.0)
npm version major

# Publish
npm publish
```

### Scoped Package

```json
{
  "name": "@myorg/my-macro-package",
  "publishConfig": {
    "access": "public"
  }
}
```

Consumers can approve every package in your scope at once with `"@myorg/*"` in
`allowedMacroPackages`.

## Monorepo Setup

For packages within a larger monorepo:

```json
{
  "dependencies": {
    "@typesugar/core": "workspace:*"
  }
}
```

Use `workspace:*` for internal dependencies, `^x.y.z` for external.

## Versioning

Follow semver:

- **Patch**: Bug fixes, no API changes
- **Minor**: New features, backward compatible
- **Major**: Breaking changes

Breaking changes for macros:

- Changing expansion output format
- Removing macro functions
- Changing required arguments
- Changing behavior significantly

## Common Mistakes

### 1. Missing Runtime Placeholder

Users get confusing errors if the macro doesn't expand:

```typescript
// Bad: No placeholder
export function myMacro() {}

// Good: Throws helpful error
export function myMacro() {
  throw new Error("myMacro() should be compiled away");
}
```

### 2. Macros in the Runtime Entry

```typescript
// Bad: src/index.ts re-exports from the file that registers the macros.
// Every app that imports a placeholder now bundles typescript and @typesugar/core.
export { myMacro } from "./macros.js";

// Good: placeholders live in src/index.ts; definitions live only in src/macros.ts.
export function myMacro(value: number): number {
  throw new Error("myMacro() should be compiled away");
}
```

### 3. Missing `typesugar.macros` Field

Without it, nothing loads your `./macros` entry, macro calls are left as they are, and the
placeholders throw at runtime.

### 4. Wrong Dependencies

```json
// Bad: a regular dependency (duplicate copies, version conflicts)
"dependencies": {
  "@typesugar/core": "^0.6.0"
}

// Good: peerDependency (the user's install provides it)
"peerDependencies": {
  "@typesugar/core": ">=0.4.0",
  "typescript": "*"
},
"peerDependenciesMeta": {
  "typescript": { "optional": true }
}
```

### 5. Missing Type Exports

```typescript
// Bad: Types not exported
interface Options {}

// Good: Export types
export interface Options {}
```

### 6. No Documentation

Always document:

- Installation, including the one-time `typesugar approve-macros`
- Requirements
- Usage examples
- API reference

## Examples in the Wild

Look at typesugar's own packages for reference:

- `@typesugar/strings` (a small macro package with separate `.` and `./macros` entries)
- `@typesugar/sql`
- `@typesugar/macros` (comptime, derive, operators, etc.)

## Checklist

Before publishing:

- [ ] All tests pass, including ones that run the expanded code
- [ ] `./macros` entry exists, with a `require` build
- [ ] `"typesugar": { "macros": "./macros" }` is in package.json
- [ ] The `.` entry doesn't import `typescript` or `@typesugar/core`
- [ ] Each macro sets `module` to the package name
- [ ] README.md is complete, and mentions `typesugar approve-macros`
- [ ] Types are exported
- [ ] Runtime placeholder throws helpful error, and its macro says `mustExpand: true`
- [ ] Peer dependencies are correct
- [ ] `files` in package.json includes necessary files
- [ ] Version number is updated
- [ ] CHANGELOG is updated (if applicable)
