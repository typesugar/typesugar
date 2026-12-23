import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import * as ts from "typescript";
import * as diagnostics from "../src/diagnostics.js";

/**
 * Two branches that each take the next free code merge into a catalog where
 * one error silently replaces the other: the map keeps the last entry of a
 * code. So the entries are read from the source, before the map drops any.
 */
describe("diagnostic codes", () => {
  const source = ts.createSourceFile(
    "diagnostics.ts",
    readFileSync(new URL("../src/diagnostics.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true
  );

  const descriptors: Array<{ name: string; code: string }> = [];
  const entries: Array<{ code: string; name: string }> = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      /^TS\d+$/.test(node.name.text) &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      const code = node.initializer.properties
        .filter(ts.isPropertyAssignment)
        .find((p) => p.name.getText() === "code");
      descriptors.push({ name: node.name.text, code: code?.initializer.getText() ?? "none" });
    }
    if (ts.isVariableDeclaration(node) && node.name.getText() === "DIAGNOSTIC_CATALOG") {
      const list = (node.initializer as ts.NewExpression).arguments![0];
      for (const entry of (list as ts.ArrayLiteralExpression).elements) {
        const [code, name] = (entry as ts.ArrayLiteralExpression).elements;
        entries.push({ code: code.getText(), name: name.getText() });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  const repeated = (values: string[]): string[] =>
    values.filter((value, i) => values.indexOf(value) !== i);

  it("belong to one descriptor each, named after its code", () => {
    expect(descriptors.length).toBeGreaterThan(50);
    expect(descriptors.filter((d) => d.name !== `TS${d.code}`)).toEqual([]);
    expect(repeated(descriptors.map((d) => d.code))).toEqual([]);
  });

  it("are each in the catalog once, under their own descriptor", () => {
    expect(entries.filter((e) => e.name !== `TS${e.code}`)).toEqual([]);
    expect(repeated(entries.map((e) => e.code))).toEqual([]);
    expect(entries.map((e) => e.name).sort()).toEqual(descriptors.map((d) => d.name).sort());
    expect(diagnostics.DIAGNOSTIC_CATALOG.size).toBe(entries.length);
  });
});
