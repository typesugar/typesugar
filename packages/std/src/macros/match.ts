/**
 * Fluent Pattern Matching — Waves 1–5 (PEP-008)
 *
 * Implements the `.case().if().then().else()` fluent chain for the `match()` macro.
 * This module is called from the existing match macro when a chain call is detected.
 *
 * Supported patterns:
 * - Wave 1: Literals, wildcard (`_`), variable binding
 * - Wave 2: Array patterns (`[a, b]`, `[head, ...tail]`, `[]`),
 *           Object patterns (`{ a, b }`, `{ name: n }`, `{ kind: "circle" }`),
 *           Nested patterns (`{ user: { name } }`, `[{ x }, { y }]`),
 *           Rest/spread patterns for both arrays and objects
 * - Wave 3: Type constructor patterns (`String(s)`, `Date(d)`, `Array(a)`),
 *           OR patterns (`.or()`), AS patterns (`.as()`),
 *           Regex patterns (`/regex/` with `.as()` capture group binding)
 * - Wave 5: Exhaustiveness analysis, dead arm elimination, switch optimization,
 *           unreachable pattern detection
 *
 * Compilation target: IIFE with scrutinee evaluated once.
 *
 * @example
 * ```typescript
 * match(value)
 *   .case(String(s)).then(s.length)
 *   .case(Date(d)).then(d.toISOString())
 *   .case(200).or(201).or(204).then("ok")
 *   .case([x, y]).as(p).then(p)
 *   .case(/^(\w+)@(\w+)$/).as([_, user, domain]).then({ user, domain })
 *   .else("unknown")
 * ```
 */

import * as ts from "typescript";
import {
  defineExpressionMacro,
  globalRegistry,
  isSyntheticNode,
  type DiagnosticFix,
  type MacroContext,
  typeToPortableTypeNode,
  TS9202,
  TS9216,
  TS9226,
} from "@typesugar/core";
import { warnConstantNames } from "./match-constant-names.js";
import { reportHandlerForm, type HandlerArm } from "./match-handlers-fix.js";
import { missingChainArmsFix } from "./match-missing-fix.js";
import {
  extractorErrorReported,
  nodeCache,
  resolveExtractor,
  SELF_PAYLOAD,
  type ExtractorDef,
  type PayloadTyping,
} from "./match-extractors.js";

// ============================================================================
// Chain Parsing
// ============================================================================

interface ChainLink {
  method: string;
  args: readonly ts.Expression[];
  node: ts.CallExpression;
}

/** @internal shared with match-switch.ts */
export interface CaseArm {
  pattern: ts.Expression;
  alternatives: ts.Expression[];
  guard?: ts.Expression;
  result: ts.Expression;
  asPattern?: ts.Expression;
}

// ============================================================================
// Pattern Types
// ============================================================================

/** @internal shared with match-switch.ts */
export interface ArrayElementPattern {
  pattern: PatternInfo;
  isRest: boolean;
}

/** @internal shared with match-switch.ts */
export interface ObjectPropertyPattern {
  key: string;
  pattern: PatternInfo;
  isRest: boolean;
  /**
   * The scrutinee's type guarantees the field is there (a required field of
   * every variant the pattern's tag selects), so the test omits `"key" in x`.
   * A field of type `T | undefined` may be unset and still counts as covered,
   * so its arm must not test for it.
   */
  present?: boolean;
}

// ExtractorDef and SELF_PAYLOAD live in match-extractors.ts (Destructure instances).
export { SELF_PAYLOAD, type ExtractorDef } from "./match-extractors.js";

/** @internal shared with match-switch.ts */
export type PatternInfo =
  /**
   * `key`: the value, in `getLiteralValueFromType` form, of a constant
   * pattern (`K.A`, an enum member) read from its type; a syntactic literal's
   * key is read from its syntax (getPatternLiteralKey).
   */
  | { kind: "literal"; node: ts.Expression; key?: string }
  | { kind: "wildcard" }
  | { kind: "variable"; name: string }
  | { kind: "array"; elements: ArrayElementPattern[]; hasRest: boolean }
  | { kind: "object"; properties: ObjectPropertyPattern[]; hasRest: boolean }
  | { kind: "type-constructor"; constructorName: string; binding: PatternInfo }
  | {
      kind: "extractor";
      extractorName: string;
      bindings: PatternInfo[];
      def: ExtractorDef;
      /** A custom extractor's call below an arm's top level, see {@link hoistExtractions}. */
      extraction?: Extraction;
    }
  | { kind: "regex"; node: ts.Expression }
  | { kind: "unsupported"; node: ts.Node; reason?: string };

/**
 * How a test calls a custom extractor: `(_ext = instance.extract(v)) !==
 * undefined`, or without the variable when no argument reads the result.
 */
interface Extraction {
  instance: () => ts.Expression;
  temp?: string;
}

// ============================================================================
// Extractor Registry
// ============================================================================

/**
 * The context of the match being expanded, for resolving extractor names to
 * `Destructure` instances (match-extractors.ts). Set by
 * {@link withBuiltinExtractorsFor} around each expansion.
 */
let extractorContext: MacroContext | undefined;

/** Every identifier written in the match being expanded ({@link shortName}). */
let namesInMatch: ReadonlySet<string> = new Set();

/**
 * The extractor `name` stands for: the `Destructure` instance in scope for
 * it (match-extractors.ts). There are no name-based built-ins: Some/None,
 * Left/Right, Cons/Nil and Valid/Invalid are instances shipped by
 * @typesugar/fp next to the types, and any other type brings its own.
 */
function extractorFor(name: ts.Identifier): ExtractorDef | undefined {
  return extractorContext ? resolveExtractor(extractorContext, name) : undefined;
}

/** Built-ins a type-constructor pattern tests without `instanceof`. */
const NON_INSTANCEOF_CONSTRUCTORS = new Set([
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "Symbol",
  "Function",
  "Object",
  "Array",
]);

/**
 * What the callee of a call pattern `Name(...)` is, through the checker (the
 * symbol, alias-resolved), not by name: `"constructor"` (a class, or a value
 * with construct signatures such as `Date`; the built-ins tested with
 * `typeof` count), `"value"` (in scope, but not a constructor: an ordinary
 * function), `"missing"` (not in scope), or `"unknown"` when it can't be
 * asked (no expansion context, a synthetic node, or the checker threw, which
 * is reported as a warning).
 *
 * @internal shared with match-switch.ts
 */
export function calleeKind(callee: ts.Identifier): "constructor" | "value" | "missing" | "unknown" {
  const name = callee.text;
  if (NON_INSTANCEOF_CONSTRUCTORS.has(name)) return "constructor";
  const ctx = extractorContext;
  if (!ctx || isSyntheticNode(callee)) return "unknown";
  const checker = ctx.typeChecker;
  try {
    let sym = checker.getSymbolAtLocation(callee);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    if (!sym) return "missing";
    if (sym.flags & ts.SymbolFlags.Class) return "constructor";
    const valueType =
      sym.flags & ts.SymbolFlags.Value ? checker.getTypeOfSymbolAtLocation(sym, callee) : undefined;
    if (valueType && valueType.getConstructSignatures().length > 0) return "constructor";
    return "value";
  } catch (e) {
    // Degrade to the type test, visibly (CLAUDE.md).
    ctx.reportWarning(
      callee,
      `match: could not check that ${name} is a class (${e instanceof Error ? e.message : String(e)}); ` +
        `${name}(...) is compiled to \`instanceof ${name}\`.`
    );
    return "unknown";
  }
}

/**
 * Why `Name(...)`, which has no `Destructure` instance, can't be a
 * type-constructor pattern, or undefined when it can. That pattern is a type
 * test, `value instanceof Name`, binding the whole value to its one argument:
 * a second argument would be silently dropped (and whatever it names left
 * unbound, or captured from an outer scope), and a `Name` that is not a class
 * makes the `instanceof` throw or test nothing. Whether it is a class is
 * decided through the checker (the symbol, alias-resolved: a class, or a
 * value with construct signatures such as `Date`), not by name.
 */
function typeConstructorProblem(pattern: ts.CallExpression): string | undefined {
  const callee = pattern.expression as ts.Identifier;
  const name = callee.text;
  // Already an error: don't add a second one.
  if (extractorContext && extractorErrorReported(extractorContext, callee)) return undefined;
  const noInstance =
    `no Destructure instance for ${name} is in scope, so ${name}(...) is a type test ` +
    `(\`value instanceof ${name}\`) that binds the whole value to one name`;
  // How to give `name` an instance: @derive(Destructure) takes an interface,
  // object type or union, not a class (whose instance is written by hand).
  const giveInstance =
    `a Destructure instance (@derive(Destructure) on an interface or type alias, or ` +
    `/** @impl Destructure<typeof ${name}, ...> */ written by hand for a class, with ` +
    `Destructure imported from "@typesugar/std")`;
  if (pattern.arguments.length > 1) {
    return (
      `${name}(...) has ${pattern.arguments.length} arguments, but ${noInstance}. ` +
      `Bind the whole value, ${name}(v), and read its fields; or give ${name} ${giveInstance} ` +
      `to bind them in the pattern.`
    );
  }
  const kind = calleeKind(callee);
  if (kind === "constructor" || kind === "unknown") return undefined;
  return kind === "value"
    ? `${name} is not a class, and ${noInstance}, which needs a class (or a built-in ` +
        `constructor such as Date). Give ${name} ${giveInstance} to match its fields.`
    : `${name} is not in scope: ${name}(...) needs a class, or a Destructure instance for ${name}.`;
}

/**
 * Walk from the outermost chain CallExpression inward to collect all links.
 * Returns links in source order (left-to-right).
 */
/**
 * A fluent-chain link (`<call>.case(...)`): a call whose callee is a property
 * of another call. The root `match(x)` is not one, and neither is
 * `std.match(x)`, whose callee is a property of a namespace import.
 */
function isChainLinkCall(call: ts.CallExpression): boolean {
  return (
    ts.isPropertyAccessExpression(call.expression) &&
    ts.isCallExpression(skipChainParens(call.expression.expression))
  );
}

function skipChainParens(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

function parseChain(outermost: ts.CallExpression): { root: ts.CallExpression; links: ChainLink[] } {
  const links: ChainLink[] = [];
  let current: ts.Expression = outermost;

  while (ts.isCallExpression(current) && isChainLinkCall(current)) {
    const call = current;
    const propAccess = call.expression as ts.PropertyAccessExpression;
    links.push({
      method: propAccess.name.text,
      args: call.arguments,
      node: call,
    });
    current = skipChainParens(propAccess.expression);
  }

  if (!ts.isCallExpression(current)) {
    throw new Error("Fluent match chain does not root in a call expression");
  }

  links.reverse();
  return { root: current, links };
}

/**
 * `result`, in parentheses when a comment before it ends on another line. That
 * comment is printed too, and `return` alone on its line gives undefined.
 */
function startingOnItsLine(ctx: MacroContext, result: ts.Expression): ts.Expression {
  if (isSyntheticNode(result)) return result;
  const lead = ctx.sourceFile.text.slice(result.pos, result.getStart(ctx.sourceFile));
  return lead.trim() && lead.includes("\n")
    ? ctx.factory.createParenthesizedExpression(result)
    : result;
}

/**
 * Parse chain links into structured case arms and an optional else clause.
 *
 * Grammar:
 *   chain := match(scrutinee)
 *            (.case(pattern) [.or(alt)]* [.as(binding)] [.if(guard)] .then(result))*
 *            [.else(default)]
 */
function parseArms(
  ctx: MacroContext,
  links: ChainLink[]
): { arms: CaseArm[]; elseResult?: ts.Expression } {
  const arms: CaseArm[] = [];
  let currentPattern: ts.Expression | undefined;
  let currentAlternatives: ts.Expression[] = [];
  let currentGuard: ts.Expression | undefined;
  let currentAsPattern: ts.Expression | undefined;
  let elseResult: ts.Expression | undefined;

  for (const link of links) {
    switch (link.method) {
      case "case":
        if (link.args.length < 1) {
          ctx.reportError(link.node, "match: .case() requires a pattern argument");
          break;
        }
        currentPattern = link.args[0];
        currentAlternatives = [];
        currentGuard = undefined;
        currentAsPattern = undefined;
        break;

      case "or":
        if (currentPattern === undefined) {
          ctx.reportError(link.node, "match: .or() must follow .case()");
          break;
        }
        if (link.args.length < 1) {
          ctx.reportError(link.node, "match: .or() requires a pattern argument");
          break;
        }
        currentAlternatives.push(link.args[0]);
        break;

      case "as":
        if (currentPattern === undefined) {
          ctx.reportError(link.node, "match: .as() must follow .case()");
          break;
        }
        if (link.args.length < 1) {
          ctx.reportError(link.node, "match: .as() requires a binding argument");
          break;
        }
        currentAsPattern = link.args[0];
        break;

      case "if":
        if (currentPattern === undefined) {
          ctx.reportError(link.node, "match: .if() must follow .case()");
          break;
        }
        if (link.args.length < 1) {
          ctx.reportError(link.node, "match: .if() requires a guard expression");
          break;
        }
        currentGuard = link.args[0];
        break;

      case "then":
        if (link.args.length < 1) {
          ctx.reportError(link.node, "match: .then() requires a result expression");
          break;
        }
        if (currentPattern === undefined) {
          ctx.reportError(link.node, "match: .then() without preceding .case()");
          break;
        }
        arms.push({
          pattern: currentPattern,
          alternatives: currentAlternatives,
          guard: currentGuard,
          result: startingOnItsLine(ctx, link.args[0]),
          asPattern: currentAsPattern,
        });
        currentPattern = undefined;
        currentAlternatives = [];
        currentGuard = undefined;
        currentAsPattern = undefined;
        break;

      case "else":
        if (link.args.length < 1) {
          ctx.reportError(link.node, "match: .else() requires a default expression");
          break;
        }
        elseResult = startingOnItsLine(ctx, link.args[0]);
        break;

      default:
        ctx.reportError(link.node, `match: unknown chain method '.${link.method}()'`);
    }
  }

  return { arms, elseResult };
}

// ============================================================================
// Pattern Analysis
// ============================================================================

/** `NaN` never equals itself — literal checks on it must use `Number.isNaN`. */
/** @internal shared with match-switch.ts */
export function isNaNLiteral(node: ts.Expression): boolean {
  return ts.isIdentifier(node) && node.text === "NaN";
}

/**
 * The runtime test for a literal pattern: `accessor === lit`, or
 * `Number.isNaN(accessor)` for `NaN`.
 */
/** @internal shared with match-switch.ts */
export function literalCheck(
  f: ts.NodeFactory,
  accessor: ts.Expression,
  lit: ts.Expression
): ts.Expression {
  if (isNaNLiteral(lit)) {
    return f.createCallExpression(
      f.createPropertyAccessExpression(f.createIdentifier("Number"), "isNaN"),
      undefined,
      [accessor]
    );
  }
  return f.createBinaryExpression(accessor, ts.SyntaxKind.EqualsEqualsEqualsToken, lit);
}

/** Does a pattern bind any names (so it can't appear inside an `.or()`)? */
function patternHasBindings(p: PatternInfo): boolean {
  switch (p.kind) {
    case "variable":
      return true;
    case "array":
      return p.elements.some((e) => patternHasBindings(e.pattern));
    case "object":
      return p.properties.some((pr) => patternHasBindings(pr.pattern));
    case "type-constructor":
      return patternHasBindings(p.binding);
    case "extractor":
      return p.bindings.some(patternHasBindings);
    default:
      return false;
  }
}

/** Is `p`, or a pattern inside it, a hand-written extractor, whose test may need a variable? */
function hasCustomExtractor(p: PatternInfo): boolean {
  switch (p.kind) {
    case "array":
      return p.elements.some((e) => hasCustomExtractor(e.pattern));
    case "object":
      return p.properties.some((pr) => hasCustomExtractor(pr.pattern));
    case "type-constructor":
      return hasCustomExtractor(p.binding);
    case "extractor":
      return p.def.kind === "custom" || p.bindings.some(hasCustomExtractor);
    default:
      return false;
  }
}

/**
 * The parts of an `.as()` pattern that do more than name something. The arm's
 * pattern has matched by then, so nothing tests them.
 */
function notOnlyNames(node: ts.Expression): ts.Expression[] {
  const p = analyzePattern(node);
  if (p.kind === "wildcard" || p.kind === "variable" || p.kind === "unsupported") return [];
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.flatMap((e) =>
      ts.isOmittedExpression(e) ? [] : notOnlyNames(ts.isSpreadElement(e) ? e.expression : e)
    );
  }
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.flatMap((e) =>
      ts.isPropertyAssignment(e) ? notOnlyNames(e.initializer) : []
    );
  }
  return [node];
}

/** The unsupported sub-patterns of `p` (`p` itself too unless `top`). */
function nestedUnsupportedPatterns(
  p: PatternInfo,
  top = false
): Array<PatternInfo & { kind: "unsupported" }> {
  switch (p.kind) {
    case "unsupported":
      return top ? [] : [p];
    case "array":
      return p.elements.flatMap((e) => nestedUnsupportedPatterns(e.pattern));
    case "object":
      return p.properties.flatMap((pr) => nestedUnsupportedPatterns(pr.pattern));
    case "type-constructor":
      return nestedUnsupportedPatterns(p.binding);
    case "extractor":
      return p.bindings.flatMap((b) => nestedUnsupportedPatterns(b));
    default:
      return [];
  }
}

/** @internal shared with match-switch.ts */
export function analyzePattern(pattern: ts.Expression): PatternInfo {
  // Literals
  if (ts.isNumericLiteral(pattern)) {
    return { kind: "literal", node: pattern };
  }
  if (ts.isStringLiteralLike(pattern)) {
    return { kind: "literal", node: pattern };
  }
  if (pattern.kind === ts.SyntaxKind.TrueKeyword || pattern.kind === ts.SyntaxKind.FalseKeyword) {
    return { kind: "literal", node: pattern };
  }
  if (pattern.kind === ts.SyntaxKind.NullKeyword) {
    return { kind: "literal", node: pattern };
  }
  if (
    ts.isPrefixUnaryExpression(pattern) &&
    (ts.isNumericLiteral(pattern.operand) ||
      (ts.isIdentifier(pattern.operand) && pattern.operand.text === "Infinity"))
  ) {
    return { kind: "literal", node: pattern };
  }

  // Identifiers: wildcard, undefined/NaN/Infinity literals, zero-arg extractors, variable binding
  if (ts.isIdentifier(pattern)) {
    if (pattern.text === "_") {
      return { kind: "wildcard" };
    }
    // Global value identifiers are literals, never bindings — `.case(NaN)`
    // must not become `const NaN = _v` (deep review #16).
    if (pattern.text === "undefined" || pattern.text === "NaN" || pattern.text === "Infinity") {
      return { kind: "literal", node: pattern };
    }
    const zeroArgDef = extractorFor(pattern);
    if (zeroArgDef && zeroArgDef.zeroArg) {
      return { kind: "extractor", extractorName: pattern.text, bindings: [], def: zeroArgDef };
    }
    return { kind: "variable", name: pattern.text };
  }

  // Array patterns: [a, b], [head, ...tail], []
  if (ts.isArrayLiteralExpression(pattern)) {
    const elements: ArrayElementPattern[] = [];
    let hasRest = false;

    for (const elem of pattern.elements) {
      if (ts.isOmittedExpression(elem)) {
        elements.push({ pattern: { kind: "wildcard" }, isRest: false });
      } else if (ts.isSpreadElement(elem)) {
        if (hasRest) {
          return {
            kind: "unsupported",
            node: pattern,
            reason: "an array pattern has one rest element (`[first, ...middle, last]`)",
          };
        }
        hasRest = true;
        const rest = analyzePattern(elem.expression);
        elements.push({
          pattern:
            patternCoversAll(rest) || rest.kind === "array" || rest.kind === "unsupported"
              ? rest
              : {
                  kind: "unsupported",
                  node: elem,
                  reason: "the rest of an array pattern must be a name, _ or an array pattern",
                },
          isRest: true,
        });
      } else {
        elements.push({
          pattern: analyzePattern(elem),
          isRest: false,
        });
      }
    }

    return { kind: "array", elements, hasRest };
  }

  // Object patterns: { a, b }, { name: n }, { kind: "circle", radius: r }
  if (ts.isObjectLiteralExpression(pattern)) {
    const properties: ObjectPropertyPattern[] = [];
    let hasRest = false;

    for (const prop of pattern.properties) {
      if (ts.isSpreadAssignment(prop)) {
        if (hasRest || !ts.isIdentifier(prop.expression)) {
          return {
            kind: "unsupported",
            node: pattern,
            reason: "the rest of an object pattern must be one name (`...name`)",
          };
        }
        hasRest = true;
        const name = prop.expression.text;
        properties.push({
          key: name,
          pattern: { kind: "variable", name },
          isRest: true,
        });
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        // { name } → binding to 'name'
        properties.push({
          key: prop.name.text,
          pattern: { kind: "variable", name: prop.name.text },
          isRest: false,
        });
      } else if (ts.isPropertyAssignment(prop)) {
        const keyName = ts.isIdentifier(prop.name)
          ? prop.name.text
          : ts.isStringLiteral(prop.name)
            ? prop.name.text
            : undefined;

        if (keyName === undefined) {
          return {
            kind: "unsupported",
            node: pattern,
            reason: "computed property keys are not supported in object patterns",
          };
        }

        // Recursively analyze the value — could be literal, identifier, nested object/array
        const valuePat = analyzePattern(prop.initializer);
        properties.push({
          key: keyName,
          pattern: valuePat,
          isRest: false,
        });
      }
    }

    return { kind: "object", properties, hasRest };
  }

  // CallExpression: Type constructors or extractor patterns
  if (ts.isCallExpression(pattern) && ts.isIdentifier(pattern.expression)) {
    const name = pattern.expression.text;

    // Check extractor registries before falling back to type-constructor
    const knownDef = extractorFor(pattern.expression);

    // Zero-arg extractors (e.g. None, Nil) should not be called with arguments
    if (knownDef && knownDef.zeroArg && pattern.arguments.length > 0) {
      return {
        kind: "unsupported",
        node: pattern,
        reason: `${name} is a zero-arg extractor and cannot be called with arguments`,
      };
    }

    if (knownDef && !knownDef.zeroArg) {
      const bindings =
        pattern.arguments.length > 0 ? Array.from(pattern.arguments).map(analyzePattern) : [];
      const extracted = knownDef.payloadFields ?? knownDef.productFields;
      if (extracted && bindings.length > extracted.length) {
        return {
          kind: "unsupported",
          node: pattern,
          reason: `${name}(...) binds ${bindings.length} values, but its extractor yields ${extracted.length}`,
        };
      }
      return { kind: "extractor", extractorName: name, bindings, def: knownDef };
    }

    // Fall through to type-constructor for String, Date, etc.
    const problem = typeConstructorProblem(pattern);
    if (problem) return { kind: "unsupported", node: pattern, reason: problem };
    const binding =
      pattern.arguments.length >= 1
        ? analyzePattern(pattern.arguments[0])
        : ({ kind: "wildcard" } as const);
    return { kind: "type-constructor", constructorName: name, binding };
  }

  // Regex patterns: /regex/
  if (pattern.kind === ts.SyntaxKind.RegularExpressionLiteral) {
    return { kind: "regex", node: pattern };
  }

  // Constants: `K.A` (an enum member), `Mode.Fast` on an `as const` object.
  const constant = constantPattern(pattern);
  if (constant) return constant;

  return { kind: "unsupported", node: pattern };
}

/**
 * A qualified name (`K.A`, `ns.K.A`) whose type is a single literal value is
 * a constant pattern: an equality test against it, with that value's key for
 * exhaustiveness. Decided by the checker, not by the names: the type of the
 * expression must be one string/number/boolean literal (an enum member's
 * type is one). Undefined (an unsupported pattern) for anything else, or
 * when no checker can be asked (a synthetic node, no expansion context).
 */
function constantPattern(pattern: ts.Expression): PatternInfo | undefined {
  if (!ts.isPropertyAccessExpression(pattern) || !isQualifiedName(pattern)) return undefined;
  const ctx = extractorContext;
  if (!ctx || isSyntheticNode(pattern)) return undefined;
  let key: string | undefined;
  try {
    key = getLiteralValueFromType(ctx.typeChecker.getTypeAtLocation(pattern));
  } catch (e) {
    ctx.reportWarning(
      pattern,
      `match: could not read the type of constant pattern '${pattern.getText()}' ` +
        `(${e instanceof Error ? e.message : String(e)}); it is treated as unsupported.`
    );
    return undefined;
  }
  return key === undefined ? undefined : { kind: "literal", node: pattern, key };
}

/** `a.b`, `a.b.c`: property accesses on an identifier, no calls or `?.`. */
function isQualifiedName(e: ts.Expression): boolean {
  if (ts.isIdentifier(e)) return true;
  return ts.isPropertyAccessExpression(e) && !e.questionDotToken && isQualifiedName(e.expression);
}

// ============================================================================
// Wave 5: Type Analysis
// ============================================================================

export interface ScrutineeAnalysis {
  kind: "literal-union" | "boolean" | "discriminated-union" | "non-enumerable" | "unknown";
  literalMembers?: Set<string>;
  discriminantField?: string;
  variantValues?: Set<string>;
  /**
   * `"null"` / `"undefined"` keys for nullish members of a discriminated union
   * (`Shape | null`). For literal unions they are folded into `literalMembers`.
   */
  nullishMembers?: Set<string>;
}

/** @internal shared with match-switch.ts */
export function getLiteralValueFromType(type: ts.Type): string | undefined {
  if (type.isStringLiteral()) return JSON.stringify(type.value);
  if (type.isNumberLiteral()) return String(type.value);
  if (type.flags & ts.TypeFlags.BooleanLiteral) {
    return (type as { intrinsicName?: string }).intrinsicName;
  }
  return undefined;
}

/** @internal shared with match-switch.ts */
export function nullishKeyOfType(type: ts.Type): string | undefined {
  if (type.flags & ts.TypeFlags.Null) return "null";
  if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return "undefined";
  return undefined;
}

/**
 * @param narrowedFromUnion - The scrutinee is a variable or property whose
 *   DECLARED type is a discriminated union, narrowed here (by assignment or
 *   control flow) to fewer variants. Only then is a single object type (or
 *   one object type plus null/undefined) a one-variant discriminated union:
 *   `const c: Shape = { kind: "circle", ... }` is the circle variant. A plain
 *   object type with a literal-typed field (`interface Cfg { version: 1 }`)
 *   is not a variant of anything and stays non-enumerable.
 */
