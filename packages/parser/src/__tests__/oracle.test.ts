/**
 * Random grammars, written out as grammar text and read back, then run through
 * the runtime parser, the macro's parser and `generateParserCode`. Each result
 * must equal that of the small PEG interpreter below, which follows the
 * definition of PEG and shares no code with the package. It has no errors:
 * those are only compared between the three engines.
 */
import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { generateParserAst } from "../codegen-ast.js";
import { generateParserCode } from "../codegen.js";
import { buildParser, parseGrammarDef } from "../grammar.js";
import type { Grammar, GrammarRule } from "../types.js";

type Rules = Map<string, GrammarRule>;
type Match = [value: unknown, pos: number] | null;

const SEED = 1;
const GRAMMARS = 150;
const INPUTS_PER_GRAMMAR = 12;
const RULE_NAMES = ["r0", "r1", "r2"];
const INPUT_CHARS = ["a", "b", "c", "é", "😀", "'", "\\", "\n"];

let state = SEED;
function random(below: number): number {
  state = (state * 1664525 + 1013904223) >>> 0;
  return Math.floor((state / 2 ** 32) * below);
}
const pick = <T>(options: readonly T[]): T => options[random(options.length)];
const listOf = <T>(n: number, make: () => T): T[] => Array.from({ length: n }, make);

// ---------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------

const literal = (value: string): GrammarRule => ({ type: "literal", value });
const range = (from: string, to: string): GrammarRule => ({ type: "charRange", from, to });
const any: GrammarRule = { type: "any" };

function randomRule(depth: number): GrammarRule {
  const sub = () => randomRule(depth - 1);
  switch (depth === 0 ? random(4) : random(11)) {
    case 0:
      return literal(pick(["a", "b", "ab", "", "é", "😀", "'", '"', "\\", "\n"]));
    case 1:
      return pick([range("a", "b"), range("b", "c")]);
    case 2:
      return any;
    case 3:
      return { type: "reference", name: pick(RULE_NAMES) };
    case 4:
    case 5:
      return { type: "sequence", rules: listOf(2 + random(2), sub) };
    case 6:
    case 7:
      return { type: "alternation", rules: listOf(2 + random(2), sub) };
    case 8:
      // Half of them repeat something that can match nothing.
      return {
        type: "repetition",
        rule: random(2) === 0 ? sub() : { type: "optional", rule: sub() },
        min: random(2),
        max: null,
      };
    case 9:
      return { type: "optional", rule: sub() };
    default:
      return random(2) === 0
        ? { type: "negation", rule: sub(), then: literal("") }
        : { type: "lookahead", rule: sub() };
  }
}

/** How tightly each form binds, loosest first. */
const enum Level {
  Alternation,
  Sequence,
  Prefix,
  Suffix,
  Primary,
}

/** `rule` as grammar text, with varied spacing, quotes, comments and choice operators. */
function print(rule: GrammarRule, level: Level, inGroup: boolean): string {
  const quote = (s: string) => {
    const q = pick([`'`, `"`]);
    return q + s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replaceAll(q, `\\${q}`) + q;
  };
  const at = (own: Level, body: (inGroup: boolean) => string) =>
    level > own ? `(${body(true)})` : body(inGroup);
  switch (rule.type) {
    case "literal":
      return quote(rule.value);
    case "charRange":
      return quote(rule.from) + pick(["..", " .. ", inGroup ? "\n.. " : ".. "]) + quote(rule.to);
    case "any":
      return ".";
    case "reference":
      return rule.name;
    case "sequence":
      // Only a group may break a sequence across lines.
      return at(Level.Sequence, (g) =>
        rule.rules
          .map((r) => print(r, Level.Prefix, g))
          .join(pick(g ? [" ", "  ", "\n ", " // | ) =\n "] : [" ", "\t"]))
      );
    case "alternation":
      return at(Level.Alternation, (g) =>
        rule.rules
          .map((r) => print(r, Level.Sequence, g))
          .join(pick([" | ", " / ", "\n  | ", " // =\n  / "]))
      );
    case "repetition":
      return at(
        Level.Suffix,
        (g) => print(rule.rule, Level.Primary, g) + (rule.min === 0 ? "*" : "+")
      );
    case "optional":
      return at(Level.Suffix, (g) => `${print(rule.rule, Level.Primary, g)}?`);
    case "negation":
      return at(Level.Prefix, (g) => `!${print(rule.rule, Level.Suffix, g)}`);
    case "lookahead":
      return at(Level.Prefix, (g) => `&${print(rule.rule, Level.Suffix, g)}`);
    case "action":
      throw new Error("the grammar text has no actions");
  }
}

