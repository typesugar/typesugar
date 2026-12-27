/**
 * Runs the goal files of `fixtures/instance-goals` through the transform.
 *
 * Each member of a file's `interface Goals` is a type to find an instance for,
 * and the comment after it is the answer: `// => eqSet(eqString)`. A goal
 * becomes a `summon` or an `implicit()` call where the interface is, and what
 * the call became is read back from the output, in the words of the comments.
 * `// => a // implicit: b` is for a goal where the two differ.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { transformAll, type Files, type Transformed } from "./external-types-harness.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/instance-goals");

const read = (name: string): string => fs.readFileSync(path.join(FIXTURES, name), "utf8");

/** The names of the goal files that have such a text, without `.ts`. */
const filesWith = (text: RegExp): string[] =>
  fs
    .readdirSync(FIXTURES)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => f.replace(/\.ts$/, ""))
    .filter((name) => text.test(read(name + ".ts")));

/** What each module of `scope/` holds, once for all goal files. */
const scope: Files = Object.fromEntries(
  fs.readdirSync(path.join(FIXTURES, "scope")).map((f) => [`scope/${f}`, read(`scope/${f}`)])
);

type Use = "summon" | "implicit";

interface GoalAnswer {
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
        const [forSummon, forImplicit = forSummon] = line.split("// => ")[1].split("// implicit: ");
        const expected = (use === "summon" ? forSummon : forImplicit).trim();
        goals.push({ name, type, expected });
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

/** `eqSet(eqString)` of `(eqSet_eqString ??= eqSet(eqString))`: the variable only keeps it. */
function madeBy(value: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(value) &&
    ts.isBinaryExpression(value.expression) &&
    value.expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken
    ? value.expression.right
    : value;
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
          ? value.arguments[0]
          : value;
      const text = asked ? madeBy(asked).getText() : "nothing";
      found.set(node.name.getText(), text.replace(/\s+/g, " ").replace(/__(\w+)_ts0__/g, "$1"));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The diagnostics of one call, in the words of the comments. */
export function saidOf(
  t: Said,
  name: string,
  of = "const"
): { failed?: string; more: string[]; raw: string[] } {
  const line = (d: { line: number }): string => t.source[d.line - 1] ?? "";
  const own = t.located.filter((d) => new RegExp(`${of} ${name}\\b`).test(line(d)));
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
      const [, all] = /note: ([^\n]*) are (?:(?:both|all) )?for /.exec(message)!;
      failed = `TS9052 ${all.replace(/ \([^)]*\)/g, "")} both fit: ${tied[1]}`;
      continue;
    }
    const brought =
      /(?:(?:is|are)(?: copied by)?|uses?|compares? with) (\S+), which \S+ also exports, not (?:with |by )?(.*?)(?:\n|$)/.exec(
        message
      );
    if (brought) {
      more.push(`TS9053 ${brought[1]} is used, not ${brought[2].replace(/\(.*/, "")}`);
      continue;
    }
    // remove-in 0.7.0: this, with TS9054
    if (message.startsWith("[TS9054]")) {
      for (const [, used] of message.matchAll(/ used (\S+)$/gm))
        more.push(`TS9054 0.5.0 used ${used}`);
      const ignored = [...message.matchAll(/^.*(?:0\.5 ignored it|which it ignored too)$/gm)];
      const fields = ignored.flatMap(([l]) => [...l.matchAll(/`(\w+)`/g)].map((m) => m[1]));
      if (fields.length > 0) more.push(`TS9054 ${fields.join(", ")}`);
      continue;
    }
    const copied = /'([^']+)' is .* so it is copied by reference/.exec(message);
    if (copied) more.push(`${copied[1]} is copied by reference`);
    const missing =
      /No instance found for `(.*)`$/m.exec(message) ??
      /note: field `.*?`: (.*?)(?: uses \S+, which needs | needs | — no instance|$)/m.exec(message);
    if (missing) {
      const steps = [...message.matchAll(/ (?:uses \S+, which )?needs (?!itself)(.*)/g)].map(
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
function answersOf(name: string, use: Use): GoalAnswer[] {
  const { goals, code } = callsFor(read(`${name}.ts`), use);
  const files = { "main.ts": code, ...scope };
  const t = transformAll(files, ["main.ts"]);
  const said = { located: t.located["main.ts"], source: files["main.ts"].split("\n") };
  const output = outputOf(t.code["main.ts"]);
  return goals.map(({ name: goal, type, expected }) => {
    const { failed, more } = saidOf(said, goal);
    const made = output.get(goal) ?? "nothing";
    const isCopy = made.includes("=>") || /^\(?\{/.test(made);
    const actual = [failed ?? (isCopy ? `no instance: ${type}` : made), ...new Set(more)].join(
      " | "
    );
    return { goal: type, expected, actual };
  });
}

// ============================================================================
// Derived types
// ============================================================================

/**
 * The typeclasses whose derives use generic instances. The goal files say the answers for the
 * others too, some with instances that std doesn't have: those aren't compared.
 */
export const DERIVES: readonly string[] = ["Eq", "Clone"];

/** What each field of a derived type in a goal file uses, and what the comment after the type says. */
function derivedAnswersOf(file: string): GoalAnswer[] {
  const text = read(`${file}.ts`);
  const types = [
    ...text.matchAll(/@derive\(([^)]*)\) \*\/ interface (\w+) [^{]*\{(.*)\} \/\/ => (.*)$/gm),
  ];
  const main = `import { derive } from "typesugar";\n${text.replace(/^interface Goals \{[^]*?^\}$/m, "")}`;
  const t = transformAll({ ...scope, "main.ts": main });
  const said: Said = { located: t.located["main.ts"], source: main.split("\n") };
  const usesOf = usesIn(t.code["main.ts"]);
  return types.flatMap(([, derives, name, body, comment]) => {
    const fields = [...body.replace(/<.*?>|\{.*?\}/g, "").matchAll(/(\w+)\??:/g)].map((m) => m[1]);
    const all = derives.split(", ");
    const answers = comment.split("; ").filter((_, i) => DERIVES.includes(all[i] ?? all[0]));
    return answers.map((answer, i) => {
      const typeclass = all.filter((tc) => DERIVES.includes(tc))[i];
      const { failed, more } = saidOf(said, name, "interface");
      const actual = [failed ?? usesOf(name, typeclass, fields), ...new Set(more)].join(" | ");
      const goal = `${typeclass}<${name}>`;
      return { goal, expected: answer.replace(new RegExp(`^${typeclass} `), ""), actual };
    });
  });
}

/**
 * Each way to ask for an instance, with the files that have goals for it. The pattern is looser
 * than what reads the goals, so a goal that can no longer be read isn't one that nobody misses.
 */
export const GOALS_OF: readonly {
  readonly use: string;
  readonly files: readonly string[];
  readonly answers: (file: string) => GoalAnswer[];
}[] = [
  ...(["summon", "implicit"] as const).map((use) => ({
    use,
    files: filesWith(/\binterface Goals\b/),
    answers: (file: string) => answersOf(file, use),
  })),
  { use: "a derive", files: filesWith(/@derive\(.*=>/), answers: derivedAnswersOf },
];

/** `tags: eqSet(eqString), n: in place`: what the companion `name.typeclass` in `code` does with each field. */
export function usesIn(
  code: string
): (name: string, typeclass: string, fields: readonly string[]) => string {
  const file = ts.createSourceFile("out.ts", code, ts.ScriptTarget.Latest, true);
  /** The functions for the types that nothing fits: `eq_string_or_null`. */
  const apart = new Map<string, ts.Node>();
  const companions = new Map<string, ts.Node>();
  const visit = (node: ts.Node, namespace?: string): void => {
    if (ts.isFunctionDeclaration(node) && node.name && /^(eq|clone)_/.test(node.name.text)) {
      apart.set(node.name.text, node);
    }
    if (namespace && ts.isVariableDeclaration(node)) {
      companions.set(`${namespace}.${node.name.getText()}`, node);
    }
    const within = ts.isModuleDeclaration(node) ? node.name.text : namespace;
    ts.forEachChild(node, (child) => visit(child, within));
  };
  visit(file);

  const inPlace = "in place";
  const instanceText = (value: ts.Expression): string => {
    const made = madeBy(value);
    if (!ts.isCallExpression(made)) return made.getText().replace(/__(\w+)_ts0__/g, "$1");
    const part = apart.get(made.expression.getText());
    if (!part)
      return `${made.expression.getText()}(${made.arguments.map(instanceText).join(", ")})`;
    const fields = [...fieldsOf(part)].filter(([, use]) => use !== inPlace);
    if (fields.length > 0) return `{ ${fields.map((f) => f.join(": ")).join(", ")} }`;
    const whole = useOf(methodOf(part)!);
    return whole === inPlace ? inPlace : `{ ${whole} }`;
  };
  /** What compares or copies a value: the instance, or those of its elements. */
  const useOf = (node: ts.Node): string => {
    if (ts.isParenthesizedExpression(node)) return useOf(node.expression);
    if (ts.isConditionalExpression(node)) {
      if (/ == null$/.test(node.condition.getText())) return useOf(node.whenFalse);
      return `[${[node.whenTrue, node.whenFalse]
        .map(useOf)
        .join(", ")
        .replace(/, \[(.*)\]$/, ", $1")}]`;
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression: on, name } = node.expression;
      if (/^(equals|clone)$/.test(name.text)) return instanceText(on);
      if (name.text === "findIndex") {
        const [each] = node.arguments as unknown as [ts.ArrowFunction];
        const use = useOf((each.body as ts.PrefixUnaryExpression).operand);
        return use === inPlace || use.startsWith("[") ? use : `eqArray(${use})`;
      }
    }
    let found = inPlace;
    ts.forEachChild(node, (child) => {
      if (found === inPlace && !ts.isTypeNode(child)) found = useOf(child);
    });
    return found;
  };
  /** The uses in the first method of an instance: `a.x === b.x && …`, or `{ ...a, x: … }`. */
  const fieldsOf = (instance: ts.Node): Map<string, string> => {
    const uses = new Map<string, string>();
    const read = (node: ts.Node): void => {
      const field =
        ts.isPropertyAccessExpression(node) && node.expression.getText() === "a" && node.name.text;
      if (field) {
        let whole: ts.Node = node;
        while (!isResult(whole) && !isFieldEnd(whole)) whole = whole.parent;
        if (!uses.has(field)) uses.set(field, useOf(whole));
        return;
      }
      ts.forEachChild(node, read);
    };
    const isFieldEnd = (node: ts.Node): boolean => {
      const { parent } = node;
      const isAnd =
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      let top: ts.Node = node;
      while (ts.isBinaryExpression(top.parent)) top = top.parent;
      return (isAnd && isResult(top)) || ts.isPropertyAssignment(parent);
    };
    const isResult = ({ parent }: ts.Node): boolean =>
      ts.isReturnStatement(parent) || ts.isArrowFunction(parent);
    const method = methodOf(instance);
    if (method) read(method);
    return uses;
  };
  /** A function apart gives its instance as arrow functions, a companion as methods. */
  const methodOf = (instance: ts.Node): ts.Node | undefined =>
    (ts.isPropertyAssignment(instance) || ts.isMethodDeclaration(instance)) &&
    /^(equals|clone)$/.test(instance.name.getText())
      ? ts.isMethodDeclaration(instance)
        ? instance.body
        : instance.initializer
      : ts.forEachChild(instance, methodOf);
  return (name, typeclass, fields) => {
    const companion = companions.get(`${name}.${typeclass}`);
    if (!companion) return "nothing";
    // `{ ...a }` copies those that it doesn't name.
    const uses = new Map([...fields.map((f) => [f, inPlace] as const), ...fieldsOf(companion)]);
    return [...uses].map((f) => f.join(": ")).join(", ");
  };
}
