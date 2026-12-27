/**
 * What macros ask of a type or a symbol that TypeScript's public API has no
 * question for. Every read of a checker internal goes through here, so that
 * there is one list of what a checker other than TypeScript 6's own has to
 * answer (PEP-072). Internals of the syntax tree, of `ts.Program` and of the
 * emitter (its resolver, in the transformer's `keep-imports.ts`) are not in it.
 */

import * as ts from "typescript";
import { collectedFrom } from "./program-internals.js";

const intrinsicNameOf = (type: ts.Type): string | undefined =>
  (type as { intrinsicName?: string }).intrinsicName;

/**
 * Is `type` the `any` the checker gives where it could not resolve one (a name
 * that isn't in scope, a macro's own node), and not one that was written?
 */
export function isErrorType(type: ts.Type): boolean {
  if (!(type.flags & ts.TypeFlags.Any)) return false;
  const name = intrinsicNameOf(type);
  return name !== undefined && name !== "any";
}

/** The value of the type `true` or `false`; undefined for any other type, `boolean` too. */
export function booleanLiteralValue(type: ts.Type): boolean | undefined {
  return type.flags & ts.TypeFlags.BooleanLiteral ? intrinsicNameOf(type) === "true" : undefined;
}

/** Do types say where a value can be `null` or `undefined`? */
export function hasStrictNullChecks(checker: ts.TypeChecker): boolean {
  const type = checker.getUndefinedType();
  return checker.getNonNullableType(type) !== type;
}

/**
 * Is `type` the `undefined` a short-circuited optional chain gives until the
 * chain ends? The checker keeps it apart from the one that is declared.
 */
export function isShortCircuitUndefined(checker: ts.TypeChecker, type: ts.Type): boolean {
  return isOtherUndefined(checker, type, "optional");
}

/**
 * `type` without the `undefined` a short-circuited optional chain gives, for a
 * link further on in the chain. A `null` or `undefined` that is declared stays.
 */
export function withoutShortCircuit(checker: ts.TypeChecker, type: ts.Type): ts.Type {
  const { getNonOptionalType } = checker as { getNonOptionalType?(type: ts.Type): ts.Type };
  if (getNonOptionalType) return getNonOptionalType(type);
  // TypeScript 7 has no type to give for `User | null` with it taken out: an extension of
  // that isn't found after a `?.` further back, and the call is an error.
  const parts = type.isUnion() ? type.types : [type];
  const nullish = parts.filter((t) => t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined));
  return nullish.length > 0 && nullish.every((t) => isShortCircuitUndefined(checker, t))
    ? checker.getNonNullableType(type)
    : type;
}

/**
 * Is `type` the `undefined` that stands for "absent" in the type of an optional
 * property or tuple element under `exactOptionalPropertyTypes`? The checker
 * keeps it apart from the one that is declared.
 */
export function isMissingMarker(checker: ts.TypeChecker, type: ts.Type): boolean {
  return isOtherUndefined(checker, type, "missing");
}

function isOtherUndefined(checker: ts.TypeChecker, type: ts.Type, which: string): boolean {
  if (!(type.flags & ts.TypeFlags.Undefined)) return false;
  const { debugIntrinsicName: name } = type as { debugIntrinsicName?: string };
  // Without the name, any other `undefined` than the declared one counts.
  return name !== undefined ? name === which : type !== checker.getUndefinedType();
}

/**
 * The files that `symbol` is declared in, one for each declaration. To know where something comes
 * from, ask this and not its `declarations`: with the project's checker (PEP-072) a file is only
 * parsed for its syntax, and `lib.dom.d.ts` is 2.3 MB.
 */
export function declaringFiles(symbol: ts.Symbol): readonly ts.SourceFile[] {
  const { declaringFiles: known } = symbol as { declaringFiles?: readonly ts.SourceFile[] };
  return known ?? (symbol.declarations ?? []).map((d) => d.getSourceFile());
}

/**
 * The names of the files that the import `symbol` leads through, to where it is declared. Of what is
 * no import: where it is declared.
 */
