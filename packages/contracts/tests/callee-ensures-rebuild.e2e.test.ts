/**
 * An edit that breaks a callee's promise brings its callers' checks back
 * (PEP-069 Wave 4): in a pipeline (bundlers, the editor), in `typesugar watch`'s
 * builder program, and under a `tsc --incremental` that can't be told.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  macroTransformerFactory,
  TransformationPipeline,
  type PipelineOptions,
} from "../../transformer/src/pipeline.js";
import { CrossFileEmitter } from "../../transformer/src/cross-file-emit.js";
import "@typesugar/contracts/macros";
import * as contracts from "@typesugar/contracts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const LABELS = `import "@typesugar/contracts/syntax";\n`;

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  types: [],
};

/** `floor` promises `result >= 0`; it uses `base`, whose file its own only imports. */
const FLOOR = `${LABELS}import { base, type Amount } from "./base";
export function floor(x: number): Amount {
  ensures: { result >= 0; }
  return Math.max(0, base(x));
}
`;
const BASE = `${LABELS}export type Amount = number;
export function base(x: number): number {
  ensures: { result === result; }
  return x;
}
`;
const APP = `${LABELS}import { floor } from "./floor";
export function app(x: number): number {
  ensures: { result >= 0; }
  const v = floor(x);
  return v;
}
`;
const SOURCES = { "src/base.ts": BASE, "src/floor.ts": FLOOR, "src/app.ts": APP };

/** Edits after which `app` must check its result, and the file each is made to. */
const BREAKING: ReadonlyArray<readonly [name: string, file: string, from: string, to: string]> = [
  ["the callee promises less", "src/floor.ts", "result >= 0", "result >= -1"],
  ["the callee promises nothing", "src/floor.ts", "ensures: { result >= 0; }", ""],
  ["the callee is replaced", "src/floor.ts", "export type", "export type"],
  ["a type it imports is another", "src/base.ts", "Amount = number", "Amount = number | string"],
  [
    "what it calls comes back to the caller",
    "src/base.ts",
    "return x;",
    "return x > 9 ? app(x - 1) : x;",
  ],
];

let dir: string;
const at = (rel: string): string => path.join(dir, rel);
const write = (files: Record<string, string>): void => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), text);
  }
};
const edit = (rel: string, from: string, to: string): void => {
  let text = fs.readFileSync(at(rel), "utf8");
  if (from === to) text += `(floor as unknown) = () => -1;\n`;
  else {
    expect(text).toContain(from);
    text = text.replace(from, to);
  }
  if (to.includes("app(")) text = `import { app } from "./app";\n${text}`;
  fs.writeFileSync(at(rel), text);
};
const isChecked = (code: string): boolean => /PostconditionError/.test(code);

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "callee-rebuild-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), at("node_modules"), "dir");
  fs.writeFileSync(at("package.json"), JSON.stringify({ name: "rebuild", type: "module" }));
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: true });
});
afterEach(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  fs.rmSync(dir, { recursive: true, force: true });
});

const pipelineOf = (options: PipelineOptions = {}): TransformationPipeline =>
  new TransformationPipeline(OPTIONS, [at("src/app.ts")], { cacheDir: false, ...options });
const appIn = (pipeline: TransformationPipeline): boolean => {
  const { code, diagnostics } = pipeline.transform(at("src/app.ts"));
  expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return isChecked(code);
};

describe("a pipeline expands a caller again", () => {
  beforeEach(() => write(SOURCES));

  it.each(BREAKING)("when %s", (_, file, from, to) => {
    const pipeline = pipelineOf();
    expect(appIn(pipeline)).toBe(false);
    edit(file, from, to);
    expect(appIn(pipeline)).toBe(true);
  });

  it.each(BREAKING)("when %s before the caller is first expanded", (_, file, from, to) => {
    const pipeline = pipelineOf();
    pipeline.transform(at("src/base.ts"));
    edit(file, from, to);
    expect(appIn(pipeline)).toBe(true);
  });

  it("when an edit it was first expanded with is undone", () => {
    const pipeline = pipelineOf();
    pipeline.transform(at("src/floor.ts"));
    edit("src/floor.ts", "result >= 0", "result >= -1");
    expect(appIn(pipeline)).toBe(true);
    edit("src/floor.ts", "result >= -1", "result >= 0");
    expect(appIn(pipeline)).toBe(false);
    edit("src/floor.ts", "result >= 0", "result >= -1");
    expect(appIn(pipeline)).toBe(true);
  });

  it("from the disk cache only under the same settings and the same callee", () => {
    const diskCache = at("cache");
    const build = (settings: Parameters<typeof contracts.setContractConfig>[0]): boolean => {
      contracts.setContractConfig(settings);
      const pipeline = pipelineOf({ diskCache });
      for (const rel of Object.keys(SOURCES)) pipeline.transform(at(rel));
      const checked = appIn(pipeline);
      pipeline.cleanup();
      return checked;
    };
    const FULL = { mode: "full", proveAtCompileTime: true } as const;
    expect(build(FULL)).toBe(false);
    expect(build({ mode: "full", proveAtCompileTime: false })).toBe(true);
    expect(build(FULL)).toBe(false);
    edit("src/floor.ts", "result >= 0", "result >= -1");
    expect(build(FULL)).toBe(true);
  });
});

