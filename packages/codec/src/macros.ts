/**
 * @typesugar/codec — Macro definitions (BUILD-TIME ONLY).
 *
 * This entry imports `typescript` and is loaded by the transformer at build time
 * (via the `./macros` subpath). It must NOT be imported by application runtime
 * code — the runtime values, types, and helpers live in the package's `.` entry.
 * See PEP-050.
 *
 * Macros registered with the transformer.
 * @codec extracts type structure and generates defineSchema() call,
 * reading @since, @removed, @renamed, @defaultValue annotations from members.
 */

import * as ts from "typescript";
import { cloneWithoutPositions, defineAttributeMacro, globalRegistry } from "@typesugar/core";
import type { MacroContext } from "@typesugar/core";
import { validateSchema } from "./schema.js";

/** Types a schema leaves out of a field's type: they say the value may be absent. */
const ABSENT = ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void;

/** The alternatives of a type without `null` and `undefined`. */
function presentParts(type: ts.Type): ts.Type[] {
  if (!type.isUnion()) return type.flags & ABSENT ? [] : [type];
  return type.types.filter((m) => !(m.flags & ABSENT));
}

/**
 * The primitive, `Date` or array that a branded type
 * (`bigint & { __brand: ... }`) holds at runtime.
 */
function unbranded(ctx: MacroContext, type: ts.Type): ts.Type {
  if (!type.isIntersection()) return type;
  const primitive =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike;
  const holds = (m: ts.Type) =>
    (m.flags & primitive) !== 0 ||
    isDate(ctx, m) ||
    ctx.typeChecker.isArrayType(m) ||
    ctx.typeChecker.isTupleType(m);
  return type.types.find(holds) ?? type;
}

/** Whether a symbol is declared by TypeScript's own library files. */
function isFromDefaultLibrary(ctx: MacroContext, symbol: ts.Symbol): boolean {
  return (symbol.declarations ?? []).some((d) =>
    ctx.program.isSourceFileDefaultLibrary(d.getSourceFile())
  );
}

function isDate(ctx: MacroContext, type: ts.Type): boolean {
  const symbol = type.getSymbol();
  return symbol?.name === "Date" && isFromDefaultLibrary(ctx, symbol);
}

/**
 * Map a property's checker type to the codec schema's `type` tag. Type
 * directed (flags / checker queries), never string matching on the printed
 * type. `null`/`undefined` alternatives are ignored (optionality is recorded
 * separately); anything else that is not a single runtime kind is "unknown".
 */
function schemaTypeOf(ctx: MacroContext, type: ts.Type): string {
  const checker = ctx.typeChecker;
  if (type.isUnion() && !(type.flags & ts.TypeFlags.Boolean)) {
    const kinds = new Set(presentParts(type).map((m) => schemaTypeOf(ctx, m)));
    return kinds.size === 1 ? [...kinds][0] : "unknown";
  }
  const t = unbranded(ctx, type);
  const f = t.flags;
  if (f & ts.TypeFlags.StringLike) return "string";
  if (f & ts.TypeFlags.NumberLike) return "number";
  if (f & ts.TypeFlags.BooleanLike) return "boolean";
  if (f & ts.TypeFlags.BigIntLike) return "bigint";
  if (f & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive)) {
    if (checker.isArrayType(t) || checker.isTupleType(t)) return "array";
    return isDate(ctx, t) ? "date" : "object";
  }
  return "unknown";
}

/**
 * The first type inside `type` whose values `JSON.parse(JSON.stringify(v))`
 * doesn't give back: a bigint, a symbol, a function, an object with methods, or an
 * instance of a built-in class. `any` and `unknown` say nothing, so they pass.
 */
