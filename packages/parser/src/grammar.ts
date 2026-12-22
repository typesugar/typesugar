/**
 * PEG grammar parser and builder for @typesugar/parser
 *
 * Parses PEG grammar definition strings into a `Grammar<T>` IR, then builds
 * recursive-descent parsers from that IR.
 */

import type { Parser, ParseResult, GrammarRule, Grammar } from "./types.js";
import { literal, char, regex, seq, alt, many, map, lazy, ParseError } from "./combinators.js";

function mkParser<T>(fn: (input: string, pos: number) => ParseResult<T>): Parser<T> {
  return {
    parse(input: string, pos = 0) {
      return fn(input, pos);
    },
    parseAll(input: string): T {
      const result = fn(input, 0);
      if (!result.ok) {
        throw new ParseError(input, result.pos, result.expected);
      }
      if (result.pos !== input.length) {
        throw new ParseError(input, result.pos, "end of input");
      }
      return result.value;
    },
  };
}

function ok<T>(value: T, pos: number): ParseResult<T> {
  return { ok: true, value, pos };
}

function fail<T>(pos: number, expected: string): ParseResult<T> {
  return { ok: false, pos, expected };
}

// ---------------------------------------------------------------------------
// Grammar tokenization helpers
// ---------------------------------------------------------------------------

const ws: Parser<string[]> = many(regex(/[ \t]/));
const comment: Parser<string> = map(seq(literal("//"), regex(/[^\n]*/)), ([, c]) => c);
const wsOrComment: Parser<unknown[]> = many(alt(regex(/[ \t\r\n]/), comment));

// ---------------------------------------------------------------------------
// Grammar expression parsers (recursive descent over PEG syntax)
// ---------------------------------------------------------------------------

/** Single-character escapes accepted inside grammar string literals. */
const SIMPLE_ESCAPES: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  b: "\b",
  f: "\f",
  v: "\v",
  "0": "\0",
  "\\": "\\",
  '"': '"',
  "'": "'",
  "`": "`",
  "/": "/",
  $: "$",
};

/** Stop reading the grammar. For faults no other reading of the text could avoid. */
function syntaxError(pos: number, message: string): never {
  throw new Error(`Grammar syntax error at pos ${pos}: ${message}`);
}

/** Whitespace that may separate two parts of one rule at the current group depth. */
const space = (): Parser<unknown[]> => (groupDepth > 0 ? wsOrComment : ws);

function skip(p: Parser<unknown>, input: string, pos: number): number {
  const r = p.parse(input, pos);
  return r.ok ? r.pos : pos;
}

const isQuote = (c: string | undefined): boolean => c === '"' || c === "'";

/**
 * Read the string literal that starts at `pos`: "..." or '...'
 * (escapes: \n \r \t \b \f \v \0 \\ \" \' \` \/ \$ \xHH \uHHHH \u{H...})
 */
function readString(input: string, pos: number): { value: string; pos: number } {
  const quote = input[pos];
  let value = "";
  let i = pos + 1;
  for (; i < input.length && input[i] !== quote; i++) {
    if (input[i] !== "\\") {
      value += input[i];
      continue;
    }
    const start = i++;
    const esc = input[i];
    if (esc !== undefined && Object.hasOwn(SIMPLE_ESCAPES, esc)) {
      value += SIMPLE_ESCAPES[esc];
    } else if (esc === "x") {
      const hex = input.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) syntaxError(start, "expected two hex digits after \\x");
      value += String.fromCharCode(parseInt(hex, 16));
      i += 2;
    } else if (esc === "u" && input[i + 1] === "{") {
      const close = input.indexOf("}", i + 2);
      const hex = close === -1 ? "" : input.slice(i + 2, close);
      const cp = /^[0-9a-fA-F]{1,6}$/.test(hex) ? parseInt(hex, 16) : NaN;
      if (!(cp <= 0x10ffff)) syntaxError(start, "expected a code point \\u{...} (at most 10FFFF)");
      value += String.fromCodePoint(cp);
      i = close;
    } else if (esc === "u") {
      const hex = input.slice(i + 1, i + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) syntaxError(start, "expected four hex digits after \\u");
      value += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else if (esc !== undefined) {
      syntaxError(start, `unknown escape sequence \\${esc}`);
    }
  }
  if (i >= input.length) syntaxError(pos, `string literal without a closing ${quote}`);
  return { value, pos: i + 1 };
}

