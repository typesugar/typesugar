/**
 * Expression macro for automatic vtable resolution.
 *
 * The `erased()` macro:
 * 1. Parses the requested capabilities from type arguments: `erased<[Show, Eq]>(value)`
 * 2. Infers the value's concrete type from the TypeChecker
 * 3. Looks up typeclass instances from the registry (Show<T>, Eq<T>, etc.)
 * 4. Generates the vtable inline: `{ show: (v) => showT.show(v), equals: (a, b) => eqT.equals(a, b) }`
 * 5. Emits: `eraseWith(value, { ... })`
 *
 * Usage: `const e = erased<[Show, Eq]>(myValue)` — zero boilerplate!
 *
 * **Requirements:**
 * - Each capability is erased's `XCapability` interface or std's typeclass
 *   `X`, resolved through the checker (by declaration, not by spelling)
 * - The type must have registered instances for all requested typeclasses
 * - Falls back to pass-through if type inference fails
 *
 * @module
 */

import * as ts from "typescript";
import {
  defineExpressionMacro,
  globalRegistry,
  isSyntheticNode,
  MacroContext,
} from "@typesugar/core";
import {
  buildInstanceReference,
  resolveInstance,
  stdTypeclass,
  typeclassKeyOf,
  typeclassRefFromTypeName,
} from "@typesugar/macros";

type CapabilityMethod = { capMethod: string; tcMethod: string; arity: number };

/**
 * The capabilities `erased()` builds vtables for: each is std's typeclass of
 * that name, and erased's `<Name>Capability` interface stands for it. A
 * capability is identified by the declaration its type reference resolves to,
 * as `(module, name)` (PEP-060 item 13): std's typeclass, or erased's
 * capability interface. A same-named type from elsewhere is neither.
 * Method names in capabilities match typeclass method names.
 */
const CAPABILITIES: Record<string, CapabilityMethod[]> = {
  Show: [{ capMethod: "show", tcMethod: "show", arity: 1 }],
  Eq: [{ capMethod: "equals", tcMethod: "equals", arity: 2 }],
  Ord: [{ capMethod: "compare", tcMethod: "compare", arity: 2 }],
  Hash: [{ capMethod: "hash", tcMethod: "hash", arity: 1 }],
  Clone: [{ capMethod: "clone", tcMethod: "clone", arity: 1 }],
  Debug: [{ capMethod: "debug", tcMethod: "debug", arity: 1 }],
  Json: [
    { capMethod: "toJson", tcMethod: "toJson", arity: 1 },
    { capMethod: "fromJson", tcMethod: "fromJson", arity: 1 },
  ],
};

const ERASED_MODULE = "@typesugar/erased";
const STD_MODULE = "@typesugar/std";

/**
 * The type references a capabilities type argument lists: the elements of a
 * tuple (`[ShowCapability, EqCapability]`), or the one reference given.
 */
function capabilityReferences(typeNode: ts.TypeNode): ts.TypeReferenceNode[] {
  const elements: readonly ts.TypeNode[] = ts.isTupleTypeNode(typeNode)
    ? typeNode.elements
    : [typeNode];
  return elements.filter((e): e is ts.TypeReferenceNode => ts.isTypeReferenceNode(e));
}

/**
 * The std typeclass a capability reference stands for, by the declaration it
 * resolves to: erased's `ShowCapability` or std's `Show` is `Show`. Undefined
 * when it resolves to neither (a same-named type of another module, or a
 * name with nothing in scope). Throws when the checker does.
 */
function capabilityTypeclass(
  checker: ts.TypeChecker,
  ref: ts.TypeReferenceNode
): string | undefined {
  const key = typeclassKeyOf(typeclassRefFromTypeName(checker, ref.typeName));
  if (!key) return undefined;
  let name: string | undefined;
  if (key.module === STD_MODULE) name = key.name;
  else if (key.module === ERASED_MODULE && key.name.endsWith("Capability")) {
    name = key.name.slice(0, -"Capability".length);
  }
  return name !== undefined && Object.hasOwn(CAPABILITIES, name) ? name : undefined;
}

/** The name as written, for messages (no source text: the node may be macro-generated). */
function capabilityNameText(name: ts.EntityName): string {
  return ts.isIdentifier(name) ? name.text : `${capabilityNameText(name.left)}.${name.right.text}`;
}

/**
 * Get the base type name from a TypeChecker type, stripping generics.
 * E.g., "Point" from "Point", "Array<number>" → "Array"
 */
function getBaseTypeName(type: ts.Type, typeChecker: ts.TypeChecker): string {
  const symbol = type.getSymbol() || type.aliasSymbol;
  if (symbol) {
    return symbol.getName();
  }
  const typeString = typeChecker.typeToString(type);
  const match = typeString.match(/^(\w+)/);
  return match ? match[1] : typeString;
}

/**
 * Expression macro for `erased()` — auto-generates vtables from typeclass instances.
 *
 * @example
 * ```typescript
 * const e = erased<[Show, Eq]>(myPoint);
 * // Expands to:
 * // eraseWith(myPoint, {
 * //   show: (v) => showPoint.show(v),
 * //   equals: (a, b) => eqPoint.equals(a, b),
 * // })
 * ```
 */
