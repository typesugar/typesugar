/**
 * An `@opaque` or `@adt` value used as a structural type (PEP-060 item 3).
 *
 * TypeScript sees the interface, so it accepts a `Meters` for
 * `{ value: number }`, for `T extends { value: number }` and for any other type
 * that asks for a member the interface declares and the run-time value doesn't
 * have. The code that receives it reads `undefined` or throws.
 *
 * TypeScript itself finds these. The checked program (B) is made once more (C),
 * and each member that the representation lacks is marked optional there. What
 * a read of it gives stays as it was, so C's types are B's. But every place
 * where TypeScript compares two types, of whatever syntax, now rejects such a
 * value for a type that requires the member: "Property 'value' is optional in
 * type 'Meters' but required in type '…'". Those of C's errors that B doesn't
 * have are the structural uses. The same opaque type on both sides, a type
 * parameter, `object` and a type whose members are optional accept it as before,
 * because TypeScript decides that as well.
 *
 * C is asked for errors only. It is never emitted, and its marks are on
 * symbols of its own: the files that declare the types are parsed for it.
 */

import * as ts from "typescript";
import { type HasMember, forEachTypeWithin, programWithInsertions } from "@typesugar/core";
import type { ErasedType } from "./surviving-members.js";

/** TypeScript's "Property '{0}' is optional in type '{1}' but required in type '{2}'." */
const OPTIONAL_BUT_REQUIRED = 2327;

/** One use: `at` is given to `target`, which requires `member` of an erased value. */
export interface StructuralUse {
  readonly fileName: string;
  /** The value, or the type argument. */
  readonly start: number;
  readonly end: number;
  readonly member: string;
  /** Whose member it is; undefined when it was reached through a type that doesn't lead back to it. */
  readonly type: ErasedType | undefined;
  /** The two types as TypeScript names them. */
  readonly sourceText: string;
  readonly targetText: string;
}

export interface StructuralUseParams {
  readonly B: ts.Program;
  /** The erased types with members, each with what declares it in B. */
  readonly erased: readonly {
    type: ErasedType;
    declarations: readonly ts.InterfaceDeclaration[];
  }[];
  /**
   * Is a member on the representation, whatever the type's arguments are?
   * A number: that depends on type argument `i`.
   */
  readonly onRepresentation: (
    type: ErasedType,
    name: string
  ) => readonly (HasMember | number)[] | undefined;
  /** Is it on this value, a type of `checker`'s? */
  readonly hasAtRunTime: (checker: ts.TypeChecker, t: ts.Type, name: string) => HasMember;
  /** The files to look in. */
  readonly files: readonly ts.SourceFile[];
  /** B's errors: what TypeScript rejects anyway isn't reported again. */
  readonly reported: readonly ts.Diagnostic[];
}

export function structuralUses(params: StructuralUseParams): StructuralUse[] {
  const { B, files } = params;
  if (files.length === 0) return [];
  const lost = params.erased.flatMap(({ type, declarations }) => {
    const names = [...type.members.keys()].flatMap((name) => {
      const parts = params.onRepresentation(type, name);
      if (parts?.includes(false)) return [{ name, always: true }];
      return parts?.some((p) => typeof p === "number") && !parts.includes(undefined)
        ? [{ name, always: false }]
        : [];
    });
    return names.length > 0 ? [{ type, names, declarations }] : [];
  });
  if (lost.length === 0) return [];

  // The files that declare them get SourceFiles of C's own.
  const own = new Map(
    lost.flatMap((l) => l.declarations.map((d) => [d.getSourceFile(), []] as const))
  );
  // And those with `@ts-expect-error`: whether one is used is for the caller to say.
  for (const f of files) if (directivesOf(f).commentDirectives?.length) own.set(f, []);
  const C = programWithInsertions(B, own);
  for (const f of own.keys()) {
    const file = C.getSourceFile(f.fileName);
    if (file && file !== f) directivesOf(file).commentDirectives = undefined;
  }
  const checker = C.getTypeChecker();
  const marks = markOptional(C, checker, lost, own);

  /** The erased type without `member` that `types` are, or are made of. */
  const ownerWithin = (types: readonly ts.Type[], member: string): ErasedType | undefined => {
    let type: ErasedType | undefined;
    forEachTypeReached(checker, types, (t) => {
      const declarations = checker.getPropertyOfType(t, member)?.declarations ?? [];
      const found = declarations.map((x) => marks.ownerOf.get(x)).find((x) => x !== undefined);
      if (!found) return false;
      if (!found.always && params.hasAtRunTime(checker, t, member) !== false) return false;
      type = found.type;
      return true;
    });
    return type;
  };
  /** The type of `n`, and the one it is given to: a callback's parameter gets the value. */
  const typesAt = (n: ts.Node): ts.Type[] => {
    const given = ts.isExpression(n) ? checker.getContextualType(n) : undefined;
    return [checker.getTypeAtLocation(n), ...(given ? [given] : [])];
  };

  const uses: StructuralUse[] = [];
  for (const inB of files) {
    const file = C.getSourceFile(inB.fileName);
    if (!file) continue;
    const known = params.reported.filter((d) => d.file?.fileName === inB.fileName);
    const isKnown = (start: number, end: number): boolean =>
      known.some((d) => d.start === start && d.start + (d.length ?? 0) === end);
    for (const d of C.getSemanticDiagnostics(file)) {
      const reason = optionalButRequired(d.messageText);
      if (!reason || d.start === undefined || d.file !== file) continue;
      const mark = marks.byName.get(reason.member);
      const node = mark && nodeOver(file, d.start, d.start + (d.length ?? 0));
      if (!node || isTypeOnly(node)) continue;
      const { member } = reason;
      const at = valueOf(node, (n) => ownerWithin(typesAt(n), member) !== undefined);
      const [start, end] = [at.getStart(file), at.end];
      if (isKnown(start, end) || isKnown(d.start, d.start + (d.length ?? 0))) continue;

      const type = ownerWithin(typesAt(at), member);
      // One that some type arguments give the member has to be seen without it.
      if (!type && !mark.always) continue;
      uses.push({
        fileName: inB.fileName,
        start,
        end,
        member,
        type,
        sourceText: reason.source,
        targetText: reason.target,
      });
    }
  }
  return uses;
}

