import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MacroContext } from "@typesugar/core";
import { defineSchemaProvider, SchemaError } from "../src/index.js";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(__dirname, "__provider_"));
  fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, "words.txt"), "red green");
});
afterEach(() => fs.rmSync(root, { recursive: true }));

/** A provider whose schema is the list of words a template may use. */
function wordProvider(file = "words.txt") {
  const load = vi.fn((files: readonly { text: string }[]) => {
    if (files[0].text === "broken") throw new SchemaError("broken schema");
    return new Set(files[0].text.split(" "));
  });
  const macro = defineSchemaProvider<Set<string>>({
    name: "word",
    module: "words",
    description: "test",
    inputs: (site) => ({ project: "default", files: [site.resolve(root, file)] }),
    load,
    expand(words, site) {
      const template = site.node.template as ts.NoSubstitutionTemplateLiteral;
      if (words.has(template.text)) return ts.factory.createStringLiteral(template.text);
      const start = template.getStart() + 1;
      throw new SchemaError(`no word "${template.text}"`, { start, end: template.end - 1 });
    },
  });
  return { load, macro };
}

function expand(
  macro: ReturnType<typeof wordProvider>["macro"],
  source: string,
  onDependency = () => {}
) {
  const sourceFile = ts.createSourceFile(
    path.join(root, "src/a.ts"),
    source,
    ts.ScriptTarget.Latest,
    true
  );
  const node = (sourceFile.statements[0] as ts.ExpressionStatement)
    .expression as ts.TaggedTemplateExpression;
  const dependencies: string[] = [];
  const errors: { at: string; message: string }[] = [];
  const ctx = {
    sourceFile,
    program: { getCompilerOptions: () => ({}), getCurrentDirectory: () => "/" },
    addDependency: (file: string) => {
      dependencies.push(file);
      onDependency();
    },
    reportError: (at: ts.Node, message: string) =>
      errors.push({ at: source.slice(at.pos, at.end), message }),
  } as unknown as MacroContext;
  const result = macro.expand(ctx, node);
  return { result, unexpanded: result === (node as ts.Node), dependencies, errors };
}

describe("defineSchemaProvider", () => {
  it("loads a schema once for many call sites, and again when it changes", () => {
    const { load, macro } = wordProvider();
    for (let i = 0; i < 5; i++) expect(expand(macro, "word`red`").errors).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);

    fs.writeFileSync(path.join(root, "words.txt"), "blue");
    expect(expand(macro, "word`red`").errors).toHaveLength(1);
    expect(expand(macro, "word`blue`").errors).toEqual([]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("doesn't keep a schema under another version's hash", () => {
    const { macro } = wordProvider();
    const words = path.join(root, "words.txt");
    // Changed between the hash of the file and the read of it, then put back.
    let uses = 0;
    const during = expand(macro, "word`red`", () => {
      if (++uses === 2) fs.writeFileSync(words, "blue");
    });
    expect(during.errors).toHaveLength(1);
    fs.writeFileSync(words, "red green");
    expect(expand(macro, "word`red`").errors).toEqual([]);
  });

  it("makes every call site depend on the schema, cached or not", () => {
    const { macro } = wordProvider();
    const words = path.join(root, "words.txt");
    expect(expand(macro, "word`red`").dependencies).toContain(words);
    expect(expand(macro, "word`green`").dependencies).toContain(words);
  });

  it("reports an error at its span and leaves the call as written", () => {
    const { errors, unexpanded } = expand(wordProvider().macro, "word`pink`");
    expect(errors).toEqual([{ at: "pink", message: 'no word "pink"' }]);
    expect(unexpanded).toBe(true);
  });

  it("reports a broken schema at each tag, loading it once", () => {
    fs.writeFileSync(path.join(root, "words.txt"), "broken");
    const { load, macro } = wordProvider();
    for (let i = 0; i < 2; i++) {
      expect(expand(macro, "word`red`").errors).toEqual([{ at: "word", message: "broken schema" }]);
    }
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("depends on a missing schema file, so creating it re-expands", () => {
    const { dependencies, errors } = expand(wordProvider("later.txt").macro, "word`red`");
    expect(dependencies).toContain(path.join(root, "later.txt"));
    expect(errors[0].message).toBe('Cannot read "later.txt".');
  });

  it.each(["../outside.txt", "/etc/passwd"])("refuses to read %s", (file) => {
    const { dependencies, errors } = expand(wordProvider(file).macro, "word`red`");
    expect(errors).toHaveLength(1);
    expect(dependencies).toEqual([]);
  });
});