/** A string literal, or a character range: 'a'..'z' */
const quotedLit: Parser<GrammarRule> = mkParser((input, pos) => {
  if (!isQuote(input[pos])) return fail(pos, "string literal");
  const from = readString(input, pos);
  const dots = skip(space(), input, from.pos);
  // `..` after a literal is always a range: read as two wildcards, a mistyped range would give a
  // grammar for something else.
  if (!input.startsWith("..", dots)) {
    return ok({ type: "literal", value: from.value } as GrammarRule, from.pos);
  }
  const end = skip(space(), input, dots + 2);
  if (!isQuote(input[end])) {
    syntaxError(
      dots,
      "'..' after a literal needs a literal after it too (two wildcards are '. .')"
    );
  }
  const to = readString(input, end);
  if (from.value.length !== 1 || to.value.length !== 1) {
    syntaxError(
      pos,
      "a range needs one character on each side of '..' (one above U+FFFF counts as two)"
    );
  }
  if (from.value > to.value) {
    syntaxError(pos, `the range ${input.slice(pos, to.pos)} is empty: its ends are reversed`);
  }
  if (input.startsWith("..", skip(space(), input, to.pos))) {
    syntaxError(to.pos, "a range has two ends, so '..' can't follow it");
  }
  if (input.startsWith("..", skip(space(), input, to.pos))) {
    syntaxError(to.pos, "a range has two ends, so '..' can't follow it");
  }
  return ok({ type: "charRange", from: from.value, to: to.value } as GrammarRule, to.pos);
});

/** Parse a rule identifier: [a-zA-Z_][a-zA-Z0-9_]* */
const identifier: Parser<string> = regex(/[a-zA-Z_][a-zA-Z0-9_]*/);

/** Parse the '.' wildcard (any character). */
const dotAny: Parser<GrammarRule> = map(char("."), () => ({ type: "any" }) as GrammarRule);

/** Primary expression: literal | reference | '.' | '(' expr ')' */
const primary: Parser<GrammarRule> = lazy(() =>
  mkParser((input, pos) => {
    // Try grouped expression first
    const openParen = char("(").parse(input, pos);
    if (openParen.ok) {
      const innerPos = skip(wsOrComment, input, openParen.pos);
      // Inside a group, newlines don't end the sequence (see `sequence`).
      groupDepth++;
      let expr: ParseResult<GrammarRule>;
      try {
        expr = alternation.parse(input, innerPos);
      } finally {
        groupDepth--;
      }
      if (!expr.ok) syntaxError(pos, "expected an expression after '('");
      const close = skip(wsOrComment, input, expr.pos);
      if (input[close] !== ")") {
        syntaxError(close, `expected ')' to close the group opened at pos ${pos}`);
      }
      return ok(expr.value, close + 1);
    }

    // Try literal
    const lit = quotedLit.parse(input, pos);
    if (lit.ok) return lit;

    // Try any-char
    const dot = dotAny.parse(input, pos);
    if (dot.ok) return dot;

    // Try reference
    const id = identifier.parse(input, pos);
    if (id.ok) return ok({ type: "reference", name: id.value } as GrammarRule, id.pos);

    return fail(pos, "expression");
  })
);

/** Suffixed: primary ('*' | '+' | '?')? */
const suffixed: Parser<GrammarRule> = mkParser((input, pos) => {
  const p = primary.parse(input, pos);
  if (!p.ok) return p;
  let cur = p.pos;
  const rule = p.value;

  if (cur < input.length) {
    const ch = input[cur];
    if (ch === "*") {
      return ok({ type: "repetition", rule, min: 0, max: null } as GrammarRule, cur + 1);
    }
    if (ch === "+") {
      return ok({ type: "repetition", rule, min: 1, max: null } as GrammarRule, cur + 1);
    }
    if (ch === "?") {
      return ok({ type: "optional", rule } as GrammarRule, cur + 1);
    }
  }

  return ok(rule, cur);
});

/**
 * Prefixed: ('!' | '&')? suffixed
 * `!e` is a pure negative lookahead — succeeds (consuming nothing) only if `e` fails.
 * `&e` is a positive lookahead — succeeds (consuming nothing) only if `e` succeeds.
 */