describe("a pipeline follows a package's declarations", () => {
  const tagged = (condition: string): string =>
    `/**\n * @contractEnsures ${condition}\n * @contractStatus checked\n */\n` +
    `export declare function floor(x: number): number;\n`;
  const install = (files: Record<string, string>): void =>
    write(
      Object.fromEntries(Object.entries(files).map(([f, t]) => [`src/node_modules/lib/${f}`, t]))
    );
  beforeEach(() => {
    write({ "src/app.ts": APP.replace("./floor", "lib") });
    install({
      "package.json": JSON.stringify({ name: "lib", types: "index.d.ts", main: "index.js" }),
      "index.d.ts": `export * from "./floor.js";\n`,
      "floor.d.ts": tagged("result >= 0"),
      "other.d.ts": tagged("result >= -1"),
    });
  });

  it.each([
    ["its tags change", { "floor.d.ts": tagged("result >= -1") }],
    ["it exports another function", { "index.d.ts": `export * from "./other.js";\n` }],
  ])("when %s", (_, files) => {
    const pipeline = pipelineOf({ diskCache: at("cache") });
    expect(appIn(pipeline)).toBe(false);
    // What a bundler watches.
    const { dependencies } = pipeline.transform(at("src/app.ts"));
    expect(dependencies).toContain(at("src/node_modules/lib/index.d.ts"));
    expect(dependencies).toContain(at("src/node_modules/lib/floor.d.ts"));
    install(files);
    expect(appIn(pipeline)).toBe(true);
  });

  it("and no others", () => {
    write({
      "src/app.ts": `import "other";\n${APP.replace("./floor", "lib")}`,
      "src/node_modules/other/package.json": JSON.stringify({ name: "other", types: "index.d.ts" }),
      "src/node_modules/other/index.d.ts": "export {};\n",
    });
    const { dependencies } = pipelineOf().transform(at("src/app.ts"));
    expect(dependencies).toContain(at("src/node_modules/lib/floor.d.ts"));
    expect(dependencies).not.toContain(at("src/node_modules/other/index.d.ts"));
  });

  it("when they changed before the caller was first expanded", () => {
    write({ "src/first.ts": `import { floor } from "lib";\nexport const f = floor;\n` });
    const pipeline = new TransformationPipeline(OPTIONS, [at("src/first.ts"), at("src/app.ts")], {
      cacheDir: false,
    });
    pipeline.transform(at("src/first.ts"));
    install({ "floor.d.ts": tagged("result >= -1") });
    expect(appIn(pipeline)).toBe(true);
  });
});

/** `typesugar watch`'s program: a host that keeps the SourceFile of an unchanged file. */
class Watch {
  readonly out = new Map<string, string>();
  private readonly held = new Map<string, ts.SourceFile>();
  private builder: ts.EmitAndSemanticDiagnosticsBuilderProgram | undefined;
  private emitter = new CrossFileEmitter();
  constructor(private readonly options: ts.CompilerOptions = OPTIONS) {}

