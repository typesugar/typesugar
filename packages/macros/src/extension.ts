/**
 * Standalone Extension Methods for Concrete Types
 *
 * Scala 3 has two extension mechanisms:
 * 1. Typeclass-derived extensions (e.g., Show[A] adds .show() to any A with an instance)
 * 2. Standalone extensions on concrete types (e.g., `extension (n: Int) def isEven = ...`)
 *
 * typesugar's typeclass system handles (1). This module handles (2): enriching concrete
 * types with methods that don't go through typeclass instance resolution.
 *
 * What a file can call as an extension is decided by that file (PEP-060 D2):
 * a function it imports (`import { clamp }` → `(42).clamp(0, 100)` is
 * `clamp(42, 0, 100)`; renamed imports work, `import { clamp as clip }` →
 * `(42).clip(0, 10)`), an object imported with the `@extension` tag
 * (PEP-064), or its own `@extension` declarations. Nothing is registered in a
 * process-wide table: the macros below only validate their target, and the
 * rewrite finds a same-file `@extension` from the declaration itself
 * (`localExtensionDeclarations` in extension-imports.ts).
 */

import ts from "typescript";
import type { MacroContext, ExpressionMacro, AttributeMacro } from "@typesugar/core";
import { defineExpressionMacro, defineAttributeMacro } from "@typesugar/core";
import { globalRegistry } from "@typesugar/core";
import { TS9206, TS9402, TS9403 } from "@typesugar/core";
import { buildStandaloneExtensionCall } from "@typesugar/core";
import { isDefaultLibMember } from "./extension-imports.js";
import { reportRetiredRegistration } from "./registration-fix.js";

export type { StandaloneExtensionInfo } from "@typesugar/core";
export { buildStandaloneExtensionCall };

// ============================================================================
// @extension — attribute macro for marking functions as extension methods
// ============================================================================
//
// Usage:
//   @extension
//   export function head<A>(arr: readonly A[]): A | undefined { return arr[0]; }
//
// The @extension decorator marks a function as an extension method in its own
// file; other files use it by importing it. The first parameter's type decides
// which receivers can use it. Metadata only: the function is returned
// unchanged (decorator removed), and the rewrite reads the marker from the
// declaration (localExtensionDeclarations).
//
// For namespaces:
//   @extension
//   namespace ArrayExt { ... }
//
// Every exported function of the namespace is an extension method in this file.
//
// For a const object, every function in it is one:
//   /** @extension */
//   const NumberOps = { double: (n: number) => n * 2 };
// ============================================================================

export const extensionAttribute: AttributeMacro = defineAttributeMacro({
  name: "extension",
  module: "typesugar",
  cacheable: false, // reports its validation diagnostics on expand; a cache hit would skip them
  description: "Mark a function as an extension method (first param becomes receiver)",
  validTargets: ["function", "property"],
  form: "tag",

  expand(
    ctx: MacroContext,
    _decorator: ts.Decorator,
    target: ts.Declaration,
    _args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    if (ts.isFunctionDeclaration(target)) {
      const name = target.name?.text;
      if (!name) {
        ctx
          .diagnostic(TS9206)
          .at(target)
          .withArgs({ macro: "@extension" })
          .help("Give the function a name: @extension function myMethod(...) { ... }")
          .emit();
        return target;
      }
      if (target.parameters.length === 0) {
        ctx
          .diagnostic(TS9206)
          .at(target)
          .withArgs({ macro: "@extension" })
          .note("Extension functions use the first parameter as the receiver type")
          .help(`Add a receiver parameter: function ${name}(self: MyType, ...) { ... }`)
          .emit();
      }
      return target;
    }

    if (ts.isVariableDeclaration(target)) {
      if (!ts.isIdentifier(target.name)) {
        ctx.reportError(
          target,
          "@extension variable must have an identifier name, not a destructuring pattern. " +
            "Put /** @extension */ on the object itself (`const NumberOps = { ... }`), " +
            "or on one `const` per function"
        );
        return target;
      }
      let callSignatures: readonly ts.Signature[] = [];
      let objectProblem: string | undefined;
      try {
        const type = ctx.typeChecker.getTypeAtLocation(target);
        callSignatures = type.getCallSignatures();
        if (callSignatures.length === 0) objectProblem = extensionObjectProblem(ctx, target, type);
      } catch (error) {
        ctx.reportWarning(
          target,
          `typesugar could not check the @extension '${target.name.text}' (${error}).`
        );
        return target;
      }
      if (callSignatures.length === 0) {
        if (objectProblem) ctx.reportError(target, objectProblem);
      } else if (callSignatures[0].getParameters().length === 0) {
        ctx.reportError(
          target,
          "@extension function must have at least one parameter (the receiver type)"
        );
      }
      return target;
    }

    if (ts.isModuleDeclaration(target) && target.body && ts.isModuleBlock(target.body)) {
      return target;
    }

    ctx.reportError(
      target,
      "@extension can only be applied to functions, arrow function variables, const objects of functions, or namespaces"
    );
    return target;
  },
});