export function analyzeScrutineeType(
  checker: ts.TypeChecker,
  type: ts.Type,
  narrowedFromUnion = false
): ScrutineeAnalysis {
  if (type.flags & ts.TypeFlags.Boolean) {
    return { kind: "boolean", literalMembers: new Set(["true", "false"]) };
  }

  if (type.isUnion()) {
    // Nullish members (`| null`, `| undefined`) are enumerable values too —
    // split them off so `"a" | "b" | undefined` stays a literal union and
    // `Shape | null` stays a discriminated union (deep review #13).
    const nullish = new Set<string>();
    const members: ts.Type[] = [];
    for (const t of type.types) {
      const nk = nullishKeyOfType(t);
      if (nk) nullish.add(nk);
      else members.push(t);
    }

    const allBoolLiterals =
      members.every((t) => t.flags & ts.TypeFlags.BooleanLiteral) && members.length === 2;
    if (allBoolLiterals && nullish.size === 0) {
      return { kind: "boolean", literalMembers: new Set(["true", "false"]) };
    }

    const allLiterals = members.every((t) => getLiteralValueFromType(t) !== undefined);
    if (allLiterals) {
      const litMembers = new Set<string>();
      for (const t of members) {
        const v = getLiteralValueFromType(t);
        if (v !== undefined) litMembers.add(v);
      }
      for (const nk of nullish) litMembers.add(nk);
      return { kind: "literal-union", literalMembers: litMembers };
    }

    // One object member (`Circle | null`) is a one-variant discriminated
    // union only when narrowed from a declared one (see narrowedFromUnion).
    const disc =
      members.length >= 2 || (members.length === 1 && narrowedFromUnion)
        ? findDiscriminant(checker, members)
        : undefined;
    if (disc) {
      return {
        kind: "discriminated-union",
        discriminantField: disc.field,
        variantValues: disc.values,
        nullishMembers: nullish.size > 0 ? nullish : undefined,
      };
    }

    return { kind: "non-enumerable" };
  }

  const litVal = getLiteralValueFromType(type);
  if (litVal !== undefined) {
    return { kind: "literal-union", literalMembers: new Set([litVal]) };
  }

  if (type.flags & (ts.TypeFlags.String | ts.TypeFlags.Number | ts.TypeFlags.BigInt)) {
    return { kind: "non-enumerable" };
  }

  // A single object type narrowed from a declared discriminated union is a
  // one-variant discriminated union: `const c: Shape = { kind: "circle", ... }`
  // narrows `c` to the circle variant, which an arm `{ kind: "circle", radius }`
  // covers completely (it was "not enumerable", TS9226).
  if (narrowedFromUnion && type.flags & ts.TypeFlags.Object) {
    const disc = findDiscriminant(checker, [type]);
    if (disc) {
      return {
        kind: "discriminated-union",
        discriminantField: disc.field,
        variantValues: disc.values,
      };
    }
  }

  if (type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
    return { kind: "non-enumerable" };
  }

  return { kind: "unknown" };
}

function findDiscriminant(
  checker: ts.TypeChecker,
  memberTypes: ts.Type[]
): { field: string; values: Set<string> } | undefined {
  if (!memberTypes.every((t) => t.flags & ts.TypeFlags.Object || t.isIntersection())) {
    return undefined;
  }

  const firstProps = checker.getPropertiesOfType(memberTypes[0]);

  for (const prop of firstProps) {
    const propName = prop.getName();
    let allHaveLiteral = true;
    const values = new Set<string>();

    for (const memberType of memberTypes) {
      const memberProp = checker.getPropertyOfType(memberType, propName);
      if (!memberProp) {
        allHaveLiteral = false;
        break;
      }

      const propType = checker.getTypeOfSymbol(memberProp);
      const litVal = getLiteralValueFromType(propType);
      if (litVal === undefined) {
        allHaveLiteral = false;
        break;
      }
      values.add(litVal);
    }

    if (allHaveLiteral && values.size === memberTypes.length) {
      return { field: propName, values };
    }
  }

  return undefined;
}

/**
 * Type of the scrutinee, or undefined when the checker can't (or mustn't) be
 * asked. A macro-generated scrutinee is skipped before calling the checker
 * (CLAUDE.md: synthetic nodes are outside the checker's contract); a checker
 * that throws on real source is reported ONCE per scrutinee as a warning, so
 * the user sees that exhaustiveness/optimizations were skipped (deep review
 * #32) instead of the analysis silently disappearing.
 */
const scrutineeTypeCache = nodeCache<{ type?: ts.Type }>();

/** @internal shared with match-switch.ts */
export function getScrutineeType(ctx: MacroContext, scrutinee: ts.Expression): ts.Type | undefined {
  const cached = scrutineeTypeCache.get(ctx.program, scrutinee);
  if (cached) return cached.type;
  let type: ts.Type | undefined;
  if (!isSyntheticNode(scrutinee)) {
    try {
      type = ctx.getTypeOf(scrutinee);
    } catch (e) {
      ctx.reportWarning(
        scrutinee,
        `match: could not determine the scrutinee's type (${e instanceof Error ? e.message : String(e)}); ` +
          `exhaustiveness checking and type-driven optimizations were skipped for this match.`
      );
    }
  }
  scrutineeTypeCache.set(ctx.program, scrutinee, { type });
  return type;
}

/**
 * Whether `scrutinee` names a variable, parameter or property whose DECLARED
 * type (read from its symbol, so narrowing doesn't apply) is a discriminated
 * union of two or more object types, and its type here is narrower. Decided
 * through the checker (the declared type's members and their literal-typed
 * fields), not by names. `isTagged` says which unions count as discriminated.
 */
function isNarrowedFromUnion(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  type: ts.Type,
  isTagged = (objects: ts.Type[]) => findDiscriminant(ctx.typeChecker, objects) !== undefined
): boolean {
  const checker = ctx.typeChecker;
  try {
    const declaredType = declaredTypeOfScrutinee(ctx, scrutinee);
    if (!declaredType) return false;
    const declared = checker.getNonNullableType(declaredType);
    if (declared === checker.getNonNullableType(type) || !declared.isUnion()) return false;
    const objects = declared.types.filter((t) => (t.flags & ts.TypeFlags.Object) !== 0);
    return objects.length >= 2 && isTagged(objects);
  } catch (e) {
    ctx.reportWarning(
      scrutinee,
      `match: could not read the scrutinee's declared type (${e instanceof Error ? e.message : String(e)}); ` +
        `it is checked as its narrowed type, without the one-variant rule.`
    );
    return false;
  }
}

/**
 * The DECLARED type of a scrutinee that names a variable, parameter or
 * property: read from its symbol (aliases followed), so narrowing doesn't
 * apply. Undefined for any other expression, or a synthetic one (the checker
 * isn't asked about those). Checker failures propagate to the caller, which
 * reports them.
 */
function declaredTypeOfScrutinee(ctx: MacroContext, scrutinee: ts.Expression): ts.Type | undefined {
  let e = scrutinee;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const named = ts.isIdentifier(e) ? e : ts.isPropertyAccessExpression(e) ? e.name : undefined;
  if (!named || isSyntheticNode(named)) return undefined;
  const checker = ctx.typeChecker;
  let sym = checker.getSymbolAtLocation(named);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  if (!sym || !(sym.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.Property))) return undefined;
  return checker.getTypeOfSymbol(sym);
}

/**
 * How the generated code reads the scrutinee.
 *
 * - `members`: the non-nullish members of the type the read has, for the
 *   discriminant switch's field tests.
 * - `assertion`: a fresh type node to assert the read to (`x as Shape`), or
 *   undefined to read the scrutinee as it is.
 */
interface ScrutineeReading {
  members?: readonly ts.Type[];
  assertion?: () => ts.TypeNode | undefined;
}

const scrutineeReadingCache = nodeCache<ScrutineeReading>();

function isObjectLike(t: ts.Type): boolean {
  return (t.flags & ts.TypeFlags.Object) !== 0 || t.isIntersection();
}

function isLiteralLike(t: ts.Type): boolean {
  return getLiteralValueFromType(t) !== undefined || (t.flags & ts.TypeFlags.EnumLiteral) !== 0;
}

/**
 * The type the generated code should read the scrutinee at.
 *
 * The expansion reads the scrutinee from a const (`const _s = s;`), which
 * has the type TypeScript has NARROWED `s` to here. A match is written
 * against the declared type, though: `const circle: Shape = { kind: "circle",
 * ... }` narrows `circle` to the circle variant, and the expansion's `case
 * "square":` was then unreachable to TypeScript (TS2678), and `"side" in
 * _circle` narrowed `side` to `unknown` (TS18046): errors in valid code once
 * the expansion is type-checked (as `typesugar check` does a match chain's).
 *
 * So the read is asserted back to the declared type when the narrowing took
 * union members away: `const _circle = circle as Shape;`. Only members of
 * the kind that is left come back (objects for an object, literals for a
 * literal): `s: Shape | string` narrowed to `Shape` by `typeof` is not read
 * as `Shape | string`, and null/undefined the narrowing removed stay
 * removed, so the null guard (decided on the narrowed type) still fits.
 * Decided by type identity (union members compared as types), not by name.
 *
 * The node is the checker's (`typeToTypeNode`), written as this file can
 * name it (core's `typeToPortableTypeNode`); when it can't be, the read
 * stays as it was. The assertion is erased from the JavaScript.
 */
function scrutineeReading(ctx: MacroContext, scrutinee: ts.Expression): ScrutineeReading {
  const cached = scrutineeReadingCache.get(ctx.program, scrutinee);
  if (cached) return cached;
  const reading = computeScrutineeReading(ctx, scrutinee);
  scrutineeReadingCache.set(ctx.program, scrutinee, reading);
  return reading;
}