const prefixed: Parser<GrammarRule> = mkParser((input, pos) => {
  const bang = char("!").parse(input, pos);
  if (bang.ok) {
    const afterWs = ws.parse(input, bang.pos);
    const negPos = afterWs.ok ? afterWs.pos : bang.pos;
    const neg = suffixed.parse(input, negPos);
    if (!neg.ok) syntaxError(pos, "expected an expression after '!'");
    return ok(
      { type: "negation", rule: neg.value, then: { type: "literal", value: "" } } as GrammarRule,
      neg.pos
    );
  }
  const amp = char("&").parse(input, pos);
  if (amp.ok) {
    const afterWs = ws.parse(input, amp.pos);
    const laPos = afterWs.ok ? afterWs.pos : amp.pos;
    const la = suffixed.parse(input, laPos);
    if (!la.ok) syntaxError(pos, "expected an expression after '&'");
    return ok({ type: "lookahead", rule: la.value } as GrammarRule, la.pos);
  }
  return suffixed.parse(input, pos);
});

/**
 * Nesting depth of parenthesized groups currently being parsed. At top level a
 * newline ends a rule's sequence (only `|` continuations may span lines); inside
 * a group, newlines and comments are ordinary whitespace, so a group can span
 * lines. Parsing is synchronous, so a module-level counter is safe.
 */
let groupDepth = 0;

/** Sequence: prefixed+ */
const sequence: Parser<GrammarRule> = mkParser((input, pos) => {
  const items: GrammarRule[] = [];
  let cur = pos;
  for (;;) {
    const nextPos = skip(space(), input, cur);
    // Stop at rule-terminating characters
    if (nextPos >= input.length) break;
    const ch = input[nextPos];
    if (ch === "|" || ch === ")" || ch === "\n" || ch === "\r" || ch === "/" || ch === "=") break;
    // Also stop if we see another rule definition (identifier followed by '=')
    const idProbe = identifier.parse(input, nextPos);
    if (idProbe.ok) {
      const afterId = ws.parse(input, idProbe.pos);
      const eqPos = afterId.ok ? afterId.pos : idProbe.pos;
      if (eqPos < input.length && input[eqPos] === "=") break;
    }
    const elem = prefixed.parse(input, nextPos);
    if (!elem.ok) break;
    if (elem.pos === nextPos && items.length > 0) break; // no progress
    items.push(elem.value);
    cur = elem.pos;
  }
  if (items.length === 0) return fail(pos, "sequence");
  if (items.length === 1) return ok(items[0], cur);
  return ok({ type: "sequence", rules: items } as GrammarRule, cur);
});

/** Alternation: sequence (('|' | '/') sequence)* */
const alternation: Parser<GrammarRule> = mkParser((input, pos) => {
  const first = sequence.parse(input, pos);
  if (!first.ok) return first;
  const alts: GrammarRule[] = [first.value];
  let cur = first.pos;
  for (;;) {
    const wsr = wsOrComment.parse(input, cur);
    const nextPos = wsr.ok ? wsr.pos : cur;
    // Accept both '|' and '/' as ordered choice operators (PEG convention)
    const pipe = char("|").parse(input, nextPos);
    const slash = pipe.ok ? pipe : char("/").parse(input, nextPos);
    if (!slash.ok) break;
    const wsr2 = wsOrComment.parse(input, slash.pos);
    const seqPos = wsr2.ok ? wsr2.pos : slash.pos;
    const next = sequence.parse(input, seqPos);
    if (!next.ok) syntaxError(nextPos, `expected an expression after '${input[nextPos]}'`);
    alts.push(next.value);
    cur = next.pos;
  }
  if (alts.length === 1) return ok(alts[0], cur);
  return ok({ type: "alternation", rules: alts } as GrammarRule, cur);
});

// ---------------------------------------------------------------------------
// Top-level grammar parser
// ---------------------------------------------------------------------------

/**
 * Parse a PEG grammar definition string into a map of named rules.
 *
 * Grammar syntax:
 * - `rule = expr` — rule definition
 * - `a b c` — sequence
 * - `a | b` — ordered alternation
 * - `a*` — zero or more
 * - `a+` — one or more
 * - `a?` — optional
 * - `"literal"` or `'literal'` — string literal
 * - `'a'..'z'` — character range
 * - `.` — any character
 * - `!a` — negation
 * - `(group)` — grouping
 * - `ruleName` — reference to another rule
 *
 * @throws Error on invalid grammar syntax
 */
