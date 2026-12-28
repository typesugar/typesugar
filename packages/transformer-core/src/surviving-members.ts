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
 * A value can also lose its members on the way: used as a structural type
 * (structural-uses.ts), or copied by a spread or a rest. Those are TS9230.
 *
 * Found by declaration identity: the receiver's type is resolved through B's
 * checker to its declaration, and that declaration to the one of the program
 * the macros saw (A), whose type-rewrite index says which types are erased.
 * B's own index can't: an `@adt` alias is already expanded there.
 *
 * The opposite is reported too: a member erased by the type of another
 * variable, where the value isn't an erased one (`isWronglyErased`).
 */

import * as ts from "typescript";
import {
  TS9228,
  TS9230,
  type DiagnosticDescriptor,
  type ErasedReads,
  type HasMember,
  type TypeRewriteEntry,
  askMember,
  declaringFiles,
  findErasedReads,
  forEachTypeWithin,
  getTypeRewriteDeclarations,
  hasMember,
  valueAccessorOf,
  isProjectSource,
  keepFor,
} from "@typesugar/core";
import { type ErrorsIfOptional, structuralUses } from "./structural-uses.js";
import { ensureTypeRewriteProviders } from "./type-rewrite-providers.js";

/** TypeScript's "is possibly 'null'", "'undefined'" and both, for a name and for an expression. */
const POSSIBLY_NULLISH: ReadonlySet<number> = new Set([18047, 18048, 18049, 2531, 2532, 2533]);

/** TypeScript's "Unused '@ts-expect-error' directive." */
const UNUSED_EXPECT_ERROR = 2578;

/** An erased type of A. */
export interface ErasedType {
  readonly entry: TypeRewriteEntry;
  readonly declaration: ts.InterfaceDeclaration | ts.TypeAliasDeclaration;
  readonly kind: "@opaque" | "@adt";
  readonly members: ReadonlyMap<string, Member>;
}

/**
 * A member that a value of an erased type may not have at run time:
 *
 * - `rewritten`: a companion function or the value itself was meant;
 * - `unmapped`: declared, and rewritten to nothing. The representation may
 *   have one of its own.
 */
type Member = "rewritten" | "unmapped";

export interface SurvivingMemberParams {
  readonly A: ts.Program;
  readonly B: ts.Program;
  /** Which of B's files to look in. */
  readonly inScope: (fileName: string) => boolean;
  /** B's errors: a member read the checker rejects isn't reported twice. */
  readonly reported: readonly ts.Diagnostic[];
  /** For one of B's files, the member reads in its text that the JavaScript doesn't have. */
  readonly erasedReads?: (fileName: string) => ErasedReads | undefined;
  /** Collects the "unused `@ts-expect-error`" errors of `reported` that one of these answers. */
  readonly answered?: Set<ts.Diagnostic>;
  readonly errorsIfOptional?: ErrorsIfOptional;
}