function computeScrutineeReading(ctx: MacroContext, scrutinee: ts.Expression): ScrutineeReading {
  const narrowed = getScrutineeType(ctx, scrutinee);
  if (!narrowed || narrowed.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return {};
  const narrowedMembers = narrowed.isUnion() ? narrowed.types : [narrowed];
  const nonNullish = (list: readonly ts.Type[]) => list.filter((t) => !nullishKeyOfType(t));
  const asIs: ScrutineeReading = { members: nonNullish(narrowedMembers) };

  const checker = ctx.typeChecker;
  try {
    const declared = declaredTypeOfScrutinee(ctx, scrutinee);
    if (!declared || declared === narrowed || !declared.isUnion()) return asIs;
    const declaredMembers = declared.types;
    // Narrowing filters a union's members; anything else (an intersection
    // from `in`, a subtype from `instanceof`) is read as it is.
    if (!narrowedMembers.every((t) => declaredMembers.includes(t))) return asIs;
    const left = nonNullish(narrowedMembers);
    const sameKind =
      left.length === 0
        ? undefined
        : left.every(isObjectLike)
          ? isObjectLike
          : left.every(isLiteralLike)
            ? isLiteralLike
            : undefined;
    if (!sameKind) return asIs;
    const kept = declaredMembers.filter((t) => narrowedMembers.includes(t) || sameKind(t));
    if (kept.length === narrowedMembers.length) return asIs;

    const members = nonNullish(kept);
    const dropped = declaredMembers.filter((t) => !kept.includes(t));
    const enclosing = scrutinee;
    const file = ctx.sourceFile;
    const nodeOf = (t: ts.Type) => typeToPortableTypeNode(ctx.program, checker, file, t, enclosing);
    const build = (): ts.TypeNode | undefined => {
      if (dropped.length === 0) return nodeOf(declared);
      // Only null/undefined dropped: the declared type's own node without
      // them (`Shape | null` → `Shape`), so an alias keeps its name.
      if (dropped.every((t) => nullishKeyOfType(t))) {
        const whole = nodeOf(declared);
        if (whole && ts.isUnionTypeNode(whole)) {
          const rest = whole.types.filter((n) => !isNullishTypeNode(n));
          if (rest.length === 1) return rest[0];
          if (rest.length > 1) return ctx.factory.createUnionTypeNode(rest);
        }
      }
      const nodes = members.map(nodeOf);
      if (nodes.some((n) => n === undefined)) return undefined;
      return nodes.length === 1
        ? nodes[0]
        : ctx.factory.createUnionTypeNode(nodes as ts.TypeNode[]);
    };
    // Expressible at all? Otherwise the read stays as it is.
    if (!build()) return { members };
    return { members, assertion: build };
  } catch (e) {
    ctx.reportWarning(
      scrutinee,
      `match: could not write the scrutinee's declared type (${e instanceof Error ? e.message : String(e)}); ` +
        `the generated code reads it at its narrowed type.`
    );
    return asIs;
  }
}

function isNullishTypeNode(n: ts.TypeNode): boolean {
  if (n.kind === ts.SyntaxKind.UndefinedKeyword) return true;
  return ts.isLiteralTypeNode(n) && n.literal.kind === ts.SyntaxKind.NullKeyword;
}

/**
 * {@link scrutineeReading} for these patterns: as it is when every object
 * pattern has a tag, and fields, of a variant that is left. The variants
 * narrowed out may lack a field (or the tag) that all those left have.
 */
function readingFor(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  patterns: readonly PatternInfo[]
): ScrutineeReading {
  const reading = scrutineeReading(ctx, scrutinee);
  const left = reading.assertion ? variantMembers(ctx, scrutinee) : undefined;
  if (!left?.every(isObjectLike)) return reading;
  const checker = ctx.typeChecker;
  const fits = (p: PatternInfo): boolean => {
    if (patternCoversAll(p)) return true;
    if (p.kind === "literal") return ["null", "undefined"].includes(getPatternLiteralKey(p) ?? "");
    if (p.kind !== "object") return false;
    const fields = p.properties.filter((prop) => !prop.isRest);
    return fields.some((tag) => {
      const key = getPatternLiteralKey(tag.pattern);
      const variants = left.filter((m) => key !== undefined && tagCanBe(checker, m, tag.key, key));
      return (
        variants.length > 0 &&
        fields.every(({ key }) => variants.some((m) => checker.getPropertyOfType(m, key)))
      );
    });
  };
  return patterns.every(fits) ? { members: left } : reading;
}

/** The patterns of `arms`, `.or()` alternatives included. */
const patternsOf = (arms: readonly CaseArm[]): PatternInfo[] =>
  arms.flatMap((arm) => [arm.pattern, ...arm.alternatives].map(analyzePattern));

/**
 * Does an arm test the value for a `null` or `undefined` that its type doesn't
 * show (no strictNullChecks, or `xs[0]`)? Then the type doesn't list every
 * value: the object patterns need their guard, and no arm may drop its test.
 * `Some(x)` with `None` is complete whatever the type says.
 */
function testsHiddenNull(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  arms: readonly CaseArm[]
): boolean {
  const patterns = patternsOf(arms);
  const extractorTests = new Set(patterns.map((p) => p.kind === "extractor" && p.def.test));
  const tested = patterns.flatMap((p) => (p.kind === "literal" && getPatternLiteralKey(p)) || []);
  if (extractorTests.has("null") && !extractorTests.has("not-null")) tested.push("null");
  const nullish = tested.filter((key) => key === "null" || key === "undefined");
  if (nullish.length === 0) return false;
  const type = typesShowNull(ctx.typeChecker) ? getScrutineeType(ctx, scrutinee) : undefined;
  const shown = (type?.isUnion() ? type.types : type ? [type] : []).map(nullishKeyOfType);
  return nullish.some((key) => !shown.includes(key));
}

/** `scrutinee`, asserted to its declared type when `reading` says so. */
function readScrutinee(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  reading: ScrutineeReading
): ts.Expression {
  const node = reading.assertion?.();
  return node ? ctx.factory.createAsExpression(scrutinee, node) : scrutinee;
}

/**
 * The fields a value is sure to have when its discriminant `field` is the
 * literal `key`: those that every member of `members` whose `field` can be
 * `key` requires. Undefined when no member has the tag, or one could have it
 * without its type saying so (its `field` isn't a literal, or it has none).
 */
function fieldsTheTagGuarantees(
  checker: ts.TypeChecker,
  members: readonly ts.Type[],
  field: string,
  key: string
): Set<string> | undefined {
  let present: Set<string> | undefined;
  for (const member of members) {
    if (!isObjectLike(member)) return undefined;
    const prop = checker.getPropertyOfType(member, field);
    if (!prop) return undefined;
    const t = checker.getTypeOfSymbol(prop);
    const values = (t.isUnion() ? t.types : [t]).map(getLiteralValueFromType);
    if (values.some((v) => v === undefined)) return undefined;
    if (!values.includes(key)) continue;
    const required = checker
      .getPropertiesOfType(member)
      .filter((p) => !(p.flags & ts.SymbolFlags.Optional))
      .map((p) => p.getName());
    const others = present;
    present = new Set(others ? required.filter((name) => others.has(name)) : required);
  }
  return present;
}

/** Scrutinee analysis, or undefined for any/unknown/unavailable types. */
/** @internal shared with match-switch.ts */
export function getScrutineeAnalysis(
  ctx: MacroContext,
  scrutinee: ts.Expression
): ScrutineeAnalysis | undefined {
  const type = getScrutineeType(ctx, scrutinee);
  if (!type || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
  try {
    return analyzeScrutineeType(ctx.typeChecker, type, isNarrowedFromUnion(ctx, scrutinee, type));
  } catch (e) {
    ctx.reportWarning(
      scrutinee,
      `match: type analysis of the scrutinee failed (${e instanceof Error ? e.message : String(e)}); ` +
        `exhaustiveness checking and type-driven optimizations were skipped for this match.`
    );
    return undefined;
  }
}

// ============================================================================
// Wave 5: Exhaustiveness Checking
// ============================================================================

/** @internal shared with match-switch.ts */
export function getPatternLiteralKey(pattern: PatternInfo): string | undefined {
  if (pattern.kind !== "literal") return undefined;
  if (pattern.key !== undefined) return pattern.key;
  const node = pattern.node;
  if (ts.isStringLiteralLike(node)) return JSON.stringify(node.text);
  if (ts.isNumericLiteral(node)) return String(Number(node.text));
  if (node.kind === ts.SyntaxKind.TrueKeyword) return "true";
  if (node.kind === ts.SyntaxKind.FalseKeyword) return "false";
  if (node.kind === ts.SyntaxKind.NullKeyword) return "null";
  if (ts.isIdentifier(node)) return node.text; // undefined | NaN | Infinity
  if (ts.isPrefixUnaryExpression(node)) {
    if (ts.isNumericLiteral(node.operand)) return String(-Number(node.operand.text));
    if (ts.isIdentifier(node.operand)) return "-" + node.operand.text;
  }
  return undefined;
}

/** @internal shared with match-switch.ts */
export function patternCoversAll(pattern: PatternInfo): boolean {
  return pattern.kind === "wildcard" || pattern.kind === "variable";
}

/**
 * Literal keys (in `getLiteralValueFromType` form) a pattern covers
 * COMPLETELY, given the scrutinee's enumerable members. Literals cover
 * themselves; an unconstrained `String(s)` / `Number(n)` / `Boolean(b)`
 * covers every member of that primitive kind (deep review #13).
 */
function coveredLiteralKeys(pattern: PatternInfo, members: Set<string>): string[] {
  const key = getPatternLiteralKey(pattern);
  if (key !== undefined) return [key];
  if (pattern.kind === "type-constructor" && patternCoversAll(pattern.binding)) {
    const all = [...members];
    switch (pattern.constructorName) {
      case "String":
        return all.filter((m) => m.startsWith('"'));
      case "Boolean":
        return all.filter((m) => m === "true" || m === "false");
      case "Number":
        return all.filter(
          (m) =>
            !m.startsWith('"') && m !== "true" && m !== "false" && m !== "null" && m !== "undefined"
        );
    }
  }
  return [];
}

/**
 * Discriminant value a pattern covers COMPLETELY for a discriminated union:
 * `{ kind: "a" }` (other props only bind), `Some(x)`, or a nullish literal.
 * `{ kind: "a", extra: 1 }` covers nothing — it only matches part of "a".
 *
 * An object pattern's other properties are tests too: the generated code
 * checks `"extra" in _v` for each one the variant doesn't require
 * (buildCondition; the discriminant switch drops the test only for a field
 * the variant requires). So `{ kind: "b", extra }`, with `extra` optional in
 * the `b` variant, matches only the `b` values that have it, and covers
 * nothing: `requiredFields(key)` (the fields the variant with that tag
 * requires, read from the scrutinee's type) decides, and the optional ones
 * it binds are reported in `optionalBound` for the diagnostic.
 */
function coveredVariantKey(
  pattern: PatternInfo,
  discriminantField: string,
  requiredFields?: (key: string) => ReadonlySet<string> | undefined,
  optionalBound?: Map<string, Set<string>>
): string | undefined {
  if (pattern.kind === "object") {
    let key: string | undefined;
    const tested: string[] = [];
    for (const prop of pattern.properties) {
      if (prop.isRest) continue;
      if (prop.key === discriminantField && prop.pattern.kind === "literal") {
        key = getPatternLiteralKey(prop.pattern);
      } else if (!patternCoversAll(prop.pattern)) {
        return undefined;
      } else {
        tested.push(prop.key);
      }
    }
    if (key === undefined || !requiredFields || tested.length === 0) return key;
    // Unknown (the checker couldn't say): judged by the pattern alone, as before.
    const required = requiredFields(key);
    const optional = required ? tested.filter((k) => !required.has(k)) : [];
    if (optional.length === 0) return key;
    const names = optionalBound?.get(key) ?? new Set<string>();
    for (const k of optional) names.add(k);
    optionalBound?.set(key, names);
    return undefined;
  }
  if (pattern.kind === "extractor" && pattern.def.kind === "sum-variant") {
    // fp's `None`/`Nil` are `null`: they cover the null member.
    if (pattern.def.test === "null") return "null";
    if (pattern.def.discriminantField !== discriminantField) return undefined;
    if (!pattern.bindings.every(patternCoversAll)) return undefined;
    const discValue = pattern.def.discriminantValue;
    if (discValue === undefined) return undefined;
    return typeof discValue === "boolean" ? String(discValue) : JSON.stringify(discValue);
  }
  if (pattern.kind === "literal") {
    const key = getPatternLiteralKey(pattern);
    if (key === "null" || key === "undefined") return key;
  }
  return undefined;
}

function checkExhaustiveness(
  ctx: MacroContext,
  chainExpr: ts.CallExpression,
  scrutinee: ts.Expression,
  arms: CaseArm[],
  hasElse: boolean
): void {
  if (hasElse) return;
  const patterns = arms
    .filter((arm) => !arm.guard)
    .flatMap((arm) => [arm.pattern, ...arm.alternatives].map(analyzePattern));
  const coverage = findMissingCases(ctx, scrutinee, patterns);
  const fix = missingChainArmsFix(chainExpr, coverage);
  reportMissingCases(ctx, chainExpr, coverage, ".else() / _", fix);
}

/**
 * What a set of unguarded patterns leaves uncovered of the scrutinee's type.
 * `complete` also when the type can't be analysed (any/unknown/unavailable),
 * which the callers treat as "nothing to report".
 * @internal shared with the `match:` switch (match-switch.ts)
 */
export type MatchCoverage =
  /** `unanalysed`: the type couldn't be analysed, so nothing is reported — and nothing proven. */
  | { kind: "complete"; unanalysed?: true }
  | {
      kind: "missing";
      what: "cases" | "variants";
      missing: string;
      /** The missing literals or tags, in `getPatternLiteralKey` form. */
      keys: string[];
      /** The discriminant the tags are values of (variants only). */
      field?: string;
    }
  | { kind: "not-enumerable" };

/** @internal shared with the `match:` switch (match-switch.ts) */
export function findMissingCases(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  patterns: readonly PatternInfo[],
  /**
   * Count object patterns below the top level (`Err({ kind: "a" })`,
   * `{ kind: "slot", value: Some(v) }`, F19). On for TS9226; off when the
   * answer decides which arm may drop its test (findCoveringArmIndex): those
   * arms' tests are `&&` chains that don't narrow the scrutinee, so an
   * untested arm after them wouldn't type-check (strictOutput).
   */
  nestedObjects = true
): MatchCoverage {
  if (patterns.some(patternCoversAll)) return { kind: "complete" };
  // A product extractor (`@destructure always -> x, y`) whose bindings bind
  // everything matches every value.
  if (
    patterns.some(
      (p) => p.kind === "extractor" && p.def.test === "always" && p.bindings.every(patternCoversAll)
    )
  ) {
    return { kind: "complete" };
  }

  // Untagged extractor tests (fp's Option/List/Either/Validated): `not-null`
  // + `null` cover everything; `has k` tests (and `field = value` ones whose
  // payloads are matched further) cover the scrutinee's union member by
  // member, nested payload patterns included (patternsCoverType).
  const fpCovered = new Set<string>();
  for (const p of patterns) {
    if (p.kind !== "extractor" || typeof p.def.test !== "string") continue;
    if (p.bindings.every(patternCoversAll)) fpCovered.add(p.def.test);
  }
  if (fpCovered.has("not-null") && fpCovered.has("null")) return { kind: "complete" };
  if (
    patterns.some(
      (p) =>
        p.kind === "extractor" &&
        (typeof p.def.test === "object" ||
          (p.def.discriminantField !== undefined && !p.bindings.every(patternCoversAll)))
    ) &&
    coveredByExtractorTests(ctx, scrutinee, patterns, nestedObjects)
  ) {
    return { kind: "complete" };
  }

  if (arrayPatternsCoverType(ctx, scrutinee, patterns)) return { kind: "complete" };

  const analysis = getScrutineeAnalysis(ctx, scrutinee);
  if (!analysis) return { kind: "complete", unanalysed: true };

  switch (analysis.kind) {
    case "literal-union":
    case "boolean": {
      if (!analysis.literalMembers) return { kind: "complete", unanalysed: true };
      const covered = new Set<string>();
      for (const p of patterns) {
        for (const k of coveredLiteralKeys(p, analysis.literalMembers)) covered.add(k);
      }
      const missing = [...analysis.literalMembers].filter((m) => !covered.has(m));
      return missing.length > 0
        ? { kind: "missing", what: "cases", missing: missing.join(", "), keys: missing }
        : { kind: "complete" };
    }

    case "discriminated-union": {
      if (!analysis.variantValues || !analysis.discriminantField) {
        return { kind: "complete", unanalysed: true };
      }
      let { discriminantField: field, variantValues: values } = analysis;
      // The variants may have a second tag, and the arms may test that one.
      const tests = (key: string) =>
        patterns.some((p) => p.kind === "object" && p.properties.some((prop) => prop.key === key));
      if (!tests(field)) {
        const tag = testedTag(ctx.typeChecker, variantMembers(ctx, scrutinee) ?? [], patterns);
        if (tag) ({ field, values } = tag);
      }
      const tags = [...values, ...(analysis.nullishMembers ?? [])];
      return variantCoverage(ctx, scrutinee, patterns, field, tags, nestedObjects);
    }

    case "non-enumerable": {
      // Several object types that no one field tells apart: a variant's tag is
      // itself a union, or two variants share a tag. The patterns can cover
      // them member by member, or tag by tag.
      const type = getScrutineeType(ctx, scrutinee);
      const members = variantMembers(ctx, scrutinee);
      if (!nestedObjects || !type || !members) return { kind: "not-enumerable" };
      const tagOf = (objects: ts.Type[]) => testedTag(ctx.typeChecker, objects, patterns);
      if (
        members.length < 2 &&
        !isNarrowedFromUnion(ctx, scrutinee, type, (objects) => tagOf(objects) !== undefined)
      ) {
        return { kind: "not-enumerable" };
      }
      const all = type.isUnion() ? type.types : [type];
      // A `void` value may be anything, so no list of cases covers it.
      const tag = all.some((t) => t.flags & ts.TypeFlags.Void) ? undefined : tagOf(members);
      if (tag) {
        const nullish = all.flatMap((t) => nullishKeyOfType(t) ?? []);
        const tags = [...tag.values, ...nullish];
        return variantCoverage(ctx, scrutinee, patterns, tag.field, tags, true);
      }
      return coveredByExtractorTests(ctx, scrutinee, patterns, true)
        ? { kind: "complete" }
        : { kind: "not-enumerable" };
    }

    case "unknown":
      return { kind: "complete", unanalysed: true };
  }
}

/**
 * The field the patterns test for a literal, when every value of `members` has
 * one of a known list of literals there: `kind`, for a variant with the tag
 * `"above" | "below"` and one with `"rise" | "fall"`. The field most patterns
 * test, if there are several. The members' types decide, read through the checker.
 */
function testedTag(
  checker: ts.TypeChecker,
  members: readonly ts.Type[],
  patterns: readonly PatternInfo[]
): { field: string; values: Set<string> } | undefined {
  if (members.length === 0 || !members.every((m) => alwaysPlainObject(checker, m))) {
    return undefined;
  }
  const uses = new Map<string, number>();
  for (const p of patterns) {
    if (p.kind !== "object") continue;
    for (const prop of p.properties) {
      if (prop.isRest || prop.pattern.kind !== "literal") continue;
      uses.set(prop.key, (uses.get(prop.key) ?? 0) + 1);
    }
  }
  const byUse = [...uses.keys()].sort((a, b) => uses.get(b)! - uses.get(a)!);
  for (const field of byUse) {
    const values = members.flatMap((member): (string | undefined)[] => {
      const prop = checker.getPropertyOfType(member, field);
      if (!prop || prop.flags & ts.SymbolFlags.Optional) return [undefined];
      const t = checker.getTypeOfSymbol(prop);
      return (t.isUnion() ? t.types : [t]).map(getLiteralValueFromType);
    });
    const known = values.filter((v) => v !== undefined);
    if (known.length === values.length) return { field, values: new Set(known) };
  }
  return undefined;
}

/** Can `member`'s field `field` be the literal `tag`? By the literal types the checker gives. */
function tagCanBe(checker: ts.TypeChecker, member: ts.Type, field: string, tag: string): boolean {
  const prop = checker.getPropertyOfType(member, field);
  if (!prop) return false;
  const t = checker.getTypeOfSymbol(prop);
  return (t.isUnion() ? t.types : [t]).some((v) => getLiteralValueFromType(v) === tag);
}

/** What `p` still tests of a value whose `field` is `tag`; undefined when it can't match one. */
function withoutTagTest(p: PatternInfo, field: string, tag: string): PatternInfo | undefined {
  if (p.kind !== "object") return p;
  const own = p.properties.find((prop) => !prop.isRest && prop.key === field);
  if (!own || patternCoversAll(own.pattern)) return p;
  if (getPatternLiteralKey(own.pattern) !== tag) return undefined;
  return { ...p, properties: p.properties.filter((prop) => prop !== own) };
}

/** Which of `tags`, the values of the discriminant `field` and the nullish members, no pattern covers. */
function variantCoverage(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  patterns: readonly PatternInfo[],
  field: string,
  tags: readonly string[],
  /** See {@link findMissingCases}. */
  nestedObjects: boolean
): MatchCoverage {
  const members = variantMembers(ctx, scrutinee);
  // As the generated code does: it tests for a field that a variant it reads the value as may lack.
  const read = members && (readingFor(ctx, scrutinee, patterns).members ?? members);
  const required = (key: string): ReadonlySet<string> | undefined => {
    if (!read) return undefined;
    try {
      return fieldsTheTagGuarantees(ctx.typeChecker, read, field, key);
    } catch (e) {
      ctx.reportWarning(
        scrutinee,
        `match: could not read which fields the ${key} variant requires ` +
          `(${e instanceof Error ? e.message : String(e)}); its arms are checked by their patterns alone.`
      );
      return undefined;
    }
  };
  const optionalBound = new Map<string, Set<string>>();
  const covered = new Set<string>();
  for (const p of patterns) {
    const key = coveredVariantKey(p, field, required, optionalBound);
    // `{ kind: null }` matches a null tag, not a null value.
    if (p.kind === "object" && (key === "null" || key === "undefined")) continue;
    if (key !== undefined) covered.add(key);
  }
  let missing = tags.filter((m) => !covered.has(m));
  if (missing.length === 0) return { kind: "complete" };
  const tagged = (tag: string, among: readonly ts.Type[] | undefined = members) =>
    (among ?? []).filter((m) => tagCanBe(ctx.typeChecker, m, field, tag));
  if (nestedObjects) {
    if (coveredByExtractorTests(ctx, scrutinee, patterns, true)) return { kind: "complete" };
    // Patterns that test below the discriminant (`{ kind: "slot", value:
    // Some(v) }` + `{ kind: "slot", value: None }`) cover a tag together:
    // judge them, without the tag's test, on the members that can have it.
    missing = missing.filter((tag) => {
      const own = patterns.flatMap((p) => withoutTagTest(p, field, tag) ?? []);
      const variants = tagged(tag);
      return !(
        variants.length > 0 &&
        variants.every((m) => coveredByExtractorTests(ctx, scrutinee, own, true, m))
      );
    });
    if (missing.length === 0) return { kind: "complete" };
  }
  const notes = missing
    .filter((m) => optionalBound.has(m))
    .map((m) => {
      const names = [...optionalBound.get(m)!].map((n) => `"${n}"`).join(", ");
      const optional = tagged(m, read).length > 1 ? "" : "optional ";
      return (
        `the ${m} arm matches only when ${optional}field${optionalBound.get(m)!.size > 1 ? "s" : ""} ` +
        `${names} ${optionalBound.get(m)!.size > 1 ? "are" : "is"} present` +
        (tagged(m, read).length > tagged(m).length
          ? ", because another arm names a variant that is ruled out here"
          : "")
      );
    });
  return {
    kind: "missing",
    what: "variants",
    missing:
      `${missing.join(", ")} (discriminant: "${field}")` +
      (notes.length > 0 ? `; ${notes.join("; ")}` : ""),
    keys: missing,
    field,
  };
}

/**
 * The index of the first unguarded arm after which the unguarded arms so far
 * PROVABLY cover the scrutinee's type (-1 if none): from there on, the arm
 * needs no test and nothing after it — no later arm, no `.else()`, no
 * `MatchError` — can run. "Provably" is {@link findMissingCases} saying
 * complete for a type it could analyse: a literal union whose members are
 * all matched, a discriminated union whose variants are, `null` + `not-null`
 * extractors (Some/None, Cons/Nil), `has` extractors covering every member
 * (Left/Right, Valid/Invalid), derived variant extractors covering every tag.
 * An arm that is itself a catch-all (`_`, a binding) is left to the normal
 * path, which already ends there. A value outside the static type (an `any`
 * cast) takes the last arm, as in TypeScript's own exhaustive switch.
 *
 * An extractor whose payload is matched further (`Ok(Ok(v))`) counts for
 * nothing here, though it does for TS9226: its test is a compound
 * (`"value" in _r && "value" in _r.value`), after which TypeScript doesn't
 * narrow `_r`, so an untested covering arm's reads (`_r.error`) wouldn't
 * type-check in the output (`strictOutput`). Such matches usually compile
 * to a decision tree instead ({@link tryGenerateDecisionTree}), which tests
 * the outer value alone and so does narrow it.
 */
function findCoveringArmIndex(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  arms: CaseArm[]
): number {
  if (testsHiddenNull(ctx, scrutinee, arms)) return -1;
  const patterns: PatternInfo[] = [];
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (arm.guard) continue;
    const own = [arm.pattern, ...arm.alternatives].map(analyzePattern);
    if (own.some(patternCoversAll)) return -1;
    patterns.push(
      ...own.map(
        (p): PatternInfo =>
          p.kind === "extractor" && !p.bindings.every(patternCoversAll)
            ? { kind: "unsupported", node: arm.pattern }
            : p
      )
    );
    const coverage = findMissingCases(ctx, scrutinee, patterns, false);
    if (coverage.kind === "complete" && !coverage.unanalysed) return i;
  }
  return -1;
}

/**
 * Do array patterns that can't fail on it cover every member of the
 * scrutinee's type? A tuple member `[A, B]` is covered by `[x, y]` (its
 * arity, every element a binding: `Array.isArray(_p) && _p.length === 2`
 * always holds for it), or by `[x, ...rest]` when the tuple has at least
 * that many elements; any array by `[...xs]`. A `null`/`undefined` member
 * needs its own literal arm. Decided by the checker's tuple types
 * (`isTupleType`, element flags), not by names.
 */
function arrayPatternsCoverType(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  patterns: readonly PatternInfo[]
): boolean {
  const arrays = patterns.filter((p): p is PatternInfo & { kind: "array" } => p.kind === "array");
  if (arrays.length === 0) return false;
  const type = getScrutineeType(ctx, scrutinee);
  if (!type || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return false;
  const checker = ctx.typeChecker;
  const literalKeys = new Set(patterns.map(getPatternLiteralKey));
  try {
    return (type.isUnion() ? type.types : [type]).every((member) => {
      const nk = nullishKeyOfType(member);
      if (nk) return literalKeys.has(nk);
      return arrays.some((p) => arrayPatternCannotFail(checker, p, member));
    });
  } catch (e) {
    ctx.reportWarning(
      scrutinee,
      `match: could not read the scrutinee's tuple type (${e instanceof Error ? e.message : String(e)}); ` +
        `its array patterns are not counted as covering it.`
    );
    return false;
  }
}

/** Does the array pattern `p` match every value of `type` (see arrayPatternsCoverType)? */
function arrayPatternCannotFail(
  checker: ts.TypeChecker,
  p: PatternInfo & { kind: "array" },
  type: ts.Type
): boolean {
  const elements = withoutNestedRests(p);
  const fixed = elements.filter((e) => !e.isRest);
  const rest = elements.find((e) => e.isRest);
  if (rest && !patternCoversAll(rest.pattern)) return false;
  if (checker.isArrayType(type)) return !!rest && fixed.length === 0;
  if (!checker.isTupleType(type)) return false;
  const target = (type as ts.TypeReference).target as ts.TupleType;
  const variable = (target.combinedFlags & ts.ElementFlags.Variable) !== 0;
  const lengthOk = rest
    ? fixed.length <= target.minLength
    : !variable && target.minLength === fixed.length && target.fixedLength === fixed.length;
  if (!lengthOk) return false;
  const elementTypes = variable ? undefined : checker.getTypeArguments(type as ts.TypeReference);
  const restAt = rest ? elements.indexOf(rest) : fixed.length;
  return fixed.every((e, i) => {
    if (patternCoversAll(e.pattern)) return true;
    // An element after the rest is matched from the tuple's end.
    const elementType = elementTypes?.[i < restAt ? i : elementTypes.length - fixed.length + i];
    return (
      e.pattern.kind === "array" &&
      elementType !== undefined &&
      arrayPatternCannotFail(checker, e.pattern, elementType)
    );
  });
}

/**
 * The scrutinee type's non-nullish members (the variants of a discriminated
 * union, or the one variant it is narrowed to), or undefined when the
 * checker can't say.
 */
function variantMembers(ctx: MacroContext, scrutinee: ts.Expression): ts.Type[] | undefined {
  const type = getScrutineeType(ctx, scrutinee);
  if (!type) return undefined;
  return (type.isUnion() ? type.types : [type]).filter((t) => !nullishKeyOfType(t));
}

/**
 * Do the scrutinee's extractor patterns, nested ones included, cover its
 * type ({@link patternsCoverType})?
 */
function coveredByExtractorTests(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  patterns: readonly PatternInfo[],
  objects: boolean,
  /** One member of the scrutinee's type, to judge that alone. */
  member?: ts.Type
): boolean {
  try {
    return patternsCoverType(ctx, member ?? getScrutineeType(ctx, scrutinee), patterns, objects);
  } catch (e) {
    ctx.reportWarning(
      scrutinee,
      `match: could not read the scrutinee's type to check its extractor patterns ` +
        `(${e instanceof Error ? e.message : String(e)}); they are not counted as covering it.`
    );
    return false;
  }
}

type ExtractorPattern = PatternInfo & { kind: "extractor" };

/**
 * Do the patterns cover every value of `type`, judged member by member of
 * its union? A member is covered by a catch-all, by a literal (or nullish)
 * pattern for it, or by a group of extractors whose test holds for the
 * WHOLE member (`has k` with `k` required on it, `field = value` with that
 * literal type) and whose payload patterns cover the member's payload type
 * — recursively, so `Ok(Ok(v))` + `Ok(Err(e))` + `Err(e)` covers
 * `Result<Result<number, string>, string>` (neverthrow case study F11).
 * `null` + `not-null` (or `always`) extractors that bind with catch-alls
 * cover everything, as at the top level.
 *
 * Extractors with the same descriptor form one group (the same test and
 * field reads). `not-null` payloads are not looked through (`Some(Some(x))`):
 * the payload may be an `@opaque` type whose `null` member the checker
 * can't see.
 */
function patternsCoverType(
  ctx: MacroContext,
  type: ts.Type | undefined,
  patterns: readonly PatternInfo[],
  /** Count object patterns (see findMissingCases' `nestedObjects`). */
  objects = true
): boolean {
  if (patterns.some(patternCoversAll)) return true;
  if (!type || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return false;
  const extractors = patterns.filter((p): p is ExtractorPattern => p.kind === "extractor");
  const plainTests = new Set<string>();
  for (const p of extractors) {
    if (typeof p.def.test === "string" && p.bindings.every(patternCoversAll)) {
      plainTests.add(p.def.test);
    }
  }
  if (plainTests.has("always") || (plainTests.has("not-null") && plainTests.has("null"))) {
    return true;
  }
  const literalKeys = new Set(patterns.map(getPatternLiteralKey));
  const groups = new Map<string, ExtractorPattern[]>();
  for (const p of extractors) {
    const { kind, test, discriminantField, discriminantValue, payloadFields } = p.def;
    if (kind !== "sum-variant") continue;
    if (typeof test !== "object" && discriminantField === undefined) continue;
    const key = JSON.stringify([test, discriminantField, discriminantValue, payloadFields]);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return (type.isUnion() ? type.types : [type]).every((m) => {
    // A `void` value may be anything (a `() => void` that returns 5), so
    // only a catch-all covers it, never `undefined` (review of #121).
    if (m.flags & ts.TypeFlags.Void) return false;
    const nk = nullishKeyOfType(m);
    if (nk) return literalKeys.has(nk) || plainTests.has("null");
    const lk = getLiteralValueFromType(m);
    if (lk !== undefined && literalKeys.has(lk)) return true;
    for (const group of groups.values()) {
      if (
        testHoldsForMember(ctx.typeChecker, group[0].def, m) &&
        payloadsCover(ctx, group, m, objects)
      ) {
        return true;
      }
    }
    return objects && objectPatternsCoverMember(ctx, patterns, m);
  });
}

/**
 * Do the object patterns among `patterns` cover every value of `member` (one
 * non-nullish member of a union)? Field by field, as {@link payloadsCover}
 * does for extractor payloads: a pattern whose every field binds with a
 * catch-all, or with a test the member guarantees, covers it; otherwise some
 * field must be covered by the patterns whose every OTHER field holds that
 * way, judged recursively against that field's type. So `{ kind: "parse" }` + `{ kind: "range", value }`
 * cover `{ kind: "parse"; … } | { kind: "range"; … }` member by member, inside
 * an extractor too (`Err({ kind: "parse" })`, neverthrow case study F19).
 *
 * A pattern counts only if every field it names is a REQUIRED property of the
 * member (read through the checker): the generated test checks `"k" in v` for
 * a field it can't assume, so binding an optional field matches only the
 * values that have it.
 */
function objectPatternsCoverMember(
  ctx: MacroContext,
  patterns: readonly PatternInfo[],
  member: ts.Type
): boolean {
  const checker = ctx.typeChecker;
  // Without strictNullChecks a field's type doesn't say it can't be null, so
  // an object pattern never covers it (review of #121).
  const options = ctx.program.getCompilerOptions();
  if (!typesShowNull(checker)) return false;
  if (!alwaysPlainObject(checker, member)) return false;
  const fieldType = (key: string): ts.Type | undefined => {
    const prop = checker.getPropertyOfType(member, key);
    if (!prop || prop.flags & ts.SymbolFlags.Optional) return undefined;
    const t = checker.getTypeOfSymbol(prop);
    // The generated test checks `"k" in v`, so a field that may be missing
    // at run time counts as optional (reviews of #121): one whose type admits
    // `undefined` (`T | undefined`, `unknown`, `any`, `void`; a class
    // implementing the type may leave it unset) unless it is declared where
    // it is always set, or one declared without an initializer where nothing
    // checks that it is assigned (fieldMayBeMissing).
    return fieldMayBeMissing(checker, prop, t, options) ? undefined : t;
  };
  // A field "holds" for this member when its pattern matches every value of
  // the field's type here: a catch-all, or a test the member's type already
  // guarantees (the discriminant literal `kind: "slot"` on the slot member).
  const holds = (prop: ObjectPropertyPattern): boolean =>
    patternCoversAll(prop.pattern) ||
    patternsCoverType(ctx, fieldType(prop.key), [prop.pattern], true);
  const objects = patterns
    .filter((p): p is PatternInfo & { kind: "object" } => p.kind === "object")
    .map((p) => p.properties.filter((prop) => !prop.isRest))
    .filter((props) => props.every((prop) => fieldType(prop.key) !== undefined));
  if (objects.some((props) => props.every(holds))) return true;
  const keys = new Set(objects.flatMap((props) => props.map((prop) => prop.key)));
  for (const key of keys) {
    const subs = objects
      .filter((props) => props.every((prop) => prop.key === key || holds(prop)))
      .map(
        (props): PatternInfo =>
          props.find((prop) => prop.key === key)?.pattern ?? { kind: "wildcard" }
      );
    if (subs.length > 0 && patternsCoverType(ctx, fieldType(key), subs, true)) return true;
  }
  return false;
}

/**
 * Do types say where a null can be (`strictNullChecks`)? Asked of the checker:
 * the options leave out a default, and TypeScript 6 turned `strict` on by default.
 */
const typesShowNull = (checker: ts.TypeChecker): boolean =>
  !checker.isTypeAssignableTo(checker.getNullType(), checker.getStringType());

/**
 * May a required property `prop` (of type `t`) be missing at run time? When
 * `undefined` is assignable to its type (`T | undefined`, `unknown`, `any`,
 * `void`; a class implementing the type may leave it unset) unless it is
 * declared where it is always set (a parameter property, an initialized
 * field), when it is declared without an initializer where nothing checks
 * that it is assigned (declarationMayBeUnset), or when it has a setter and no getter (reading it
 * gives `undefined`). Without strictNullChecks a type never rules out null or
 * undefined, so every field may be missing. Shared by the fluent coverage
 * check and `match: switch`'s destructure-only fields (reviews of #121).
 */
export function fieldMayBeMissing(
  checker: ts.TypeChecker,
  prop: ts.Symbol,
  t: ts.Type,
  options: ts.CompilerOptions
): boolean {
  if (!typesShowNull(checker)) return true;
  const decls = prop.declarations ?? [];
  if (decls.some(ts.isSetAccessorDeclaration) && !decls.some(ts.isGetAccessorDeclaration)) {
    return true;
  }
  const alwaysSet =
    decls.length > 0 &&
    decls.every((d) => ts.isParameter(d) || (ts.isPropertyDeclaration(d) && !!d.initializer));
  if (!alwaysSet && checker.isTypeAssignableTo(checker.getUndefinedType(), t)) return true;
  return decls.some((d) => declarationMayBeUnset(d, options));
}

/**
 * Is `decl` declared without an initializer where nothing checks that it is
 * assigned? strictPropertyInitialization checks only instance fields named
 * by an identifier, a private name or a computed key, in a type-checked
 * file, so we trust exactly those (reviews of #121):
 * - a JS declaration by JSDoc alone (`/** @type {T} *\/ this.x;`): unset;
 * - an ambient declaration (a `.d.ts`, under `declare`): trusted, as its type
 *   is all there is;
 * - `x!: T` (the author's promise) or an abstract field (the subclass's to
 *   set): trusted;
 * - anything in a file that isn't type-checked (JS without checkJs,
 *   `@ts-nocheck`): unset;
 * - a `let`/`var` (a namespace or module export read as `N.x`): no
 *   definite-assignment check reaches it;
 * - a `declare`, static, or quoted/numeric-name field: never checked;
 * - any other field: checked under strictPropertyInitialization (a type that
 *   admits undefined needn't be assigned, which fieldMayBeMissing's type
 *   rule catches).
 *
 * A value typed by an interface (`const v: I = new C()`) is trusted on the
 * interface's declaration: where C left the field unset, a hand-written
 * `v.x.y` would crash the same way.
 */
function declarationMayBeUnset(decl: ts.Declaration, options: ts.CompilerOptions): boolean {
  // A JS declaration by JSDoc alone (`/** @type {T} */ this.x;`, an expando
  // `S.x;`) declares a field nothing assigns there (review of #121).
  if (ts.isPropertyAccessExpression(decl) || ts.isElementAccessExpression(decl)) {
    const parent = decl.parent;
    return !(
      ts.isBinaryExpression(parent) &&
      parent.left === decl &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    );
  }
  const isField = ts.isPropertyDeclaration(decl);
  if (!ts.isVariableDeclaration(decl) && !isField) return false;
  if (decl.initializer) return false;
  // An ambient declaration (`declare ...`, inside `declare namespace`, a
  // `.d.ts`) has only its type, which is all there is to trust.
  if (isAmbient(decl)) return false;
  // `x!: T` is the author's promise that it is set.
  if (decl.exclamationToken) return false;
  // Nothing checks assignment in a file that isn't type-checked (JS without
  // checkJs, `@ts-nocheck`).
  if (!fileIsChecked(decl.getSourceFile(), options)) return true;
  if (!isField) return true; // a `let`/`var`: no definite-assignment check reaches `N.x`
  const has = (kind: ts.SyntaxKind) => decl.modifiers?.some((m) => m.kind === kind) ?? false;
  if (has(ts.SyntaxKind.DeclareKeyword)) return true;
  if (has(ts.SyntaxKind.AbstractKeyword)) return false;
  if (has(ts.SyntaxKind.StaticKeyword)) return true;
  const checked =
    ts.isIdentifier(decl.name) ||
    ts.isPrivateIdentifier(decl.name) ||
    ts.isComputedPropertyName(decl.name);
  if (!checked) return true;
  return !(options.strictPropertyInitialization ?? options.strict);
}

/**
 * Is `node` in an ambient context: a `.d.ts`, or under a `declare` modifier
 * on itself or an enclosing declaration (`declare class`, `declare
 * namespace`, `declare global`)? A `declare` FIELD in a real class is not
 * ambient (it is never emitted), so a field's own modifier doesn't count.
 */
function isAmbient(node: ts.Node): boolean {
  if (node.getSourceFile().isDeclarationFile) return true;
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isPropertyDeclaration(n) && n === node) continue;
    if (ts.isVariableDeclaration(n) || ts.isVariableDeclarationList(n)) continue;
    if (
      ts.canHaveModifiers(n) &&
      ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Is `sf` type-checked? TypeScript's own rule: a `@ts-check`/`@ts-nocheck`
 * directive decides, otherwise a JS file only under checkJs. The directive is
 * read from `checkJsDirective`, which the parser sets on every SourceFile
 * but the public API doesn't declare.
 */
function fileIsChecked(sf: ts.SourceFile, options: ts.CompilerOptions): boolean {
  const directive = (sf as ts.SourceFile & { checkJsDirective?: { enabled: boolean } })
    .checkJsDirective;
  if (directive) return directive.enabled;
  const isJs = /\.(c|m)?jsx?$/i.test(sf.fileName);
  return !isJs || !!options.checkJs;
}

/** Primitive type flags: a value of any of these fails `typeof v === "object"`. */
const PRIMITIVE_FLAGS =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void;

/**
 * Does every value of `member` pass the object test the patterns compile to
 * (`v != null && (typeof v === "object" || typeof v === "function")`, or
 * no test where the type guarantees it)? Not when a primitive can have the
 * type: an intersection with a primitive part (a branded `string & { … }`)
 * or a type-parameter part (`T & { tag }`), or a type a primitive is
 * assignable to, directly or through `{}` (primitiveCanInhabit). Decided
 * through the checker (reviews of #121).
 */
function alwaysPlainObject(checker: ts.TypeChecker, member: ts.Type): boolean {
  if (!(member.flags & ts.TypeFlags.Object) && !member.isIntersection()) return false;
  if (member.isIntersection() && member.types.some(mayBePrimitivePart)) return false;
  return !primitiveCanInhabit(checker, member);
}

/**
 * Can this part of an intersection be a primitive at run time? A primitive
 * part (a branded `string & { … }`), a type parameter or other instantiable
 * part (`T & { tag }`), or a mapped type over one (`Readonly<T> & { tag }`,
 * `Partial<T> & …`, which have no properties the checker can list) (reviews
 * of #121).
 */
function mayBePrimitivePart(part: ts.Type): boolean {
  if (part.flags & (PRIMITIVE_FLAGS | ts.TypeFlags.Instantiable)) return true;
  return (
    !!(part.flags & ts.TypeFlags.Object) &&
    !!((part as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) &&
    part.getProperties().length === 0
  );
}

/**
 * Can a primitive value have type `t`? When a primitive is assignable to it
 * (`{ length: number }`), or when every property is optional: a weak type
 * (`{ note?: string }`, `{}`) rejects a string directly but accepts one by
 * way of `{}` (`const s: {} = "x"; const w: W = s;`). Through the checker.
 */
function primitiveCanInhabit(checker: ts.TypeChecker, t: ts.Type): boolean {
  const primitives = [
    checker.getStringType(),
    checker.getNumberType(),
    checker.getBooleanType(),
    checker.getBigIntType(),
    checker.getESSymbolType(),
  ];
  if (primitives.some((p) => checker.isTypeAssignableTo(p, t))) return true;
  // The weak-type case is judged per member: a union's own properties are
  // only those its members share (none for `Ok | Err`). A type with call or
  // construct signatures is not weak (as in the checker's own weak-type
  // check): no primitive is callable, and `() => void` has no properties.
  return (t.isUnion() ? t.types : [t]).some(
    (m) =>
      (!!(m.flags & ts.TypeFlags.Object) || m.isIntersection()) &&
      m.getCallSignatures().length === 0 &&
      m.getConstructSignatures().length === 0 &&
      checker.getPropertiesOfType(m).every((p) => (p.flags & ts.SymbolFlags.Optional) !== 0)
  );
}

/** Does the extractor's `has k` / `field = value` test hold for every value of `member`? */
function testHoldsForMember(checker: ts.TypeChecker, def: ExtractorDef, member: ts.Type): boolean {
  if (def.test && typeof def.test === "object") {
    const prop = checker.getPropertyOfType(member, def.test.hasKey);
    return prop !== undefined && (prop.flags & ts.SymbolFlags.Optional) === 0;
  }
  if (def.discriminantField === undefined || def.discriminantValue === undefined) return false;
  const prop = checker.getPropertyOfType(member, def.discriminantField);
  if (!prop || prop.flags & ts.SymbolFlags.Optional) return false;
  const want =
    typeof def.discriminantValue === "boolean"
      ? String(def.discriminantValue)
      : JSON.stringify(def.discriminantValue);
  return getLiteralValueFromType(checker.getTypeOfSymbol(prop)) === want;
}

/**
 * Do the payload patterns of `group` (one extractor descriptor) cover
 * `member`'s payload? One that binds every position with a catch-all does.
 * Otherwise some position must be covered by the patterns that bind every
 * OTHER position with a catch-all (a sound under-approximation for several
 * payload positions), its type read from the extractor's payload typing.
 */
function payloadsCover(
  ctx: MacroContext,
  group: readonly ExtractorPattern[],
  member: ts.Type,
  objects: boolean
) {
  if (group.some((p) => p.bindings.every(patternCoversAll))) return true;
  const types = group[0].def.payloadTyping?.(member)?.types;
  if (!types) return false;
  return types.some((t, i) => {
    const subs = group
      .filter((p) => p.bindings.every((b, j) => j === i || patternCoversAll(b)))
      .map((p) => p.bindings[i]);
    return subs.length > 0 && patternsCoverType(ctx, t, subs, objects);
  });
}

/**
 * Emit TS9226 for an incomplete {@link MatchCoverage}; `fallback` names the
 * construct that covers the rest (`.else() / _`, `default:`).
 * @internal shared with the `match:` switch (match-switch.ts)
 */
export function reportMissingCases(
  ctx: MacroContext,
  at: ts.Node,
  coverage: MatchCoverage,
  fallback: string,
  fix?: DiagnosticFix
): void {
  if (coverage.kind === "missing") {
    ctx
      .diagnostic(TS9226)
      .at(at)
      .withArgs({ what: coverage.what, missing: coverage.missing })
      .help(`Add the missing cases or use ${fallback} to handle remaining values.`)
      .fix(fix)
      .emit();
  } else if (coverage.kind === "not-enumerable") {
    ctx
      .diagnostic(TS9226)
      .at(at)
      .withArgs({ what: "a fallback", missing: "the scrutinee type is not enumerable" })
      .help(
        fallback === ".else() / _"
          ? "Add .else() or a _ wildcard to handle all remaining values."
          : `Add ${fallback} to handle all remaining values.`
      )
      .fix(fix)
      .emit();
  }
}

// ============================================================================
// Wave 5: Dead Arm & Unreachable Pattern Detection
// ============================================================================

/** @internal shared with match-switch.ts */
export function checkUnreachablePatterns(ctx: MacroContext, arms: CaseArm[]): void {
  const seenLiterals = new Set<string>();
  let seenCatchAll = false;

  for (const arm of arms) {
    const pattern = analyzePattern(arm.pattern);

    if (seenCatchAll && !arm.guard) {
      ctx.reportWarning(
        arm.pattern,
        "Unreachable pattern — preceding wildcard/variable pattern catches all values"
      );
      continue;
    }

    if (pattern.kind === "literal" && !arm.guard) {
      const key = getPatternLiteralKey(pattern);
      if (key !== undefined && seenLiterals.has(key)) {
        ctx.reportWarning(
          arm.pattern,
          `Unreachable pattern — value ${key} is already matched by an earlier arm`
        );
      }
      if (key !== undefined) seenLiterals.add(key);
    }

    // Also check OR alternatives for duplicates
    for (const alt of arm.alternatives) {
      const altPattern = analyzePattern(alt);
      if (altPattern.kind === "literal" && !arm.guard) {
        const altKey = getPatternLiteralKey(altPattern);
        if (altKey !== undefined && seenLiterals.has(altKey)) {
          ctx.reportWarning(alt, `Duplicate pattern in .or() — value ${altKey} is already matched`);
        }
        if (altKey !== undefined) seenLiterals.add(altKey);
      }
      if (patternCoversAll(altPattern) && !arm.guard) {
        seenCatchAll = true;
      }
    }

    if (patternCoversAll(pattern) && !arm.guard) {
      seenCatchAll = true;
    }
  }
}

/**
 * Check if a pattern's type domain has zero overlap with the scrutinee type.
 * Reports compile errors for impossible patterns.
 */
function checkDeadArms(
  ctx: MacroContext,
  chainExpr: ts.CallExpression,
  scrutinee: ts.Expression,
  arms: CaseArm[]
): void {
  const analysis = getScrutineeAnalysis(ctx, scrutinee);
  if (!analysis || analysis.kind === "unknown" || analysis.kind === "non-enumerable") return;

  if (
    (analysis.kind === "literal-union" || analysis.kind === "boolean") &&
    analysis.literalMembers
  ) {
    for (const arm of arms) {
      if (arm.guard) continue;
      const pattern = analyzePattern(arm.pattern);
      if (pattern.kind !== "literal") continue;
      const key = getPatternLiteralKey(pattern);
      if (key !== undefined && !analysis.literalMembers.has(key)) {
        ctx.reportError(
          arm.pattern,
          `Pattern ${key} can never match type ${[...analysis.literalMembers].join(" | ")}`
        );
      }
    }
  }
}

// ============================================================================
// Wave 5: Switch Optimization
// ============================================================================

const SWITCH_THRESHOLD = 7;

export function isAllPureLiteralArms(arms: CaseArm[]): boolean {
  return arms.every((arm) => {
    if (arm.alternatives.length > 0 || arm.guard || arm.asPattern) return false;
    const pattern = analyzePattern(arm.pattern);
    // `case NaN:` never matches (switch uses ===) — keep NaN on the if-chain path.
    return pattern.kind === "literal" && !isNaNLiteral(pattern.node);
  });
}

/** Every identifier written in `node`. */
function identifiersIn(node: ts.Node): Set<string> {
  const names = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) names.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return names;
}

/**
 * A name for a generated const: `preferred`, unless the match uses it. A
 * pattern's variable (`Some(_o)`) isn't a declaration in the file, so
 * `tryShortName` can't see it, and `const _o = _o` reads itself.
 */
function shortName(ctx: MacroContext, preferred: string): ts.Identifier {
  return namesInMatch.has(preferred)
    ? ctx.generateUniqueName(preferred)
    : ctx.tryShortName(preferred);
}

function scrutineeShortName(ctx: MacroContext, scrutinee: ts.Expression): ts.Identifier {
  const preferred = ts.isIdentifier(scrutinee) ? `_${scrutinee.text}` : "_m";
  return shortName(ctx, preferred);
}

// ============================================================================
// IIFE wrapper (await / yield aware)
// ============================================================================

/**
 * Does `node` contain an `await`/`yield` that belongs to the ENCLOSING
 * function (i.e. not inside a nested function/class body)? Such expressions
 * change meaning — or become a SyntaxError — when moved into an arrow IIFE.
 */
function containsOwnKeyword(node: ts.Node, kind: "await" | "yield"): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (
      kind === "await" &&
      (ts.isAwaitExpression(n) || (ts.isForOfStatement(n) && n.awaitModifier))
    ) {
      found = true;
      return;
    }
    if (kind === "yield" && ts.isYieldExpression(n)) {
      found = true;
      return;
    }
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return;
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/**
 * Wrap match statements in an IIFE: `(() => { ... })()`, or
 * `await (async () => { ... })()` when any moved expression (scrutinee,
 * guards, results, else) awaits (deep review #4). A `yield` cannot be moved
 * into an arrow at all, so it is reported as an error.
 */
function wrapInIIFE(
  ctx: MacroContext,
  chainExpr: ts.Expression,
  statements: ts.Statement[],
  moved: readonly (ts.Node | undefined)[]
): ts.Expression {
  const f = ctx.factory;
  const present = moved.filter((n): n is ts.Node => n !== undefined);
  if (present.some((n) => containsOwnKeyword(n, "yield"))) {
    ctx.reportError(
      chainExpr,
      "match: `yield` inside a match arm, guard, else or scrutinee is not supported — the match " +
        "compiles to an arrow IIFE, which cannot yield. Compute the value with `yield` before the match."
    );
  }
  const isAsync = present.some((n) => containsOwnKeyword(n, "await"));
  const arrow = f.createArrowFunction(
    isAsync ? [f.createToken(ts.SyntaxKind.AsyncKeyword)] : undefined,
    undefined,
    [],
    undefined,
    f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    f.createBlock(statements, true)
  );
  const call = f.createCallExpression(f.createParenthesizedExpression(arrow), undefined, []);
  return isAsync ? f.createAwaitExpression(call) : call;
}

/** Every expression a match moves into its generated function body. */
function movedExpressions(
  scrutinee: ts.Expression,
  arms: CaseArm[],
  elseResult: ts.Expression | undefined
): (ts.Node | undefined)[] {
  return [scrutinee, elseResult, ...arms.flatMap((a) => [a.guard, a.result])];
}

function createMatchErrorThrow(ctx: MacroContext, value: ts.Expression): ts.Statement {
  const f = ctx.factory;
  return f.createThrowStatement(
    f.createNewExpression(ctx.ensureImport("MatchError", "@typesugar/std"), undefined, [value])
  );
}

function generateSwitchIIFE(
  ctx: MacroContext,
  chainExpr: ts.Expression,
  scrutinee: ts.Expression,
  arms: CaseArm[],
  elseResult: ts.Expression | undefined
): ts.Expression {
  const f = ctx.factory;
  const scrutineeName = scrutineeShortName(ctx, scrutinee);

  const clauses: ts.CaseOrDefaultClause[] = [];
  // With the literal union covered, the covering arm is the `default:` and
  // there is no MatchError (as in the conditional chain and the IIFE).
  const coveringIdx = elseResult === undefined ? findCoveringArmIndex(ctx, scrutinee, arms) : -1;

  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    const pattern = analyzePattern(arm.pattern);
    if (pattern.kind !== "literal") continue;
    if (i === coveringIdx) {
      clauses.push(f.createDefaultClause([f.createReturnStatement(arm.result)]));
      break;
    }
    clauses.push(f.createCaseClause(pattern.node, [f.createReturnStatement(arm.result)]));
  }

  if (elseResult !== undefined) {
    clauses.push(f.createDefaultClause([f.createReturnStatement(elseResult)]));
  } else if (coveringIdx === -1) {
    clauses.push(
      f.createDefaultClause([createMatchErrorThrow(ctx, f.createIdentifier(scrutineeName.text))])
    );
  }

  const switchStmt = f.createSwitchStatement(
    f.createIdentifier(scrutineeName.text),
    f.createCaseBlock(clauses)
  );

  const stmts: ts.Statement[] = [
    f.createVariableStatement(
      undefined,
      f.createVariableDeclarationList(
        [
          f.createVariableDeclaration(
            scrutineeName,
            undefined,
            undefined,
            readScrutinee(ctx, scrutinee, scrutineeReading(ctx, scrutinee))
          ),
        ],
        ts.NodeFlags.Const
      )
    ),
    switchStmt,
  ];

  return wrapInIIFE(ctx, chainExpr, stmts, movedExpressions(scrutinee, arms, elseResult));
}

// ============================================================================
// PEP-019 Wave 3: Discriminant Pattern Detection & Switch Optimization
// ============================================================================

interface DiscriminantArmInfo {
  /** Key (getPatternLiteralKey form) of the discriminant value, for grouping. */
  discriminantKey: string;
  discriminantValue: ts.Expression;
  arm: CaseArm;
  /** The arm's object pattern with the discriminant property removed / neutralised. */
  residualPattern: PatternInfo & { kind: "object" };
}

interface DiscriminantMatch {
  discriminantKey: string;
  arms: DiscriminantArmInfo[];
  catchAllArm?: CaseArm;
}

/**
 * Detect whether all arms share a common discriminant property in object patterns.
 *
 * Returns the analysis if:
 * - All non-catch-all arms are object patterns
 * - Each has exactly one top-level literal property (the discriminant)
 * - The literal property key is the same across all arms
 * - No arm uses OR alternatives, and no discriminant is `NaN`
 * - A trailing wildcard/variable arm is allowed as catch-all
 *
 * Extra properties may be any pattern (nested literals, arrays, extractors,
 * guards): each arm is still tested in full inside its case clause, and a
 * non-matching arm FALLS THROUGH to the next arm with the same discriminant
 * and then to the catch-all/else after the switch (deep review #1-#3).
 */
function analyzeDiscriminantPattern(arms: CaseArm[]): DiscriminantMatch | undefined {
  if (arms.length < 2) return undefined;

  const discArms: DiscriminantArmInfo[] = [];
  let catchAllArm: CaseArm | undefined;
  let discriminantKey: string | undefined;

  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];

    if (arm.alternatives.length > 0) return undefined;

    const pattern = analyzePattern(arm.pattern);

    if (pattern.kind === "wildcard" || pattern.kind === "variable") {
      if (i === arms.length - 1) {
        catchAllArm = arm;
        continue;
      }
      return undefined;
    }

    if (pattern.kind !== "object") return undefined;

    let discProp: ObjectPropertyPattern | undefined;
    for (const p of pattern.properties) {
      if (!p.isRest && p.pattern.kind === "literal") {
        if (discProp) return undefined;
        discProp = p;
      }
    }

    if (!discProp) return undefined;
    const lit = (discProp.pattern as PatternInfo & { kind: "literal" }).node;
    if (isNaNLiteral(lit)) return undefined;
    const litKey = getPatternLiteralKey(discProp.pattern);
    if (litKey === undefined) return undefined;

    if (discriminantKey === undefined) {
      discriminantKey = discProp.key;
    } else if (discProp.key !== discriminantKey) {
      return undefined;
    }

    // The case label already tests the discriminant. Drop it from the
    // residual pattern — unless a rest binding needs it in its exclude list,
    // in which case keep it as a wildcard (binds nothing, tests only `in`).
    const hasRest = pattern.properties.some((p) => p.isRest);
    const residualProps = hasRest
      ? pattern.properties.map((p) =>
          p === discProp ? { ...p, pattern: { kind: "wildcard" } as PatternInfo } : p
        )
      : pattern.properties.filter((p) => p !== discProp);

    discArms.push({
      discriminantKey: litKey,
      discriminantValue: lit,
      arm,
      residualPattern: { kind: "object", properties: residualProps, hasRest: pattern.hasRest },
    });
  }

  if (!discriminantKey || discArms.length < 2) return undefined;

  return { discriminantKey, arms: discArms, catchAllArm };
}

/**
 * Generate a switch-based IIFE for discriminant pattern matching:
 *
 * ```
 * const _s = scrutinee;
 * if (_s != null) {   // only when _s may be null; also tests typeof when it may be a primitive
 *   switch (_s.kind) {
 *     case "circle": {
 *       { if (<residual test>) { <bindings>; if (guard) return r1; } }   // arm 1
 *       { <bindings>; return r2; }                                       // arm 2, same tag
 *       break;
 *     }
 *     ...
 *   }
 * }
 * <catch-all arm> ; return else / throw MatchError
 * ```
 *
 * Every arm body is its own block (no `const` collisions between arms, #1);
 * an arm whose guard or residual test fails falls through to the next arm
 * with the same tag and then to the code after the switch (#2, #3).
 */
function generateDiscriminantSwitchIIFE(
  ctx: MacroContext,
  chainExpr: ts.Expression,
  scrutinee: ts.Expression,
  dm: DiscriminantMatch,
  arms: CaseArm[],
  elseResult: ts.Expression | undefined
): ts.Expression {
  const f = ctx.factory;
  const scrutineeName = scrutineeShortName(ctx, scrutinee);
  const scrutineeRef = () => f.createIdentifier(scrutineeName.text);

  const analysis = getScrutineeAnalysis(ctx, scrutinee);
  const checker = ctx.typeChecker;
  const type = getScrutineeType(ctx, scrutinee);
  const objectUnlessNull =
    type !== undefined &&
    typesShowNull(checker) &&
    isGuaranteedObjectType(checker, checker.getNonNullableType(type));
  const needsNullGuard = !(
    (analysis?.kind === "discriminated-union" && analysis.nullishMembers === undefined) ||
    // An element read (`xs[0]`) may be undefined though its type doesn't say
    // so: `.else()` and a last `_` take it.
    (objectUnlessNull &&
      isGuaranteedObject(ctx, scrutinee) &&
      !dm.catchAllArm &&
      elseResult === undefined)
  );
  // The variant each tag selects, from the type the switch reads the value
  // at: its required fields need no `"field" in _s` test in that case.
  const reading = readingFor(ctx, scrutinee, patternsOf(arms));
  const { members } = reading;

  // Group arms by discriminant value, preserving source order. Arms with
  // different tags are mutually exclusive, so grouping keeps first-match.
  const groups = new Map<string, DiscriminantArmInfo[]>();
  for (const discArm of dm.arms) {
    const g = groups.get(discArm.discriminantKey);
    if (g) g.push(discArm);
    else groups.set(discArm.discriminantKey, [discArm]);
  }

  const caseClauses: ts.CaseOrDefaultClause[] = [];
  // Tags with an arm that always returns: the switch can't fall out of them.
  const returningTags = new Set<string>();
  for (const group of groups.values()) {
    const body: ts.Statement[] = [];
    const present = members
      ? fieldsTheTagGuarantees(
          ctx.typeChecker,
          members,
          dm.discriminantKey,
          group[0].discriminantKey
        )
      : undefined;
    for (const discArm of group) {
      const residual: PatternInfo & { kind: "object" } = present
        ? {
            ...discArm.residualPattern,
            properties: discArm.residualPattern.properties.map((p) =>
              !p.isRest && present.has(p.key) ? { ...p, present: true } : p
            ),
          }
        : discArm.residualPattern;
      const armStmts = generateArmStatements(
        ctx,
        f,
        residual,
        scrutineeRef(),
        discArm.arm.guard,
        discArm.arm.result,
        discArm.arm.asPattern,
        true
      );
      // Each arm in its own block so same-named bindings can't collide (#1).
      const armBlock =
        armStmts.length === 1 && ts.isBlock(armStmts[0])
          ? armStmts[0]
          : f.createBlock(armStmts, true);
      body.push(armBlock);
      // An arm with no test left and no guard always returns: the later arms
      // for this tag, and the `break`, can't run.
      if (alwaysExits(armBlock)) {
        returningTags.add(group[0].discriminantKey);
        break;
      }
    }
    if (!returningTags.has(group[0].discriminantKey)) body.push(f.createBreakStatement());
    // One arm that returns: its block is the case's block.
    const caseBlock =
      body.length === 1 && ts.isBlock(body[0]) ? body[0] : f.createBlock(body, true);
    caseClauses.push(f.createCaseClause(group[0].discriminantValue, [caseBlock]));
  }
  // The switch can't fall out when it switches on a non-nullish object (no
  // guard around it) and every variant of the type it reads the value at
  // has a tag in `returningTags`; then nothing after it can run.
  const exhaustive =
    !needsNullGuard &&
    members !== undefined &&
    members.length > 0 &&
    members.every((m) => variantTagsReturn(ctx.typeChecker, m, dm.discriminantKey, returningTags));

  const switchStmt = f.createSwitchStatement(
    readField(f, scrutineeRef(), dm.discriminantKey),
    f.createCaseBlock(caseClauses)
  );

  const stmts: ts.Statement[] = [
    f.createVariableStatement(
      undefined,
      f.createVariableDeclarationList(
        [
          f.createVariableDeclaration(
            scrutineeName,
            undefined,
            undefined,
            readScrutinee(ctx, scrutinee, reading)
          ),
        ],
        ts.NodeFlags.Const
      )
    ),
  ];

  if (needsNullGuard) {
    const [notNull, isObject] = objectTests(f, scrutineeRef());
    const test = objectUnlessNull
      ? notNull
      : f.createBinaryExpression(notNull, ts.SyntaxKind.AmpersandAmpersandToken, isObject);
    stmts.push(f.createIfStatement(test, f.createBlock([switchStmt], true)));
  } else {
    stmts.push(switchStmt);
  }

  // Fallback (reached by unmatched tags, failed guards/residual tests, and
  // non-objects): catch-all arm, then else / MatchError. After an exhaustive
  // switch with no catch-all or else, the MatchError would be dead code that
  // keeps a runtime import of @typesugar/std; a value outside the static type
  // (an `any` cast) leaves the switch with `undefined`, as from TypeScript's
  // own exhaustive switch.
  if (exhaustive && !dm.catchAllArm && elseResult === undefined) {
    return wrapInIIFE(ctx, chainExpr, stmts, movedExpressions(scrutinee, arms, elseResult));
  }
  if (dm.catchAllArm) {
    const pat = analyzePattern(dm.catchAllArm.pattern);
    stmts.push(
      ...generateArmStatements(
        ctx,
        f,
        pat,
        scrutineeRef(),
        dm.catchAllArm.guard,
        dm.catchAllArm.result,
        dm.catchAllArm.asPattern
      )
    );
  }
  const catchAllAlwaysReturns = dm.catchAllArm !== undefined && !dm.catchAllArm.guard;
  if (!catchAllAlwaysReturns) {
    stmts.push(
      elseResult !== undefined
        ? f.createReturnStatement(elseResult)
        : createMatchErrorThrow(ctx, scrutineeRef())
    );
  }

  return wrapInIIFE(ctx, chainExpr, stmts, movedExpressions(scrutinee, arms, elseResult));
}

/**
 * Does `stmt` always leave the function: a `return` or `throw`, or a block
 * whose last statement does? Read from the statements generated here (an arm
 * with a test or a guard ends in an `if`, so it doesn't).
 */
function alwaysExits(stmt: ts.Statement | undefined): boolean {
  if (stmt === undefined) return false;
  if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) return true;
  return ts.isBlock(stmt) && alwaysExits(stmt.statements[stmt.statements.length - 1]);
}

/**
 * Is every value the variant `member` allows for the discriminant `field` a
 * tag in `tags` (getLiteralValueFromType form)? False when a value isn't a
 * literal, so a variant whose tag is `string` is never covered. Decided by
 * the member's own property type, through the checker.
 */
function variantTagsReturn(
  checker: ts.TypeChecker,
  member: ts.Type,
  field: string,
  tags: ReadonlySet<string>
): boolean {
  if (!isObjectLike(member)) return false;
  const prop = checker.getPropertyOfType(member, field);
  if (!prop) return false;
  const t = checker.getTypeOfSymbol(prop);
  return (t.isUnion() ? t.types : [t]).every((v) => {
    const key = getLiteralValueFromType(v);
    return key !== undefined && tags.has(key);
  });
}

// ============================================================================
// Wave 5: Dead Arm Elimination (Output Optimization)
// ============================================================================

/**
 * A scrutinee expression that can be dropped without losing side effects:
 * identifiers, `this`, literals and plain property-access chains of those.
 */
function isSideEffectFree(expr: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(expr)) return isSideEffectFree(expr.expression);
  if (ts.isIdentifier(expr)) return true;
  if (expr.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (
    ts.isStringLiteral(expr) ||
    ts.isNumericLiteral(expr) ||
    ts.isNoSubstitutionTemplateLiteral(expr) ||
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isPropertyAccessExpression(expr) && !expr.questionDotToken) {
    return isSideEffectFree(expr.expression);
  }
  if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isNonNullExpression(expr)) {
    return isSideEffectFree(expr.expression);
  }
  return false;
}

