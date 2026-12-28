/**
 * Instances that `summon` and `= implicit()` derive in place (the deprecated
 * fallback, TS9009), and the TS9001 hint for a type the project doesn't own.
 * Imports only types from this package, so `typeclass.ts`, `implicits.ts` and
 * `auto-derive.ts` can all import it statically (no cycle).
 *
 * @packageDocumentation
 */

import * as ts from "typescript";
import type { DiagnosticFix, MacroContext } from "@typesugar/core";
import { pathsTo, topLevelNames, TS9009 } from "@typesugar/core";
import type { FailureText } from "./instance-messages.js";

/** The (typeclass, type) pairs already warned about, per file transform (its context). */
const derivedInPlaceWarned = new WeakMap<object, Set<string>>();

/**
 * The name to suggest for a declared instance: `cloneFeature` for
 * `Clone<Feature>`, `cloneFeaturePoint` for `Clone<Feature<Point>>`.
 */
export function suggestedInstanceName(typeclassName: string, typeName: string): string {
  const stem = typeName
    .split(/[^A-Za-z0-9_$]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
  return typeclassName.charAt(0).toLowerCase() + typeclassName.slice(1) + stem;
}

/** {@link suggestedInstanceName}, or `myEqString` where the file has that name already. */
export function freeInstanceName(
  { sourceFile }: Pick<MacroContext, "sourceFile">,
  typeclassName: string,
  typeName: string
): string {
  const name = suggestedInstanceName(typeclassName, typeName);
  return topLevelNames(sourceFile).has(name) ? `my${name[0].toUpperCase()}${name.slice(1)}` : name;
}

/**
 * `instance`, of a built-in derivation, with arrow functions for the functions that have the type
 * `this`, as those of `Show<this>` for `loud(this)`: in an arrow function it is the class around the
 * call, and in a method or a `function` it is an error (TS2526). One of a user's own may use what
 * an arrow function doesn't have, such as `arguments`.
 */
export function withThisInArrows(instance: ts.Expression): ts.Expression {
  const paths = pathsTo(instance, ts.isThisTypeNode);
  if (paths.size === 0) return instance;
  const { factory } = ts;
  const arrowOf = (fn: ts.MethodDeclaration | ts.FunctionDeclaration): ts.ArrowFunction =>
    factory.createArrowFunction(undefined, undefined, fn.parameters, fn.type, undefined, fn.body!);
  const visit = (node: ts.Node): ts.Node => {
    if (!paths.has(node)) return node;
    const visited = ts.visitEachChild(node, visit, undefined);
    if (ts.isMethodDeclaration(visited)) {
      return factory.createPropertyAssignment(visited.name, arrowOf(visited));
    }
    if (ts.isFunctionDeclaration(visited)) {
      const helper = factory.createVariableDeclaration(
        visited.name!,
        undefined,
        undefined,
        arrowOf(visited)
      );
      return factory.createVariableStatement(
        undefined,
        factory.createVariableDeclarationList([helper], ts.NodeFlags.Const)
      );
    }
    return visited;
  };
  return visit(instance) as ts.Expression;
}

/** An instance that was derived in place. */
interface DerivedInPlace {
  readonly typeclass: string;
  readonly type: string;
  /**
   * The summon is the whole initializer of a top-level const (`export const cloneFeature =
   * summon<Clone<Feature>>()`), which `derived<...>()` replaces in place.
   */
  readonly isInitializer: boolean;
  /** The fix to offer. */
  readonly fix: () => DiagnosticFix | undefined;
  /** What to say of the values that lack only a tag, if any. */
  readonly untagged: () => FailureText;
  // remove-in 1.0.0: this, with TS9805
  /** What to say of the instances of typeclasses that extend this one, if any. */
  readonly extending: () => readonly string[];
}

// remove-in 1.0.0: this, with TS9805
/**
 * `fix`, which a person has to choose if `extending` names an instance that may be meant instead: the
 * derived one can give another answer.
 */
export function undecided(
  fix: DiagnosticFix | undefined,
  extending: readonly string[]
): DiagnosticFix | undefined {
  // Changed in place: `settleInPlaceFixes` still changes the edits of a fix that it gave.
  if (fix && extending.length > 0) fix.safe = false;
  return fix;
}

/**
 * Warn (TS9009) that `summon` / an `= implicit()` parameter derived an instance
 * in place because none was in scope — once per (typeclass, type) per file.
 * The fallback is deprecated: a later release makes both find-only.
 */
export function warnDerivedInPlace(
  ctx: MacroContext,
  node: ts.Node,
  { typeclass, type, isInitializer, fix, untagged, extending }: DerivedInPlace
): void {
  let warned = derivedInPlaceWarned.get(ctx);
  if (!warned) {
    warned = new Set();
    derivedInPlaceWarned.set(ctx, warned);
  }
  const key = `${typeclass}<${type}>`;
  if (warned.has(key)) return;
  warned.add(key);
  const call = `derived<${key}>()`;
  const builder = ctx.diagnostic(TS9009).at(node).withArgs({ typeclass, type });
  const { notes, help, fix: tag } = untagged();
  for (const note of notes) builder.note(note);
  if (help) {
    // One that lacks a tag was probably meant, and is to be used, not a copy.
    builder.help(help).fix(tag).emit();
    return;
  }
  const others = extending();
  builder
    .help(
      ...others,
      isInitializer
        ? `Write \`${call}\` here instead of summon: summon will stop deriving instances in a future release.`
        : `Declare it once with \`export const ${suggestedInstanceName(typeclass, type)} = ${call};\` ` +
            `in a module of your own, and import that module where the instance is used. ` +
            `summon and implicit() will stop deriving instances in a future release.`
    )
    .fix(undecided(fix(), others))
    .emit();
}

/**
 * Help for a TS9001 on a type the project doesn't own (every declaration is in
 * a `.d.ts` or an external library, such as `Feature` from `@types/geojson`):
 * `@derive` can't go on it, so point at `derived<...>()`. Undefined otherwise.
 */
export function notOwnedTypeHelp(
  ctx: MacroContext,
  type: ts.Type | undefined,
  typeclassName: string,
  typeName: string
): string | undefined {
  const sym = type && (type.aliasSymbol ?? type.symbol);
  const decls = sym?.declarations ?? [];
  if (decls.length === 0) return undefined;
  const external = decls.every((d) => {
    const sf = d.getSourceFile();
    return sf.isDeclarationFile || ctx.program.isSourceFileFromExternalLibrary(sf);
  });
  if (!external) return undefined;
  const name = suggestedInstanceName(typeclassName, typeName);
  return (
    `\`${typeName}\` is declared outside this project, so it can't carry @derive. Declare its ` +
    `instance once, in a module of your own: \`export const ${name} = derived<${typeclassName}<${typeName}>>();\` ` +
    `(its fields need ${typeclassName} instances in scope there), or write one by hand with ` +
    `/** @impl ${typeclassName}<${typeName}> */.`
  );
}

/**
 * `sym` is a built-in object type: an interface or class declared in
 * TypeScript's default lib (`Array`, `ReadonlyArray`, `Map`, `Date`,
 * `Promise`, ...), whose properties are methods and internals rather than
 * fields. Decided by the symbol's kind and where it is declared, not by its
 * name. `some`: a library may augment a built-in (`declare global { interface
 * Array<T> ... }`), which doesn't make it a type with fields.
 */
export function isBuiltinObjectSymbol(program: ts.Program, sym: ts.Symbol | undefined): boolean {
  if (!sym || !(sym.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class))) return false;
  return (sym.declarations ?? []).some((d) =>
    program.isSourceFileDefaultLibrary(d.getSourceFile())
  );
}