function lostInJson(
  ctx: MacroContext,
  type: ts.Type,
  at: ts.Node,
  seen: Set<ts.Type> = new Set()
): ts.Type | undefined {
  const checker = ctx.typeChecker;
  const t = unbranded(ctx, type);
  // `seen` ends recursive types; the limit ends generic ones that grow forever.
  if (seen.has(t) || seen.size > 1000) return undefined;
  seen.add(t);

  const firstLost = (types: readonly ts.Type[]): ts.Type | undefined => {
    for (const inner of types) {
      const lost = lostInJson(ctx, inner, at, seen);
      if (lost) return lost;
    }
    return undefined;
  };

  if (t.flags & (ts.TypeFlags.BigIntLike | ts.TypeFlags.ESSymbolLike)) return t;
  if (t.isUnion()) return firstLost(t.types);
  if (t.flags & ts.TypeFlags.Instantiable) {
    const constraint = checker.getBaseConstraintOfType(t);
    return constraint && constraint !== t ? firstLost([constraint]) : undefined;
  }
  if (!(t.flags & ts.TypeFlags.Object) && !t.isIntersection()) return undefined;
  if (checker.isArrayType(t) || checker.isTupleType(t)) {
    const items = checker.getTypeArguments(t as ts.TypeReference);
    const { elementFlags } = (t as ts.TupleTypeReference).target;
    // JSON writes an `undefined` item as `null`. The checker adds `undefined`
    // to an optional item (`[A, B?]`), which JSON leaves out when it is absent.
    const undefinedItem = items.find(
      (item, i) =>
        !((elementFlags?.[i] ?? 0) & ts.ElementFlags.Optional) &&
        (item.isUnion() ? item.types : [item]).some((m) => m.flags & ts.TypeFlags.Undefined)
    );
    return undefinedItem ?? firstLost(items);
  }
  if (t.getCallSignatures().length > 0 || t.getConstructSignatures().length > 0) return t;
  if (isBuiltInInstance(ctx, t)) return t;

  for (const prop of checker.getPropertiesOfType(t)) {
    // An accessor is on the prototype, where `JSON.stringify` doesn't look.
    if (prop.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)) return t;
    if (isPrivateName(prop) || isNonPublic(prop)) return t;
    // A symbol key, which JSON leaves out; most are brands with no runtime value.
    if (prop.getName().startsWith("__@")) continue;
    const lost = lostInJson(ctx, checker.getTypeOfSymbolAtLocation(prop, at), at, seen);
    if (lost) return lost;
  }
  return firstLost(checker.getIndexInfosOfType(t).map((info) => info.type));
}

/**
 * Whether a type is, or extends, a built-in class such as `Error`: a library
 * interface that also has a constructor value. Library types that only describe
 * data (`RequestInit`, `Record<K, V>`) have none.
 */
function isBuiltInInstance(ctx: MacroContext, type: ts.Type): boolean {
  if (type.isIntersection()) return type.types.some((part) => isBuiltInInstance(ctx, part));
  const symbol = type.getSymbol();
  if (symbol && symbol.flags & ts.SymbolFlags.Value && isFromDefaultLibrary(ctx, symbol)) {
    return true;
  }
  // The checker keeps the base types of `Failure<string>` on its generic declaration.
  const declared = (type as ts.TypeReference).target ?? type;
  return (
    declared.isClassOrInterface() &&
    ctx.typeChecker.getBaseTypes(declared).some((base) => isBuiltInInstance(ctx, base))
  );
}

/** Whether a property is declared `private` or `protected`. */
function isNonPublic(prop: ts.Symbol): boolean {
  const decl = prop.valueDeclaration;
  const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
  return decl !== undefined && (ts.getCombinedModifierFlags(decl) & hidden) !== 0;
}

/** Whether a property is an ECMAScript `#name`. */
function isPrivateName(prop: ts.Symbol): boolean {
  const name = prop.valueDeclaration && ts.getNameOfDeclaration(prop.valueDeclaration);
  return name !== undefined && ts.isPrivateIdentifier(name);
}

// -------------------------------------------------------------------------
// Decorator argument extraction helpers
// -------------------------------------------------------------------------