/**
 * If the scrutinee is a single literal type, we can emit only the matching
 * arm's result directly — no IIFE, no branching, no checks.
 *
 * Only when that is provably equivalent (deep review #5): the scrutinee has
 * no side effects (it is dropped), every arm up to and including the chosen
 * one is a plain literal or `_` (no bindings, no `.as()`, no `.or()`, no
 * guard, no type-constructor/extractor tests), and the chosen arm is the
 * literal equal to the scrutinee's single value or a `_`.
 */
function tryDirectEmit(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  arms: CaseArm[],
  elseResult: ts.Expression | undefined
): ts.Expression | undefined {
  if (!isSideEffectFree(scrutinee)) return undefined;
  const analysis = getScrutineeAnalysis(ctx, scrutinee);
  if (!analysis) return undefined;

  if (analysis.kind === "literal-union" && analysis.literalMembers?.size === 1) {
    const singleValue = [...analysis.literalMembers][0];
    for (const arm of arms) {
      if (arm.guard || arm.asPattern || arm.alternatives.length > 0) return undefined;
      const pattern = analyzePattern(arm.pattern);
      if (pattern.kind === "wildcard") return arm.result;
      if (pattern.kind !== "literal") return undefined;
      const key = getPatternLiteralKey(pattern);
      if (key === undefined || key === "NaN") return undefined;
      if (key === singleValue) return arm.result;
    }
    if (elseResult !== undefined) return elseResult;
  }

  return undefined;
}

// ============================================================================
// Code Generation
// ============================================================================

/**
 * Map of built-in type constructor names to their `typeof` check strings.
 */
const TYPEOF_MAP: Record<string, string> = {
  String: "string",
  Number: "number",
  Boolean: "boolean",
  BigInt: "bigint",
  Symbol: "symbol",
  Function: "function",
};

/**
 * Generate the IIFE that implements the match expression.
 *
 * For simple cases (single literal + else, no guards), generates a ternary
 * expression instead of a full IIFE for zero-cost output.
 */
export function expandFluentMatch(
  ctx: MacroContext,
  chainExpr: ts.CallExpression,
  rootArgs: readonly ts.Expression[]
): ts.Expression {
  const outerNames = namesInMatch;
  namesInMatch = identifiersIn(chainExpr);
  try {
    return withBuiltinExtractorsFor(ctx, rootArgs[0], () =>
      expandFluentMatchInner(ctx, chainExpr, rootArgs)
    );
  } finally {
    namesInMatch = outerNames;
  }
}

/**
 * Run `fn` with `ctx` as the context extractor names are resolved in.
 * @internal shared with match-switch.ts
 */
