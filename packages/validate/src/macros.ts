/**
 * @typesugar/validate — Macro definitions (BUILD-TIME ONLY).
 *
 * This entry imports `typescript` and is loaded by the transformer at build time
 * (via the `./macros` subpath). It must NOT be imported by application runtime
 * code — the runtime stubs + helpers live in the package's `.` entry. See PEP-050.
 *
 * Provides the expression macros: is<T>(), assert<T>() (and its alias
 * assertType<T>()), validate<T>(). Each has two forms (typia's shape):
 * `is<T>()` returns a reusable function, `is<T>(value)` checks `value` now.
 *
 * Every macro declares `module: "@typesugar/validate"`, so its registry
 * identity is (`@typesugar/validate`, name) and it coexists with other
 * packages' same-named macros — @typesugar/testing's `assert(cond)` in
 * particular (PEP-060 item 8). The user's import picks which one expands.
 *
 * Code generation is two-layered, all built with `ts.factory`:
 *
 * - `pred(type, x)` builds a pure boolean expression that is true iff `x`
 *   inhabits `type` (used directly by `is<T>()`, and for union members /
 *   function overloads inside the error-reporting layer).
 * - `checks(type, x, path)` builds statements that push `{ path, message }`
 *   records onto a local `errors` array (used by `validate<T>()` and
 *   `assert<T>()`). Nested checks only run once their container has been
 *   confirmed to be an object/array, so `null` input never crashes.
 *
 * Any type the generator cannot check precisely (type parameters, template
 * literal types, unique symbols, conditional types, ...) is a compile-time
 * ERROR, and the generated check for it is `false` (fail closed) — never a
 * silently-always-true check.
 */

import * as ts from "typescript";
import {
  defineExpressionMacro,
  globalRegistry,
  isSyntheticNode,
  MacroContext,
} from "@typesugar/core";

// ============================================================================
// Generator state
// ============================================================================

interface Gen {
  readonly ctx: MacroContext;
  readonly callExpr: ts.CallExpression;
  readonly macroName: string;
  /** Hoisted functions for the types in `shared`. */
  readonly helpers: ts.Statement[];
  /**
   * Structural types and tagged unions reached more than once from the checked type: recursive
   * ones, which can't be inlined, and repeated ones, whose inlined copies
   * would multiply at every level of nesting.
   */
  readonly shared: Set<ts.Type>;
  readonly predHelpers: Map<ts.Type, ts.Identifier>;
  readonly checkHelpers: Map<ts.Type, ts.Identifier>;
  /** Meaning and global name -> whether the file rebinds it where the macro is called. */
  readonly shadowed: Map<string, boolean>;
  /** Errors already reported, since a type can be generated in both layers. */
  readonly reported: Set<string>;
  /** `strictNullChecks` of the program being transformed. */
  readonly strictNullChecks: boolean;
  /** `exactOptionalPropertyTypes` of the program being transformed. */
  readonly exactOptional: boolean;
  depth: number;
  /** Set when the target type nests deeper than MAX_DEPTH: nothing is generated for it. */
  tooDeep: boolean;
}

const MAX_DEPTH = 64;

/** Global classes whose instances are checked with `instanceof`. */
const INSTANCEOF_GLOBALS = new Set([
  "Date",
  "RegExp",
  "WeakMap",
  "WeakSet",
  "Promise",
  "Error",
  "ArrayBuffer",
  "DataView",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
]);

/** Global collections whose contents are checked after `instanceof`. */
const COLLECTIONS = new Set(["Map", "ReadonlyMap", "Set", "ReadonlySet"]);

/** Global interfaces that say only "a function". */
const FUNCTION_GLOBALS = new Set(["Function", "CallableFunction", "NewableFunction"]);

type Kind =
  | { k: "any" }
  | { k: "never" }
  | { k: "typeof"; tag: string }
  | { k: "eq"; value: ts.Expression }
  | { k: "union"; members: readonly ts.Type[] }
  | { k: "intersection-prim"; members: readonly ts.Type[] }
  | { k: "array"; elem: ts.Type }
  | { k: "tuple"; ref: ts.TypeReference }
  | { k: "instance"; name: string }
  | { k: "collection"; name: "Map" | "Set"; args: readonly ts.Type[] }
  | { k: "function" }
  | { k: "nonprimitive" }
  | { k: "object"; callable: boolean }
  | { k: "unsupported"; why: string };

const PRIMITIVE_LIKE =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.ESSymbolLike;

/**
 * Whether `type` is what the checker returns for a type it could not resolve.
 * It carries the `Any` flag, and only its intrinsic name tells it from a
 * written `any`; the public API has no test for it.
 */
function isUnresolved(type: ts.Type): boolean {
  return (
    (type.flags & ts.TypeFlags.Any) !== 0 &&
    (type as ts.Type & { intrinsicName?: string }).intrinsicName === "error"
  );
}

