/**
 * Refinement facts, read from the refined type's own declaration (BUILD-TIME ONLY).
 *
 * A refined type states what its values satisfy as JSDoc tags on its type
 * alias:
 *
 * ```typescript
 * /**
 *  * @refinement $ > 0 && $ % 2 === 0
 *  * @widens Positive
 *  * @decidable compile-time constant
 *  *\/
 * export type PositiveEven = Refined<number, "PositiveEven">;
 * ```
 *
 * - `@refinement <predicate>`: `$` is the value; `${N}` is the alias's type
 *   parameter `N`, filled in when the argument is a literal (`Vec<T, 3>`).
 * - `@widens A, B`: the type is a subtype of the refined types `A` and `B`,
 *   names resolved through the checker from the declaration's own scope (so
 *   through its file's imports). Their facts hold for its values too.
 * - `@decidable <level> [strategy]`, or the `@decidable(level, strategy)`
 *   decorator from `@typesugar/contracts` on the alias.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): derived from
 * the declaration on first use and cached per `ts.Program`, keyed by the
 * declaration node. Nothing registers, so the order files are transformed in
 * and the packages a process happened to load make no difference, and two
 * packages that each declare a `Positive` keep their own facts. A parameter's
 * refinement is found through the checker (CLAUDE.md "Deciding what a type
 * is"): the alias its type annotation resolves to (renamed imports and local
 * aliases followed), else the type's alias symbol. Never by brand string.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";
import type { Decidability, ProofStrategy, TypeFact } from "./type-facts.js";

const VALID_DECIDABILITY: readonly Decidability[] = [
  "compile-time",
  "decidable",
  "runtime",
  "undecidable",
];
const VALID_STRATEGIES: readonly ProofStrategy[] = ["constant", "type", "algebra", "linear"];

/** The facts one refined type alias declares. */
export interface RefinementDeclaration {
  readonly declaration: ts.TypeAliasDeclaration;
  /** The alias's own name (for messages only; identity is `declaration`). */
  readonly name: string;
  /** Predicate template: `$` is the value, `${P}` a type parameter. */
  readonly predicate?: string;
  /** The alias's type parameter names, in order. */
  readonly typeParameters: readonly string[];
  readonly decidability?: Decidability;
  readonly preferredStrategy?: ProofStrategy;
  /** The refined types this one widens to (`@widens`), as declarations. */
  readonly widens: readonly ts.TypeAliasDeclaration[];
  /** Malformed tags and unresolved names, to surface as warnings. */
  readonly problems: readonly string[];
}

/** A refined type as used somewhere: its declaration plus its type arguments. */
export interface RefinementUse {
  readonly refinement: RefinementDeclaration;
  /** Literal text of each type argument by parameter name; undefined when not a literal. */
  readonly args: ReadonlyMap<string, string | undefined>;
}

interface ProgramRefinements {
  readonly byDeclaration: Map<ts.TypeAliasDeclaration, RefinementDeclaration | null>;
  /** Declarations whose problems were already reported. */
  readonly reported: Set<ts.TypeAliasDeclaration>;
}

const programRefinements = new WeakMap<ts.Program, ProgramRefinements>();

function cacheFor(program: ts.Program): ProgramRefinements {
  let cache = programRefinements.get(program);
  if (!cache) {
    cache = { byDeclaration: new Map(), reported: new Set() };
    programRefinements.set(program, cache);
  }
  return cache;
}

// ---------------------------------------------------------------------------
// Deriving from a declaration
// ---------------------------------------------------------------------------

function aliasTarget(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  if (!(symbol.flags & ts.SymbolFlags.Alias)) return symbol;
  try {
    return checker.getAliasedSymbol(symbol) ?? symbol;
  } catch {
    return symbol;
  }
}

function typeAliasOf(symbol: ts.Symbol | undefined): ts.TypeAliasDeclaration | undefined {
  return symbol?.declarations?.find(ts.isTypeAliasDeclaration);
}

/** Is `module` a specifier of `@typesugar/contracts` (where `decidable` comes from)? */
function isContractsModule(module: string): boolean {
  return module === "@typesugar/contracts" || module.startsWith("@typesugar/contracts/");
}

