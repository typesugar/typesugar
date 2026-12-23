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
 * - `@refinement <predicate>`: a JavaScript expression. The free identifier
 *   `$` is the value; `${N}` is the alias's type parameter `N`, filled in
 *   when the argument is a literal (`Vec<T, 3>`). The predicate is parsed as
 *   an expression and substituted on its syntax tree, so a `$` inside a
 *   string, regular expression or template literal, as a property name, or
 *   bound by a nested function (`$.every(($) => ...)`) is left alone. It may
 *   name nothing else but standard globals (see `./predicate-scope.ts`).
 *   Which of an object's or array's facts a value keeps: see `./extract.ts`.
 * - `@widens A, B`: the type is a subtype of the refined types `A` and `B`,
 *   names resolved through the checker from the declaration's own scope (so
 *   through its file's imports). Their facts hold for its values too. A name
 *   that does not resolve to a refined alias (one with `@refinement` or
 *   `@widens`, or an alias of one) is reported, never silently bound.
 * - `@decidable <level> [strategy]`, or the `@decidable(level, strategy)`
 *   decorator from `@typesugar/contracts` on the alias (resolved through the
 *   checker to that package's export, so a local re-export works too).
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
import {
  isFrozenType,
  isJSDocTagAtLineStart,
  isSyntheticNode,
  numberToExpression,
  readJSDocTagArguments,
  recordCrossFileRead,
} from "@typesugar/core";
import { predicateImpurity } from "../parser/purity.js";
import { parsePredicate } from "./expr.js";
import { parseExpressionText } from "./expression-text.js";
import type { Decidability, ProofStrategy, TypeFact, ValueType } from "./type-facts.js";
import { valueTypeOf } from "./stability.js";
import {
  STANDARD_GLOBALS,
  bindsNames,
  denotesGlobal,
  forEachFreeReference,
  isReference,
  namesDeclaredIn,
  ownPropertiesRead,
} from "./predicate-scope.js";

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
  /** The `@refinement` text as written: `$` is the value, `${P}` a type parameter. */
  readonly predicate?: string;
  /** The predicate parsed (undefined when it did not parse; see `problems`). */
  readonly template?: PredicateTemplate;
  /** The alias's type parameter names, in order. */
  readonly typeParameters: readonly string[];
  readonly decidability?: Decidability;
  readonly preferredStrategy?: ProofStrategy;
  /** The refined types this one widens to (`@widens`), as declarations. */
  readonly widens: readonly ts.TypeAliasDeclaration[];
  /** Malformed tags and unresolved names, to surface as warnings. */
  readonly problems: readonly string[];
}

/** The value of a literal type argument (`3`, `"a"`, `true`). */
export type LiteralArgument = number | string | boolean;

/** A refined type as used somewhere: its declaration plus its type arguments. */
export interface RefinementUse {
  readonly refinement: RefinementDeclaration;
  /** Each type argument's literal value by parameter name; undefined when not a literal. */
  readonly args: ReadonlyMap<string, LiteralArgument | undefined>;
}

/** A parsed `@refinement` predicate, ready to be instantiated per use. */
export interface PredicateTemplate {
  /** The file the predicate was parsed into (its nodes' text lives there). */
  readonly sourceFile: ts.SourceFile;
  readonly expression: ts.Expression;
  /** Placeholder identifier (what a `${P}` was read as) → type parameter name. */
  readonly placeholders: ReadonlyMap<string, string>;
  /** The standard globals it names. */
  readonly globals: readonly string[];
}

/** A refined type declared without type parameters, and the type it declares. */
export interface TaggedRefinement {
  readonly type: ts.Type;
  readonly use: RefinementUse;
}

interface ProgramRefinements {
  tagged?: readonly TaggedRefinement[];
  readonly byDeclaration: Map<ts.TypeAliasDeclaration, RefinementDeclaration | null>;
  /** Declarations whose problems were already reported. */
  readonly reported: Set<ts.TypeAliasDeclaration>;
  /** Properties already reported as changeable, by declaration. */
  readonly reportedProperties: Map<ts.TypeAliasDeclaration, Set<string>>;
}

const programRefinements = new WeakMap<ts.Program, ProgramRefinements>();