export function* filesLeadingTo(checker: ts.TypeChecker, symbol: ts.Symbol): Generator<string> {
  const seen = new Set<ts.Symbol>();
  const next = (s: ts.Symbol): ts.Symbol | undefined =>
    s.flags & ts.SymbolFlags.Alias ? checker.getImmediateAliasedSymbol(s) : undefined;
  let at: ts.Symbol | undefined = next(symbol) ?? symbol;
  for (; at && !seen.has(at); at = next(at)) {
    seen.add(at);
    for (const { fileName } of declaringFiles(at)) yield fileName;
  }
}

/**
 * The file that `symbol` is declared in and the place there, if it has one declaration. Like
 * {@link declaringFiles}, it doesn't need the file to be parsed.
 */
export function declaredOnceAt(
  symbol: ts.Symbol
): { readonly file: ts.SourceFile; readonly place: number } | undefined {
  const files = declaringFiles(symbol);
  if (files.length !== 1) return undefined;
  const { declarationPlaces } = symbol as { declarationPlaces?: readonly number[] };
  const place = declarationPlaces?.[0] ?? symbol.declarations?.[0].pos;
  return place === undefined ? undefined : { file: files[0], place };
}

/**
 * `checker.getSymbolAtLocation` of each of `nodes`. The project's checker (PEP-072) is asked about
 * them in one message; ask this where all of them are looked at anyway.
 */
export function symbolsAtLocations(
  checker: ts.TypeChecker,
  nodes: readonly ts.Node[]
): readonly (ts.Symbol | undefined)[] {
  (checker as { aboutToAskSymbolsAt?(nodes: readonly ts.Node[]): void }).aboutToAskSymbolsAt?.(
    nodes
  );
  return nodes.map((node) => checker.getSymbolAtLocation(node));
}

/** Does `file` declare anything for every file: is it a script, or has it a `declare global`? */
export function declaresGlobals(file: ts.SourceFile): boolean {
  if (!ts.isExternalModule(file)) return true;
  // A program has collected them: the file's statements may not be parsed yet.
  const { moduleAugmentations } = collectedFrom(file);
  return moduleAugmentations
    ? moduleAugmentations.some(ts.isIdentifier)
    : file.statements.some((s) => (s.flags & ts.NodeFlags.GlobalAugmentation) !== 0);
}

/** The declarations of `symbol` that can have a body or a value; a declaration file has none. */
export function declarationsWithCode(symbol: ts.Symbol): readonly ts.Declaration[] {
  if (declaringFiles(symbol).every((f) => f.isDeclarationFile)) return [];
  return symbol.declarations ?? [];
}

/** The file that `signature` is declared in; see {@link declaringFiles}. */
export function declaringFileOf(signature: ts.Signature): ts.SourceFile | undefined {
  const known = signature as { declaringFile?: ts.SourceFile };
  return "declaringFile" in known ? known.declaringFile : signature.declaration?.getSourceFile();
}

/**
 * Is the last parameter of `signature` a `...rest`? Like {@link declaringFileOf}, it doesn't need
 * the file to be parsed, as the parameter's declaration does.
 */
export function hasRestParameter(signature: ts.Signature): boolean {
  const HAS_REST_PARAMETER = 1;
  const known = signature as { hasRestParameter?: boolean };
  if (known.hasRestParameter !== undefined) return known.hasRestParameter;
  return ((signature as { flags?: number }).flags! & HAS_REST_PARAMETER) !== 0;
}

/**
 * The file that is the module `symbol`. Undefined for a `declare module "fs"`, whose file isn't
 * parsed to learn that when it is a script.
 */
export function fileOfModule(symbol: ts.Symbol | undefined): ts.SourceFile | undefined {
  if (!symbol) return undefined;
  const isScript = (f: ts.SourceFile) => f.isDeclarationFile && !ts.isExternalModule(f);
  if (declaringFiles(symbol).every(isScript)) return undefined;
  return symbol.declarations?.find(ts.isSourceFile);
}

/**
 * Is `property` readonly because the checker computed it so: a member of a
 * mapped, union, intersected or spread type, of a tuple or of an `as const` value? Its
 * declaration, if it has one, need not say so. False for a property that isn't
 * computed, whatever its declaration says.
 */
