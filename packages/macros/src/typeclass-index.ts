/**
 * Typeclass declaration index (PEP-052).
 *
 * A generic, registry-free source of typeclass operator/method metadata. Given a
 * `ts.Program`, it discovers every `@typeclass`-annotated interface in scope and
 * reads each member's `@op <token>` JSDoc tags (one or more), producing a per-typeclass map from
 * operator token → method name (and the set of method names).
 *
 * This replaces the hardcoded `STANDARD_TYPECLASS_DEFS` + global `typeclassRegistry`
 * for the operator/method-resolution path: the compiler special-cases no typeclass,
 * and a third-party `@typeclass` is read identically to std's. The index caches its
 * result per `ts.Program`; watch/LSP rebuilds produce a fresh program, so the cache
 * invalidates naturally.
 *
 * Keyed by declaration (PEP-060 item 13): two modules' typeclasses of one name
 * are two entries, never merged, and a lookup names the typeclass by its
 * symbol. The built-in seeds are std's typeclasses named `(module, name)`;
 * they serve only references with no declaration (a host without module
 * resolution, such as the playground) and declarations whose (module, name)
 * they are.
 *
 * @packageDocumentation
 */

import * as ts from "typescript";
import {
  followTypeclassSymbol,
  sameTypeclassRef,
  typeclassModuleOf,
  type TypeclassRef,
  mentions,
} from "@typesugar/core";
import { extendedTypeclasses, typeclassRefOf, type TypeclassArg } from "./typeclass-identity.js";
import {
  extractOpsFromJSDoc,
  getStandardTypeclassOpInfos,
  buildTypeclassInfoFromInterface,
  type TypeclassInfo,
} from "./typeclass.js";

/** Operator/method metadata for a single typeclass, read from its declaration. */
export interface TypeclassOpInfo {
  /** The typeclass name (e.g., "Eq"). */
  name: string;
  /**
   * The typeclass: its declaration's symbol, or `(module, name)` for a
   * built-in seed. Candidates carry it, so dispatch resolves instances by it.
   */
  ref: TypeclassRef;
  /** Map from operator token (e.g., "===") to the method it dispatches to (e.g., "equals"). */
  opToMethod: Map<string, string>;
  /**
   * Map from PREFIX-UNARY operator token (e.g., "-") to the method it dispatches
   * to: an `@op` tag on a ONE-parameter member (`negate(a: A): A`). Kept apart
   * from `opToMethod` so `@op -` can name both `sub(a, b)` (binary `a - b`) and
   * `negate(a)` (unary `-a`) in the same typeclass. Optional: built-in seeds
   * declare no unary operators.
   */
  unaryOpToMethod?: Map<string, string>;
  /**
   * Binary operators whose method's RIGHT parameter is not the typeclass's type
   * parameter (`scale(a: A, k: number)`). For every other binary operator the
   * right operand must be the instance type, which operator dispatch checks.
   */
  mixedOperandOps?: Set<string>;
  /**
   * Binary operators whose method RETURNS the typeclass's type parameter
   * (`add(a: A, b: A): A`, not `equals(...): boolean`): the rewritten
   * expression has the instance type, so it can itself be the operand of a
   * further typeclass operator (`a + b + c`). Read from the declaration's
   * return type node (the parameter as written there, like `mixedOperandOps`).
   */
  selfResultOps?: Set<string>;
  /** The same for prefix-unary operators (`negate(a: A): A`). */
  selfResultUnaryOps?: Set<string>;
  /** All method names declared by the typeclass interface. */
  methodNames: Set<string>;
  /**
   * The full typeclass definition (methods, typeParam, fullSignatureText, …) — the
   * registry-free replacement for `typeclassRegistry.get(name)`, used by HKT
   * expansion and the public `getTypeclass`/`getTypeclasses` API (PEP-052 Phase C).
   */
  def?: TypeclassInfo;
  /**
   * Whether the typeclass is higher-kinded: its declaration (or an inherited
   * one) applies its type parameter as a type constructor (`Kind<F, ...>`).
   * Declaration-derived (PEP-052 Wave 4) — replaces the hardcoded
   * `hktTypeclassNames` table. Built-in seeds are never HKT.
   */
  isHkt: boolean;
}