function cacheFor(program: ts.Program): ProgramRefinements {
  let cache = programRefinements.get(program);
  if (!cache) {
    cache = { byDeclaration: new Map(), reported: new Set(), reportedProperties: new Map() };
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

const CONTRACTS_MODULE = "@typesugar/contracts";

/**
 * The `decidable` exports of `@typesugar/contracts` as resolved from `file`
 * (unaliased): one per resolution mode, since a NodeNext project can reach
 * the package's ESM and CJS declarations. Empty when the package is not
 * reachable from there. Cached per program and resolved module file.
 */
const decidableExports = new WeakMap<ts.Program, Map<string, ts.Symbol | null>>();

function contractsDecidableExports(
  program: ts.Program,
  checker: ts.TypeChecker,
  file: ts.SourceFile
): ts.Symbol[] {
  let byFile = decidableExports.get(program);
  if (!byFile) decidableExports.set(program, (byFile = new Map()));
  const out: ts.Symbol[] = [];
  for (const mode of [ts.ModuleKind.ESNext, ts.ModuleKind.CommonJS] as const) {
    const resolved = ts.resolveModuleName(
      CONTRACTS_MODULE,
      file.fileName,
      program.getCompilerOptions(),
      ts.sys,
      undefined,
      undefined,
      mode
    ).resolvedModule?.resolvedFileName;
    if (!resolved) continue;
    let found = byFile.get(resolved);
    if (found === undefined) {
      found = null;
      const moduleFile = program.getSourceFile(resolved);
      try {
        const moduleSymbol = moduleFile && checker.getSymbolAtLocation(moduleFile);
        // A module export looked up by its exported name: the module itself
        // was found through module resolution, not by name.
        const exported =
          moduleSymbol &&
          checker.getExportsOfModule(moduleSymbol).find((s) => s.name === "decidable");
        found = exported ? aliasTarget(checker, exported) : null;
      } catch {
        found = null;
      }
      byFile.set(resolved, found);
    }
    if (found) out.push(found);
  }
  return out;
}

/**
 * Is `decorator` the `@decidable(...)` attribute of `@typesugar/contracts`?
 * Decided by identity: the callee (`decidable`, a renamed import, `C.decidable`
 * through a namespace import, or a local re-export) is resolved through the
 * checker, aliases followed, and compared with the package's own `decidable`
 * export as resolved from the declaring file.
 */
function isDecidableDecorator(
  program: ts.Program,
  checker: ts.TypeChecker,
  decorator: ts.Decorator
): boolean {
  if (!ts.isCallExpression(decorator.expression)) return false;
  const callee = decorator.expression.expression;
  if (!ts.isIdentifier(callee) && !ts.isPropertyAccessExpression(callee)) return false;
  // The checker throws on synthesized nodes (CLAUDE.md).
  if (isSyntheticNode(callee)) return false;
  let symbol: ts.Symbol | undefined;
  try {
    symbol = checker.getSymbolAtLocation(ts.isIdentifier(callee) ? callee : callee.name);
  } catch {
    return false;
  }
  if (!symbol) return false;
  const target = aliasTarget(checker, symbol);
  return contractsDecidableExports(program, checker, decorator.getSourceFile()).includes(target);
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

// ---------------------------------------------------------------------------
// Parsing a predicate
// ---------------------------------------------------------------------------

/** Prefix of the identifier a `${P}` placeholder is read as. */
const PLACEHOLDER_PREFIX = "__refinement_param_";

interface Token {
  readonly kind: ts.SyntaxKind;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** Token kinds after which a `/` starts a division, not a regular expression. */
const ENDS_OPERAND = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.Identifier,
  ts.SyntaxKind.PrivateIdentifier,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.CloseBraceToken,
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.SuperKeyword,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
  ts.SyntaxKind.PlusPlusToken,
  ts.SyntaxKind.MinusMinusToken,
]);

/**
 * The predicate's tokens, scanned as JavaScript: string, regular-expression
 * and template literals come out as single tokens (template substitutions
 * are scanned as code), so a `$` inside one is never seen as a token.
 */
function scanTokens(text: string): Token[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
  const tokens: Token[] = [];
  // Brace depth inside each open template substitution, innermost last.
  const templates: number[] = [];
  let previous: ts.SyntaxKind | undefined;
  for (;;) {
    let kind = scanner.scan();
    if (kind === ts.SyntaxKind.EndOfFileToken) break;
    if (
      (kind === ts.SyntaxKind.SlashToken || kind === ts.SyntaxKind.SlashEqualsToken) &&
      (previous === undefined || !ENDS_OPERAND.has(previous))
    ) {
      kind = scanner.reScanSlashToken();
    } else if (kind === ts.SyntaxKind.CloseBraceToken && templates.length > 0) {
      if (templates[templates.length - 1] === 0) {
        kind = scanner.reScanTemplateToken(false);
        if (kind === ts.SyntaxKind.TemplateTail) templates.pop();
      } else {
        templates[templates.length - 1]--;
      }
    } else if (kind === ts.SyntaxKind.OpenBraceToken && templates.length > 0) {
      templates[templates.length - 1]++;
    }
    if (kind === ts.SyntaxKind.TemplateHead) templates.push(0);
    tokens.push({
      kind,
      start: scanner.getTokenStart(),
      end: scanner.getTokenEnd(),
      text: scanner.getTokenText(),
    });
    previous = kind;
  }
  return tokens;
}

/**
 * Parse a `@refinement` predicate. A `${P}` written in code (a `$` token
 * immediately followed by `{ P }`, which is not otherwise valid JavaScript)
 * becomes a placeholder identifier for type parameter `P`; a `${...}` inside
 * a template literal is the template's own substitution and stays code.
 */
function parsePredicateTemplate(
  text: string,
  typeParameters: readonly string[],
  isGlobal: (name: string) => boolean
): { template?: PredicateTemplate; problem?: string } {
  const tokens = scanTokens(text);
  if (
    tokens.some((t) => t.kind === ts.SyntaxKind.Identifier && t.text.startsWith(PLACEHOLDER_PREFIX))
  ) {
    return { problem: `@refinement must not use identifiers starting with ${PLACEHOLDER_PREFIX}` };
  }
  const placeholders = new Map<string, string>();
  let rewritten = "";
  let copied = 0;
  for (let i = 0; i + 3 < tokens.length; i++) {
    const [dollar, open, name, close] = tokens.slice(i, i + 4);
    if (
      dollar.kind !== ts.SyntaxKind.Identifier ||
      dollar.text !== "$" ||
      open.kind !== ts.SyntaxKind.OpenBraceToken ||
      open.start !== dollar.end ||
      name.kind !== ts.SyntaxKind.Identifier ||
      close.kind !== ts.SyntaxKind.CloseBraceToken
    ) {
      continue;
    }
    if (!typeParameters.includes(name.text)) {
      return { problem: `@refinement: \${${name.text}} names no type parameter of this alias` };
    }
    const placeholder = PLACEHOLDER_PREFIX + name.text;
    placeholders.set(placeholder, name.text);
    rewritten += text.slice(copied, dollar.start) + placeholder;
    copied = close.end;
    i += 3;
  }
  rewritten += text.slice(copied);

  const parsed = parseExpressionText(rewritten, "refinement-predicate.ts");
  if (!parsed) return { problem: `@refinement is not a single expression: ${text}` };
  const { sourceFile, expression } = parsed;
  const globals = new Set<string>();
  const others = new Set<string>();
  forEachFreeReference(expression, (node) => {
    const name = ts.isIdentifier(node) ? node.text : node.getText(sourceFile);
    if (name === "$" || placeholders.has(name)) return;
    (STANDARD_GLOBALS.has(name) && isGlobal(name) ? globals : others).add(name);
  });
  if (others.size > 0) {
    return {
      problem:
        `@refinement names ${[...others].join(", ")}, which can mean something else in a file that ` +
        `uses the type, so it gives no facts. A predicate may name only $ (the value), a type ` +
        `parameter as \${N}, and standard globals the file does not redeclare: ${text}`,
    };
  }
  const impurity = predicateImpurity(expression);
  if (impurity) {
    // One the prover cannot read (`Url`'s calls `new URL($)`) never proves
    // anything, so there is nothing to tell its author.
    if (!parsePredicate(rewritten)) return {};
    return {
      problem: `@refinement must be pure, but this one ${impurity}, so it gives no facts: ${text}`,
    };
  }
  return { template: { sourceFile, expression, placeholders, globals: [...globals] } };
}

/** An expression for a literal type argument; a negative number is parenthesized. */
function literalExpression(value: LiteralArgument): ts.Expression {
  const f = ts.factory;
  if (typeof value === "string") return f.createStringLiteral(value);
  if (typeof value === "boolean") return value ? f.createTrue() : f.createFalse();
  const expression = numberToExpression(f, value);
  return ts.isPrefixUnaryExpression(expression)
    ? f.createParenthesizedExpression(expression)
    : expression;
}

const predicatePrinter = ts.createPrinter({
  removeComments: true,
  newLine: ts.NewLineKind.LineFeed,
});

/**
 * The predicate `template` states about `variable`, with each `${P}` filled
 * from `args`: substituted on the syntax tree, then printed the way contract
 * conditions are (`normalizeExpression`). Undefined if a parameter has no
 * literal argument, or if `variable` would be captured by a binding inside
 * the predicate (`$.every((x) => x > $)` about `x`).
 */
export function instantiatePredicate(
  template: PredicateTemplate,
  args: ReadonlyMap<string, LiteralArgument | undefined>,
  variable: string
): string | undefined {
  for (const param of template.placeholders.values()) {
    if (args.get(param) === undefined) return undefined;
  }
  let captured = false;
  const replacementFor = (name: string): ts.Expression | undefined => {
    if (name === "$") return ts.factory.createIdentifier(variable);
    const param = template.placeholders.get(name);
    return param === undefined ? undefined : literalExpression(args.get(param)!);
  };
  let context!: ts.TransformationContext;
  const visit = (node: ts.Node, bound: ReadonlySet<string>): ts.Node => {
    // Types (`as` casts, generics) name no values.
    if (ts.isTypeNode(node)) return node;
    if (bindsNames(node)) {
      const inner = new Set([...bound, ...namesDeclaredIn(node)]);
      return ts.visitEachChild(node, (child) => visit(child, inner), context);
    }
    if (ts.isShorthandPropertyAssignment(node) && !bound.has(node.name.text)) {
      // `{ $ }` means `{ $: $ }`: keep the property name, substitute the value.
      const replacement = replacementFor(node.name.text);
      if (replacement) {
        if (bound.has(variable)) captured = true;
        return ts.factory.createPropertyAssignment(node.name.text, replacement);
      }
      return node;
    }
    if (ts.isIdentifier(node)) {
      if (bound.has(node.text) || !isReference(node)) return node;
      const replacement = replacementFor(node.text);
      if (!replacement) return node;
      if (node.text === "$" && bound.has(variable)) captured = true;
      return replacement;
    }
    return ts.visitEachChild(node, (child) => visit(child, bound), context);
  };
  const result = ts.transform(template.expression, [
    (c) => {
      context = c;
      return (root) => visit(root, new Set()) as ts.Expression;
    },
  ]);
  try {
    if (captured) return undefined;
    return predicatePrinter
      .printNode(ts.EmitHint.Expression, result.transformed[0], template.sourceFile)
      .replace(/\s*\n\s*/g, " ");
  } finally {
    result.dispose();
  }
}

// ---------------------------------------------------------------------------
// Deriving from a declaration
// ---------------------------------------------------------------------------

/**
 * The JSDoc tags of `declaration`. TypeScript also returns words in prose and
 * fenced examples ("unlike a @widens type"), which must not give facts.
 */
function tagsOf(declaration: ts.TypeAliasDeclaration): ts.JSDocTag[] {
  return ts.getJSDocTags(declaration).filter(isJSDocTagAtLineStart);
}

/** Does `declaration` carry a `@refinement` or `@widens` tag? */
function hasRefinementTags(declaration: ts.TypeAliasDeclaration): boolean {
  return tagsOf(declaration).some(
    (tag) => tag.tagName.text === "refinement" || tag.tagName.text === "widens"
  );
}

/**
 * Is `declaration` a refined type a `@widens` may name: one with a
 * `@refinement` or `@widens` tag, or an untagged alias of one (`type P =
 * Positive`)? Read from the tags alone, so a cycle of `@widens` between two
 * declarations cannot recurse.
 */
function isRefinedTarget(
  checker: ts.TypeChecker,
  declaration: ts.TypeAliasDeclaration,
  depth = 0
): boolean {
  if (hasRefinementTags(declaration)) return true;
  if (depth > MAX_ALIAS_DEPTH) return false;
  let inner: ts.TypeNode = declaration.type;
  while (ts.isParenthesizedTypeNode(inner)) inner = inner.type;
  if (!ts.isTypeReferenceNode(inner) || isSyntheticNode(inner)) return false;
  try {
    const symbol = checker.getSymbolAtLocation(inner.typeName);
    const next = typeAliasOf(symbol && aliasTarget(checker, symbol));
    return next !== undefined && isRefinedTarget(checker, next, depth + 1);
  } catch {
    return false;
  }
}

function isFrozen(checker: ts.TypeChecker, declaration: ts.TypeAliasDeclaration): boolean {
  const symbol = checker.getSymbolAtLocation(declaration.name);
  return symbol !== undefined && isFrozenType(checker.getDeclaredTypeOfSymbol(symbol));
}

function deriveRefinement(
  program: ts.Program,
  declaration: ts.TypeAliasDeclaration
): RefinementDeclaration | undefined {
  const checker = program.getTypeChecker();
  let predicate: string | undefined;
  let decidability: Decidability | undefined;
  let preferredStrategy: ProofStrategy | undefined;
  const widenNames: string[] = [];
  const problems: string[] = [];
  let tagged = false;

  /** `("compile-time", "constant")`, of the decorator or of the tag. */
  const readList = (args: readonly ts.Expression[]): void => {
    const level = args[0] && ts.isStringLiteralLike(args[0]) ? args[0].text : undefined;
    const strategy = args[1] && ts.isStringLiteralLike(args[1]) ? args[1].text : undefined;
    if (args.length < 1 || args.length > 2 || level === undefined || (args[1] && !strategy)) {
      problems.push("@decidable(...) expects 1-2 string literal arguments");
      return;
    }
    const parsed = parseDecidability(level, strategy);
    if (parsed.problem) {
      problems.push(`@decidable: ${parsed.problem}`);
    } else if (decidability === undefined) {
      decidability = parsed.decidability;
      preferredStrategy = parsed.preferredStrategy;
    }
  };

  for (const tag of tagsOf(declaration)) {
    const text = (ts.getTextOfJSDocComment(tag.comment) ?? "").trim();
    switch (tag.tagName.text) {
      case "refinement":
        tagged = true;
        if (!text) problems.push("@refinement has no predicate");
        else if (predicate !== undefined) problems.push("more than one @refinement tag");
        else predicate = text;
        break;
      case "frozen":
        tagged = true;
        problems.push(
          "@frozen does nothing. Write the type as Frozen<Refined<...>>, and make its values with " +
            `frozen(refinement(...)), which freezes them (both from "@typesugar/type-system")`
        );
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
        const list = readJSDocTagArguments(tag);
        if (list.written) {
          readList(list.args);
          break;
        }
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
    if (!isDecidableDecorator(program, checker, decorator)) continue;
    tagged = true;
    readList((decorator.expression as ts.CallExpression).arguments);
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
    if (!target) {
      problems.push(`@widens: "${name}" does not name a type alias in scope`);
    } else if (!isRefinedTarget(checker, target)) {
      // E.g. TypeScript's intrinsic `Lowercase<S>`, found when nothing named
      // `Lowercase` is imported: not a refined type, so no facts to widen to.
      problems.push(
        `@widens: "${name}" resolves to a type alias that is not a refined type ` +
          `(no @refinement or @widens tag) — import the refined type you mean`
      );
    } else {
      widens.push(target);
    }
  }

  const typeParameters = declaration.typeParameters?.map((p) => p.name.text) ?? [];
  let template: PredicateTemplate | undefined;
  if (predicate !== undefined) {
    const parsed = parsePredicateTemplate(predicate, typeParameters, (name) =>
      denotesGlobal(checker, name, declaration)
    );
    if (parsed.problem) problems.push(parsed.problem);
    template = parsed.template;
    if (template && !ownPropertiesRead(template.expression) && isFrozen(checker, declaration)) {
      problems.push(
        "the predicate reads more than the value's own properties, which freezing it does not " +
          `fix, so it gives no facts: ${predicate}`
      );
    }
  }

  return {
    declaration,
    name: declaration.name.text,
    predicate,
    template,
    typeParameters,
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
    entry = deriveRefinement(program, declaration) ?? null;
    cache.byDeclaration.set(declaration, entry);
  }
  return entry ?? undefined;
}

/**
 * Every refined type in the program with `@refinement` or `@widens` tags and
 * no type parameters. For a type that has lost its alias; found once per
 * program, by reading the declarations.
 */
export function taggedRefinements(program: ts.Program): readonly TaggedRefinement[] {
  const cache = cacheFor(program);
  if (cache.tagged) return cache.tagged;
  const checker = program.getTypeChecker();
  const found: TaggedRefinement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTypeAliasDeclaration(node) && !node.typeParameters && hasRefinementTags(node)) {
      const refinement = getRefinementDeclaration(program, node);
      const symbol = checker.getSymbolAtLocation(node.name);
      if (refinement && symbol) {
        const type = checker.getDeclaredTypeOfSymbol(symbol);
        found.push({ type, use: { refinement, args: new Map() } });
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const file of program.getSourceFiles()) {
    if (/@(?:refinement|widens|decidable)\b/.test(file.text)) visit(file);
  }
  return (cache.tagged = found);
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

/** True the first time `property` of `refinement` is reported for `program`. */
export function markPropertyReported(
  program: ts.Program,
  refinement: RefinementDeclaration,
  property: string
): boolean {
  const { reportedProperties } = cacheFor(program);
  let names = reportedProperties.get(refinement.declaration);
  if (!names) reportedProperties.set(refinement.declaration, (names = new Set()));
  if (names.has(property)) return false;
  names.add(property);
  return true;
}

// ---------------------------------------------------------------------------
// Finding the refinement of a type
// ---------------------------------------------------------------------------

/** The value of a literal type (`3`, `"a"`, `true`), else undefined. */
function literalValue(
  checker: ts.TypeChecker,
  type: ts.Type | undefined
): LiteralArgument | undefined {
  if (!type) return undefined;
  if (type.isNumberLiteral()) return type.value;
  if (type.isStringLiteral()) return type.value;
  if (type.flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type) === "true";
  return undefined;
}

const MAX_ALIAS_DEPTH = 16;

/** The file being expanded asked what `declaration` states: its tags are no part of the type. */
function recordAliasRead(
  program: ts.Program,
  declaration: ts.TypeAliasDeclaration,
  refinement: RefinementDeclaration | undefined
): void {
  const file = declaration.getSourceFile();
  if (program.isSourceFileDefaultLibrary(file)) return;
  recordCrossFileRead(program, file, refinement ? "used" : "seen");
}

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
  recordAliasRead(program, declaration, refinement);
  if (refinement) {
    const map = new Map<string, LiteralArgument | undefined>();
    refinement.typeParameters.forEach((name, i) => map.set(name, literalValue(checker, args[i])));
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
 * The refined type declaration `name` denotes as a type at `location`
 * (resolved through the checker from that scope, so through the file's
 * imports, aliases followed), or undefined. For configuration that names
 * refined types (`decidabilityWarnings.ignoreBrands`).
 */
export function resolveRefinementNamed(
  program: ts.Program,
  name: string,
  location: ts.Node
): ts.TypeAliasDeclaration | undefined {
  if (isSyntheticNode(location)) return undefined;
  const checker = program.getTypeChecker();
  try {
    const symbol = checker.resolveName(name, location, ts.SymbolFlags.Type, false);
    return resolveAlias(program, checker, symbol, [], 0)?.refinement.declaration;
  } catch {
    return undefined;
  }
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

/** Where facts are used, and what is known about the value there. */
export interface RefinementFactOptions {
  /**
   * A node in the scope the facts will be compared in. A fact that names a
   * standard global is dropped if that scope shadows it. Without a scope the
   * caller answers for that.
   */
  readonly scope?: ts.Node;
  /** The type of the value. Without it, the value is a number. */
  readonly type?: ts.Type;
  /**
   * For a frozen object: the type of its property `name`, or undefined if that
   * can still change. Facts that read anything else are left out.
   */
  readonly fixedProperty?: (name: string) => ts.Type | undefined;
}

/**
 * Every fact `use` gives about `variable`: its own predicate and those of
 * every refined type it widens to, transitively. The free `$` of each
 * predicate becomes `variable` (on the syntax tree; see `instantiatePredicate`).
 */
export function refinementFacts(
  program: ts.Program,
  use: RefinementUse,
  variable: string,
  options: RefinementFactOptions = {}
): TypeFact[] {
  const { scope, type, fixedProperty } = options;
  const usable = (template: PredicateTemplate): boolean =>
    scope === undefined ||
    template.globals.every((name) => denotesGlobal(program.getTypeChecker(), name, scope));
  /** The kind of each value the predicate reads; undefined if one can change. */
  const valueTypesIn = (template: PredicateTemplate): Record<string, ValueType> | undefined => {
    if (!fixedProperty) return type ? { [variable]: valueTypeOf(type) } : {};
    const properties = ownPropertiesRead(template.expression);
    if (!properties) return undefined;
    const out: Record<string, ValueType> = {};
    for (const name of properties) {
      const held = fixedProperty(name);
      if (!held) return undefined;
      out[`${variable}.${name}`] = valueTypeOf(held);
    }
    return out;
  };
  const facts: TypeFact[] = [];
  const seen = new Set<ts.TypeAliasDeclaration>();
  const queue: RefinementUse[] = [use];
  while (queue.length > 0) {
    const { refinement, args } = queue.shift()!;
    if (seen.has(refinement.declaration)) continue;
    seen.add(refinement.declaration);
    const { template } = refinement;
    const valueTypes = template && usable(template) && valueTypesIn(template);
    const predicate = valueTypes && instantiatePredicate(template, args, variable);
    if (predicate) {
      const isPlain = Object.values(valueTypes).every((v) => v === "number");
      facts.push({
        variable,
        predicate,
        source: "refined-parameter",
        ...(isPlain ? {} : { valueTypes }),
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

/**
 * The type parameters a refinement's predicate depends on (its `${P}`
 * placeholders). Others (`T` in `Vec<T, N>`) do not change what it states.
 * All of them when the predicate did not parse, to be safe.
 */
function factParameters(refinement: RefinementDeclaration): readonly string[] {
  if (refinement.template) return [...new Set(refinement.template.placeholders.values())];
  return refinement.predicate !== undefined ? refinement.typeParameters : [];
}

/**
 * Do two uses of one refined declaration state the same facts? Only when
 * every parameter the predicate depends on has the same literal argument on
 * both sides: a non-literal argument (`N` in `Vec<number, N>`) is unknown,
 * and two unknowns are not known to be equal.
 */
function sameFactArgs(from: RefinementUse, to: RefinementUse): boolean {
  return factParameters(to.refinement).every((name) => {
    const value = from.args.get(name);
    return value !== undefined && to.args.get(name) === value;
  });
}

/**
 * Can a value of refined type `from` be widened to refined type `to` without
 * a check? True when both are the same refined declaration with the same
 * literal arguments, or `from` widens to `to` through `@widens`, transitively.
 */
export function canWidenRefinement(
  program: ts.Program,
  from: RefinementUse,
  to: RefinementUse
): boolean {
  if (from.refinement.declaration === to.refinement.declaration) {
    return sameFactArgs(from, to);
  }
  const seen = new Set<ts.TypeAliasDeclaration>([from.refinement.declaration]);
  const queue = [...from.refinement.widens];
  while (queue.length > 0) {
    const next = widenTargetUse(program, queue.shift()!);
    if (!next || seen.has(next.refinement.declaration)) continue;
    seen.add(next.refinement.declaration);
    // A widening target is named without type arguments, so it says nothing
    // about a target whose facts depend on one (`MinLength<S, N>`: which `N`?).
    if (next.refinement.declaration === to.refinement.declaration) {
      return factParameters(to.refinement).length === 0;
    }
    queue.push(...next.refinement.widens);
  }
  return false;
}
