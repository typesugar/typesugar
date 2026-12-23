/**
 * Compile-Time Reflection Macros
 *
 * Provides compile-time type introspection capabilities, allowing you to
 * examine types, generate code based on type information, and more.
 *
 * Inspired by:
 * - Rust's proc_macro with derive
 * - Java/C# reflection but at compile time
 * - Zig's @typeInfo
 *
 * @example
 * ```typescript
 * /** @reflect *\/
 * interface User {
 *   id: number;
 *   name: string;
 *   email: string;
 * }
 *
 * // Get metadata at compile time
 * const userMeta = typeInfo<User>();
 * // { name: "User", fields: [{ name: "id", type: "number" }, ...] }
 *
 * // Generate a validator
 * const validateUser = validator<User>();
 * ```
 */

import * as ts from "typescript";
import { defineExpressionMacro, defineAttributeMacro, globalRegistry } from "@typesugar/core";
import { MacroContext, AttributeTarget, isSyntheticNode } from "@typesugar/core";

const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
const dummySource = ts.createSourceFile("__dummy__.ts", "", ts.ScriptTarget.Latest);

/**
 * Safely get the text of a node, handling synthetic nodes that lack source
 * file position information.
 */
function safeGetText(node: ts.Node): string {
  // Printing, not checker calls: the printer gives the same text getText()
  // would (a node outside a parsed file has no text to get), and a node it
  // can't print is not one a declaration's annotation can be.
  if (!isSyntheticNode(node)) {
    try {
      return node.getText();
    } catch {
      // Fall through to printer
    }
  }
  try {
    return printer.printNode(ts.EmitHint.Unspecified, node, dummySource);
  } catch {
    return "unknown";
  }
}

// ============================================================================
// Type Information Structures
// ============================================================================

export interface TypeInfo {
  name: string;
  kind:
    | "interface"
    | "class"
    | "type"
    | "enum"
    | "primitive"
    | "union"
    | "intersection"
    | "array"
    | "tuple"
    | "function";
  fields?: FieldInfo[];
  methods?: MethodInfo[];
  typeParameters?: string[];
  extends?: string[];
  modifiers?: string[];
  variants?: string[];
}

export interface FieldInfo {
  name: string;
  type: string;
  optional: boolean;
  readonly: boolean;
  defaultValue?: string;
}

export interface MethodInfo {
  name: string;
  parameters: ParameterInfo[];
  returnType: string;
  isAsync: boolean;
  isStatic: boolean;
}

export interface ParameterInfo {
  name: string;
  type: string;
  optional: boolean;
  defaultValue?: string;
}

// ============================================================================
// @reflect Attribute Macro
// ============================================================================

export const reflectAttribute = defineAttributeMacro({
  name: "reflect",
  cacheable: false, // depends on the checker's view of the type, not just the call text
  module: "typesugar",
  description: "Enable compile-time reflection for a type",
  validTargets: ["interface", "class", "type"] as AttributeTarget[],
  form: "tag",

  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Declaration,
    _args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    if (
      !ts.isInterfaceDeclaration(target) &&
      !ts.isClassDeclaration(target) &&
      !ts.isTypeAliasDeclaration(target)
    ) {
      return target;
    }
    const name = target.name?.text ?? "Anonymous";
    const failures = new ReflectFailures();
    const type = failures.attempt("every field and method", () =>
      ctx.typeChecker.getTypeAtLocation(target)
    );
    const info: TypeInfo = {
      ...(type
        ? buildTypeInfo(ctx.typeChecker, type, name, target, failures)
        : { name, kind: declaredKind(target), fields: [], methods: [] }),
      typeParameters: target.typeParameters?.map((tp) => tp.name.text) ?? [],
    };
    failures.report(ctx, target, `@reflect on '${name}'`);

    // INTENTIONALLY UNHYGIENIC: The meta variable name is part of the public reflect API.
    // Users may reference this name directly (e.g., `__User_meta__`).
    const factory = ctx.factory;
    const metaDecl = factory.createVariableStatement(
      [factory.createModifier(ts.SyntaxKind.ExportKeyword)],
      factory.createVariableDeclarationList(
        [
          factory.createVariableDeclaration(
            `__${name}_meta__`,
            undefined,
            undefined,
            typeInfoLiteral(factory, info)
          ),
        ],
        ts.NodeFlags.Const
      )
    );
    return [target, metaDecl];
  },
});

/**
 * The display type of a field: the checker's type of the property. An optional
 * one is shown without the `undefined` its `?` adds (`age?: number` is
 * "number", with `optional: true` beside it), but with one its annotation has.
 */