/**
 * {@link isBuiltinObjectSymbol} for a resolved type: reads the type's OWN
 * symbol, never its alias. So `type Nums = number[]` is a built-in (Array),
 * while the lib's utility aliases (`Readonly<Point>`, `Partial<Point>`,
 * `Record<"a", number>`, `Pick<...>`) are not: they resolve to mapped or
 * anonymous object types whose symbol is a type literal, with ordinary fields.
 *
 * A homomorphic mapped type (`Readonly<T>`, `Partial<T>`, `Pick<T, K>`, a
 * user's `{ [K in keyof T]: ... }`, or an alias of an application of one) is
 * a built-in exactly when the type it maps, `T`, is one -- by symbol, the
 * same test as for `T` itself (review 6: `Readonly<AppError>`, with
 * `AppError` a user interface extending `Error`, was a built-in because some
 * of its properties are declared in lib's `Error`, while
 * `derived<Eq<AppError>>()` derived). `T` is read from the mapped type's
 * declaration and the alias application's type arguments. When it can't be
 * determined, the mapped type is a built-in only if every property is
 * declared as a member of a lib interface or class.
 */
export function isBuiltinObjectType(program: ts.Program, type: ts.Type, depth = 0): boolean {
  if (isBuiltinObjectSymbol(program, type.symbol)) return true;
  if (!(type.flags & ts.TypeFlags.Object)) return false;
  if (!((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped)) return false;
  const checker = program.getTypeChecker();
  const source = depth < 8 ? mappedTypeSource(checker, type) : undefined;
  if (source) return isBuiltinObjectType(program, source, depth + 1);
  const props = type.getProperties();
  return (
    props.length > 0 &&
    props.every((prop) =>
      (prop.declarations ?? []).some(
        (d) =>
          (ts.isInterfaceDeclaration(d.parent) || ts.isClassDeclaration(d.parent)) &&
          program.isSourceFileDefaultLibrary(d.getSourceFile())
      )
    )
  );
}

/**
 * The built-in under a type: one of its bases, or a member of its intersection,
 * that TypeScript's lib declares and that has a method (`Set<string>` for
 * `interface Tags extends Set<string> {}`). What it holds is only reachable
 * through its methods, so a type's fields don't say it, and no instance can be
 * built from them. `Error` has no method there: an error's fields are its own.
 *
 * Read from the declarations, by where they are, not by their names. Not for a
 * union: ask it of each member.
 */
export function builtinUnder(program: ts.Program, type: ts.Type, depth = 0): ts.Type | undefined {
  const checker = program.getTypeChecker();
  if (checker.isTupleType(type)) return type;
  const isInLib = type.symbol?.declarations?.some(
    (d) => ts.isInterfaceDeclaration(d) && program.isSourceFileDefaultLibrary(d.getSourceFile())
  );
  if (isInLib && type.getProperties().some((p) => p.flags & ts.SymbolFlags.Method)) return type;
  if (depth > 20 || !(type.flags & ts.TypeFlags.StructuredType)) return undefined;
  const under = (t: ts.Type): ts.Type | undefined => builtinUnder(program, t, depth + 1);
  if (type.isIntersection()) return type.types.map(under).find((t) => t !== undefined);
  const { objectFlags } = type as ts.ObjectType;
  if (objectFlags & ts.ObjectFlags.Mapped) {
    // `Pick<DOMRect, "x" | "y">` keeps no method, so nothing is out of a derive's reach.
    const source = keepsMethod(checker, type) ? mappedTypeSource(checker, type) : undefined;
    return source && under(source);
  }
  const declared =
    objectFlags & ts.ObjectFlags.Reference ? (type as ts.TypeReference).target : type;
  if (!declared.isClassOrInterface()) return undefined;
  return checker
    .getBaseTypes(declared)
    .map(under)
    .find((t) => t !== undefined);
}

/** Does the mapped type `type` still have one of the methods of the type it maps? */
function keepsMethod(checker: ts.TypeChecker, type: ts.Type): boolean {
  // The checker calls each property of a mapped type a property. One that was
  // a method may have another type: `{ [K in keyof T]: boolean }`.
  const isMethod = (d: ts.Declaration) => ts.isMethodSignature(d) || ts.isMethodDeclaration(d);
  return type
    .getProperties()
    .some(
      (p) =>
        p.declarations?.some(isMethod) &&
        checker.getNonNullableType(checker.getTypeOfSymbol(p)).getCallSignatures().length > 0
    );
}

/**
 * The type a homomorphic mapped type maps (`T` in `{ [P in keyof T]: ... }`,
 * or in `{ [P in K]: ... }` with `K extends keyof T`): the type parameter's
 * index in the alias declaring the mapped type, looked up in the type
 * arguments that alias was applied with -- the type's own alias arguments
 * (`Readonly<Map<K, V>>`), or, for an alias of an application (`type RM =
 * Readonly<Map<K, V>>`), the application in that alias's declaration. By
 * symbol throughout; undefined when the shape is anything else.
 */
function mappedTypeSource(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  const decl = type.symbol?.declarations?.find(ts.isMappedTypeNode);
  if (!decl) return undefined;
  const typeParamOf = (node: ts.TypeNode | undefined) => {
    if (!node || !ts.isTypeReferenceNode(node)) return undefined;
    return checker
      .getSymbolAtLocation(node.typeName)
      ?.declarations?.find(ts.isTypeParameterDeclaration);
  };
  let constraint = decl.typeParameter.constraint;
  const keyParam = typeParamOf(constraint);
  if (keyParam) constraint = keyParam.constraint;
  if (
    !constraint ||
    !ts.isTypeOperatorNode(constraint) ||
    constraint.operator !== ts.SyntaxKind.KeyOfKeyword
  ) {
    return undefined;
  }
  const mapped = typeParamOf(constraint.type);
  const alias = mapped?.parent;
  if (!mapped || !alias || !ts.isTypeAliasDeclaration(alias) || !alias.typeParameters) {
    return undefined;
  }
  const index = alias.typeParameters.indexOf(mapped);
  const aliasSymbol = checker.getSymbolAtLocation(alias.name);
  if (index < 0 || !aliasSymbol) return undefined;
  if (type.aliasSymbol === aliasSymbol) return type.aliasTypeArguments?.[index];
  // An alias of an application of it, possibly through further aliases.
  let outer = type.aliasSymbol;
  for (let i = 0; outer && i < 8; i++) {
    const body = outer.declarations?.find(ts.isTypeAliasDeclaration)?.type;
    if (!body || !ts.isTypeReferenceNode(body)) return undefined;
    let target = checker.getSymbolAtLocation(body.typeName);
    if (target && target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target);
    if (target === aliasSymbol) {
      const arg = body.typeArguments?.[index];
      return arg ? checker.getTypeFromTypeNode(arg) : undefined;
    }
    outer = target;
  }
  return undefined;
}

/**
 * Help for a missing instance whose type is a primitive (`number`, `string`,
 * `boolean`, `bigint`, `symbol`, or a literal of one), which no `@derive` or
 * `derived<...>()` can build: the instance has to come from a module. Decided
 * by the type's flags, not its printed name. Undefined for any other type.
 */
export function primitiveInstanceHelp(
  type: ts.Type | undefined,
  typeclassName: string,
  typeName: string,
  program?: ts.Program
): string | undefined {
  const primitive =
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.StringLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.ESSymbolLike;
  if (!type) return undefined;
  // A built-in object type (Array, Map, Date, ...: declared in TypeScript's
  // lib) isn't derived either; derived<...>() rejects it.
  if (program && !(type.flags & primitive) && isBuiltinObjectType(program, type)) {
    return (
      `${typeName} is a built-in type, which derivation doesn't take apart. Bring a ` +
      `${typeclassName}<${typeName}> instance into scope (a library's, such as @typesugar/std's ` +
      `instances and instance constructors, or your own: /** @impl ${typeclassName}<${typeName}> */).`
    );
  }
  if (!(type.flags & primitive)) return undefined;
  return (
    `${typeName} is a primitive, so there is nothing to derive ${typeclassName} from. Bring a ` +
    `${typeclassName}<${typeName}> instance into scope (import the module that provides it; ` +
    `a library's typeclasses, such as @typesugar/std's and @typesugar/fp's, come with instances ` +
    `for the primitives they support), ` +
    `or declare one: /** @impl ${typeclassName}<${typeName}> */`
  );
}