/** Whether `type` maps over keys known only when a type parameter is (`Partial<T>`). */
function hasUnknownKeys(g: Gen, type: ts.Type): boolean {
  const mapped = (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped;
  // Internal in TypeScript's declarations, but on the checker in every supported version.
  const checker = g.ctx.typeChecker as ts.TypeChecker & { getIndexType(type: ts.Type): ts.Type };
  return mapped !== 0 && isInstantiable(checker.getIndexType(type));
}

function isInstantiable(type: ts.Type): boolean {
  return (
    (type.flags & (ts.TypeFlags.InstantiableNonPrimitive | ts.TypeFlags.Index)) !== 0 ||
    (type.isUnionOrIntersection() && type.types.some(isInstantiable)) ||
    ((type.flags & ts.TypeFlags.TemplateLiteral) !== 0 &&
      (type as ts.TemplateLiteralType).types.some(isInstantiable)) ||
    ((type.flags & ts.TypeFlags.StringMapping) !== 0 &&
      isInstantiable((type as ts.StringMappingType).type))
  );
}

/**
 * The name in `names` of the global type `type` is. Any library declaration is
 * enough: a program may add members to a global with `declare global`.
 */
function globalTypeName(g: Gen, type: ts.Type, names: ReadonlySet<string>): string | undefined {
  const sym = type.getSymbol();
  return sym &&
    names.has(sym.name) &&
    sym.declarations?.some((d) => g.ctx.program.isSourceFileDefaultLibrary(d.getSourceFile()))
    ? sym.name
    : undefined;
}

/** The types a class or interface extends. */
function baseTypes(g: Gen, type: ts.Type): readonly ts.Type[] {
  const isReference = (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference;
  const declared = isReference ? (type as ts.TypeReference).target : type;
  return declared.isClassOrInterface() ? g.ctx.typeChecker.getBaseTypes(declared) : [];
}

/** Whether a class or interface extends a type TypeScript could not resolve. */
function hasUnresolvedBase(g: Gen, type: ts.Type): boolean {
  if (type.isIntersection()) return type.types.some((t) => hasUnresolvedBase(g, t));
  return (
    (type.getSymbol()?.declarations ?? []).some((d) => {
      if (!ts.isInterfaceDeclaration(d) && !ts.isClassLike(d)) return false;
      const bases = d.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword);
      // A class extends a value, which may legitimately be `any`.
      return bases?.types.some((base) =>
        isUnresolved(
          g.ctx.typeChecker.getTypeAtLocation(ts.isInterfaceDeclaration(d) ? base : base.expression)
        )
      );
    }) || baseTypes(g, type).some((t) => hasUnresolvedBase(g, t))
  );
}

function isCallable(g: Gen, type: ts.Type): boolean {
  const checker = g.ctx.typeChecker;
  return (
    checker.getSignaturesOfType(type, ts.SignatureKind.Call).length > 0 ||
    checker.getSignaturesOfType(type, ts.SignatureKind.Construct).length > 0 ||
    globalTypeName(g, type, FUNCTION_GLOBALS) !== undefined ||
    (type.isIntersection() && type.types.some((t) => isCallable(g, t))) ||
    // `interface F extends Function {}` has no signature of its own.
    baseTypes(g, type).some((t) => isCallable(g, t))
  );
}

function objectKind(g: Gen, type: ts.Type): Kind {
  if (!isCallable(g, type)) return { k: "object", callable: false };
  const hasMembers =
    globalTypeName(g, type, FUNCTION_GLOBALS) === undefined &&
    (checkableProperties(g, type).length > 0 || indexChecks(g, type).length > 0);
  return hasMembers ? { k: "object", callable: true } : { k: "function" };
}

/** `optional`: `type` is the type of an optional property or tuple element. */
function classify(g: Gen, type: ts.Type, optional = false): Kind {
  const f = g.ctx.factory;
  const checker = g.ctx.typeChecker;
  const flags = type.flags;
  // With exactOptionalPropertyTypes, an optional property's type carries a
  // marker for "absent": an `undefined` that isn't the written `undefined`.
  const isAbsentMarker = (t: ts.Type) =>
    optional &&
    g.exactOptional &&
    (t.flags & ts.TypeFlags.Undefined) !== 0 &&
    t !== checker.getUndefinedType();
  if (isAbsentMarker(type)) return { k: "never" };

  if (isUnresolved(type)) {
    return { k: "unsupported", why: "the type could not be resolved (is its import missing?)" };
  }
  if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return { k: "any" };
  if (flags & ts.TypeFlags.Never) return { k: "never" };
  // `boolean` is internally `true | false`; check it before the union case.
  if (flags & ts.TypeFlags.Boolean) return { k: "typeof", tag: "boolean" };
  if (flags & ts.TypeFlags.String) return { k: "typeof", tag: "string" };
  if (flags & ts.TypeFlags.Number) return { k: "typeof", tag: "number" };
  if (flags & ts.TypeFlags.BigInt) return { k: "typeof", tag: "bigint" };
  if (flags & ts.TypeFlags.ESSymbol) return { k: "typeof", tag: "symbol" };
  if (flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void))
    return { k: "eq", value: f.createIdentifier("undefined") };
  if (flags & ts.TypeFlags.Null) return { k: "eq", value: f.createNull() };
  if (flags & ts.TypeFlags.StringLiteral)
    return { k: "eq", value: f.createStringLiteral((type as ts.StringLiteralType).value) };
  if (flags & ts.TypeFlags.NumberLiteral) {
    const v = (type as ts.NumberLiteralType).value;
    return {
      k: "eq",
      value:
        v < 0 || Object.is(v, -0)
          ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, f.createNumericLiteral(-v))
          : f.createNumericLiteral(v),
    };
  }
  if (flags & ts.TypeFlags.BigIntLiteral) {
    const v = (type as ts.BigIntLiteralType).value;
    const lit = f.createBigIntLiteral(v.base10Value + "n");
    return {
      k: "eq",
      value: v.negative ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, lit) : lit,
    };
  }
  if (flags & ts.TypeFlags.BooleanLiteral) {
    return {
      k: "eq",
      value: checker.typeToString(type) === "true" ? f.createTrue() : f.createFalse(),
    };
  }
  if (type.isUnion()) {
    return { k: "union", members: type.types.filter((t) => !isAbsentMarker(t)) };
  }
  // A non-union enum type (e.g. an enum with computed members) — its values are numbers.
  if (flags & ts.TypeFlags.Enum) return { k: "typeof", tag: "number" };
  if (type.isIntersection()) {
    if (type.types.some(isInstantiable)) {
      return { k: "unsupported", why: "type parameters are not known at compile time" };
    }
    const prims = type.types.filter((t) => t.flags & PRIMITIVE_LIKE);
    // Branded primitives (`string & { __brand: "X" }`): the object part is a
    // phantom type with no runtime representation, so only the primitive
    // part can (and should) be checked.
    if (prims.length > 0) return { k: "intersection-prim", members: prims };
    if (type.types.every((t) => t.flags & ts.TypeFlags.Object)) {
      for (const member of type.types) {
        const kind = classify(g, member);
        if (kind.k === "unsupported") return kind;
      }
      return objectKind(g, type);
    }
    return { k: "unsupported", why: "intersection of non-object types" };
  }
  if (flags & ts.TypeFlags.NonPrimitive) return { k: "nonprimitive" };
  if (flags & ts.TypeFlags.UniqueESSymbol)
    return { k: "unsupported", why: "unique symbol types have no checkable runtime identity" };
  if (flags & (ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping))
    return { k: "unsupported", why: "template literal / string-mapping types" };
  if (flags & ts.TypeFlags.TypeParameter)
    return { k: "unsupported", why: "type parameters are not known at compile time" };
  if (flags & ts.TypeFlags.Object) {
    if (checker.isTupleType(type)) return { k: "tuple", ref: type as ts.TypeReference };
    if (checker.isArrayType(type)) {
      const elem = checker.getTypeArguments(type as ts.TypeReference)[0];
      return { k: "array", elem: elem ?? checker.getAnyType() };
    }
    if (hasUnknownKeys(g, type)) {
      return { k: "unsupported", why: "its keys depend on a type parameter" };
    }
    if (hasUnresolvedBase(g, type)) {
      return { k: "unsupported", why: "it extends a type that could not be resolved" };
    }
    const collection = globalTypeName(g, type, COLLECTIONS);
    if (collection) {
      return {
        k: "collection",
        name: collection.endsWith("Map") ? "Map" : "Set",
        args: checker.getTypeArguments(type as ts.TypeReference),
      };
    }
    const instance = globalTypeName(g, type, INSTANCEOF_GLOBALS);
    if (instance) return { k: "instance", name: instance };
    return objectKind(g, type);
  }
  return { k: "unsupported", why: `type kind not supported (flags ${flags})` };
}

function typeStr(g: Gen, type: ts.Type): string {
  return g.ctx.typeChecker.typeToString(type);
}

function unsupported(g: Gen, type: ts.Type, label: string, why: string): ts.Expression {
  g.ctx.reportError(
    g.callExpr,
    `${g.macroName}<...>(): cannot generate a runtime check for type '${typeStr(g, type)}' ` +
      `at ${label}: ${why}. Narrow the type, or validate this part by hand.`
  );
  // Fail closed: if the error is ignored, the generated validator rejects.
  return g.ctx.factory.createFalse();
}

// ============================================================================
// Small AST helpers
// ============================================================================

function and(f: ts.NodeFactory, parts: ts.Expression[]): ts.Expression {
  const real = parts.filter((p) => p.kind !== ts.SyntaxKind.TrueKeyword);
  if (real.length === 0) return f.createTrue();
  return real
    .map((p) => f.createParenthesizedExpression(p) as ts.Expression)
    .reduce((a, b) => f.createBinaryExpression(a, ts.SyntaxKind.AmpersandAmpersandToken, b));
}

function or(f: ts.NodeFactory, parts: ts.Expression[]): ts.Expression {
  if (parts.length === 0) return f.createFalse();
  if (parts.some((p) => p.kind === ts.SyntaxKind.TrueKeyword)) return f.createTrue();
  return parts
    .map((p) => f.createParenthesizedExpression(p) as ts.Expression)
    .reduce((a, b) => f.createBinaryExpression(a, ts.SyntaxKind.BarBarToken, b));
}

function not(f: ts.NodeFactory, e: ts.Expression): ts.Expression {
  return f.createPrefixUnaryExpression(
    ts.SyntaxKind.ExclamationToken,
    f.createParenthesizedExpression(e)
  );
}

function typeofIs(f: ts.NodeFactory, x: ts.Expression, tag: string): ts.Expression {
  return f.createBinaryExpression(
    f.createTypeOfExpression(x),
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    f.createStringLiteral(tag)
  );
}

function strictEq(f: ts.NodeFactory, x: ts.Expression, v: ts.Expression): ts.Expression {
  return f.createBinaryExpression(x, ts.SyntaxKind.EqualsEqualsEqualsToken, v);
}

function isObjectExpr(f: ts.NodeFactory, x: ts.Expression): ts.Expression {
  return and(f, [
    typeofIs(f, x, "object"),
    f.createBinaryExpression(x, ts.SyntaxKind.ExclamationEqualsEqualsToken, f.createNull()),
  ]);
}

/** Whether the file rebinds the global `name` in the scope the macro is called from. */
function isShadowed(g: Gen, name: string, meaning: ts.SymbolFlags): boolean {
  const key = `${meaning}:${name}`;
  let hidden = g.shadowed.get(key);
  if (hidden === undefined) {
    const at = isSyntheticNode(g.callExpr) ? g.ctx.sourceFile : g.callExpr;
    hidden = g.ctx.typeChecker.resolveName(name, at, meaning, true) !== undefined;
    g.shadowed.set(key, hidden);
  }
  return hidden;
}

/** `Name`, or `globalThis.Name` when the file has its own `Name` in scope. */
function globalRef(g: Gen, name: string): ts.Expression {
  const f = g.ctx.factory;
  return isShadowed(g, name, ts.SymbolFlags.Value)
    ? f.createPropertyAccessExpression(f.createIdentifier("globalThis"), name)
    : f.createIdentifier(name);
}

function isArrayExpr(g: Gen, x: ts.Expression): ts.Expression {
  const f = g.ctx.factory;
  return f.createCallExpression(
    f.createPropertyAccessExpression(globalRef(g, "Array"), "isArray"),
    undefined,
    [x]
  );
}

/**
 * `(x as Record<string, unknown>)` / `(x as unknown[])`. The value under test
 * is `unknown`, and TypeScript does not narrow a property path such as
 * `value.addr` from a `typeof … === "object"` test, so every read of a member
 * or element goes through one of these casts to keep the generated code
 * type-correct under strictOutput.
 */