/** Known field-level decorator names. */
const FIELD_DECORATOR_NAMES = new Set(["since", "removed", "renamed", "defaultValue"]);

/**
 * Extract the name from a decorator expression.
 * Handles both `@foo` and `@foo(args)` forms.
 */
function getDecoratorName(decorator: ts.Decorator): string | undefined {
  const expr = decorator.expression;
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    return expr.expression.text;
  }
  return undefined;
}

/**
 * Extract the arguments from a decorator call expression.
 * Returns an empty array for bare `@foo` decorators.
 */
function getDecoratorArgs(decorator: ts.Decorator): readonly ts.Expression[] {
  const expr = decorator.expression;
  if (ts.isCallExpression(expr)) return expr.arguments;
  return [];
}

/**
 * Evaluate a simple literal expression to a JS value.
 * Supports numbers, strings, booleans, null, arrays, and object literals.
 */
function evalLiteral(node: ts.Expression): unknown {
  if (ts.isNumericLiteral(node)) return parseFloat(node.text);
  if (ts.isStringLiteral(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    const operand = evalLiteral(node.operand as ts.Expression);
    return typeof operand === "number" ? -operand : undefined;
  }
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.map((e) => evalLiteral(e));
  }
  if (ts.isObjectLiteralExpression(node)) {
    const obj: Record<string, unknown> = {};
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop) && prop.name && ts.isIdentifier(prop.name)) {
        obj[prop.name.text] = evalLiteral(prop.initializer);
      }
    }
    return obj;
  }
  return undefined;
}

/** Field metadata collected from decorators on a single property. */
interface FieldDecoratorMeta {
  since?: number;
  removed?: number;
  renamed?: { version: number; oldName: string };
  /** The `@defaultValue(...)` argument as written (emitted as-is, so non-literal defaults work). */
  defaultValueExpr?: ts.Expression;
}

/** Called for a field decorator whose arguments are not the required literals. */
export type FieldMetaErrorReporter = (node: ts.Node, message: string) => void;

/**
 * Read a field's `@since`, `@removed`, `@renamed` and `@defaultValue` from its
 * declaration.
 */
export function readFieldMeta(
  member: ts.Declaration,
  onError?: FieldMetaErrorReporter
): FieldDecoratorMeta {
  const meta: FieldDecoratorMeta = {};

  // ts.getDecorators only works on nodes that can have decorators (class elements).
  // For interface property signatures we check the `modifiers` array directly since
  // typesugar's attribute macros on interface members are stored as synthetic modifiers.
  const decorators = memberDecorators(member);

  for (const dec of decorators) {
    const name = getDecoratorName(dec);
    if (!name || !FIELD_DECORATOR_NAMES.has(name)) continue;
    const args = getDecoratorArgs(dec);

    switch (name) {
      case "since": {
        const v = args[0] ? evalLiteral(args[0]) : undefined;
        if (typeof v === "number") meta.since = v;
        else onError?.(dec, "@since(version) requires a numeric literal version");
        break;
      }
      case "removed": {
        const v = args[0] ? evalLiteral(args[0]) : undefined;
        if (typeof v === "number") meta.removed = v;
        else onError?.(dec, "@removed(version) requires a numeric literal version");
        break;
      }
      case "renamed": {
        const ver = args[0] ? evalLiteral(args[0]) : undefined;
        const oldName = args[1] ? evalLiteral(args[1]) : undefined;
        if (typeof ver === "number" && typeof oldName === "string") {
          meta.renamed = { version: ver, oldName };
        } else {
          onError?.(
            dec,
            "@renamed(version, oldName) requires a numeric literal version and a string literal old name"
          );
        }
        break;
      }
      case "defaultValue": {
        if (args[0]) {
          meta.defaultValueExpr = args[0];
        } else {
          onError?.(dec, "@defaultValue(value) requires an argument");
        }
        break;
      }
    }
  }

  return meta;
}