/**
 * What is wrong with an `@extension` variable that is not a function, or
 * undefined for a `const` object with at least one function that takes a
 * receiver. The rewrite reads the same declaration (`variableShape`).
 */
function extensionObjectProblem(
  ctx: MacroContext,
  target: ts.VariableDeclaration,
  type: ts.Type
): string | undefined {
  const name = (target.name as ts.Identifier).text;
  const functions = type
    .getProperties()
    // An array's or a Date's own methods are not extensions, as at the call.
    .filter((p) => !isDefaultLibMember(p, ctx.program))
    .flatMap((p) => ctx.typeChecker.getTypeOfSymbolAtLocation(p, target).getCallSignatures());
  if (functions.length === 0) {
    const what = "@extension variable must be a function or an object of functions";
    // `const Ops: Record<string, F> = { ... }`: the type hides the names.
    return type.getStringIndexType()
      ? `${what}. The type annotation of '${name}' hides the names of its functions: ` +
          `write \`{ ... } satisfies T\` instead of \`${name}: T\``
      : what;
  }
  if (!functions.some((sig) => sig.getParameters().length > 0)) {
    return `No function of the @extension object '${name}' has a parameter (the receiver type)`;
  }
  if ((ts.getCombinedNodeFlags(target) & ts.NodeFlags.Const) === 0) {
    return (
      `An @extension object must be declared with const: '${name}' could hold another ` +
      `object when an extension method is called. Write \`const ${name} = ...\``
    );
  }
  return undefined;
}

// ============================================================================
// registerExtensions / registerExtension (deprecated) — same-file providers
// ============================================================================
//
// `registerExtensions("number", NumberOps)` makes `NumberOps`'s functions
// extension methods in this file; `registerExtension("string", capitalize)`
// does the same for one function. The rewrite reads the call from the file
// (localExtensionDeclarations), so these macros only validate their arguments
// and compile away. The type-name string is not used: the first parameter's
// type decides which receivers a function accepts. Prefer `@extension` on the
// declaration; another file uses the provider by importing it (an object with
// the `@extension` import tag, PEP-064).

export const registerExtensionsMacro: ExpressionMacro = defineExpressionMacro({
  name: "registerExtensions",
  // typesugar's export only (renaming allowed): another library's
  // `registerExtensions` is an ordinary call (PR #119 review).
  module: "typesugar",
  cacheable: false, // reports its validation diagnostics on expand; a cache hit would skip them
  description:
    "Make every function of a namespace object an extension method in this file (deprecated: use @extension)",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const usage = 'Usage: registerExtensions("number", NumberOps)';
    reportRetiredRegistration(ctx, callExpr, "registerExtensions");
    if (args.length < 2) {
      ctx.diagnostic(TS9402).at(callExpr).help(usage).emit();
    } else if (!ts.isStringLiteralLike(args[0])) {
      ctx
        .diagnostic(TS9402)
        .at(args[0])
        .note("First argument must be a string literal type name")
        .help(usage)
        .emit();
    } else if (!ts.isIdentifier(args[1])) {
      ctx
        .diagnostic(TS9402)
        .at(args[1])
        .note("Second argument must be the namespace or object's name")
        .help(usage)
        .emit();
    }
    return ctx.factory.createVoidZero();
  },
});

export const registerExtensionMacro: ExpressionMacro = defineExpressionMacro({
  name: "registerExtension",
  // typesugar's export only (renaming allowed): another library's
  // `registerExtension` is an ordinary call (PR #119 review).
  module: "typesugar",
  cacheable: false, // reports its validation diagnostics on expand; a cache hit would skip them
  description:
    "Make a single function an extension method in this file (deprecated: use @extension)",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const usage = 'Usage: registerExtension("string", capitalize)';
    reportRetiredRegistration(ctx, callExpr, "registerExtension");
    if (args.length < 2) {
      ctx.diagnostic(TS9403).at(callExpr).help(usage).emit();
    } else if (!ts.isStringLiteralLike(args[0])) {
      ctx
        .diagnostic(TS9403)
        .at(args[0])
        .note("First argument must be a string literal type name")
        .help(usage)
        .emit();
    } else if (!ts.isIdentifier(args[1])) {
      ctx
        .diagnostic(TS9403)
        .at(args[1])
        .note("Second argument must be a named function identifier")
        .help(usage)
        .emit();
    }
    return ctx.factory.createVoidZero();
  },
});

// ============================================================================
// Registration
// ============================================================================

globalRegistry.register(extensionAttribute);
globalRegistry.register(registerExtensionsMacro);
globalRegistry.register(registerExtensionMacro);