function asRecord(g: Gen, x: ts.Expression): ts.Expression {
  const f = g.ctx.factory;
  const string = f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);
  const unknown = f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
  return f.createParenthesizedExpression(
    f.createAsExpression(
      x,
      isShadowed(g, "Record", ts.SymbolFlags.Type)
        ? f.createTypeLiteralNode([
            f.createIndexSignature(
              undefined,
              [f.createParameterDeclaration(undefined, undefined, "key", undefined, string)],
              unknown
            ),
          ])
        : f.createTypeReferenceNode("Record", [string, unknown])
    )
  );
}

function asArray(f: ts.NodeFactory, x: ts.Expression): ts.Expression {
  return f.createParenthesizedExpression(
    f.createAsExpression(
      x,
      f.createArrayTypeNode(f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword))
    )
  );
}

function lengthOf(f: ts.NodeFactory, x: ts.Expression): ts.Expression {
  return f.createPropertyAccessExpression(x, "length");
}

/** ASCII identifier test for property names (a name check, not code rewriting). */
function isPlainIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

/** `x.name` when `name` is an identifier, otherwise `x["name"]`. */
function memberAccess(g: Gen, x: ts.Expression, name: string): ts.Expression {
  const f = g.ctx.factory;
  const r = asRecord(g, x);
  return isPlainIdentifier(name)
    ? f.createPropertyAccessExpression(r, f.createIdentifier(name))
    : f.createElementAccessExpression(r, f.createStringLiteral(name));
}