/** The members of erased types that the expansion left in B's files, or that a value loses there. */
export function survivingMemberDiagnostics(params: SurvivingMemberParams): ts.Diagnostic[] {
  const { A, B, inScope, reported, erasedReads, answered } = params;
  const keep = keepFor(B);
  ensureTypeRewriteProviders();
  const erased = erasedTypesOf(A);
  if (erased.byDeclaration.size === 0) return [];
  const checker = B.getTypeChecker();
  const typeOfDeclaration = matchDeclarations(A, erased.byDeclaration);
  const filesWithOne = new Set(
    Array.from(erased.byDeclaration.keys(), (d) => d.getSourceFile().fileName)
  );
  /** The declarations of `symbol`, or none if no file of them declares an erased type (PEP-072: they aren't parsed). */
  const declarationsOf = (symbol: ts.Symbol | undefined): readonly ts.Declaration[] =>
    symbol && declaringFiles(symbol).some((file) => filesWithOne.has(file.fileName))
      ? (symbol.declarations ?? [])
      : [];
  const out: ts.Diagnostic[] = [];

  /** Does a directive in `file` cover the line of `pos`? One that does is used: it is put in `used`. */
  const suppressedBy =
    (used: Set<ts.Diagnostic> | undefined) =>
    (file: ts.SourceFile, pos: number): boolean => {
      const directive = suppressedInPlace(file, pos);
      if (directive === undefined) return false;
      for (const d of reported) {
        if (d.code === UNUSED_EXPECT_ERROR && d.file === file && d.start === directive) {
          used?.add(d);
        }
      }
      return true;
    };

  /** The erased type that `t`, a type of B's or of the program made from it, refers to. */
  const erasedTypeOf = (t: ts.Type): ErasedType | undefined =>
    [t.aliasSymbol, t.symbol]
      .flatMap(declarationsOf)
      .map(typeOfDeclaration)
      .find((e) => e !== undefined);

  /**
   * Is `name` on the representation of `type`, for each type that can be? A's
   * to say. With `copied`: on a copy of it (`{ ...x }`)?
   *
   * A `value` that is a member's, and that the declaration has no problem with,
   * counts as there: `value: T | undefined` where only some values have one says
   * what the read gives.
   */
  const onRepresentation = (
    type: ErasedType,
    name: string,
    copied = false
  ): readonly (HasMember | number)[] | undefined => {
    const { declaration, entry } = type;
    if (!ts.isInterfaceDeclaration(declaration) || type.kind !== "@opaque") return [false];
    const parts = askMember(A, declaration, entry.underlyingTypeText, name, copied);
    if (name !== "value" || !parts?.includes(false) || parts.every((p) => p === false)) {
      return parts;
    }
    const value = valueAccessorOf(declaration, entry.underlyingTypeText, A);
    return value?.reads === "member" && !value.problem ? [true] : parts;
  };

  /** Has a value of `t`, a type of `checker`'s, a member `name` at run time? */
  const hasAtRunTime = (
    checker: ts.TypeChecker,
    t: ts.Type,
    name: string,
    copied = false,
    depth = 0
  ): HasMember => {
    if (depth > 20) return undefined;
    const every = (parts: readonly HasMember[]): HasMember => {
      if (parts.includes(false)) return false;
      if (parts.includes(undefined)) return undefined;
      return parts.includes("open") ? "open" : true;
    };
    if (t.isUnion())
      return every(t.types.map((u) => hasAtRunTime(checker, u, name, copied, depth + 1)));
    const type = erasedTypeOf(t);
    if (!type || !ts.isInterfaceDeclaration(type.declaration))
      return hasMember(checker, t, name, copied);
    const args =
      (t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
        ? checker.getTypeArguments(t as ts.TypeReference)
        : [];
    const parts = onRepresentation(type, name, copied);
    return (
      parts &&
      every(
        parts.map((p) =>
          typeof p === "number"
            ? args[p] && hasAtRunTime(checker, args[p], name, copied, depth + 1)
            : p
        )
      )
    );
  };

  /**
   * Is `name` missing from `t`, a value of `type`? A rewritten member outside
   * the type's module always counts: its companion function was meant.
   * Otherwise the representation may have one of its own (`length` of an
   * `@opaque string`). Not reported when that can't be told.
   */
  const isMissing = (
    type: ErasedType,
    member: Member,
    name: string,
    t: ts.Type,
    file: ts.SourceFile
  ): boolean => {
    if (type.kind === "@adt") return true;
    // Its accessor reads the value itself, whatever the value has.
    if (type.entry.accessors?.has(name)) return true;
    if (member === "rewritten" && file.fileName !== type.declaration.getSourceFile().fileName) {
      return true;
    }
    const has = hasAtRunTime(checker, t, name);
    return member === "rewritten" ? has !== true : has === false;
  };

  /** Is `name` missing from every value of `type`, whatever its type arguments? */
  const isLost = (type: ErasedType, name: string): boolean =>
    type.members.has(name) &&
    (type.entry.accessors?.has(name) || onRepresentation(type, name)?.includes(false) === true);

  const checked: ts.SourceFile[] = [];
  for (const sf of B.getSourceFiles()) {
    if (!isProjectSource(B, sf) || !inScope(sf.fileName)) continue;
    if (isUnchecked(A.getSourceFile(sf.fileName) ?? sf)) continue;
    checked.push(sf);
    const { found, used } = keep("erased members", sf.fileName, () => lookIn(sf));
    out.push(...found);
    used.forEach((d) => answered?.add(d));
  }
  out.push(...structuralUseDiagnostics());
  return out;

  function lookIn(sf: ts.SourceFile): { found: ts.Diagnostic[]; used: Set<ts.Diagnostic> } {
    const out: ts.Diagnostic[] = [];
    const used = new Set<ts.Diagnostic>();
    const isSuppressed = suppressedBy(used);
    const errors = reported.filter(
      (d) => d.file === sf && d.start !== undefined && d.category === ts.DiagnosticCategory.Error
    );

    /**
     * A copy of an erased value has none of the members its type is given.
     * `others` are the names that the code gives or takes itself: with one of
     * the members among them, it doesn't rely on the copy (`{ ...cents, value: 1 }`).
     */
    const checkCopy = (
      value: ts.Node,
      type: ts.Type,
      others: readonly (ts.PropertyName | ts.BindingName)[]
    ): void => {
      const named = new Set(others.map(literalKey));
      let found: { type: ErasedType; name: string } | undefined;
      forEachTypeWithin(checker, type, (t) => {
        const candidate = found || isMappedType(t) ? undefined : erasedTypeOf(t);
        if (!candidate) return found !== undefined;
        const names = [...candidate.members.keys()];
        // One that nothing rewrites can be a brand, which isn't read.
        const read = names.find((n) => candidate.members.get(n) === "rewritten");
        // One that copies some of them can be what is meant (`{ ...point, x: 1 }`).
        if (
          read !== undefined &&
          !names.some((n) => named.has(n)) &&
          names.every((n) => hasAtRunTime(checker, t, n, true) === false)
        ) {
          found = { type: candidate, name: read };
        }
        return true;
      });
      if (!found) return;
      const [start, end] = [value.getStart(sf), value.end];
      if (errors.some((d) => d.start === start && d.start + (d.length ?? 0) === end)) return;
      if (isSuppressed(sf, start)) return;
      const message = messageOf(TS9230, found.name, found.type, "so the copy has none");
      out.push(diagnosticAt(TS9230, sf, value, message));
    };

    const reads = erasedReads?.(sf.fileName);
    const { nodes: gone, unsure, unknown } = findErasedReads(sf, reads ?? {});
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
          const candidate = isMappedType(t) ? undefined : erasedTypeOf(t);
          if (!candidate) {
            // `Readonly<Box<number>>` accepts a Box, and `{ ...box }` is typed as
            // one: the member there is the interface's own.
            found = declarationsOf(checker.getPropertyOfType(t, name))
              .map((d) => typeOfDeclaration(d.parent))
              .find((owner) => owner && isLost(owner, name));
            return found !== undefined;
          }
          const member = candidate.members.get(name);
          if (member && isMissing(candidate, member, name, t, sf)) {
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
      if (isSuppressed(sf, start)) return;
      out.push(diagnosticAt(TS9228, sf, nameNode, messageOf(TS9228, name, found)));
    };

    /**
     * Was `n` erased from a value that isn't known to be an erased one? A macro
     * can bind a name that the checker of A takes for another variable.
     */
    const isWronglyErased = (n: ts.PropertyAccessExpression): boolean => {
      if (!unsure.has(n)) return false;
      const name = n.name.text;
      const type = checker.getNonNullableType(checker.getTypeAtLocation(n.expression));
      if (type.flags & ts.TypeFlags.Never) return false;
      // An unknown member is reported by TypeScript.
      if (errors.some((d) => d.start === n.name.getStart(sf))) return false;
      return (type.isUnion() ? type.types : [type]).some((part) => {
        let isErased = false;
        forEachTypeWithin(checker, part, (t) => {
          const entry = erasedTypeOf(t)?.entry;
          isErased ||= !!(entry?.accessors?.has(name) || entry?.methods?.has(name));
          return isErased;
        });
        return !isErased;
      });
    };

    const visit = (n: ts.Node): void => {
      if (ts.isPropertyAccessExpression(n) && isWronglyErased(n)) {
        if (!isSuppressed(sf, n.name.getStart(sf))) {
          out.push(diagnosticAt(TS9228, sf, n.name, lostMessage(n.name.text)));
        }
      } else if (ts.isSpreadAssignment(n)) {
        const after = n.parent.properties.slice(n.parent.properties.indexOf(n) + 1);
        const given = after.flatMap((p) => p.name ?? []);
        // `({ ...rest } = b)` takes from b; its target isn't copied.
        if (!isAssignmentPattern(n.parent)) {
          checkCopy(n.expression, checker.getTypeAtLocation(n.expression), given);
        }
      } else if (
        ts.isBindingElement(n) &&
        n.dotDotDotToken &&
        ts.isObjectBindingPattern(n.parent)
      ) {
        const others = n.parent.elements.filter((e) => e !== n);
        const taken = others.map((e) => e.propertyName ?? e.name);
        checkCopy(n.name, checker.getTypeAtLocation(n.parent), taken);
      } else if (ts.isPropertyAccessExpression(n)) {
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
    return { found: out, used };
  }

  function structuralUseDiagnostics(): ts.Diagnostic[] {
    const isSuppressed = suppressedBy(answered);
    const uses = structuralUses({
      B,
      erased: interfacesIn(B, erased.byDeclaration, typeOfDeclaration),
      onRepresentation,
      hasAtRunTime,
      files: checked,
      reported,
      errorsIfOptional: params.errorsIfOptional,
    });
    return uses.flatMap((use) => {
      const file = B.getSourceFile(use.fileName);
      if (!file || isSuppressed(file, use.start)) return [];
      // `f({ ...box })`: said already, at `box`.
      const isSaid = out.some(
        (d) =>
          d.file === file &&
          d.code === TS9230.code &&
          use.start <= d.start! &&
          d.start! + d.length! <= use.end
      );
      if (isSaid) return [];
      return [
        diagnosticOver(
          TS9230,
          file,
          use.start,
          use.end,
          messageOf(TS9230, use.member, use.type, `which '${use.targetText}' requires`)
        ),
      ];
    });
  }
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
  // An interface's members, wherever they are declared: an augmentation's and
  // an inherited one (`extends HasValue<number>`) aren't there either.
  const memberNames = (symbol: ts.Symbol): string[] =>
    checker
      .getPropertiesOfType(checker.getDeclaredTypeOfSymbol(symbol))
      .filter((p) => !/^__[@#]/.test(String(p.escapedName)))
      .map((p) => p.name);
  const methodNames = (d: ts.InterfaceDeclaration): string[] =>
    d.members.flatMap((m) =>
      ts.isMethodSignature(m) && ts.isIdentifier(m.name) ? [m.name.text] : []
    );

  for (const [node, entry] of getTypeRewriteDeclarations(A)) {
    const declaration = node as ts.InterfaceDeclaration | ts.TypeAliasDeclaration;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const declarations = symbol?.declarations ?? [declaration];
    const members = new Map<string, Member>();
    if (ts.isInterfaceDeclaration(declaration)) {
      if (symbol) for (const name of memberNames(symbol)) members.set(name, "unmapped");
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

/** The erased types that B declares as interfaces, each with its declarations there. */
function interfacesIn(
  B: ts.Program,
  erased: ReadonlyMap<ts.Node, ErasedType>,
  typeOfDeclaration: (declaration: ts.Node) => ErasedType | undefined
): { type: ErasedType; declarations: ts.InterfaceDeclaration[] }[] {
  const found = new Map<ErasedType, ts.InterfaceDeclaration[]>();
  for (const name of new Set([...erased.keys()].map((d) => d.getSourceFile().fileName))) {
    const file = B.getSourceFile(name);
    if (!file) continue;
    for (const d of typeDeclarationPlaces(file).placeOf.keys()) {
      const type = ts.isInterfaceDeclaration(d) ? typeOfDeclaration(d) : undefined;
      if (type) found.set(type, [...(found.get(type) ?? []), d as ts.InterfaceDeclaration]);
    }
  }
  return [...found].map(([type, declarations]) => ({ type, declarations }));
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
// The diagnostic
// ---------------------------------------------------------------------------

function messageOf(
  descriptor: DiagnosticDescriptor,
  member: string,
  { kind, entry }: ErasedType,
  consequence = ""
): string {
  const values: Record<string, string> = { member, kind, type: entry.typeName, consequence };
  return descriptor.messageTemplate.replace(/\{(\w+)\}/g, (_, key: string) => values[key]);
}

function lostMessage(member: string): string {
  return (
    `'${member}' was erased as a member of an @opaque type, but the value it is read from isn't known to ` +
    `be of one: a macro binds a name that another variable in scope has. Rename one`
  );
}

function diagnosticAt(
  descriptor: DiagnosticDescriptor,
  file: ts.SourceFile,
  node: ts.Node,
  messageText: string
): ts.Diagnostic {
  return diagnosticOver(descriptor, file, node.getStart(file), node.end, messageText);
}

function diagnosticOver(
  descriptor: DiagnosticDescriptor,
  file: ts.SourceFile,
  start: number,
  end: number,
  messageText: string
): ts.Diagnostic {
  return {
    file,
    start,
    length: end - start,
    category: ts.DiagnosticCategory.Error,
    code: descriptor.code,
    source: "typesugar",
    messageText,
  };
}

/**
 * Where the `// @ts-ignore` or `// @ts-expect-error` starts that `file` still
 * carries and that covers the line of `pos`, if one does. TypeScript applies those to its own diagnostics
 * only. (The directives of a file the expansion changed are applied where the
 * check maps positions back.)
 */
function suppressedInPlace(file: ts.SourceFile, pos: number): number | undefined {
  const directives = (
    file as unknown as { commentDirectives?: ReadonlyArray<{ range: ts.TextRange }> }
  ).commentDirectives;
  if (!directives?.length) return undefined;
  const lines = file.getLineStarts();
  let line = file.getLineAndCharacterOfPosition(pos).line - 1;
  for (; line >= 0; line--) {
    const text = file.text.slice(lines[line], lines[line + 1]).trim();
    const on = directives.find(
      (d) => file.getLineAndCharacterOfPosition(d.range.pos).line === line
    );
    if (on) return on.range.pos;
    if (text !== "" && !text.startsWith("//")) return undefined;
  }
  return undefined;
}