/** The typeclasses of one program: source declarations by symbol, then the built-in seeds. */
interface TypeclassIndex {
  readonly checker: ts.TypeChecker;
  readonly bySymbol: Map<ts.Symbol, TypeclassOpInfo>;
  /** Built-in seeds (std's typeclasses, by `(module, name)`). */
  readonly seeds: TypeclassOpInfo[];
}

const indexCache = new WeakMap<ts.Program, TypeclassIndex>();

/** Module of the package the built-in seeds describe. */
const SEED_MODULE = "@typesugar/std";

/** Does this declaration carry a `@typeclass` JSDoc tag? */
export function hasTypeclassTag(node: ts.Node): boolean {
  return ts.getJSDocTags(node).some((tag) => tag.tagName.text === "typeclass");
}

/** Read a single `@typeclass` interface declaration into a {@link TypeclassOpInfo}. */
/** The value parameters of a callable typeclass member, if it is one. */
function memberParameters(
  member: ts.TypeElement
): ts.NodeArray<ts.ParameterDeclaration> | undefined {
  if (ts.isMethodSignature(member)) return member.parameters;
  if (ts.isPropertySignature(member) && member.type && ts.isFunctionTypeNode(member.type)) {
    return member.type.parameters;
  }
  return undefined;
}

function readTypeclassInterface(
  iface: ts.InterfaceDeclaration,
  symbol: ts.Symbol
): TypeclassOpInfo {
  const opToMethod = new Map<string, string>();
  const unaryOpToMethod = new Map<string, string>();
  const mixedOperandOps = new Set<string>();
  const selfResultOps = new Set<string>();
  const selfResultUnaryOps = new Set<string>();
  const methodNames = new Set<string>();
  const typeParamName = iface.typeParameters?.[0]?.name.text;
  /** `t` is the type parameter itself, as written (`A`, no type arguments). */
  const isSelf = (t: ts.TypeNode | undefined): boolean =>
    !!t &&
    !!typeParamName &&
    ts.isTypeReferenceNode(t) &&
    ts.isIdentifier(t.typeName) &&
    t.typeName.text === typeParamName &&
    !t.typeArguments;

  for (const member of iface.members) {
    if (!member.name || !ts.isIdentifier(member.name)) continue;
    const methodName = member.name.text;
    methodNames.add(methodName);

    // A member may carry several `@op` tags (equivalent spellings such as
    // `@op ===` + `@op ==` on Eq.equals); each maps to this member.
    const ops = extractOpsFromJSDoc(member);
    if (ops.length === 0) continue;
    const params = memberParameters(member);
    const resultType = ts.isMethodSignature(member)
      ? member.type
      : ts.isPropertySignature(member) && member.type && ts.isFunctionTypeNode(member.type)
        ? member.type.type
        : undefined;
    const resultIsSelf = isSelf(resultType);
    if (params && params.length === 1) {
      // `/** @op - */ negate(a: A): A` -- the prefix-unary form `-a`.
      for (const op of ops) {
        unaryOpToMethod.set(op, methodName);
        if (resultIsSelf) selfResultUnaryOps.add(op);
      }
      continue;
    }
    const rightIsSelf = isSelf(params?.[1]?.type);
    for (const op of ops) {
      opToMethod.set(op, methodName);
      if (params && params.length >= 2 && !rightIsSelf) mixedOperandOps.add(op);
      if (resultIsSelf) selfResultOps.add(op);
    }
  }

  const def = buildTypeclassInfoFromInterface(iface);

  return {
    name: iface.name.text,
    ref: { name: iface.name.text, symbol },
    opToMethod,
    unaryOpToMethod,
    mixedOperandOps,
    selfResultOps,
    selfResultUnaryOps,
    methodNames,
    def,
    // Direct Kind<F, ...> usage only; buildIndex's finalize pass folds in
    // heritage (a typeclass extending an HKT typeclass is itself HKT).
    isHkt: def?.usesKind ?? false,
  };
}

