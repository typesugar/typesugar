/**
 * Runs the goal files of `fixtures/instance-goals` through the transform.
 *
 * Each member of a file's `interface Goals` is a type to find an instance for,
 * and the comment after it is the answer: `// => eqSet(eqString)`. A goal
 * becomes a `summon` or an `implicit()` call where the interface is, and what
 * the call became is read back from the output, in the words of the comments.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { transformAll, type Files, type Transformed } from "./external-types-harness.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/instance-goals");

const read = (name: string): string => fs.readFileSync(path.join(FIXTURES, name), "utf8");

/** The names of the goal files, without `.ts`. */
export const goalFiles = fs
  .readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".ts"))
  .map((f) => f.replace(/\.ts$/, ""));

/** What each module of `scope/` holds, once for all goal files. */
const scope: Files = Object.fromEntries(
  fs.readdirSync(path.join(FIXTURES, "scope")).map((f) => [`scope/${f}`, read(`scope/${f}`)])
);

export type Use = "summon" | "implicit";

export interface GoalAnswer {
  readonly goal: string;
  readonly expected: string;
  readonly actual: string;
}

/** What the transform said of one file, and its text. */
interface Said {
  readonly located: Transformed["located"][string];
  readonly source: readonly string[];
}

interface Goal {
  readonly name: string;
  readonly type: string;
  readonly expected: string;
}

/** The goals of a file, and its text with a call in place of each. */
function callsFor(text: string, use: Use): { goals: Goal[]; code: string } {
  const file = ts.createSourceFile("goals.ts", text, ts.ScriptTarget.Latest, true);
  const goals: Goal[] = [];
  const typeclasses = new Set<string>();
  const edits: { start: number; end: number; text: string }[] = [];
  const visit = (node: ts.Node, depth: number): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "Goals") {
      const calls = node.members.filter(ts.isPropertySignature).map((member) => {
        const type = member.type!.getText();
        const name = `goal${goals.length}`;
        const line = text.slice(member.end, text.indexOf("\n", member.end));
        goals.push({ name, type, expected: line.split("// => ")[1].trim() });
        const [, typeclass, of] = /^(\w+)<(.*)>$/s.exec(type)!;
        const call = use === "summon" ? `summon<${type}>()` : `asked${typeclass}<${of}>()`;
        typeclasses.add(typeclass);
        return `${depth === 0 ? "export " : ""}const ${name} = ${call};`;
      });
      edits.push({ start: node.getStart(), end: node.end, text: calls.join("\n") });
    }
    ts.forEachChild(node, (child) => visit(child, depth + 1));
  };
  ts.forEachChild(file, (node) => visit(node, 0));
  let code = text;
  for (const { start, end, text: calls } of edits.reverse()) {
    code = code.slice(0, start) + calls + code.slice(end);
  }
  const asked = [...typeclasses].map(
    (tc) =>
      `function asked${tc}<T>(instance: ${tc}<T> = implicit()): ${tc}<T> { return instance; }\n`
  );
  const head =
    use === "summon"
      ? `import { derive, summon } from "typesugar";\n`
      : `import { derive, implicit } from "typesugar";\n${asked.join("")}`;
  return { goals, code: head + code };
}

/** `eqSet(eqString)`: what the call became, on one line. */
export function outputOf(code: string): Map<string, string> {
  const file = ts.createSourceFile("out.ts", code, ts.ScriptTarget.Latest, true);
  const found = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const value = node.initializer;
      const asked =
        ts.isCallExpression(value) && value.expression.getText().startsWith("asked")
          ? (value.arguments[0]?.getText() ?? "nothing")
          : value.getText();
      found.set(node.name.getText(), asked.replace(/\s+/g, " ").replace(/__(\w+)_ts0__/g, "$1"));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The diagnostics of one call, in the words of the comments. */
export function saidOf(t: Said, name: string): { failed?: string; more: string[]; raw: string[] } {
  const line = (d: { line: number }): string => t.source[d.line - 1] ?? "";
  const own = t.located.filter((d) => line(d).includes(`const ${name} =`));
  const more: string[] = [];
  let failed: string | undefined;
  const untagged = (message: string): void => {
    for (const [, value] of message.matchAll(
      /(\S+) (?:\([^)]*\) )?(?:is|makes) an? [^\n]*?no @impl tag/g
    ))
      more.push(`no @impl on ${value}`);
  };
  for (const { message } of own) {
    const tied = /instances fit (.*) equally well/.exec(message);
    if (tied) {
      const [, all] = /note: ([^\n]*) are (?:both|all) for /.exec(message)!;
      failed = `TS9052 ${all.replace(/ \([^)]*\)/g, "")} both fit: ${tied[1]}`;
      continue;
    }
    const brought = /(?:is|uses?) (\S+), which \S+ also exports, not (.*?)(?:\n|$)/.exec(message);
    if (brought) {
      more.push(`TS9053 ${brought[1]} is used, not ${brought[2].replace(/\(.*/, "")}`);
      continue;
    }
    const missing = /No instance found for `(.*)`$/m.exec(message);
    if (missing) {
      const steps = [...message.matchAll(/uses \S+, which needs (.*)/g)].map(
        (m) => ` needs ${m[1]}`
      );
      // Of a type without an end, the first step says it.
      const needs = message.includes("the type has no end") ? steps.slice(0, 1) : steps;
      const alias = /(.*) stands for a use of (\S+) /.exec(message);
      const why = message.includes("needs itself")
        ? "the type contains itself"
        : message.includes("the type has no end")
          ? "still growing after 32 levels"
          : alias
            ? `${alias[1].replace(/^.*?: /, "").trim()} can't be followed to ${alias[2]}`
            : "no instance";
      failed = `${why}: ${missing[1]}${needs.join("")}`;
    }
    untagged(message);
  }
  return { failed, more, raw: own.map((d) => `${d.severity}: ${d.message}`) };
}

/** The answers of one goal file, for `summon` or for `implicit()`. */
export function answersOf(name: string, use: Use): (GoalAnswer & { raw: string[] })[] {
  const { goals, code } = callsFor(read(`${name}.ts`), use);
  const files = { "main.ts": code.replace(/goals-/g, ""), ...scope };
  const t = transformAll(files, ["main.ts"]);
  const said = { located: t.located["main.ts"], source: files["main.ts"].split("\n") };
  const output = outputOf(t.code["main.ts"]);
  return goals.map(({ name: goal, type, expected }) => {
    const { failed, more, raw } = saidOf(said, goal);
    const made = output.get(goal) ?? "nothing";
    const isCopy = made.includes("=>") || made.startsWith("{");
    const actual = [failed ?? (isCopy ? `no instance: ${type}` : made), ...new Set(more)].join(
      " | "
    );
    return { goal: type, expected, actual, raw };
  });
}
