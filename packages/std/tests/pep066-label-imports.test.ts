/**
 * PEP-066 Wave 0 (§6): labels are imported names.
 *
 * A label means a macro only in a file that imports it: by name (renameable)
 * or with a side-effect import of its syntax module, which brings in all of
 * that module's labels under their own names. A named import beats a
 * side-effect one; two side-effect imports offering one label conflict in
 * that file only (TS9227); a continuation label that is also another
 * package's label conflicts too. Label-only named imports are removed from
 * the output.
 */
import { describe, it, expect, beforeAll } from "vitest";
import * as ts from "typescript";

import "@typesugar/macros";
import "@typesugar/std/macros";
import "@typesugar/contracts/macros";

import { transformCode } from "@typesugar/transformer";
import {
  computeFileLabelScope,
  defineLabeledBlockMacro,
  globalRegistry,
  globalResolutionScope,
  registerProgramHost,
  type MacroContext,
} from "@typesugar/core";

const OTHER_MODULE = "@pep066-test/other/syntax";
const OTHER_MARKER = "__pep066_other_par__";
const YIELD_MODULE = "@pep066-test/yield/syntax";

beforeAll(() => {
  // Another package offering `par:`: a different macro under the same label.
  globalRegistry.register(
    defineLabeledBlockMacro({
      name: "pep066OtherPar",
      label: "par",
      syntaxModule: OTHER_MODULE,
      expand(ctx: MacroContext) {
        return ctx.factory.createExpressionStatement(ctx.factory.createIdentifier(OTHER_MARKER));
      },
    })
  );
  // A package whose label is std's continuation `yield:`.
  globalRegistry.register(
    defineLabeledBlockMacro({
      name: "pep066YieldLabel",
      label: "yield",
      syntaxModule: YIELD_MODULE,
      expand(ctx: MacroContext) {
        return ctx.factory.createEmptyStatement();
      },
    })
  );
});

const errors = (r: { diagnostics: { severity: string }[] }) =>
  r.diagnostics.filter((d) => d.severity === "error");

