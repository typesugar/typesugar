import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { GLOBAL_TYPES, GLOBAL_VALUES } from "../src/project-checker/missing-globals.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const lib = path.dirname(
  fs.realpathSync(path.join(repoRoot, "node_modules/typescript/package.json"))
);

describe("the globals that TypeScript's checker has an error without", () => {
  /** By the function that looks one up: the names it is given, but with `false` for "report errors". */
  const lookedUp = new Map<string, Set<string>>();
  const text = fs.readFileSync(path.join(lib, "lib/typescript.js"), "utf-8");
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
    const [name] = node.arguments;
    const reports = node.arguments.at(-1)!;
    if (!name || !ts.isStringLiteral(name) || reports.kind === ts.SyntaxKind.FalseKeyword) return;
    const names = lookedUp.get(node.expression.text) ?? new Set();
    lookedUp.set(node.expression.text, names.add(name.text));
  };
  visit(ts.createSourceFile("typescript.js", text, ts.ScriptTarget.Latest));
  const by = (...functions: string[]) =>
    functions.flatMap((name) => [...(lookedUp.get(name) ?? [])]).sort();

  it("are the ones that an edit can come to need", () => {
    const types = by("getGlobalType", "getGlobalTypeSymbol", "getGlobalTypeAliasSymbol");
    expect(types).toEqual([...GLOBAL_TYPES].sort());
    expect(by("getGlobalValueSymbol")).toEqual([...GLOBAL_VALUES].sort());
  });
});
