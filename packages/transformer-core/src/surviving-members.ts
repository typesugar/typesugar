/**
 * The accessors and methods of `@opaque`/`@adt` types that the expansion left
 * in the code (PEP-060 item 3 W2).
 *
 * The expanded program (B) is checked against the types as declared, where
 * `b.value` is valid, so TypeScript doesn't report one that wasn't erased. At
 * run time the value has no such member: the read gives `undefined` or the
 * call throws. Each is reported here as TS9228. The reads that were erased are
 * in B's text as well, as written; the expansion says which those are
 * (`erasedReads`).
 *
 * Found by declaration identity: the receiver's type is resolved through B's
 * checker to its declaration, and that declaration to the one of the program
 * the macros saw (A), whose type-rewrite index says which types are erased.
 * B's own index can't: an `@adt` alias is already expanded there.
 */

import * as ts from "typescript";
import {
  TS9228,
  type ErasedReads,
  type TypeRewriteEntry,
  findErasedReads,
  forEachTypeWithin,
  getTypeRewriteDeclarations,
  underlyingTypeOf,
} from "@typesugar/core";
import { ensureTypeRewriteProviders } from "./type-rewrite-providers.js";

/** TypeScript's "is possibly 'null'", "'undefined'" and both, for a name and for an expression. */
const POSSIBLY_NULLISH: ReadonlySet<number> = new Set([18047, 18048, 18049, 2531, 2532, 2533]);

/** An erased type of A. */
interface ErasedType {
  readonly entry: TypeRewriteEntry;
  readonly declaration: ts.InterfaceDeclaration | ts.TypeAliasDeclaration;
  readonly kind: "@opaque" | "@adt";
  /** The members a value doesn't have at run time, or may not (`unmapped`). */
  readonly members: ReadonlyMap<string, "rewritten" | "unmapped">;
}

/**
 * The diagnostics for `B`'s files that `inScope` accepts. `reported` are the
 * errors B already has: a member read the checker rejects isn't reported
 * twice. `erasedReads` gives, for one of B's files, the member reads in its
 * text that the JavaScript doesn't have.
 */