function fieldTypeString(checker: ts.TypeChecker, prop: ts.Symbol, location: ts.Node): string {
  const decl = prop.getDeclarations()?.[0];
  const type = checker.getTypeOfSymbolAtLocation(prop, decl ?? location);
  if (!(prop.flags & ts.SymbolFlags.Optional)) return typeText(checker, type);
  const annotation =
    decl &&
    (ts.isPropertySignature(decl) || ts.isPropertyDeclaration(decl)) &&
    !isSyntheticNode(decl)
      ? decl.type
      : undefined;
  if (annotation) {
    const declared = checker.getTypeFromTypeNode(annotation);
    // A mapped or combined type's field keeps the declaration of the type it
    // comes from, whose annotation then has another type.
    if (sameApartFromUndefined(declared, type)) return typeText(checker, declared);
  }
  // Without a value declaration the field is computed, and the annotation isn't its own.
  const own = prop.valueDeclaration ? annotation : undefined;
  return optionalTypeString(checker, type, !!own && declaresUndefined(checker, own));
}

function isUndefined(type: ts.Type): boolean {
  return (type.flags & ts.TypeFlags.Undefined) !== 0;
}

function definedMembers(type: ts.Type): ts.Type[] {
  return (type.isUnion() ? type.types : [type]).filter((t) => !isUndefined(t));
}

function sameApartFromUndefined(a: ts.Type, b: ts.Type): boolean {
  const members = new Set(definedMembers(a));
  const others = definedMembers(b);
  return others.length === members.size && others.every((t) => members.has(t));
}

function declaresUndefined(checker: ts.TypeChecker, annotation: ts.TypeNode): boolean {
  const declared = checker.getTypeFromTypeNode(annotation);
  return isUndefined(declared) || (declared.isUnion() && declared.types.some(isUndefined));
}

/**
 * The type of an optional member (a field, a method's parameter) as the checker
 * has it where it is instantiated (`label?: T` of `Box<number>`: `number |
 * undefined` under strict), without the `undefined` unless `keepUndefined`.
 *
 * The rest of the union is printed from the checker's own type node for it
 * (`typeToTypeNode`, its `undefined` member left out), so it reads as
 * `typeToString` would print it (`boolean`, not `false | true`).
 */
function optionalTypeString(
  checker: ts.TypeChecker,
  instantiated: ts.Type,
  keepUndefined: boolean
): string {
  if (!keepUndefined && instantiated.isUnion()) {
    const rest = definedMembers(instantiated);
    if (rest.length === 1) return typeText(checker, rest[0]);
    if (rest.length > 1) {
      const node = checker.typeToTypeNode(instantiated, undefined, TYPE_STRING_FLAGS);
      if (node && ts.isUnionTypeNode(node)) {
        const kept = node.types.filter((t) => t.kind !== ts.SyntaxKind.UndefinedKeyword);
        if (kept.length > 0 && kept.length < node.types.length) {
          const printed = kept.length === 1 ? kept[0] : ts.factory.createUnionTypeNode(kept);
          return typePrinter.printNode(ts.EmitHint.Unspecified, printed, printFile);
        }
      }
    }
  }
  return typeText(checker, instantiated);
}

/** `type` as the checker prints it, however long: metadata with "... 28 more ..." in it is no use. */
function typeText(checker: ts.TypeChecker, type: ts.Type): string {
  return checker.typeToString(type, undefined, TYPE_TEXT_FLAGS);
}

const TYPE_TEXT_FLAGS =
  ts.TypeFormatFlags.AllowUniqueESSymbolType |
  ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope |
  ts.TypeFormatFlags.NoTruncation;

/** The node builder flags that make `typeToTypeNode` agree with {@link typeText}. */
const TYPE_STRING_FLAGS =
  ts.NodeBuilderFlags.IgnoreErrors |
  ts.NodeBuilderFlags.NoTruncation |
  ts.NodeBuilderFlags.AllowUniqueESSymbolType |
  ts.NodeBuilderFlags.UseAliasDefinedOutsideCurrentScope;
const typePrinter = ts.createPrinter({ removeComments: true });
const printFile = ts.createSourceFile("__reflect_type__.ts", "", ts.ScriptTarget.Latest);

/** Is `node` inside a declaration with type parameters (an interface, class, type alias, ...)? */
function insideGenericDeclaration(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n && !ts.isSourceFile(n); n = n.parent) {
    const tps = (n as { typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration> })
      .typeParameters;
    if (tps && tps.length > 0) return true;
  }
  return false;
}

/**
 * What checker failures left out of a type's metadata. A checker failure that
 * degrades the result must leave a visible trace: one warning per expansion,
 * naming everything left out.
 */
class ReflectFailures {
  private readonly omitted: string[] = [];
  private firstError: unknown;

  /** `run()`, or undefined with `what` recorded as left out when it throws. */
  attempt<T>(what: string, run: () => T): T | undefined {
    try {
      return run();
    } catch (error) {
      if (this.omitted.length === 0) this.firstError = error;
      this.omitted.push(what);
      return undefined;
    }
  }

