/**
 * What reading `value` of an `@opaque` type gives, for representations of every
 * shape (PEP-060 item 3 W2). TypeScript says what the type in the tag means,
 * through a second program that has it as a property (core's
 * `representation-probe.ts`). Runs the emitted JavaScript of each case.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { registerProgramHost, valueAccessorOf } from "@typesugar/core";
import { TransformationPipeline } from "../src/pipeline.js";
import { REPRESENTATIONS, SHARED } from "./fixtures/opaque-representations.js";

const repoRoot = path.resolve(__dirname, "..", "..", "..");
const options: ts.CompilerOptions = {
  strict: true,
  skipLibCheck: true,
  target: ts.ScriptTarget.ES2022,
  lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  types: [],
};

/** The errors at a declaration, of the cases that have one. */
const REPORTED: Record<string, RegExp> = {
  // A template literal type: the string "number".
  d_tick: /isn't declared with the type in the tag/,
  q_unimp: /Can't tell whether/,
};

let dir: string;
const at = (name: string) => path.join(dir, name);
const files = new Map<string, string>([["shared", SHARED]]);
for (const [name, declarations, argument, read] of REPRESENTATIONS) {
  files.set(`t_${name}`, declarations);
  files.set(
    `u_${name}`,
    `import * as _t from "./t_${name}.js";\nconst v = _t.W(${argument});\nexport const r = ${read};`
  );
}
const js = new Map<string, string>();
const errors = new Map<string, string[]>();

/** The pipeline over all the files, and what each gives. */
function transformAll(pipeline: TransformationPipeline): void {
  for (const name of files.keys()) {
    const { code, diagnostics } = pipeline.transform(at(`${name}.ts`));
    js.set(name, toCommonJs(code));
    errors.set(
      name,
      diagnostics.filter((d) => d.severity === "error").map((d) => d.message)
    );
  }
}

const toCommonJs = (code: string): string =>
  ts.transpileModule(code, {
    compilerOptions: { target: options.target, module: ts.ModuleKind.CommonJS },
  }).outputText;

function load(name: string, loaded = new Map<string, Record<string, unknown>>()): unknown {
  const known = loaded.get(name);
  if (known) return known;
  const exports: Record<string, unknown> = {};
  loaded.set(name, exports);
  const require = (id: string) =>
    id.startsWith("./") ? load(path.basename(id, ".js"), loaded) : {};
  new Function("exports", "require", js.get(name)!)(exports, require);
  return exports;
}

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-representations-")));
  fs.mkdirSync(at("node_modules"));
  for (const name of ["typesugar", "@typesugar"]) {
    fs.symlinkSync(path.join(repoRoot, "node_modules", name), at(`node_modules/${name}`), "dir");
  }
  for (const [name, text] of files) {
    fs.writeFileSync(at(`${name}.ts`), `import "typesugar";\n${text}\n`);
  }
  transformAll(
    new TransformationPipeline(
      options,
      [...files.keys()].map((n) => at(`${n}.ts`)),
      {}
    )
  );
}, 120_000);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("reading `value`", () => {
  it.each(REPRESENTATIONS)("%s", (name, _declarations, _argument, _read, value) => {
    expect((load(`u_${name}`) as { r: unknown }).r, js.get(`u_${name}`)).toEqual(value);
    const reported = REPORTED[name];
    expect(errors.get(`t_${name}`)).toEqual(reported ? [expect.stringMatching(reported)] : []);
    expect(errors.get(`u_${name}`)).toEqual([]);
  });
});

