/**
 * `@derive(Read)`, `@derive(Write)` and `@derive(Codec)`, which write `User.Read`, `User.Write` and
 * `User.Codec`. BUILD-TIME ONLY (imports `typescript`).
 *
 * Each field goes through the `Get` or `Put` that `summon` would find for its type: sql's own, or
 * the project's. A `Meta` serves where there is none.
 *
 * @module
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import {
  functionProperties,
  primitiveKindOf,
  registerGenericDerivation,
  writeFieldInstance,
  type FieldInstances,
  type GenericMeta,
  type TypeForCode,
} from "@typesugar/macros";
import { runtimeRef } from "./runtime-ref.js";
import { toSnakeCase } from "./typeclasses.js";

const SQL = "@typesugar/sql";

/** A call of `Read.make`: a member of what sql exports as `name`. */
function call(
  ctx: MacroContext,
  name: "Get" | "Put" | "Read" | "Write" | "Codec",
  member: string,
  args: ts.Expression[]
): ts.Expression {
  const f = ctx.factory;
  return f.createCallExpression(
    f.createPropertyAccessExpression(runtimeRef(ctx, name), member),
    undefined,
    args
  );
}

const canBe = (type: ts.Type, flags: ts.TypeFlags): boolean =>
  (type.isUnion() ? type.types : [type]).some((t) => t.flags & flags);

function fieldInstances(ctx: MacroContext, name: "Get" | "Put"): FieldInstances {
  const { typeChecker: checker, factory: f } = ctx;
  const { Null, Undefined } = ts.TypeFlags;
  const made = (member: string) => (instance: ts.Expression) => call(ctx, name, member, [instance]);
  return {
    typeclass: { module: SQL, name },
    alsoFrom: { module: SQL, name: "Meta" },
    makeFrom: ({ type, typeNode }) => {
      // For what TypeScript doesn't take for a `Get` of the type.
      const asserted = (instance: ts.Expression) =>
        f.createAsExpression(
          instance,
          f.createTypeReferenceNode(runtimeRef(ctx, name), [typeNode()])
        );
      const [isNull, isUndefined] = [canBe(type, Null), canBe(type, Undefined)];
      if (isNull || isUndefined) {
        const make = made(isNull ? "nullable" : "optional");
        return {
          type: checker.getNonNullableType(type),
          // With both, `Get.nullable` is for the type without its `undefined`.
          make: isNull && isUndefined ? (instance) => asserted(make(instance)) : make,
        };
      }
      if (checker.isArrayType(type)) {
        // A `readonly` one: `Get.array` is an instance for the others.
        const [element] = checker.getTypeArguments(type as ts.TypeReference);
        return { type: element, make: (instance) => asserted(made("array")(instance)) };
      }
      const base = primitiveOf(checker, type) ?? bufferOf(checker, type);
      return base && base !== type ? { type: base, make: asserted } : undefined;
    },
  };
}

/**
 * The primitive that a literal, an enum or a brand is made of. No `Get<string>` is a
 * `Get<"on" | "off">`, so `summon` finds none: a row is trusted to hold what its type says.
 */
function primitiveOf(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  switch (primitiveKindOf(type)) {
    case "string":
      return checker.getStringType();
    case "number":
      return checker.getNumberType();
    case "boolean":
      return checker.getBooleanType();
    case "bigint":
      return checker.getBigIntType();
  }
}

/**
 * The type `Buffer`, for a `Buffer<ArrayBuffer>`: that is what `Buffer.from` gives, and another type
 * for `summon`. Only for the global one, by its symbol.
 */
function bufferOf(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  const buffer = checker.resolveName("Buffer", undefined, ts.SymbolFlags.Type, false);
  if (!buffer || type.symbol !== buffer) return undefined;
  // The checker can't be asked for a type with its default arguments, so this reads it from
  // `isBuffer(obj: any): obj is Buffer`.
  const isBuffer = checker.getTypeOfSymbol(buffer).getProperty("isBuffer");
  const [signature] = isBuffer ? checker.getTypeOfSymbol(isBuffer).getCallSignatures() : [];
  return signature && checker.getTypePredicateOfSignature(signature)?.type;
}

interface Field {
  readonly name: string;
  readonly column: string;
  readonly type: ts.Type;
}

function fieldsOf(ctx: MacroContext, meta: GenericMeta, { type }: TypeForCode): Field[] {
  // One that holds a function needs an instance as any other does. Its column comes after the others.
  const functions = functionProperties(ctx, type).map((field) => field.name);
  return [...(meta.fieldNames ?? []), ...functions].map((name) => {
    const symbol = type.getProperty(name)!;
    return { name, column: columnOf(ctx, symbol), type: ctx.typeChecker.getTypeOfSymbol(symbol) };
  });
}

