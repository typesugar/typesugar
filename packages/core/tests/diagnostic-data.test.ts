import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import {
  addDeriveEdit,
  importEdit,
  jsDocTagEdit,
  mapDiagnosticData,
  mapUnchangedSpan,
  topLevelNames,
  type DiagnosticData,
  type FixEdit,
} from "../src/index.js";

const parse = (text: string) => ts.createSourceFile("/p/a.ts", text, ts.ScriptTarget.Latest, true);
const apply = (text: string, edit: FixEdit | undefined) =>
  edit ? text.slice(0, edit.start) + edit.newText + text.slice(edit.end) : "(no edit)";
const addImport = (text: string, ...args: [string, Parameters<typeof importEdit>[2], object?]) =>
  apply(text, importEdit(parse(text), ...args));

describe("importEdit", () => {
  it("adds to the file's import of the module, keeping the rest of the line", () => {
    expect(addImport(`import { a } from "m"; // keep\n`, "m", [{ name: "b" }])).toBe(
      `import { a, b } from "m"; // keep\n`
    );
  });

  it("keeps a list written over several lines that way, with its comments", () => {
    const text = `import {\n  a, // first\n  b,\n} from "m";\n`;
    expect(addImport(text, "m", [{ name: "c", typeOnly: true }])).toBe(
      `import {\n  a, // first\n  b,\n  type c,\n} from "m";\n`
    );
  });

  it("leaves a comment with the name or the import it follows", () => {
    const list = `import {\n  a, // about a\n} from "m";\n`;
    expect(addImport(list, "m", [{ name: "b" }])).toBe(
      `import {\n  b,\n  a, // about a\n} from "m";\n`
    );
    const line = `import { a } from "x"; // about x\nuse(a);\n`;
    expect(addImport(line, "m", [{ name: "b" }])).toBe(
      `import { a } from "x"; // about x\nimport { b } from "m";\nuse(a);\n`
    );
  });

  it("does not add a value to a type-only import", () => {
    expect(addImport(`import type { A } from "m";\n`, "m", [{ name: "b" }])).toBe(
      `import type { A } from "m";\nimport { b } from "m";\n`
    );
    expect(addImport(`import type { A } from "m";\n`, "m", [{ name: "B", typeOnly: true }])).toBe(
      `import type { A, B } from "m";\n`
    );
  });

  it("follows the file's quotes and line breaks", () => {
    expect(addImport(`import { a } from 'x';\r\nuse(a);\r\n`, "m", [{ name: "b" }])).toBe(
      `import { a } from 'x';\r\nimport { b } from 'm';\r\nuse(a);\r\n`
    );
  });

  it("puts a first import after a directive and a licence, before an attached comment", () => {
    const text = `/* licence */\n"use client";\n// @ts-ignore\nimport "x";\n`;
    expect(addImport(text, "typesugar/required", [], { first: true })).toBe(
      `/* licence */\n"use client";\nimport "typesugar/required";\n// @ts-ignore\nimport "x";\n`
    );
  });

  it("puts an import above the first statement and its doc comment", () => {
    expect(addImport(`#!/usr/bin/env node\n/** Doc */\nrun();\n`, "m", [{ name: "b" }])).toBe(
      `#!/usr/bin/env node\nimport { b } from "m";\n\n/** Doc */\nrun();\n`
    );
  });

  it("is undefined when there is nothing to add", () => {
    expect(importEdit(parse(`import { a } from "m";`), "m", [{ name: "a" }])).toBeUndefined();
    expect(importEdit(parse(`import "m";`), "m", [])).toBeUndefined();
  });

  it("imports a default export, into the file's import where that has none", () => {
    const x = [{ name: "x", isDefault: true }];
    expect(addImport(`import { a } from "m";\n`, "m", x)).toBe(`import x, { a } from "m";\n`);
    expect(addImport(`import * as m from "m";\n`, "m", x)).toBe(`import x, * as m from "m";\n`);
    // TypeScript has no `import type x, { a }`, and a value can't join a type import.
    for (const text of [`import type { A } from "m";`, `import y from "m";`, `import "m";`]) {
      expect(addImport(text, "m", x)).toBe(`${text}\nimport x from "m";`);
    }
  });
});