export function isComputedReadonly(property: ts.Symbol): boolean {
  const CHECK_FLAGS_READONLY = 1 << 3;
  return (checkFlagsOf(property) & CHECK_FLAGS_READONLY) !== 0;
}

function checkFlagsOf(symbol: ts.Symbol): number {
  if (!(symbol.flags & ts.SymbolFlags.Transient)) return 0;
  return (symbol as { links?: { checkFlags?: number } }).links?.checkFlags ?? 0;
}

/** What `K` ranges over in the mapped type `{ [K in …]: … }`; undefined for any other type. */
export function mappedTypeConstraint(type: ts.Type): ts.Type | undefined {
  if (!isMappedType(type)) return undefined;
  // The checker stores it when it resolves the members.
  type.getProperties();
  return (type as { constraintType?: ts.Type }).constraintType;
}

/**
 * The type whose fields a mapped type goes over: `T` in `{ [K in keyof T]: … }` and in
 * `Pick<T, K>`, which `Omit` is made with. Undefined for one over other keys, like `Record`,
 * and null where the checker can't say which type it is.
 */
export function mappedTypeSource(type: ts.Type): ts.Type | null | undefined {
  if (!isMappedType(type)) return undefined;
  type.getProperties(); // As above.
  const { modifiersType: source } = type as { modifiersType?: ts.Type | null };
  if (source && source.flags & ts.TypeFlags.Unknown) return undefined;
  // TypeScript 6 leaves the parameter in it for `{ [P in K]: … } & {}`, with `K extends keyof T`.
  const keys = mappedTypeConstraint(type);
  return source && isInstantiable(source) && keys && !isInstantiable(keys) ? null : source;
}

/**
 * Is `type` a mapped type whose keys are known only when a type parameter is
 * (`Partial<T>`, or an `as` clause that uses `T`)?
 */
export function hasUnknownKeys(checker: ts.TypeChecker, type: ts.Type): boolean {
  if (!isMappedType(type)) return false;
  const { getIndexType } = checker as { getIndexType?(type: ts.Type): ts.Type };
  if (getIndexType) return isInstantiable(getIndexType(type));
  // TypeScript 7 has no `keyof type` to give. Its `as` clause is as written, for any key.
  const { nameType, typeParameter: key } = type as { nameType?: ts.Type; typeParameter?: ts.Type };
  const over = mappedTypeConstraint(type);
  return (!!over && isInstantiable(over)) || (!!nameType && usesParameter(checker, nameType, key));
}

