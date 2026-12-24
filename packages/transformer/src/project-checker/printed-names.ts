/**
 * What a name in a printed type stands for. TypeScript 6 says so on the name
 * (`symbolOfPrintedName` in `@typesugar/core`), 7 doesn't: the symbol is found among
 * those the type is made of, or where a declaration of the type writes the name.
 */

import * as ts from "typescript";
import { canonicalSymbol } from "@typesugar/core";
import type { Failures } from "./failure.js";
import type { Meaning } from "./type-nodes.js";

const { SymbolFlags, TypeFlags, ObjectFlags } = ts;

type Part = ts.Type | ts.Signature;

interface Internal {
  resolveName(
    name: string,
    location: ts.Node | undefined,
    meaning: ts.SymbolFlags,
    excludeGlobals: boolean
  ): ts.Symbol | undefined;
}

/** For the names in `part` as `checker` wrote it at `enclosing`. */
export function meaningIn(
  part: Part,
  enclosing: ts.Node | undefined,
  flags: ts.NodeBuilderFlags | undefined,
  checker: ts.TypeChecker,
  failures: Failures
): Meaning {
  const any = SymbolFlags.Type | SymbolFlags.Value | SymbolFlags.Namespace | SymbolFlags.Alias;
  const lookUp = (name: string) => {
    const found = (checker as unknown as Internal).resolveName(name, enclosing, any, false);
    return found && canonicalSymbol(checker, found);
  };
  /** A type alias is written by name where it can be, and otherwise as what it stands for. */
  const isByName = (alias: ts.Symbol): boolean => {
    if ((flags ?? 0) & ts.NodeBuilderFlags.UseAliasDefinedOutsideCurrentScope) return true;
    const [first] = checker.symbolToString(alias, enclosing).split(".");
    const found = lookUp(first);
    for (let at: ts.Symbol | undefined = alias; at && found; at = parentOf(at)) {
      if (canonicalSymbol(checker, at) === found) return true;
    }
    return false;
  };

  /** 7 writes a type as its declaration does where the names mean the same: `Maybe<User> | "gone"`. */
  const isWrittenWith = (name: string, symbol: ts.Symbol): boolean => {
    const meant = [...declarations].flatMap((d) => meaningsWrittenIn(d, name, checker));
    return meant.length > 0 && meant.every((s) => canonicalSymbol(checker, s) === symbol);
  };

  let symbols: readonly ts.Symbol[] | undefined;
  const declarations = new Set<ts.Node>();
  return (name) => {
    const here = lookUp(name);
    symbols ??= [...new Set(symbolsOf(part, checker, isByName, declarations))];
    const meant = new Set<ts.Symbol>();
    for (const symbol of symbols) {
      const canonical = canonicalSymbol(checker, symbol);
      // One of that name which the file imports under another is written with the other.
      const isWrittenSo =
        canonical === here ||
        (symbol.name === name && checker.symbolToString(symbol, enclosing) === name);
      if (isWrittenSo) meant.add(canonical);
    }
    if (meant.size === 1) return [...meant][0];
    // A type parameter renamed to be unique (`T_1`), which means nothing here.
    if (meant.size === 0 && !here) return undefined;
    if (meant.size === 0 && here && isWrittenWith(name, here)) return here;
    throw failures.record(`it doesn't say which \`${name}\` it wrote in a type`);
  };
}

/** What `name` stands for in the types that `declaration` writes, wherever it starts a name there. */
function meaningsWrittenIn(
  declaration: ts.Node,
  name: string,
  checker: ts.TypeChecker
): ts.Symbol[] {
  const found: ts.Symbol[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isBlock(node)) return;
    const isLater =
      (ts.isQualifiedName(node.parent) && node.parent.right === node) ||
      (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node);
    if (ts.isIdentifier(node) && node.text === name && !isLater && isInType(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (symbol) found.push(symbol);
    }
    ts.forEachChild(node, visit);
  };
  visit(declaration);
  return found;
}

/** Is `name` the first of a type's name, or of `typeof name`? */
function isInType(name: ts.Identifier): boolean {
  let whole: ts.Node = name;
  while (ts.isQualifiedName(whole.parent)) whole = whole.parent;
  return ts.isTypeQueryNode(whole.parent) || ts.isPartOfTypeNode(name);
}

/**
 * The symbols that a type or signature can be written with, those of what it is made of too.
 * Adds what declares its members and signatures to `declarations`.
 */