describe("JSDoc edits", () => {
  const derive = (text: string, index = 0) => {
    const sf = parse(text);
    return apply(text, addDeriveEdit(sf, sf.statements[index] as ts.InterfaceDeclaration, "Eq"));
  };

  it("writes a comment where there is none", () => {
    expect(derive(`export interface P { x: number }\n`)).toBe(
      `/** @derive(Eq) */\nexport interface P { x: number }\n`
    );
  });

  it("extends the comment there is", () => {
    expect(derive(`/** A point. */\ninterface P {}\n`)).toBe(
      `/**\n * A point.\n * @derive(Eq)\n */\ninterface P {}\n`
    );
    expect(derive(`/**\n * A point.\n */\ninterface P {}\n`)).toBe(
      `/**\n * A point.\n * @derive(Eq)\n */\ninterface P {}\n`
    );
  });

  it("extends the @derive there is, as a tag or a decorator", () => {
    expect(derive(`/** @derive(Show) */\ninterface P {}\n`)).toBe(
      `/** @derive(Show, Eq) */\ninterface P {}\n`
    );
    expect(derive(`/** @derive() */\ninterface P {}\n`)).toBe(
      `/** @derive(Eq) */\ninterface P {}\n`
    );
    expect(derive(`@derive(Show)\nclass P {}\n`)).toBe(`@derive(Show, Eq)\nclass P {}\n`);
  });

  it("extends the decorator that is typesugar's by the file's imports", () => {
    const derive = (text: string) => {
      const sf = ts.createSourceFile("a.ts", text, ts.ScriptTarget.Latest, true);
      const options = { noLib: true, noResolve: true };
      const host = { ...ts.createCompilerHost(options), getSourceFile: () => sf };
      const checker = ts.createProgram(["a.ts"], options, host).getTypeChecker();
      const target = sf.statements.find(ts.isClassDeclaration)!;
      return apply(text, addDeriveEdit(sf, target, "Eq", checker));
    };
    const renamed = `import { derive as d } from "typesugar";\n`;
    expect(derive(`${renamed}@d(Show)\nclass P {}\n`)).toBe(`${renamed}@d(Show, Eq)\nclass P {}\n`);
    const own = `const derive = (n: number): any => {};\n`;
    expect(derive(`${own}@derive(1)\nclass P {}\n`)).toBe(
      `${own}/** @derive(Eq) */\n@derive(1)\nclass P {}\n`
    );
  });

  it("refuses text that would end the comment", () => {
    const sf = parse(`interface P {}`);
    expect(jsDocTagEdit(sf, sf.statements[0], ["@x */ evil()"])).toBeUndefined();
  });
});

describe("topLevelNames", () => {
  it("finds imports, destructured variables and declarations", () => {
    const sf = parse(
      `import d, { a as b } from "m"; import * as ns from "n"; const { p, q: [r] } = v; type T = 1;`
    );
    expect([...topLevelNames(sf)].sort()).toEqual(["T", "b", "d", "ns", "p", "r"]);
  });
});

describe("moving positions to the text as written", () => {
  // `F<A>` became `$<F, A>`: everything after it is 3 further on.
  const written = "f: F<A>; g: B;";
  const program = "f: $<F, A>; g: B;";
  const toWritten = (p: number) => (p <= 3 ? p : p >= 10 ? p - 3 : null);
  const span = (start: number, end: number) =>
    mapUnchangedSpan(program, written, toWritten, start, end);

  it("moves a span the rewrite left alone, and an insertion point", () => {
    expect(span(12, 16)).toEqual({ start: 9, end: 13 });
    expect(span(17, 17)).toEqual({ start: 14, end: 14 });
  });

  it("has no counterpart for a span the rewrite changed", () => {
    expect(span(3, 10)).toBeUndefined();
    expect(span(5, 6)).toBeUndefined();
  });

  it("drops a fix when one of its edits can't be moved, and keeps the others", () => {
    const edit = (start: number, end: number) => ({ file: "a.ts", start, end, newText: "x" });
    const fix = (id: string, edits: FixEdit[]) => ({
      id,
      description: id,
      preferred: true,
      safe: true,
      edits,
    });
    const data: DiagnosticData = {
      message: "m",
      category: "typeclass",
      notes: [],
      labels: [],
      fixes: [fix("both", [edit(12, 16), edit(3, 10)]), fix("moved", [edit(12, 16)])],
    };
    const out = mapDiagnosticData(data, (_file, start, end) => span(start, end));
    expect(out.fixes).toEqual([fix("moved", [edit(9, 13)])]);
  });
});