export function withBuiltinExtractorsFor<T>(
  ctx: MacroContext,
  _scrutinee: ts.Expression | undefined,
  fn: () => T
): T {
  const prevCtx = extractorContext;
  extractorContext = ctx;
  try {
    return fn();
  } finally {
    extractorContext = prevCtx;
  }
}

function expandFluentMatchInner(
  ctx: MacroContext,
  chainExpr: ts.CallExpression,
  rootArgs: readonly ts.Expression[]
): ts.Expression {
  const { links } = parseChain(chainExpr);
  const scrutinee = rootArgs[0];

  if (!scrutinee) {
    ctx.reportError(chainExpr, "match: requires a scrutinee argument");
    return chainExpr;
  }

  const { arms, elseResult } = parseArms(ctx, links);

  if (arms.length === 0 && elseResult === undefined) {
    ctx.reportError(chainExpr, "match: chain has no .case().then() arms");
    return chainExpr;
  }

  // `.or()` alternatives can't bind names: only one alternative matches, so
  // the others' bindings would be undefined (deep review #15). Bind the whole
  // value with `.as()` instead.
  for (const arm of arms) {
    if (arm.alternatives.length === 0) continue;
    for (const pat of [arm.pattern, ...arm.alternatives]) {
      if (patternHasBindings(analyzePattern(pat))) {
        ctx.reportError(
          pat,
          "match: variable bindings are not supported inside .or() alternatives — use " +
            "literals/_ in each alternative and bind the matched value with .as(name)"
        );
        return chainExpr;
      }
    }
  }

  // A sub-pattern the macro can't compile has no test (buildCondition) and
  // matched anything: `{ k: f(), n }` tested only `"n" in _m`. Report it,
  // as an unsupported top-level pattern is.
  let nestedUnsupported = false;
  for (const arm of arms) {
    // A pattern on its own in `.case()` is reported where the arm is emitted.
    const alone = arm.alternatives.length === 0;
    const parts = [
      ...[arm.pattern, ...arm.alternatives].map((node) => ({ node, top: alone })),
      ...(arm.asPattern ? [{ node: arm.asPattern, top: false }] : []),
    ];
    for (const { node, top } of parts) {
      for (const bad of nestedUnsupportedPatterns(analyzePattern(node), top)) {
        ctx.reportError(
          bad.node,
          bad.reason
            ? `match: ${bad.reason}`
            : `match: unsupported sub-pattern (supported: literals, constants such as enum members, _, ` +
                `identifiers, arrays, objects, type constructors, regex, and extractors)`
        );
        nestedUnsupported = true;
      }
    }
    for (const part of arm.asPattern ? notOnlyNames(arm.asPattern) : []) {
      ctx.reportError(
        part,
        `match: .as() only names what matched, so it can't test \`${part.getText()}\`. Put the test in .case()`
      );
      nestedUnsupported = true;
    }
  }
  if (nestedUnsupported) return chainExpr;

  for (const arm of arms) {
    warnConstantNames(ctx, arm, {
      scrutineeType: getScrutineeType(ctx, scrutinee),
      hasElse: elseResult !== undefined,
      binds: (id) => analyzePattern(id).kind === "variable",
      extractorFor,
      taken: namesInMatch,
    });
  }

  // Wave 5: Exhaustiveness check (type-driven, gracefully degrades)
  checkExhaustiveness(ctx, chainExpr, scrutinee, arms, elseResult !== undefined);

  // Wave 5: Dead arm detection (type-driven)
  checkDeadArms(ctx, chainExpr, scrutinee, arms);

  // Wave 5: Unreachable pattern detection (pattern-driven)
  checkUnreachablePatterns(ctx, arms);

  // Wave 5: Direct emit for single-literal scrutinee types
  const directResult = tryDirectEmit(ctx, scrutinee, arms, elseResult);
  if (directResult !== undefined) return directResult;

  // Wave 5: Switch optimization for 7+ pure literal arms
  if (arms.length >= SWITCH_THRESHOLD && isAllPureLiteralArms(arms)) {
    return generateSwitchIIFE(ctx, chainExpr, scrutinee, arms, elseResult);
  }

  // Literal arms with a terminal value → `x === a ? r1 : x === b ? r2 : r3`
  const chain = tryGenerateConditionalChain(ctx, scrutinee, arms, elseResult);
  if (chain !== undefined) return chain;

  // PEP-019 Wave 3: Discriminant switch for object patterns sharing a discriminant key
  const discMatch = analyzeDiscriminantPattern(arms);
  if (discMatch) {
    return generateDiscriminantSwitchIIFE(ctx, chainExpr, scrutinee, discMatch, arms, elseResult);
  }

  // Nested extractor arms (`Ok(Ok(v))`, `Ok(Err(e))`) → a decision tree
  const tree = tryGenerateDecisionTree(ctx, chainExpr, scrutinee, arms, elseResult);
  if (tree !== undefined) return tree;

  return generateIIFE(ctx, chainExpr, scrutinee, arms, elseResult);
}

/**
 * Compile a match whose arms bind nothing — plain literals (each `.case(lit)`
 * with any number of literal `.or(lit)`s) and extractors with no bindings
 * (`None`, `Nil`, `Some(_)`), no guard, no `.as()` — optionally ending in a
 * `_` arm, to a conditional chain with no IIFE:
 *
 *   match(t).case("a").or("b").then(1).case("c").then(2).else(3)
 *   → t === "a" || t === "b" ? 1 : t === "c" ? 2 : 3
 *   match(o).case(None).then("none").case(Some(_)).then("some")
 *   → o == null ? "none" : "some"
 *
 * This is what a person writes, and what the guide documents
 * (`x === "ok" ? 200 : 500`). Before the Turf case study (Stage 3) only a
 * single arm + `.else()` got it; anything longer became an arrow IIFE — a
 * closure per evaluation — with a dead `throw new MatchError` after a fully
 * covering last arm, which added a runtime import of `@typesugar/std`.
 *
 * Taken only when it is provably equivalent to the IIFE:
 * - The chain ends in a value that needs no throw: `.else()`, a `_` arm, or
 *   an arm after which the arms provably cover the scrutinee's type
 *   ({@link findCoveringArmIndex}; that arm is unconditional, as in the
 *   IIFE). Otherwise the IIFE's MatchError is needed and it is used.
 * - Reading the scrutinee in every test is the same as reading it once: it
 *   is an identifier or `this`, or (literal arms only) it is read by exactly
 *   one test. A property access is not enough — it may be a getter (the
 *   IIFE reads it once into a const). An extractor's test may read it more
 *   than once (`x != null && "left" in x`), so it needs an identifier or
 *   `this`. With no test at all it must be side-effect free, since the chain
 *   would not evaluate it.
 * Arms that bind names need a block for their `const`s, so they keep the IIFE.
 * The results move nowhere (no arrow), so `await`/`yield` in them keep
 * their meaning.
 */
function tryGenerateConditionalChain(
  ctx: MacroContext,
  scrutinee: ts.Expression,
  arms: CaseArm[],
  elseResult: ts.Expression | undefined
): ts.Expression | undefined {
  const f = ctx.factory;
  const tests: { patterns: PatternInfo[]; result: ts.Expression }[] = [];
  let terminal: ts.Expression | undefined;

  let coveringIdx: number | undefined;
  const coveredAt = () => (coveringIdx ??= findCoveringArmIndex(ctx, scrutinee, arms));

  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (arm.guard || arm.asPattern) return undefined;
    const pattern = analyzePattern(arm.pattern);
    if (pattern.kind === "wildcard" && arm.alternatives.length === 0) {
      terminal = arm.result;
      break;
    }
    const patterns = [pattern, ...arm.alternatives.map(analyzePattern)];
    for (const p of patterns) {
      const testOnly =
        p.kind === "literal" ||
        (p.kind === "extractor" &&
          (p.def.kind === "sum-variant" || p.def.kind === "product") &&
          !patternHasBindings(p) &&
          !hasCustomExtractor(p));
      if (!testOnly) return undefined;
    }
    if (coveredAt() === i) {
      terminal = arm.result;
      break;
    }
    tests.push({ patterns, result: arm.result });
  }
  terminal ??= elseResult;
  if (terminal === undefined) return undefined;

  const literalOnly = tests.every((t) => t.patterns.every((p) => p.kind === "literal"));
  const reads = tests.reduce((n, t) => n + t.patterns.length, 0);
  const rereadable = ts.isIdentifier(scrutinee) || scrutinee.kind === ts.SyntaxKind.ThisKeyword;
  if (!rereadable && (reads > 1 || (reads === 1 && !literalOnly))) return undefined;
  if (reads === 0 && !isSideEffectFree(scrutinee)) return undefined;
  // One node per read, as the IIFE path does with its `_m` references; at
  // the declared type, as the IIFE's const is (scrutineeReading).
  const reading = scrutineeReading(ctx, scrutinee);
  const asserted = (e: ts.Expression): ts.Expression => {
    const node = reading.assertion?.();
    return node ? f.createParenthesizedExpression(f.createAsExpression(e, node)) : e;
  };
  const read = (): ts.Expression =>
    asserted(
      !rereadable
        ? scrutinee
        : ts.isIdentifier(scrutinee)
          ? f.createIdentifier(scrutinee.text)
          : f.createThis()
    );

  const skipObjectGuard =
    !literalOnly && isGuaranteedObject(ctx, scrutinee) && !testsHiddenNull(ctx, scrutinee, arms);
  const scrutineeType = literalOnly ? undefined : getScrutineeType(ctx, scrutinee);
  const test = (p: PatternInfo): ts.Expression =>
    p.kind === "literal"
      ? literalCheck(f, read(), p.node)
      : (buildCondition(f, p, read(), skipObjectGuard, scrutineeType) ?? f.createTrue());

  let result = terminal;
  for (let i = tests.length - 1; i >= 0; i--) {
    const condition = tests[i].patterns
      .map(test)
      .reduce((a, b) => f.createBinaryExpression(a, ts.SyntaxKind.BarBarToken, b));
    result = f.createConditionalExpression(
      condition,
      f.createToken(ts.SyntaxKind.QuestionToken),
      tests[i].result,
      f.createToken(ts.SyntaxKind.ColonToken),
      result
    );
  }
  return result;
}

// ============================================================================
// Pattern Code Generation (recursive for nested patterns)
// ============================================================================

/**
 * The expression an extractor's payload position reads: the value itself
 * (`self`), asserted to its payload type when the value's type doesn't
 * narrow to it (`o as unknown as number` for an `@opaque` Option, see
 * `PayloadTyping`), or one of its fields.
 * @internal shared with match-switch.ts
 */
export function payloadAccess(
  f: ts.NodeFactory,
  accessor: ts.Expression,
  field: string,
  typing: PayloadTyping | undefined
): ts.Expression {
  if (field !== SELF_PAYLOAD) return f.createPropertyAccessExpression(accessor, field);
  if (!typing?.selfCast) return accessor;
  return f.createAsExpression(
    f.createAsExpression(accessor, f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)),
    typing.selfCast
  );
}

/** `(x as unknown as T)` where a test uses it as an operand, for the reader. */
function asOperand(f: ts.NodeFactory, e: ts.Expression): ts.Expression {
  return ts.isAsExpression(e) ? f.createParenthesizedExpression(e) : e;
}

/**
 * Collect all variable bindings from a pattern tree (for nested patterns).
 * Returns binding statements that destructure from the given accessor expression.
 * `accessorType` is the accessor's static type when known (the scrutinee's,
 * or an extractor payload's), which types extractor payloads under it.
 */
function collectBindings(
  f: ts.NodeFactory,
  pattern: PatternInfo,
  accessor: ts.Expression,
  accessorType?: ts.Type
): ts.Statement[] {
  switch (pattern.kind) {
    case "variable":
      return [
        f.createVariableStatement(
          undefined,
          f.createVariableDeclarationList(
            [
              f.createVariableDeclaration(
                f.createIdentifier(pattern.name),
                undefined,
                undefined,
                accessor
              ),
            ],
            ts.NodeFlags.Const
          )
        ),
      ];

    case "array":
      return arrayParts(f, pattern, accessor, accessorType).flatMap((part) =>
        collectBindings(f, part.pattern, part.read())
      );

    case "object": {
      const stmts: ts.Statement[] = [];
      const nonRestProps = pattern.properties.filter((p) => !p.isRest);
      const restProp = pattern.properties.find((p) => p.isRest);

      for (const prop of nonRestProps) {
        const propAccess = readField(f, accessor, prop.key);

        if (prop.pattern.kind === "variable") {
          stmts.push(
            f.createVariableStatement(
              undefined,
              f.createVariableDeclarationList(
                [
                  f.createVariableDeclaration(
                    f.createIdentifier(prop.pattern.name),
                    undefined,
                    undefined,
                    propAccess
                  ),
                ],
                ts.NodeFlags.Const
              )
            )
          );
        } else if (prop.pattern.kind === "literal") {
          // Literal match — no binding, already checked via condition
        } else {
          stmts.push(...collectBindings(f, prop.pattern, propAccess));
        }
      }

      if (restProp && restProp.pattern.kind === "variable") {
        const excludeKeys = nonRestProps.map((p) => p.key);
        const restName = restProp.pattern.name;

        const bindingElements = [
          ...excludeKeys.map((k, i) =>
            isIdentifierName(k)
              ? f.createBindingElement(undefined, k, `_excl_${restName}_${i}`)
              : f.createBindingElement(
                  undefined,
                  f.createStringLiteral(k),
                  `_excl_${restName}_${i}`
                )
          ),
          f.createBindingElement(
            f.createToken(ts.SyntaxKind.DotDotDotToken),
            undefined,
            f.createIdentifier(restName)
          ),
        ];

        stmts.push(
          f.createVariableStatement(
            undefined,
            f.createVariableDeclarationList(
              [
                f.createVariableDeclaration(
                  f.createObjectBindingPattern(bindingElements),
                  undefined,
                  undefined,
                  accessor
                ),
              ],
              ts.NodeFlags.Const
            )
          )
        );
      }

      return stmts;
    }

    case "type-constructor":
      return collectBindings(f, pattern.binding, accessor, accessorType);

    case "extractor": {
      const { def, bindings } = pattern;
      const stmts: ts.Statement[] = [];

      if (def.kind === "sum-variant") {
        const payloadFields = def.payloadFields ?? [];
        const typing = accessorType && def.payloadTyping?.(accessorType);
        for (let i = 0; i < bindings.length; i++) {
          const binding = bindings[i];
          const field = payloadFields[i];
          if (field === undefined) continue;
          stmts.push(
            ...collectBindings(
              f,
              binding,
              payloadAccess(f, accessor, field, typing),
              typing?.types[i]
            )
          );
        }
      } else if (def.kind === "product") {
        const fields = def.productFields ?? [];
        for (let i = 0; i < bindings.length; i++) {
          const binding = bindings[i];
          const field = fields[i];
          if (!field) continue;
          const fieldAccess = f.createPropertyAccessExpression(accessor, field);
          stmts.push(...collectBindings(f, binding, fieldAccess));
        }
      } else if (def.kind === "custom") {
        // At an arm's top level generateCustomExtractorArm binds instead.
        const temp = pattern.extraction?.temp;
        if (temp !== undefined) {
          for (const part of extractedParts(f, pattern, () => f.createIdentifier(temp))) {
            stmts.push(...collectBindings(f, part.pattern, part.read()));
          }
        }
      }

      return stmts;
    }

    case "regex":
      return [];

    default:
      return [];
  }
}

/**
 * `v != null` and `(typeof v === "object" || typeof v === "function")`: can
 * `v` have the fields of an object pattern? A function with them
 * (`Object.assign(() => 1, { kind: "a" })`, a Redux action creator) has the
 * type they test, so it matches, and coverage can trust the types.
 */
function objectTests(f: ts.NodeFactory, v: ts.Expression): [ts.Expression, ts.Expression] {
  const typeIs = (t: string) =>
    f.createBinaryExpression(
      f.createTypeOfExpression(v),
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      f.createStringLiteral(t)
    );
  return [
    f.createBinaryExpression(v, ts.SyntaxKind.ExclamationEqualsToken, f.createNull()),
    f.createParenthesizedExpression(
      f.createBinaryExpression(typeIs("object"), ts.SyntaxKind.BarBarToken, typeIs("function"))
    ),
  ];
}

/** `v.key`, or `v["key"]` when the key is not an identifier. */
function readField(f: ts.NodeFactory, v: ts.Expression, key: string): ts.Expression {
  return isIdentifierName(key)
    ? f.createPropertyAccessExpression(v, key)
    : f.createElementAccessExpression(v, f.createStringLiteral(key));
}

/**
 * `p`, an arm's object pattern, with the fields its tag guarantees marked as
 * present, and the tag first: its test narrows the value for the others.
 */
function withTaggedFields(
  ctx: MacroContext,
  /** The variants the value is read as. */
  members: readonly ts.Type[] | undefined,
  p: PatternInfo
): PatternInfo {
  if (p.kind !== "object" || !members) return p;
  for (const tag of p.properties) {
    const key = tag.isRest ? undefined : getPatternLiteralKey(tag.pattern);
    if (key === undefined) continue;
    const present = fieldsTheTagGuarantees(ctx.typeChecker, members, tag.key, key);
    if (!present) continue;
    const others = p.properties
      .filter((prop) => prop !== tag)
      .map((prop) => (!prop.isRest && present.has(prop.key) ? { ...prop, present: true } : prop));
    return { ...p, properties: [tag, ...others] };
  }
  return p;
}

/**
 * Build the structural condition expression for a pattern.
 * Returns undefined for patterns that always match (wildcard, variable).
 */
/** @internal shared with match-switch.ts */
export function buildCondition(
  f: ts.NodeFactory,
  pattern: PatternInfo,
  accessor: ts.Expression,
  skipObjectGuard = false,
  accessorType?: ts.Type
): ts.Expression | undefined {
  switch (pattern.kind) {
    case "literal":
      return literalCheck(f, accessor, pattern.node);

    case "wildcard":
    case "variable":
      return undefined;

    case "array": {
      const parts: ts.Expression[] = [];

      // Array.isArray(accessor)
      parts.push(
        f.createCallExpression(
          f.createPropertyAccessExpression(f.createIdentifier("Array"), "isArray"),
          undefined,
          [accessor]
        )
      );

      const elements = arrayParts(f, pattern, accessor, accessorType);
      const fixed = elements.filter((e) => !e.isRest).length;
      const hasRest = fixed < elements.length;

      // Length check
      if (!hasRest || fixed > 0) {
        parts.push(
          f.createBinaryExpression(
            f.createPropertyAccessExpression(accessor, "length"),
            hasRest ? ts.SyntaxKind.GreaterThanEqualsToken : ts.SyntaxKind.EqualsEqualsEqualsToken,
            f.createNumericLiteral(fixed)
          )
        );
      }

      for (const element of elements) {
        const nested = buildCondition(f, element.pattern, element.read());
        if (nested) parts.push(nested);
      }

      return parts.reduce((a, b) =>
        f.createBinaryExpression(a, ts.SyntaxKind.AmpersandAmpersandToken, b)
      );
    }

    case "object": {
      const parts: ts.Expression[] = [];
      const nonRestProps = pattern.properties.filter((p) => !p.isRest);

      if (!skipObjectGuard) {
        parts.push(...objectTests(f, accessor));
      }

      for (const prop of nonRestProps) {
        if (!prop.present) {
          parts.push(
            f.createBinaryExpression(
              f.createStringLiteral(prop.key),
              ts.SyntaxKind.InKeyword,
              accessor
            )
          );
        }

        if (prop.pattern.kind === "literal") {
          parts.push(literalCheck(f, readField(f, accessor, prop.key), prop.pattern.node));
        } else if (prop.pattern.kind !== "wildcard" && prop.pattern.kind !== "variable") {
          const nested = buildCondition(f, prop.pattern, readField(f, accessor, prop.key));
          if (nested) parts.push(nested);
        }
      }

      if (parts.length === 0) return undefined;
      return parts.reduce((a, b) =>
        f.createBinaryExpression(a, ts.SyntaxKind.AmpersandAmpersandToken, b)
      );
    }

    case "type-constructor": {
      // Constructor test AND the inner pattern's own test — `Array([x, y])`
      // must check the length, `Number(5)` the value (deep review #14).
      const ctorCheck = buildTypeConstructorCheck(f, pattern.constructorName, accessor);
      const inner = patternCoversAll(pattern.binding)
        ? undefined
        : buildCondition(f, pattern.binding, accessor, false, accessorType);
      return inner
        ? f.createBinaryExpression(ctorCheck, ts.SyntaxKind.AmpersandAmpersandToken, inner)
        : ctorCheck;
    }

    case "extractor": {
      const { def, bindings } = pattern;

      if (def.kind === "sum-variant" && def.test) {
        const nullCmp = (op: ts.BinaryOperator) =>
          f.createBinaryExpression(accessor, op, f.createNull());
        const parts: ts.Expression[] = [];
        if (def.test === "not-null") {
          parts.push(nullCmp(ts.SyntaxKind.ExclamationEqualsToken));
        } else if (def.test === "null") {
          parts.push(nullCmp(ts.SyntaxKind.EqualsEqualsToken));
        } else if (def.test === "always") {
          // a product type: every value matches; only the payload's own tests apply
        } else {
          // `in` throws on primitives: test for an object first (#14).
          if (!skipObjectGuard) {
            parts.push(
              nullCmp(ts.SyntaxKind.ExclamationEqualsToken),
              f.createBinaryExpression(
                f.createTypeOfExpression(accessor),
                ts.SyntaxKind.EqualsEqualsEqualsToken,
                f.createStringLiteral("object")
              )
            );
          }
          parts.push(
            f.createBinaryExpression(
              f.createStringLiteral(def.test.hasKey),
              ts.SyntaxKind.InKeyword,
              accessor
            )
          );
        }
        const payloadFields = def.payloadFields ?? [];
        const typing = accessorType && def.payloadTyping?.(accessorType);
        for (let i = 0; i < bindings.length; i++) {
          const binding = bindings[i];
          const field = payloadFields[i];
          if (field === undefined || binding.kind === "wildcard" || binding.kind === "variable")
            continue;
          const nested = buildCondition(
            f,
            binding,
            asOperand(f, payloadAccess(f, accessor, field, typing)),
            false,
            typing?.types[i]
          );
          if (nested) parts.push(nested);
        }
        if (parts.length === 0) return undefined;
        return parts.reduce((a, b) =>
          f.createBinaryExpression(a, ts.SyntaxKind.AmpersandAmpersandToken, b)
        );
      }

      if (def.kind === "sum-variant") {
        const discField = def.discriminantField ?? "_tag";
        const discValue = def.discriminantValue;

        const discCheck = f.createBinaryExpression(
          f.createPropertyAccessExpression(accessor, discField),
          ts.SyntaxKind.EqualsEqualsEqualsToken,
          typeof discValue === "boolean"
            ? discValue
              ? f.createTrue()
              : f.createFalse()
            : f.createStringLiteral(discValue as string)
        );

        // `null._tag` throws: guard nullish scrutinees (`Option | null`, #14)
        // unless the type proves the scrutinee is an object.
        const parts: ts.Expression[] = skipObjectGuard
          ? [discCheck]
          : [
              f.createBinaryExpression(
                accessor,
                ts.SyntaxKind.ExclamationEqualsToken,
                f.createNull()
              ),
              discCheck,
            ];

        // Recurse into nested patterns on payload fields
        const payloadFields = def.payloadFields ?? [];
        const typing = accessorType && def.payloadTyping?.(accessorType);
        for (let i = 0; i < bindings.length; i++) {
          const binding = bindings[i];
          const field = payloadFields[i];
          if (field === undefined || binding.kind === "wildcard" || binding.kind === "variable")
            continue;
          const nested = buildCondition(
            f,
            binding,
            asOperand(f, payloadAccess(f, accessor, field, typing)),
            false,
            typing?.types[i]
          );
          if (nested) parts.push(nested);
        }

        return parts.reduce((a, b) =>
          f.createBinaryExpression(a, ts.SyntaxKind.AmpersandAmpersandToken, b)
        );
      }

      if (def.kind === "product") {
        // Inlined structural check: verify all required fields exist. `in`
        // throws on primitives, so test for an object first (#14).
        const fields = def.productFields ?? [];
        const checks: ts.Expression[] = skipObjectGuard
          ? []
          : [
              f.createBinaryExpression(
                f.createTypeOfExpression(accessor),
                ts.SyntaxKind.EqualsEqualsEqualsToken,
                f.createStringLiteral("object")
              ),
              f.createBinaryExpression(
                accessor,
                ts.SyntaxKind.ExclamationEqualsEqualsToken,
                f.createNull()
              ),
            ];
        checks.push(
          ...fields.map((field) =>
            f.createBinaryExpression(
              f.createStringLiteral(field),
              ts.SyntaxKind.InKeyword,
              accessor
            )
          )
        );

        // Recurse into nested patterns
        for (let i = 0; i < bindings.length; i++) {
          const binding = bindings[i];
          const field = fields[i];
          if (!field || binding.kind === "wildcard" || binding.kind === "variable") continue;
          const nested = buildCondition(
            f,
            binding,
            f.createPropertyAccessExpression(accessor, field)
          );
          if (nested) checks.push(nested);
        }

        if (checks.length === 0) return undefined;
        return checks.reduce((a, b) =>
          f.createBinaryExpression(a, ts.SyntaxKind.AmpersandAmpersandToken, b)
        );
      }

      // Custom: `(_ext = instance.extract(v)) !== undefined`, then what the
      // arguments test in the result.
      const { extraction } = pattern;
      if (!extraction) {
        throw new Error(`match: ${pattern.extractorName}(...) was not prepared for a nested test`);
      }
      const { temp } = extraction;
      const call = f.createCallExpression(
        f.createPropertyAccessExpression(extraction.instance(), "extract"),
        undefined,
        [accessor]
      );
      const extracted = f.createBinaryExpression(
        temp === undefined
          ? call
          : f.createParenthesizedExpression(f.createAssignment(f.createIdentifier(temp), call)),
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
        f.createIdentifier("undefined")
      );
      const inner =
        temp === undefined
          ? []
          : extractedParts(f, pattern, () => f.createIdentifier(temp)).flatMap(
              (part) => buildCondition(f, part.pattern, part.read()) ?? []
            );
      return [extracted, ...inner].reduce((a, b) =>
        f.createBinaryExpression(a, ts.SyntaxKind.AmpersandAmpersandToken, b)
      );
    }

    case "regex":
      // A regex literal is a new object each time it is evaluated, so a `g` or
      // `y` flag carries no `lastIndex` from one test to the next.
      return f.createBinaryExpression(
        f.createBinaryExpression(
          f.createTypeOfExpression(accessor),
          ts.SyntaxKind.EqualsEqualsEqualsToken,
          f.createStringLiteral("string")
        ),
        ts.SyntaxKind.AmpersandAmpersandToken,
        f.createCallExpression(f.createPropertyAccessExpression(pattern.node, "test"), undefined, [
          accessor,
        ])
      );

    case "unsupported":
      // Reported before anything is emitted (nestedUnsupportedPatterns).
      return undefined;
  }
}