/**
 * Is `decorator` the `@decidable(...)` attribute of `@typesugar/contracts`?
 * Decided by the declaring file's imports: `decidable` imported from the
 * package (renamed or not), or `C.decidable` through a namespace import.
 */
function isDecidableDecorator(decorator: ts.Decorator): boolean {
  if (!ts.isCallExpression(decorator.expression)) return false;
  const callee = decorator.expression.expression;
  const sourceFile = decorator.getSourceFile();
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (!isContractsModule(stmt.moduleSpecifier.text)) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === bindings.name.text &&
        callee.name.text === "decidable"
      ) {
        return true;
      }
    } else if (ts.isIdentifier(callee)) {
      for (const el of bindings.elements) {
        if (el.name.text === callee.text && (el.propertyName ?? el.name).text === "decidable") {
          return true;
        }
      }
    }
  }
  return false;
}

function decoratorsOf(node: ts.Node): readonly ts.Decorator[] {
  const modifiers = (node as { modifiers?: ts.NodeArray<ts.ModifierLike> }).modifiers;
  return modifiers?.filter(ts.isDecorator) ?? [];
}

/** Parse `<level> [strategy]` (tag) into decidability facts, or a problem. */
function parseDecidability(
  level: string | undefined,
  strategy: string | undefined
): { decidability?: Decidability; preferredStrategy?: ProofStrategy; problem?: string } {
  if (!level || !VALID_DECIDABILITY.includes(level as Decidability)) {
    return {
      problem: `invalid decidability "${level ?? ""}" (expected one of: ${VALID_DECIDABILITY.join(", ")})`,
    };
  }
  if (strategy !== undefined && !VALID_STRATEGIES.includes(strategy as ProofStrategy)) {
    return {
      problem: `invalid proof strategy "${strategy}" (expected one of: ${VALID_STRATEGIES.join(", ")})`,
    };
  }
  return {
    decidability: level as Decidability,
    preferredStrategy: (strategy as ProofStrategy | undefined) ?? "algebra",
  };
}

function deriveRefinement(
  checker: ts.TypeChecker,
  declaration: ts.TypeAliasDeclaration
): RefinementDeclaration | undefined {
  let predicate: string | undefined;
  let decidability: Decidability | undefined;
  let preferredStrategy: ProofStrategy | undefined;
  const widenNames: string[] = [];
  const problems: string[] = [];
  let tagged = false;

  for (const tag of ts.getJSDocTags(declaration)) {
    const text = (ts.getTextOfJSDocComment(tag.comment) ?? "").trim();
    switch (tag.tagName.text) {
      case "refinement":
        tagged = true;
        if (!text) problems.push("@refinement has no predicate");
        else if (predicate !== undefined) problems.push("more than one @refinement tag");
        else predicate = text;
        break;
      case "widens":
        tagged = true;
        widenNames.push(
          ...text
            .split(/[\s,]+/)
            .map((n) => n.trim())
            .filter(Boolean)
        );
        break;
      case "decidable": {
        tagged = true;
        const [level, strategy, ...rest] = text.split(/\s+/).filter(Boolean);
        const parsed = parseDecidability(level, strategy);
        if (parsed.problem || rest.length > 0) {
          problems.push(`@decidable: ${parsed.problem ?? `unexpected "${rest.join(" ")}"`}`);
        } else {
          decidability = parsed.decidability;
          preferredStrategy = parsed.preferredStrategy;
        }
        break;
      }
    }
  }

  // The decorator form, `@decidable("compile-time", "constant")`.
  for (const decorator of decoratorsOf(declaration)) {
    if (!isDecidableDecorator(decorator)) continue;
    tagged = true;
    const args = (decorator.expression as ts.CallExpression).arguments;
    const level = args[0] && ts.isStringLiteralLike(args[0]) ? args[0].text : undefined;
    const strategy = args[1] && ts.isStringLiteralLike(args[1]) ? args[1].text : undefined;
    if (args.length < 1 || args.length > 2 || level === undefined || (args[1] && !strategy)) {
      problems.push("@decidable(...) expects 1-2 string literal arguments");
      continue;
    }
    const parsed = parseDecidability(level, strategy);
    if (parsed.problem) {
      problems.push(`@decidable: ${parsed.problem}`);
    } else if (decidability === undefined) {
      decidability = parsed.decidability;
      preferredStrategy = parsed.preferredStrategy;
    }
  }

  if (!tagged) return undefined;

  const widens: ts.TypeAliasDeclaration[] = [];
  for (const name of widenNames) {
    let target: ts.TypeAliasDeclaration | undefined;
    try {
      const symbol = checker.resolveName(name, declaration, ts.SymbolFlags.Type, false);
      target = typeAliasOf(symbol && aliasTarget(checker, symbol));
    } catch {
      target = undefined;
    }
    if (target) widens.push(target);
    else problems.push(`@widens: "${name}" does not name a type alias in scope`);
  }

  return {
    declaration,
    name: declaration.name.text,
    predicate,
    typeParameters: declaration.typeParameters?.map((p) => p.name.text) ?? [],
    decidability,
    preferredStrategy,
    widens,
    problems,
  };
}