export function parseGrammarDef(source: string): Map<string, GrammarRule> {
  const rules = new Map<string, GrammarRule>();
  let pos = 0;

  // Skip leading whitespace/comments
  const skipWs = () => {
    const r = wsOrComment.parse(source, pos);
    if (r.ok) pos = r.pos;
  };

  skipWs();

  let previous: string | undefined;
  while (pos < source.length) {
    // Parse rule name
    const nameResult = identifier.parse(source, pos);
    if (!nameResult.ok) {
      const got = JSON.stringify(source.slice(pos, pos + 20));
      syntaxError(
        pos,
        previous === undefined
          ? `expected rule name, got ${got}`
          : `rule '${previous}' can't continue with ${got} (a rule spans lines only inside ` +
              `parentheses or before '|')`
      );
    }
    const name = nameResult.value;
    if (rules.has(name)) syntaxError(pos, `rule '${name}' is defined twice`);
    pos = nameResult.pos;

    // Skip whitespace
    const w1 = ws.parse(source, pos);
    if (w1.ok) pos = w1.pos;

    // Expect '='
    if (pos >= source.length || source[pos] !== "=") {
      syntaxError(pos, `expected '=' after rule name '${name}'`);
    }
    pos++; // skip '='

    // The expression may start on the next line
    skipWs();

    // Parse the rule expression
    const exprResult = alternation.parse(source, pos);
    if (!exprResult.ok) {
      syntaxError(
        pos,
        `expected expression for rule '${name}', got ${JSON.stringify(source.slice(pos, pos + 20))}`
      );
    }

    rules.set(name, exprResult.value);
    pos = exprResult.pos;
    previous = name;

    skipWs();
  }

  if (rules.size === 0) {
    throw new Error("Grammar is empty: no rules defined");
  }

  // Validate references
  for (const [name, rule] of rules) {
    validateReferences(rule, rules, name);
  }

  // Check for left recursion
  detectLeftRecursion(rules);

  return rules;
}

/** Validate that all rule references point to defined rules. */
function validateReferences(
  rule: GrammarRule,
  allRules: Map<string, GrammarRule>,
  context: string
): void {
  switch (rule.type) {
    case "reference":
      if (!allRules.has(rule.name)) {
        throw new Error(`Undefined rule '${rule.name}' referenced in '${context}'`);
      }
      break;
    case "sequence":
    case "alternation":
      for (const r of rule.rules) validateReferences(r, allRules, context);
      break;
    case "repetition":
      validateReferences(rule.rule, allRules, context);
      break;
    case "optional":
      validateReferences(rule.rule, allRules, context);
      break;
    case "negation":
      validateReferences(rule.rule, allRules, context);
      validateReferences(rule.then, allRules, context);
      break;
    case "lookahead":
      validateReferences(rule.rule, allRules, context);
      break;
    case "action":
      validateReferences(rule.rule, allRules, context);
      break;
    case "literal":
    case "charRange":
    case "any":
      break;
  }
}

/**
 * Detect direct and indirect left recursion in the grammar.
 * Throws a descriptive error if found.
 *
 * A reference is in "left position" if it can be reached without consuming
 * input. That includes every element of a sequence that follows only nullable
 * elements (`"x"? a`, `b a` with `b = "x"*`), and the operand of `!` / `&`
 * predicates, which run at the current position.
 */
function detectLeftRecursion(rules: Map<string, GrammarRule>): void {
  const nullable = computeNullable(rules);
  for (const [name] of rules) {
    const visited = new Set<string>();
    isLeftRecursive(name, rules, nullable, visited, [name]);
  }
}

/** Fixpoint: the set of rule names that can succeed without consuming input. */
function computeNullable(rules: Map<string, GrammarRule>): Set<string> {
  const nullable = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, rule] of rules) {
      if (!nullable.has(name) && isNullable(rule, nullable)) {
        nullable.add(name);
        changed = true;
      }
    }
  }
  return nullable;
}