export function survivingMemberDiagnostics(
  A: ts.Program,
  B: ts.Program,
  inScope: (fileName: string) => boolean,
  reported: readonly ts.Diagnostic[],
  erasedReads?: (fileName: string) => ErasedReads | undefined
): ts.Diagnostic[] {
  ensureTypeRewriteProviders();
  const erased = erasedTypesOf(A);
  if (erased.byDeclaration.size === 0) return [];
  const checker = B.getTypeChecker();
  const typeOfDeclaration = matchDeclarations(A, erased.byDeclaration);
  const out: ts.Diagnostic[] = [];

  for (const sf of B.getSourceFiles()) {
    if (sf.isDeclarationFile || B.isSourceFileFromExternalLibrary(sf) || !inScope(sf.fileName)) {
      continue;
    }
    if (![...erased.names].some((n) => sf.text.includes(n))) continue;
    if (isUnchecked(A.getSourceFile(sf.fileName) ?? sf)) continue;
    const errors = reported.filter(
      (d) => d.file === sf && d.start !== undefined && d.category === ts.DiagnosticCategory.Error
    );

    const reads = erasedReads?.(sf.fileName);
    const { nodes: gone, unknown } = findErasedReads(sf, reads ?? {});
    if (unknown.size > 0) {
      // Say what was skipped (CLAUDE.md).
      console.error(
        `🧊 Warning: ${[...unknown].map((n) => `'${n}'`).join(", ")} in ${sf.fileName} was not checked for a missed erasure — the expanded text doesn't match the expansion`
      );
    }

    /** Report `name`, read at `at` from a value of `type`, if it was erased from it. */
    const check = (at: ts.Node, name: string, type: () => ts.Type): void => {
      if (!erased.names.has(name) || gone.has(at) || unknown.has(name)) return;
      let found: ErasedType | undefined;
      try {
        forEachTypeWithin(checker, type(), (t) => {
          if (found) return true;
          if (isMappedType(t)) {
            // `Readonly<Box<number>>` accepts a Box, whose members it has.
            found = (checker.getPropertyOfType(t, name)?.declarations ?? [])
              .map((d) => typeOfDeclaration(d.parent))
              .find((owner) => owner?.members.has(name));
            return true;
          }
          const declaration = [t.aliasSymbol, t.symbol]
            .flatMap((s) => s?.declarations ?? [])
            .find((d) => typeOfDeclaration(d) !== undefined);
          const candidate = declaration && typeOfDeclaration(declaration);
          if (!candidate) return false;
          const member = candidate.members.get(name);
          if (member && isMissing(checker, candidate, declaration, member, name, t, sf)) {
            found = candidate;
          }
          // An @adt alias' own variants are looked at as well.
          return candidate.members.size > 0;
        });
      } catch (error) {
        // Say what was skipped (CLAUDE.md).
        console.error(
          `🧊 Warning: '${name}' in ${sf.fileName} was not checked for a missed erasure — ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        return;
      }
      if (!found) return;
      const nameNode = ts.isPropertyAccessExpression(at)
        ? at.name
        : ts.isElementAccessExpression(at)
          ? at.argumentExpression
          : at;
      const start = nameNode.getStart(sf);
      // What is wrong with the read is said already: the member isn't there, or
      // it or its receiver may be `null` (which is why it wasn't erased).
      const isOn = (n: ts.Node, d: ts.Diagnostic): boolean =>
        d.start === n.getStart(sf) && d.start + (d.length ?? 0) === n.end;
      const receiver =
        ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)
          ? at.expression
          : undefined;
      if (
        errors.some(
          (d) =>
            isOn(nameNode, d) ||
            (POSSIBLY_NULLISH.has(d.code) && (isOn(at, d) || (receiver && isOn(receiver, d))))
        )
      ) {
        return;
      }
      if (suppressedInPlace(sf, start)) return;
      out.push(diagnosticAt(sf, nameNode, name, found));
    };

    const visit = (n: ts.Node): void => {
      if (ts.isPropertyAccessExpression(n)) {
        check(n, n.name.text, () => checker.getTypeAtLocation(n.expression));
      } else if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression)) {
        check(n, n.argumentExpression.text, () => checker.getTypeAtLocation(n.expression));
      } else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
        const key = n.dotDotDotToken ? undefined : (n.propertyName ?? n.name);
        const name = key && literalKey(key);
        if (key && name !== undefined) {
          check(key, name, () => checker.getTypeAtLocation(n.parent));
        }
      } else if (
        (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) &&
        erased.names.has(literalKey(n.name) ?? "") &&
        ts.isIdentifier(n.name) &&
        isAssignmentPattern(n.parent)
      ) {
        // `({ value } = b)`: the checker gives the property, not b's type.
        const property = checker.getPropertySymbolOfDestructuringAssignment(n.name);
        const owner = property?.declarations?.[0]?.parent;
        const type = owner && checker.getTypeAtLocation(owner);
        if (type) check(n.name, n.name.text, () => type);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}

function literalKey(name: ts.PropertyName | ts.BindingName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)
    ? name.expression.text
    : undefined;
}

/** Is the object literal `n` the target of a destructuring assignment? */
function isAssignmentPattern(n: ts.Node): boolean {
  let child = n;
  for (let parent = n.parent; parent; child = parent, parent = parent.parent) {
    if (ts.isBinaryExpression(parent)) {
      return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === child;
    }
    if (ts.isForOfStatement(parent)) return parent.initializer === child;
    if (
      !ts.isParenthesizedExpression(parent) &&
      !ts.isObjectLiteralExpression(parent) &&
      !ts.isArrayLiteralExpression(parent) &&
      !(ts.isPropertyAssignment(parent) && parent.initializer === child)
    ) {
      return false;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// The erased types of A
// ---------------------------------------------------------------------------

function erasedTypesOf(A: ts.Program): {
  byDeclaration: ReadonlyMap<ts.Node, ErasedType>;
  names: ReadonlySet<string>;
} {
  const byDeclaration = new Map<ts.Node, ErasedType>();
  const names = new Set<string>();
  const checker = A.getTypeChecker();
  const add = (declarations: readonly ts.Node[], type: ErasedType): void => {
    for (const name of type.members.keys()) names.add(name);
    for (const d of declarations) if (!byDeclaration.has(d)) byDeclaration.set(d, type);
  };
  const methodNames = (d: ts.InterfaceDeclaration): string[] =>
    d.members.flatMap((m) =>
      ts.isMethodSignature(m) && ts.isIdentifier(m.name) ? [m.name.text] : []
    );

  for (const [node, entry] of getTypeRewriteDeclarations(A)) {
    const declaration = node as ts.InterfaceDeclaration | ts.TypeAliasDeclaration;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const declarations = symbol?.declarations ?? [declaration];
    const members = new Map<string, "rewritten" | "unmapped">();
    if (ts.isInterfaceDeclaration(declaration)) {
      // Every declaration of it: an augmentation's members aren't there either.
      for (const d of declarations) {
        if (!ts.isInterfaceDeclaration(d)) continue;
        for (const m of d.members) {
          const name = m.name && literalKey(m.name as ts.PropertyName);
          if (name !== undefined) members.set(name, "unmapped");
        }
      }
      for (const name of entry.accessors?.keys() ?? []) members.set(name, "rewritten");
      for (const name of entry.methods?.keys() ?? []) members.set(name, "rewritten");
      add(declarations, { entry, declaration, kind: "@opaque", members });
      continue;
    }
    for (const name of entry.methods?.keys() ?? []) members.set(name, "rewritten");
    for (const name of entry.accessors?.keys() ?? []) members.set(name, "rewritten");
    if (!ts.isUnionTypeNode(declaration.type) || declaration.getSourceFile().isDeclarationFile) {
      add(declarations, { entry, declaration, kind: "@opaque", members });
      continue;
    }
    // An @adt: its values are built from the variants' fields, without the
    // method signatures. Reached through the alias or a narrowed variant.
    add(declarations, { entry, declaration, kind: "@adt", members });
    for (const variant of declaration.type.types) {
      if (!ts.isTypeReferenceNode(variant)) continue;
      let target = checker.getSymbolAtLocation(variant.typeName);
      if (target && target.flags & ts.SymbolFlags.Alias) target = checker.getAliasedSymbol(target);
      for (const d of target?.declarations ?? []) {
        // A library's own interface (`Date`) has its methods at run time.
        if (!ts.isInterfaceDeclaration(d) || d.getSourceFile().isDeclarationFile) continue;
        const own = new Map(methodNames(d).map((m) => [m, "rewritten" as const]));
        if (own.size > 0) add([d], { entry, declaration, kind: "@adt", members: own });
      }
    }
  }
  return { byDeclaration, names };
}

/**
 * A declaration of B → the erased type it declares in A. A file the
 * expansion didn't change is the same SourceFile in both. In one it did, the
 * two trees are different parses of the same file, so a declaration is found
 * at the same place: the same file, inside the same functions, blocks and
 * namespaces, and the same one in order where a place has several. That is
 * which declaration it is, not a lookup by type name.
 */
function matchDeclarations(
  A: ts.Program,
  erased: ReadonlyMap<ts.Node, ErasedType>
): (declaration: ts.Node) => ErasedType | undefined {
  const places = new Map<ts.SourceFile, Places>();
  const placesOf = (file: ts.SourceFile): Places => {
    let found = places.get(file);
    if (!found) places.set(file, (found = typeDeclarationPlaces(file)));
    return found;
  };
  const cache = new Map<ts.Node, ErasedType | undefined>();
  return (declaration) => {
    if (cache.has(declaration)) return cache.get(declaration);
    let found = erased.get(declaration);
    if (
      !found &&
      (ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration))
    ) {
      const file = declaration.getSourceFile();
      const inA = A.getSourceFile(file.fileName);
      if (inA && inA !== file) {
        const place = placesOf(file).placeOf.get(declaration);
        const here = place === undefined ? undefined : placesOf(file).at.get(place);
        const there = place === undefined ? undefined : placesOf(inA).at.get(place);
        // A different number of them there: no telling which this one is.
        if (here && there && here.length === there.length) {
          found = erased.get(there[here.indexOf(declaration)]);
        }
      }
    }
    cache.set(declaration, found);
    return found;
  };
}

/** A file's interfaces and type aliases, by where they are declared. */
interface Places {
  readonly at: ReadonlyMap<string, readonly ts.Node[]>;
  readonly placeOf: ReadonlyMap<ts.Node, string>;
}

function typeDeclarationPlaces(file: ts.SourceFile): Places {
  const at = new Map<string, ts.Node[]>();
  const placeOf = new Map<ts.Node, string>();
  const visit = (n: ts.Node, path: string): void => {
    const name = (n as ts.NamedDeclaration).name;
    const named = name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : "";
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) {
      const place = `${path}\0${named}`;
      placeOf.set(n, place);
      at.set(place, [...(at.get(place) ?? []), n]);
      return;
    }
    // What has a scope of its own, named or not.
    const isScope =
      ts.isModuleDeclaration(n) ||
      ts.isFunctionLike(n) ||
      ts.isClassLike(n) ||
      ts.isBlock(n) ||
      ts.isCaseBlock(n);
    const inner = isScope ? `${path}\0${ts.SyntaxKind[n.kind]} ${named}` : path;
    ts.forEachChild(n, (c) => visit(c, inner));
  };
  visit(file, "");
  return { at, placeOf };
}

function isMappedType(t: ts.Type): boolean {
  return (
    (t.flags & ts.TypeFlags.Object) !== 0 &&
    ((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) !== 0
  );
}

/** `// @ts-nocheck` in the source as written. */
function isUnchecked(file: ts.SourceFile): boolean {
  const directive = (file as unknown as { checkJsDirective?: { enabled: boolean } })
    .checkJsDirective;
  return directive?.enabled === false;
}

// ---------------------------------------------------------------------------
// Does the representation have the member?
// ---------------------------------------------------------------------------

/**
 * Is `name` missing from a value of `type.entry` at run time? A rewritten
 * member outside the type's module always counts: its companion function was
 * meant. Otherwise the representation may have one of its own (`length` of an
 * `@opaque string`), read from the tag's type; a representation this can't
 * read (a conditional type) isn't reported.
 */
function isMissing(
  checker: ts.TypeChecker,
  type: ErasedType,
  /** B's declaration of it. */
  declaration: ts.Node,
  member: "rewritten" | "unmapped",
  name: string,
  receiver: ts.Type,
  file: ts.SourceFile
): boolean {
  if (type.kind === "@adt") return true;
  if (member === "rewritten" && file.fileName !== type.declaration.getSourceFile().fileName) {
    return true;
  }
  const representation = underlyingTypeOf(type.entry);
  if (!representation) return member === "rewritten";
  const argument = (i: number): ts.Type | undefined =>
    (receiver.aliasTypeArguments ??
      ((receiver as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
        ? checker.getTypeArguments(receiver as ts.TypeReference)
        : []))[i];
  const has = representationHas(checker, representation, name, {
    declaration,
    has: (i) => {
      const type = argument(i);
      return type && typeHas(checker, type, name);
    },
    isKey: () => undefined,
  });
  return member === "rewritten" ? has !== true : has === false;
}

/** Where a type node is read: what its names mean, and what its type parameters stand for. */
interface TypeScope {
  readonly declaration: ts.Node;
  /** Does a value of type parameter `i`'s argument have the property? */
  has(i: number): boolean | undefined;
  /** Is the property's name in type parameter `i`'s argument (`Record<"a" | "b", V>`)? */
  isKey(i: number): boolean | undefined;
}

function typeHas(checker: ts.TypeChecker, t: ts.Type, name: string): boolean | undefined {
  return t.flags & ts.TypeFlags.Any ? undefined : checker.getPropertyOfType(t, name) !== undefined;
}

/** Whether a value of the type `node` has a property `name`; undefined when that isn't known. */
function representationHas(
  checker: ts.TypeChecker,
  node: ts.TypeNode,
  name: string,
  scope: TypeScope,
  depth = 0
): boolean | undefined {
  if (depth > 20) return undefined;
  const recur = (n: ts.TypeNode): boolean | undefined =>
    representationHas(checker, n, name, scope, depth + 1);
  const inType = (t: ts.Type): boolean | undefined => typeHas(checker, t, name);
  const inGlobal = (global: string): boolean | undefined => {
    const symbol = checker.resolveName(global, undefined, ts.SymbolFlags.Type, false);
    return symbol && inType(checker.getDeclaredTypeOfSymbol(symbol));
  };
  if (ts.isParenthesizedTypeNode(node)) return recur(node.type);
  if (ts.isUnionTypeNode(node)) {
    const parts = node.types.map(recur);
    return parts.includes(false) ? false : parts.includes(undefined) ? undefined : true;
  }
  if (ts.isIntersectionTypeNode(node)) {
    const parts = node.types.map(recur);
    return parts.includes(true) ? true : parts.includes(undefined) ? undefined : false;
  }
  if (ts.isTypeOperatorNode(node)) {
    return node.operator === ts.SyntaxKind.ReadonlyKeyword ? recur(node.type) : undefined;
  }
  if (ts.isArrayTypeNode(node) || ts.isTupleTypeNode(node)) return inGlobal("Array");
  if (ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node)) return inGlobal("Function");
  if (ts.isTypeLiteralNode(node)) {
    if (node.members.some(ts.isIndexSignatureDeclaration)) return undefined;
    return node.members.some((m) => m.name && literalKey(m.name as ts.PropertyName) === name);
  }
  if (ts.isLiteralTypeNode(node)) {
    if (node.literal.kind === ts.SyntaxKind.NullKeyword) return false;
    return inGlobal(
      ts.isStringLiteralLike(node.literal)
        ? "String"
        : node.literal.kind === ts.SyntaxKind.TrueKeyword ||
            node.literal.kind === ts.SyntaxKind.FalseKeyword
          ? "Boolean"
          : "Number"
    );
  }
  switch (node.kind) {
    case ts.SyntaxKind.StringKeyword:
      return inGlobal("String");
    case ts.SyntaxKind.NumberKeyword:
      return inGlobal("Number");
    case ts.SyntaxKind.BooleanKeyword:
      return inGlobal("Boolean");
    case ts.SyntaxKind.BigIntKeyword:
      return inGlobal("BigInt");
    case ts.SyntaxKind.SymbolKeyword:
      return inGlobal("Symbol");
    case ts.SyntaxKind.NullKeyword:
    case ts.SyntaxKind.UndefinedKeyword:
    case ts.SyntaxKind.UnknownKeyword:
      return false;
  }
  if (ts.isMappedTypeNode(node)) {
    const keys = node.typeParameter.constraint;
    if (node.nameType || !keys) return undefined;
    return ts.isTypeOperatorNode(keys) && keys.operator === ts.SyntaxKind.KeyOfKeyword
      ? recur(keys.type)
      : namesKey(keys, name, scope);
  }
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const index = parameterIndex(node, scope);
    if (index >= 0) return scope.has(index);
    // The names the tag uses mean what they do at the declaration.
    const { text } = node.typeName;
    const symbol = checker.resolveName(text, scope.declaration, ts.SymbolFlags.Type, false);
    if (!symbol) return undefined;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const alias = target.declarations?.find(ts.isTypeAliasDeclaration);
    if (alias?.typeParameters && node.typeArguments) {
      // `Readonly<Point>`: the alias's own type, with its argument's members.
      const args = node.typeArguments;
      return representationHas(
        checker,
        alias.type,
        name,
        {
          declaration: alias,
          has: (i) => args[i] && recur(args[i]),
          isKey: (i) => args[i] && namesKey(args[i], name, scope),
        },
        depth + 1
      );
    }
    return inType(checker.getDeclaredTypeOfSymbol(target));
  }
  return undefined;
}

/** Which of the scope's type parameters `node` is, or -1. */
function parameterIndex(node: ts.TypeReferenceNode, scope: TypeScope): number {
  const { typeName } = node;
  const { typeParameters } = scope.declaration as ts.InterfaceDeclaration;
  return ts.isIdentifier(typeName)
    ? (typeParameters ?? []).findIndex((p) => p.name.text === typeName.text)
    : -1;
}

/** Is `name` in the type of keys `node`? Undefined when that isn't known. */
function namesKey(node: ts.TypeNode, name: string, scope: TypeScope): boolean | undefined {
  if (ts.isParenthesizedTypeNode(node)) return namesKey(node.type, name, scope);
  if (ts.isUnionTypeNode(node)) {
    const parts = node.types.map((t) => namesKey(t, name, scope));
    return parts.includes(true) ? true : parts.includes(undefined) ? undefined : false;
  }
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
    return node.literal.text === name;
  }
  const index = ts.isTypeReferenceNode(node) ? parameterIndex(node, scope) : -1;
  return index >= 0 ? scope.isKey(index) : undefined;
}

// ---------------------------------------------------------------------------
// The diagnostic
// ---------------------------------------------------------------------------

function diagnosticAt(
  file: ts.SourceFile,
  node: ts.Node,
  member: string,
  type: ErasedType
): ts.Diagnostic {
  const start = node.getStart(file);
  const values: Record<string, string> = {
    member,
    kind: type.kind,
    type: type.entry.typeName,
  };
  return {
    file,
    start,
    length: node.end - start,
    category: ts.DiagnosticCategory.Error,
    code: TS9228.code,
    source: "typesugar",
    messageText: TS9228.messageTemplate.replace(/\{(\w+)\}/g, (_, key: string) => values[key]),
  };
}

/**
 * Does a `// @ts-ignore` or `// @ts-expect-error` that `file` still carries
 * cover the line of `pos`? TypeScript applies those to its own diagnostics
 * only. (The directives of a file the expansion changed are applied where the
 * check maps positions back.)
 */
function suppressedInPlace(file: ts.SourceFile, pos: number): boolean {
  const directives = (
    file as unknown as { commentDirectives?: ReadonlyArray<{ range: ts.TextRange }> }
  ).commentDirectives;
  if (!directives?.length) return false;
  const lines = file.getLineStarts();
  let line = file.getLineAndCharacterOfPosition(pos).line - 1;
  for (; line >= 0; line--) {
    const text = file.text.slice(lines[line], lines[line + 1]).trim();
    if (directives.some((d) => file.getLineAndCharacterOfPosition(d.range.pos).line === line)) {
      return true;
    }
    if (text !== "" && !text.startsWith("//")) return false;
  }
  return false;
}