/**
 * Decorators attached to a member. Class members expose them through
 * `ts.getDecorators`; on interface members (where TypeScript itself reports
 * TS1206) the parser still records them in `modifiers`.
 */
function memberDecorators(member: ts.Node): readonly ts.Decorator[] {
  if (ts.canHaveDecorators(member)) return ts.getDecorators(member) ?? [];
  const mods = (member as { modifiers?: ts.NodeArray<ts.ModifierLike> }).modifiers;
  return (mods ?? []).filter((m) => ts.isDecorator(m)) as ts.Decorator[];
}

// -------------------------------------------------------------------------
// AST construction for the generated defineSchema(...) call
// -------------------------------------------------------------------------

interface FieldDescriptor extends FieldDecoratorMeta {
  name: string;
  type: string;
  optional?: boolean;
}

/** The factory has no negative literals: it wants a minus sign in front. */
function numberToAst(f: ts.NodeFactory, n: number): ts.Expression {
  return n < 0
    ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, f.createNumericLiteral(-n))
    : f.createNumericLiteral(n);
}

function fieldToAst(f: ts.NodeFactory, d: FieldDescriptor): ts.Expression {
  const props: ts.ObjectLiteralElementLike[] = [
    f.createPropertyAssignment("name", f.createStringLiteral(d.name)),
    f.createPropertyAssignment("type", f.createStringLiteral(d.type)),
  ];
  if (d.optional) props.push(f.createPropertyAssignment("optional", f.createTrue()));
  if (d.since !== undefined)
    props.push(f.createPropertyAssignment("since", numberToAst(f, d.since)));
  if (d.removed !== undefined) {
    props.push(f.createPropertyAssignment("removed", numberToAst(f, d.removed)));
  }
  if (d.renamed) {
    props.push(
      f.createPropertyAssignment(
        "renamed",
        f.createObjectLiteralExpression([
          f.createPropertyAssignment("version", numberToAst(f, d.renamed.version)),
          f.createPropertyAssignment("oldName", f.createStringLiteral(d.renamed.oldName)),
        ])
      )
    );
  }
  if (d.defaultValueExpr) {
    // The decorator argument exactly as written — a non-literal default
    // (`@defaultValue(DEFAULTS.tags)`) is preserved instead of dropped.
    props.push(f.createPropertyAssignment("defaultValue", d.defaultValueExpr));
  }
  return f.createObjectLiteralExpression(props);
}

/** Read `@codec(N)` / `@codec({ version: N, format })`. Reports and returns undefined when malformed. */
function readCodecOptions(
  ctx: MacroContext,
  node: ts.Node,
  args: readonly ts.Expression[]
): { version: number; format?: "json" | "binary" } | undefined {
  if (args.length === 0) return { version: 1 };
  const bad = (msg: string) => {
    ctx.reportError(node, `@codec: ${msg}`);
    return undefined;
  };
  if (args.length > 1)
    return bad("expected a single argument: @codec(version) or @codec({ version })");
  const arg = args[0];
  const v = evalLiteral(arg);
  if (typeof v === "number") {
    return Number.isInteger(v) && v >= 1
      ? { version: v }
      : bad(`version must be an integer >= 1, got ${v}`);
  }
  if (ts.isObjectLiteralExpression(arg) && v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      if (k !== "version" && k !== "format") return bad(`unknown option '${k}'`);
    }
    const version = o.version === undefined ? 1 : o.version;
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
      return bad("'version' must be an integer literal >= 1");
    }
    if (o.format !== undefined && o.format !== "json" && o.format !== "binary") {
      return bad(`'format' must be "json" or "binary"`);
    }
    return { version, format: o.format as "json" | "binary" | undefined };
  }
  return bad("expected @codec(version) or @codec({ version: N }) with literal values");
}