/** Can `rule` succeed without consuming input, given the nullable rule names so far? */
function isNullable(rule: GrammarRule, nullable: Set<string>): boolean {
  switch (rule.type) {
    case "literal":
      return rule.value.length === 0;
    case "charRange":
    case "any":
      return false;
    case "sequence":
      return rule.rules.every((r) => isNullable(r, nullable));
    case "alternation":
      return rule.rules.some((r) => isNullable(r, nullable));
    case "repetition":
      return rule.min === 0 || isNullable(rule.rule, nullable);
    case "optional":
    case "lookahead":
      return true;
    case "negation":
      return isNullable(rule.then, nullable);
    case "reference":
      return nullable.has(rule.name);
    case "action":
      return isNullable(rule.rule, nullable);
  }
}

function isLeftRecursive(
  ruleName: string,
  rules: Map<string, GrammarRule>,
  nullable: Set<string>,
  visited: Set<string>,
  path: string[]
): void {
  const rule = rules.get(ruleName);
  if (!rule) return;
  checkLeftRefs(rule, rules, nullable, visited, path);
}

/** Walk every reference reachable in left position; throw on reaching `path[0]`. */
function checkLeftRefs(
  rule: GrammarRule,
  rules: Map<string, GrammarRule>,
  nullable: Set<string>,
  visited: Set<string>,
  path: string[]
): void {
  switch (rule.type) {
    case "reference": {
      if (rule.name === path[0]) {
        throw new Error(
          `Left recursion detected: ${path.join(" -> ")} -> ${rule.name}. ` +
            `PEG parsers cannot handle left recursion. ` +
            `Rewrite using iteration (e.g., 'a (op a)*' instead of 'a = a op a').`
        );
      }
      if (visited.has(rule.name)) return;
      visited.add(rule.name);
      isLeftRecursive(rule.name, rules, nullable, visited, [...path, rule.name]);
      return;
    }
    case "sequence":
      for (const r of rule.rules) {
        checkLeftRefs(r, rules, nullable, visited, path);
        if (!isNullable(r, nullable)) break;
      }
      return;
    case "alternation":
      for (const r of rule.rules) checkLeftRefs(r, rules, nullable, visited, path);
      return;
    case "optional":
    case "repetition":
    case "lookahead":
    case "action":
      checkLeftRefs(rule.rule, rules, nullable, visited, path);
      return;
    case "negation":
      // `!e then`: `e` runs at the current position, then `then` does too.
      checkLeftRefs(rule.rule, rules, nullable, visited, path);
      checkLeftRefs(rule.then, rules, nullable, visited, path);
      return;
    case "literal":
    case "charRange":
    case "any":
      return;
  }
}

// ---------------------------------------------------------------------------
// Parser builder — compile GrammarRule IR into a runnable Parser
// ---------------------------------------------------------------------------

/**
 * Build a `Grammar<T>` from a map of grammar rules.
 *
 * @param rules - Named grammar rules (from `parseGrammarDef`)
 * @param startRule - Which rule to use as the entry point (defaults to the first rule)
 * @returns A Grammar that can parse input strings. Its results are nested arrays of matched text;
 *   `T` is not checked against the rules.
 */
export function buildParser<T = unknown>(
  rules: Map<string, GrammarRule>,
  startRule?: string
): Grammar<T> {
  const start = startRule ?? rules.keys().next().value!;
  if (!rules.has(start)) {
    throw new Error(`Start rule '${start}' not found in grammar`);
  }

  // The furthest failure of any rule since the last `parseAll` began.
  let furthestPos = 0;
  let furthestExpected = "unknown";
  const track = (p: Parser<unknown>): Parser<unknown> =>
    mkParser((input, pos) => {
      const r = p.parse(input, pos);
      if (!r.ok && r.pos >= furthestPos) {
        furthestPos = r.pos;
        furthestExpected = r.expected;
      }
      return r;
    });

  const build = (wrap: (p: Parser<unknown>) => Parser<unknown>): Parser<unknown> => {
    // References look their rule up here when they run, so rules can be mutually recursive.
    const parsers = new Map<string, Parser<unknown>>();
    for (const [name, rule] of rules) {
      parsers.set(name, wrap(buildRule(rule, rules, parsers)));
    }
    return parsers.get(start)!;
  };
  // Tracking costs a stack frame per rule, which `parse` needn't pay in nesting depth.
  const plain = build((p) => p);
  const tracked = build(track);

  return {
    rules,
    startRule: start,
    parse(input: string, pos = 0): ParseResult<T> {
      return plain.parse(input, pos) as ParseResult<T>;
    },
    parseAll(input: string): T {
      furthestPos = 0;
      furthestExpected = "unknown";
      const result = tracked.parse(input, 0);
      if (!result.ok) {
        throw new ParseError(input, furthestPos, furthestExpected);
      }
      if (result.pos !== input.length) {
        throw new ParseError(input, result.pos, "end of input");
      }
      return result.value as T;
    },
  };
}