  report(ctx: MacroContext, node: ts.Node, subject: string): void {
    if (this.omitted.length === 0) return;
    ctx.reportWarning(
      node,
      `${subject} left out ${this.omitted.join(", ")}: the type checker failed (${this.firstError}).`
    );
  }
}

/**
 * The metadata of `type` that `typeInfo<T>()` and `@reflect` emit. Every type
 * in it is the checker's, seen from `location`.
 */
function buildTypeInfo(
  checker: ts.TypeChecker,
  type: ts.Type,
  name: string,
  location: ts.Node,
  failures: ReflectFailures
): TypeInfo {
  const kind =
    failures.attempt('its kind (shown as "type")', () => kindOf(checker, type)) ?? "type";
  const { fields, methods } = splitMembers(checker, type, location, failures);
  const extended = kind === "interface" || kind === "class" ? heritageNames(type) : [];
  const statics =
    kind === "class"
      ? (failures.attempt("every static method", () => staticMethods(checker, type)) ?? [])
      : [];
  const variants = type.isUnion()
    ? (failures.attempt("every variant", () => variantNames(checker, type)) ?? [])
    : [];
  return {
    name,
    kind,
    fields: fields.map((prop) => ({
      name: prop.name,
      type:
        failures.attempt(`the type of '${prop.name}' (shown as "unknown")`, () =>
          fieldTypeString(checker, prop, location)
        ) ?? "unknown",
      optional: (prop.flags & ts.SymbolFlags.Optional) !== 0,
      readonly: isReadonly(prop),
    })),
    methods: [
      ...methods,
      ...statics.flatMap(
        (prop) =>
          failures.attempt(`method '${prop.name}'`, () => methodInfo(checker, prop, location)) ?? []
      ),
    ],
    ...(extended.length > 0 ? { extends: extended } : {}),
    ...(kind === "union" ? { variants } : {}),
  };
}

/** The fields of `type`, and its methods with the signatures they have from `location`. */
function splitMembers(
  checker: ts.TypeChecker,
  type: ts.Type,
  location: ts.Node,
  failures: ReflectFailures
): { fields: ts.Symbol[]; methods: MethodInfo[] } {
  const fields: ts.Symbol[] = [];
  const methods: MethodInfo[] = [];
  const members =
    failures.attempt("every field and method", () => publicMembers(checker, type)) ?? [];
  for (const prop of members) {
    if (!isDeclaredAsMethod(prop)) {
      fields.push(prop);
      continue;
    }
    failures.attempt(`method '${prop.name}'`, () => {
      // `{ [K in keyof Repo]: boolean }` keeps the declaration of Repo's
      // methods for members that can't be called.
      const method = methodInfo(checker, prop, location);
      if (method) methods.push(method);
      else fields.push(prop);
    });
  }
  return { fields, methods };
}

const PRIMITIVE_FLAGS =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.EnumLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void;

/** The kind the syntax of a declaration gives it, when its type can't be read. */
function declaredKind(target: ts.Declaration): TypeInfo["kind"] {
  if (ts.isInterfaceDeclaration(target)) return "interface";
  return ts.isClassDeclaration(target) ? "class" : "type";
}

function kindOf(checker: ts.TypeChecker, type: ts.Type): TypeInfo["kind"] {
  // Before unions: `boolean` and an enum are unions of their values.
  if (type.flags & ts.TypeFlags.EnumLike) return "enum";
  if (type.flags & PRIMITIVE_FLAGS) return "primitive";
  if (type.isUnion()) return "union";
  if (type.isIntersection()) return "intersection";
  if (checker.isTupleType(type)) return "tuple";
  if (checker.isArrayType(type)) return "array";
  // An instantiated generic (`Box<number>`) refers to its declared type. A
  // class's constructor (`typeof Box`) has the same symbol but is neither.
  const declared = (type as ts.TypeReference).target ?? type;
  if (declared.isClassOrInterface()) return declared.isClass() ? "class" : "interface";
  if (type.getCallSignatures().length > 0 && checker.getPropertiesOfType(type).length === 0) {
    return "function";
  }
  return "type";
}

/**
 * The members `value.name` can read on any value of `type`. A primitive's,
 * array's or tuple's own (`length`, `map`) are the standard library's, so it
 * counts as having none.
 */
function publicMembers(checker: ts.TypeChecker, type: ts.Type): ts.Symbol[] {
  const own = ownMemberNames(checker, type);
  return checker
    .getPropertiesOfType(type)
    .filter((prop) => own.has(prop.escapedName) && isPublicNamed(prop));
}