/** Build (and cache) the typeclass index for a program. */
function buildIndex(program: ts.Program): TypeclassIndex {
  const cached = indexCache.get(program);
  if (cached) return cached;

  const checker = program.getTypeChecker();
  // Built-in standard typeclass metadata (plain static data), so std's
  // typeclasses resolve in a host whose program has no std declarations.
  const seeds: TypeclassOpInfo[] = getStandardTypeclassOpInfos().map((info) => ({
    name: info.name,
    ref: { name: info.name, module: SEED_MODULE },
    opToMethod: new Map(info.opToMethod),
    methodNames: new Set(info.methodNames),
    def: info.def,
    isHkt: false,
  }));

  const bySymbol = new Map<ts.Symbol, TypeclassOpInfo>();
  for (const sourceFile of program.getSourceFiles()) {
    // Default lib files (lib.es*.d.ts) never carry @typeclass — skip the scan cost.
    if (program.isSourceFileDefaultLibrary(sourceFile)) continue;
    // Most files (all of @types, most of node_modules) carry no @typeclass tag:
    // skip the per-statement JSDoc walks, and the parse of a declaration file.
    // `@typeclass` in backticks is none, and is what most mentions are.
    if (!mentions(sourceFile, "@typeclass")) continue;
    if (!/(?:^|[^`])@typeclass/.test(sourceFile.text)) continue;

    for (const stmt of sourceFile.statements) {
      if (!ts.isInterfaceDeclaration(stmt)) continue;
      if (!hasTypeclassTag(stmt)) continue;
      const symbol = checker.getSymbolAtLocation(stmt.name);
      // One entry per declaration: a same-named typeclass of another module is
      // another entry. Merged declarations of one interface share a symbol;
      // the first tagged one is read.
      if (!symbol || bySymbol.has(symbol)) continue;
      bySymbol.set(symbol, readTypeclassInterface(stmt, symbol));
    }
  }

  const index: TypeclassIndex = { checker, bySymbol, seeds };
  finalizeHeritage(index);

  indexCache.set(program, index);
  return index;
}

/**
 * The entry for a typeclass. By its declaration when the reference has one;
 * a declaration with no `@typeclass` tag in the program (a `.d.ts` that lost
 * its JSDoc) gets the seed whose `(module, name)` it is. A reference with no
 * declaration gets the declaration whose `(module, name)` it names, else that
 * seed; by a bare name, the program's one declaration of that name (none when
 * two modules declare it), else the seed.
 */
function lookup(index: TypeclassIndex, tc: TypeclassArg): TypeclassOpInfo | undefined {
  const ref = typeclassRefOf(tc);
  if (ref.symbol) {
    const own = index.bySymbol.get(ref.symbol);
    if (own) return own;
    const seed = index.seeds.find((s) => s.name === ref.name);
    return seed && typeclassModuleOf(ref.symbol) === SEED_MODULE ? seed : undefined;
  }
  const named = [...index.bySymbol.values()].filter((i) => i.name === ref.name);
  if (ref.module) {
    // `(module, name)`: the declaration that is that pair, else the seed.
    const own = named.find((i) => i.ref.symbol && typeclassModuleOf(i.ref.symbol) === ref.module);
    return own ?? index.seeds.find((s) => sameTypeclassRef(s.ref, ref));
  }
  if (named.length === 1) return named[0];
  if (named.length > 1) return undefined;
  return index.seeds.find((s) => s.name === ref.name);
}

/**
 * Every typeclass of the program: the declarations, then the seeds that no
 * declaration of the same `(module, name)` stands for.
 */
function allEntries(index: TypeclassIndex): TypeclassOpInfo[] {
  const declared = [...index.bySymbol.values()];
  const shadowed = (seed: TypeclassOpInfo) =>
    declared.some(
      (d) => d.name === seed.name && d.ref.symbol && typeclassModuleOf(d.ref.symbol) === SEED_MODULE
    );
  return [...declared, ...index.seeds.filter((s) => !shadowed(s))];
}

const signaturePrinter = ts.createPrinter({ removeComments: true });

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Positionally substitute a parent's type parameter names with the child's
 * type arguments, as an AST transformation (PEP-052 Wave 4 review fix — the
 * original regex rewrite had no scope awareness): a `TypeReferenceNode` to a
 * renamed parameter is updated UNLESS a nested declaration (a member-level
 * type parameter like `coerce<F>(x: F): F`) shadows the name. Returns the
 * transformed node; the caller prints it once.
 */
function substituteTypeParamsInMember(
  member: ts.TypeElement,
  renames: ReadonlyMap<string, string>
): ts.TypeElement {
  const result = ts.transform(member, [
    (context) => {
      const visit = (node: ts.Node, shadowed: ReadonlySet<string>): ts.Node => {
        let scope = shadowed;
        const tps = (node as { typeParameters?: readonly ts.TypeParameterDeclaration[] })
          .typeParameters;
        if (tps && tps.length > 0) {
          const s = new Set(shadowed);
          for (const tp of tps) s.add(tp.name.text);
          scope = s;
        }
        if (
          ts.isTypeReferenceNode(node) &&
          ts.isIdentifier(node.typeName) &&
          renames.has(node.typeName.text) &&
          !scope.has(node.typeName.text)
        ) {
          const renamed = context.factory.createIdentifier(renames.get(node.typeName.text)!);
          const visitedArgs = node.typeArguments
            ? (node.typeArguments.map((a) => visit(a, scope) as ts.TypeNode) as ts.TypeNode[])
            : undefined;
          return context.factory.updateTypeReferenceNode(
            node,
            renamed,
            visitedArgs ? context.factory.createNodeArray(visitedArgs) : undefined
          );
        }
        return ts.visitEachChild(node, (n) => visit(n, scope), context);
      };
      return (n: ts.Node) => visit(n, new Set()) as ts.TypeElement;
    },
  ]);
  const transformed = result.transformed[0];
  result.dispose();
  return transformed;
}

/**
 * Print a member signature for inclusion in `fullSignatureText`. Printed
 * against the member's ORIGINAL source file (transformed subtrees are
 * synthesized and print positionlessly; untouched subtrees fall back to the
 * original text). A single trailing `;`/`,` is trimmed so the caller can join
 * uniformly.
 */
function printMember(member: ts.TypeElement, sourceFile: ts.SourceFile): string {
  const text = signaturePrinter.printNode(ts.EmitHint.Unspecified, member, sourceFile).trim();
  return text.endsWith(";") || text.endsWith(",") ? text.slice(0, -1) : text;
}

/**
 * Resolve `extends` heritage across the indexed `@typeclass` declarations
 * (PEP-052 Wave 4):
 *
 * - `isHkt` propagates: a typeclass extending an HKT typeclass with its own
 *   type parameter in the Kind-bearing (first) position is itself HKT
 *   (`Monad<F> extends FlatMap<F>, Applicative<F> {}` is HKT even though its
 *   own body is empty).
 * - `fullSignatureText` is flattened: inherited member signatures are folded in
 *   (with positional type-parameter substitution) so HKT expansion of e.g.
 *   `Monad<Option>` produces the full map/flatMap/pure/ap structural type, not
 *   just the empty child body. Child members override same-named parents;
 *   diamond parents (Monad → FlatMap/Applicative → Apply → Functor) dedupe by
 *   member name.
 *
 * Own-member metadata (`opToMethod`, `methodNames`) is deliberately NOT
 * flattened — operator/method-sugar activation semantics are unchanged.
 */
function finalizeHeritage(index: TypeclassIndex): void {
  type FlatMember = { name: string; node: ts.TypeElement; sourceFile: ts.SourceFile };
  type Flat = { members: FlatMember[]; isHkt: boolean };
  const memo = new Map<TypeclassOpInfo, Flat>();

  function ownMembers(def: NonNullable<TypeclassOpInfo["def"]>): FlatMember[] {
    return (def.memberEntries ?? []).map((m) => ({
      name: m.name,
      node: m.node,
      sourceFile: m.node.getSourceFile(),
    }));
  }

  /** The parent typeclass a heritage entry names, by declaration. */
  function parentOf(h: { expression?: ts.Expression }): TypeclassOpInfo | undefined {
    if (!h.expression) return undefined;
    try {
      const sym = followTypeclassSymbol(
        index.checker,
        index.checker.getSymbolAtLocation(h.expression)
      );
      return sym ? index.bySymbol.get(sym) : undefined;
    } catch {
      return undefined; // an unresolvable parent contributes nothing, as an unknown one
    }
  }

  function flatten(info: TypeclassOpInfo, visiting: Set<TypeclassOpInfo>): Flat {
    const cached = memo.get(info);
    if (cached) return cached;

    const def = info.def;
    // Built-in seed, or cycle: nothing to inherit.
    if (!def?.memberEntries || visiting.has(info)) {
      return { members: def ? ownMembers(def) : [], isHkt: def?.usesKind ?? false };
    }

    visiting.add(info);
    const members = ownMembers(def);
    const seen = new Set(members.map((m) => m.name));
    let isHkt = def.usesKind === true;

    for (const h of def.heritage ?? []) {
      const parent = parentOf(h);
      const parentDef = parent?.def;
      if (!parent || !parentDef) continue;
      const parentFlat = flatten(parent, visiting);
      const parentParams = parentDef.typeParams ?? [parentDef.typeParam];
      // Rename map for this heritage edge, built once. Only identifier
      // arguments can be applied as an AST rename; a non-identifier argument
      // (no known occurrence — heritage args are type params like `F`) makes
      // the substitution unrepresentable as a rename, so those parents'
      // members are conservatively skipped rather than mangled.
      const renames = new Map<string, string>();
      let renamable = true;
      parentParams.forEach((param, i) => {
        const arg = h.typeArgs[i];
        if (!arg || arg === param) return;
        if (!IDENTIFIER_RE.test(arg)) renamable = false;
        renames.set(param, arg);
      });
      if (!renamable) continue;
      for (const m of parentFlat.members) {
        if (seen.has(m.name)) continue;
        seen.add(m.name);
        members.push({
          name: m.name,
          node: renames.size > 0 ? substituteTypeParamsInMember(m.node, renames) : m.node,
          sourceFile: m.sourceFile,
        });
      }
      // HKT-ness inherits only when the child passes its own type param where
      // the parent's (first, Kind-bearing) type param goes.
      if (parentFlat.isHkt && h.typeArgs[0] === def.typeParam) isHkt = true;
    }
    visiting.delete(info);

    const flat: Flat = { members, isHkt };
    memo.set(info, flat);
    return flat;
  }

  for (const info of index.bySymbol.values()) {
    if (!info.def?.memberEntries) continue;
    const flat = flatten(info, new Set());
    info.isHkt = flat.isHkt;
    if (flat.members.length > 0) {
      info.def.fullSignatureText = `{ ${flat.members
        .map((m) => printMember(m.node, m.sourceFile))
        .join("; ")} }`;
    }
  }
}

/**
 * Whether the typeclass is higher-kinded, derived from its `@typeclass`
 * declaration in the program: some member signature (own or inherited) applies
 * the interface's type parameter as a type constructor (`Kind<F, ...>`).
 * Registry-free replacement for the hardcoded `hktTypeclassNames` set.
 */
export function isHktTypeclass(program: ts.Program, tc: TypeclassArg): boolean {
  return lookup(buildIndex(program), tc)?.isHkt ?? false;
}

/**
 * Get the operator/method metadata for a typeclass, read generically from its
 * `@typeclass` declaration in the program. Returns `undefined` if no such
 * typeclass is declared.
 */
export function getOpMapForTypeclass(
  program: ts.Program,
  tc: TypeclassArg
): TypeclassOpInfo | undefined {
  return lookup(buildIndex(program), tc);
}

/** An operator a typeclass maps, for dispatch: the typeclass by identity and its method. */
export interface OperatorCandidate {
  typeclass: TypeclassRef;
  method: string;
  rightOperandIsSelf: boolean;
  resultIsSelf: boolean;
}

/**
 * Among a set of activated typeclasses, find those whose declaration maps the
 * given operator token, returning `{ typeclass, method }` candidates. This is the
 * registry-free replacement for `getSyntaxForOperator`, scoped to the typeclasses
 * the using file actually activated via `@syntax-operators` imports.
 *
 * `arity` selects the binary (`a - b`, two-parameter method) or prefix-unary
 * (`-a`, one-parameter method) mapping. `rightOperandIsSelf` says whether the
 * method's right parameter is the typeclass's type parameter, i.e. whether the
 * right operand must be the instance type for the dispatch to be well-typed.
 * `resultIsSelf` says whether the method returns the type parameter (see
 * {@link TypeclassOpInfo.selfResultOps}). Each candidate's `typeclass` is the
 * activated reference (by declaration).
 */
export function getOperatorCandidates(
  program: ts.Program,
  activatedTypeclasses: Iterable<TypeclassArg>,
  op: string,
  arity: "binary" | "unary" = "binary"
): OperatorCandidate[] {
  const index = buildIndex(program);
  const candidates: OperatorCandidate[] = [];
  for (const tc of activatedTypeclasses) {
    const info = lookup(index, tc);
    if (!info) continue;
    const [methods, selfResults] =
      arity === "unary"
        ? [info.unaryOpToMethod, info.selfResultUnaryOps]
        : [info.opToMethod, info.selfResultOps];
    const method = methods?.get(op);
    if (method) {
      candidates.push({
        typeclass: typeclassRefOf(tc),
        method,
        rightOperandIsSelf: arity === "binary" && !info.mixedOperandOps?.has(op),
        resultIsSelf: !!selfResults?.has(op),
      });
    }
  }
  return candidates;
}

/**
 * The complement of {@link getOperatorCandidates}: every typeclass in the
 * program's index (source `@typeclass` declarations + built-in seeds) that maps
 * the operator but is NOT in `activatedTypeclasses` (compared by identity).
 * Used only for the TS9804 "operator syntax not activated" hint, which must
 * agree exactly with what {@link getOperatorCandidates} would return once the
 * file activated the typeclass — hence the same per-typeclass lookup.
 */
export function getInactiveOperatorCandidates(
  program: ts.Program,
  activatedTypeclasses: Iterable<TypeclassRef>,
  op: string,
  arity: "binary" | "unary" = "binary"
): OperatorCandidate[] {
  const active = [...activatedTypeclasses];
  const inactive = allEntries(buildIndex(program))
    .map((info) => info.ref)
    .filter((ref) => !active.some((a) => sameTypeclassRef(a, ref)));
  return getOperatorCandidates(program, inactive, op, arity);
}

/** A typeclass method, for method syntax: the typeclass by identity and the method name. */
export interface MethodCandidate {
  typeclass: TypeclassRef;
  method: string;
}

/**
 * Among a set of activated typeclasses, find those whose declaration declares the
 * given method name, returning `{ typeclass, method }` candidates. Registry-free
 * replacement for `getTypeclassesForMethod`, scoped to activated method syntax.
 */
export function getMethodCandidates(
  program: ts.Program,
  activatedTypeclasses: Iterable<TypeclassArg>,
  methodName: string
): MethodCandidate[] {
  const index = buildIndex(program);
  const candidates: MethodCandidate[] = [];
  for (const tc of activatedTypeclasses) {
    const info = lookup(index, tc);
    if (info?.methodNames.has(methodName)) {
      candidates.push({ typeclass: typeclassRefOf(tc), method: methodName });
    }
  }
  return candidates;
}

/**
 * Find EVERY `@typeclass` in the program that declares a method with the given
 * name. This is the registry-free replacement for `getTypeclassesForMethod`
 * (which scanned the global `typeclassRegistry`). Unscoped by design — used by
 * the `extend()` macro, a NAMED trigger that self-activates via its own explicit
 * import (PEP-052's two-trigger-class rule), so it needs no separate
 * `@syntax-methods` gate. Instance-method sugar (`p.equals(q)`) is a distinct,
 * syntactic-trigger path and uses the scoped `getMethodCandidates` instead
 * (Phase E). Each typeclass by identity: two modules' same-named typeclasses
 * are two candidates.
 */
export function getTypeclassesDeclaringMethod(
  program: ts.Program,
  methodName: string
): MethodCandidate[] {
  return allEntries(buildIndex(program))
    .filter((info) => info.methodNames.has(methodName))
    .map((info) => ({ typeclass: info.ref, method: methodName }));
}

// remove-in 1.0.0: this, with TS9805
/**
 * The typeclasses of the program that extend `typeclass`, directly or not, where each is applied
 * to one type. By the `extends` clauses of the declarations.
 */
export function getTypeclassesExtending(
  program: ts.Program,
  typeclass: TypeclassRef
): readonly TypeclassRef[] {
  const { checker, bySymbol } = buildIndex(program);
  const isForOneType = (symbol: ts.Symbol): boolean => {
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    return type.isClassOrInterface() && type.typeParameters?.length === 1;
  };
  if (!typeclass.symbol || !isForOneType(typeclass.symbol)) return [];
  return [...bySymbol.values()].flatMap(({ ref }) =>
    isForOneType(ref.symbol!) &&
    extendedTypeclasses(checker, ref).some((base) => sameTypeclassRef(base, typeclass))
      ? [ref]
      : []
  );
}

/**
 * Get the full definition of a typeclass, read from its `@typeclass`
 * declaration in the program (or the built-in seed). Registry-free replacement for
 * `typeclassRegistry.get(name)` — used by HKT expansion (`fullSignatureText`).
 */
export function getTypeclassDef(program: ts.Program, tc: TypeclassArg): TypeclassInfo | undefined {
  return lookup(buildIndex(program), tc)?.def;
}

/** Whether the typeclass is declared (or seeded) for the program. */
export function isTypeclassDeclared(program: ts.Program, tc: TypeclassArg): boolean {
  return lookup(buildIndex(program), tc) !== undefined;
}