function* symbolsOf(
  part: Part,
  checker: ts.TypeChecker,
  isByName: (alias: ts.Symbol) => boolean,
  declarations: Set<ts.Node>
): Iterable<ts.Symbol> {
  const seen = new Set<ts.Type>();
  const queue: ts.Type[] = [];
  const add = (type: ts.Type | undefined) => {
    if (type && !seen.has(type)) {
      seen.add(type);
      queue.push(type);
    }
  };
  const addSignature = (signature: ts.Signature) => {
    if (signature.declaration) declarations.add(signature.declaration);
    signature.typeParameters?.forEach(add);
    const { thisParameter } = signature as { thisParameter?: ts.Symbol };
    for (const parameter of [...(thisParameter ? [thisParameter] : []), ...signature.parameters]) {
      add(checker.getTypeOfSymbol(parameter));
    }
    add(checker.getTypePredicateOfSignature(signature)?.type);
    add(signature.getReturnType());
  };
  if ("getReturnType" in part) addSignature(part);
  else add(part);

  for (const type of queue) {
    const { flags } = type;
    if (type.aliasSymbol) {
      yield* withParents(type.aliasSymbol);
      type.aliasTypeArguments?.forEach(add);
      if (isByName(type.aliasSymbol)) continue;
    }
    const { symbol } = type as { symbol?: ts.Symbol };
    if (symbol) yield* withParents(symbol);
    if (flags & TypeFlags.TypeParameter) {
      add(type.getConstraint());
      add(type.getDefault());
    } else if (flags & TypeFlags.UnionOrIntersection) {
      (type as ts.UnionOrIntersectionType).types.forEach(add);
    } else if (flags & TypeFlags.TemplateLiteral) {
      (type as ts.TemplateLiteralType).types.forEach(add);
    } else if (flags & TypeFlags.IndexedAccess) {
      add((type as ts.IndexedAccessType).objectType);
      add((type as ts.IndexedAccessType).indexType);
    } else if (flags & (TypeFlags.Index | TypeFlags.StringMapping)) {
      add((type as ts.IndexType | ts.StringMappingType).type);
    } else if (flags & TypeFlags.Conditional) {
      const { checkType, extendsType, resolvedTrueType, resolvedFalseType } =
        type as ts.ConditionalType;
      [checkType, extendsType, resolvedTrueType, resolvedFalseType].forEach(add);
    }
    if (!(flags & TypeFlags.Object)) continue;

    const { objectFlags } = type as ts.ObjectType;
    if (objectFlags & ObjectFlags.Reference) {
      checker.getTypeArguments(type as ts.TypeReference).forEach(add);
    } else if (objectFlags & ObjectFlags.Mapped) {
      const { typeParameter, constraintType, nameType, templateType } = type as unknown as Record<
        string,
        ts.Type | undefined
      >;
      [typeParameter, constraintType, nameType, templateType].forEach(add);
    } else if (objectFlags & ObjectFlags.Anonymous) {
      // `typeof` one of these; anything else is written out member by member.
      const byName = SymbolFlags.Class | SymbolFlags.Enum | SymbolFlags.ValueModule;
      if (symbol && symbol.flags & byName) continue;
      for (const property of type.getProperties()) {
        property.declarations?.forEach((d) => declarations.add(d));
        yield* symbolsOfComputedName(property, checker);
        add(checker.getTypeOfSymbol(property));
      }
      type.getCallSignatures().forEach(addSignature);
      type.getConstructSignatures().forEach(addSignature);
      for (const { keyType, type: value } of checker.getIndexInfosOfType(type)) {
        add(keyType);
        add(value);
      }
    }
  }
}

/** The `Symbol` of `[Symbol.iterator]`. */
function* symbolsOfComputedName(property: ts.Symbol, checker: ts.TypeChecker): Iterable<ts.Symbol> {
  for (const declaration of property.declarations ?? []) {
    const name = ts.getNameOfDeclaration(declaration);
    if (!name || !ts.isComputedPropertyName(name)) continue;
    let first: ts.Expression = name.expression;
    while (ts.isPropertyAccessExpression(first)) first = first.expression;
    const symbol = checker.getSymbolAtLocation(first);
    if (symbol) yield symbol;
  }
}

/** `A.B` starts with `A`. */
function* withParents(symbol: ts.Symbol): Iterable<ts.Symbol> {
  for (let at: ts.Symbol | undefined = symbol; at; at = parentOf(at)) yield at;
}

const parentOf = (symbol: ts.Symbol): ts.Symbol | undefined =>
  (symbol as { parent?: ts.Symbol }).parent;
