/**
 * The macro entry: the transformer loads it at build time, because package.json says
 * `"typesugar": { "macros": "./macros" }`. Users never import it.
 */

import { defineDeriveMacro, defineExpressionMacro, globalRegistry } from "@typesugar/core";
import { quote, quoteStatements } from "@typesugar/macros";
import * as ts from "typescript";

/** Expand only what users import from this package. Keep it equal to package.json's name. */
const packageName = "my-typesugar-macros";

// `fn` is a parameter, so the user's function is evaluated once, outside the names the
// expansion declares: they can't capture anything it refers to.
export const loggedMacro = defineExpressionMacro({
  name: "logged",
  module: packageName,
  mustExpand: true,
  expand(ctx, callExpr, [fn]) {
    if (!fn) {
      ctx.reportError(callExpr, "logged() requires a function");
      return callExpr;
    }
    return quote(ctx)`((fn) => (...args: Parameters<typeof fn>): ReturnType<typeof fn> => {
      console.log("Call:", ...args);
      const result = fn(...args);
      console.log("Result:", result);
      return result;
    })(${fn})`;
  },
});

export const memoMacro = defineExpressionMacro({
  name: "memo",
  module: packageName,
  mustExpand: true,
  expand(ctx, callExpr, [fn]) {
    if (!fn) {
      ctx.reportError(callExpr, "memo() requires a function");
      return callExpr;
    }
    return quote(ctx)`((fn) => {
      const results = new Map<string, ReturnType<typeof fn>>();
      return (...args: Parameters<typeof fn>): ReturnType<typeof fn> => {
        const key = JSON.stringify(args);
        if (results.has(key)) return results.get(key)!;
        const result = fn(...args);
        results.set(key, result);
        return result;
      };
    })(${fn})`;
  },
});

export const validationDerive = defineDeriveMacro({
  name: "Validation",
  module: packageName,
  expand(ctx, target, { name, kind, fields, typeParameters }) {
    if (kind !== "product") {
      ctx.reportError(target, "Validation can only be derived for an object type or a class");
      return [];
    }
    const f = ctx.factory;
    const value = f.createIdentifier("value");

    // if (typeof value.age !== "number") errors.push("age must be a number");
    const checks = fields
      .filter((field) => ["string", "number", "boolean"].includes(field.typeString))
      .flatMap((field) => {
        const wrongType = f.createStrictInequality(
          f.createTypeOfExpression(f.createPropertyAccessExpression(value, field.name)),
          f.createStringLiteral(field.typeString)
        );
        const message = f.createStringLiteral(`${field.name} must be a ${field.typeString}`);
        return quoteStatements(ctx)`if (${wrongType}) errors.push(${message});`;
      });

    // export function validateUser(value: User): string[] { ... }
    const typeArguments = typeParameters.map((p) => f.createTypeReferenceNode(p.name));
    return [
      f.createFunctionDeclaration(
        [f.createModifier(ts.SyntaxKind.ExportKeyword)],
        undefined,
        `validate${name}`,
        typeParameters,
        [
          f.createParameterDeclaration(
            undefined,
            undefined,
            value,
            undefined,
            f.createTypeReferenceNode(name, typeArguments.length > 0 ? typeArguments : undefined)
          ),
        ],
        f.createArrayTypeNode(f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)),
        f.createBlock(
          [
            ...quoteStatements(ctx)`const errors: string[] = [];`,
            ...checks,
            ...quoteStatements(ctx)`return errors;`,
          ],
          true
        )
      ),
    ];
  },
});

globalRegistry.register(loggedMacro);
globalRegistry.register(memoMacro);
globalRegistry.register(validationDerive);
