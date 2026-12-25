/**
 * `derived<TC<T>>()` writes an `@impl` tag (PEP-073 Wave 0). The `.d.ts` of a
 * library said only `cloneItem: Clone<Item>`, which will no longer be enough
 * for a project that installs it.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { emitDeclarations, transformAll, transformErrors } from "./external-types-harness.js";

const HEAD = `import { derived } from "typesugar";
import type { Clone, Eq } from "@typesugar/std";
export interface Item { n: number }
export interface Tag { s: string }
`;

function transform(source: string): string {
  const t = transformAll({ "main.ts": HEAD + source });
  expect(transformErrors(t)).toEqual({});
  return t.code["main.ts"];
}

/** The tags that TypeScript reads on the constant. */
function tagsOf(code: string, name: string): string[] {
  const file = ts.createSourceFile("main.ts", code, ts.ScriptTarget.Latest, true);
  const statement = file.statements.find(
    (s): s is ts.VariableStatement =>
      ts.isVariableStatement(s) && s.declarationList.declarations[0].name.getText() === name
  );
  return ts.getJSDocTags(statement!).map((tag) => tag.tagName.text);
}

describe("the @impl tag of derived<...>()", () => {
  it("is in the output and in the .d.ts", () => {
    const code = transform("export const cloneItem = derived<Clone<Item>>();");
    expect(code).toMatch(/\/\*\* @impl \*\/\s*export const cloneItem: Clone<Item> = /);
    expect(emitDeclarations({ "main.ts": code })["main.d.ts"]).toMatch(
      /\/\*\* @impl \*\/\s*export declare const cloneItem: Clone<Item>;/
    );
  });

  it("is there for one with an annotation", () => {
    const code = transform("export const cloneItem: Clone<Item> = derived();");
    expect(tagsOf(code, "cloneItem")).toEqual(["impl"]);
  });

  it("joins the constant's own comment, which stays as it is", () => {
    const code = transform(`// A line comment.
/** Copies an item. */
export const cloneItem = derived<Clone<Item>>();
/**
 * Compares two items.
 * @deprecated Use ===
 */
export const eqItem = derived<Eq<Item>>();
// Not a doc comment.
export const last = derived<Eq<Tag>>();`);
    expect(code).toContain("// A line comment.\n/** Copies an item.\n * @impl\n */\nexport const");
    expect(code.match(/Copies an item/g)).toHaveLength(1);
    expect(code).toContain(
      "/**\n * Compares two items.\n * @deprecated Use ===\n * @impl\n */\nexport const eqItem"
    );
    expect(tagsOf(code, "eqItem")).toEqual(["deprecated", "impl"]);
    expect(code).toContain("// Not a doc comment.\n/** @impl */\nexport const last");
  });

  it("isn't written twice", () => {
    const code = transform(`/** @impl Clone<Item> */
export const cloneItem = derived<Clone<Item>>();`);
    expect(tagsOf(code, "cloneItem")).toEqual(["impl"]);
  });
});