/**
 * The refinement facts `declaration` states, or undefined if it states none.
 * Derived on first use and cached per program.
 */
export function getRefinementDeclaration(
  program: ts.Program,
  declaration: ts.TypeAliasDeclaration
): RefinementDeclaration | undefined {
  const cache = cacheFor(program);
  let entry = cache.byDeclaration.get(declaration);
  if (entry === undefined) {
    entry = deriveRefinement(program.getTypeChecker(), declaration) ?? null;
    cache.byDeclaration.set(declaration, entry);
  }
  return entry ?? undefined;
}

/**
 * The problems of `refinement` not yet reported for `program`; marks them
 * reported, so each declaration's problems surface once per program.
 */
export function takeUnreportedProblems(
  program: ts.Program,
  refinement: RefinementDeclaration
): readonly string[] {
  const cache = cacheFor(program);
  if (refinement.problems.length === 0 || cache.reported.has(refinement.declaration)) return [];
  cache.reported.add(refinement.declaration);
  return refinement.problems;
}

// ---------------------------------------------------------------------------
// Finding the refinement of a type
// ---------------------------------------------------------------------------

/** Source text of a literal type (`3`, `"a"`, `true`), else undefined. */
function literalText(checker: ts.TypeChecker, type: ts.Type | undefined): string | undefined {
  if (!type) return undefined;
  if (type.isNumberLiteral()) return String(type.value);
  if (type.isStringLiteral()) return JSON.stringify(type.value);
  if (type.flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type);
  return undefined;
}

const MAX_ALIAS_DEPTH = 16;

/**
 * Follow the alias `symbol` applied to `args` to the first declaration that
 * states refinement facts: an untagged alias of another alias (`type P =
 * Positive`, `type V3 = Vec<number, 3>`, `type MyVec<N> = Vec<string, N>`)
 * is looked through, with its own type arguments passed on.
 */
function resolveAlias(
  program: ts.Program,
  checker: ts.TypeChecker,
  symbol: ts.Symbol | undefined,
  args: readonly (ts.Type | undefined)[],
  depth: number
): RefinementUse | undefined {
  if (!symbol || depth > MAX_ALIAS_DEPTH) return undefined;
  const declaration = typeAliasOf(aliasTarget(checker, symbol));
  if (!declaration) return undefined;

  const refinement = getRefinementDeclaration(program, declaration);
  if (refinement) {
    const map = new Map<string, string | undefined>();
    refinement.typeParameters.forEach((name, i) => map.set(name, literalText(checker, args[i])));
    return { refinement, args: map };
  }

  let inner: ts.TypeNode = declaration.type;
  while (ts.isParenthesizedTypeNode(inner)) inner = inner.type;
  if (!ts.isTypeReferenceNode(inner) || isSyntheticNode(inner)) return undefined;
  const ownParams = declaration.typeParameters ?? [];
  try {
    const innerSymbol = checker.getSymbolAtLocation(inner.typeName);
    const innerArgs = (inner.typeArguments ?? []).map((node) => {
      const t = checker.getTypeFromTypeNode(node);
      if (t.flags & ts.TypeFlags.TypeParameter) {
        const index = ownParams.findIndex((p) => t.symbol?.declarations?.includes(p));
        if (index >= 0) return args[index];
      }
      return t;
    });
    return resolveAlias(program, checker, innerSymbol, innerArgs, depth + 1);
  } catch {
    return undefined;
  }
}

