/**
 * keepMacroReferencedImports rescues an import binding TypeScript would elide
 * only when the expanded code references it as a value. A binding the code
 * uses only as a type must stay elided: the emitted `import { Shape }` of an
 * interface is "no export named 'Shape'" under ESM.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "node:path";
import { macroTransformerFactory } from "../src/pipeline.js";
import { keepMacroReferencedImports } from "../src/keep-imports.js";

const OPTS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
};

const DIR = path.resolve(__dirname, "__keep_imports_review__");

function emitJs(files: Record<string, string>, extra: ts.CompilerOptions = {}): string {
  const abs = new Map(Object.entries(files).map(([n, c]) => [path.join(DIR, n), c]));
  const options = { ...OPTS, ...extra };
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  const get = host.getSourceFile.bind(host);
  host.readFile = (f) => abs.get(f) ?? read(f);
  host.fileExists = (f) => abs.has(f) || ts.sys.fileExists(f);
  host.getSourceFile = (f, lang, onError, create) =>
    abs.has(f) ? ts.createSourceFile(f, abs.get(f)!, lang, true) : get(f, lang, onError, create);
  const main = path.join(DIR, Object.keys(files)[0]);
  const program = ts.createProgram([main], options, host);
  let js = "";
  program.emit(
    program.getSourceFile(main),
    (name, text) => {
      if (/\.jsx?$/.test(name)) js = text;
    },
    undefined,
    false,
    {
      before: [
        macroTransformerFactory(program, { cacheDir: false }),
        keepMacroReferencedImports(program),
      ],
    }
  );
  return js;
}

describe("keepMacroReferencedImports: the JSX factory", () => {
  const react = `export function createElement(tag: unknown, props?: unknown): unknown;
export const Fragment: unique symbol;
export const version: string;
`;
  // `cfg` drops the argument of a condition that isn't set, so the source names
  // the import and the expansion, but for the JSX, doesn't.
  const view = (importLine: string, use: string, jsx: string, pragma = "") =>
    `${pragma}import { cfg } from "@typesugar/macros";
${importLine}
declare global { namespace JSX { interface IntrinsicElements { b: {} } } }
export const version = cfg("a_condition_nobody_sets", ${use}, "none");
export const el = ${jsx};
`;

  it.each([
    ["React", `import * as React from "./react";`, "React.version", "<b />", "", {}],
    ["React for a fragment", `import * as React from "./react";`, "React.version", "<></>", "", {}],
    [
      "jsxFactory's root",
      `import * as P from "./react";`,
      "P.version",
      "<b />",
      "",
      { jsxFactory: "P.createElement" },
    ],
    [
      "a @jsx pragma's root",
      `import * as Q from "./react";`,
      "Q.version",
      "<b />",
      "/** @jsx Q.createElement */\n",
      {},
    ],
  ] as const)("keeps %s when only JSX still needs it", (_, importLine, use, jsx, pragma, extra) => {
    const js = emitJs(
      { "main.tsx": view(importLine, use, jsx, pragma), "react.d.ts": react },
      { jsx: ts.JsxEmit.React, ...extra }
    );
    const root = use.split(".")[0];
    expect(js).toContain(`version = "none"`);
    expect(js).toContain(`${root}.createElement(`);
    expect(js).toContain(importLine);
  });

  it("still drops it under the automatic runtime", () => {
    const js = emitJs(
      {
        "main.tsx": view(`import * as React from "./react";`, "React.version", "<b />"),
        "react.d.ts": react,
      },
      { jsx: ts.JsxEmit.ReactJSX }
    );
    expect(js).not.toContain("./react");
  });

  it("keeps a @jsx pragma's root in an import the macros rebuilt", () => {
    const js = emitJs(
      {
        "main.tsx": `/** @jsx quote */
import { cfg, quote } from "@typesugar/macros";
declare global { namespace JSX { interface IntrinsicElements { b: {} } } }
export const version = cfg("a_condition_nobody_sets", 1, "none");
export const el = <b />;
`,
      },
      { jsx: ts.JsxEmit.React }
    );
    expect(js).toContain(`quote("b"`);
    expect(js).toMatch(/import \{ quote \} from "@typesugar\/macros"/);
  });

  it("still drops it when the expansion has no JSX", () => {
    const js = emitJs(
      {
        "main.tsx": view(`import * as React from "./react";`, "React.version", "1"),
        "react.d.ts": react,
      },
      { jsx: ts.JsxEmit.React }
    );
    expect(js).not.toContain("./react");
  });
});

describe("keepMacroReferencedImports: type-only uses stay elided", () => {
  it("does not rescue an import used only in implements / interface extends", () => {
    const js = emitJs({
      "main.ts": `import { Shape, Base } from "./types";
export interface I extends Base { extra: string }
export class C implements Shape { area = 1 }
`,
      "types.ts": `export interface Shape { area: number }
export interface Base { b: number }
`,
    });
    expect(js).toMatch(/class C/);
    expect(js).not.toMatch(/\bShape\b/);
    expect(js).not.toMatch(/\bBase\b/);
  });

  it("still keeps a class's `extends Base` (a value)", () => {
    const js = emitJs({
      "main.ts": `import { Base } from "./types";
export class C extends Base {}
`,
      "types.ts": `export class Base {}
`,
    });
    expect(js).toMatch(/import \{ Base \} from "\.\/types"/);
  });

  it("does not rescue an import for a JSX name the checker gives no symbol", () => {
    const js = emitJs(
      {
        "main.tsx": `import { title } from "./types";
declare const t: typeof title;
export const el = <svg xlink:title="x" />;
`,
        "types.ts": `export declare const title: number;
`,
      },
      { jsx: ts.JsxEmit.Preserve }
    );
    expect(js).toMatch(/<svg xlink:title="x"/);
    expect(js).not.toMatch(/import/);
  });
});
