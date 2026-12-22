# @typesugar/transformer-core

> 📖 **Full documentation:** [Architecture](https://typesugar.org/architecture). The microsite is the canonical reference; this README is a quickstart.

The macro transformation itself: one file in, plain TypeScript out. It runs in Node and, with shims for four Node modules, in a browser.

## Overview

`@typesugar/transformer` runs this package over whole projects, and adds file caching, macro package loading, the `typesugar` CLI, the Node loader and the editor plugin. Use this package directly to transform code held in memory, as the playground and macro tests do.

```
@typesugar/transformer-core    ← Transforms one file (this package)
          ↑
@typesugar/transformer         ← Node.js pipeline (CLI, loader, caching)
@typesugar/playground          ← Browser bundle (interactive playground)
```

## Installation

```bash
pnpm add @typesugar/transformer-core
```

## Usage

### Basic Usage

```typescript
import { transformCode } from "@typesugar/transformer-core";
import "@typesugar/macros"; // Register built-in macros

const result = transformCode(`
  import { staticAssert } from "@typesugar/macros";
  staticAssert(1 + 1 === 2);
`);

console.log(result.code); // "// staticAssert(1 + 1 === 2) ✓" — the call compiles away
console.log(result.changed); // true if any macros were expanded
console.log(result.diagnostics); // Any errors or warnings
```

A condition that is false at compile time is reported as an error diagnostic
(`[TS9217] Static assertion failed: ...`).

### With Options

```typescript
const result = transformCode(code, {
  fileName: "my-file.ts", // For diagnostics and source maps
  verbose: true, // Log macro expansions
  trackExpansions: true, // Include expansion records in result
  compilerOptions: {
    // Custom TypeScript options
    strict: true,
  },
});
```

### With your own program

Without `program`, `transformCode` sees one file: imports don't resolve and the standard library's types are missing. Rewrites that depend on types (extension methods, typeclass instances, operators) need a program that contains the file:

```typescript
import * as ts from "typescript";
import { transformCode } from "@typesugar/transformer-core";
import "@typesugar/macros";

const fileName = "/project/src/main.ts";
const options: ts.CompilerOptions = {
  strict: true,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
};
// `true` sets parent nodes, which macros need.
const program = ts.createProgram([fileName], options, ts.createCompilerHost(options, true));

const result = transformCode(program.getSourceFile(fileName)!.text, { program, fileName });
```

## API

### `transformCode(code, options?)`

Expand the macros in one file.

**Parameters:**

- `code: string` — Source code to transform
- `options?: TransformCodeOptions`:

| Option            | Default                          | Meaning                                                                                                      |
| ----------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `fileName`        | `input.ts` (`input.tsx` for JSX) | Name in diagnostics and source maps. A `.js` or `.jsx` name also needs `compilerOptions: { allowJs: true }`. |
| `program`         | a one-file program               | A program that contains `fileName` with the same text as `code`                                              |
| `compilerHost`    | an in-memory host                | Host for the one-file program; ignored with `program`                                                        |
| `compilerOptions` | permissive, ESM, `strict` off    | Options for the one-file program; ignored with `program`                                                     |
| `trackExpansions` | `false`                          | Return `expansions`                                                                                          |
| `strictOutput`    | `false`                          | Type-check the output and report errors as warnings                                                          |
| `verbose`         | `false`                          | Log each expansion to the console                                                                            |

**Returns:** `TransformCodeResult`

```typescript
interface TransformCodeResult {
  original: string; // Original source code
  code: string; // Transformed code
  sourceMap: RawSourceMap | null; // Source map for debugging
  mapper: PositionMapper; // Map positions between original/transformed
  changed: boolean; // Whether any macros were expanded
  diagnostics: TransformDiagnostic[]; // Errors and warnings
  expansions?: ExpansionRecord[]; // If trackExpansions enabled
}
```

### Position mapping

`result.mapper` converts offsets between the original and the transformed text. The functions behind it are exported for callers that hold a source map of their own:

- `createPositionMapper` and `createPositionMapperCore`
- `composeSourceMaps`, `composeSourceMapChain`
- `decodeSourceMap`, `findOriginalPosition`, `findGeneratedPosition`

### The `typesugar/required` guard

- `isRequiredGuardModule(specifier)`: is this import the guard?
- `isCoveredByRequiredGuard`: does a file have the guard, or load a source file that has it?
- `REQUIRED_GUARD_MODULE`: `"typesugar/required"`

### Everything else

The remaining exports (`MacroTransformer`, `checkExpandedProgram`, the specialisation and JSDoc macro functions) are shared with `@typesugar/transformer` and change without notice.

## In a browser

This package and the ones it depends on import Node's `path`, `fs`, `crypto` and `vm`, so a browser bundle has to alias those to shims. The playground does this: see [its build configuration](https://github.com/typesugar/typesugar/blob/main/packages/playground/tsup.config.ts) and [its shims](https://github.com/typesugar/typesugar/tree/main/packages/playground/src/browser-shims).

## License

MIT