/** Is `type` known only when a type parameter is: `T`, `keyof T`, or a type made with one? */
export function isInstantiable(type: ts.Type): boolean {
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
 * Does `type` use a type parameter, other than `except` and those it declares or infers
 * itself? True also when that can't be told.
 */
export function usesParameter(checker: ts.TypeChecker, type: ts.Type, except?: ts.Type): boolean {
  // By symbol: a type parameter's own constraint can have another type for the same one.
  let own = new Set<ts.Symbol | undefined>([except?.symbol]);
  let seen = new Set<ts.Type>();
  let asked = 0;
  /** What `parameter` extends and its default, as declared. */
  const usesInDeclaration = (parameter: ts.Type): boolean =>
    (parameter.symbol?.declarations ?? []).some(
      (d) =>
        ts.isTypeParameterDeclaration(d) &&
        [d.constraint, d.default].some((node) => node && uses(checker.getTypeFromTypeNode(node)))
    );
  const usesIn = (signature: ts.Signature): boolean => {
    const outside = { own, seen };
    // Its parameters are its own only in it: that of `typeof Table` has the `T` of the class.
    if (signature.typeParameters?.some((p) => !own.has(p.symbol))) {
      own = new Set([...own, ...signature.typeParameters.map((p) => p.symbol)]);
      seen = new Set(seen);
    }
    const found = usesInParts(signature);
    ({ own, seen } = outside);
    return found;
  };
  const usesInParts = (signature: ts.Signature): boolean => {
    const { thisParameter } = signature as { thisParameter?: ts.Symbol };
    return (
      (signature.typeParameters ?? []).some(usesInDeclaration) ||
      [...(thisParameter ? [thisParameter] : []), ...signature.parameters].some((p) =>
        uses(checker.getTypeOfSymbol(p))
      ) ||
      uses(checker.getTypePredicateOfSignature(signature)?.type) ||
      uses(signature.getReturnType())
    );
  };
  const uses = (type: ts.Type | undefined): boolean => {
    if (!type || seen.has(type)) return false;
    if (seen.size > 1000 || ++asked > 5000) return true; // It may have no end.
    seen.add(type);
    const { flags } = type;
    if (flags & ts.TypeFlags.TypeParameter) {
      if (type.symbol && own.has(type.symbol)) return false;
      const isInferred = type.symbol?.declarations?.some((d) => ts.isInferTypeNode(d.parent));
      return !isInferred || usesInDeclaration(type);
    }
    if (type.isUnionOrIntersection()) return type.types.some(uses);
    if (flags & ts.TypeFlags.TemplateLiteral)
      return (type as ts.TemplateLiteralType).types.some(uses);
    if (flags & ts.TypeFlags.StringMapping) return uses((type as ts.StringMappingType).type);
    if (flags & ts.TypeFlags.Index) return uses((type as ts.IndexType).type);
    if (flags & ts.TypeFlags.IndexedAccess) {
      const { objectType, indexType } = type as ts.IndexedAccessType;
      return uses(objectType) || uses(indexType);
    }
    if (flags & ts.TypeFlags.Conditional) {
      const { checkType, extendsType, resolvedTrueType, resolvedFalseType } =
        type as ts.ConditionalType;
      return [checkType, extendsType, resolvedTrueType, resolvedFalseType].some(uses);
    }
    if (!(flags & ts.TypeFlags.Object)) return (flags & ts.TypeFlags.Instantiable) !== 0;

    const { objectFlags } = type as ts.ObjectType;
    if (objectFlags & ts.ObjectFlags.Reference) {
      return checker.getTypeArguments(type as ts.TypeReference).some(uses);
    }
    if (objectFlags & ts.ObjectFlags.ClassOrInterface) return false; // One that isn't generic.
    if (objectFlags & ts.ObjectFlags.Mapped) {
      type.getProperties(); // The checker stores the parts when it resolves the members.
      const mapped = type as {
        typeParameter?: ts.Type;
        constraintType?: ts.Type;
        nameType?: ts.Type;
        templateType?: ts.Type;
      };
      own.add(mapped.typeParameter?.symbol);
      return [mapped.constraintType, mapped.nameType, mapped.templateType].some(uses);
    }
    return (
      type.getProperties().some((property) => uses(checker.getTypeOfSymbol(property))) ||
      type.getCallSignatures().some(usesIn) ||
      type.getConstructSignatures().some(usesIn) ||
      checker.getIndexInfosOfType(type).some((info) => uses(info.keyType) || uses(info.type))
    );
  };
  return uses(type);
}

const isMappedType = (type: ts.Type): boolean =>
  (type.flags & ts.TypeFlags.Object) !== 0 &&
  ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) !== 0;

/** `element[]`; undefined when the checker can't make one. */
export function arrayTypeOf(checker: ts.TypeChecker, element: ts.Type): ts.Type | undefined {
  return (checker as { createArrayType?(element: ts.Type): ts.Type }).createArrayType?.(element);
}

/**
 * The symbol a name stands for in a node the checker printed (`typeToTypeNode`
 * and its like): the declaration it means, whatever that name means where the
 * node goes. Undefined for a name the checker didn't print.
 */
export function symbolOfPrintedName(name: ts.Identifier): ts.Symbol | undefined {
  const { [PRINTED]: find, symbol } = name as PrintedName;
  return find ? find() : symbol;
}

/**
 * For a checker that has to look for that symbol: `find` is called when something asks.
 * (TypeScript's printer reads `symbol` on every name it writes, so it can't be a getter.)
 */
export function setSymbolOfPrintedName(
  name: ts.Identifier,
  find: () => ts.Symbol | undefined
): void {
  (name as PrintedName)[PRINTED] = find;
}

/** The same in each copy of this package. */
const PRINTED: unique symbol = Symbol.for("typesugar.symbolOfPrintedName") as never;
type PrintedName = ts.Identifier & {
  symbol?: ts.Symbol;
  [PRINTED]?: () => ts.Symbol | undefined;
};
