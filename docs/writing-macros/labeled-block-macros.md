# Labeled Block Macros

Labeled block macros transform labeled statements like `myLabel: { ... }`.

## When to Use

- Create block-level DSLs
- Implement do-notation
- Build control flow abstractions
- Create scoped transformations

## Basic Structure

```typescript
import { defineLabeledBlockMacro, globalRegistry } from "@typesugar/core";
import * as ts from "typescript";

globalRegistry.register(
  defineLabeledBlockMacro({
    name: "myBlock", // the macro's name (what the activation marker names)
    label: "myLabel", // the label that triggers it; may be an array of aliases
    continuationLabels: ["then"], // optional: a following block it may consume
    expand(ctx, mainBlock, continuation) {
      // mainBlock: the whole `myLabel: { ... }` labeled statement
      // mainBlock.statement: its body, usually a ts.Block
      // continuation: the following `then: { ... }` labeled statement, or undefined

      // Return transformed statement(s)
      return mainBlock.statement;
    },
  })
);
```

`expand` receives at most one continuation. Labels must be valid identifiers that aren't
reserved words, so `try:`, `catch:` and `finally:` can't be used.

## Labels are imports (PEP-066 §6)

A label means your macro only in a file that imports it. Ship a **syntax module**
that exports each label, and point `syntaxModule` at it. A label's identity is
(the package of `syntaxModule`, the label's export name), so another package may
offer the same label without conflict: the two meet only in a file that imports
both.

```typescript
// my-pkg/src/syntax.ts — the syntax module
/**
 * @syntax-labels myBlock
 */
export const __my_pkg_syntax_labels = true;

/** `myLabel: { ... }`. The value only names the label for imports. */
export const myLabel = Object.freeze({ __typesugarLabel: "myLabel" });
```

```typescript
globalRegistry.register(
  defineLabeledBlockMacro({
    name: "myBlock",
    label: "myLabel",
    syntaxModule: "my-pkg/syntax", // required: where the labels are exported
    expand(ctx, mainBlock) {
      return mainBlock.statement; // ...
    },
  })
);
```

Users import the labels per file, all at once under their own names, or one by
name under a name they choose:

```typescript
import "my-pkg/syntax"; // myLabel: { ... }
import { myLabel as mine } from "my-pkg/syntax"; // mine: { ... }
```

- The `@syntax-labels` tag marks the module as a syntax module, which is what lets a
  side-effect import bring in all its labels. It must sit on a real exported
  declaration (not a bare `export {}`) so it survives `.d.ts` generation.
- A label that is a reserved word (`let`) is exported from a local binding:
  `const letLabel = ...; export { letLabel as let };`.
- Continuation labels (`yield:`) are not exported; they come with the main label.
- Labels are found through the checker, re-exports followed, so a package can
  re-export another's labels (`export { seq } from "@typesugar/std/syntax/do"`).
  Where the checker cannot resolve an import, an import whose specifier is exactly
  `syntaxModule` still works.
- Inside `expand`, `ctx.labelBinding(label)` says which macro and export a label
  means in the file being expanded. Use it instead of comparing label text, since
  the file may have renamed the label.

Without an import, the block is left alone and the user gets:

```
warning [TS9224] 'myLabel:' matches the myBlock macro, but this file does not import it
  = help: Add `import "my-pkg/syntax";` to bring its labels into this file, or import this one by name (`import { myLabel as ... } from "my-pkg/syntax";`) to give it another name.
```

The transformer removes label-only named imports from its output. If the syntax
module has nothing else to run, set `erasableSyntaxModule: true`: the side-effect
import is then removed from the output of every file the transformer changes, so the
label syntax costs no runtime import.

## Returning a value

`expand` returns statements, so the label works only as a statement. To let users write
`const r = myLabel: { ... }`, define `expandExpression` instead and return a `ts.Expression`:

```typescript
// sum: { a; b; }  →  a + b
globalRegistry.register(
  defineLabeledBlockMacro({
    name: "sum",
    label: "sum",
    syntaxModule: "my-pkg/syntax",
    expandExpression(ctx, mainBlock) {
      const terms = ts.isBlock(mainBlock.statement)
        ? mainBlock.statement.statements.filter(ts.isExpressionStatement).map((s) => s.expression)
        : [];
      if (terms.length === 0) {
        ctx.reportError(mainBlock, "sum: needs at least one expression");
        return undefined;
      }
      return terms.reduce((a, b) =>
        ctx.factory.createBinaryExpression(a, ts.SyntaxKind.PlusToken, b)
      );
    },
  })
);
```

The transformer puts the expression where the block was. The macro needs no code for positions:

| Position               | Written                          | Output                  |
| ---------------------- | -------------------------------- | ----------------------- |
| `const` / `let`        | `const r = sum: { a; b; }`       | `const r = a + b;`      |
| `return`               | `return sum: { a; b; }`          | `return a + b;`         |
| Arrow body             | `const f = () => sum: { a; b; }` | `() => a + b`           |
| `export default`       | `export default sum: { a; b; }`  | `export default a + b;` |
| Inside an expression   | `f(x(), 2 * sum: { a; b; })`     | `f(x(), 2 * (a + b))`   |
| A statement on its own | `sum: { a; b; }`                 | `a + b;` and TS9222     |

- On failure, report an error and return `undefined`. Throw only for bugs.
- With both `expand` and `expandExpression`, `expand` handles the block as a statement on its
  own and `expandExpression` handles it as a value.
- "Inside an expression" covers arguments, array elements, operands, property values,
  parentheses, template spans, JSX expressions and conditions. The order of evaluation is kept.
  A block there can't contain a `return`, `break`, `continue` or `yield` that leaves the block
  (TS9229): assign it to a `const` first.
- Where `name: {` is ordinary TypeScript, it stays that: a branch of a conditional, a `case`, an
  object key. Parentheses make it a block: `c ? (sum: { a; }) : d`. Default values of parameters
  and destructured names, and class property initializers, take a block only in parentheses too.
- While your macro runs, a block inside an expression sits in an arrow function that is gone from
  the output. To ask which function the block is in, call `enclosingFunction(node)` from
  `@typesugar/core`, which skips it.
- The rewrite happens before parsing, so `tsc` with ts-patch can't do it: use `typesugar build`
  or a bundler plugin.
- `expandExpression` is for labels on a block, not `statement: "switch"`.

### Labels on a `switch`

A macro applies to a label on a block by default. Set `statement: "switch"` for a
label on a `switch` instead, as std's `match: switch (x) { ... }` is:

```typescript
defineLabeledBlockMacro({
  name: "mySwitch",
  label: "mySwitch",
  statement: "switch", // mainBlock.statement is a ts.SwitchStatement
  syntaxModule: "my-pkg/syntax",
  erasableSyntaxModule: true,
  expand(ctx, mainBlock) {
    return mainBlock.statement; // ...
  },
});
```

A label on any other statement is an ordinary JavaScript label and never reaches the
macro, so `mySwitch: for (...)` is left alone.

The examples below all use a helper that returns the block body, or reports an error:

```typescript
import type { MacroContext } from "@typesugar/core";

/** The `{ ... }` of a labeled statement, or undefined if it isn't a block. */
function blockOf(ctx: MacroContext, labeled: ts.LabeledStatement): ts.Block | undefined {
  if (ts.isBlock(labeled.statement)) return labeled.statement;
  ctx.reportError(labeled, `${labeled.label.text}: must be followed by a block { ... }`);
  return undefined;
}
```

When a macro can't expand, it reports why and returns `mainBlock` unchanged, as the examples do.
The transformer then keeps the block and its continuation (`recover: { ... }`, `yield: ...`) in
the output as written, so the editor and `typesugar check` still report errors inside them.

## Tutorial: Creating `measure:`

A block that measures execution time:

```typescript
globalRegistry.register(
  defineLabeledBlockMacro({
    name: "measure",
    label: "measure",
    syntaxModule: "my-pkg/syntax",
    expand(ctx, mainBlock) {
      const block = blockOf(ctx, mainBlock);
      if (!block) return mainBlock;
      const f = ctx.factory;
      const start = ctx.generateUniqueName("start");
      const now = () =>
        f.createCallExpression(
          f.createPropertyAccessExpression(f.createIdentifier("performance"), "now"),
          undefined,
          []
        );

      // const start = performance.now();
      const startDecl = f.createVariableStatement(
        undefined,
        f.createVariableDeclarationList(
          [f.createVariableDeclaration(start, undefined, undefined, now())],
          ts.NodeFlags.Const
        )
      );
      // console.log(`Execution time: ${performance.now() - start}ms`);
      const report = f.createExpressionStatement(
        f.createCallExpression(
          f.createPropertyAccessExpression(f.createIdentifier("console"), "log"),
          undefined,
          [
            f.createTemplateExpression(f.createTemplateHead("Execution time: "), [
              f.createTemplateSpan(
                f.createBinaryExpression(now(), ts.SyntaxKind.MinusToken, start),
                f.createTemplateTail("ms")
              ),
            ]),
          ]
        )
      );
      return [startDecl, block, report];
    },
  })
);
```

Usage:

```typescript
import "my-pkg/syntax";

measure: {
  // Code to measure
  expensiveOperation();
}
```

Compiles to:

```typescript
const __typesugar_start_s0_0__ = performance.now();
{
  expensiveOperation();
}
console.log(`Execution time: ${performance.now() - __typesugar_start_s0_0__}ms`);
```

Returning `block` (the body) rather than `mainBlock` is what drops the `measure:` label.

## Multi-Block Macros

A macro can consume one following block, named in `continuationLabels`:

```typescript
globalRegistry.register(
  defineLabeledBlockMacro({
    name: "attempt",
    label: "attempt",
    continuationLabels: ["recover"],
    syntaxModule: "my-pkg/syntax",
    expand(ctx, mainBlock, continuation) {
      const body = blockOf(ctx, mainBlock);
      if (!body) return mainBlock;
      if (!continuation) {
        ctx.reportError(mainBlock, "attempt: needs a following recover: { ... } block");
        return mainBlock;
      }
      const handler = blockOf(ctx, continuation);
      if (!handler) return mainBlock;

      // try { body } catch (error) { handler }
      const f = ctx.factory;
      return f.createTryStatement(
        body,
        f.createCatchClause(f.createVariableDeclaration("error"), handler),
        undefined
      );
    },
  })
);
```

Usage:

```typescript
attempt: {
  riskyOperation();
}
recover: {
  console.log("failed:", (error as Error).message);
}

// Compiles to:
try {
  riskyOperation();
} catch (error) {
  console.log("failed:", (error as Error).message);
}
```

The `recover:` block uses `error`, which only exists after expansion, so the user's
editor reports it as undefined. Design block syntax so that each block type-checks on its
own where you can.

## Do-Notation Implementation

The `seq:`/`yield:` comprehensions in `@typesugar/std` are a labeled block macro
(`letYield`, continuation labels `yield`, `pure` and `return`).
Its source, in `packages/std/src/macros/let-yield.ts`, is a full worked example of parsing
bindings out of a block and building a `flatMap`/`map` chain. See the
[Do-Notation Guide](../guides/do-notation.md) for how it is used.

## Accessing Block Statements

Iterate over the statements in the block:

```typescript
globalRegistry.register(
  defineLabeledBlockMacro({
    name: "traced",
    label: "traced",
    syntaxModule: "my-pkg/syntax",
    expand(ctx, mainBlock) {
      const block = blockOf(ctx, mainBlock);
      if (!block) return mainBlock;
      const f = ctx.factory;
      // Before each statement, log its source text (sourceTextOf is from @typesugar/core).
      const statements = block.statements.flatMap((stmt) => [
        f.createExpressionStatement(
          f.createCallExpression(
            f.createPropertyAccessExpression(f.createIdentifier("console"), "log"),
            undefined,
            [f.createStringLiteral(`> ${sourceTextOf(stmt)}`)]
          )
        ),
        stmt,
      ]);
      return f.createBlock(statements, true);
    },
  })
);

// traced: { const a = 1; console.log(a + 1); }
// → { console.log("> const a = 1;"); const a = 1; console.log("> console.log(a + 1);"); console.log(a + 1); }
```

## Conditional Blocks

Handle an optional continuation:

```typescript
globalRegistry.register(
  defineLabeledBlockMacro({
    name: "when",
    label: "when",
    continuationLabels: ["otherwise"],
    syntaxModule: "my-pkg/syntax",
    expand(ctx, mainBlock, continuation) {
      const block = blockOf(ctx, mainBlock);
      if (!block) return mainBlock;
      // The first statement of the block is the condition.
      const [first, ...rest] = block.statements;
      if (!first || !ts.isExpressionStatement(first)) {
        ctx.reportError(mainBlock, "when: must start with a condition expression");
        return mainBlock;
      }
      const otherwise = continuation ? blockOf(ctx, continuation) : undefined;
      return ctx.factory.createIfStatement(
        first.expression,
        ctx.factory.createBlock(rest, true),
        otherwise
      );
    },
  })
);
```

```typescript
when: {
  n > 3;
  console.log("big");
}
otherwise: {
  console.log("small");
}

// Compiles to:
if (n > 3) {
  console.log("big");
} else {
  console.log("small");
}
```

## Error Handling

```typescript
globalRegistry.register(
  defineLabeledBlockMacro({
    name: "strict",
    label: "strict",
    syntaxModule: "my-pkg/syntax",
    expand(ctx, mainBlock) {
      const block = blockOf(ctx, mainBlock);
      if (!block) return mainBlock;
      if (block.statements.length === 0) {
        ctx.reportWarning(mainBlock, "empty strict: block");
      }
      for (const stmt of block.statements) {
        if (
          ts.isVariableStatement(stmt) &&
          !(stmt.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const))
        ) {
          ctx.reportError(stmt, "var is not allowed in a strict: block; use let or const");
        }
      }
      return block;
    },
  })
);

// strict: { var x = 1; }  →  error: var is not allowed in a strict: block; use let or const
```

## Testing Labeled Block Macros

The test source has to import the activation marker. When the marker can't be resolved
(as with an in-memory test file), an import whose specifier exactly matches the macro's
`syntaxModule` still activates it:

```typescript
import { describe, it, expect } from "vitest";
import { transformCode } from "@typesugar/transformer";
import "../src/macros"; // registers measure, with syntaxModule: "my-pkg/syntax"

describe("measure block", () => {
  it("wraps code with timing", () => {
    const result = transformCode(
      `
      import "my-pkg/syntax";
      declare function doSomething(): void;
      measure: {
        doSomething();
      }
      `,
      { fileName: "test.ts" }
    );
    expect(result.code).toContain("performance.now()");
    expect(result.code).toContain("doSomething()");
    expect(result.code).toContain("Execution time");
    expect(result.code).not.toContain("measure:");
  });
});
```

## Best Practices

1. **Generate hygienic names**: Use `ctx.generateUniqueName()`
2. **Check the body is a block**: `mainBlock.statement` can be any statement
3. **Handle empty blocks**: Check `block.statements.length`
4. **Preserve statement order**: Be careful when reordering
5. **Document syntax**: Explain what goes in the block
6. **Ship an activation marker**: And set `syntaxModule` so the TS9224 hint names it

## Limitations

- Labels must be valid identifiers, and not reserved words
- At most one continuation block per macro
- Block must be a statement (not expression position)

## Next Steps

- [Expression Macros](./expression-macros.md) — Function call macros
- [Do-Notation Guide](../guides/do-notation.md) — Using labeled blocks
- [Testing Macros](./testing-macros.md) — Verifying macro output