/** Compile a single GrammarRule into a Parser. */
function buildRule(
  rule: GrammarRule,
  allRules: Map<string, GrammarRule>,
  parsers: Map<string, Parser<unknown>>
): Parser<unknown> {
  switch (rule.type) {
    case "literal":
      return mkParser((input, pos) => {
        if (input.startsWith(rule.value, pos)) {
          return ok(rule.value, pos + rule.value.length);
        }
        return fail(pos, JSON.stringify(rule.value));
      });

    case "charRange":
      return mkParser((input, pos) => {
        if (pos < input.length && input[pos] >= rule.from && input[pos] <= rule.to) {
          return ok(input[pos], pos + 1);
        }
        return fail(pos, `'${rule.from}'..'${rule.to}'`);
      });

    case "any":
      return mkParser((input, pos) => {
        if (pos < input.length) return ok(input[pos], pos + 1);
        return fail(pos, "any character");
      });

    case "sequence": {
      const subs = rule.rules.map((r) => buildRule(r, allRules, parsers));
      return mkParser((input, pos) => {
        const values: unknown[] = [];
        let cur = pos;
        for (const sub of subs) {
          const r = sub.parse(input, cur);
          if (!r.ok) return r;
          values.push(r.value);
          cur = r.pos;
        }
        return ok(values, cur);
      });
    }

    case "alternation": {
      const subs = rule.rules.map((r) => buildRule(r, allRules, parsers));
      return mkParser((input, pos) => {
        let bestFail: ParseResult<unknown> | null = null;
        for (const sub of subs) {
          const r = sub.parse(input, pos);
          if (r.ok) return r;
          if (!bestFail || r.pos > bestFail.pos) bestFail = r;
        }
        return bestFail ?? fail(pos, "alternation");
      });
    }

    case "repetition": {
      const sub = buildRule(rule.rule, allRules, parsers);
      return mkParser((input, pos) => {
        const values: unknown[] = [];
        let cur = pos;
        for (;;) {
          if (rule.max !== null && values.length >= rule.max) break;
          const r = sub.parse(input, cur);
          if (!r.ok) break;
          // An empty match counts towards `min` (`e+` is `e e*`), then ends the loop.
          if (r.pos === cur && values.length >= rule.min) break;
          values.push(r.value);
          cur = r.pos;
        }
        if (values.length < rule.min) {
          return fail(pos, `at least ${rule.min} repetition(s)`);
        }
        return ok(values, cur);
      });
    }

    case "optional": {
      const sub = buildRule(rule.rule, allRules, parsers);
      return mkParser((input, pos) => {
        const r = sub.parse(input, pos);
        if (r.ok) return r;
        return ok(null, pos);
      });
    }

    case "negation": {
      const neg = buildRule(rule.rule, allRules, parsers);
      const then = buildRule(rule.then, allRules, parsers);
      return mkParser((input, pos) => {
        const r = neg.parse(input, pos);
        if (r.ok) return fail(pos, "negation to fail");
        return then.parse(input, pos);
      });
    }

    case "lookahead": {
      const la = buildRule(rule.rule, allRules, parsers);
      return mkParser((input, pos) => {
        const r = la.parse(input, pos);
        if (r.ok) return ok("", pos); // succeed but consume nothing
        return fail(pos, "positive lookahead");
      });
    }

    case "reference": {
      return mkParser((input, pos) => {
        const target = parsers.get(rule.name);
        if (!target) return fail(pos, `rule '${rule.name}'`);
        return target.parse(input, pos);
      });
    }

    case "action": {
      const sub = buildRule(rule.rule, allRules, parsers);
      return mkParser((input, pos) => {
        const r = sub.parse(input, pos);
        if (!r.ok) return r;
        // Actions are a future concern — for now, pass through
        return r;
      });
    }
  }
}