  /** One cycle; the names of the files it emitted. */
  cycle(emit?: (program: ts.Program) => ts.CustomTransformers): string[] {
    const host = ts.createCompilerHost(this.options);
    const read = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...rest) => {
      const text = host.readFile(name);
      const held = this.held.get(name);
      if (held && held.text === text) return held;
      const file = read(name, ...rest);
      if (file) {
        (file as { version?: string }).version = ts.sys.createHash!(file.text);
        this.held.set(name, file);
      }
      return file;
    };
    const emitted: string[] = [];
    const program = (this.builder = ts.createEmitAndSemanticDiagnosticsBuilderProgram(
      [at("src/app.ts")],
      this.options,
      host,
      this.builder
    ));
    const writeFile: ts.WriteFileCallback = (name, text) => {
      if (!name.endsWith(".js")) return;
      this.out.set(path.basename(name), text);
      emitted.push(path.basename(name, ".js"));
    };
    if (emit) {
      program.emit(undefined, writeFile, undefined, false, emit(program.getProgram()));
      return emitted;
    }
    const macros = macroTransformerFactory(program.getProgram());
    this.emitter.emit(
      program,
      (target) =>
        program.emit(target, writeFile, undefined, false, { before: [this.emitter.note, macros] }),
      this.options.incremental === true
    );
    return emitted;
  }

  /**
   * The first cycle, then one after an edit of every file. A builder takes any
   * first edit of a file for another shape, and emits all that import it.
   */
  start(): void {
    this.cycle();
    for (const rel of Object.keys(SOURCES)) fs.appendFileSync(at(rel), "// edited\n");
    this.cycle();
    expect(this.isAppChecked).toBe(false);
  }

  /** Go on from what this one left behind, as another process does from `.tsbuildinfo`. */
  restart(): void {
    this.emitter = new CrossFileEmitter();
  }

  get isAppChecked(): boolean {
    const js = this.out.get("app.js");
    expect(js).toBeDefined();
    return isChecked(js!);
  }
}

describe("typesugar watch emits a caller again", () => {
  beforeEach(() => write(SOURCES));

  it.each(BREAKING)("when %s", (_, file, from, to) => {
    const watch = new Watch();
    watch.start();
    expect(watch.cycle()).toEqual([]);
    edit(file, from, to);
    expect(watch.cycle()).toContain("app");
    expect(watch.isAppChecked).toBe(true);
  });

  it("and not one that uses no fact", () => {
    const watch = new Watch();
    watch.start();
    write({ "src/app.ts": APP.replace("const v =", "let v =") });
    expect(watch.cycle()).toEqual(["app"]);
    edit("src/floor.ts", "result >= 0", "result >= -1");
    expect(watch.cycle()).toEqual(["floor"]);
  });

  it("once the error that stopped the emit is gone", () => {
    // TypeScript has no name for the bare `result`: an error, which stops the emit.
    const named = (text: string): string =>
      text.replace(/ensures: {/g, "ensures: (result: number) => {");
    write(Object.fromEntries(Object.entries(SOURCES).map(([f, text]) => [f, named(text)])));
    const watch = new Watch({ ...OPTIONS, noEmitOnError: true });
    watch.start();
    edit("src/floor.ts", "result >= 0", "result >= missing");
    expect(watch.cycle()).toEqual([]);
    edit("src/floor.ts", "result >= missing", "result >= -1");
    expect(watch.cycle()).toEqual(["floor", "app"]);
    expect(watch.isAppChecked).toBe(true);
  });

  it("when the callee changed while it was not running", () => {
    const watch = new Watch({ ...OPTIONS, incremental: true, outDir: at("out") });
    watch.start();
    watch.restart();
    edit("src/floor.ts", "result >= 0", "result >= -1");
    watch.cycle();
    expect(watch.isAppChecked).toBe(true);
  });
});

describe("a patched tsc that keeps its output", () => {
  // ts-patch passes its own extras, which is how the transformer knows it.
  const patched = (program: ts.Program): ts.CustomTransformers => ({
    before: [macroTransformerFactory(program, {}, { addDiagnostic: () => 0 } as never)],
  });
  const own = APP.replace(`import { floor } from "./floor";\n`, FLOOR.slice(LABELS.length));

  it.each([
    ["incremental", { incremental: true, outDir: "out" }],
    ["composite", { composite: true, declaration: true }],
    ["--watch", { watch: true }],
    ["--build", { tscBuild: true }],
  ])("uses facts from the caller's own file only: %s", (_, extra) => {
    write(SOURCES);
    const options = { ...OPTIONS, ...extra } as ts.CompilerOptions;
    const across = new Watch(options);
    across.cycle(patched);
    expect(across.isAppChecked).toBe(true);
    write({ "src/app.ts": own });
    const within = new Watch(options);
    within.cycle(patched);
    const js = within.out.get("app.js")!;
    expect(isChecked(js.slice(js.indexOf("function app")))).toBe(false);
  });

  it("uses them all when it starts afresh", () => {
    write(SOURCES);
    const once = new Watch();
    once.cycle(patched);
    expect(once.isAppChecked).toBe(false);
  });
});