function ownMemberNames(checker: ts.TypeChecker, type: ts.Type): Set<ts.__String> {
  if (type.isIntersection()) {
    return new Set(type.types.flatMap((t) => [...ownMemberNames(checker, t)]));
  }
  if (type.isUnion()) {
    const members = type.types.map((t) => ({
      names: ownMemberNames(checker, t),
      // `{ [key: string]: X }` has every name.
      keys: checker.getIndexInfosOfType(t).map((info) => info.keyType),
    }));
    const named = members.flatMap(({ names }) => [...names]);
    return new Set(
      named.filter((name) =>
        members.every(
          ({ names, keys }) => names.has(name) || keys.some((key) => isKey(checker, name, key))
        )
      )
    );
  }
  if (type.flags & PRIMITIVE_FLAGS || checker.isArrayType(type) || checker.isTupleType(type)) {
    return new Set();
  }
  // A type parameter, `keyof T` or `T[K]` has the members of what it extends.
  if (type.flags & ts.TypeFlags.Instantiable) {
    const constraint = checker.getBaseConstraintOfType(type);
    return constraint && constraint !== type ? ownMemberNames(checker, constraint) : new Set();
  }
  return new Set(checker.getPropertiesOfType(type).map((prop) => prop.escapedName));
}

/**
 * Is the field readonly, as the checker has it? Its declaration alone doesn't
 * say: a mapped, intersected, spread or `as const` type's field has the
 * modifiers the checker computed, which only the symbol's internal flags hold.
 */
function isReadonly(prop: ts.Symbol): boolean {
  const CheckFlagsReadonly = 1 << 3;
  const { links } = prop as unknown as { links?: { checkFlags?: number } };
  if (prop.flags & ts.SymbolFlags.Transient && (links?.checkFlags ?? 0) & CheckFlagsReadonly) {
    return true;
  }
  if (prop.flags & ts.SymbolFlags.EnumMember) return true;
  if (prop.flags & ts.SymbolFlags.Accessor) return !(prop.flags & ts.SymbolFlags.SetAccessor);
  // Without a value declaration the field is computed, and the flag has said no.
  const declaration = prop.valueDeclaration;
  if (!declaration) return false;
  // An exported `const` of a namespace.
  if (prop.flags & ts.SymbolFlags.Variable) {
    return !!(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Constant);
  }
  return !!(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly);
}

/** Is the property name one of an index signature's keys? */
function isKey(checker: ts.TypeChecker, escaped: ts.__String, key: ts.Type): boolean {
  const name = ts.unescapeLeadingUnderscores(escaped);
  // A number signature covers the names numbers have.
  if (key.flags & ts.TypeFlags.Number) return String(Number(name)) === name;
  return checker.isTypeAssignableTo(checker.getStringLiteralType(name), key);
}

/** Can code outside the type name this member with a string? */
function isPublicNamed(prop: ts.Symbol): boolean {
  // The checker names a member keyed by a symbol `__@...` and a `#name` member
  // `__#...`. A string key that starts with `__` is escaped with a third `_`.
  const key = prop.escapedName as string;
  if (key.startsWith("__@") || key.startsWith("__#")) return false;
  return !hasModifier(prop, ts.ModifierFlags.Private | ts.ModifierFlags.Protected);
}

/** Does a declaration of `prop` have one of the modifiers in `flags`? */
function hasModifier(prop: ts.Symbol, flags: ts.ModifierFlags): boolean {
  return (prop.getDeclarations() ?? []).some((d) => (ts.getCombinedModifierFlags(d) & flags) !== 0);
}

/** The static methods written in `type`'s class or the classes it extends. */
function staticMethods(checker: ts.TypeChecker, type: ts.Type): ts.Symbol[] {
  const constructorSymbol = type.getSymbol();
  if (!constructorSymbol) return [];
  return checker
    .getPropertiesOfType(checker.getTypeOfSymbol(constructorSymbol))
    .filter((prop) => prop.getDeclarations()?.some(ts.isMethodDeclaration) && isPublicNamed(prop));
}

