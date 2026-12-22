/**
 * Runs the macros through the real transformer pipeline and executes the
 * emitted code.
 */
import { beforeAll, describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as strings from "../src/index.js";

import { TransformationPipeline } from "@typesugar/transformer";

const here = path.dirname(fileURLToPath(import.meta.url));
let counter = 0;

function transformAndRun(
  code: string,
  options: ts.CompilerOptions = {}
): {
  code: string;
  errors: string[];
  exports: Record<string, unknown>;
  runError?: unknown;
} {
  const fileName = path.resolve(here, `__strings_exec_${counter++}.ts`);
  const pipeline = new TransformationPipeline(
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      lib: ["lib.es2023.d.ts"],
      ...options,
    },
    [fileName],
    {
      readFile: (f) => (f === fileName ? code : ts.sys.readFile(f)),
      fileExists: (f) => f === fileName || ts.sys.fileExists(f),
    }
  );
  const result = pipeline.transform(fileName);
  const errors = (result.diagnostics ?? [])
    .filter((d: { severity?: string }) => d.severity === "error")
    .map((d: { message?: string; messageText?: unknown }) => String(d.message ?? d.messageText));
  const js = ts.transpileModule(result.code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} as Record<string, unknown> };
  const req = (spec: string) => {
    if (spec === "@typesugar/strings") return strings;
    throw new Error(`unexpected require(${spec}) in emitted code`);
  };
  let runError: unknown;
  try {
    new Function("require", "exports", "module", js)(req, mod.exports, mod);
  } catch (e) {
    runError = e;
  }
  return { code: result.code, errors, exports: mod.exports, runError };
}

describe("regex`` keeps backslash escapes (#19)", () => {
  it("compiles to the pattern as written, not the cooked string", () => {
    const r = transformAndRun(
      'import { regex } from "@typesugar/strings";\n' + "export const re = regex`^\\d+\\.\\w$`;\n"
    );
    expect(r.errors).toEqual([]);
    expect(r.runError).toBeUndefined();
    const re = r.exports.re as RegExp;
    expect(re).toBeInstanceOf(RegExp);
    expect(re.source).toBe("^\\d+\\.\\w$");
    expect(re.test("12.a")).toBe(true);
    expect(re.test("dd.w")).toBe(false);
  });

  it("validates the raw pattern at compile time", () => {
    const r = transformAndRun(
      'import { regex } from "@typesugar/strings";\n' +
        "export const re = regex`\\k<nope>(?<x>a)`;\n"
    );
    expect(r.errors.join("\n")).toMatch(/Invalid regular expression/);
  });
});

describe("html`` brings its escape helper into scope (#20)", () => {
  it("runs without the user importing __typesugar_escapeHtml", () => {
    const r = transformAndRun(
      'import { html } from "@typesugar/strings";\n' +
        'const user = "<b>";\n' +
        "export const h = html`<a title='${user}'>${user}</a>`;\n"
    );
    expect(r.errors).toEqual([]);
    expect(r.runError).toBeUndefined();
    expect(r.exports.h).toBe("<a title='&lt;b&gt;'>&lt;b&gt;</a>");
  });

  it("does not clash with a user binding of the same name", () => {
    const r = transformAndRun(
      'import { html } from "@typesugar/strings";\n' +
        "const __typesugar_escapeHtml = (s: unknown) => 'HIJACKED';\n" +
        "export const unused = __typesugar_escapeHtml;\n" +
        'const user = "<b>";\n' +
        "export const h = html`<p>${user}</p>`;\n"
    );
    expect(r.errors).toEqual([]);
    expect(r.runError).toBeUndefined();
    expect(r.exports.h).toBe("<p>&lt;b&gt;</p>");
  });
});

describe("fmt`` and raw`` run", () => {
  // One file, so one program compiles every case.
  let v: Record<string, unknown>;
  beforeAll(() => {
    const r = transformAndRun(
      [
        'import { fmt, raw } from "@typesugar/strings";',
        'const name = "Ann";',
        "const big = 1234.5678;",
        "export const plain = fmt`Hello, ${name}! You are ${30}.`;",
        "export const text = fmt`%s${name}.`;",
        "export const integer = fmt`[%d${2.9}] [%i${7}]`;",
        "export const float = fmt`[%f${1.5}] [%.2f${big}] [%.0f${big}]`;",
        "export const radix = fmt`%x${255} %o${8} %b${5} end`;",
        "export const percent = fmt`%d${50}%% of ${name}`;",
        "export const percentOnly = fmt`100%% done`;",
        "export const negative = fmt`%d${-1.5}`;",
        'export const notNumber = fmt`%d${"abc"}`;',
        "export const width = fmt`[%5d${3}]`;",
        "export const loose = fmt`%d and ${1} %s`;",
        "export const noValues = fmt`100%done`;",
        "export const adjacent = fmt`${1}${2}`;",
        "export const operators = fmt`<${1 + 2}|${name ? 1 : 2}>`;",
        "export const rawOnly = raw`C:\\Users\\new\\table`;",
        "export const rawValue = raw`\\d${name}\\n${1 + 2}\\t`;",
        "export const rawNumbers = raw`${1}${2}`;",
      ].join("\n")
    );
    expect(r.errors).toEqual([]);
    expect(r.runError).toBeUndefined();
    v = r.exports;
  });

  it("fmt keeps the text around values", () => {
    expect(v.plain).toBe("Hello, Ann! You are 30.");
    expect(v.adjacent).toBe("12");
    expect(v.operators).toBe("<3|1>");
  });

  it("fmt applies each specifier to the value after it", () => {
    expect(v.text).toBe("Ann.");
    expect(v.integer).toBe("[2] [7]");
    expect(v.float).toBe("[1.5] [1234.57] [1235]");
    expect(v.radix).toBe("ff 10 101 end");
  });

  it("fmt converts without checking, and leaves what it can't apply", () => {
    expect(v.negative).toBe("-2");
    expect(v.notNumber).toBe("NaN");
    expect(v.width).toBe("[%5d3]");
    expect(v.loose).toBe("%d and 1 %s");
    expect(v.noValues).toBe("100one");
  });

  it("fmt prints %% as a percent sign", () => {
    expect(v.percent).toBe("50% of Ann");
    expect(v.percentOnly).toBe("100% done");
  });

  it("raw keeps escape sequences as written, around values too", () => {
    expect(v.rawOnly).toBe("C:\\Users\\new\\table");
    expect(v.rawValue).toBe("\\dAnn\\n3\\t");
    expect(v.rawNumbers).toBe("12");
  });
});