/** A sub-pattern and the expression it reads. `read` gives a fresh node. */
interface PatternPart {
  pattern: PatternInfo;
  read: () => ts.Expression;
}

/** The elements of `p`, whose rest continues it when that is an array pattern: `[a, ...[b, c]]` is `[a, b, c]`. */
function withoutNestedRests(p: PatternInfo & { kind: "array" }): ArrayElementPattern[] {
  return p.elements.flatMap((e) =>
    e.isRest && e.pattern.kind === "array" ? withoutNestedRests(e.pattern) : [e]
  );
}

/** The length of every value of `type`, null and undefined aside, if it is a tuple with one length. */
function tupleLength(type: ts.Type | undefined): number | undefined {
  const checker = extractorContext?.typeChecker;
  if (!checker || !type) return undefined;
  const lengths = new Set(
    (type.isUnion() ? type.types : [type])
      .filter((t) => !nullishKeyOfType(t))
      .map((t) => {
        if (!checker.isTupleType(t)) return undefined;
        const { combinedFlags, minLength, fixedLength } = (t as ts.TypeReference)
          .target as ts.TupleType;
        const oneLength = !(combinedFlags & ts.ElementFlags.Variable) && minLength === fixedLength;
        return oneLength ? fixedLength : undefined;
      })
  );
  return lengths.size === 1 ? [...lengths][0] : undefined;
}

/**
 * The parts of an array pattern on `accessor`. An element after the rest is
 * read from the end: `x[x.length - 1]`, or `x[2]` on a triple, which keeps
 * the element's own type.
 */
function arrayParts(
  f: ts.NodeFactory,
  pattern: PatternInfo & { kind: "array" },
  accessor: ts.Expression,
  accessorType: ts.Type | undefined
): (PatternPart & { isRest: boolean })[] {
  const elements = withoutNestedRests(pattern);
  const length = tupleLength(accessorType);
  const restAt = elements.findIndex((e) => e.isRest);
  const after = restAt === -1 ? 0 : elements.length - 1 - restAt;
  return elements.map((e, i) => ({
    ...e,
    read: () => {
      if (e.isRest) {
        const bounds = [f.createNumericLiteral(restAt)] as ts.Expression[];
        if (after > 0) {
          bounds.push(
            f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, f.createNumericLiteral(after))
          );
        }
        return f.createCallExpression(
          f.createPropertyAccessExpression(accessor, "slice"),
          undefined,
          bounds
        );
      }
      return f.createElementAccessExpression(
        accessor,
        restAt === -1 || i < restAt
          ? f.createNumericLiteral(i)
          : length !== undefined && length >= elements.length - 1
            ? f.createNumericLiteral(length - (elements.length - i))
            : f.createBinaryExpression(
                f.createPropertyAccessExpression(accessor, "length"),
                ts.SyntaxKind.MinusToken,
                f.createNumericLiteral(elements.length - i)
              )
      );
    },
  }));
}

/** A custom extractor's arguments: one reads the whole result, several read its elements. */
function extractedParts(
  f: ts.NodeFactory,
  pattern: ExtractorPattern,
  result: () => ts.Expression
): PatternPart[] {
  return pattern.bindings.map((binding, i) => ({
    pattern: binding,
    read: () =>
      pattern.bindings.length === 1 ? result() : f.createElementAccessExpression(result(), i),
  }));
}

/**
 * Give every custom extractor in `pattern` the {@link Extraction} its test
 * needs, and return the variables to declare before that test.
 */
function hoistExtractions(ctx: MacroContext, pattern: PatternInfo): ts.Statement[] {
  const f = ctx.factory;
  switch (pattern.kind) {
    case "array":
      return pattern.elements.flatMap((e) => hoistExtractions(ctx, e.pattern));
    case "object":
      return pattern.properties.flatMap((p) => hoistExtractions(ctx, p.pattern));
    case "type-constructor":
      return hoistExtractions(ctx, pattern.binding);
    case "extractor": {
      const nested = pattern.bindings.flatMap((b) => hoistExtractions(ctx, b));
      if (pattern.def.kind !== "custom") return nested;
      const instance = () => extractorInstance(ctx, pattern);
      if (pattern.bindings.every((b) => b.kind === "wildcard")) {
        pattern.extraction = { instance };
        return nested;
      }
      const temp = shortName(ctx, "_ext");
      pattern.extraction = { instance, temp: temp.text };
      return [
        f.createVariableStatement(
          undefined,
          f.createVariableDeclarationList([f.createVariableDeclaration(temp)], ts.NodeFlags.Let)
        ),
        ...nested,
      ];
    }
    default:
      return [];
  }
}

/** The `Destructure` instance a custom extractor's `extract` is called on. */
function extractorInstance(ctx: MacroContext, pattern: ExtractorPattern): ts.Expression {
  return pattern.def.instance?.(ctx) ?? ctx.factory.createIdentifier(pattern.extractorName);
}

/** `statements` after the `declarations` they use, in a block when there are any. */
function withDeclarations(
  f: ts.NodeFactory,
  declarations: ts.Statement[],
  statements: ts.Statement[]
): ts.Statement[] {
  return declarations.length === 0
    ? statements
    : [f.createBlock([...declarations, ...statements], true)];
}

/** `typeof`/`instanceof`/`Array.isArray` test for a type-constructor pattern. */
function buildTypeConstructorCheck(
  f: ts.NodeFactory,
  constructorName: string,
  accessor: ts.Expression
): ts.Expression {
  if (constructorName in TYPEOF_MAP) {
    return f.createBinaryExpression(
      f.createTypeOfExpression(accessor),
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      f.createStringLiteral(TYPEOF_MAP[constructorName])
    );
  }

  if (constructorName === "Object") {
    return f.createBinaryExpression(
      f.createBinaryExpression(
        f.createTypeOfExpression(accessor),
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        f.createStringLiteral("object")
      ),
      ts.SyntaxKind.AmpersandAmpersandToken,
      f.createBinaryExpression(accessor, ts.SyntaxKind.ExclamationEqualsToken, f.createNull())
    );
  }

  if (constructorName === "Array") {
    return f.createCallExpression(
      f.createPropertyAccessExpression(f.createIdentifier("Array"), "isArray"),
      undefined,
      [accessor]
    );
  }

  // Default: instanceof check for user-defined or other built-in classes
  return f.createBinaryExpression(
    accessor,
    ts.SyntaxKind.InstanceOfKeyword,
    f.createIdentifier(constructorName)
  );
}

// ============================================================================
// AS Pattern Binding Helper
// ============================================================================

/**
 * Generate binding statements for an `.as()` pattern.
 * For identifiers: `const p = accessor;`
 * For array patterns: destructure from accessor (used for regex capture groups).
 */
function generateAsBindings(
  f: ts.NodeFactory,
  asPattern: ts.Expression,
  accessor: ts.Expression
): ts.Statement[] {
  if (ts.isIdentifier(asPattern)) {
    if (asPattern.text === "_") return [];
    return [
      f.createVariableStatement(
        undefined,
        f.createVariableDeclarationList(
          [
            f.createVariableDeclaration(
              f.createIdentifier(asPattern.text),
              undefined,
              undefined,
              accessor
            ),
          ],
          ts.NodeFlags.Const
        )
      ),
    ];
  }

  // Array/object AS patterns — analyze and collect bindings
  const analyzed = analyzePattern(asPattern);
  return collectBindings(f, analyzed, accessor);
}

// ============================================================================
// OR Pattern Generation
// ============================================================================

/**
 * Generate statements for an OR pattern arm: `.case(A).or(B).or(C).then(result)`
 * Produces: `if (condA || condB || condC) return result;`
 *
 * If any alternative always matches (a wildcard, an `always` extractor), the
 * entire OR is unconditional. Variable bindings inside OR alternatives are not
 * supported — only literals and wildcards are valid OR operands.
 */
function generateOrArmStatements(
  ctx: MacroContext,
  f: ts.NodeFactory,
  arm: CaseArm,
  members: readonly ts.Type[] | undefined,
  scrutineeRef: ts.Expression,
  skipObjectGuard = false,
  scrutineeType?: ts.Type
): ts.Statement[] {
  const allPatterns = [arm.pattern, ...arm.alternatives];
  const declarations: ts.Statement[] = [];
  const conditions: ts.Expression[] = [];
  let hasUnconditional = false;

  for (const pat of allPatterns) {
    const analyzed = withTaggedFields(ctx, members, analyzePattern(pat));
    if (patternCoversAll(analyzed)) {
      hasUnconditional = true;
      break;
    }
    declarations.push(...hoistExtractions(ctx, analyzed));
    const cond = buildCondition(f, analyzed, scrutineeRef, skipObjectGuard, scrutineeType);
    if (!cond) {
      hasUnconditional = true;
      break;
    }
    conditions.push(cond);
  }

  // `.as()` bindings are emitted before the guard so the guard and result
  // can see them (deep review #15). Bindings INSIDE alternatives are
  // rejected up front in expandFluentMatch.
  const body: ts.Statement[] = arm.asPattern
    ? generateAsBindings(f, arm.asPattern, scrutineeRef)
    : [];
  body.push(
    arm.guard
      ? f.createIfStatement(arm.guard, f.createReturnStatement(arm.result))
      : f.createReturnStatement(arm.result)
  );
  const bodyStmt = body.length === 1 ? body[0] : f.createBlock(body, true);

  if (hasUnconditional) {
    return [bodyStmt];
  }

  const combined = conditions.reduce((a, b) =>
    f.createBinaryExpression(a, ts.SyntaxKind.BarBarToken, b)
  );

  if (arm.guard && !arm.asPattern) {
    const check = f.createBinaryExpression(
      f.createParenthesizedExpression(combined),
      ts.SyntaxKind.AmpersandAmpersandToken,
      arm.guard
    );
    return withDeclarations(f, declarations, [
      f.createIfStatement(check, f.createReturnStatement(arm.result)),
    ]);
  }

  return withDeclarations(f, declarations, [f.createIfStatement(combined, bodyStmt)]);
}

// ============================================================================
// Regex Pattern Generation
// ============================================================================

/**
 * Generate statements for a regex pattern arm:
 * `.case(/regex/).as([_, user, domain]).then({ user, domain })`
 *
 * Produces:
 * ```
 * {
 *   const __r = __m.match(/regex/);
 *   if (__r !== null) {
 *     const [_, user, domain] = __r;
 *     return { user, domain };
 *   }
 * }
 * ```
 */
function generateRegexArmStatements(
  ctx: MacroContext,
  f: ts.NodeFactory,
  pattern: PatternInfo & { kind: "regex" },
  arm: CaseArm,
  scrutineeRef: ts.Expression
): ts.Statement[] {
  const regexResultId = shortName(ctx, "_r");

  // const __r = typeof __m === "string" ? __m.match(/regex/) : null;
  // (non-strings have no .match — deep review #14)
  const matchCall = f.createConditionalExpression(
    f.createBinaryExpression(
      f.createTypeOfExpression(scrutineeRef),
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      f.createStringLiteral("string")
    ),
    f.createToken(ts.SyntaxKind.QuestionToken),
    f.createCallExpression(f.createPropertyAccessExpression(scrutineeRef, "match"), undefined, [
      pattern.node,
    ]),
    f.createToken(ts.SyntaxKind.ColonToken),
    f.createNull()
  );
  const regexDecl = f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList(
      [f.createVariableDeclaration(regexResultId, undefined, undefined, matchCall)],
      ts.NodeFlags.Const
    )
  );

  const regexRef = f.createIdentifier(regexResultId.text);

  // Inner body: AS bindings from regex result + guard + return
  const innerBody: ts.Statement[] = [];

  if (arm.asPattern) {
    innerBody.push(...generateAsBindings(f, arm.asPattern, regexRef));
  }

  if (arm.guard) {
    innerBody.push(f.createIfStatement(arm.guard, f.createReturnStatement(arm.result)));
  } else {
    innerBody.push(f.createReturnStatement(arm.result));
  }

  // if (__r !== null) { ... }
  const nullCheck = f.createBinaryExpression(
    regexRef,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    f.createNull()
  );
  const ifStmt = f.createIfStatement(nullCheck, f.createBlock(innerBody, true));

  return [f.createBlock([regexDecl, ifStmt], true)];
}

// ============================================================================
// Custom Extractor Arm Generation
// ============================================================================

/**
 * Generate statements for a custom Destructure extractor pattern.
 * Calls `extract(scrutinee)` once, checks for undefined and the arguments'
 * own tests, then binds.
 *
 * Generated shape:
 * ```
 * {
 *   const __ext = ExtractorName.extract(__m);
 *   if (__ext !== undefined) { // && the arguments' own tests
 *     // bindings from nested patterns applied to __ext
 *     return result;
 *   }
 * }
 * ```
 */
function generateCustomExtractorArm(
  ctx: MacroContext,
  f: ts.NodeFactory,
  pattern: PatternInfo & { kind: "extractor" },
  scrutineeRef: ts.Expression,
  guard: ts.Expression | undefined,
  result: ts.Expression,
  asBindings: ts.Statement[]
): ts.Statement[] {
  const tempName = shortName(ctx, "_ext");

  // const _ext = destructureX.extract(_m) — the Destructure instance, called once
  const extractCall = f.createCallExpression(
    f.createPropertyAccessExpression(extractorInstance(ctx, pattern), "extract"),
    undefined,
    [scrutineeRef]
  );
  const extDecl = f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList(
      [f.createVariableDeclaration(tempName, undefined, undefined, extractCall)],
      ts.NodeFlags.Const
    )
  );

  const extRef = () => f.createIdentifier(tempName.text);
  const parts = extractedParts(f, pattern, extRef);
  const declarations = parts.flatMap((part) => hoistExtractions(ctx, part.pattern));

  // _ext !== undefined, and what the arguments test, before anything is read
  const condition = [
    f.createBinaryExpression(
      extRef(),
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
      f.createIdentifier("undefined")
    ) as ts.Expression,
    ...parts.flatMap((part) => buildCondition(f, part.pattern, part.read()) ?? []),
  ].reduce((a, b) => f.createBinaryExpression(a, ts.SyntaxKind.AmpersandAmpersandToken, b));

  const returned = f.createReturnStatement(result);
  const body = f.createBlock(
    [
      ...asBindings,
      ...parts.flatMap((part) => collectBindings(f, part.pattern, part.read())),
      guard ? f.createIfStatement(guard, returned) : returned,
    ],
    true
  );

  return [f.createBlock([extDecl, ...declarations, f.createIfStatement(condition, body)], true)];
}

// ============================================================================
// Arm Statement Generation
// ============================================================================

/**
 * Generate statements for a single match arm (pattern + optional guard + result).
 * Handles all pattern kinds including array, object, nested, type-constructor,
 * and extractor patterns. Supports optional AS pattern binding.
 */
function generateArmStatements(
  ctx: MacroContext,
  f: ts.NodeFactory,
  pattern: PatternInfo,
  scrutineeRef: ts.Expression,
  guard: ts.Expression | undefined,
  result: ts.Expression,
  asPattern?: ts.Expression,
  skipObjectGuard = false,
  scrutineeType?: ts.Type
): ts.Statement[] {
  const asBindings = asPattern ? generateAsBindings(f, asPattern, scrutineeRef) : [];

  switch (pattern.kind) {
    case "literal": {
      const condition = literalCheck(f, scrutineeRef, pattern.node);
      if (asBindings.length > 0) {
        const bodyStatements: ts.Statement[] = [...asBindings];
        if (guard) {
          bodyStatements.push(f.createIfStatement(guard, f.createReturnStatement(result)));
        } else {
          bodyStatements.push(f.createReturnStatement(result));
        }
        return [f.createIfStatement(condition, f.createBlock(bodyStatements, true))];
      }
      const check = guard
        ? f.createBinaryExpression(condition, ts.SyntaxKind.AmpersandAmpersandToken, guard)
        : condition;
      return [f.createIfStatement(check, f.createReturnStatement(result))];
    }

    case "wildcard": {
      if (asBindings.length > 0) {
        const bodyStatements: ts.Statement[] = [...asBindings];
        if (guard) {
          bodyStatements.push(f.createIfStatement(guard, f.createReturnStatement(result)));
        } else {
          bodyStatements.push(f.createReturnStatement(result));
        }
        return [f.createBlock(bodyStatements, true)];
      }
      if (guard) {
        return [f.createIfStatement(guard, f.createReturnStatement(result))];
      }
      return [f.createReturnStatement(result)];
    }

    case "variable": {
      const binding = f.createVariableStatement(
        undefined,
        f.createVariableDeclarationList(
          [
            f.createVariableDeclaration(
              f.createIdentifier(pattern.name),
              undefined,
              undefined,
              scrutineeRef
            ),
          ],
          ts.NodeFlags.Const
        )
      );
      const bodyStatements: ts.Statement[] = [...asBindings, binding];
      if (guard) {
        bodyStatements.push(f.createIfStatement(guard, f.createReturnStatement(result)));
      } else {
        bodyStatements.push(f.createReturnStatement(result));
      }
      return [f.createBlock(bodyStatements, true)];
    }

    case "array":
    case "object":
    case "type-constructor": {
      const declarations = hoistExtractions(ctx, pattern);
      const condition = buildCondition(f, pattern, scrutineeRef, skipObjectGuard, scrutineeType);
      const bindings = collectBindings(f, pattern, scrutineeRef, scrutineeType);

      const bodyStatements: ts.Statement[] = [...asBindings, ...bindings];
      if (guard) {
        bodyStatements.push(f.createIfStatement(guard, f.createReturnStatement(result)));
      } else {
        bodyStatements.push(f.createReturnStatement(result));
      }

      const body = f.createBlock(bodyStatements, true);

      if (condition) {
        return withDeclarations(f, declarations, [f.createIfStatement(condition, body)]);
      }
      return [body];
    }

    case "extractor": {
      const { def } = pattern;

      if (def.kind === "custom") {
        return generateCustomExtractorArm(ctx, f, pattern, scrutineeRef, guard, result, asBindings);
      }

      // Sum-variant and product extractors: inlined structural checks (zero-cost)
      const declarations = hoistExtractions(ctx, pattern);
      const condition = buildCondition(f, pattern, scrutineeRef, skipObjectGuard, scrutineeType);
      const bindings = collectBindings(f, pattern, scrutineeRef, scrutineeType);

      const bodyStatements: ts.Statement[] = [...asBindings, ...bindings];
      if (guard) {
        bodyStatements.push(f.createIfStatement(guard, f.createReturnStatement(result)));
      } else {
        bodyStatements.push(f.createReturnStatement(result));
      }

      const body = f.createBlock(bodyStatements, true);
      if (condition) {
        return withDeclarations(f, declarations, [f.createIfStatement(condition, body)]);
      }
      return [body];
    }

    case "regex":
      // Handled separately via generateRegexArmStatements
      return [];

    case "unsupported":
      ctx.reportError(
        pattern.node,
        pattern.reason
          ? `match: ${pattern.reason}`
          : `match: unsupported pattern kind (only literals, constants such as enum members, _, identifiers, arrays, objects, type constructors, regex, and extractors supported)`
      );
      return [];
  }
}

// ============================================================================
// IIFE Generation
// ============================================================================

/**
 * Check if a type is guaranteed to be a non-null object (no null, undefined, or primitives).
 * When true, per-arm `typeof === "object" && != null` guards can be skipped.
 */
/** @internal shared with match-switch.ts */
export function isGuaranteedObject(ctx: MacroContext, scrutinee: ts.Expression): boolean {
  return isGuaranteedObjectType(ctx.typeChecker, getScrutineeType(ctx, scrutinee));
}

/** {@link isGuaranteedObject}, for a type (an extractor payload's, in the decision tree). */
export function isGuaranteedObjectType(
  checker: ts.TypeChecker,
  type: ts.Type | undefined
): boolean {
  if (!type || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return false;
  // A string inhabits `{}` and `{ length: number }` (re-review of #121).
  if (primitiveCanInhabit(checker, type)) return false;

  const checkSingleType = (t: ts.Type): boolean => {
    if (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return false;
    if (
      t.flags &
      (ts.TypeFlags.String |
        ts.TypeFlags.Number |
        ts.TypeFlags.BigInt |
        ts.TypeFlags.Boolean |
        ts.TypeFlags.StringLiteral |
        ts.TypeFlags.NumberLiteral |
        ts.TypeFlags.BigIntLiteral |
        ts.TypeFlags.BooleanLiteral)
    )
      return false;
    if (t.flags & ts.TypeFlags.Object) return true;
    if (t.isUnion()) return t.types.every(checkSingleType);
    // A branded primitive (`string & { __brand }`) is a primitive at run
    // time: any primitive part makes the intersection one (review of #121).
    if (t.isIntersection()) {
      return !t.types.some(mayBePrimitivePart) && t.types.some(checkSingleType);
    }
    return false;
  };
  return checkSingleType(type);
}

/**
 * Append the statements of a branch that needs no test, in a block of their
 * own when they declare a name the statements before them use:
 * `const _m = find(x); const x = _m;` reads `x` before it is initialized.
 */
function pushInScope(f: ts.NodeFactory, statements: ts.Statement[], tail: ts.Statement[]): void {
  const declared = declaredNames(tail);
  if (declared.size > 0 && statements.some((s) => usesName(s, declared))) {
    statements.push(f.createBlock(tail, true));
  } else {
    statements.push(...tail);
  }
}

/** The names `statements` declare with `const`/`let`, not looking into blocks. */
function declaredNames(statements: readonly ts.Statement[]): Set<string> {
  const names = new Set<string>();
  const add = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.add(name.text);
    else for (const e of name.elements) if (ts.isBindingElement(e)) add(e.name);
  };
  for (const s of statements) {
    if (ts.isVariableStatement(s)) s.declarationList.declarations.forEach((d) => add(d.name));
  }
  return names;
}

/** Does `node` use one of `names` from outside itself? A member name (`o.x`, `{ x: 1 }`) doesn't. */
function usesName(node: ts.Node, names: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(node)) return names.has(node.text);
  if (ts.isPropertyAccessExpression(node)) return usesName(node.expression, names);
  if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
    return usesName(node.initializer, names);
  }
  let free = names;
  if (ts.isBlock(node)) {
    const own = declaredNames(node.statements);
    free = new Set([...names].filter((n) => !own.has(n)));
    if (free.size === 0) return false;
  }
  return ts.forEachChild(node, (child) => usesName(child, free)) ?? false;
}

function generateIIFE(
  ctx: MacroContext,
  chainExpr: ts.Expression,
  scrutinee: ts.Expression,
  arms: CaseArm[],
  elseResult: ts.Expression | undefined
): ts.Expression {
  const f = ctx.factory;
  const scrutineeName = scrutineeShortName(ctx, scrutinee);

  const statements: ts.Statement[] = [];

  // Skip per-arm typeof/null guards when scrutinee is guaranteed to be a non-null object
  const skipObjectGuard =
    isGuaranteedObject(ctx, scrutinee) && !testsHiddenNull(ctx, scrutinee, arms);

  // Wave 5: the arm after which the arms provably cover the scrutinee's type
  const coveringIdx = findCoveringArmIndex(ctx, scrutinee, arms);

  const reading =
    coveringIdx === -1
      ? readingFor(ctx, scrutinee, patternsOf(arms))
      : { members: variantMembers(ctx, scrutinee) };

  // const __m = scrutinee;  — at its declared type (scrutineeReading), unless
  // an arm covers the NARROWED type: that arm binds with no test, so its
  // reads need the narrowed type.
  statements.push(
    f.createVariableStatement(
      undefined,
      f.createVariableDeclarationList(
        [
          f.createVariableDeclaration(
            scrutineeName,
            undefined,
            undefined,
            readScrutinee(ctx, scrutinee, reading)
          ),
        ],
        ts.NodeFlags.Const
      )
    )
  );

  // The extractor payloads under the scrutinee are typed from its type.
  const scrutineeType = getScrutineeType(ctx, scrutinee);
  let terminated = false;

  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    const scrutineeRef = f.createIdentifier(scrutineeName.text);

    // Wave 5: the covering arm returns unconditionally: no test, only its
    // bindings (AS patterns and destructuring), and nothing after it.
    if (i === coveringIdx) {
      const armPattern = analyzePattern(arm.pattern);
      pushInScope(f, statements, [
        ...(arm.asPattern ? generateAsBindings(f, arm.asPattern, scrutineeRef) : []),
        ...collectBindings(f, armPattern, scrutineeRef, scrutineeType),
        f.createReturnStatement(arm.result),
      ]);
      // Every later arm (and the else / MatchError) is unreachable.
      break;
    }

    // OR patterns: build || chain of conditions
    if (arm.alternatives.length > 0) {
      statements.push(
        ...generateOrArmStatements(
          ctx,
          f,
          arm,
          reading.members,
          scrutineeRef,
          skipObjectGuard,
          scrutineeType
        )
      );
      continue;
    }

    const pattern = withTaggedFields(ctx, reading.members, analyzePattern(arm.pattern));

    // Regex patterns: special block with temp variable
    if (pattern.kind === "regex") {
      statements.push(...generateRegexArmStatements(ctx, f, pattern, arm, scrutineeRef));
      continue;
    }

    // Normal patterns (possibly with AS binding)
    const armStatements = generateArmStatements(
      ctx,
      f,
      pattern,
      scrutineeRef,
      arm.guard,
      arm.result,
      arm.asPattern,
      skipObjectGuard,
      scrutineeType
    );
    statements.push(...armStatements);
    // An unguarded product extractor that binds without testing
    // (`@destructure always`) always returns: nothing after it can run.
    if (
      !arm.guard &&
      pattern.kind === "extractor" &&
      pattern.def.test === "always" &&
      pattern.bindings.every((b) => b.kind === "variable" || b.kind === "wildcard")
    ) {
      terminated = true;
      break;
    }
  }

  // else clause or MatchError — unless an arm already returns unconditionally
  // (a fully covering arm, or an unguarded `_` / binding). A dead
  // `throw new MatchError` there still imported `@typesugar/std` at runtime.
  if (terminated || alwaysExits(statements[statements.length - 1])) {
    // terminated
  } else if (elseResult !== undefined) {
    statements.push(f.createReturnStatement(elseResult));
  } else {
    statements.push(createMatchErrorThrow(ctx, f.createIdentifier(scrutineeName.text)));
  }

  // (() => { ... })()  — or `await (async () => { ... })()` when arms await
  return wrapInIIFE(ctx, chainExpr, statements, movedExpressions(scrutinee, arms, elseResult));
}