interface Marks {
  /** The marked names. `always`: lost whatever the type arguments, for every type that declares it. */
  readonly byName: ReadonlyMap<string, { readonly always: boolean }>;
  /** A marked member's declaration → its type. */
  readonly ownerOf: ReadonlyMap<ts.Node, { readonly type: ErasedType; readonly always: boolean }>;
}

/**
 * Mark the lost members optional in C, by symbol. Their types are resolved
 * first: TypeScript adds `undefined` to an optional method's when it first
 * asks for it, and a read of the member has to give what it gives in B.
 */
function markOptional(
  C: ts.Program,
  checker: ts.TypeChecker,
  lost: readonly {
    type: ErasedType;
    names: readonly { name: string; always: boolean }[];
    declarations: readonly ts.InterfaceDeclaration[];
  }[],
  own: ReadonlyMap<ts.SourceFile, unknown>
): Marks {
  const byName = new Map<string, { always: boolean }>();
  const ownerOf = new Map<ts.Node, { type: ErasedType; always: boolean }>();
  const ownNames = new Set([...own.keys()].map((f) => f.fileName));
  const symbols: ts.Symbol[] = [];
  for (const { type, names, declarations } of lost) {
    const always = new Map(names.map((n) => [n.name, n.always]));
    for (const inB of declarations) {
      const file = C.getSourceFile(inB.getSourceFile().fileName);
      const there = file && nodeOver(file, inB.getStart(), inB.end, ts.isInterfaceDeclaration);
      if (!there || !ts.isInterfaceDeclaration(there)) continue;
      for (const m of there.members) {
        const name =
          m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) ? m.name.text : "";
        const isAlways = always.get(name);
        const symbol = isAlways === undefined ? undefined : checker.getSymbolAtLocation(m.name!);
        // Never a symbol that B has too.
        if (
          isAlways === undefined ||
          !symbol?.declarations?.every((d) => ownNames.has(d.getSourceFile().fileName))
        ) {
          continue;
        }
        symbols.push(symbol);
        ownerOf.set(m, { type, always: isAlways });
        byName.set(name, { always: isAlways && byName.get(name)?.always !== false });
      }
    }
  }
  for (const s of symbols) checker.getTypeOfSymbol(s);
  for (const s of symbols) s.flags |= ts.SymbolFlags.Optional;
  return { byName, ownerOf };
}

/** The member, and the two types, of the first such reason in a message. */
function optionalButRequired(
  message: string | ts.DiagnosticMessageChain
): { member: string; source: string; target: string } | undefined {
  if (typeof message === "string") return undefined;
  if (message.code === OPTIONAL_BUT_REQUIRED) {
    // Its text is all TypeScript keeps. This copy is never given a locale.
    const named = /^Property '(.*)' is optional in type '(.*)' but required in type '(.*)'\.$/s;
    const [, member, source, target] = named.exec(message.messageText) ?? [];
    return member === undefined ? undefined : { member, source, target };
  }
  for (const next of message.next ?? []) {
    const found = optionalButRequired(next);
    if (found) return found;
  }
  return undefined;
}

/** The outermost node with exactly this text, or the innermost one around it. */
function nodeOver(
  file: ts.SourceFile,
  start: number,
  end: number,
  is: (n: ts.Node) => boolean = () => true
): ts.Node {
  let node: ts.Node = file;
  for (;;) {
    if (node.getStart(file) === start && node.end === end && is(node)) return node;
    const inner: ts.Node | undefined = ts.forEachChild(node, (c) =>
      c.getStart(file) <= start && end <= c.end ? c : undefined
    );
    if (!inner) return node;
    node = inner;
  }
}