/** The types an interface or class declares it extends, as written, without type arguments. */
function heritageNames(type: ts.Type): string[] {
  const names = (type.getSymbol()?.getDeclarations() ?? []).flatMap((decl) =>
    ts.isInterfaceDeclaration(decl) || ts.isClassLike(decl)
      ? (decl.heritageClauses ?? [])
          .filter((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)
          .flatMap((clause) => clause.types.map((t) => safeGetText(t.expression)))
      : []
  );
  return [...new Set(names)];
}

/** The members of a union as the checker prints them: a whole enum, or `boolean`, as one. */
function variantNames(checker: ts.TypeChecker, type: ts.UnionType): string[] {
  const members = new Set(type.types);
  const variants = new Set<ts.Type>();
  for (const member of type.types) {
    const base = checker.getBaseTypeOfLiteralType(member);
    const isWhole =
      variants.has(base) || (base.isUnion() && base.types.every((t) => members.has(t)));
    variants.add(isWhole ? base : member);
  }
  return [...variants].map((variant) => typeText(checker, variant));
}

/** The object literal both macros emit. */
function typeInfoLiteral(factory: ts.NodeFactory, info: TypeInfo): ts.ObjectLiteralExpression {
  const value = (v: unknown): ts.Expression => {
    if (typeof v === "string") return factory.createStringLiteral(v);
    if (typeof v === "boolean") return v ? factory.createTrue() : factory.createFalse();
    if (Array.isArray(v)) {
      return factory.createArrayLiteralExpression(
        v.map(value),
        v.some((e) => typeof e === "object")
      );
    }
    return object(v as object);
  };
  const object = (v: object): ts.ObjectLiteralExpression =>
    factory.createObjectLiteralExpression(
      Object.entries(v).map(([key, member]) =>
        factory.createPropertyAssignment(key, value(member))
      ),
      true
    );
  return object(info);
}

// ============================================================================
// typeInfo<T>() Expression Macro
// ============================================================================

export const typeInfoMacro = defineExpressionMacro({
  name: "typeInfo",
  cacheable: false, // depends on the checker's view of the type, not just the call text
  module: "typesugar",
  description: "Get compile-time type information",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    _args: readonly ts.Expression[]
  ): ts.Expression {
    // Get the type argument
    const typeArgs = callExpr.typeArguments;
    if (!typeArgs || typeArgs.length !== 1) {
      ctx.reportError(callExpr, "typeInfo requires exactly one type argument");
      return callExpr;
    }

    const typeArg = typeArgs[0];
    const type = ctx.typeChecker.getTypeFromTypeNode(typeArg);
    const typeName = typeText(ctx.typeChecker, type);

    // Read from the type checker on every expansion: no state shared between
    // files, so the order they are transformed in doesn't matter.
    const failures = new ReflectFailures();
    const info = buildTypeInfo(ctx.typeChecker, type, typeName, callExpr, failures);
    failures.report(ctx, callExpr, `typeInfo<${typeName}>()`);
    return typeInfoLiteral(ctx.factory, info);
  },
});

/**
 * A method's `MethodInfo` from the checker: its (first) call signature as
 * seen from `location` — parameter and return types as the checker prints
 * them, a parameter optional when the checker says so (`?` or a default).
 * Undefined for a member that can't be called.
 */
function methodInfo(
  checker: ts.TypeChecker,
  prop: ts.Symbol,
  location: ts.Node
): MethodInfo | undefined {
  const signature = checker
    .getTypeOfSymbolAtLocation(prop, location)
    .getNonNullableType()
    .getCallSignatures()[0];
  if (!signature) return undefined;
  const predicate = checker.getTypePredicateOfSignature(signature);
  return {
    name: prop.name,
    parameters: signature.getParameters().map((param) => {
      const paramDecl = param.valueDeclaration;
      const optional =
        !!paramDecl && ts.isParameter(paramDecl) && checker.isOptionalParameter(paramDecl);
      // Like a field's (`fieldTypeString`): an optional parameter shows its
      // declared type (`retries?: number` is "number", optional beside it),
      // through the checker, not the annotation's text; one written in a
      // generic declaration is read from the instantiated signature
      // (`set(v?: T)` of `Box<number>` is "number", not "T").
      const annotation =
        optional && paramDecl && ts.isParameter(paramDecl) && !isSyntheticNode(paramDecl)
          ? paramDecl.type
          : undefined;
      const instantiated = checker.getTypeOfSymbolAtLocation(param, location);
      const type =
        annotation && !insideGenericDeclaration(annotation)
          ? typeText(checker, checker.getTypeFromTypeNode(annotation))
          : optionalTypeString(
              checker,
              instantiated,
              !annotation || declaresUndefined(checker, annotation)
            );
      return { name: param.name, type, optional };
    }),
    returnType: predicate
      ? checker.typePredicateToString(predicate, undefined, TYPE_TEXT_FLAGS)
      : typeText(checker, signature.getReturnType()),
    isAsync: hasModifier(prop, ts.ModifierFlags.Async),
    isStatic: hasModifier(prop, ts.ModifierFlags.Static),
  };
}

/**
 * Is `prop` written as a method — a class's method declaration or an interface's method
 * signature — rather than a field? (A function-valued property, `onDone: ()
 * => void`, is a field.)
 */
function isDeclaredAsMethod(prop: ts.Symbol): boolean {
  return (prop.getDeclarations() ?? []).some(
    (d) => ts.isMethodDeclaration(d) || ts.isMethodSignature(d)
  );
}

// ============================================================================
// fieldNames<T>() - Get field names as a tuple type
// ============================================================================

export const fieldNamesMacro = defineExpressionMacro({
  name: "fieldNames",
  cacheable: false, // depends on the checker's view of the type, not just the call text
  module: "typesugar",
  description: "Get field names of a type as an array",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    _args: readonly ts.Expression[]
  ): ts.Expression {
    const factory = ctx.factory;
    const typeArgs = callExpr.typeArguments;

    if (!typeArgs || typeArgs.length !== 1) {
      ctx.reportError(callExpr, "fieldNames requires exactly one type argument");
      return callExpr;
    }

    const type = ctx.typeChecker.getTypeFromTypeNode(typeArgs[0]);
    // The fields `typeInfo<T>().fields` lists.
    const failures = new ReflectFailures();
    const { fields } = splitMembers(ctx.typeChecker, type, callExpr, failures);
    failures.report(ctx, callExpr, "fieldNames<T>()");

    return factory.createArrayLiteralExpression(
      fields.map((prop) => factory.createStringLiteral(prop.name))
    );
  },
});