function memberLabel(name: string): string {
  return isPlainIdentifier(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
}

/**
 * Properties that have a string name we can read at runtime (skips symbol /
 * #private keys). For a function type, also skips what the standard library
 * declares (reading `Function`'s `caller` throws) and a constructor's
 * `prototype`: its type is the instance type, but the fields of an instance
 * aren't on the prototype object.
 */
function checkableProperties(g: Gen, type: ts.Type): ts.Symbol[] {
  const checker = g.ctx.typeChecker;
  const callable = isCallable(g, type);
  const isConstructor = checker.getSignaturesOfType(type, ts.SignatureKind.Construct).length > 0;
  const fromLibrary = (p: ts.Symbol) =>
    p.declarations?.every((d) => g.ctx.program.isSourceFileDefaultLibrary(d.getSourceFile()));
  return checker.getPropertiesOfType(type).filter((p) => {
    const esc = p.escapedName as string;
    if (esc.startsWith("__@") || esc.startsWith("__#")) return false;
    return !(isConstructor && esc === "prototype") && !(callable && fromLibrary(p));
  });
}

interface IndexCheck {
  readonly type: ts.Type;
  /** Whether the key `k` falls under this signature; undefined when every key does. */
  readonly covers?: (k: ts.Expression) => ts.Expression;
}

/** The index signatures of `type`, each with the test for the keys it covers. */
function indexChecks(g: Gen, type: ts.Type): IndexCheck[] {
  const f = g.ctx.factory;
  const out: IndexCheck[] = [];
  for (const info of g.ctx.typeChecker.getIndexInfosOfType(type)) {
    // `Record<UserId, V>` with `UserId = string & Brand`: the brand has no
    // runtime value, so the primitive parts decide.
    const keys = info.keyType.isIntersection()
      ? info.keyType.types.filter((t) => t.flags & PRIMITIVE_LIKE)
      : [info.keyType];
    if (keys.some((t) => t.flags & ts.TypeFlags.ESSymbolLike)) continue;
    const narrowing = keys.filter((t) => !(t.flags & ts.TypeFlags.String));
    const tests = narrowing.map((t) => keyTest(g, t)).filter((t) => t !== undefined);
    if (tests.length < narrowing.length) {
      uncheckedPattern(g, type, info.keyType);
      // Fail closed: if the error is ignored, any key is rejected.
      out.push({ type: g.ctx.typeChecker.getNeverType() });
    } else if (tests.length === 0) {
      out.push({ type: info.type });
    } else {
      out.push({
        type: info.type,
        covers: (k) =>
          and(
            f,
            tests.map((test) => test(k))
          ),
      });
    }
  }
  return out;
}

type KeyTest = (k: ts.Expression) => ts.Expression;

/** The test for the keys of type `key`; undefined when they can't be told apart. */
function keyTest(g: Gen, key: ts.Type): KeyTest | undefined {
  const f = g.ctx.factory;
  if (key.flags & ts.TypeFlags.TemplateLiteral) {
    return patternTest(g, key as ts.TemplateLiteralType);
  }
  if (!(key.flags & ts.TypeFlags.Number)) return undefined;
  // `(+k).toString() === k`: the keys TypeScript treats as numeric.
  return (k) =>
    strictEq(
      f,
      f.createCallExpression(
        f.createPropertyAccessExpression(
          f.createParenthesizedExpression(
            f.createPrefixUnaryExpression(ts.SyntaxKind.PlusToken, k)
          ),
          "toString"
        ),
        undefined,
        []
      ),
      k
    );
}

function uncheckedPattern(g: Gen, type: ts.Type, key: ts.Type): void {
  const message =
    `${g.macroName}<...>(): cannot check the keys matching ${typeStr(g, key)} in ` +
    `'${typeStr(g, type)}'. Only patterns with one \`string\` or \`number\` placeholder ` +
    `are supported.`;
  if (g.reported.has(message)) return;
  g.reported.add(message);
  g.ctx.reportError(g.callExpr, message);
}

/** A test for `prefix${string}suffix` / `prefix${number}suffix`; undefined for other patterns. */
function patternTest(g: Gen, pattern: ts.TemplateLiteralType): KeyTest | undefined {
  const f = g.ctx.factory;
  if (pattern.types.length !== 1) return undefined;
  const [prefix, suffix] = pattern.texts;
  const isNumber = (pattern.types[0].flags & ts.TypeFlags.Number) !== 0;
  if (!isNumber && !(pattern.types[0].flags & ts.TypeFlags.String)) return undefined;

  const call = (on: ts.Expression, method: string, args: ts.Expression[]) =>
    f.createCallExpression(f.createPropertyAccessExpression(on, method), undefined, args);
  return (k) => {
    const parts: ts.Expression[] = [
      // An empty string is not a number, so `${number}` needs one more character.
      f.createBinaryExpression(
        lengthOf(f, k),
        ts.SyntaxKind.GreaterThanEqualsToken,
        f.createNumericLiteral(prefix.length + suffix.length + (isNumber ? 1 : 0))
      ),
    ];
    if (prefix) parts.push(call(k, "startsWith", [f.createStringLiteral(prefix)]));
    if (suffix) parts.push(call(k, "endsWith", [f.createStringLiteral(suffix)]));
    if (isNumber) {
      const end = f.createBinaryExpression(
        lengthOf(f, k),
        ts.SyntaxKind.MinusToken,
        f.createNumericLiteral(suffix.length)
      );
      const middle = call(k, "slice", [f.createNumericLiteral(prefix.length), end]);
      parts.push(
        call(globalRef(g, "Number"), "isFinite", [
          f.createPrefixUnaryExpression(ts.SyntaxKind.PlusToken, middle),
        ])
      );
    }
    return and(f, parts);
  };
}

/** `xs.every((e) => body(e))` */
function everyExpr(
  f: ts.NodeFactory,
  xs: ts.Expression,
  body: (e: ts.Identifier) => ts.Expression
): ts.Expression {
  const e = f.createUniqueName("e");
  const test = body(e);
  if (test.kind === ts.SyntaxKind.TrueKeyword) return test;
  return f.createCallExpression(f.createPropertyAccessExpression(xs, "every"), undefined, [
    f.createArrowFunction(
      undefined,
      undefined,
      [f.createParameterDeclaration(undefined, undefined, e)],
      undefined,
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      test
    ),
  ]);
}

/**
 * `xs.findIndex((e) => !body(e)) < 0`: every element of an array passes.
 * Unlike `every`, `findIndex` visits holes, which read as `undefined`.
 */
function everyElement(
  f: ts.NodeFactory,
  xs: ts.Expression,
  body: (e: ts.Identifier) => ts.Expression
): ts.Expression {
  const e = f.createUniqueName("e");
  const test = body(e);
  if (test.kind === ts.SyntaxKind.TrueKeyword) return test;
  return f.createBinaryExpression(
    f.createCallExpression(f.createPropertyAccessExpression(xs, "findIndex"), undefined, [
      f.createArrowFunction(
        undefined,
        undefined,
        [f.createParameterDeclaration(undefined, undefined, e)],
        undefined,
        f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        not(f, test)
      ),
    ]),
    ts.SyntaxKind.LessThanToken,
    f.createNumericLiteral(0)
  );
}

function objectKeys(g: Gen, x: ts.Expression): ts.Expression {
  const f = g.ctx.factory;
  return f.createCallExpression(
    f.createPropertyAccessExpression(globalRef(g, "Object"), "keys"),
    undefined,
    [x]
  );
}

/**
 * Without `strictNullChecks` the checker erases `null`/`undefined` from
 * unions (`string | null` is just `string`), so a field the user explicitly
 * declared nullable would wrongly reject `null`. Recover those alternatives
 * from the declared type node. (With strictNullChecks the type itself carries
 * them and this returns nothing.)
 */
function declaredNullish(g: Gen, typeNode: ts.TypeNode | undefined): ts.Expression[] {
  if (g.strictNullChecks || !typeNode) return [];
  let n: ts.TypeNode = typeNode;
  while (ts.isParenthesizedTypeNode(n)) n = n.type;
  const members = ts.isUnionTypeNode(n) ? n.types : [n];
  const out: ts.Expression[] = [];
  for (const m of members) {
    if (ts.isLiteralTypeNode(m) && m.literal.kind === ts.SyntaxKind.NullKeyword) {
      out.push(g.ctx.factory.createNull());
    } else if (m.kind === ts.SyntaxKind.UndefinedKeyword) {
      out.push(g.ctx.factory.createIdentifier("undefined"));
    }
  }
  return out;
}

function propTypeNode(prop: ts.Symbol): ts.TypeNode | undefined {
  const d = prop.valueDeclaration;
  return d && (ts.isPropertySignature(d) || ts.isPropertyDeclaration(d) || ts.isParameter(d))
    ? d.type
    : undefined;
}

function sanitize(s: string): string {
  return s.replace(/[^A-Za-z0-9_$]/g, "_").slice(0, 40) || "T";
}

// ============================================================================
// Predicate layer
// ============================================================================

function pred(
  g: Gen,
  type: ts.Type,
  x: ts.Expression,
  label: string,
  optional = false
): ts.Expression {
  const f = g.ctx.factory;
  if (g.tooDeep || g.depth > MAX_DEPTH)
    return unsupported(g, type, label, "type is nested too deeply");
  const kind = classify(g, type, optional);
  switch (kind.k) {
    case "any":
      return f.createTrue();
    case "never":
      return f.createFalse();
    case "typeof":
      return typeofIs(f, x, kind.tag);
    case "eq":
      return strictEq(f, x, kind.value);
    case "union": {
      const members = collapseBooleans(g, kind.members);
      return or(
        f,
        members.map((m) => (m === "boolean" ? typeofIs(f, x, "boolean") : pred(g, m, x, label)))
      );
    }
    case "intersection-prim":
      return and(
        f,
        kind.members.map((m) => pred(g, m, x, label))
      );
    case "instance":
      return f.createBinaryExpression(x, ts.SyntaxKind.InstanceOfKeyword, globalRef(g, kind.name));
    case "function":
      return typeofIs(f, x, "function");
    case "nonprimitive":
      return or(f, [isObjectExpr(f, x), typeofIs(f, x, "function")]);
    case "unsupported":
      return unsupported(g, type, label, kind.why);
    case "array":
    case "tuple":
    case "collection":
    case "object":
      return structuralPred(g, type, kind, x, label);
  }
}

/** Replace a `true` + `false` literal pair in a union by the `boolean` marker. */
function collapseBooleans(g: Gen, members: readonly ts.Type[]): (ts.Type | "boolean")[] {
  const isBoolLit = (t: ts.Type) => (t.flags & ts.TypeFlags.BooleanLiteral) !== 0;
  const bools = members.filter(isBoolLit);
  if (bools.length < 2) return [...members];
  const out: (ts.Type | "boolean")[] = members.filter((t) => !isBoolLit(t));
  out.push("boolean");
  return out;
}

type StructuralKind = Extract<Kind, { k: "array" | "tuple" | "collection" | "object" }>;

function isStructural(kind: Kind): kind is StructuralKind {
  return kind.k === "array" || kind.k === "tuple" || kind.k === "collection" || kind.k === "object";
}

/** The types whose checks make up the check for a structural type. */
function childTypes(g: Gen, type: ts.Type, kind: StructuralKind): readonly ts.Type[] {
  const checker = g.ctx.typeChecker;
  if (kind.k === "array") return [kind.elem];
  if (kind.k === "tuple") return checker.getTypeArguments(kind.ref);
  if (kind.k === "collection") return kind.args;
  return [
    ...checkableProperties(g, type).map((p) => checker.getTypeOfSymbolAtLocation(p, g.callExpr)),
    ...indexChecks(g, type).map((c) => c.type),
  ];
}

/** Repeated types with at most this many plain checks are cheaper inline than as a call. */
const MAX_INLINE_CHECKS = 3;

/** Fill `g.shared` with the types to emit once, as a hoisted function. */
function findShared(g: Gen, root: ts.Type): void {
  const seen = new Set<ts.Type>();
  const small = new Set<ts.Type>();
  /** Number of plain checks under `type`, or Infinity when it contains a structural type. */
  const visit = (type: ts.Type, depth: number): number => {
    // Stop at once: a type that branches as it expands has 2^MAX_DEPTH parts.
    if (g.tooDeep) return Infinity;
    const kind = classify(g, type);
    if (kind.k === "union") {
      // Only a tagged union has a chain of member checks worth hoisting.
      if (seen.has(type) && findTag(g, nonNullish(kind.members))) g.shared.add(type);
      seen.add(type);
      return kind.members.reduce((n, m) => n + visit(m, depth), 0);
    }
    if (!isStructural(kind)) return 1;
    if (seen.has(type)) {
      if (!small.has(type)) g.shared.add(type);
      return Infinity;
    }
    seen.add(type);
    if (depth > MAX_DEPTH) {
      g.tooDeep = true;
      return Infinity;
    }
    const checks = childTypes(g, type, kind).reduce((n, t) => n + visit(t, depth + 1), 0);
    if (checks <= MAX_INLINE_CHECKS) small.add(type);
    return Infinity;
  };
  visit(root, 0);
}

/** A parameter of a hoisted function. */
function helperParam(
  f: ts.NodeFactory,
  name: ts.Identifier,
  type: ts.TypeNode
): ts.ParameterDeclaration {
  return f.createParameterDeclaration(undefined, undefined, name, undefined, type);
}

/** Array / tuple / object predicates: inline, or a call to the type's hoisted function. */
function structuralPred(
  g: Gen,
  type: ts.Type,
  kind: StructuralKind,
  x: ts.Expression,
  label: string
): ts.Expression {
  const f = g.ctx.factory;
  g.depth++;
  try {
    if (!g.shared.has(type)) return structuralBody(g, type, kind, x, label);
    let name = g.predHelpers.get(type);
    if (!name) {
      name = f.createUniqueName("__is_" + sanitize(typeStr(g, type)));
      // Registered before the body is built, which may refer to it.
      g.predHelpers.set(type, name);
      const v = f.createUniqueName("v");
      g.helpers.push(
        f.createFunctionDeclaration(
          undefined,
          undefined,
          name,
          undefined,
          [helperParam(f, v, f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword))],
          f.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
          f.createBlock([f.createReturnStatement(structuralBody(g, type, kind, v, label))], true)
        )
      );
    }
    return f.createCallExpression(name, undefined, [x]);
  } finally {
    g.depth--;
  }
}

/**
 * Whether values of `type` are plain objects. An interface that extends a
 * built-in, such as `Error`, describes instances of that built-in.
 */
function isPlain(g: Gen, type: ts.Type): boolean {
  if (type.isIntersection()) return type.types.every((t) => isPlain(g, t));
  return classify(g, type).k === "object" && baseTypes(g, type).every((t) => isPlain(g, t));
}

/** Whether `type` has values for arbitrary string keys and is nothing else. */
function isRecord(g: Gen, type: ts.Type): boolean {
  return indexChecks(g, type).some((c) => !c.covers) && isPlain(g, type);
}

/**
 * Whether every property of `type` is optional. TypeScript accepts a value for
 * such a type only if it has a property in common or none at all.
 */
function isWeak(g: Gen, type: ts.Type): boolean {
  if (type.isIntersection()) return type.types.every((t) => isWeak(g, t));
  const all = g.ctx.typeChecker.getPropertiesOfType(type);
  return (
    all.length > 0 &&
    all.every((p) => p.flags & ts.SymbolFlags.Optional) &&
    // A symbol key can't be looked for by name.
    !all.some((p) => (p.escapedName as string).startsWith("__@")) &&
    g.ctx.typeChecker.getIndexInfosOfType(type).length === 0
  );
}