/**
 * TypeScript puts some of these errors at what is given the value. The value,
 * or the first argument with one (`has`) for an error on a whole call:
 */
function valueOf(node: ts.Node, has: (n: ts.Expression) => boolean): ts.Node {
  let value = givenValue(node, has);
  for (;;) {
    if (ts.isParenthesizedExpression(value)) value = value.expression;
    else if (
      ts.isBinaryExpression(value) &&
      value.operatorToken.kind === ts.SyntaxKind.CommaToken
    ) {
      value = value.right;
    } else {
      const inner: ts.Expression | undefined = ts.isArrayLiteralExpression(value)
        ? value.elements.find(has)
        : ts.isObjectLiteralExpression(value)
          ? value.properties
              .flatMap((p) => (ts.isPropertyAssignment(p) ? [p.initializer] : []))
              .find(has)
          : undefined;
      if (!inner) return value;
      value = inner;
    }
  }
}

function givenValue(node: ts.Node, has: (n: ts.Expression) => boolean): ts.Node {
  const { parent } = node;
  if (ts.isReturnStatement(node)) return node.expression ?? node;
  if (ts.isSatisfiesExpression(node)) return node.expression;
  if (ts.isParameter(node)) return node.initializer ?? node;
  if (!parent) return node;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent)) &&
    parent.name === node
  ) {
    return parent.initializer ?? node;
  }
  if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node) {
    return parent.arguments?.find(has) ?? node;
  }
  if (ts.isJsxAttribute(parent) && parent.name === node) {
    const value = parent.initializer;
    return (value && ts.isJsxExpression(value) ? value.expression : value) ?? node;
  }
  if (
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    return parent.right;
  }
  return node;
}

/**
 * Is `node` in a type, which no value need ever go through (`type P = Repo<Cents>`)?
 * The type arguments of a call, of `new` and of an `extends` clause are given
 * to code that runs.
 */
function isTypeOnly(node: ts.Node): boolean {
  let isGiven = false;
  for (let n = node; !ts.isSourceFile(n); n = n.parent) {
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return true;
    if (
      ts.canHaveModifiers(n) &&
      ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
    ) {
      return true;
    }
    if (isGiven || !ts.isTypeNode(n) || ts.isExpressionWithTypeArguments(n)) continue;
    const { parent } = n;
    isGiven =
      ts.isCallExpression(parent) ||
      ts.isNewExpression(parent) ||
      ts.isTaggedTemplateExpression(parent) ||
      ts.isJsxOpeningLikeElement(parent) ||
      (ts.isExpressionWithTypeArguments(parent) &&
        !(
          ts.isHeritageClause(parent.parent) &&
          parent.parent.token === ts.SyntaxKind.ImplementsKeyword
        ));
    if (!isGiven) return true;
  }
  return false;
}

/** What a SourceFile keeps of its `@ts-ignore` and `@ts-expect-error` (internal to TypeScript). */
function directivesOf(file: ts.SourceFile): { commentDirectives?: readonly unknown[] } {
  return file as unknown as { commentDirectives?: readonly unknown[] };
}

/** How many types to look at from one value for the erased one in it. */
const REACH = 500;

/**
 * `types` and the types they are made of, nearest first: its arguments, its
 * properties' types, what its signatures take and give. Until `visit` returns true.
 */
function forEachTypeReached(
  checker: ts.TypeChecker,
  types: readonly ts.Type[],
  visit: (t: ts.Type) => boolean
): void {
  const seen = new Set(types);
  const queue = [...types];
  const add = (next: ts.Type): void => {
    if (seen.has(next) || seen.size > REACH) return;
    seen.add(next);
    queue.push(next);
  };
  for (let type = queue.shift(); type; type = queue.shift()) {
    let isFound = false;
    forEachTypeWithin(checker, type, (part) => {
      isFound ||= visit(part);
      return isFound;
    });
    if (isFound) return;
    if (type.isUnionOrIntersection()) type.types.forEach(add);
    if (!(type.flags & ts.TypeFlags.Object)) continue;
    type.aliasTypeArguments?.forEach(add);
    if ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) {
      checker.getTypeArguments(type as ts.TypeReference).forEach(add);
      // A library's own `Array` or `Map`: its arguments say what it holds.
      if (type.symbol?.declarations?.every((d) => d.getSourceFile().hasNoDefaultLib)) continue;
    }
    for (const s of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
      add(s.getReturnType());
      for (const p of s.getParameters()) add(checker.getTypeOfSymbol(p));
    }
    for (const p of checker.getPropertiesOfType(type)) add(checker.getTypeOfSymbol(p));
  }
}