/** True when `name` can be written as `value.name` (public scanner API only). */
function isIdentifierName(name: string): boolean {
  if (name.length === 0) return false;
  let i = 0;
  for (const ch of name) {
    const cp = ch.codePointAt(0)!;
    const ok =
      i === 0
        ? ts.isIdentifierStart(cp, ts.ScriptTarget.ESNext)
        : ts.isIdentifierPart(cp, ts.ScriptTarget.ESNext);
    if (!ok) return false;
    i++;
  }
  return true;
}

// ============================================================================
// validator<T>() - Generate a runtime validator
// ============================================================================

export const validatorMacro = defineExpressionMacro({
  name: "validator",
  cacheable: false, // depends on the checker's view of the type, not just the call text
  module: "typesugar",
  description: "Generate a runtime validator for a type",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    _args: readonly ts.Expression[]
  ): ts.Expression {
    const factory = ctx.factory;
    const typeArgs = callExpr.typeArguments;

    if (!typeArgs || typeArgs.length !== 1) {
      ctx.reportError(callExpr, "validator requires exactly one type argument");
      return callExpr;
    }

    const checker = ctx.typeChecker;
    const type = checker.getTypeFromTypeNode(typeArgs[0]);

    // A primitive or literal T (`string | number`, `"a" | "b"`, `boolean |
    // undefined`) is checked as a whole, below. The object path would demand
    // `typeof value === "object"` and then check T's apparent members
    // (toString, valueOf, ...), so it rejected every value T allows.
    const topIsPrimitive = (type.isUnion() ? type.types : [type]).every(
      (m) => (m.flags & PRIMITIVE_FLAGS) !== 0
    );
    const properties = topIsPrimitive ? [] : checker.getPropertiesOfType(type);

    const valueId = () => factory.createIdentifier("value");
    const or = (l: ts.Expression, r: ts.Expression) =>
      factory.createBinaryExpression(l, factory.createToken(ts.SyntaxKind.BarBarToken), r);
    const and = (l: ts.Expression, r: ts.Expression) =>
      factory.createBinaryExpression(
        l,
        factory.createToken(ts.SyntaxKind.AmpersandAmpersandToken),
        r
      );
    const notStrictEq = (l: ts.Expression, r: ts.Expression) =>
      factory.createBinaryExpression(
        l,
        factory.createToken(ts.SyntaxKind.ExclamationEqualsEqualsToken),
        r
      );
    const strictEq = (l: ts.Expression, r: ts.Expression) =>
      factory.createBinaryExpression(
        l,
        factory.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
        r
      );
    const typeofNot = (e: ts.Expression, t: string) =>
      notStrictEq(factory.createTypeOfExpression(e), factory.createStringLiteral(t));
    const notObject = (e: () => ts.Expression) =>
      factory.createParenthesizedExpression(
        or(typeofNot(e(), "object"), strictEq(e(), factory.createNull()))
      );
    const notArray = (e: ts.Expression) =>
      factory.createPrefixUnaryExpression(
        ts.SyntaxKind.ExclamationToken,
        factory.createCallExpression(
          factory.createPropertyAccessExpression(factory.createIdentifier("Array"), "isArray"),
          undefined,
          [e]
        )
      );

    /** Expression evaluating to the literal value of a literal type. */
    const literalExpr = (t: ts.Type): ts.Expression | undefined => {
      if (t.isStringLiteral()) return factory.createStringLiteral(t.value);
      if (t.isNumberLiteral()) {
        return t.value < 0 || Object.is(t.value, -0)
          ? factory.createPrefixUnaryExpression(
              ts.SyntaxKind.MinusToken,
              factory.createNumericLiteral(Math.abs(t.value))
            )
          : factory.createNumericLiteral(t.value);
      }
      if (t.flags & ts.TypeFlags.BigIntLiteral) {
        const v = (t as ts.BigIntLiteralType).value;
        const lit = factory.createBigIntLiteral(`${v.base10Value}n`);
        return v.negative
          ? factory.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, lit)
          : lit;
      }
      if (t.flags & ts.TypeFlags.BooleanLiteral) {
        return checker.typeToString(t) === "true" ? factory.createTrue() : factory.createFalse();
      }
      return undefined;
    };

    /**
     * Build an expression that is TRUE when `access()` does NOT match `t`.
     * Returns "any" when every value matches, or undefined when the type
     * cannot be checked at runtime (the caller reports that, rather than
     * silently skipping the field).
     */
    const failCheck = (
      t: ts.Type,
      access: () => ts.Expression
    ): ts.Expression | "any" | undefined => {
      const f = t.flags;
      if (f & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return "any";
      if (f & ts.TypeFlags.Boolean && !t.isUnion()) return typeofNot(access(), "boolean");
      if (f & ts.TypeFlags.Null) return notStrictEq(access(), factory.createNull());
      if (f & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) {
        return notStrictEq(access(), factory.createIdentifier("undefined"));
      }
      const lit = literalExpr(t);
      if (lit) return notStrictEq(access(), lit);
      if (t.isUnion()) {
        // `boolean` (true | false), enums and literal unions all land here.
        // A value is invalid only if it fails EVERY member.
        const parts: ts.Expression[] = [];
        for (const member of t.types) {
          const c = failCheck(member, access);
          if (c === "any") return "any";
          if (c === undefined) return undefined;
          parts.push(c);
        }
        return factory.createParenthesizedExpression(parts.reduce(and));
      }
      if (f & ts.TypeFlags.StringLike) return typeofNot(access(), "string");
      if (f & ts.TypeFlags.NumberLike) return typeofNot(access(), "number");
      if (f & ts.TypeFlags.BigIntLike) return typeofNot(access(), "bigint");
      if (f & ts.TypeFlags.ESSymbolLike) return typeofNot(access(), "symbol");
      if (f & ts.TypeFlags.NonPrimitive) {
        // `object`: any non-null object or function
        return and(notObject(access), typeofNot(access(), "function"));
      }
      if (checker.isArrayType(t) || checker.isTupleType(t)) return notArray(access());
      if (t.isIntersection() && t.types.every((m) => (m.flags & ts.TypeFlags.Object) !== 0)) {
        return notObject(access);
      }
      if (f & ts.TypeFlags.Object) {
        if (t.getCallSignatures().length > 0 || t.getConstructSignatures().length > 0) {
          return typeofNot(access(), "function");
        }
        return notObject(access);
      }
      // Type parameters, intersections, conditional/indexed types, never, ...
      return undefined;
    };

    // Generate validation checks for each property
    const checks: ts.Statement[] = [];

    for (const prop of properties) {
      if (prop.name.startsWith("__@") || prop.name.startsWith("#")) {
        ctx.reportWarning(
          callExpr,
          `validator: property '${prop.name}' is symbol-keyed or private and is not validated`
        );
        continue;
      }
      const propType = checker.getTypeOfSymbolAtLocation(prop, callExpr);
      const isOptional = (prop.flags & ts.SymbolFlags.Optional) !== 0;

      // (value as Record<string, unknown>).name, or [...]["first-name"] when the
      // key is not an identifier. `value` is narrowed only to `object` at this
      // point, so a bare `value.name` fails strictOutput (TS2339/TS7053).
      const asRecord = () =>
        factory.createParenthesizedExpression(
          factory.createAsExpression(
            valueId(),
            factory.createTypeReferenceNode("Record", [
              factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
              factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
            ])
          )
        );
      const fieldAccess = () =>
        isIdentifierName(prop.name)
          ? factory.createPropertyAccessExpression(asRecord(), prop.name)
          : factory.createElementAccessExpression(
              asRecord(),
              factory.createStringLiteral(prop.name)
            );

      let checkExpr: ts.Expression | "any" | undefined =
        prop.flags & ts.SymbolFlags.Method
          ? typeofNot(fieldAccess(), "function")
          : failCheck(propType, fieldAccess);

      if (checkExpr === undefined) {
        ctx.reportWarning(
          callExpr,
          `validator: field '${prop.name}' has type '${checker.typeToString(propType)}', ` +
            `which cannot be checked at runtime; it is not validated`
        );
        continue;
      }
      if (checkExpr === "any") continue;

      // An optional property may be absent even when its type (without
      // strictNullChecks) does not include undefined.
      if (isOptional) {
        checkExpr = and(
          notStrictEq(fieldAccess(), factory.createIdentifier("undefined")),
          checkExpr
        );
      }

      const expectedStr = checker.typeToString(propType);
      checks.push(
        factory.createIfStatement(
          checkExpr,
          factory.createBlock([
            factory.createExpressionStatement(
              factory.createCallExpression(
                factory.createPropertyAccessExpression(factory.createIdentifier("errors"), "push"),
                undefined,
                [
                  factory.createStringLiteral(
                    `Invalid type for field '${prop.name}': expected ${expectedStr}`
                  ),
                ]
              )
            ),
          ])
        )
      );
    }

    // { success: true; value: T } | { success: false; errors: string[] }
    // (inlined: the ValidationResult name is not necessarily in scope at the call site)
    const resultType = factory.createUnionTypeNode([
      factory.createTypeLiteralNode([
        factory.createPropertySignature(
          undefined,
          "success",
          undefined,
          factory.createLiteralTypeNode(factory.createTrue())
        ),
        factory.createPropertySignature(undefined, "value", undefined, typeArgs[0]),
      ]),
      factory.createTypeLiteralNode([
        factory.createPropertySignature(
          undefined,
          "success",
          undefined,
          factory.createLiteralTypeNode(factory.createFalse())
        ),
        factory.createPropertySignature(
          undefined,
          "errors",
          undefined,
          factory.createArrayTypeNode(factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword))
        ),
      ]),
    ]);

    // "Expected <what>, got " + (value === null ? "null" : typeof value)
    const expectedGot = (what: string) =>
      factory.createBinaryExpression(
        factory.createStringLiteral(`Expected ${what}, got `),
        factory.createToken(ts.SyntaxKind.PlusToken),
        factory.createParenthesizedExpression(
          factory.createConditionalExpression(
            strictEq(valueId(), factory.createNull()),
            factory.createToken(ts.SyntaxKind.QuestionToken),
            factory.createStringLiteral("null"),
            factory.createToken(ts.SyntaxKind.ColonToken),
            factory.createTypeOfExpression(valueId())
          )
        )
      );

    // Primitive / literal T: one check of the whole value.
    const primitiveFail = topIsPrimitive ? failCheck(type, valueId) : undefined;
    const primitiveChecks: ts.Statement[] =
      primitiveFail && primitiveFail !== "any"
        ? [
            factory.createIfStatement(
              primitiveFail,
              factory.createBlock([
                factory.createExpressionStatement(
                  factory.createCallExpression(
                    factory.createPropertyAccessExpression(
                      factory.createIdentifier("errors"),
                      "push"
                    ),
                    undefined,
                    [expectedGot(checker.typeToString(type))]
                  )
                ),
              ])
            ),
          ]
        : [];

    // Object T: if (typeof value !== "object" || value === null) return failure
    const objectGuard = factory.createIfStatement(
      factory.createBinaryExpression(
        factory.createBinaryExpression(
          factory.createTypeOfExpression(factory.createIdentifier("value")),
          factory.createToken(ts.SyntaxKind.ExclamationEqualsEqualsToken),
          factory.createStringLiteral("object")
        ),
        factory.createToken(ts.SyntaxKind.BarBarToken),
        factory.createBinaryExpression(
          factory.createIdentifier("value"),
          factory.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
          factory.createNull()
        )
      ),
      factory.createBlock([
        factory.createReturnStatement(
          factory.createObjectLiteralExpression(
            [
              factory.createPropertyAssignment("success", factory.createFalse()),
              factory.createPropertyAssignment(
                "errors",
                factory.createArrayLiteralExpression([expectedGot("object")])
              ),
            ],
            true
          )
        ),
      ])
    );

    // Build the validator function
    return factory.createArrowFunction(
      undefined,
      undefined,
      [
        factory.createParameterDeclaration(
          undefined,
          undefined,
          factory.createIdentifier("value"),
          undefined,
          factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
        ),
      ],
      resultType,
      factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      factory.createBlock(
        [
          // const errors: string[] = [];
          factory.createVariableStatement(
            undefined,
            factory.createVariableDeclarationList(
              [
                factory.createVariableDeclaration(
                  "errors",
                  undefined,
                  factory.createArrayTypeNode(
                    factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)
                  ),
                  factory.createArrayLiteralExpression([])
                ),
              ],
              ts.NodeFlags.Const
            )
          ),
          ...(topIsPrimitive ? primitiveChecks : [objectGuard]),
          ...checks,
          // Return result
          factory.createReturnStatement(
            factory.createConditionalExpression(
              factory.createBinaryExpression(
                factory.createPropertyAccessExpression(
                  factory.createIdentifier("errors"),
                  "length"
                ),
                factory.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
                factory.createNumericLiteral(0)
              ),
              factory.createToken(ts.SyntaxKind.QuestionToken),
              factory.createObjectLiteralExpression(
                [
                  factory.createPropertyAssignment("success", factory.createTrue()),
                  factory.createPropertyAssignment(
                    "value",
                    factory.createAsExpression(factory.createIdentifier("value"), typeArgs[0])
                  ),
                ],
                true
              ),
              factory.createToken(ts.SyntaxKind.ColonToken),
              factory.createObjectLiteralExpression(
                [
                  factory.createPropertyAssignment("success", factory.createFalse()),
                  factory.createPropertyAssignment("errors", factory.createIdentifier("errors")),
                ],
                true
              )
            )
          ),
        ],
        true
      )
    );
  },
});

// Register macros
globalRegistry.register(reflectAttribute);
globalRegistry.register(typeInfoMacro);
globalRegistry.register(fieldNamesMacro);
globalRegistry.register(validatorMacro);

// ============================================================================
// Types for Runtime
// ============================================================================

export type ValidationResult<T> =
  | { success: true; value: T }
  | { success: false; errors: string[] };