/** `!Array.isArray(x) || ["a", "b"].some((k) => k in x)` */
function notUnrelatedArray(g: Gen, type: ts.Type, x: ts.Expression): ts.Expression {
  const f = g.ctx.factory;
  const k = f.createUniqueName("k");
  const names = checkableProperties(g, type).map((p) => f.createStringLiteral(p.name));
  // Only `#private` properties.
  if (names.length === 0) return not(f, isArrayExpr(g, x));
  const shares = f.createCallExpression(
    f.createPropertyAccessExpression(f.createArrayLiteralExpression(names), "some"),
    undefined,
    [
      f.createArrowFunction(
        undefined,
        undefined,
        [f.createParameterDeclaration(undefined, undefined, k)],
        undefined,
        f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        f.createBinaryExpression(k, ts.SyntaxKind.InKeyword, asArray(f, x))
      ),
    ]
  );
  return or(f, [not(f, isArrayExpr(g, x)), shares]);
}

/**
 * The test for the container itself: a function for a callable type, a
 * non-null object otherwise. A record must be a plain object or a class
 * instance: arrays, `Map`s and dates have no string index signature, but
 * their own keys alone would pass.
 */
function containerExpr(
  g: Gen,
  type: ts.Type,
  kind: Extract<Kind, { k: "object" }>,
  x: ts.Expression
): ts.Expression {
  const f = g.ctx.factory;
  if (kind.callable) return typeofIs(f, x, "function");
  if (isWeak(g, type)) return and(f, [isObjectExpr(f, x), notUnrelatedArray(g, type, x)]);
  if (!isRecord(g, type)) return isObjectExpr(f, x);
  const toString = ["prototype", "toString", "call"].reduce(
    (on, name) => f.createPropertyAccessExpression(on, name),
    globalRef(g, "Object")
  );
  return and(f, [
    isObjectExpr(f, x),
    strictEq(
      f,
      f.createCallExpression(toString, undefined, [x]),
      f.createStringLiteral("[object Object]")
    ),
  ]);
}

/** `"name" in x` */
function hasKey(g: Gen, x: ts.Expression, name: string): ts.Expression {
  const f = g.ctx.factory;
  return f.createBinaryExpression(
    f.createStringLiteral(name),
    ts.SyntaxKind.InKeyword,
    asRecord(g, x)
  );
}

/** Whether reading an absent key would pass the check for `type`. */
function admitsUndefined(type: ts.Type): boolean {
  const flags =
    ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Undefined | ts.TypeFlags.Void;
  return (type.flags & flags) !== 0 || (type.isUnion() && type.types.some(admitsUndefined));
}

/** Whether `prop` needs a test that the key is there, since its value may be undefined. */
function needsKeyTest(g: Gen, prop: ts.Symbol, propType: ts.Type): boolean {
  if (prop.flags & ts.SymbolFlags.Optional) return false;
  return admitsUndefined(propType) || declaredNullish(g, propTypeNode(prop)).some(ts.isIdentifier);
}

/**
 * Whether the type of `prop` may carry the marker for an absent key. In
 * `{ a?: T } & { a: U }` it does, though `a` is required.
 */
function mayBeAbsent(type: ts.Type, prop: ts.Symbol): boolean {
  const optional = (p: ts.Symbol | undefined) => !!p && (p.flags & ts.SymbolFlags.Optional) !== 0;
  return (
    optional(prop) ||
    (type.isIntersection() && type.types.some((t) => optional(t.getProperty(prop.name))))
  );
}

/** The test under which an optional property is not checked further. */
function optionalSkip(g: Gen, x: ts.Expression, name: string): ts.Expression {
  const f = g.ctx.factory;
  return g.exactOptional
    ? not(f, hasKey(g, x, name))
    : strictEq(f, memberAccess(g, x, name), f.createIdentifier("undefined"));
}

/** The test under which optional tuple element `i` is not checked further. */
function optionalElementSkip(
  g: Gen,
  x: ts.Expression,
  element: ts.Expression,
  i: number
): ts.Expression {
  const f = g.ctx.factory;
  return g.exactOptional
    ? f.createBinaryExpression(
        lengthOf(f, asArray(f, x)),
        ts.SyntaxKind.LessThanEqualsToken,
        f.createNumericLiteral(i)
      )
    : strictEq(f, element, f.createIdentifier("undefined"));
}

/**
 * `x`, for reading members after `containerExpr` passed. TypeScript narrows a
 * function to `Function`, which it won't cast to a record directly.
 */
function memberSource(
  g: Gen,
  kind: Extract<Kind, { k: "object" }>,
  x: ts.Expression
): ts.Expression {
  const f = g.ctx.factory;
  return kind.callable
    ? f.createAsExpression(x, f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword))
    : x;
}

function structuralBody(
  g: Gen,
  type: ts.Type,
  kind: StructuralKind,
  x: ts.Expression,
  label: string
): ts.Expression {
  const f = g.ctx.factory;
  const checker = g.ctx.typeChecker;

  if (kind.k === "array") {
    return and(f, [
      isArrayExpr(g, x),
      everyElement(f, asArray(f, x), (e) => pred(g, kind.elem, e, label + "[]")),
    ]);
  }

  if (kind.k === "tuple") {
    const t = tupleInfo(g, kind.ref);
    if ("why" in t) return unsupported(g, type, label, t.why);
    const parts: ts.Expression[] = [
      isArrayExpr(g, x),
      f.createBinaryExpression(
        lengthOf(f, asArray(f, x)),
        ts.SyntaxKind.GreaterThanEqualsToken,
        f.createNumericLiteral(t.minLength)
      ),
    ];
    if (!t.rest) {
      parts.push(
        f.createBinaryExpression(
          lengthOf(f, asArray(f, x)),
          ts.SyntaxKind.LessThanEqualsToken,
          f.createNumericLiteral(t.fixed.length)
        )
      );
    }
    t.fixed.forEach((el, i) => {
      const ex = f.createElementAccessExpression(asArray(f, x), f.createNumericLiteral(i));
      const p = pred(g, el.type, ex, `${label}[${i}]`, el.optional);
      parts.push(el.optional ? or(f, [optionalElementSkip(g, x, ex, i), p]) : p);
    });
    if (t.rest) {
      const restType = t.rest;
      const sliced = f.createCallExpression(
        f.createPropertyAccessExpression(asArray(f, x), "slice"),
        undefined,
        [f.createNumericLiteral(t.fixed.length)]
      );
      parts.push(everyElement(f, sliced, (e) => pred(g, restType, e, `${label}[...]`)));
    }
    return and(f, parts);
  }

  if (kind.k === "collection") {
    const unknowns = kind.args.map(() => f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword));
    const typeName = isShadowed(g, kind.name, ts.SymbolFlags.Type)
      ? f.createQualifiedName(f.createIdentifier("globalThis"), kind.name)
      : f.createIdentifier(kind.name);
    // `Array.from(x.keys())` are a Map's keys or a Set's members.
    const contents = (method: string) => {
      const typed = f.createParenthesizedExpression(
        f.createAsExpression(x, f.createTypeReferenceNode(typeName, unknowns))
      );
      return f.createCallExpression(
        f.createPropertyAccessExpression(globalRef(g, "Array"), "from"),
        undefined,
        [f.createCallExpression(f.createPropertyAccessExpression(typed, method), undefined, [])]
      );
    };
    return and(f, [
      f.createBinaryExpression(x, ts.SyntaxKind.InstanceOfKeyword, globalRef(g, kind.name)),
      ...kind.args.map((arg, i) =>
        everyExpr(f, contents(i === 0 ? "keys" : "values"), (e) =>
          pred(g, arg, e, `${label}<${kind.name} ${i === 0 ? "key" : "value"}>`)
        )
      ),
    ]);
  }

  // Plain object.
  const parts: ts.Expression[] = [containerExpr(g, type, kind, x)];
  const source = memberSource(g, kind, x);
  for (const prop of checkableProperties(g, type)) {
    const propType = checker.getTypeOfSymbolAtLocation(prop, g.callExpr);
    const acc = memberAccess(g, source, prop.name);
    const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
    const p = pred(g, propType, acc, label + memberLabel(prop.name), mayBeAbsent(type, prop));
    const extra = declaredNullish(g, propTypeNode(prop)).map((v) => strictEq(f, acc, v));
    if (optional) extra.unshift(optionalSkip(g, source, prop.name));
    const value = extra.length > 0 ? or(f, [...extra, p]) : p;
    parts.push(
      needsKeyTest(g, prop, propType) ? and(f, [hasKey(g, source, prop.name), value]) : value
    );
  }
  const indexes = indexChecks(g, type);
  if (indexes.length > 0) {
    parts.push(
      everyExpr(f, objectKeys(g, asRecord(g, source)), (k) =>
        and(
          f,
          indexes.map(({ type: valueType, covers }) => {
            const member = f.createElementAccessExpression(asRecord(g, source), k);
            const p = pred(g, valueType, member, label + "[key]");
            return covers ? or(f, [not(f, covers(k)), p]) : p;
          })
        )
      )
    );
  }
  return and(f, parts);
}