/** What a field loses in JSON, where a field that is itself a `Date` or `bigint` is restored. */
function lostFieldType(ctx: MacroContext, type: ts.Type, at: ts.Node): ts.Type | undefined {
  const tag = schemaTypeOf(ctx, type);
  if (tag === "date" || tag === "bigint") return undefined;
  return lostInJson(ctx, type, at);
}

function admitsUndefined(type: ts.Type): boolean {
  const flags =
    ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown;
  return type.isUnion() ? type.types.some((m) => m.flags & flags) : (type.flags & flags) !== 0;
}

/**
 * A `@defaultValue(...)` for `validateSchema`: a literal's value, or for an
 * expression that has to run, a value the field's type accepts.
 */
function defaultToCheck(node: ts.Expression, fieldType: string): unknown {
  if (ts.isIdentifier(node) && node.text === "undefined") return undefined;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isBigIntLiteral(ts.isPrefixUnaryExpression(node) ? node.operand : node)) return 0n;
  if (ts.isTemplateLiteral(node)) return "";
  const literal = evalLiteral(node);
  if (literal !== undefined) return literal;
  return fieldType === "date" ? new Date(0) : fieldType === "bigint" ? 0n : true;
}

/** The values that code beside `target` can name. */
function valuesInScope(ctx: MacroContext, target: ts.Node): ts.Symbol[] {
  const flags = ts.SymbolFlags.Value | ts.SymbolFlags.Alias;
  return ctx.typeChecker.getSymbolsInScope(ts.getOriginalNode(target), flags);
}

/** Names that Node gives every CommonJS file its own value of. */
const PER_FILE_NAMES = new Set(["require", "module", "exports", "__filename", "__dirname"]);

/**
 * A name in an inherited default that is something else, or nothing, beside
 * `target`, so the default can't be copied there. Compares symbols, so a
 * shadowed global counts. Names declared inside the default are fine.
 */
function nameNotAt(ctx: MacroContext, expr: ts.Expression, target: ts.Node): string | undefined {
  const inScope = new Set(valuesInScope(ctx, target));
  const otherFile = expr.getSourceFile() !== ctx.sourceFile;
  let found: string | undefined;
  const visit = (node: ts.Node): void => {
    if (found !== undefined) return;
    // `make<string>` and the class in `extends Base` count as type nodes, but run.
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isIdentifier(node) && node.text !== "undefined") {
      const parent = node.parent;
      const isKey =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isBindingElement(parent) && parent.propertyName === node);
      const symbol = ts.isShorthandPropertyAssignment(parent)
        ? ctx.typeChecker.getShorthandAssignmentValueSymbol(parent)
        : ctx.typeChecker.getSymbolAtLocation(node);
      const inside = (symbol?.declarations ?? []).some(
        (d) => d.getSourceFile() === expr.getSourceFile() && d.pos >= expr.pos && d.end <= expr.end
      );
      const same = symbol && inScope.has(symbol) && !(otherFile && PER_FILE_NAMES.has(node.text));
      if (!isKey && !inside && !same) found = node.text;
    }
    ts.forEachChild(node, visit);
  };
  visit(expr);
  return found;
}

/**
 * Whether this file declares or imports a value called `name` that `target`
 * can see. A generated constant would clash with it, or hide it.
 */
function declaresValue(ctx: MacroContext, target: ts.Node, name: string): boolean {
  return valuesInScope(ctx, target).some(
    (symbol) =>
      symbol.name === name &&
      (symbol.declarations ?? []).some((d) => d.getSourceFile() === ctx.sourceFile)
  );
}

// -------------------------------------------------------------------------
// @codec macro
// -------------------------------------------------------------------------

