/**
 * The fix for TS9226: an arm for each case a `match` leaves out, whose body
 * throws until somebody writes it. Never marked safe: what the arm should do
 * is the author's decision, and the throw is only a visible placeholder.
 */

import * as ts from "typescript";
import {
  indentAt,
  isSyntheticNode,
  newLineOf,
  printFixNode,
  type DiagnosticFix,
} from "@typesugar/core";
import type { MatchCoverage } from "./match.js";

const f = ts.factory;

/** A literal key as the coverage analysis writes it (`"a"`, `1`, `true`, `null`). */
function literalOf(key: string): ts.Expression | undefined {
  if (key.startsWith('"')) return f.createStringLiteral(JSON.parse(key) as string);
  if (key === "true") return f.createTrue();
  if (key === "false") return f.createFalse();
  if (key === "null") return f.createNull();
  if (key === "undefined") return f.createIdentifier("undefined");
  const n = Number(key);
  if (key === "" || !Number.isFinite(n)) return undefined;
  const digits = f.createNumericLiteral(Math.abs(n));
  return n < 0 ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, digits) : digits;
}

/** `{ field: value }`, with a name that isn't an identifier quoted: a pattern takes no other. */
function tagPattern(field: string, value: ts.Expression): ts.Expression {
  const name = /^[A-Za-z_$][\w$]*$/.test(field) ? field : f.createStringLiteral(field);
  return f.createObjectLiteralExpression([f.createPropertyAssignment(name, value)]);
}

/** The pattern each missing case is matched by; undefined when one can't be written. */
function missingPatterns(
  coverage: MatchCoverage
): { key: string; pattern: ts.Expression }[] | undefined {
  if (coverage.kind !== "missing") return undefined;
  const out: { key: string; pattern: ts.Expression }[] = [];
  for (const key of coverage.keys) {
    const literal = literalOf(key);
    if (!literal) return undefined;
    const isVariant = coverage.field !== undefined && key !== "null" && key !== "undefined";
    out.push({
      key,
      pattern: isVariant ? tagPattern(coverage.field!, literal) : literal,
    });
  }
  return out;
}

function throwTodo(what: string): ts.ThrowStatement {
  return f.createThrowStatement(
    f.createNewExpression(f.createIdentifier("Error"), undefined, [
      f.createStringLiteral(`TODO: handle ${what}`),
    ])
  );
}

/** `(() => { throw new Error("TODO: ...") })()`: an expression of type `never`. */
function throwingExpression(what: string): ts.Expression {
  return f.createCallExpression(
    f.createParenthesizedExpression(
      f.createArrowFunction(
        undefined,
        undefined,
        [],
        undefined,
        undefined,
        f.createBlock([throwTodo(what)])
      )
    ),
    undefined,
    []
  );
}

const describe = (keys: readonly string[]): string =>
  `Add ${keys.length === 1 ? "an arm" : "arms"} for ${keys.join(", ")} that throw${keys.length === 1 ? "s" : ""} until written`;

/** `.case(<missing>).then(<throws>)` for each missing case, or `.else(<throws>)`. */
export function missingChainArmsFix(
  chain: ts.CallExpression,
  coverage: MatchCoverage
): DiagnosticFix | undefined {
  if (isSyntheticNode(chain)) return undefined;
  const sf = chain.getSourceFile();
  const patterns = missingPatterns(coverage);
  if (!patterns && coverage.kind !== "not-enumerable") return undefined;

  // Each link is built on a placeholder, which is left out of the edit.
  const root = f.createIdentifier("_");
  const call = (on: ts.Expression, name: string, arg: ts.Expression) =>
    f.createCallExpression(f.createPropertyAccessExpression(on, name), undefined, [arg]);
  const links = patterns
    ? patterns.map(({ key, pattern }) =>
        call(call(root, "case", pattern), "then", throwingExpression(key))
      )
    : [call(root, "else", throwingExpression("the remaining values"))];

  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line;
  const multiline = lineOf(chain.getStart(sf)) !== lineOf(chain.end);
  const separator = multiline ? newLineOf(sf) + indentAt(sf, chain.end) : "";
  return {
    id: patterns ? "add-missing-arms" : "add-fallback-arm",
    description: patterns
      ? describe(patterns.map((p) => p.key))
      : "Add an .else() that throws until written",
    preferred: true,
    safe: false,
    edits: [
      {
        file: sf.fileName,
        start: chain.end,
        end: chain.end,
        newText: links.map((l) => separator + printFixNode(l, sf).slice(root.text.length)).join(""),
      },
    ],
  };
}

/** `case <missing>: throw ...` for each missing case of a `match:` switch. */
export function missingSwitchCasesFix(
  labeled: ts.LabeledStatement,
  coverage: MatchCoverage
): DiagnosticFix | undefined {
  if (isSyntheticNode(labeled) || !ts.isSwitchStatement(labeled.statement)) return undefined;
  const patterns = missingPatterns(coverage);
  if (!patterns) return undefined;
  const sf = labeled.getSourceFile();
  const block = labeled.statement.caseBlock;
  const last = block.clauses[block.clauses.length - 1];
  if (!last) return undefined;
  // After the last case, or before a default that only throws.
  const next = block.clauses.find(ts.isDefaultClause);
  const nl = newLineOf(sf);
  const indent = indentAt(sf, last.getStart(sf));
  const clauses = patterns.map(({ key, pattern }) =>
    printFixNode(f.createCaseClause(pattern, [throwTodo(key)]), sf)
      .split(nl)
      .join(nl + indent)
  );
  const at = next ? next.getStart(sf) : last.end;
  return {
    id: "add-missing-arms",
    description: describe(patterns.map((p) => p.key)),
    preferred: true,
    safe: false,
    edits: [
      {
        file: sf.fileName,
        start: at,
        end: at,
        newText: clauses.map((c) => (next ? c + nl + indent : nl + indent + c)).join(""),
      },
    ],
  };
}