describe("html`` checks where a value lands and what it is", () => {
  /** Compiles one template per line in one file and returns the errors. */
  const errorsOf = (...lines: string[]) =>
    transformAndRun('import { html } from "@typesugar/strings";\n' + lines.join("\n")).errors;

  it("reports each unsafe value, and the file throws if it runs anyway", () => {
    const r = transformAndRun(
      'import { html } from "@typesugar/strings";\n' +
        'const v = "x";\n' +
        'export const a = html`<a title=${v} onclick="${v}">`;\n'
    );
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/html can't make a value safe in the unquoted attribute 'title'/);
    expect(String(r.runError)).toMatch(/was not transformed/);
  });

  it("checks the scheme of a value that is or starts a URL", () => {
    const r = transformAndRun(
      [
        'import { html } from "@typesugar/strings";',
        'const link = (url: string) => html`<a href="${url}">x</a>`;',
        "export const good = [",
        '  "https://a.example/?a=1&b=2", "HTTP://a", "mailto:a@b.example", "tel:1", "/a:b", "?a:b", "#a", "a/b", "",',
        "].map(link);",
        "export const bad = [",
        '  "javascript:alert(1)", " \\u0001JavaScript:alert(1)", "java\\nscript:alert(1)", "data:text/html,x", "vbscript:x", "a:b",',
        "].map(link);",
        'export const based = html`<a href="${"javascript:alert(1)//"}/o/${"x\\"y"}">`;',
      ].join("\n")
    );
    expect(r.errors).toEqual([]);
    expect(r.runError).toBeUndefined();
    const good = r.exports.good as string[];
    expect(good[0]).toBe('<a href="https://a.example/?a=1&amp;b=2">x</a>');
    expect(good.filter((h) => h.includes("about:invalid"))).toEqual([]);
    expect(new Set(r.exports.bad as string[])).toEqual(
      new Set(['<a href="about:invalid#blocked">x</a>'])
    );
    expect(r.exports.based).toBe('<a href="about:invalid#blocked/o/x&quot;y">');
  });

  it("refuses values with no text form, by type", () => {
    const errors = errorsOf(
      "declare const o: { a: number }, u: unknown, m: string | undefined, d: Date;",
      "html`${[1, 2]}`;",
      "html`${o}`;",
      "html`${() => 1}`;",
      "html`${null}`;",
      "html`${m}`;",
      "html`${true as boolean}`;",
      "html`${u}`;",
      "html`${d}`;",
      'html`${Symbol("s")}`;',
      "function f<T>(t: T) { return html`${t}`; }"
    );
    expect(errors).toHaveLength(10);
    for (const e of errors) expect(e).toMatch(/html can't print a value of type/);
    expect(errors[0]).toContain('use .join("")');
    expect(errors[4]).toContain("string | undefined");
  });

  it("finds null and undefined only with strictNullChecks", () => {
    const code =
      'import { html } from "@typesugar/strings";\n' +
      "export const f = (v: string | undefined) => html`<p>${v}</p>`;\n";
    expect(transformAndRun(code).errors).toHaveLength(1);
    expect(transformAndRun(code, { strictNullChecks: false }).errors).toEqual([]);
  });

  it("accepts strings, numbers, bigints, enums, brands and any", () => {
    expect(
      errorsOf(
        "enum N { A } enum S { A = 'a' }",
        "declare const b: string & { __brand: 'Id' }, n: N, s: S, a: any, t: `x-${string}`, l: 'a' | 1;",
        "export const f = () => html`${b}${n}${s}${a}${t}${l}${1n}${1}${N.A}`;",
        "export function g<T extends string | number>(t: T, k: keyof { a: 1 }) { return html`${t}${k}`; }",
        "export const h = html`<p>${html`<b>${1}</b>`}</p>`;"
      )
    ).toEqual([]);
  });
});