describe("the program TypeScript is asked through", () => {
  const TYPES = (stats: string) => `import "typesugar";
import type { Stats } from "./stats.js";
/** @opaque Stats */
export interface W { readonly value: ${stats} }
export function W(s: Stats): W { return s as unknown as W; }`;

  function pipelineOver(sources: Record<string, string>): TransformationPipeline {
    for (const [name, text] of Object.entries(sources)) fs.writeFileSync(at(name), text);
    return new TransformationPipeline(options, Object.keys(sources).map(at), {});
  }

  it("follows an edit to the type that the tag names", () => {
    const use = `import { W } from "./w.js";\nexport const r = W({ n: 1, value: 2 } as any).value;`;
    const pipeline = pipelineOver({
      "stats.ts": `export interface Stats { n: number }`,
      "w.ts": TYPES("Stats | number"),
      "use.ts": `import "typesugar";\n${use}`,
    });
    const reads = () => /\.value/.test(pipeline.transform(at("use.ts")).code);
    expect(reads()).toBe(false);
    fs.writeFileSync(at("stats.ts"), `export interface Stats { n: number; value: number }`);
    pipeline.invalidate(at("stats.ts"));
    expect(reads()).toBe(true);
  });

  it("leaves no trace: not in the code, a map, a message or the files it shares", () => {
    const name = "g_iface_none";
    const files = [`t_${name}.ts`, `u_${name}.ts`].map(at);
    const pipeline = new TransformationPipeline(options, files, {});
    const results = files.map((f) => pipeline.transform(f));
    const program = pipeline.getProgram();
    const text = JSON.stringify([
      results.map((r) => [r.code, r.map, r.diagnostics]),
      program.getSourceFiles().map((f) => (files.includes(f.fileName) ? f.text : "")),
      ts.getPreEmitDiagnostics(program).map((d) => d.messageText),
    ]);
    expect(text).not.toContain("typesugar representation");
  });

  const VIRTUAL = "export interface Ref<T> { value: T }";
  const REF = `/** @opaque Ref<number> */
export interface W { readonly value: number }`;

  /** What `value` of `W` in `w.ts` reads, for a program whose host `change` alters. */
  function accessorIn(source: string, change: (host: ts.CompilerHost) => void) {
    fs.writeFileSync(at("w.ts"), source);
    const host = ts.createCompilerHost(options);
    change(host);
    const program = ts.createProgram([at("w.ts")], options, host);
    registerProgramHost(program, host);
    const opaque = program.getSourceFile(at("w.ts"))!.statements.find(ts.isInterfaceDeclaration)!;
    return valueAccessorOf(opaque, /@opaque (.*) \*\//.exec(source)![1]!, program);
  }

  it("resolves a module as the program's own host does", () => {
    const file = at("virtual-ref.ts");
    const accessor = accessorIn(`import type { Ref } from "@app/ref";\n${REF}`, (host) => {
      const { getSourceFile } = host;
      host.getSourceFile = (f, version) =>
        f === file ? ts.createSourceFile(f, VIRTUAL, version, true) : getSourceFile(f, version);
      host.resolveModuleNameLiterals = (literals, from, _redirect, o) =>
        literals.map(({ text }) =>
          text === "@app/ref"
            ? { resolvedModule: { resolvedFileName: file, extension: ts.Extension.Ts } }
            : ts.resolveModuleName(text, from, o, host)
        );
    });
    expect(accessor).toEqual({ reads: "member" });
  });

  it("warns when TypeScript fails, and erases the read", () => {
    const gone = at("gone.ts");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const accessor = accessorIn(REF.replace("Ref<", `import("./gone.js").Ref<`), (host) => {
        const { fileExists, readFile } = host;
        host.fileExists = (f) => f === gone || fileExists(f);
        host.readFile = (f) => {
          if (f === gone) throw new Error("EACCES");
          return readFile(f);
        };
      });
      expect(accessor).toEqual({ reads: "representation", problem: "unknown" });
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/could not ask TypeScript about .*'W'.*EACCES/)
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("says what to write for a nested opaque type spelled as its representation", () => {
    const pipeline = pipelineOver({
      "path.ts": `import "typesugar";
/** @opaque number */
export interface Meters { readonly value: number }
/** @opaque Meters[] */
export interface Path { readonly value: number[] }`,
      "length.ts": `import "typesugar";
import type { Path } from "./path.js";
export const length = (p: Path) => p.value.length;`,
    });
    expect(pipeline.transform(at("length.ts")).code).toContain("(p: Path) => p.length");
    const { diagnostics } = pipeline.transform(at("path.ts"));
    expect(diagnostics.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([
      "[typesugar] 'value' of @opaque type 'Path' isn't declared with the type in the tag, " +
        "'Meters[]'. Reads of it give the representation. Write 'value: Meters[]'.",
    ]);
  });
});