describe("PEP-066 §6: labels are imported names", () => {
  it("expands a label imported under another name, and removes the import", () => {
    const code = `
import { let as doLet } from "@typesugar/std/syntax/do";
doLet: {
  x << [1, 2, 3];
}
yield: { x * 2 }
`;
    const result = transformCode(code, { fileName: "pep066-renamed.ts" });
    expect(errors(result)).toEqual([]);
    expect(result.code).toContain(".map(");
    expect(result.code).not.toContain("doLet");
    // The label-only specifier is gone from the output.
    expect(result.code).not.toMatch(/import\s*\{[^}]*\blet\b/);
  });

  it("leaves the label's own name unbound after a renaming import", () => {
    const code = `
import { let as doLet } from "@typesugar/std/syntax/do";
let: {
  x << [1, 2, 3];
}
yield: { x }
`;
    const result = transformCode(code, { fileName: "pep066-own-name.ts" });
    expect(result.code).toContain("let: {");
    expect(result.diagnostics.some((d) => d.code === 9224)).toBe(true);
  });

  it("brings in only the labels a file names", () => {
    const code = `
import { par } from "@typesugar/std/syntax/do";
let: {
  x << [1, 2, 3];
}
yield: { x }
`;
    const result = transformCode(code, { fileName: "pep066-only-par.ts" });
    expect(result.code).toContain("let: {");
    const hint = result.diagnostics.find((d) => d.code === 9224);
    expect(hint?.message).toContain("letYield");
  });

  it("expands contract labels imported under other names", () => {
    const code = `
import { requires as pre } from "@typesugar/contracts/syntax";
export function sqrt(x: number): number {
  pre: {
    x >= 0;
  }
  return Math.sqrt(x);
}
`;
    const result = transformCode(code, { fileName: "pep066-contract.ts" });
    expect(errors(result)).toEqual([]);
    expect(result.code).not.toContain("pre:");
    expect(result.code).toContain("x >= 0");
  });

  it("a named import beats a side-effect import of the same label", () => {
    const code = `
import "@typesugar/std/syntax/do";
import { par } from "${OTHER_MODULE}";
par: {
  a << [1];
}
`;
    const result = transformCode(code, { fileName: "pep066-named-wins.ts" });
    expect(result.diagnostics.filter((d) => d.code === 9227)).toEqual([]);
    expect(result.code).toContain(OTHER_MARKER);
  });

  it("two side-effect imports offering one label conflict (TS9227) and leave it alone", () => {
    const code = `
import "@typesugar/std/syntax/do";
import "${OTHER_MODULE}";
par: {
  a << [1];
}
`;
    const result = transformCode(code, { fileName: "pep066-conflict.ts" });
    const conflict = result.diagnostics.find((d) => d.code === 9227);
    expect(conflict?.message).toContain("'par:'");
    expect(result.code).not.toContain(OTHER_MARKER);
    expect(result.code).toContain("par: {");
  });

  it("the same label from two packages is fine in files that import one each", () => {
    const std = transformCode(
      `import "@typesugar/std/syntax/do";\npar: {\n  a << [1];\n  b << [2];\n}\nyield: { a + b }\n`,
      { fileName: "pep066-std-only.ts" }
    );
    expect(std.diagnostics.filter((d) => d.code === 9227)).toEqual([]);
    expect(std.code).not.toContain(OTHER_MARKER);
    const other = transformCode(`import "${OTHER_MODULE}";\npar: {\n  a << [1];\n}\n`, {
      fileName: "pep066-other-only.ts",
    });
    expect(other.code).toContain(OTHER_MARKER);
  });

  describe("the import that a TS9224 hint offers to add", () => {
    const fixesOf = (code: string) => {
      // Inside the package, so that std's syntax modules resolve from it.
      const fileName = new URL("./pep066-hint.virtual.ts", import.meta.url).pathname;
      // Another package's `yield:` above gets a hint of its own.
      const hint = transformCode(code, { fileName }).diagnostics.find(
        (d) => d.code === 9224 && !d.message.includes("'yield:'")
      );
      return (hint?.data?.fixes ?? []).map((f) => ({
        text: f.edits.map((e) => e.newText.trim()).join(),
        isApplied: f.preferred && f.safe,
      }));
    };
    const LET = `let: {\n  x << [1];\n}\nyield: { x }\n`;
    const ADD_DO = `import "@typesugar/std/syntax/do";`;

    it("is applied when it is the only one", () => {
      expect(fixesOf(LET)).toEqual([{ text: ADD_DO, isApplied: true }]);
    });

    it("is left to a person when it brings in a label the file has from elsewhere", () => {
      expect(fixesOf(`import "${OTHER_MODULE}";\n${LET}`)).toEqual([
        { text: ADD_DO, isApplied: false },
      ]);
      expect(fixesOf(`import "${YIELD_MODULE}";\n${LET}`)).toEqual([
        { text: ADD_DO, isApplied: false },
      ]);
    });

    it("is one of the project's own packages, and not another that offers the label", () => {
      const PAR = `par: {\n  a << [1];\n}\nyield: { a }\n`;
      expect(fixesOf(PAR)).toEqual([{ text: ADD_DO, isApplied: true }]);
    });

    it("is one of several, for a comprehension used as an expression", () => {
      const code = `export const f = () => par: {\n  a << [1];\n}\nyield: { a }\n`;
      expect(fixesOf(code)).toEqual([
        { text: ADD_DO, isApplied: false },
        { text: `import "${OTHER_MODULE}";`, isApplied: false },
      ]);
    });
  });

  it("a label that is another label's continuation conflicts (TS9227)", () => {
    const code = `
import "@typesugar/std/syntax/do";
import "${YIELD_MODULE}";
let: {
  x << [1];
}
yield: { x }
`;
    const result = transformCode(code, { fileName: "pep066-continuation.ts" });
    const conflict = result.diagnostics.find((d) => d.code === 9227);
    expect(conflict?.message).toContain("'yield:'");
  });

  it("follows a re-export: effect's do module offers std's labels", () => {
    const code = `
import { let as effLet } from "@typesugar/effect/syntax/do";
effLet: {
  x << [1, 2];
}
yield: { x }
`;
    const result = transformCode(code, { fileName: "pep066-effect.ts" });
    expect(errors(result)).toEqual([]);
    expect(result.code).toContain(".map(");
    expect(result.code).not.toContain("effLet");
  });

  it("does not report a label-only import as unused (TS6133)", async () => {
    const { createLabelImportRule } = await import("@typesugar/macros");
    const code = `import { let as doLet } from "@typesugar/std/syntax/do";\ndoLet: {\n  x << [1];\n}\nyield: { x }\n`;
    // Inside the package, so `@typesugar/std/syntax/do` resolves from it.
    const fileName = new URL("./pep066-unused.virtual.ts", import.meta.url).pathname;
    const host = ts.createCompilerHost({ noUnusedLocals: true, module: ts.ModuleKind.ESNext });
    const realGet = host.getSourceFile.bind(host);
    host.getSourceFile = (name, lang, ...rest) =>
      name === fileName
        ? ts.createSourceFile(name, code, lang, true)
        : realGet(name, lang, ...rest);
    const realExists = host.fileExists.bind(host);
    host.fileExists = (name) => name === fileName || realExists(name);
    const program = ts.createProgram(
      [fileName],
      {
        noUnusedLocals: true,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ES2022,
      },
      host
    );
    const sf = program.getSourceFile(fileName)!;
    const unused = program
      .getSemanticDiagnostics(sf)
      .filter((d) => d.code === 6133 || d.code === 6192);
    expect(unused.length).toBeGreaterThan(0);
    const rule = createLabelImportRule();
    for (const d of unused) {
      expect(rule.shouldSuppress(d, program.getTypeChecker(), sf, { program })).toBe(true);
    }
  });

  it("an export of the same name outside a syntax module is not a label", () => {
    // std's index exports the `match` expression macro; the `match:` label is
    // `@typesugar/std/syntax/match`'s export. Same package, same name.
    const fileName = new URL("./pep066-match-fn.ts", import.meta.url).pathname;
    const result = transformCode(
      `import { match } from "@typesugar/std";\nexport const r = (x: number) => match(x).case(1).then("a").else("b");\n`,
      { fileName }
    );
    expect(errors(result)).toEqual([]);
    expect([...globalResolutionScope.getLabelBindings(fileName).keys()]).toEqual([]);
  });

  /** The labels an import gives a file whose syntax module is a file in memory. */
  const labelsWithModule = (importLine: string, module: { path: string; text: string }) => {
    const main = "/v/app/main.ts";
    const files: Record<string, string> = {
      [main]: importLine,
      [module.path]: module.text,
      "/v/packages/std/package.json": `{"name":"@typesugar/std"}`,
    };
    const options: ts.CompilerOptions = {
      noLib: true,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
      paths: { "@typesugar/std/syntax/do": [module.path] },
    };
    const host: ts.CompilerHost = {
      ...ts.createCompilerHost(options),
      getSourceFile: (name, lang) =>
        files[name] === undefined ? undefined : ts.createSourceFile(name, files[name], lang, true),
      fileExists: (name) => files[name] !== undefined,
      readFile: (name) => files[name],
      directoryExists: undefined,
      realpath: undefined,
      getCurrentDirectory: () => "/v/app",
    };
    const program = ts.createProgram([main], options, host);
    registerProgramHost(program, host);
    const scope = computeFileLabelScope(program.getSourceFile(main)!, program.getTypeChecker());
    return [...scope.bindings.keys()].sort();
  };

  it("where the import resolves, the module's own exports decide, not its specifier", () => {
    const stub = { path: "/v/app/stub.ts", text: "export const other = 1;\n" };
    expect(labelsWithModule(`import "@typesugar/std/syntax/do";`, stub)).toEqual([]);
    expect(labelsWithModule(`import { let as d } from "@typesugar/std/syntax/do";`, stub)).toEqual(
      []
    );
  });

  it("a syntax module built before labels were exported still gives its labels", () => {
    const old = {
      path: "/v/packages/std/src/syntax/do.ts",
      text: "/** @syntax-labels letYield */\nexport const marker = true;\n",
    };
    expect(labelsWithModule(`import "@typesugar/std/syntax/do";`, old)).toEqual([
      "all",
      "let",
      "par",
      "seq",
    ]);
  });

  it("reads a syntax module's package.json through the program's host", () => {
    const real = {
      path: "/v/packages/std/src/syntax/do.ts",
      text: "/** @syntax-labels letYield */\nexport const marker = true;\nconst letLabel = 1;\nexport { letLabel as let };\n",
    };
    expect(
      labelsWithModule(`import { let as d } from "../packages/std/src/syntax/do";`, real)
    ).toEqual(["d"]);
  });

  it("the label table holds no AST nodes (it outlives the program)", () => {
    const fileName = new URL("./pep066-no-nodes.ts", import.meta.url).pathname;
    transformCode(
      `import { let as doLet } from "@typesugar/std/syntax/do";\nimport "@typesugar/std/syntax/do";\nimport "${OTHER_MODULE}";\ndoLet: {\n  x << [1];\n}\nyield: { x }\n`,
      { fileName }
    );
    const bindings = [...globalResolutionScope.getLabelBindings(fileName).values()];
    const problems = globalResolutionScope.getLabelProblems(fileName);
    expect(bindings.length).toBeGreaterThan(0);
    expect(problems.length).toBeGreaterThan(0);
    // Only plain data may be held: strings, numbers, booleans and objects of
    // them. The macro definition is long-lived anyway, so it is the one
    // reference allowed; anything else (a node, a symbol, a checker) would
    // keep its program alive.
    const plain = (v: unknown, at: string): void => {
      if (v === undefined || v === null) return;
      if (["string", "number", "boolean"].includes(typeof v)) return;
      expect(Object.getPrototypeOf(v), at).toBe(Object.prototype);
      for (const [k, inner] of Object.entries(v as object)) plain(inner, `${at}.${k}`);
    };
    for (const record of [...bindings, ...problems]) {
      for (const [key, value] of Object.entries(record)) {
        if (key !== "macro") plain(value, key);
      }
    }
  });
});