interface TupleShape {
  fixed: { type: ts.Type; optional: boolean }[];
  rest?: ts.Type;
  minLength: number;
}

function tupleInfo(g: Gen, ref: ts.TypeReference): TupleShape | { why: string } {
  const target = ref.target as ts.TupleType;
  const args = g.ctx.typeChecker.getTypeArguments(ref);
  const flags = target.elementFlags;
  const fixed: TupleShape["fixed"] = [];
  let rest: ts.Type | undefined;
  for (let i = 0; i < flags.length; i++) {
    const fl = flags[i];
    if (fl & ts.ElementFlags.Variadic) return { why: "variadic tuple elements" };
    if (fl & ts.ElementFlags.Rest) {
      if (i !== flags.length - 1) return { why: "tuple rest element that is not last" };
      rest = args[i];
    } else {
      fixed.push({ type: args[i], optional: (fl & ts.ElementFlags.Optional) !== 0 });
    }
  }
  return { fixed, rest, minLength: target.minLength };
}

// ============================================================================
// Error-reporting layer
// ============================================================================

function errorPush(f: ts.NodeFactory, pathExpr: ts.Expression, message: string): ts.Statement {
  return f.createExpressionStatement(
    f.createCallExpression(
      f.createPropertyAccessExpression(f.createIdentifier("errors"), "push"),
      undefined,
      [
        f.createObjectLiteralExpression([
          f.createPropertyAssignment(f.createIdentifier("path"), pathExpr),
          f.createPropertyAssignment(f.createIdentifier("message"), f.createStringLiteral(message)),
        ]),
      ]
    )
  );
}

function appendPath(
  f: ts.NodeFactory,
  pathExpr: ts.Expression,
  suffix: ts.Expression
): ts.Expression {
  return f.createBinaryExpression(pathExpr, ts.SyntaxKind.PlusToken, suffix);
}

function predCheck(
  g: Gen,
  type: ts.Type,
  x: ts.Expression,
  pathExpr: ts.Expression,
  label: string,
  optional = false
): ts.Statement[] {
  const f = g.ctx.factory;
  const p = pred(g, type, x, label, optional);
  if (p.kind === ts.SyntaxKind.TrueKeyword) return [];
  const kind = classify(g, type, optional);
  const message = kind.k === "typeof" ? `expected ${kind.tag}` : `expected ${typeStr(g, type)}`;
  return [f.createIfStatement(not(f, p), f.createBlock([errorPush(f, pathExpr, message)], true))];
}

/** A call to the function that holds the checks of a type in `g.shared`. */
function hoistedChecks(
  g: Gen,
  type: ts.Type,
  x: ts.Expression,
  pathExpr: ts.Expression,
  body: (v: ts.Identifier, path: ts.Identifier) => ts.Statement[]
): ts.Statement[] {
  const f = g.ctx.factory;
  let name = g.checkHelpers.get(type);
  if (!name) {
    name = f.createUniqueName("__check_" + sanitize(typeStr(g, type)));
    // Registered before the body is built, which may refer to it.
    g.checkHelpers.set(type, name);
    const v = f.createUniqueName("v");
    const path = f.createUniqueName("path");
    g.helpers.push(
      f.createFunctionDeclaration(
        undefined,
        undefined,
        name,
        undefined,
        [
          helperParam(f, v, f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword)),
          helperParam(f, path, f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)),
          helperParam(f, f.createIdentifier("errors"), errorsType(f)),
        ],
        f.createKeywordTypeNode(ts.SyntaxKind.VoidKeyword),
        f.createBlock(body(v, path), true)
      )
    );
  }
  return [
    f.createExpressionStatement(
      f.createCallExpression(name, undefined, [x, pathExpr, f.createIdentifier("errors")])
    ),
  ];
}

/** A property whose value tells the members of a union apart. */
interface UnionTag {
  readonly name: string;
  readonly members: readonly { type: ts.Type; values: readonly ts.Expression[] }[];
}

function nonNullish(members: readonly ts.Type[]): ts.Type[] {
  const nullish = ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Null;
  return members.filter((m) => !(m.flags & nullish));
}

/** The first property that is required in every member, with literal values no two members share. */
function findTag(g: Gen, members: readonly ts.Type[]): UnionTag | undefined {
  if (members.length < 2 || g.tooDeep) return undefined;
  for (const member of members) {
    const kind = classify(g, member);
    if (kind.k !== "object" || kind.callable) return undefined;
  }
  for (const { name } of checkableProperties(g, members[0])) {
    const seen = new Set<string>();
    const tagged = members.map((type) => {
      const prop = checkableProperties(g, type).find((p) => p.name === name);
      const values = prop && literalValues(g, prop);
      const keys = values?.map(literalKey);
      if (!values || keys?.some((k) => seen.has(k))) return undefined;
      keys?.forEach((k) => seen.add(k));
      return { type, values };
    });
    if (tagged.every((t) => t !== undefined)) return { name, members: tagged };
  }
  return undefined;
}

/** The values of a required property whose type is a literal or a union of literals. */
function literalValues(g: Gen, prop: ts.Symbol): ts.Expression[] | undefined {
  if (prop.flags & ts.SymbolFlags.Optional) return undefined;
  // Without strictNullChecks the property also accepts values its type doesn't show.
  if (declaredNullish(g, propTypeNode(prop)).length > 0) return undefined;
  const kind = classify(g, g.ctx.typeChecker.getTypeOfSymbolAtLocation(prop, g.callExpr));
  const kinds = kind.k === "union" ? kind.members.map((m) => classify(g, m)) : [kind];
  const values = kinds.map((k) => (k.k === "eq" ? k.value : undefined));
  return values.every((v) => v !== undefined) ? values : undefined;
}

/** Equal for two literals exactly when their values are. */
function literalKey(value: ts.Expression): string {
  if (ts.isPrefixUnaryExpression(value)) {
    const key = literalKey(value.operand);
    // `-0 === 0`
    return key === literalKey(ts.factory.createNumericLiteral(0)) ? key : `-${key}`;
  }
  return `${value.kind}:${ts.isLiteralExpression(value) ? value.text : ""}`;
}

/** The checks of the member that the tag selects, or one error for the whole union. */
function taggedChecks(
  g: Gen,
  type: ts.Type,
  tag: UnionTag,
  x: ts.Expression,
  pathExpr: ts.Expression,
  label: string
): ts.Statement[] {
  const f = g.ctx.factory;
  const noMatch = () =>
    f.createBlock([errorPush(f, pathExpr, `expected ${typeStr(g, type)}`)], true);
  const select = tag.members.reduceRight<ts.Statement>((otherwise, member) => {
    const matches = member.values.map((v) => strictEq(f, memberAccess(g, x, tag.name), v));
    const details = checks(g, member.type, x, pathExpr, label);
    return f.createIfStatement(or(f, matches), f.createBlock(details, true), otherwise);
  }, noMatch());
  return [f.createIfStatement(not(f, isObjectExpr(f, x)), noMatch(), select)];
}

function checks(
  g: Gen,
  type: ts.Type,
  x: ts.Expression,
  pathExpr: ts.Expression,
  label: string,
  optional = false
): ts.Statement[] {
  const f = g.ctx.factory;
  const kind = classify(g, type, optional);

  // `T | undefined` / `T | null` with a single structural `T`, or a union told
  // apart by a tag: report the detailed errors of the member that applies.
  if (kind.k === "union") {
    const rest = nonNullish(kind.members);
    const nullish = kind.members.filter((m) => !rest.includes(m));
    if (rest.length === 1 && nullish.length === 0) {
      return checks(g, rest[0], x, pathExpr, label);
    }
    let details: ts.Statement[] | undefined;
    if (rest.length === 1 && isStructural(classify(g, rest[0]))) {
      details = checks(g, rest[0], x, pathExpr, label);
    } else {
      const tag = findTag(g, rest);
      if (tag) {
        const tagged = (v: ts.Expression, path: ts.Expression) =>
          taggedChecks(g, type, tag, v, path, label);
        details = g.shared.has(type)
          ? hoistedChecks(g, type, x, pathExpr, tagged)
          : tagged(x, pathExpr);
      }
    }
    if (!details) return predCheck(g, type, x, pathExpr, label, optional);
    if (nullish.length === 0) return details;
    const absent = nullish.map((n) => pred(g, n, x, label));
    return [f.createIfStatement(not(f, or(f, absent)), f.createBlock(details, true))];
  }

  if (!isStructural(kind) || kind.k === "collection" || g.tooDeep || g.depth > MAX_DEPTH) {
    return predCheck(g, type, x, pathExpr, label, optional);
  }
  g.depth++;
  try {
    if (!g.shared.has(type)) return structuralChecks(g, type, kind, x, pathExpr, label);
    return hoistedChecks(g, type, x, pathExpr, (v, path) =>
      structuralChecks(g, type, kind, v, path, label)
    );
  } finally {
    g.depth--;
  }
}

