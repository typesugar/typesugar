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
import type { MacroContext, AttributeMacro } from "@typesugar/core";
import { defineAttributeMacro } from "@typesugar/core";
import { globalRegistry } from "@typesugar/core";
import { TS9206 } from "@typesugar/core";
import { buildStandaloneExtensionCall } from "@typesugar/core";
import { extensionObjectProblem } from "./extension-imports.js";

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

// ============================================================================
// Registration
// ============================================================================

globalRegistry.register(extensionAttribute);