// ============================================================================
// Decision tree for nested extractor arms (neverthrow case study F16)
// ============================================================================
//
// `Ok(Ok(v))`, `Ok(Err(e))`, `Err(e)` compiled to three independent `if`s
// that each repeated the outer test (`"value" in _r && (_r.value != null &&
// typeof _r.value === "object" && "value" in _r.value)`), kept every test
// (a compound test doesn't narrow `_r`, so an untested last arm's reads
// failed strictOutput, see findCoveringArmIndex) and ended in
// `throw new MatchError(_r)`, a runtime import of @typesugar/std. The tree
// is what a person writes:
//
//   if ("value" in _r) {
//     const _value = _r.value;          // narrowed by TypeScript
//     if ("value" in _value) { const v = _value.value; return ...; }
//     const e = _value.error; return ...;
//   }
//   const e = _r.error; return ...;
//
// Adjacent arms whose top-level extractor has the same descriptor form a
// group: its test runs once, its payload is bound to a const, and its
// sub-patterns are matched as arms of their own, recursively. Arm order is
// kept: only ADJACENT arms are grouped, and an arm with a guard, `.or()` or
// `.as()` (or any other pattern) between them ends the group; every arm the
// tree doesn't group is emitted as the flat chain emits it, and a value no
// arm of a group matches falls through to the arms after the group, as in
// the flat chain.
//
// A level's last branch has no test when the branches before it that
// ALWAYS return, together with it, provably cover the level's type (the
// scrutinee's, or the payload's): those branches' tests narrow the value for
// TypeScript, so the untested branch's reads type-check, and no value
// reaches past it. A group always returns when its own last branch is
// untested. With the whole match covered there is no throw and no import.

/**
 * The types of a level's value. `bind`: its static type as the flat chain
 * would type it (the extractor's payload typing), which types the bindings
 * and payload casts under it. `proof`: the same type when every member's
 * test is decided ({@link groupPayloadType}), else undefined; only this one
 * may drop a test or a null/object guard.
 */
interface TreeLevelTypes {
  bind: ts.Type | undefined;
  proof: ts.Type | undefined;
}

/** A top-level arm or a sub-pattern of a group, as a level of the tree sees it. */
interface TreeArm {
  /** The pattern, or undefined for a top-level arm the tree never groups (guard, `.or()`, `.as()`). */
  pattern: PatternInfo | undefined;
  result: ts.Expression;
  arm?: CaseArm;
}

type TreeUnit =
  | { kind: "arm"; arm: TreeArm }
  | { kind: "group"; first: ExtractorPattern; arms: { sub: PatternInfo; result: ts.Expression }[] };

/**
 * A `has k` / `field = value` extractor with one payload field: what the
 * tree groups. The coverage check (patternsCoverType) sees through exactly
 * these. `not-null`/`null`/`always`, `self` payloads, several payload fields
 * and custom extractors keep the flat form.
 */
function isGroupableExtractor(p: PatternInfo | undefined): p is ExtractorPattern {
  if (!p || p.kind !== "extractor" || p.def.kind !== "sum-variant") return false;
  const { test, discriminantField, payloadFields } = p.def;
  const tested =
    (typeof test === "object" && test !== null) ||
    (test === undefined && discriminantField !== undefined);
  return (
    tested &&
    payloadFields?.length === 1 &&
    payloadFields[0] !== SELF_PAYLOAD &&
    p.bindings.length === 1
  );
}

/** Extractors with the same key run the same test and read the same field. */
function extractorDescriptorKey(def: ExtractorDef): string {
  const { test, discriminantField, discriminantValue, payloadFields } = def;
  return JSON.stringify([test, discriminantField, discriminantValue, payloadFields]);
}

/**
 * Split a level's arms into units: maximal runs of adjacent groupable
 * extractors with the same descriptor become a group when one of them
 * matches its payload with a further extractor; every other arm is a unit
 * of its own. (A run whose payloads are bindings or literals stays flat:
 * `Ok(1)`, `Ok(v)` emits what it always did.)
 */
function formTreeUnits(arms: readonly TreeArm[]): TreeUnit[] {
  const units: TreeUnit[] = [];
  for (let i = 0; i < arms.length; ) {
    const p = arms[i].pattern;
    if (isGroupableExtractor(p)) {
      const key = extractorDescriptorKey(p.def);
      let j = i + 1;
      while (j < arms.length) {
        const q = arms[j].pattern;
        if (!isGroupableExtractor(q) || extractorDescriptorKey(q.def) !== key) break;
        j++;
      }
      const run = arms.slice(i, j) as (TreeArm & { pattern: ExtractorPattern })[];
      if (run.some((a) => a.pattern.bindings[0].kind === "extractor")) {
        units.push({
          kind: "group",
          first: p,
          arms: run.map((a) => ({ sub: a.pattern.bindings[0], result: a.result })),
        });
        i = j;
        continue;
      }
    }
    units.push({ kind: "arm", arm: arms[i] });
    i++;
  }
  return units;
}

/**
 * Can every pattern under a group be emitted as an arm of its own level?
 * Regex and custom extractors (which call `extract` into a temp) and
 * unsupported patterns aren't; the match keeps the flat form.
 */
function treeSafe(p: PatternInfo): boolean {
  switch (p.kind) {
    case "regex":
    case "unsupported":
      return false;
    case "extractor":
      return p.def.kind !== "custom" && p.bindings.every(treeSafe);
    case "array":
      return p.elements.every((e) => treeSafe(e.pattern));
    case "object":
      return p.properties.every((pr) => treeSafe(pr.pattern));
    case "type-constructor":
      return treeSafe(p.binding);
    default:
      return true;
  }
}

/** Every pattern under every group, at any depth, is {@link treeSafe}. */
function unitsTreeSafe(units: readonly TreeUnit[]): boolean {
  return units.every((u) => u.kind === "arm" || u.arms.every((a) => treeSafe(a.sub)));
}

/**
 * What an arm the tree doesn't group counts for in its level's coverage:
 * nothing for an extractor whose payload is matched further, whose compound
 * test narrows nothing (as in findCoveringArmIndex).
 */
function coverageContribution(p: PatternInfo): PatternInfo[] {
  return p.kind === "extractor" && !p.bindings.every(patternCoversAll) ? [] : [p];
}

/** The extractor with its payload bound by `_`: what a group that always returns covers. */
function withWildcardPayload(p: ExtractorPattern): ExtractorPattern {
  return { ...p, bindings: p.bindings.map((): PatternInfo => ({ kind: "wildcard" })) };
}

/** Does the extractor's test fail for every value of the object type `member`? */
function testFailsForMember(checker: ts.TypeChecker, def: ExtractorDef, member: ts.Type): boolean {
  if (def.test && typeof def.test === "object") {
    return checker.getPropertyOfType(member, def.test.hasKey) === undefined;
  }
  if (def.discriminantField === undefined || def.discriminantValue === undefined) return false;
  const prop = checker.getPropertyOfType(member, def.discriminantField);
  if (!prop || prop.flags & ts.SymbolFlags.Optional) return false;
  const want =
    typeof def.discriminantValue === "boolean"
      ? String(def.discriminantValue)
      : JSON.stringify(def.discriminantValue);
  const t = checker.getTypeOfSymbol(prop);
  return (t.isUnion() ? t.types : [t]).every((v) => {
    const key = getLiteralValueFromType(v);
    return key !== undefined && key !== want;
  });
}

/**
 * The static type of a group's payload const: the payload of the members
 * of `levelType` its test selects (the extractor's payload typing, which
 * narrows as TypeScript narrows the inlined test). Undefined — so nothing
 * under the group is untested and every guard stays — unless the test is
 * decided for every member (holds for the whole member, or can't hold:
 * not an object, the key absent, another tag), since an optional key or a
 * non-literal tag would let TypeScript keep members the typing leaves out.
 */
function groupPayloadType(
  ctx: MacroContext,
  def: ExtractorDef,
  levelType: ts.Type | undefined,
  at: ts.Node
): ts.Type | undefined {
  if (!levelType || levelType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
  const checker = ctx.typeChecker;
  try {
    const members = levelType.isUnion() ? levelType.types : [levelType];
    const decided = members.every(
      (m) =>
        nullishKeyOfType(m) !== undefined ||
        !isObjectLike(m) ||
        testHoldsForMember(checker, def, m) ||
        testFailsForMember(checker, def, m)
    );
    return decided ? def.payloadTyping?.(levelType)?.types[0] : undefined;
  } catch (e) {
    ctx.reportWarning(
      at,
      `match: could not read the type of an extractor's payload (${e instanceof Error ? e.message : String(e)}); ` +
        `the arms under it keep every test.`
    );
    return undefined;
  }
}

/**
 * Emit a group: its test (on `accessor`), and its body — the payload const
 * and the sub-patterns' level. `exits`: the body always returns.
 */
function emitTreeGroup(
  ctx: MacroContext,
  unit: TreeUnit & { kind: "group" },
  accessor: () => ts.Expression,
  level: TreeLevelTypes,
  skipObjectGuard: boolean,
  at: ts.Node
): {
  test: ts.Expression | undefined;
  body: ts.Statement[];
  exits: boolean;
  whole: ExtractorPattern;
} {
  const f = ctx.factory;
  const whole = withWildcardPayload(unit.first);
  const def = unit.first.def;
  const field = def.payloadFields![0];
  const test = buildCondition(f, whole, accessor(), skipObjectGuard, level.bind);
  const typing = level.bind && def.payloadTyping?.(level.bind);
  const payloadName = shortName(ctx, `_${field}`);
  const decl = f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList(
      [
        f.createVariableDeclaration(
          payloadName,
          undefined,
          undefined,
          payloadAccess(f, accessor(), field, typing)
        ),
      ],
      ts.NodeFlags.Const
    )
  );
  const inner = emitTreeLevel(
    ctx,
    unit.arms.map((a) => ({ pattern: a.sub, result: a.result })),
    () => f.createIdentifier(payloadName.text),
    { bind: typing?.types[0], proof: groupPayloadType(ctx, def, level.proof, at) },
    at
  );
  return { test, body: [decl, ...inner.statements], exits: inner.exits, whole };
}

/** Do `patterns` provably cover `type` (patternsCoverType), warning when the checker fails? */
function treeLevelCovered(
  ctx: MacroContext,
  type: ts.Type | undefined,
  patterns: readonly PatternInfo[],
  at: ts.Node
): boolean {
  if (!type) return false;
  try {
    // Object patterns don't count here: this drops a test, and an object
    // pattern's test doesn't narrow (see findMissingCases' `nestedObjects`).
    return patternsCoverType(ctx, type, patterns, false);
  } catch (e) {
    ctx.reportWarning(
      at,
      `match: could not read an extractor payload's type to check its arms ` +
        `(${e instanceof Error ? e.message : String(e)}); they keep every test.`
    );
    return false;
  }
}

/**
 * Emit the arms of a group's payload (`accessor`, of static type `type`).
 * No arm here has a guard, `.or()` or `.as()`: those end a group.
 */
function emitTreeLevel(
  ctx: MacroContext,
  arms: readonly TreeArm[],
  accessor: () => ts.Expression,
  level: TreeLevelTypes,
  at: ts.Node
): { statements: ts.Statement[]; exits: boolean } {
  const f = ctx.factory;
  const { bind: type, proof } = level;
  const skipObjectGuard = isGuaranteedObjectType(ctx.typeChecker, proof);
  const statements: ts.Statement[] = [];
  const covered: PatternInfo[] = [];
  for (const unit of formTreeUnits(arms)) {
    if (unit.kind === "group") {
      const g = emitTreeGroup(ctx, unit, accessor, level, skipObjectGuard, at);
      if (g.exits && treeLevelCovered(ctx, proof, [...covered, g.whole], at)) {
        pushInScope(f, statements, g.body);
        return { statements, exits: true };
      }
      statements.push(
        g.test
          ? f.createIfStatement(g.test, f.createBlock(g.body, true))
          : f.createBlock(g.body, true)
      );
      if (g.exits) covered.push(g.whole);
      continue;
    }
    const p = unit.arm.pattern!;
    if (patternCoversAll(p)) {
      statements.push(
        ...generateArmStatements(
          ctx,
          f,
          p,
          accessor(),
          undefined,
          unit.arm.result,
          undefined,
          skipObjectGuard,
          type
        )
      );
      return { statements, exits: true };
    }
    const contribution = coverageContribution(p);
    if (treeLevelCovered(ctx, proof, [...covered, ...contribution], at)) {
      pushInScope(f, statements, [
        ...collectBindings(f, p, accessor(), type),
        f.createReturnStatement(unit.arm.result),
      ]);
      return { statements, exits: true };
    }
    covered.push(...contribution);
    statements.push(
      ...generateArmStatements(
        ctx,
        f,
        p,
        accessor(),
        undefined,
        unit.arm.result,
        undefined,
        skipObjectGuard,
        type
      )
    );
  }
  return { statements, exits: false };
}

/**
 * Compile a match with nested extractor arms to a decision tree (see the
 * section comment), or undefined to leave it to {@link generateIIFE}: when
 * no adjacent arms form a group, when a group holds a pattern the tree
 * can't emit on its own (regex, custom extractor), or when the scrutinee is
 * read at a wider declared type than the one its arms are typed against
 * (scrutineeReading).
 */
function tryGenerateDecisionTree(
  ctx: MacroContext,
  chainExpr: ts.Expression,
  scrutinee: ts.Expression,
  arms: CaseArm[],
  elseResult: ts.Expression | undefined
): ts.Expression | undefined {
  const { assertion, members } = scrutineeReading(ctx, scrutinee);
  const patternOf = (node: ts.Expression) => withTaggedFields(ctx, members, analyzePattern(node));
  const treeArms: TreeArm[] = arms.map((arm) => ({
    pattern:
      arm.guard || arm.alternatives.length > 0 || arm.asPattern
        ? undefined
        : patternOf(arm.pattern),
    result: arm.result,
    arm,
  }));
  const units = formTreeUnits(treeArms);
  if (!units.some((u) => u.kind === "group") || !unitsTreeSafe(units)) return undefined;
  if (assertion) return undefined;

  const f = ctx.factory;
  const scrutineeName = scrutineeShortName(ctx, scrutinee);
  const ref = () => f.createIdentifier(scrutineeName.text);
  const scrutineeType = getScrutineeType(ctx, scrutinee);
  const hiddenNull = testsHiddenNull(ctx, scrutinee, arms);
  const skipObjectGuard = isGuaranteedObject(ctx, scrutinee) && !hiddenNull;
  // Drops a test, so nested object patterns don't count (findMissingCases).
  const covers = (patterns: PatternInfo[]) => {
    if (hiddenNull) return false;
    const c = findMissingCases(ctx, scrutinee, patterns, false);
    return c.kind === "complete" && !c.unanalysed;
  };

  const statements: ts.Statement[] = [
    f.createVariableStatement(
      undefined,
      f.createVariableDeclarationList(
        [f.createVariableDeclaration(scrutineeName, undefined, undefined, scrutinee)],
        ts.NodeFlags.Const
      )
    ),
  ];
  const covered: PatternInfo[] = [];
  let done = false;

  for (const unit of units) {
    if (unit.kind === "group") {
      const g = emitTreeGroup(
        ctx,
        unit,
        ref,
        { bind: scrutineeType, proof: scrutineeType },
        skipObjectGuard,
        chainExpr
      );
      if (g.exits && covers([...covered, g.whole])) {
        pushInScope(f, statements, g.body);
        done = true;
        break;
      }
      statements.push(
        g.test
          ? f.createIfStatement(g.test, f.createBlock(g.body, true))
          : f.createBlock(g.body, true)
      );
      if (g.exits) covered.push(g.whole);
      continue;
    }

    // An arm the tree doesn't group: as generateIIFE emits it.
    const arm = unit.arm.arm!;
    const own = [arm.pattern, ...arm.alternatives].map(patternOf);
    const p = own[0];
    if (!arm.guard && !own.some(patternCoversAll)) {
      const contribution = own.flatMap(coverageContribution);
      if (covers([...covered, ...contribution])) {
        // The covering arm: no test, only its bindings.
        pushInScope(f, statements, [
          ...(arm.asPattern ? generateAsBindings(f, arm.asPattern, ref()) : []),
          ...collectBindings(f, p, ref(), scrutineeType),
          f.createReturnStatement(arm.result),
        ]);
        done = true;
        break;
      }
      covered.push(...contribution);
    }
    if (arm.alternatives.length > 0) {
      statements.push(
        ...generateOrArmStatements(ctx, f, arm, members, ref(), skipObjectGuard, scrutineeType)
      );
    } else if (p.kind === "regex") {
      statements.push(...generateRegexArmStatements(ctx, f, p, arm, ref()));
    } else {
      statements.push(
        ...generateArmStatements(
          ctx,
          f,
          p,
          ref(),
          arm.guard,
          arm.result,
          arm.asPattern,
          skipObjectGuard,
          scrutineeType
        )
      );
    }
    if (
      !arm.guard &&
      (own.some(patternCoversAll) ||
        (p.kind === "extractor" &&
          p.def.test === "always" &&
          p.bindings.every((b) => b.kind === "variable" || b.kind === "wildcard")))
    ) {
      // Always returns: nothing after it can run.
      done = true;
      break;
    }
  }

  if (!done && !alwaysExits(statements[statements.length - 1])) {
    statements.push(
      elseResult !== undefined
        ? f.createReturnStatement(elseResult)
        : createMatchErrorThrow(ctx, ref())
    );
  }
  return wrapInIIFE(ctx, chainExpr, statements, movedExpressions(scrutinee, arms, elseResult));
}

// ============================================================================
// Macro Registration
// ============================================================================

/** Discriminant names tried (in order) when the handler form names none. */
const OBJECT_HANDLER_DISCRIMINANTS = [
  "kind",
  "_tag",
  "type",
  "ok",
  "status",
  "tag",
  "variant",
  "action",
  "event",
  "case",
  "state",
  "name",
  "nodeType",
];

/**
 * Leave the dispatch to the runtime `match(value, handlers)` (match-runtime.ts),
 * with the arguments as written. Used whenever the runtime might not look at one
 * and the same property for every value of the type, so that the two always
 * agree: what the macro can't be sure of, it doesn't decide.
 * The callee is a fresh synthetic import, which the visitor never re-expands.
 */
function deferToRuntimeMatch(ctx: MacroContext, callExpr: ts.CallExpression): ts.Expression {
  return ctx.factory.createCallExpression(
    ctx.ensureImport("match", "@typesugar/std"),
    undefined,
    callExpr.arguments
  );
}

function handlerKeyText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  // JS normalises numeric keys (`{ 1.0: f }` has key "1"); so does the runtime.
  if (ts.isNumericLiteral(name)) return String(Number(name.text));
  return undefined;
}

/**
 * The literal(s) a handler key stands for, given the type of the value being
 * dispatched on: `"1"` is the string `"1"` for a `"1" | "2"` union and the
 * number `1` for `number`; `true` is the boolean for a boolean tag
 * (deep review #6 — the old code guessed from the key text alone).
 */
function literalsForHandlerKey(
  f: ts.NodeFactory,
  key: string,
  tagTypes: readonly ts.Type[]
): ts.Expression[] {
  const parts = tagTypes.flatMap((t) => (t.isIntersection() ? t.types : [t]));
  let wantString = false;
  let wantNumber = false;
  let wantBool = false;
  const numericKey = key !== "" && String(Number(key)) === key;
  for (const t of parts) {
    if (t.isStringLiteral()) {
      if (t.value === key) wantString = true;
    } else if (t.flags & ts.TypeFlags.StringLike) {
      wantString = true;
    } else if (t.isNumberLiteral()) {
      if (String(t.value) === key) wantNumber = true;
    } else if (t.flags & (ts.TypeFlags.Number | ts.TypeFlags.Enum)) {
      if (numericKey) wantNumber = true;
    } else if (t.flags & ts.TypeFlags.BooleanLiteral) {
      if ((t as { intrinsicName?: string }).intrinsicName === key) wantBool = true;
    } else if (t.flags & ts.TypeFlags.Boolean) {
      if (key === "true" || key === "false") wantBool = true;
    }
  }
  const out: ts.Expression[] = [];
  if (wantString) out.push(f.createStringLiteral(key));
  if (wantNumber) {
    const n = Number(key);
    out.push(
      n < 0 || Object.is(n, -0)
        ? f.createPrefixUnaryExpression(
            ts.SyntaxKind.MinusToken,
            f.createNumericLiteral(String(-n))
          )
        : f.createNumericLiteral(key)
    );
  }
  if (wantBool) out.push(key === "true" ? f.createTrue() : f.createFalse());
  // An optional tag (`kind?: "a"`), when the call names the property.
  if (parts.some((t) => nullishKeyOfType(t) === key)) {
    out.push(key === "null" ? f.createNull() : f.createVoidZero());
  }
  return out;
}

/**
 * The text of a string literal, or of a constant whose type is one. Not a call
 * whose type is one: it may have effects, and the macro would drop it.
 */
function stringLiteralValue(ctx: MacroContext, expr: ts.Expression): string | undefined {
  if (ts.isStringLiteralLike(expr)) return expr.text;
  if (isSyntheticNode(expr) || !isSideEffectFree(expr)) return undefined;
  const type = ctx.getTypeOf(expr);
  return type.isStringLiteral() ? type.value : undefined;
}

/**
 * The handler key a value of the literal type `t` is looked up by, as the
 * runtime spells it (`String(value)`). A branded literal (`"a" & Brand`) is its
 * literal. Undefined for a type with no single value (`string`, an object).
 */
function handlerKeyOfType(t: ts.Type): string | undefined {
  if (t.isIntersection()) return firstDefined(t.types, handlerKeyOfType);
  if (t.isStringLiteral()) return t.value;
  if (t.isNumberLiteral()) return String(t.value);
  if (t.flags & ts.TypeFlags.BigIntLiteral) return bigintText(t);
  return getLiteralValueFromType(t) ?? nullishKeyOfType(t);
}

function bigintText(t: ts.Type): string {
  const { negative, base10Value } = (t as ts.BigIntLiteralType).value;
  return `${negative ? "-" : ""}${base10Value}`;
}

