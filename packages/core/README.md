# @typesugar/core

> 📖 **Full documentation:** [Macro Context API reference](https://typesugar.org/reference/macro-context). The microsite is the canonical reference; this README is a quickstart.

> Foundation types, registry, and context for the typesugar macro system.

## Overview

`@typesugar/core` is the foundational package of the typesugar ecosystem. It defines the interfaces that all macros implement, the global registry where macros are registered, and the `MacroContext` that provides type checker access during macro expansion.

**You need this package if you're writing custom macros.** If you're just using typesugar macros, import from `typesugar` instead.

## Installation

```bash
npm install @typesugar/core
# or
pnpm add @typesugar/core
```

## Runtime Safety Primitives

In addition to macro infrastructure, `@typesugar/core` provides fundamental runtime safety utilities:

```typescript
import { invariant, unreachable, debugOnly } from "@typesugar/core";

// Assert invariants (always checked: no production stripping yet)
function divide(a: number, b: number): number {
  invariant(b !== 0, "Division by zero");
  return a / b;
}

// Mark unreachable code paths (for exhaustiveness checking)
type Shape = { kind: "circle" } | { kind: "square" };
function area(shape: Shape): number {
  switch (shape.kind) {
    case "circle":
      return Math.PI;
    case "square":
      return 1;
    default:
      unreachable(shape); // Type error if Shape is extended
  }
}

// Debug-only code. NOTE: not stripped yet, so it runs in every build
debugOnly(() => {
  console.log("Internal state:", state);
  validateDeepInvariants(state);
});
```

> `invariant` and `debugOnly` are not removed from production builds yet:
> there is no production flag yet. Keep expensive work out of them until it lands.

## Macro Types

typesugar supports six kinds of macros:

| Kind                | Interface                | Trigger         | Example                        |
| ------------------- | ------------------------ | --------------- | ------------------------------ |
| **Expression**      | `ExpressionMacro`        | Function call   | `comptime(() => 1 + 1)`        |
| **Attribute**       | `AttributeMacro`         | JSDoc tag       | `/** @typeclass */`            |
| **Derive**          | `DeriveMacro`            | JSDoc tag       | `/** @derive(Eq, Clone) */`    |
| **Tagged Template** | `TaggedTemplateMacroDef` | Tagged template | `` sql`SELECT * FROM users` `` |
| **Type**            | `TypeMacro`              | Type reference  | `type X = Add<1, 2>`           |
| **Labeled Block**   | `LabeledBlockMacro`      | Labeled block   | `seq: { x << expr }`           |

## Defining a Custom Macro

### Expression Macro

```typescript
import { defineExpressionMacro, globalRegistry } from "@typesugar/core";

const myMacro = defineExpressionMacro({
  name: "myMacro",
  module: "@my-org/my-macros",
  mustExpand: true,
  description: "Doubles a numeric literal at compile time",
  expand(ctx, callExpr, args) {
    const arg = args[0];
    const type = ctx.typeChecker.getTypeAtLocation(arg);
    if (type.isNumberLiteral()) {
      return ctx.factory.createNumericLiteral(type.value * 2);
    }
    ctx.reportError(arg, "myMacro expects a numeric literal");
    return callExpr;
  },
});

globalRegistry.register(myMacro);
```

### Tagged Template Macro

```typescript
import { defineTaggedTemplateMacro, globalRegistry } from "@typesugar/core";

const greetMacro = defineTaggedTemplateMacro({
  name: "greet",
  module: "@my-org/my-macros",
  mustExpand: true,
  description: "Validates greeting templates at compile time",
  expand(ctx, node) {
    // node is the whole tagged template; node.template holds the text and substitutions.
    // Validate it at compile time and emit optimized code.
    return ctx.factory.createStringLiteral("Hello, World!");
  },
});

globalRegistry.register(greetMacro);
```

## MacroContext

The `MacroContext` is passed to every macro's `expand()` function. It provides:

```typescript
interface MacroContext {
  /** TypeScript's type checker — full type information access */
  typeChecker: ts.TypeChecker;

  /** AST node factory for creating new nodes */
  factory: ts.NodeFactory;

  /** The source file being transformed */
  sourceFile: ts.SourceFile;

  /** Report an error at a specific node */
  reportError(node: ts.Node, message: string): void;

  /** Report a warning */
  reportWarning(node: ts.Node, message: string): void;

  /** Generate a unique, hygienic identifier */
  generateUniqueName(prefix: string): ts.Identifier;

  /** Import `symbol` from `from` in the file being transformed, returning its local name */
  ensureImport(symbol: string, from: string): ts.Identifier;
}
```

This is a subset; see the [Macro Context API reference](https://typesugar.org/reference/macro-context)
for the full interface.

## Registry

The `globalRegistry` is a singleton that holds all registered macros:

```typescript
import { globalRegistry } from "@typesugar/core";

// Register a macro (defining one with define*Macro does not register it)
globalRegistry.register(myMacro);

// Look up by kind and name
const expr = globalRegistry.getExpression("myMacro");
const tag = globalRegistry.getTaggedTemplate("greet");
// also getAttribute, getDerive, getType, getLabeledBlock

// Look up by module + export name (import-scoped macros)
const scoped = globalRegistry.getByModuleExport("@my-org/my-macros", "myMacro");
```

Macro names are unique per kind: registering a different macro under a name that is
already taken throws.

## API Reference

### Types

- `MacroKind` — `"expression" | "attribute" | "derive" | "tagged-template" | "type" | "labeled-block"`
- `MacroDefinition` — Union of all macro definition types
- `ExpressionMacro` — Expression macro definition
- `AttributeMacro` — Attribute (JSDoc tag or decorator) macro definition
- `DeriveMacro` — Derive macro definition
- `TaggedTemplateMacroDef` — Tagged template macro definition
- `TypeMacro` — Type-level macro definition
- `LabeledBlockMacro` — Labeled block macro definition
- `DeriveTypeInfo` — Type information passed to derive macros
- `DeriveFieldInfo` — Field information within `DeriveTypeInfo`
- `ComptimeValue` — Values representable at compile time

### Functions

- `defineExpressionMacro(def)` — Create an expression macro definition
- `defineAttributeMacro(def)` — Create an attribute macro definition
- `defineDeriveMacro(def)` — Create a derive macro definition
- `defineTaggedTemplateMacro(def)` — Create a tagged template macro definition
- `defineTypeMacro(def)` — Create a type macro definition
- `defineLabeledBlockMacro(def)` — Create a labeled block macro definition

### Singletons

- `globalRegistry` — The global `MacroRegistry` instance

## License

MIT