export const erasedMacro = defineExpressionMacro({
  name: "erased",
  module: "@typesugar/erased",
  description:
    "Erase a value's type, keeping only specified capabilities. " +
    "Auto-resolves vtable from typeclass registry.",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const factory = ctx.factory;
    const typeChecker = ctx.typeChecker;

    // Need exactly one argument: the value to erase
    if (args.length !== 1) {
      ctx.reportError(callExpr, "erased() requires exactly one argument: erased<[Caps]>(value)");
      return callExpr;
    }

    const valueExpr = args[0];

    // Need type arguments specifying capabilities
    const typeArgs = callExpr.typeArguments;
    if (!typeArgs || typeArgs.length === 0) {
      ctx.reportError(
        callExpr,
        "erased() requires type arguments specifying capabilities: erased<[Show, Eq]>(value)"
      );
      return callExpr;
    }

    // The capabilities the type argument lists
    const capabilityRefs = capabilityReferences(typeArgs[0]);
    if (capabilityRefs.length === 0) {
      ctx.reportError(
        callExpr,
        "Could not extract capability names from type argument. " +
          "Expected: erased<[Show, Eq]>(value)"
      );
      return callExpr;
    }

    // Infer the concrete type of the value. A macro-generated argument has no
    // position, and the checker can throw on it (CLAUDE.md): report instead.
    if (isSyntheticNode(valueExpr)) {
      ctx.reportError(
        callExpr,
        "erased(): cannot infer the type of a macro-generated argument; " +
          "use eraseWith(value, vtable) instead"
      );
      return callExpr;
    }
    const valueType = typeChecker.getTypeAtLocation(valueExpr);
    // `erased<[Eq]>(42)` sees the literal type `42`; instances are declared for
    // `number`, so fall back to the literal's base type when the exact type has
    // no instance.
    const baseType = typeChecker.getBaseTypeOfLiteralType(valueType);
    const typeName = getBaseTypeName(baseType, typeChecker);

    // Build vtable properties
    const vtableProperties: ts.PropertyAssignment[] = [];
    const missingInstances: string[] = [];

    for (const capRef of capabilityRefs) {
      const written = capabilityNameText(capRef.typeName);
      let tcName: string | undefined;
      if (!isSyntheticNode(capRef)) {
        try {
          tcName = capabilityTypeclass(typeChecker, capRef);
        } catch (error) {
          ctx.reportWarning(
            capRef,
            `erased() could not resolve the capability '${written}' with the type checker ` +
              `(${error instanceof Error ? error.message : String(error)}).`
          );
        }
      }
      if (!tcName) {
        ctx.reportError(
          capRef,
          `Unknown capability '${written}': a capability is one of @typesugar/erased's ` +
            `ShowCapability, EqCapability, OrdCapability, HashCapability, CloneCapability, ` +
            `DebugCapability or JsonCapability, or the @typesugar/std typeclass of that name, ` +
            `imported (\`import type\` is enough).`
        );
        continue;
      }

      // Resolve std's typeclass instance from scope (PEP-052: registry-free),
      // by (module, name), not by a same-named typeclass.
      const typeclass = stdTypeclass(tcName);
      let resolved = resolveInstance(ctx, typeclass, valueType);
      if ((!resolved || resolved.kind !== "resolved") && baseType !== valueType) {
        resolved = resolveInstance(ctx, typeclass, baseType);
      }
      if (!resolved || resolved.kind !== "resolved") {
        missingInstances.push(`${tcName}<${typeName}>`);
        continue;
      }
      const resolvedInstance = resolved;

      // Generate vtable method entries
      for (const method of CAPABILITIES[tcName]) {
        // Create a wrapper: (v) => instanceName.method(v)
        // or (a, b) => instanceName.method(a, b) for binary methods
        const params: ts.ParameterDeclaration[] = [];
        const callArgs: ts.Expression[] = [];

        if (method.arity === 1) {
          params.push(
            factory.createParameterDeclaration(
              undefined,
              undefined,
              factory.createIdentifier("v"),
              undefined,
              undefined,
              undefined
            )
          );
          callArgs.push(factory.createIdentifier("v"));
        } else if (method.arity === 2) {
          params.push(
            factory.createParameterDeclaration(
              undefined,
              undefined,
              factory.createIdentifier("a"),
              undefined,
              undefined,
              undefined
            ),
            factory.createParameterDeclaration(
              undefined,
              undefined,
              factory.createIdentifier("b"),
              undefined,
              undefined,
              undefined
            )
          );
          callArgs.push(factory.createIdentifier("a"), factory.createIdentifier("b"));
        }

        const instanceCall = factory.createCallExpression(
          factory.createPropertyAccessExpression(
            buildInstanceReference(ctx, resolvedInstance),
            factory.createIdentifier(method.tcMethod)
          ),
          undefined,
          callArgs
        );

        const arrow = factory.createArrowFunction(
          undefined,
          undefined,
          params,
          undefined,
          factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
          instanceCall
        );

        vtableProperties.push(
          factory.createPropertyAssignment(factory.createIdentifier(method.capMethod), arrow)
        );
      }
    }

    // If we're missing instances, report error but still generate partial vtable
    if (missingInstances.length > 0) {
      ctx.reportError(
        callExpr,
        `Missing typeclass instances for erased(): ${missingInstances.join(", ")}. ` +
          `Add @instance or @derive for these types.`
      );
      // Fall back to pass-through if we have no vtable entries
      if (vtableProperties.length === 0) {
        return callExpr;
      }
    }

    // Generate: eraseWith(value, { show: ..., equals: ... })
    const vtableObj = factory.createObjectLiteralExpression(vtableProperties, true);

    // ensureImport: the user typically imports only `erased`, so `eraseWith`
    // must be brought into scope (aliased if a local binding has that name).
    return factory.createCallExpression(
      ctx.ensureImport("eraseWith", "@typesugar/erased"),
      undefined,
      [valueExpr, vtableObj]
    );
  },
});

// ============================================================================
// Registration
// ============================================================================

export function register(): void {
  globalRegistry.register(erasedMacro);
}

// Auto-register on import (the transformer loads this entry for its side effects).
register();