function firstDefined<A, B>(items: readonly A[], f: (a: A) => B | undefined): B | undefined {
  for (const item of items) {
    const found = f(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

const unionMembers = (t: ts.Type): readonly ts.Type[] => (t.isUnion() ? t.types : [t]);

/** Can a value of the type `t` have the handler key `key`? */
function mayHaveKey(t: ts.Type, key: string): boolean {
  if (t.isIntersection()) return t.types.some((part) => mayHaveKey(part, key));
  const own = handlerKeyOfType(t);
  if (own !== undefined) return own === key;
  const { StringLike, NumberLike, BigIntLike, Any, Unknown, Instantiable } = ts.TypeFlags;
  if (t.flags & (StringLike | Any | Unknown | Instantiable)) return true;
  if (t.flags & NumberLike) return String(Number(key)) === key;
  return (t.flags & BigIntLike) !== 0 && /^(0|-?[1-9]\d*)$/.test(key);
}

/**
 * The members of `types` that no handler key names, printed as TS9226 prints
 * them. Not those with no single value (`string`, `number`).
 */
function membersWithoutHandler(keys: ReadonlySet<string>, types: readonly ts.Type[]): string[] {
  // null and undefined last, as someone would write them.
  const isNullish = (t: ts.Type) => nullishKeyOfType(t) !== undefined;
  const ordered = [...types.filter((t) => !isNullish(t)), ...types.filter(isNullish)];
  return ordered.flatMap((t) => {
    const key = handlerKeyOfType(t);
    return key === undefined || keys.has(key) ? [] : [printedLiteral(t) ?? key];
  });
}

const printedLiteral = (t: ts.Type): string | undefined => {
  if (t.isIntersection()) return firstDefined(t.types, printedLiteral);
  if (t.flags & ts.TypeFlags.BigIntLiteral) return `${bigintText(t)}n`;
  return getLiteralValueFromType(t);
};

/** Can `t` hold a value of one of these kinds? A branded string (`string & Brand`) is a string. */
const holds = (t: ts.Type, flags: ts.TypeFlags): boolean =>
  (t.flags & flags) !== 0 || (t.isIntersection() && t.types.some((part) => holds(part, flags)));

/** A type parameter, also one a condition has narrowed (`T & {}`). */
const isGeneric = (t: ts.Type): boolean => holds(t, ts.TypeFlags.Instantiable);

/**
 * Can `t` include a value that a condition has already ruled out? The checker
 * gives a type parameter as such even where one has narrowed it. Not when the
 * tag comes from somewhere else (`Shape & T`, with a plain `T`).
 */
function mayBeNarrowed(checker: ts.TypeChecker, t: ts.Type): boolean {
  if (t.isIntersection()) return t.types.some((part) => mayBeNarrowed(checker, part));
  const constraint = isGeneric(t) ? checker.getBaseConstraintOfType(t) : undefined;
  return (
    constraint !== undefined &&
    unionMembers(constraint).some(
      (c) => holds(c, PLAIN_TAG | BigIntLike) || checker.getPropertiesOfType(c).length > 0
    )
  );
}

/** The union members of `type`, a type parameter standing for its constraint. */
function membersOfTag(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  return unionMembers(type).flatMap((t) => {
    const constraint = isGeneric(t) ? checker.getBaseConstraintOfType(t) : undefined;
    return constraint ? unionMembers(constraint) : [t];
  });
}

const { StringLike, NumberLike, BooleanLike, BigIntLike } = ts.TypeFlags;
/** A type that says nothing about whether its values are tags. */
const OPEN = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable;
/** Tags that `===` tells apart as the runtime's `String(tag)` does, together with `literalsForHandlerKey`. */
const PLAIN_TAG = StringLike | NumberLike | BooleanLike;

/** The types a property has across `variants`, each member once. */
function tagTypesOf(
  checker: ts.TypeChecker,
  variants: readonly ts.Type[],
  name: string
): ts.Type[] {
  const types = variants.flatMap((variant) => {
    const property = checker.getPropertyOfType(variant, name);
    return property ? membersOfTag(checker, checker.getTypeOfSymbol(property)) : [];
  });
  return [...new Set(types)];
}

/**
 * Follow the runtime's `inferDiscriminant` through the value's type. It tries
 * the properties in order for each value, and stops at the first that holds a
 * string, number, boolean or bigint with a handler (`_` handles any). So
 * variants, and values of one variant, can stop at different properties.
 */
function searchDiscriminants(
  checker: ts.TypeChecker,
  variants: readonly ts.Type[],
  keys: ReadonlySet<string>,
  hasWildcard: boolean
): {
  /** Every property it can stop at, in order. */
  stops: string[];
  /** The variants with values it stops at none for. */
  unmatched: ts.Type[];
} {
  const stops = new Set<string>();
  const unmatched = variants.filter((variant) => {
    for (const name of OBJECT_HANDLER_DISCRIMINANTS) {
      const property = checker.getPropertyOfType(variant, name);
      if (!property) continue;
      let goesOn = (property.flags & ts.SymbolFlags.Optional) !== 0;
      for (const t of tagTypesOf(checker, [variant], name)) {
        const isTag = holds(t, PLAIN_TAG | BigIntLike);
        const handled =
          (isTag || holds(t, OPEN)) && (hasWildcard || [...keys].some((key) => mayHaveKey(t, key)));
        if (handled) stops.add(name);
        const always = hasWildcard || handlerKeyOfType(t) !== undefined;
        if (!(handled && isTag && always)) goesOn = true;
      }
      if (!goesOn) return false;
    }
    return true;
  });
  return { stops: OBJECT_HANDLER_DISCRIMINANTS.filter((name) => stops.has(name)), unmatched };
}

/** The property, listed names first, whose literal values include the most of `keys`. */
function propertyNamedBy(
  checker: ts.TypeChecker,
  variants: readonly ts.Type[],
  keys: readonly string[]
): string | undefined {
  const names = new Set([
    ...OBJECT_HANDLER_DISCRIMINANTS,
    ...variants.flatMap((v) => checker.getPropertiesOfType(v).map((property) => property.name)),
  ]);
  let best: { name: string; count: number } | undefined;
  for (const name of names) {
    const own = new Set(tagTypesOf(checker, variants, name).map(handlerKeyOfType));
    const count = keys.filter((key) => own.has(key)).length;
    if (count > (best?.count ?? 0)) best = { name, count };
  }
  return best?.name;
}

/** One handler of `match(value, { ... })`: its key as written, and the tags that key stands for. */
interface HandlerEntry {
  name: string;
  keys: string[];
  handler: ts.Expression;
  node: ts.Node;
}

/** What the macro needs to dispatch by itself. */
interface HandlerPlan {
  /** The property every value is matched on. None when the value itself is matched. */
  discriminant?: string;
  tagTypes: readonly ts.Type[];
  /** The object types of the value. */
  variants: readonly ts.Type[];
  /** The handlers name every value of the type, so the last one needs no test. */
  covered: boolean;
}

/** What `inferredTag` and `planHandlers` work with. */
interface HandlerCall {
  ctx: MacroContext;
  callExpr: ts.CallExpression;
  entries: readonly HandlerEntry[];
  hasWildcard: boolean;
  /** The object types of the value. */
  variants: readonly ts.Type[];
  /** Report what no handler names. */
  checkMissing: boolean;
}

/** How the values of a type are matched. */
interface HandlerTag {
  discriminant?: string;
  /** Every type the matched tag can have. */
  tagTypes: readonly ts.Type[];
  /** What no handler names, as TS9226 prints it. */
  missing: string[];
  /** Every value is matched on `discriminant`. */
  certain: boolean;
  /** The handlers name values of no tag here, and that is reported or as intended. */
  explained?: boolean;
}

const nameTheProperty = (name: string) =>
  `Pass the property to match on as the third argument: match(value, handlers, "${name}").`;

/** The tag of a call that names its discriminant. */
function namedTag({ ctx, entries, variants }: HandlerCall, discriminant: string): HandlerTag {
  const checker = ctx.typeChecker;
  const certain = variants.every((v) => checker.getPropertyOfType(v, discriminant));
  const tagTypes = tagTypesOf(checker, variants, discriminant);
  if (!certain && !tagTypes.some((t) => nullishKeyOfType(t) === "undefined")) {
    tagTypes.push(checker.getUndefinedType());
  }
  const keys = new Set(entries.flatMap((e) => e.keys));
  return { discriminant, tagTypes, missing: membersWithoutHandler(keys, tagTypes), certain };
}

/**
 * The tag of a call that leaves the runtime to find it. A missing or null tag
 * is no tag to that search, so `undefined` and `null` handlers are for calls
 * that name the property. `undefined` when an error says so.
 */
function inferredTag(call: HandlerCall): HandlerTag | undefined {
  const { ctx, callExpr, entries, hasWildcard, variants } = call;
  const checker = ctx.typeChecker;
  const isNullish = (t: ts.Type) => nullishKeyOfType(t) !== undefined;
  const keys = new Set(entries.flatMap((e) => e.keys));
  const keyOfTag = (t: ts.Type) => (isNullish(t) ? undefined : handlerKeyOfType(t));
  const { stops, unmatched } = searchDiscriminants(checker, variants, keys, hasWildcard);

  // The search's last resort, with exactly the handlers `true` and `false`: the
  // value's first boolean property, whatever its name. Left to the runtime.
  const names = entries.map((e) => e.name);
  const onlyBooleans = names.length === 2 && names.includes("true") && names.includes("false");
  const mayBeBoolean = (t: ts.Type) => holds(t, BooleanLike | OPEN);
  const withoutBoolean = unmatched.filter(
    (variant) =>
      !checker
        .getPropertiesOfType(variant)
        .some(
          (p) =>
            !(p.flags & ts.SymbolFlags.Optional) &&
            tagTypesOf(checker, [variant], p.name).every(mayBeBoolean)
        )
  );
  const mayHaveBoolean = (variant: ts.Type) =>
    checker
      .getPropertiesOfType(variant)
      .some((p) => tagTypesOf(checker, [variant], p.name).some(mayBeBoolean));
  if (onlyBooleans && unmatched.some(mayHaveBoolean)) {
    const missing = withoutBoolean.map((v) => checker.typeToString(v));
    return { tagTypes: [], missing, certain: false, explained: true };
  }

  const namesTagOf = (name: string) =>
    tagTypesOf(checker, variants, name).some((t) => keys.has(keyOfTag(t) ?? ""));
  const discriminant = stops.find(namesTagOf) ?? stops[0];
  const tagTypes = stops.flatMap((name) => tagTypesOf(checker, variants, name));

  const missing: string[] = [];
  if (!hasWildcard && discriminant === undefined) {
    if (!call.checkMissing) return undefined;
    const named = propertyNamedBy(checker, variants, [...keys]);
    ctx.reportError(
      callExpr,
      `match(value, handlers) looks for one of ${OBJECT_HANDLER_DISCRIMINANTS.join(", ")}, and no ` +
        `handler names a value of any of them, so it would throw. ${nameTheProperty(named ?? "property")}`
    );
    return undefined;
  }
  if (!hasWildcard && namesTagOf(discriminant)) {
    const isTag = (t: ts.Type) => isNullish(t) || holds(t, PLAIN_TAG | BigIntLike | OPEN);
    const at = unmatched.filter(
      (v) =>
        checker.getPropertyOfType(v, discriminant) &&
        tagTypesOf(checker, [v], discriminant).every(isTag)
    );
    const tags = tagTypesOf(checker, at, discriminant);
    const present = tags.filter((t) => !isNullish(t));
    missing.push(...membersWithoutHandler(keys, present));
    missing.push(...membersWithoutHandler(new Set(), tags.filter(isNullish)));
    // No tag there. Named by its own, if a handler for each value would do.
    for (const variant of unmatched.filter((v) => !at.includes(v))) {
      const own = firstDefined(OBJECT_HANDLER_DISCRIMINANTS, (name) => {
        const types = tagTypesOf(checker, [variant], name);
        const literals = types.flatMap((t) => printedLiteral(t) ?? []);
        return literals.length > 0 && literals.length === types.length
          ? `{ ${name}: ${literals.join(" | ")} }`
          : undefined;
      });
      missing.push(own ?? checker.typeToString(variant));
    }
  }

  // Handlers that all name values of a property the search doesn't get to.
  const reached = new Set(tagTypes.map(keyOfTag));
  const other = entries.some((e) => e.keys.some((k) => reached.has(k)))
    ? undefined
    : propertyNamedBy(checker, variants, [...keys]);
  const explained = other !== undefined && other !== discriminant;
  if (explained && missing.length === 0) {
    const rest = hasWildcard ? ", and `_` takes every value it has no handler for" : "";
    // Not an error: a plain `string` there can still hold what they name.
    ctx.reportWarning(
      callExpr,
      (discriminant === undefined
        ? `match(value, handlers) finds no property to match on${rest}. `
        : `match(value, handlers) matches on '${discriminant}'${rest}. The handlers name values of '${other}'. `) +
        nameTheProperty(other)
    );
  }

  const certain =
    stops.length === 1 && variants.every((v) => checker.getPropertyOfType(v, stops[0]));
  return {
    discriminant,
    tagTypes: tagTypes.filter((t) => !isNullish(t)),
    missing,
    certain,
    explained,
  };
}

/**
 * Check the handlers against the value's type, and decide who dispatches: a
 * plan when the runtime would look at one and the same property (or at the
 * value itself) for every value, `undefined` to leave it to the runtime.
 *
 * Without a `_` handler, a value the runtime `match` would throw for is an
 * error. A handler that no value reaches is a warning.
 */
function planHandlers(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  valueType: ts.Type,
  entries: readonly HandlerEntry[],
  hasWildcard: boolean,
  explicitDiscriminant: string | undefined
): HandlerPlan | undefined {
  const checker = ctx.typeChecker;
  const keys = new Set(entries.flatMap((e) => e.keys));
  // Without strictNullChecks no type says where a null or a missing tag can be.
  const nullsInTypes = typesShowNull(checker);
  if (!nullsInTypes && (keys.has("null") || keys.has("undefined"))) return undefined;

  const valueMembers = membersOfTag(checker, valueType);
  const nullish = valueMembers.filter((t) => nullishKeyOfType(t) !== undefined);
  const members = valueMembers.filter((t) => !nullish.includes(t));
  const primitive = PLAIN_TAG | BigIntLike;
  const isPrimitive = members.every((t) => holds(t, primitive));
  // An index signature that hides which properties a value has: not by symbol,
  // and by number only for `true` and `false`, which can be any property's.
  const hidesTag = ({ keyType }: ts.IndexInfo) =>
    holds(keyType, NumberLike)
      ? keys.has("true") || keys.has("false")
      : !holds(keyType, ts.TypeFlags.ESSymbolLike);
  // Not a function, which the runtime tags by any property but its own `name`,
  // and nothing a string can be (`{}`).
  const isVariant = (t: ts.Type) =>
    holds(t, ts.TypeFlags.Object) &&
    !holds(t, primitive) &&
    !["call", "apply", "bind"].every((name) => checker.getPropertyOfType(t, name)) &&
    !checker.isTypeAssignableTo(checker.getStringType(), t) &&
    (!checker.getIndexInfosOfType(t).some(hidesTag) ||
      (explicitDiscriminant !== undefined &&
        checker.getPropertyOfType(t, explicitDiscriminant) !== undefined));
  // A mix of primitives and objects: the runtime tells them apart per value.
  if (!isPrimitive && !members.every(isVariant)) return undefined;

  const checkMissing =
    !hasWildcard && !unionMembers(valueType).some((t) => mayBeNarrowed(checker, t));
  const call: HandlerCall = {
    ctx,
    callExpr,
    entries,
    hasWildcard,
    variants: members,
    checkMissing,
  };
  const tag: HandlerTag | undefined = isPrimitive
    ? { tagTypes: members, missing: membersWithoutHandler(keys, members), certain: true }
    : explicitDiscriminant !== undefined
      ? namedTag(call, explicitDiscriminant)
      : inferredTag(call);
  if (tag === undefined) return undefined;

  const missing = hasWildcard ? [] : [...tag.missing, ...membersWithoutHandler(keys, nullish)];
  const { discriminant } = tag;
  /** What to add when one of `names` is a handler for a missing or null tag. */
  const byName = (names: readonly string[]) => {
    const noTag = names.find((name) => name === "undefined" || name === "null");
    return explicitDiscriminant === undefined && discriminant !== undefined && noTag !== undefined
      ? ` A handler for a missing or null tag needs its name: match(value, { ..., ${noTag}: handler }, "${discriminant}").`
      : "";
  };
  if (checkMissing && missing.length > 0) {
    ctx
      .diagnostic(TS9226)
      .at(callExpr)
      .withArgs({
        what: isPrimitive ? "cases" : "variants",
        missing:
          missing.join(", ") +
          (discriminant === undefined ? "" : ` (discriminant: "${discriminant}")`),
      })
      .help(
        `Add the missing cases or use a \`_\` handler to handle remaining values.${byName(tag.missing)}`
      )
      .emit();
  }

  const types = [...tag.tagTypes, ...nullish];
  for (const entry of entries) {
    if (tag.explained || (missing.length > 0 && byName([entry.name]) !== "")) continue;
    if (types.some((t) => entry.keys.some((k) => mayHaveKey(t, k)))) continue;
    ctx.reportWarning(
      entry.node,
      `match(value, handlers): handler key '${entry.name}' can never match a value of type ` +
        `'${types.map((t) => checker.typeToString(t)).join(" | ")}'.${byName([entry.name])}`
    );
  }

  const mayLackTag = members.some((t) => {
    const property = discriminant && checker.getPropertyOfType(t, discriminant);
    return !!property && (property.flags & ts.SymbolFlags.Optional) !== 0;
  });
  const single = tag.tagTypes.every((t) => handlerKeyOfType(t) !== undefined);
  const complete = !hasWildcard && missing.length === 0;
  const sameAsRuntime =
    tag.certain &&
    // `_` takes a null too, which has no property to read, and the last handler
    // would take a missing tag.
    (nullsInTypes || isPrimitive || !(hasWildcard || mayLackTag)) &&
    (complete || !checkMissing) &&
    nullish.length === 0 &&
    tag.tagTypes.every((t) => holds(t, PLAIN_TAG) || nullishKeyOfType(t) !== undefined) &&
    // `=== NaN` is never true; `String(NaN)` is a key.
    !keys.has("NaN");
  return sameAsRuntime
    ? { discriminant, tagTypes: tag.tagTypes, variants: members, covered: complete && single }
    : undefined;
}

/** @internal shared with match-handlers-fix.ts */
export const isIdentifierName = (text: string): boolean =>
  /^[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u.test(text);

/**
 * How many arguments to call the handler `h` with, or undefined to leave the
 * call to the runtime. That evaluates every handler first, whichever arm runs
 * (`make("a")`), and calls it without a `this` (`obj.method`), so only a
 * function written inline, or a name that is certainly one, can be called in
 * its arm. One written with no parameters (`circle: () => "c"`) gets none:
 * passing the value failed strict checking with "Expected 0 arguments, but got
 * 1" (docs review r3 guides-b #3). The runtime does pass it, so not one that
 * can still read it: `arguments`, or a name whose type hides its parameters.
 */
function handlerArity(ctx: MacroContext, h: ts.Expression): 0 | 1 | undefined {
  if (ts.isArrowFunction(h) || ts.isFunctionExpression(h)) {
    const isThis = (p: ts.ParameterDeclaration) =>
      ts.isIdentifier(p.name) && p.name.text === "this";
    if (!h.parameters.every(isThis)) return 1;
    const readsArguments = (node: ts.Node): boolean =>
      (ts.isIdentifier(node) && node.text === "arguments") ||
      ts.forEachChild(node, readsArguments) === true;
    return ts.isFunctionExpression(h) && readsArguments(h.body) ? undefined : 0;
  }
  if (!ts.isIdentifier(h) || isSyntheticNode(h)) return undefined;
  const signatures = ctx.getTypeOf(h).getCallSignatures();
  return signatures.length > 0 && signatures.every((s) => s.parameters.length > 0) ? 1 : undefined;
}

/**
 * Does each of `variants` that a handler for `keys` takes have `field`, so that
 * a pattern which binds it takes the same values?
 */
function isSureField(
  ctx: MacroContext,
  variants: readonly ts.Type[],
  discriminant: string | undefined,
  keys: readonly string[],
  field: string
): boolean {
  if (discriminant === undefined) return false;
  const checker = ctx.typeChecker;
  const taken = variants.filter((v) =>
    tagTypesOf(checker, [v], discriminant).some((t) => keys.some((k) => mayHaveKey(t, k)))
  );
  const options = ctx.program.getCompilerOptions();
  return taken.every((v) => {
    const property = checker.getPropertyOfType(v, field);
    if (!property) return false;
    // The chain tests for a field that its tags don't guarantee.
    const isGuaranteed = tagTypesOf(checker, [v], discriminant)
      .map(getLiteralValueFromType)
      .every(
        (key) =>
          key !== undefined &&
          fieldsTheTagGuarantees(checker, variants, discriminant, key)?.has(field)
      );
    const type = checker.getTypeOfSymbol(property);
    return isGuaranteed || !fieldMayBeMissing(checker, property, type, options);
  });
}

/**
 * Expand the object-handler form: match(value, { kind1: handler, kind2: handler, _: fallback })
 * Generates a ternary chain inside an IIFE taking the value as a parameter.
 *
 * Semantics follow the runtime `match(value, handlers)`; whenever the macro
 * can't prove agreement it defers to that runtime (see deferToRuntimeMatch).
 * Reports the form as retired (TS9232), with the fix where there is a plan.
 */
function expandObjectHandlerMatch(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  value: ts.Expression,
  handlers: ts.ObjectLiteralExpression,
  explicitDiscriminant?: string
): ts.Expression {
  const f = ctx.factory;
  const defer = (why = "Its types don't say for each value which handler it gets") => {
    reportHandlerForm(ctx, callExpr, why);
    return deferToRuntimeMatch(ctx, callExpr);
  };

  // Collect handler entries. Every entry shape is either understood or
  // rejected — a silently dropped handler changes behaviour (#6).
  const entries: HandlerEntry[] = [];
  let wildcardHandler: ts.Expression | undefined;

  for (const prop of handlers.properties) {
    let handler: ts.Expression | undefined;
    if (ts.isPropertyAssignment(prop)) {
      handler = prop.initializer;
    } else if (ts.isMethodDeclaration(prop) && prop.body) {
      // `circle(c) { return c.r; }` → `function (c) { return c.r; }`
      handler = f.createFunctionExpression(
        ts.getModifiers(prop)?.filter((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
        prop.asteriskToken,
        undefined,
        prop.typeParameters,
        prop.parameters,
        prop.type,
        prop.body
      );
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      handler = prop.name;
    }
    const name = prop.name ? handlerKeyText(prop.name) : undefined;
    if (handler === undefined || name === undefined) {
      ctx.reportError(
        prop,
        "match(value, handlers): each handler must be `key: fn`, `key(arg) { ... }` or a " +
          "shorthand `key` with an identifier, string or numeric key (spreads, accessors and " +
          "computed keys are not supported)"
      );
      return callExpr;
    }

    if (name === "_") {
      wildcardHandler = handler;
    } else {
      // "a|b" is the key "a|b" and an OR of "a" and "b". The whole key is
      // dropped below unless the tag can have that value.
      const keys = name.includes("|") ? [name, ...name.split("|").filter(Boolean)] : [name];
      entries.push({ name, keys, handler, node: prop });
    }
  }
  // A handler's own name comes before an OR that includes it, whatever the order.
  const names = new Set(entries.map((e) => e.name));
  for (const e of entries) e.keys = e.keys.filter((k) => k === e.name || !names.has(k));

  // Decide how to dispatch from the value's type (CLAUDE.md rule 3: never ask
  // the checker about a synthetic node; warn when degrading after a failure).
  if (isSyntheticNode(value)) return defer();
  let valueType: ts.Type;
  try {
    valueType = ctx.getTypeOf(value);
  } catch (e) {
    ctx.reportWarning(
      value,
      `match(value, handlers): could not determine the value's type (${e instanceof Error ? e.message : String(e)}); ` +
        `falling back to runtime dispatch.`
    );
    return defer();
  }
  if (valueType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
    return defer();
  }

  let plan: HandlerPlan | undefined;
  try {
    plan = planHandlers(
      ctx,
      callExpr,
      valueType,
      entries,
      wildcardHandler !== undefined,
      explicitDiscriminant
    );
  } catch (e) {
    ctx.reportWarning(
      value,
      `match(value, handlers): could not inspect the value's properties (${e instanceof Error ? e.message : String(e)}); ` +
        `falling back to runtime dispatch.`
    );
  }
  const written = [...entries.map((e) => e.handler), ...(wildcardHandler ? [wildcardHandler] : [])];
  if (plan === undefined) return defer();
  if (written.some((h) => handlerArity(ctx, h) === undefined)) {
    return defer("A handler is neither written in place nor the name of a function that takes one");
  }
  const { discriminant, tagTypes, variants, covered } = plan;
  const literalsOf = (e: HandlerEntry) =>
    e.keys.flatMap((k) => literalsForHandlerKey(f, k, tagTypes));
  const declaredType = declaredTypeOfScrutinee(ctx, value);
  const present = (t: ts.Type) => ctx.typeChecker.getNonNullableType(t);
  reportHandlerForm(ctx, callExpr, {
    arms: handlers.properties.map((node): HandlerArm => {
      const entry = entries.find((e) => e.node === node);
      return { node, tags: entry && literalsOf(entry) };
    }),
    discriminant,
    isSure: ({ node }, field) => {
      const keys = entries.find((e) => e.node === node)?.keys ?? [];
      return isSureField(ctx, variants, discriminant, keys, field);
    },
    isCovered: covered,
    covers: (patterns) =>
      findMissingCases(ctx, value, patterns.map(analyzePattern)).kind === "complete",
    leavesOut:
      (declaredType !== undefined && present(declaredType) !== present(valueType)) ||
      entries.some((e) =>
        e.keys.some((k) => k !== e.name && literalsForHandlerKey(f, k, tagTypes).length === 0)
      ),
  });

  const paramName = f.createUniqueName("_m");
  let tagExpr: ts.Expression = paramName;
  // Object dispatch reads the discriminant ONCE into a const (`const _k =
  // _m.kind`) and compares that: TS narrows `_m` through the aliased
  // discriminant.
  let discriminantDecl: ts.Statement | undefined;
  if (discriminant !== undefined) {
    const tagName = f.createUniqueName("_k");
    discriminantDecl = f.createVariableStatement(
      undefined,
      f.createVariableDeclarationList(
        [
          f.createVariableDeclaration(
            tagName,
            undefined,
            undefined,
            isIdentifierName(discriminant)
              ? f.createPropertyAccessExpression(paramName, discriminant)
              : f.createElementAccessExpression(paramName, f.createStringLiteral(discriminant))
          ),
        ],
        ts.NodeFlags.Const
      )
    );
    tagExpr = tagName;
  }

  const callHandler = (h: ts.Expression) =>
    f.createCallExpression(
      ts.isIdentifier(h) ? h : f.createParenthesizedExpression(h),
      undefined,
      handlerArity(ctx, h) === 0 ? [] : [paramName]
    );

  // Handlers for every member of the tag's literal union: the last handler
  // needs no test, and nothing after it (MatchError, the non-exhaustive
  // throw) can run, as with the fluent form's covering arm. A value outside
  // the static type takes the last handler. Members compared as types.
  const covering =
    wildcardHandler === undefined && covered
      ? entries.reduce<(typeof entries)[number] | undefined>(
          (last, e) => (literalsOf(e).length > 0 ? e : last),
          undefined
        )
      : undefined;

  let result: ts.Expression;
  if (covering) {
    result = callHandler(covering.handler);
  } else if (wildcardHandler) {
    result = callHandler(wildcardHandler);
  } else {
    result = f.createCallExpression(
      f.createPropertyAccessExpression(ctx.ensureImport("MatchError", "@typesugar/std"), "throw"),
      undefined,
      [paramName]
    );
  }

  // Build ternary chain from last to first
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i] === covering) continue;
    const conditions = literalsOf(entries[i]).map((lit) =>
      f.createBinaryExpression(tagExpr, ts.SyntaxKind.EqualsEqualsEqualsToken, lit)
    );
    if (conditions.length === 0) continue; // planHandlers warned
    const condition = conditions.reduce((a, b) =>
      f.createBinaryExpression(a, ts.SyntaxKind.BarBarToken, b)
    );
    result = f.createConditionalExpression(
      condition,
      f.createToken(ts.SyntaxKind.QuestionToken),
      callHandler(entries[i].handler),
      f.createToken(ts.SyntaxKind.ColonToken),
      result
    );
  }

  const arrow = f.createArrowFunction(
    undefined,
    undefined,
    [f.createParameterDeclaration(undefined, undefined, paramName)],
    undefined,
    f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    f.createBlock(
      discriminantDecl
        ? [discriminantDecl, f.createReturnStatement(result)]
        : [f.createReturnStatement(result)],
      true
    )
  );
  return f.createCallExpression(f.createParenthesizedExpression(arrow), undefined, [value]);
}

function expandMatch(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  args: readonly ts.Expression[]
): ts.Expression {
  // Fluent chain mode: match(x).case(...).then(...).else(...). A link's
  // callee hangs off a call (`<match(x)…>.then`); `std.match` (a namespace
  // import) is the root call itself, in either form.
  if (isChainLinkCall(callExpr)) {
    return expandFluentMatch(ctx, callExpr, args);
  }

  if (args.length < 2) {
    ctx
      .diagnostic(TS9216)
      .at(callExpr)
      .withArgs({ macro: "match(value, handlers)", min: "2" })
      .help(
        "Pass a handlers object (`match(value, { Variant: handler })`) or use the fluent form `match(value).case(...)`."
      )
      .emit();
    return callExpr;
  }

  const value = args[0];
  const handlersOrArms = args[1];

  // Guard-array form [when(...), otherwise(...)] is no longer supported
  if (ts.isArrayLiteralExpression(handlersOrArms)) {
    ctx.reportError(
      callExpr,
      "match() with guard arrays [when(), otherwise()] is removed. " +
        "Use the fluent API: match(value).case(x).if(pred).then(handler).else(fallback)"
    );
    return callExpr;
  }

  // Object-handler form: match(value, { variant: handler })
  if (ts.isObjectLiteralExpression(handlersOrArms)) {
    let explicitDiscriminant: string | undefined;
    if (args.length >= 3) {
      explicitDiscriminant = stringLiteralValue(ctx, args[2]);
      // A name only known at run time: the runtime reads it.
      if (explicitDiscriminant === undefined) {
        reportHandlerForm(ctx, callExpr, "The property's name is only known at run time");
        return deferToRuntimeMatch(ctx, callExpr);
      }
    }
    return expandObjectHandlerMatch(ctx, callExpr, value, handlersOrArms, explicitDiscriminant);
  }

  ctx
    .diagnostic(TS9202)
    .at(handlersOrArms)
    .withArgs({
      macro: "match()",
      index: "2",
      expected: "object literal { variant: handler }",
      received: ts.SyntaxKind[handlersOrArms.kind],
    })
    .emit();
  return callExpr;
}

export const matchMacro = defineExpressionMacro({
  name: "match",
  module: "@typesugar/std",
  description: "Zero-cost exhaustive pattern matching with compile-time optimization",
  chainable: true,
  expand: expandMatch,
});

globalRegistry.register(matchMacro);

// ============================================================================
// Runtime Fallback
// ============================================================================

// The runtime `match(value, handlers)` dispatch is `typescript`-free and lives
// in `./match-runtime.ts` (PEP-050 Case-1) so it can be re-exported from the
// runtime `.` entry without pulling `typescript` in. Re-exported here so the
// `./macros` entry continues to expose `match`.
export { match } from "./match-runtime.js";