export const codecMacro = defineAttributeMacro({
  name: "codec",
  module: "@typesugar/codec",
  description: "Generate versioned codec for a type with schema evolution",
  validTargets: ["interface", "class"],
  expand(ctx: MacroContext, decorator, target, args) {
    if (!ts.isClassDeclaration(target) && !ts.isInterfaceDeclaration(target)) {
      return target;
    }
    const name = target.name?.text;
    if (!name) {
      ctx.reportError(target, "@codec requires a named class or interface");
      return target;
    }

    const options = readCodecOptions(ctx, decorator, args as readonly ts.Expression[]);
    if (!options) return target;

    const checker = ctx.typeChecker;
    let properties: ts.Symbol[];
    try {
      properties = checker.getPropertiesOfType(checker.getTypeAtLocation(target));
    } catch (e) {
      ctx.reportWarning(target, `@codec: Could not extract type for ${name}: ${String(e)}`);
      return target;
    }

    // An inherited field can be declared in another file, which this file's
    // diagnostics can't point into.
    const reportAt = (node: ts.Node, message: string) =>
      ctx.reportError(node.getSourceFile() === ctx.sourceFile ? node : decorator, message);

    if (declaresValue(ctx, target, `${name}Schema`)) {
      ctx.reportError(
        decorator,
        `@codec generates a constant named '${name}Schema', but that name is already in use here. ` +
          `Rename it or the type.`
      );
      return target;
    }

    const fields: FieldDescriptor[] = [];
    const declarations = new Map<string, ts.Node>();
    let malformed = false;
    for (const prop of properties) {
      const propName = prop.getName();
      // `__@` starts a symbol key's name; JSON has neither those nor `#name` fields.
      if (propName.startsWith("__@") || isPrivateName(prop)) continue;
      if (prop.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Prototype)) continue;
      const decl = prop.getDeclarations()?.[0];

      // Read from the declaration, not from `target`'s members, so an inherited
      // field keeps the annotations its base class gives it.
      const meta = decl
        ? readFieldMeta(decl, (node, message) => {
            malformed = true;
            reportAt(node, message);
          })
        : {};

      const inheritedDefault = meta.defaultValueExpr;
      if (inheritedDefault && decl?.parent !== ts.getOriginalNode(target)) {
        const outside = nameNotAt(ctx, inheritedDefault, target);
        if (outside !== undefined) {
          malformed = true;
          ctx.reportError(
            decorator,
            `@codec: the default of inherited field '${propName}' uses '${outside}', which can't ` +
              `be copied here. Use a literal there, or declare the field in this class.`
          );
        }
        // The printer reads a literal's text at its position, in this file.
        if (inheritedDefault.getSourceFile() !== ctx.sourceFile) {
          meta.defaultValueExpr = cloneWithoutPositions(inheritedDefault);
        }
      }

      let type: ts.Type | undefined;
      try {
        type = checker.getTypeOfSymbolAtLocation(prop, decl ?? target);
      } catch (e) {
        ctx.reportWarning(
          target,
          `@codec: could not resolve the type of '${propName}' (${String(e)}); using "unknown"`
        );
      }

      const written = meta.removed === undefined || meta.removed > options.version;
      if (written && decl && isNonPublic(prop)) {
        reportAt(
          decl,
          `@codec would write the non-public field '${propName}' to the encoded data. ` +
            `Make it public, or name it '#${propName}' to leave it out.`
        );
      }
      if (written && type && options.format !== "binary") {
        const lost = lostFieldType(ctx, type, decl ?? target);
        if (lost) {
          reportAt(
            decl ?? decorator,
            `@codec: field '${propName}' holds '${checker.typeToString(lost)}', which JSON doesn't ` +
              `give back. A field can be a Date or a bigint itself, or hold strings, numbers, ` +
              `booleans, null, and arrays and plain objects of those.`
          );
        }
      }

      if (decl) declarations.set(propName, decl);
      fields.push({
        name: propName,
        type: type ? schemaTypeOf(ctx, type) : "unknown",
        ...(prop.flags & ts.SymbolFlags.Optional || (type && admitsUndefined(type))
          ? { optional: true }
          : {}),
        ...meta,
      });
    }

    if (!malformed) {
      const errors = validateSchema({
        name,
        version: options.version,
        format: options.format ?? "json",
        fields: fields.map(({ defaultValueExpr, ...field }) => ({
          ...field,
          defaultValue: defaultValueExpr && defaultToCheck(defaultValueExpr, field.type),
        })),
      });
      for (const e of errors) {
        reportAt(
          declarations.get(e.field) ?? decorator,
          `@codec: field '${e.field}': ${e.message}`
        );
      }
    }

    const f = ctx.factory;
    const optionProps: ts.ObjectLiteralElementLike[] = [
      f.createPropertyAssignment("version", f.createNumericLiteral(options.version)),
    ];
    if (options.format) {
      optionProps.push(f.createPropertyAssignment("format", f.createStringLiteral(options.format)));
    }
    optionProps.push(
      f.createPropertyAssignment(
        "fields",
        f.createArrayLiteralExpression(
          fields.map((d) => fieldToAst(f, d)),
          true
        )
      )
    );
    // Import `defineSchema` (or reuse the file's existing binding): a file
    // can trigger `/** @codec */` with just `import "@typesugar/codec"`.
    const defineSchemaId = ctx.ensureImport("defineSchema", "@typesugar/codec");
    const defineSchemaCall = f.createCallExpression(defineSchemaId, undefined, [
      f.createStringLiteral(name),
      f.createObjectLiteralExpression(optionProps, true),
    ]);
    const stmt = f.createVariableStatement(
      undefined,
      f.createVariableDeclarationList(
        [f.createVariableDeclaration(`${name}Schema`, undefined, undefined, defineSchemaCall)],
        ts.NodeFlags.Const
      )
    );

    return [target, stmt];
  },
});