/** The name in a `@column` tag: `@column created_at`, `@column "created_at"` or `@column("created_at")`. */
function columnInTag(text: string): string | undefined {
  return /^\(?\s*["'`]?([^"'`()\s]+)["'`]?\s*\)?$/.exec(text.trim())?.[1];
}

function columnOf(ctx: MacroContext, field: ts.Symbol): string {
  const byName = toSnakeCase(field.name);
  const declaration = field.declarations?.[0];
  const tag = declaration && ts.getJSDocTags(declaration).find((t) => t.tagName.text === "column");
  if (!tag) return byName;
  const text = ts.getTextOfJSDocComment(tag.comment) ?? "";
  const written = columnInTag(text);
  if (!written) {
    ctx.reportWarning(
      declaration,
      `Ignoring malformed @column tag on '${field.name}' (${JSON.stringify(text)}); using '${byName}'`
    );
  }
  return written ?? byName;
}

/** `Read.make([{ field: "id", column: "id", get: Get.number, nullable: false }], (fields) => fields as unknown as User)` */
function readOf(ctx: MacroContext, fields: readonly Field[], { typeNode }: TypeForCode) {
  const f = ctx.factory;
  const get = fieldInstances(ctx, "Get");
  const mappings = fields.map(({ name, column, type }) => {
    const isNullable = canBe(type, ts.TypeFlags.Null | ts.TypeFlags.Undefined);
    return f.createObjectLiteralExpression([
      f.createPropertyAssignment("field", f.createStringLiteral(name)),
      f.createPropertyAssignment("column", f.createStringLiteral(column)),
      f.createPropertyAssignment("get", writeFieldInstance(ctx, get, name, type)),
      f.createPropertyAssignment("nullable", isNullable ? f.createTrue() : f.createFalse()),
    ]);
  });
  // A `Record<string, unknown>` can't be cast to `User` directly (TS2352).
  const asUnknown = f.createAsExpression(
    f.createIdentifier("fields"),
    f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
  );
  const construct = f.createArrowFunction(
    undefined,
    undefined,
    [f.createParameterDeclaration(undefined, undefined, "fields")],
    undefined,
    undefined,
    f.createAsExpression(asUnknown, typeNode())
  );
  return call(ctx, "Read", "make", [f.createArrayLiteralExpression(mappings, true), construct]);
}

/** `Write.make(["id"], [(value: User) => Put.number.put(value.id)], ["id"])` */
function writeOf(ctx: MacroContext, fields: readonly Field[], { typeNode }: TypeForCode) {
  const f = ctx.factory;
  const put = fieldInstances(ctx, "Put");
  // The instances are read inside the functions, and one may have the parameter's name.
  const value = ctx.tryShortName("value").text;
  const extractors = fields.map(({ name, type }) =>
    f.createArrowFunction(
      undefined,
      undefined,
      [f.createParameterDeclaration(undefined, undefined, value, undefined, typeNode())],
      undefined,
      undefined,
      f.createCallExpression(
        f.createPropertyAccessExpression(writeFieldInstance(ctx, put, name, type), "put"),
        undefined,
        [
          /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(name)
            ? f.createPropertyAccessExpression(f.createIdentifier(value), name)
            : f.createElementAccessExpression(
                f.createIdentifier(value),
                f.createStringLiteral(name)
              ),
        ]
      )
    )
  );
  const texts = (all: readonly string[]) =>
    f.createArrayLiteralExpression(all.map((text) => f.createStringLiteral(text)));
  return call(ctx, "Write", "make", [
    texts(fields.map((field) => field.column)),
    f.createArrayLiteralExpression(extractors, true),
    texts(fields.map((field) => field.name)),
  ]);
}

/** Only for a type with fields: a row is one of each, and no column says which member of a union it is. */
function registerRowDerivation(
  name: string,
  derive: (ctx: MacroContext, fields: readonly Field[], derived: TypeForCode) => ts.Expression
): void {
  registerGenericDerivation(
    { module: SQL, name },
    {
      typeclassName: name,
      // `writeFieldInstance` looks for each field's, and says which it lacks.
      fieldTypeclass: null,
      hasFieldInstance: () => true,
      deriveProduct: (ctx, _typeName, meta, derived) =>
        derive(ctx, fieldsOf(ctx, meta, derived), derived),
    }
  );
}

export function registerDerivations(): void {
  registerRowDerivation("Read", readOf);
  registerRowDerivation("Write", writeOf);
  registerRowDerivation("Codec", (ctx, fields, derived) =>
    call(ctx, "Codec", "fromReadWrite", [
      readOf(ctx, fields, derived),
      writeOf(ctx, fields, derived),
    ])
  );
}