function structuralChecks(
  g: Gen,
  type: ts.Type,
  kind: Exclude<StructuralKind, { k: "collection" }>,
  x: ts.Expression,
  pathExpr: ts.Expression,
  label: string
): ts.Statement[] {
  const f = g.ctx.factory;
  if (kind.k === "array") {
    const i = f.createUniqueName("i");
    const elemChecks = checks(
      g,
      kind.elem,
      f.createElementAccessExpression(asArray(f, x), i),
      appendPath(
        f,
        pathExpr,
        f.createBinaryExpression(
          f.createStringLiteral("["),
          ts.SyntaxKind.PlusToken,
          f.createBinaryExpression(i, ts.SyntaxKind.PlusToken, f.createStringLiteral("]"))
        )
      ),
      label + "[]"
    );
    const elseBlock =
      elemChecks.length > 0
        ? f.createBlock(
            [
              f.createForStatement(
                f.createVariableDeclarationList(
                  [f.createVariableDeclaration(i, undefined, undefined, f.createNumericLiteral(0))],
                  ts.NodeFlags.Let
                ),
                f.createBinaryExpression(
                  i,
                  ts.SyntaxKind.LessThanToken,
                  lengthOf(f, asArray(f, x))
                ),
                f.createPostfixUnaryExpression(i, ts.SyntaxKind.PlusPlusToken),
                f.createBlock(elemChecks, true)
              ),
            ],
            true
          )
        : undefined;
    return [
      f.createIfStatement(
        not(f, isArrayExpr(g, x)),
        f.createBlock([errorPush(f, pathExpr, "expected array")], true),
        elseBlock
      ),
    ];
  }

  if (kind.k === "tuple") {
    const t = tupleInfo(g, kind.ref);
    if ("why" in t) {
      return predCheck(g, type, x, pathExpr, label);
    }
    const shape: ts.Expression[] = [
      isArrayExpr(g, x),
      f.createBinaryExpression(
        lengthOf(f, asArray(f, x)),
        ts.SyntaxKind.GreaterThanEqualsToken,
        f.createNumericLiteral(t.minLength)
      ),
    ];
    if (!t.rest) {
      shape.push(
        f.createBinaryExpression(
          lengthOf(f, asArray(f, x)),
          ts.SyntaxKind.LessThanEqualsToken,
          f.createNumericLiteral(t.fixed.length)
        )
      );
    }
    const inner: ts.Statement[] = [];
    t.fixed.forEach((el, idx) => {
      const ex = f.createElementAccessExpression(asArray(f, x), f.createNumericLiteral(idx));
      const c = checks(
        g,
        el.type,
        ex,
        appendPath(f, pathExpr, f.createStringLiteral(`[${idx}]`)),
        `${label}[${idx}]`,
        el.optional
      );
      if (c.length === 0) return;
      inner.push(
        el.optional
          ? f.createIfStatement(not(f, optionalElementSkip(g, x, ex, idx)), f.createBlock(c, true))
          : f.createBlock(c, true)
      );
    });
    if (t.rest) {
      const restType = t.rest;
      const restPred = everyElement(
        f,
        f.createCallExpression(
          f.createPropertyAccessExpression(asArray(f, x), "slice"),
          undefined,
          [f.createNumericLiteral(t.fixed.length)]
        ),
        (e) => pred(g, restType, e, `${label}[...]`)
      );
      inner.push(
        f.createIfStatement(
          not(f, restPred),
          f.createBlock(
            [errorPush(f, pathExpr, `expected rest elements of ${typeStr(g, restType)}`)],
            true
          )
        )
      );
    }
    return [
      f.createIfStatement(
        not(f, and(f, shape)),
        f.createBlock([errorPush(f, pathExpr, `expected ${typeStr(g, type)}`)], true),
        inner.length > 0 ? f.createBlock(inner, true) : undefined
      ),
    ];
  }

  // Plain object: property checks only run once `x` is known to be a non-null object.
  const inner: ts.Statement[] = [];
  const source = memberSource(g, kind, x);
  for (const prop of checkableProperties(g, type)) {
    const propType = g.ctx.typeChecker.getTypeOfSymbolAtLocation(prop, g.callExpr);
    const acc = memberAccess(g, source, prop.name);
    const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
    const c = checks(
      g,
      propType,
      acc,
      appendPath(f, pathExpr, f.createStringLiteral(memberLabel(prop.name))),
      label + memberLabel(prop.name),
      mayBeAbsent(type, prop)
    );
    const skip = declaredNullish(g, propTypeNode(prop)).map((v) => strictEq(f, acc, v));
    if (optional) skip.unshift(optionalSkip(g, source, prop.name));
    const value =
      skip.length > 0 && c.length > 0
        ? [f.createIfStatement(not(f, or(f, skip)), f.createBlock(c, true))]
        : c;
    if (needsKeyTest(g, prop, propType)) {
      const propPath = appendPath(f, pathExpr, f.createStringLiteral(memberLabel(prop.name)));
      inner.push(
        f.createIfStatement(
          not(f, hasKey(g, source, prop.name)),
          f.createBlock([errorPush(f, propPath, "missing required key")], true),
          value.length > 0 ? f.createBlock(value, true) : undefined
        )
      );
    } else {
      inner.push(...value);
    }
  }
  const indexes = indexChecks(g, type);
  if (indexes.length > 0) {
    const k = f.createUniqueName("k");
    const keyPath = appendPath(
      f,
      pathExpr,
      f.createBinaryExpression(
        f.createStringLiteral("["),
        ts.SyntaxKind.PlusToken,
        f.createBinaryExpression(
          f.createCallExpression(
            f.createPropertyAccessExpression(globalRef(g, "JSON"), "stringify"),
            undefined,
            [k]
          ),
          ts.SyntaxKind.PlusToken,
          f.createStringLiteral("]")
        )
      )
    );
    const perKey = indexes.flatMap(({ type: valueType, covers }) => {
      const member = f.createElementAccessExpression(asRecord(g, source), k);
      const c = checks(g, valueType, member, keyPath, label + "[key]");
      return covers && c.length > 0 ? [f.createIfStatement(covers(k), f.createBlock(c, true))] : c;
    });
    if (perKey.length > 0) {
      inner.push(
        f.createForOfStatement(
          undefined,
          f.createVariableDeclarationList([f.createVariableDeclaration(k)], ts.NodeFlags.Const),
          objectKeys(g, asRecord(g, source)),
          f.createBlock(perKey, true)
        )
      );
    }
  }
  return [
    f.createIfStatement(
      not(f, containerExpr(g, type, kind, x)),
      f.createBlock(
        [errorPush(f, pathExpr, kind.callable ? "expected function" : "expected object")],
        true
      ),
      inner.length > 0 ? f.createBlock(inner, true) : undefined
    ),
  ];
}

// ============================================================================
// Macro plumbing
// ============================================================================

function newGen(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  macroName: string,
  root: ts.Type
): Gen {
  const g: Gen = {
    ctx,
    callExpr,
    macroName,
    helpers: [],
    shared: new Set(),
    predHelpers: new Map(),
    checkHelpers: new Map(),
    shadowed: new Map(),
    reported: new Set(),
    strictNullChecks: !!(
      ctx.program.getCompilerOptions().strictNullChecks ?? ctx.program.getCompilerOptions().strict
    ),
    exactOptional: ctx.program.getCompilerOptions().exactOptionalPropertyTypes === true,
    depth: 0,
    tooDeep: false,
  };
  findShared(g, root);
  return g;
}

function valueParam(f: ts.NodeFactory): ts.ParameterDeclaration {
  return f.createParameterDeclaration(
    undefined,
    undefined,
    f.createIdentifier("value"),
    undefined,
    f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
  );
}

/** `{ path: string; message: string }[]` */
function errorsType(f: ts.NodeFactory): ts.TypeNode {
  const field = (name: string) =>
    f.createPropertySignature(
      undefined,
      name,
      undefined,
      f.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)
    );
  return f.createArrayTypeNode(f.createTypeLiteralNode([field("path"), field("message")]));
}

/** `const errors: { path: string; message: string }[] = [];` */
function errorsDecl(f: ts.NodeFactory): ts.Statement {
  return f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList(
      [
        f.createVariableDeclaration(
          "errors",
          undefined,
          errorsType(f),
          f.createArrayLiteralExpression([])
        ),
      ],
      ts.NodeFlags.Const
    )
  );
}

/**
 * Wrap the validator arrow so hoisted functions are defined once:
 * `(() => { function __is_T(v) {...} return <arrow>; })()`.
 */