/**
 * Field decorators carry metadata that `@codec` reads off the declaration;
 * at expansion they only need to remove THEMSELVES from the member (the
 * decorator has no runtime meaning, and leaving it attached makes the
 * transformer re-visit the member and expand it again, forever).
 */
function stripDecorator(ctx: MacroContext, decorator: ts.Decorator, target: ts.Node): ts.Node {
  const f = ctx.factory;
  if (ts.isPropertyDeclaration(target)) {
    return f.updatePropertyDeclaration(
      target,
      target.modifiers?.filter((m) => m !== decorator),
      target.name,
      target.questionToken ?? target.exclamationToken,
      target.type,
      target.initializer
    );
  }
  if (ts.isPropertySignature(target)) {
    return f.updatePropertySignature(
      target,
      (target.modifiers as readonly ts.ModifierLike[] | undefined)?.filter(
        (m) => m !== decorator
      ) as ts.Modifier[] | undefined,
      target.name,
      target.questionToken,
      target.type
    );
  }
  ctx.reportError(decorator, "codec field decorators can only be applied to properties");
  return target;
}

function fieldDecoratorMacro(name: string, description: string) {
  return defineAttributeMacro({
    name,
    module: "@typesugar/codec",
    description,
    validTargets: ["property"],
    expand(ctx, decorator, target, _args) {
      return stripDecorator(ctx, decorator, target) as typeof target;
    },
  });
}

export const sinceMacro = fieldDecoratorMacro(
  "since",
  "Mark the version in which a field was introduced"
);

export const removedMacro = fieldDecoratorMacro(
  "removed",
  "Mark the version in which a field was removed"
);

export const renamedMacro = fieldDecoratorMacro(
  "renamed",
  "Mark that a field was renamed from an older name at a given version"
);

export const defaultValueMacro = fieldDecoratorMacro(
  "defaultValue",
  "Provide a default value for decoding older versions"
);

/** Register all codec macros with the global registry. Called on package import. */
export function register(): void {
  globalRegistry.register(codecMacro);
  globalRegistry.register(sinceMacro);
  globalRegistry.register(removedMacro);
  globalRegistry.register(renamedMacro);
  globalRegistry.register(defaultValueMacro);
}

// Auto-register on import (the transformer loads this entry for its side effects).
register();