/**
 * The refined type `type` is, if its declaration (or one it aliases) states
 * refinement facts. `typeNode`, the annotation the type was written as, is
 * consulted first: it names the alias exactly as the user wrote it.
 */
export function resolveRefinement(
  program: ts.Program,
  type: ts.Type,
  typeNode?: ts.TypeNode
): RefinementUse | undefined {
  const checker = program.getTypeChecker();
  if (typeNode && ts.isTypeReferenceNode(typeNode) && !isSyntheticNode(typeNode)) {
    try {
      const symbol = checker.getSymbolAtLocation(typeNode.typeName);
      const args = (typeNode.typeArguments ?? []).map((n) => checker.getTypeFromTypeNode(n));
      const use = resolveAlias(program, checker, symbol, args, 0);
      if (use) return use;
    } catch {
      // Fall back to the type's own alias below.
    }
  }
  return resolveAlias(program, checker, type.aliasSymbol, type.aliasTypeArguments ?? [], 0);
}

/**
 * The refinement a `@widens` target names: its declaration, or the tagged
 * one an untagged alias of it leads to. A target is named without type
 * arguments.
 */
function widenTargetUse(
  program: ts.Program,
  declaration: ts.TypeAliasDeclaration
): RefinementUse | undefined {
  const checker = program.getTypeChecker();
  try {
    const symbol = checker.getSymbolAtLocation(declaration.name);
    return resolveAlias(program, checker, symbol, [], 0);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Facts and widening
// ---------------------------------------------------------------------------

/** `template` with `${P}` filled from `args`; undefined if a parameter has no literal. */
function instantiate(
  template: string,
  args: ReadonlyMap<string, string | undefined>
): string | undefined {
  let missing = false;
  const out = template.replace(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g, (_m, name: string) => {
    const value = args.get(name);
    if (value === undefined) missing = true;
    return value ?? "";
  });
  return missing ? undefined : out;
}

/**
 * Every fact `use` gives about `variable`: its own predicate and those of
 * every refined type it widens to, transitively. `$` becomes `variable`.
 */
export function refinementFacts(
  program: ts.Program,
  use: RefinementUse,
  variable: string
): TypeFact[] {
  const facts: TypeFact[] = [];
  const seen = new Set<ts.TypeAliasDeclaration>();
  const queue: {
    refinement: RefinementDeclaration;
    args: ReadonlyMap<string, string | undefined>;
  }[] = [use];
  while (queue.length > 0) {
    const { refinement, args } = queue.shift()!;
    if (seen.has(refinement.declaration)) continue;
    seen.add(refinement.declaration);
    const predicate = refinement.predicate && instantiate(refinement.predicate, args);
    if (predicate) {
      facts.push({
        variable,
        // Function replacer: a `$1`/`$&` in the replacement must stay literal.
        predicate: predicate.replace(/\$/g, () => variable),
        refinement: refinement.name,
        decidability: refinement.decidability,
      });
    }
    for (const target of refinement.widens) {
      const next = widenTargetUse(program, target);
      if (next) queue.push(next);
    }
  }
  return facts;
}

function sameArgs(
  a: ReadonlyMap<string, string | undefined>,
  b: ReadonlyMap<string, string | undefined>
): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

/**
 * Can a value of refined type `from` be widened to refined type `to` without
 * a check? True when both are the same refined declaration (with the same
 * literal arguments) or `from` widens to `to` through `@widens`, transitively.
 */
export function canWidenRefinement(
  program: ts.Program,
  from: RefinementUse,
  to: RefinementUse
): boolean {
  if (from.refinement.declaration === to.refinement.declaration) {
    return sameArgs(from.args, to.args);
  }
  const seen = new Set<ts.TypeAliasDeclaration>([from.refinement.declaration]);
  const queue = [...from.refinement.widens];
  while (queue.length > 0) {
    const next = widenTargetUse(program, queue.shift()!);
    if (!next || seen.has(next.refinement.declaration)) continue;
    seen.add(next.refinement.declaration);
    // A widening target is named without arguments, so it matches only a
    // target whose arguments are not literals either.
    if (next.refinement.declaration === to.refinement.declaration) {
      return [...to.args.values()].every((v) => v === undefined);
    }
    queue.push(...next.refinement.widens);
  }
  return false;
}