// ---------------------------------------------------------------------------
// Oracle
// ---------------------------------------------------------------------------

/** Match `start` at the beginning of `input`; throws if a rule re-enters itself at one position. */
function interpret(rules: Rules, start: string, input: string): Match {
  const active = new Set<string>();
  const match = (rule: GrammarRule, pos: number): Match => {
    switch (rule.type) {
      case "literal":
        return input.startsWith(rule.value, pos) ? [rule.value, pos + rule.value.length] : null;
      case "any":
        return pos < input.length ? [input.charAt(pos), pos + 1] : null;
      case "charRange": {
        const code = input.charCodeAt(pos); // NaN at the end, which is in no range
        return code >= rule.from.charCodeAt(0) && code <= rule.to.charCodeAt(0)
          ? [input.charAt(pos), pos + 1]
          : null;
      }
      case "sequence": {
        const values: unknown[] = [];
        for (const r of rule.rules) {
          const m = match(r, pos);
          if (!m) return null;
          values.push(m[0]);
          pos = m[1];
        }
        return [values, pos];
      }
      case "alternation":
        for (const r of rule.rules) {
          const m = match(r, pos);
          if (m) return m;
        }
        return null;
      case "repetition": {
        const values: unknown[] = [];
        if (rule.min === 1) {
          // `e+` is `e e*`: the first match is required, and may be empty.
          const first = match(rule.rule, pos);
          if (!first) return null;
          values.push(first[0]);
          pos = first[1];
        }
        for (;;) {
          const m = match(rule.rule, pos);
          if (!m || m[1] === pos) return [values, pos];
          values.push(m[0]);
          pos = m[1];
        }
      }
      case "optional":
        return match(rule.rule, pos) ?? [null, pos];
      case "negation":
        return match(rule.rule, pos) ? null : ["", pos];
      case "lookahead":
        return match(rule.rule, pos) ? ["", pos] : null;
      case "reference": {
        const key = `${rule.name}@${pos}`;
        if (active.has(key)) throw new Error(`left recursion reached: ${key}`);
        active.add(key);
        const m = match(rules.get(rule.name)!, pos);
        active.delete(key);
        return m;
      }
      case "action":
        throw new Error("the grammar text has no actions");
    }
  };
  return match({ type: "reference", name: start }, 0);
}

// ---------------------------------------------------------------------------

function fromAst(rules: Rules): Grammar<unknown> {
  const text = ts
    .createPrinter()
    .printNode(
      ts.EmitHint.Expression,
      generateParserAst(ts.factory, rules),
      ts.createSourceFile("o.ts", "", ts.ScriptTarget.Latest)
    );
  return new Function(
    ts.transpileModule(`return ${text}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } })
      .outputText
  )();
}

/** `parseAll`'s value, or the first line of its error (the emitters without `ParseError` stop there). */
function parseAll(parser: Grammar<unknown>, input: string): unknown {
  try {
    return { value: parser.parseAll(input) };
  } catch (e) {
    return { error: (e as Error).message.split("\n")[0] };
  }
}

describe("random grammars", () => {
  it("parse as a PEG interpreter does, in all three engines", () => {
    let compared = 0;
    let rejected = 0;
    for (let n = 0; n < GRAMMARS; n++) {
      const rules: Rules = new Map(RULE_NAMES.map((name) => [name, randomRule(3)]));
      const source = [...rules]
        .map(([name, rule]) => `${name} = ${print(rule, Level.Alternation, false)}`)
        .join("\n");

      let read: Rules;
      try {
        read = parseGrammarDef(source);
      } catch (e) {
        // Any other error is a fault in reading the grammar.
        expect((e as Error).message, source).toMatch(/^Left recursion detected/);
        rejected++;
        continue;
      }
      expect(read, source).toEqual(rules);

      const runtime = buildParser<unknown>(read);
      const engines: Array<[string, Grammar<unknown>]> = [
        ["runtime", runtime],
        ["macro", fromAst(read)],
        ["text", new Function(`return ${generateParserCode(read)}`)()],
      ];
      for (let i = 0; i < INPUTS_PER_GRAMMAR; i++) {
        const input = listOf(random(7), () => pick(INPUT_CHARS)).join("");
        const expected = interpret(rules, RULE_NAMES[0], input);
        for (const [engine, parser] of engines) {
          const r = parser.parse(input);
          const where = `${engine} on ${JSON.stringify(input)} with\n${source}`;
          expect(r.ok ? [r.value, r.pos] : null, where).toEqual(expected);
          expect(parseAll(parser, input), where).toEqual(parseAll(runtime, input));
        }
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(GRAMMARS * 4);
    expect(rejected).toBeGreaterThan(GRAMMARS / 5);
  });
});