function withHelpers(g: Gen, arrow: ts.Expression): ts.Expression {
  if (g.helpers.length === 0) return arrow;
  const f = g.ctx.factory;
  return f.createCallExpression(
    f.createParenthesizedExpression(
      f.createArrowFunction(
        undefined,
        undefined,
        [],
        undefined,
        f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        f.createBlock([...g.helpers, f.createReturnStatement(arrow)], true)
      )
    ),
    undefined,
    []
  );
}

/** Top-level predicate, honouring nullish alternatives lost without strictNullChecks. */
function topPred(g: Gen, typeNode: ts.TypeNode, type: ts.Type, x: ts.Expression): ts.Expression {
  const f = g.ctx.factory;
  const extra = declaredNullish(g, typeNode).map((v) => strictEq(f, x, v));
  const p = pred(g, type, x, "$");
  return extra.length > 0 ? or(f, [...extra, p]) : p;
}

/** Top-level checks, honouring nullish alternatives lost without strictNullChecks. */
function topChecks(g: Gen, typeNode: ts.TypeNode, type: ts.Type, x: ts.Expression): ts.Statement[] {
  const f = g.ctx.factory;
  const c = checks(g, type, x, f.createStringLiteral("$"), "$");
  const skip = declaredNullish(g, typeNode).map((v) => strictEq(f, x, v));
  return skip.length > 0 && c.length > 0
    ? [f.createIfStatement(not(f, or(f, skip)), f.createBlock(c, true))]
    : c;
}

function getTargetType(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  name: string
): { typeNode: ts.TypeNode; type: ts.Type } | undefined {
  const typeArgs = callExpr.typeArguments;
  if (!typeArgs || typeArgs.length !== 1) {
    ctx.reportError(callExpr, `${name} requires exactly one type argument`);
    return undefined;
  }
  return { typeNode: typeArgs[0], type: ctx.typeChecker.getTypeFromTypeNode(typeArgs[0]) };
}

/** The module every validate macro is exported from (its registry identity). */
const VALIDATE_MODULE = "@typesugar/validate";

/**
 * `name<T>()` takes no arguments; `name<T>(value)` takes exactly one. More is
 * a compile-time error — the extra arguments used to be silently dropped.
 */
function checkArity(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  name: string,
  args: readonly ts.Expression[]
): boolean {
  if (args.length <= 1) return true;
  ctx.reportError(
    callExpr,
    `${name}<T>() takes no arguments or one value to check: \`${name}<T>()\` returns a ` +
      `reusable function, \`${name}<T>(value)\` checks \`value\` immediately.`
  );
  return false;
}

/**
 * `name<T>()` is the generated function itself; `name<T>(value)` applies it
 * to `value` on the spot (`(fn)(value)`), evaluating `value` exactly once.
 */
function applyToArgument(
  ctx: MacroContext,
  fn: ts.Expression,
  args: readonly ts.Expression[]
): ts.Expression {
  if (args.length === 0) return fn;
  const f = ctx.factory;
  return f.createCallExpression(f.createParenthesizedExpression(fn), undefined, [args[0]]);
}

// ============================================================================
// validate<T>()
// ============================================================================

export const validateMacro = defineExpressionMacro({
  name: "validate",
  module: VALIDATE_MODULE,
  description: "Generate a runtime validator returning ValidatedNel",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const f = ctx.factory;
    if (!checkArity(ctx, callExpr, "validate", args)) return callExpr;
    const target = getTargetType(ctx, callExpr, "validate");
    if (!target) return callExpr;
    const g = newGen(ctx, callExpr, "validate", target.type);
    const value = f.createIdentifier("value");
    const body = topChecks(g, target.typeNode, target.type, value);

    // Invalid carries a NonEmptyList (`{ head, tail }`, Nil = null), exactly
    // the @typesugar/fp ValidatedNel runtime shape:
    //   errors.reduceRight((tail, head) => ({ head, tail }), null)
    const tail = f.createUniqueName("tail");
    const head = f.createUniqueName("head");
    const nel = f.createCallExpression(
      f.createPropertyAccessExpression(f.createIdentifier("errors"), "reduceRight"),
      [f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword)],
      [
        f.createArrowFunction(
          undefined,
          undefined,
          [
            f.createParameterDeclaration(undefined, undefined, tail),
            f.createParameterDeclaration(undefined, undefined, head),
          ],
          undefined,
          f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
          f.createParenthesizedExpression(
            f.createObjectLiteralExpression([
              f.createPropertyAssignment("head", head),
              f.createPropertyAssignment("tail", tail),
            ])
          )
        ),
        f.createNull(),
      ]
    );

    const arrow = f.createArrowFunction(
      undefined,
      undefined,
      [valueParam(f)],
      undefined,
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createBlock(
        [
          errorsDecl(f),
          ...body,
          f.createReturnStatement(
            f.createConditionalExpression(
              f.createBinaryExpression(
                lengthOf(f, f.createIdentifier("errors")),
                ts.SyntaxKind.EqualsEqualsEqualsToken,
                f.createNumericLiteral(0)
              ),
              f.createToken(ts.SyntaxKind.QuestionToken),
              f.createObjectLiteralExpression([
                f.createPropertyAssignment("value", f.createAsExpression(value, target.typeNode)),
              ]),
              f.createToken(ts.SyntaxKind.ColonToken),
              f.createObjectLiteralExpression([f.createPropertyAssignment("error", nel)])
            )
          ),
        ],
        true
      )
    );
    return applyToArgument(ctx, withHelpers(g, arrow), args);
  },
});

// ============================================================================
// is<T>()
// ============================================================================

export const isMacro = defineExpressionMacro({
  name: "is",
  module: VALIDATE_MODULE,
  description: "Generate a boolean type guard function",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const f = ctx.factory;
    if (!checkArity(ctx, callExpr, "is", args)) return callExpr;
    const target = getTargetType(ctx, callExpr, "is");
    if (!target) return callExpr;
    const g = newGen(ctx, callExpr, "is", target.type);
    const value = f.createIdentifier("value");
    const test = topPred(g, target.typeNode, target.type, value);

    const arrow = f.createArrowFunction(
      undefined,
      undefined,
      [valueParam(f)],
      f.createTypePredicateNode(undefined, f.createIdentifier("value"), target.typeNode),
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createBlock([f.createReturnStatement(test)], true)
    );
    return applyToArgument(ctx, withHelpers(g, arrow), args);
  },
});

// ============================================================================
// assert<T>()
// ============================================================================

/** Shared by `assert<T>()` and its alias `assertType<T>()`; `name` is used in diagnostics. */
function expandAssert(name: string) {
  return (
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression => {
    const f = ctx.factory;
    if (!checkArity(ctx, callExpr, name, args)) return callExpr;
    const target = getTargetType(ctx, callExpr, name);
    if (!target) return callExpr;
    const g = newGen(ctx, callExpr, name, target.type);
    const value = f.createIdentifier("value");
    const body = topChecks(g, target.typeNode, target.type, value);

    const arrow = f.createArrowFunction(
      undefined,
      undefined,
      [valueParam(f)],
      undefined,
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createBlock(
        [
          errorsDecl(f),
          ...body,
          f.createIfStatement(
            f.createBinaryExpression(
              lengthOf(f, f.createIdentifier("errors")),
              ts.SyntaxKind.GreaterThanToken,
              f.createNumericLiteral(0)
            ),
            f.createBlock([
              f.createThrowStatement(
                f.createNewExpression(
                  ctx.ensureImport("ValidationFailedError", VALIDATE_MODULE),
                  undefined,
                  [f.createIdentifier("errors")]
                )
              ),
            ])
          ),
          f.createReturnStatement(f.createAsExpression(value, target.typeNode)),
        ],
        true
      )
    );
    return applyToArgument(ctx, withHelpers(g, arrow), args);
  };
}

export const assertMacro = defineExpressionMacro({
  name: "assert",
  module: VALIDATE_MODULE,
  description: "Generate an assertion function",
  expand: expandAssert("assert"),
});

// ============================================================================
// assertType<T>() — alias of assert<T>()
// ============================================================================

/**
 * `assertType<T>()` / `assertType<T>(value)`: exactly `assert<T>()` under the
 * name typescript-is and typia v2 use, so a file can import it next to
 * @typesugar/testing's `assert(cond)` without aliasing.
 */
export const assertTypeMacro = defineExpressionMacro({
  name: "assertType",
  module: VALIDATE_MODULE,
  description: "Generate an assertion function (alias of assert<T>())",
  expand: expandAssert("assertType"),
});

export function register(): void {
  globalRegistry.register(validateMacro);
  globalRegistry.register(isMacro);
  globalRegistry.register(assertMacro);
  globalRegistry.register(assertTypeMacro);
}

// Auto-register on import (the transformer loads this entry for its side effects).
register();
