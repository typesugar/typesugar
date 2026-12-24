/**
 * A file is expanded again when what its expansion read in other files may say
 * something else (PEP-069): a tag, a mark or a contract block there, which are no
 * part of a type, and the file that an import leads to. Under a pipeline
 * (bundlers, the editor) with its caches, and under `typesugar watch`.
 *
 * Each case compares the output after an edit with a build that starts afresh.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { TS9705, defineExpressionMacro, globalRegistry } from "@typesugar/core";
import { TransformationPipeline, type PipelineOptions } from "../../transformer/src/pipeline.js";
import { declaredText } from "../../transformer/src/cross-file-emit.js";
import "@typesugar/contracts/macros";
import "@typesugar/type-system/macros";
import * as contracts from "@typesugar/contracts";
import { WatchProgram } from "./helpers/watch-program.js";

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

let dir: string;
const at = (rel: string): string => path.join(dir, rel);
const write = (files: Record<string, string>): void => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), text);
  }
};
const edit = (rel: string, from: string, to: string): void => {
  const text = fs.readFileSync(at(rel), "utf8");
  expect(text).toContain(from);
  fs.writeFileSync(at(rel), text.replace(from, to));
};

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cross-file-rebuild-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), at("node_modules"), "dir");
  fs.writeFileSync(at("package.json"), JSON.stringify({ name: "rebuild", type: "module" }));
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: true });
});
afterEach(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  fs.rmSync(dir, { recursive: true, force: true });
});

const APP = (): string => at("src/app.ts");
const pipelineOf = (options: PipelineOptions = {}, compiler = OPTIONS): TransformationPipeline =>
  new TransformationPipeline(compiler, [APP()], { cacheDir: false, ...options });
/** Does `app` check its postcondition? */
const isChecked = (code: string): boolean => /PostconditionError/.test(code);
const appIn = (pipeline: TransformationPipeline): boolean => {
  const { code, diagnostics } = pipeline.transform(APP());
  expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return isChecked(code);
};

const floor = (promise: string): string => `${LABELS}export function floor(x: number): number {
  ensures: { ${promise}; }
  return Math.max(0, x);
}
`;
const appOf = (from: string): string => `${LABELS}import { floor } from "${from}";
export function app(x: number): number {
  ensures: { result >= 0; }
  const v = floor(x);
  return v;
}
`;

describe("a pipeline notices that an import leads to another file", () => {
  interface Move {
    readonly before: Record<string, string>;
    readonly after: () => void;
    readonly compiler?: ts.CompilerOptions;
  }
  const PACKAGE = JSON.stringify({ name: "lib", types: "index.d.ts", main: "index.js" });
  const tagged = (condition: string): string =>
    `/**\n * @contractEnsures ${condition}\n * @contractStatus checked\n */\n` +
    `export declare function floor(x: number): number;\n`;
  /** The manifest of a package with one file for an `import` and another for a `require`. */
  const exporting = (forImport: string, forRequire: string): string => {
    const exports = { import: { types: forImport }, require: { types: forRequire } };
    return JSON.stringify({ name: "lib", type: "module", exports });
  };
  const NODE_NEXT: ts.CompilerOptions = {
    ...OPTIONS,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  };
  const link = (version: string): void => {
    fs.rmSync(at("src/node_modules/lib"), { force: true });
    fs.symlinkSync(at(`store/${version}`), at("src/node_modules/lib"), "dir");
  };
  const MOVES: Record<string, Move> = {
    "a file beside a folder": {
      before: { "src/app.ts": appOf("./floor"), "src/floor/index.ts": floor("result >= 0") },
      after: () => write({ "src/floor.ts": floor("result >= -1") }),
    },
    "a folder where the file was": {
      before: {
        "src/app.ts": appOf("./floor"),
        "src/floor.ts": floor("result >= 0"),
        "src/floor/index.ts": floor("result >= -1"),
      },
      after: () => fs.rmSync(at("src/floor.ts")),
    },
    "one that a file in between imports": {
      before: {
        "src/app.ts": appOf("./lib"),
        "src/lib.ts": `export * from "./floor";\n`,
        "src/floor/index.ts": floor("result >= 0"),
      },
      after: () => write({ "src/floor.ts": floor("result >= -1") }),
    },
    "the source beside a declaration file, by a `.js` name": {
      before: { "src/app.ts": appOf("./floor.js"), "src/floor.d.ts": tagged("result >= 0") },
      after: () => write({ "src/floor.ts": floor("result >= -1") }),
    },
    "a declaration file where the source was, by a `.js` name": {
      before: {
        "src/app.ts": appOf("./floor.js"),
        "src/floor.ts": floor("result >= 0"),
        "src/floor.d.ts": tagged("result >= -1"),
      },
      after: () => fs.rmSync(at("src/floor.ts")),
    },
    "the source of an ES module, by an `.mjs` name": {
      before: { "src/app.ts": appOf("./floor.mjs"), "src/floor.d.mts": tagged("result >= 0") },
      after: () => write({ "src/floor.mts": floor("result >= -1") }),
    },
    "a file beside a folder, by a name that ends in a slash": {
      before: {
        "src/app.ts": appOf("./floor/"),
        "src/floor.ts": floor("result >= 0"),
        "src/floor/index.d.ts": tagged("result >= 0"),
      },
      after: () => write({ "src/floor/index.ts": floor("result >= -1") }),
    },
    "a file with a suffix": {
      before: { "src/app.ts": appOf("./floor"), "src/floor.ts": floor("result >= 0") },
      after: () => write({ "src/floor.web.ts": floor("result >= -1") }),
      compiler: { ...OPTIONS, moduleSuffixes: [".web", ""] },
    },
    "a file beside a folder, by a name that only a bundler takes": {
      before: { "src/app.ts": appOf("./floor"), "src/floor/index.ts": floor("result >= 0") },
      after: () => write({ "src/floor.ts": floor("result >= -1") }),
      compiler: NODE_NEXT,
    },
    "what a package has for an `import`, not for a `require`": {
      before: {
        "src/app.ts": appOf("lib"),
        "src/node_modules/lib/package.json": exporting("./a.d.ts", "./b.d.ts"),
        "src/node_modules/lib/a.d.ts": tagged("result >= 0"),
        "src/node_modules/lib/b.d.ts": tagged("result >= -1"),
      },
      after: () =>
        write({ "src/node_modules/lib/package.json": exporting("./b.d.ts", "./a.d.ts") }),
      compiler: NODE_NEXT,
    },
    "a `paths` entry's first folder": {
      before: { "src/app.ts": appOf("@/floor"), "src/base/floor.ts": floor("result >= 0") },
      after: () => write({ "src/own/floor.ts": floor("result >= -1") }),
      get compiler() {
        return { ...OPTIONS, paths: { "@/*": [at("src/own/*"), at("src/base/*")] } };
      },
    },
    "another version of a package": {
      before: {
        "src/app.ts": appOf("lib"),
        "src/node_modules/.keep": "",
        "store/1/package.json": PACKAGE,
        "store/1/index.d.ts": tagged("result >= 0"),
        "store/2/package.json": PACKAGE,
        "store/2/index.d.ts": tagged("result >= -1"),
      },
      after: () => link("2"),
    },
  };
  const each = Object.entries(MOVES).map(([name, move]) => ({ name, move }));
  const begin = ({ before }: Move): void => {
    write(before);
    if (before["store/1/package.json"]) link("1");
  };

  it.each(each)("$name, in a pipeline that runs", ({ move }) => {
    begin(move);
    const pipeline = pipelineOf({}, move.compiler);
    expect(appIn(pipeline)).toBe(false);
    expect(appIn(pipeline)).toBe(false);
    move.after();
    expect(appIn(pipeline)).toBe(true);
  });

  it.each(each)("$name, before the file is first expanded", ({ move }) => {
    begin(move);
    write({ "src/first.ts": `import { app } from "./app";\nexport const first = app;\n` });
    const pipeline = new TransformationPipeline(
      move.compiler ?? OPTIONS,
      [at("src/first.ts"), APP()],
      { cacheDir: false }
    );
    pipeline.transform(at("src/first.ts"));
    move.after();
    expect(appIn(pipeline)).toBe(true);
  });

  it.each(each)("$name, between two processes that share a disk cache", ({ move }) => {
    begin(move);
    const build = (): { checked: boolean; isHit: boolean } => {
      const pipeline = pipelineOf({ diskCache: at("cache") }, move.compiler);
      const { stats } = (pipeline as unknown as { diskCache: { stats: { hits: number } } })
        .diskCache;
      // The disk cache serves a file only once this process has read its sources.
      for (const rel of Object.keys(move.before)) {
        const isSource = /^src\/.*\.ts$/.test(rel) && rel !== "src/app.ts";
        if (isSource && fs.existsSync(at(rel))) pipeline.transform(at(rel));
      }
      const before = stats.hits;
      const checked = appIn(pipeline);
      pipeline.cleanup();
      return { checked, isHit: stats.hits > before };
    };
    expect(build()).toEqual({ checked: false, isHit: false });
    expect(build()).toEqual({ checked: false, isHit: true });
    move.after();
    expect(build()).toEqual({ checked: true, isHit: false });
  });

  it("when the new file is reported", () => {
    const { move } = each[0];
    begin(move);
    const pipeline = pipelineOf();
    expect(appIn(pipeline)).toBe(false);
    move.after();
    pipeline.invalidate(at("src/floor.ts"));
    expect(appIn(pipeline)).toBe(true);
  });

  it("and an empty file that isn't empty any more", () => {
    write({ "src/app.ts": `import "./more";\n${floor("result >= 0")}`, "src/more.ts": "" });
    const pipeline = pipelineOf();
    const first = pipeline.transform(APP());
    expect(pipeline.transform(APP())).toBe(first);
    write({ "src/more.ts": "declare global { type Amount = number }\nexport {};\n" });
    expect(pipeline.transform(APP())).not.toBe(first);
  });

  it("before a file that uses no fact is first expanded", () => {
    const strict = (lines: string): string =>
      `${LABELS}export function floor(x: number): number {\n${lines}  return x;\n}\n`;
    write({
      "src/first.ts": `import "./app";\n`,
      "src/app.ts": `import { floor } from "./floor";\nexport const zero = floor(0);\n`,
      "src/floor/index.ts": strict(""),
    });
    const pipeline = new TransformationPipeline(OPTIONS, [at("src/first.ts"), APP()], {
      cacheDir: false,
    });
    pipeline.transform(at("src/first.ts"));
    write({ "src/floor.ts": strict("  requires: { x > 0; }\n") });
    expect(pipeline.transform(APP()).diagnostics.map((d) => d.code)).toEqual([9901]);
  });

  it("and files of one name in two folders", () => {
    write({
      "src/app.ts": `import "./a/m";\nimport "./b/m";\nexport {};\n`,
      "src/a/m.ts": `export * from "./x";\n`,
      "src/a/x.ts": "export const a = 1;\n",
      "src/b/m.ts": `export * from "./x";\n`,
      "src/b/x.ts": "export const b = 1;\n",
    });
    const pipeline = pipelineOf();
    for (const rel of ["src/a/x.ts", "src/b/x.ts"]) {
      const before = pipeline.transform(APP());
      edit(rel, "1", "2");
      expect(pipeline.transform(APP())).not.toBe(before);
    }
  });

  it("and a type that a package's promise rests on", () => {
    write({
      "src/app.ts": appOf("lib"),
      "src/node_modules/lib/package.json": PACKAGE,
      "src/node_modules/lib/index.d.ts": `import type { Amount } from "./amount";\n${tagged("result >= 0").replace("): number", "): Amount")}`,
      "src/node_modules/lib/amount.d.ts": "export type Amount = number;\n",
    });
    const pipeline = pipelineOf();
    expect(appIn(pipeline)).toBe(false);
    write({ "src/node_modules/lib/amount.d.ts": "export type Amount = any;\n" });
    expect(appIn(pipeline)).toBe(true);
  });

  it("and a declaration file of the project that has changed", () => {
    write({
      "src/app.ts": appOf("./floor"),
      "src/floor.ts": floor("result >= 0").replace("): number {", `): import("./amount").Amount {`),
      "src/amount.d.ts": "export type Amount = number;\n",
    });
    const pipeline = pipelineOf();
    expect(appIn(pipeline)).toBe(false);
    write({ "src/amount.d.ts": "export type Amount = any;\n" });
    expect(appIn(pipeline)).toBe(true);
  });
});

/** What `app` reads elsewhere, and an edit there that its output has to follow. */
interface Read {
  readonly files: Record<string, string>;
  readonly edit: readonly [file: string, from: string, to: string];
}

const TYPES = `import type { Refined } from "@typesugar/type-system";\n`;
const LEVEL = `${TYPES}/** @refinement $ > 0 */
export type Level = Refined<number, "Level">;
`;
const APP_OF_LEVEL = `${LABELS}import type { Level } from "./types";
export function app(x: Level): number {
  ensures: { result > 0; }
  return x;
}
`;
const READS: Record<string, Read> = {
  "a parameter's @refinement": {
    files: { "src/app.ts": APP_OF_LEVEL, "src/types.ts": LEVEL },
    edit: ["src/types.ts", "$ > 0", "$ > -1"],
  },
  "a @refinement that goes": {
    files: { "src/app.ts": APP_OF_LEVEL, "src/types.ts": LEVEL },
    edit: ["src/types.ts", "@refinement $ > 0", "a level"],
  },
  "a @refinement behind two re-exports": {
    files: {
      "src/app.ts": APP_OF_LEVEL,
      "src/types.ts": `export * from "./more";\n`,
      "src/more.ts": `export type { Level } from "./level";\n`,
      "src/level.ts": LEVEL,
    },
    edit: ["src/level.ts", "$ > 0", "$ > -1"],
  },
  "a @refinement behind an alias": {
    files: {
      "src/app.ts": APP_OF_LEVEL,
      "src/types.ts": `import type { Base } from "./level";\nexport type Level = Base;\n`,
      "src/level.ts": LEVEL.replace("type Level", "type Base"),
    },
    edit: ["src/level.ts", "$ > 0", "$ > -1"],
  },
  "a @widens": {
    files: {
      "src/app.ts": APP_OF_LEVEL,
      "src/types.ts": `${TYPES}import type { Up } from "./up";
/** @widens Up */
export type Level = Refined<number, "Up"> & Refined<number, "Up">;
export type Other = Up;
`,
      "src/up.ts": LEVEL.replace(/Level/g, "Up"),
    },
    edit: ["src/types.ts", "@widens Up", "@widens Nothing"],
  },
  "the @refinement a @widens leads to": {
    files: {
      "src/app.ts": APP_OF_LEVEL,
      "src/types.ts": `${TYPES}import type { Up } from "./up";
/** @widens Up */
export type Level = Refined<number, "Up"> & Refined<number, "Up">;
export type Other = Up;
`,
      "src/up.ts": LEVEL.replace(/Level/g, "Up"),
    },
    edit: ["src/up.ts", "$ > 0", "$ > -1"],
  },
  "the @refinement of an array's elements": {
    files: {
      "src/app.ts": `${LABELS}import type { Vec } from "@typesugar/type-system";
import type { Level } from "./types";
export function app(xs: Vec<Level, number>): number {
  ensures: { result >= 0; }
  for (const x of xs) return x;
  return 0;
}
`,
      "src/types.ts": LEVEL,
    },
    edit: ["src/types.ts", "$ > 0", "$ > -1"],
  },
  "a frozen type": {
    files: {
      "src/app.ts": `${LABELS}import type { Box } from "./types";
export function app(b: Box): number {
  ensures: { result > 0; }
  return b.size;
}
`,
      "src/types.ts": `import type { Frozen, Refined } from "@typesugar/type-system";
type Any<T> = T;
/** @refinement $.size > 0 */
export type Box = Frozen<Refined<{ readonly size: number }, "Box">>;
`,
    },
    edit: ["src/types.ts", "= Frozen<", "= Any<"],
  },
};
const reads = Object.entries(READS).map(([name, read]) => ({ name, read }));

describe("what a file read in another has changed", () => {
  it.each(reads)("$name, in a pipeline", ({ read }) => {
    write(read.files);
    const pipeline = pipelineOf();
    expect(isChecked(pipeline.transform(APP()).code)).toBe(false);
    edit(...read.edit);
    expect(isChecked(pipeline.transform(APP()).code)).toBe(true);
  });

  it.each(reads)("$name, in typesugar watch", ({ read }) => {
    write(read.files);
    const watch = new WatchProgram([APP()], OPTIONS);
    watch.cycle();
    // A builder takes the first edit of a file for another shape of it.
    const [file, from, to] = read.edit;
    fs.appendFileSync(at(file), "// edited\n");
    watch.cycle();
    expect(isChecked(watch.codeOf("app"))).toBe(false);
    expect(watch.cycle()).toEqual([]);
    edit(file, from, to);
    expect(watch.cycle()).toContain("app");
    expect(isChecked(watch.codeOf("app"))).toBe(true);
    edit(file, to === "" ? " */" : to, to === "" ? `${from} */` : from);
    watch.cycle();
    expect(isChecked(watch.codeOf("app"))).toBe(false);
  });

  it("the @pure mark of a function a condition calls, in typesugar watch", () => {
    write({
      "src/app.ts": `${LABELS}import { isUp } from "./up";
export function app(x: number): number {
  requires: { isUp(x); }
  return x;
}
`,
      "src/up.ts": `/** @pure */\nexport function isUp(x: number): boolean {\n  return x > 0;\n}\n`,
    });
    const watch = new WatchProgram([APP()], OPTIONS);
    watch.cycle();
    fs.appendFileSync(at("src/up.ts"), "// edited\n");
    watch.cycle();
    expect(watch.reported).toEqual([]);
    edit("src/up.ts", "@pure", "Is it up?");
    watch.cycle();
    expect(watch.reported).toEqual(["app: TS9999"]);
    edit("src/up.ts", "Is it up?", "@pure");
    watch.cycle();
    expect(watch.reported).toEqual([]);
  });

  it("the body of a function that a @pure one gives a table to, in typesugar watch", () => {
    write({
      "src/app.ts": `import { pure } from "@typesugar/type-system";
import { first } from "./first";
/** @pure */
export function app(xs: number[]): number[] {
  const d = xs.map((x) => [x]);
  const s = d.map(first);
  d[0][0] = 1;
  return s;
}
`,
      "src/first.ts": `export function first(row: number[]): number {\n  return row[0];\n}\n`,
    });
    const watch = new WatchProgram([APP()], OPTIONS);
    watch.cycle();
    fs.appendFileSync(at("src/first.ts"), "// edited\n");
    watch.cycle();
    expect(watch.reported).toEqual([]);
    edit("src/first.ts", "return row[0]", "return arguments[2].push(row)");
    watch.cycle();
    expect(watch.reported).toEqual(["app: TS9999"]);
    edit("src/first.ts", "return arguments[2].push(row)", "return row[0]");
    watch.cycle();
    expect(watch.reported).toEqual([]);
  });
});

describe("typesugar watch looks at a call again", () => {
  const CLAMP = `${LABELS}export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}
`;
  const REQUIRES = "  requires: { lo <= hi; }\n";
  const BODY = "  return Math.min";
  const CALL = `import { clamp } from "./lib";\nexport const level = (x: number): number => clamp(x, 100, 0);\n`;
  const STRICT = CLAMP.replace(BODY, REQUIRES + BODY);
  const begin = (files: Record<string, string>, options = OPTIONS): WatchProgram => {
    write(files);
    const watch = new WatchProgram(Object.keys(files).map(at), options);
    watch.cycle();
    for (const rel of Object.keys(files)) fs.appendFileSync(at(rel), "// edited\n");
    watch.cycle();
    expect(watch.reported).toEqual([]);
    return watch;
  };

  it.each([
    ["directly", { "src/lib.ts": CLAMP }, "src/lib.ts"],
    [
      "through re-exports",
      {
        "src/lib.ts": `export * from "./more";\n`,
        "src/more.ts": `export { clamp } from "./clamp";\n`,
        "src/clamp.ts": CLAMP,
      },
      "src/clamp.ts",
    ],
  ])("when the function gains a requires, or loses it: %s", (_, files, file) => {
    const watch = begin({ "src/app.ts": CALL, ...(files as Record<string, string>) });
    edit(file, BODY, REQUIRES + BODY);
    watch.cycle();
    expect(watch.reported).toEqual(["app: TS9901"]);
    edit(file, REQUIRES, "");
    watch.cycle();
    expect(watch.reported).toEqual([]);
  });

  it.each([
    ["by its type", "(): never => {\n  throw new Error();\n}", "never", "void"],
    ["by its body", "() => {\n  throw new Error();\n}", "throw", "new Date() || "],
  ])("when a function called before it returns after all, %s", (_, fail, from, to) => {
    const watch = begin({
      "src/app.ts": `import { clamp } from "./clamp";
import { fail } from "./lib";
export function level(x: number): number {
  fail();
  return clamp(x, 100, 0);
}
`,
      "src/lib.ts": `export * from "./more";\n`,
      "src/more.ts": `export * from "./fail";\n`,
      "src/clamp.ts": STRICT,
      "src/fail.ts": `export const fail = ${fail};\n`,
    });
    edit("src/fail.ts", from, to);
    watch.cycle();
    expect(watch.reported).toEqual(["app: TS9901"]);
  });

  it("when a re-export leads to another function", () => {
    const watch = begin({
      "src/app.ts": CALL,
      "src/lib.ts": `export * from "./more";\n`,
      "src/more.ts": `export * from "./clamp";\n`,
      "src/clamp.ts": CLAMP,
      "src/strict.ts": CLAMP.replace(BODY, REQUIRES + BODY),
    });
    edit("src/more.ts", "./clamp", "./strict");
    watch.cycle();
    expect(watch.reported).toEqual(["app: TS9901"]);
  });

  const FAR = {
    "src/app.ts": CALL,
    "src/lib.ts": `export * from "./far";\n`,
    "src/far.ts": `export * from "./more";\n`,
  };
  it.each<[string, Record<string, string>, () => void]>([
    [
      "a re-export further away",
      {
        "src/more.ts": `export * from "./clamp";\n`,
        "src/clamp.ts": CLAMP,
        "src/strict.ts": STRICT,
      },
      () => edit("src/more.ts", `* from "./clamp"`, `* from "./strict"`),
    ],
    [
      "an import that is exported again",
      {
        "src/more.ts": `import { clamp } from "./clamp";\nexport { clamp };\n`,
        "src/clamp.ts": CLAMP,
        "src/strict.ts": STRICT,
      },
      () => edit("src/more.ts", `clamp } from "./clamp"`, `clamp } from "./strict"`),
    ],
    [
      "a file that is gone",
      { "src/more.ts": CLAMP, "src/more/index.ts": STRICT },
      () => fs.rmSync(at("src/more.ts")),
    ],
    ["a file that is new", { "src/more/index.ts": CLAMP }, () => write({ "src/more.ts": STRICT })],
  ])("when %s gives another function", (_, files, change) => {
    const watch = begin({ ...FAR, ...files });
    change();
    watch.cycle();
    expect(watch.reported).toEqual(["app: TS9901"]);
  });

  it("when the options give another function", () => {
    const watch = begin(
      {
        ...FAR,
        "src/far.ts": `export * from "@/more";\n`,
        "src/one/more.ts": CLAMP,
        "src/two/more.ts": STRICT,
      },
      { ...OPTIONS, paths: { "@/*": [at("src/one/*")] } }
    );
    watch.options = { ...OPTIONS, paths: { "@/*": [at("src/two/*")] } };
    watch.cycle();
    expect(watch.reported).toEqual(["app: TS9901"]);
  });

  it("when an argument has another type, from a file further away", () => {
    const watch = begin({
      "src/app.ts": `import { clamp } from "./clamp";
import type { Low } from "./types";
export const level = (x: number, low: Low): number => clamp(x, low, 100);
`,
      "src/clamp.ts": STRICT,
      "src/types.ts": `export * from "./more";\n`,
      "src/more.ts": `export * from "./far";\n`,
      "src/far.ts": `import type { Small, Big } from "./refined";\nexport type Low = Small;\n`,
      "src/refined.ts": `${TYPES}/** @refinement $ < 9 */
export type Small = Refined<number, "Small">;
/** @refinement $ > 200 */
export type Big = Refined<number, "Big">;
`,
    });
    edit("src/far.ts", "= Small", "= Big");
    watch.cycle();
    expect(watch.reported).toEqual(["app: TS9901"]);
  });

  it("when a constant becomes a function with a requires", () => {
    const watch = begin({
      "src/app.ts": CALL,
      "src/lib.ts": `export * from "./clamp";\n`,
      "src/clamp.ts": `export const clamp = (x: number, lo: number, hi: number): number => x + lo + hi;\n`,
    });
    write({ "src/clamp.ts": STRICT });
    watch.cycle();
    expect(watch.reported).toEqual(["app: TS9901"]);
  });

  it("when a new file is what the import leads to", () => {
    const watch = begin({ "src/app.ts": CALL, "src/lib/index.ts": CLAMP });
    write({ "src/lib.ts": CLAMP.replace(BODY, REQUIRES + BODY) });
    watch.cycle();
    expect(watch.reported).toEqual(["app: TS9901"]);
  });
});

describe("a type that a proof rests on has changed", () => {
  const appOfBox = (from?: string): string =>
    `${LABELS}${from ? `import type { Box } from "${from}";\n` : ""}export function app(b: Box): number {
  requires: { b.size > 0; }
  ensures: { result > 0; }
  return b.size;
}
`;
  const box = (type: string): string => `export interface Box { size: ${type} }\n`;
  const NAMED = "export interface Box { name: string }\n";
  const SIZE = "export type Size = number;\n";
  const part = (type: string): string =>
    `import "./box";\ndeclare module "./box" { interface Box { size: ${type} } }\n`;
  const BARREL = { "src/app.ts": appOfBox("./index"), "src/index.ts": `export * from "./box";\n` };
  const OF_OTHERS = `import type { Size } from "./size";\ndeclare global { interface Box { size: Size } }\n`;

  /** Each edit makes one `number` an `any`, so that the proof falls. */
  interface Change {
    readonly files: Record<string, string>;
    readonly edited: string;
    /** `packages/lib` is a workspace package. */
    readonly isLinked?: boolean;
    readonly options?: ts.CompilerOptions;
  }
  const LINKED = { "src/app.ts": appOfBox("lib") };
  const CHANGES: Record<string, Change> = {
    "behind a re-export": {
      files: { ...BARREL, "src/box.ts": box("number") },
      edited: "src/box.ts",
    },
    "in a global declaration": {
      files: { "src/app.ts": appOfBox(), "src/globals.d.ts": "interface Box { size: number }\n" },
      edited: "src/globals.d.ts",
    },
    "in a file that a global declaration takes it from": {
      files: { "src/app.ts": appOfBox(), "src/globals.ts": OF_OTHERS, "src/size.ts": SIZE },
      edited: "src/size.ts",
    },
    "in a module augmentation": {
      files: { "src/app.ts": appOfBox("./box"), "src/box.ts": NAMED, "src/aug.ts": part("number") },
      edited: "src/aug.ts",
    },
    "in an augmentation of a module behind a re-export": {
      files: { ...BARREL, "src/box.ts": NAMED, "src/aug.ts": part("number") },
      edited: "src/aug.ts",
    },
    "in a module that is a global too": {
      files: {
        "src/app.ts": appOfBox().replace("b: Box", "b: Lib.Box"),
        "src/lib.d.ts": `export * from "./box";\nexport as namespace Lib;\n`,
        "src/box.ts": box("number"),
      },
      edited: "src/box.ts",
    },
    "in a file that a comment in JavaScript names": {
      files: {
        "src/app.ts": appOfBox("./box.js"),
        "src/box.js": `/** @typedef {import("./type").Box} Box */\nexport {};\n`,
        "src/type.ts": box("number"),
      },
      edited: "src/type.ts",
      options: { allowJs: true, outDir: "out" },
    },
    "in a file that a comment in JavaScript imports": {
      files: {
        "src/app.ts": appOfBox("./box.js"),
        "src/box.js": `/** @import * as t from "./type" */\n/** @typedef {t.Box} Box */\nexport {};\n`,
        "src/type.ts": box("number"),
      },
      edited: "src/type.ts",
      options: { allowJs: true, outDir: "out" },
    },
    "in the source of a workspace package": {
      files: {
        ...LINKED,
        "packages/lib/package.json": JSON.stringify({ name: "lib", types: "src/index.ts" }),
        "packages/lib/src/index.ts": `export * from "./box";\n`,
        "packages/lib/src/box.ts": box("number"),
      },
      edited: "packages/lib/src/box.ts",
      isLinked: true,
    },
    "in the output of a workspace package": {
      files: {
        ...LINKED,
        "packages/lib/package.json": JSON.stringify({ name: "lib", types: "dist/index.d.ts" }),
        "packages/lib/dist/index.d.ts": box("number"),
      },
      edited: "packages/lib/dist/index.d.ts",
      isLinked: true,
    },
  };
  const each = Object.entries(CHANGES).map(([name, change]) => ({ name, change }));

  const begin = ({ files, isLinked }: Change): string[] => {
    write(files);
    if (isLinked) {
      fs.mkdirSync(at("src/node_modules"));
      fs.symlinkSync(at("packages/lib"), at("src/node_modules/lib"), "dir");
    }
    return Object.keys(files).flatMap((f) => (/^src\/\w+(\.d)?\.ts$/.test(f) ? at(f) : []));
  };
  const ask = (pipeline: TransformationPipeline): boolean =>
    isChecked(pipeline.transform(APP()).code);

  it.each(each)("$name, in a pipeline", ({ change }) => {
    const roots = begin(change);
    const options = { ...OPTIONS, ...change.options };
    const pipeline = new TransformationPipeline(options, roots, { cacheDir: false });
    expect(ask(pipeline)).toBe(false);
    edit(change.edited, "number", "any");
    expect(ask(pipeline)).toBe(true);
  });

  it("although a file that is as it was isn't read again, in a pipeline", () => {
    const read = vi.spyOn(ts.sys, "readFile");
    const now = vi.spyOn(Date, "now");
    try {
      write({ "src/app.ts": appOfBox("./box"), "src/box.ts": box("number") });
      const pipeline = pipelineOf();
      /** Asks once the files are old enough to go by their times. */
      const askLater = (): { checked: boolean; reads: number } => {
        now.mockReturnValue(fs.statSync(at("src/box.ts")).ctimeMs + 60_000);
        read.mockClear();
        const checked = ask(pipeline);
        return { checked, reads: read.mock.calls.filter(([f]) => f === at("src/box.ts")).length };
      };
      askLater();
      askLater();
      expect(askLater()).toEqual({ checked: false, reads: 0 });
      // An edit that leaves the size and the time as they were.
      const { atime, mtime } = fs.statSync(at("src/box.ts"));
      edit("src/box.ts", "number", "any   ");
      fs.utimesSync(at("src/box.ts"), atime, mtime);
      expect(askLater().checked).toBe(true);
      askLater();
      expect(askLater()).toEqual({ checked: true, reads: 0 });
    } finally {
      read.mockRestore();
      now.mockRestore();
    }
  });

  it.each(each)("$name, between two processes that share a disk cache", ({ change }) => {
    const roots = begin(change);
    const start = (): { isUsed: boolean; checked: boolean } => {
      const options = { cacheDir: false, diskCache: at("cache") } as const;
      const compilerOptions = { ...OPTIONS, ...change.options };
      const pipeline = new TransformationPipeline(compilerOptions, roots, options);
      const checked = ask(pipeline);
      pipeline.cleanup();
      const { diskCache } = pipeline as unknown as { diskCache: { stats: { hits: number } } };
      return { isUsed: diskCache.stats.hits > 0, checked };
    };
    expect(start()).toEqual({ isUsed: false, checked: false });
    expect(start()).toEqual({ isUsed: true, checked: false });
    edit(change.edited, "number", "any");
    expect(start()).toEqual({ isUsed: false, checked: true });
  });

  it.each(
    each.flatMap(({ name, change }) => [
      { name, change, isolatedModules: false },
      { name, change, isolatedModules: true },
    ])
  )("$name, in typesugar watch, isolatedModules: $isolatedModules", (each) => {
    const watch = new WatchProgram(begin(each.change), {
      ...OPTIONS,
      ...each.change.options,
      isolatedModules: each.isolatedModules,
    });
    watch.cycle();
    fs.appendFileSync(at(each.change.edited), "// edited\n");
    watch.cycle();
    expect(isChecked(watch.codeOf("app"))).toBe(false);
    edit(each.change.edited, "number", "any");
    watch.cycle();
    expect(isChecked(watch.codeOf("app"))).toBe(true);
  });

  it("when a module augmentation goes, in typesugar watch", () => {
    write({
      ...BARREL,
      "src/box.ts": "export interface Box { [key: string]: any }\n",
      "src/aug.ts": part("number"),
    });
    const options = { ...OPTIONS, isolatedModules: true };
    const watch = new WatchProgram([APP(), at("src/aug.ts")], options);
    watch.cycle();
    expect(isChecked(watch.codeOf("app"))).toBe(false);
    write({ "src/aug.ts": "export {};\n" });
    watch.cycle();
    expect(isChecked(watch.codeOf("app"))).toBe(true);
  });

  it("when an import of a global declaration leads to another file, in a pipeline", () => {
    write({
      "src/app.ts": appOfBox(),
      "src/globals.ts": OF_OTHERS,
      "src/size/index.ts": SIZE,
    });
    const pipeline = pipelineOf();
    pipeline.addRootFile(at("src/globals.ts"));
    expect(ask(pipeline)).toBe(false);
    write({ "src/size.ts": SIZE.replace("number", "any") });
    expect(ask(pipeline)).toBe(true);
  });

  it("and an error that a macro reported without a change goes, in typesugar watch", () => {
    globalRegistry.register(
      defineExpressionMacro({
        name: "wantsNumber",
        module: "wants-number",
        description: "reports an argument that is no number",
        expand(ctx, call, [arg]) {
          const isNumber = ctx.typeChecker.getTypeAtLocation(arg).flags & ts.TypeFlags.NumberLike;
          if (!isNumber) ctx.reportError(arg, "not a number");
          return call;
        },
      })
    );
    write({
      ...BARREL,
      "src/app.ts": `import { wantsNumber } from "wants-number";\nimport type { Box } from "./index";\nexport const app = (b: Box): unknown => wantsNumber(b.size);\n`,
      "src/box.ts": box("string"),
      "src/wants.d.ts": `declare module "wants-number" { export function wantsNumber(x: unknown): unknown }\n`,
    });
    const watch = new WatchProgram([APP(), at("src/wants.d.ts")], OPTIONS);
    watch.cycle();
    expect(watch.reported).toHaveLength(1);
    edit("src/box.ts", "string", "number");
    expect(watch.cycle()).toContain("app");
    expect(watch.reported).toEqual([]);
  });

  const manifest = (name: string, version: string, types = "index.d.ts"): string =>
    JSON.stringify({ name, version, types });

  it.each([
    ["with the same file", "index.d.ts"],
    ["with another file", "v2.d.ts"],
  ])("in another version of a package, %s, in a pipeline", (_, types) => {
    const lib = "src/node_modules/lib";
    const before = { ...LINKED, [`${lib}/package.json`]: manifest("lib", "1.0.0") };
    write({ ...before, [`${lib}/index.d.ts`]: box("number") });
    const pipeline = pipelineOf();
    expect(ask(pipeline)).toBe(false);
    write({
      [`${lib}/package.json`]: manifest("lib", "2.0.0", types),
      [`${lib}/${types}`]: box("any"),
    });
    expect(ask(pipeline)).toBe(true);
  });

  it("in another version of a package that declares globals, in a pipeline", () => {
    const lib = "src/node_modules/@types/box";
    const globals = (version: string, type: string): void =>
      write({
        [`${lib}/package.json`]: manifest("@types/box", version),
        [`${lib}/index.d.ts`]: `interface Box { size: ${type} }\n`,
      });
    write({ "src/app.ts": appOfBox() });
    globals("1.0.0", "number");
    const pipeline = pipelineOf();
    pipeline.addRootFile(at(`${lib}/index.d.ts`));
    expect(ask(pipeline)).toBe(false);
    globals("2.0.0", "any");
    expect(ask(pipeline)).toBe(true);
  });

  it("before the file is first expanded, and nobody reports it", () => {
    write({
      "src/app.ts": appOfBox("./box"),
      "src/box.ts": box("number"),
      "src/other.ts": "export const other = 1;\n",
    });
    const pipeline = pipelineOf();
    pipeline.addRootFile(at("src/other.ts"));
    pipeline.transform(at("src/other.ts"));
    edit("src/box.ts", "number", "any");
    expect(ask(pipeline)).toBe(true);
  });
});

describe("typesugar watch keeps what it reported until that is fixed", () => {
  // `fieldsOf<T>()` becomes the names of T's fields; one without a `name` is an
  // error. It rests on the type alone, and records nothing of what it read.
  const fieldsOf = defineExpressionMacro({
    name: "fieldsOf",
    module: "rebuild",
    description: "The names of a type's fields",
    expand(ctx, call) {
      const type = ctx.typeChecker.getTypeFromTypeNode(call.typeArguments![0]);
      const names = type.getProperties().map((p) => p.name);
      if (!names.includes("name")) {
        ctx.reportError(call, "no name");
        return call;
      }
      const { factory } = ctx;
      return factory.createArrayLiteralExpression(names.map((n) => factory.createStringLiteral(n)));
    },
  });
  /** The same check, but it leaves the call as it is. */
  const named = defineExpressionMacro({
    name: "named",
    module: "rebuild",
    description: "Checks that a type has a name",
    expand(ctx, call) {
      const type = ctx.typeChecker.getTypeFromTypeNode(call.typeArguments![0]);
      if (!type.getProperty("name")) ctx.reportError(call, "no name");
      return call;
    },
  });
  /** Reads the body of a function, and doesn't record it. */
  const isZero = defineExpressionMacro({
    name: "isZero",
    module: "rebuild",
    description: "Checks that a function returns 0",
    expand(ctx, call, [fn]) {
      const { typeChecker: checker } = ctx;
      const symbol = checker.getAliasedSymbol(checker.getSymbolAtLocation(fn)!);
      if (!symbol.valueDeclaration!.getText().includes("return 0")) ctx.reportError(call, "not 0");
      return call;
    },
  });
  beforeAll(() => [fieldsOf, named, isZero].forEach((macro) => globalRegistry.register(macro)));

  const APP_TEXT = `import type { Point } from "./index";
import { fieldsOf } from "./fields";
export const fields = fieldsOf<Point>();
`;
  const POINT = "export interface Point {\n  x: number;\n}\n";
  const NAMED = POINT.replace("x: number;", "name: string;");
  const FILES: Record<string, string> = {
    "src/fields.ts": `export declare function fieldsOf<T>(): string[];\n`,
    "src/index.ts": `export * from "./more";\n`,
    "src/more.ts": `export * from "./point";\n`,
    "src/point.ts": POINT,
    "src/other.ts": "export const other = 1;\n",
    "src/app.ts": APP_TEXT,
  };
  const FAILS = ["app: TS9999"];
  const MODES: Array<[string, ts.CompilerOptions]> = [
    ["emits", OPTIONS],
    ["has isolatedModules", { ...OPTIONS, isolatedModules: true }],
    ["has noEmit", { ...OPTIONS, noEmit: true }],
    ["has emitDeclarationOnly", { ...OPTIONS, declaration: true, emitDeclarationOnly: true }],
  ];
  const begin = (options: ts.CompilerOptions, files = FILES): WatchProgram => {
    write(files);
    const watch = new WatchProgram(
      Object.keys(files).map((rel) => at(rel)),
      options
    );
    watch.cycle();
    return watch;
  };

  describe.each(MODES)("in a project that %s", (_, options) => {
    it("a cycle that expands nothing there, or another file", () => {
      const watch = begin(options);
      expect(watch.reported).toEqual(FAILS);
      expect(watch.cycle()).toEqual([]);
      expect(watch.reported).toEqual(FAILS);
      for (const value of [2, 3]) {
        write({ "src/other.ts": `export const other = ${value};\n` });
        expect(watch.cycle()).toEqual(["other"]);
        expect(watch.reported).toEqual(FAILS);
      }
    });

    it("the cause goes and comes back in a file further away", () => {
      const watch = begin(options);
      for (const _again of [1, 2]) {
        write({ "src/point.ts": NAMED });
        expect(watch.cycle()).toContain("app");
        expect(watch.reported).toEqual([]);
        write({ "src/point.ts": POINT });
        expect(watch.cycle()).toContain("app");
        expect(watch.reported).toEqual(FAILS);
      }
    });

    it("and in one that declares globals", () => {
      const globals = (point: string): string => point.replace("export", "declare");
      const watch = begin(options, {
        ...FILES,
        "src/globals.d.ts": globals(POINT),
        "src/app.ts": APP_TEXT.replace(/^.*\n/, ""),
      });
      expect(watch.reported).toEqual(FAILS);
      write({ "src/globals.d.ts": globals(NAMED) });
      watch.cycle();
      expect(watch.reported).toEqual([]);
      write({ "src/globals.d.ts": globals(POINT) });
      watch.cycle();
      expect(watch.reported).toEqual(FAILS);
    });

    it("and in one that declares a global no more", () => {
      const watch = begin(options, {
        ...FILES,
        "src/globals.d.ts": NAMED.replace("export", "declare"),
        "src/app.ts": APP_TEXT.replace(/^.*\n/, ""),
      });
      expect(watch.reported).toEqual([]);
      write({ "src/globals.d.ts": NAMED });
      watch.cycle();
      expect(watch.reported).toEqual(FAILS);
    });

    it("and in a function's body that a macro read", () => {
      const zero = (value: string): string =>
        `export function zero(): number {\n  return ${value};\n}\n`;
      const watch = begin(options, {
        "src/isZero.ts": "export declare function isZero(f: () => number): void;\n",
        "src/point.ts": zero("0"),
        "src/app.ts": `import { zero } from "./point";\nimport { isZero } from "./isZero";\nisZero(zero);\n`,
      });
      expect(watch.reported).toEqual([]);
      write({ "src/point.ts": zero("1"), "src/app.ts": fs.readFileSync(APP(), "utf8") + "// a\n" });
      watch.cycle();
      expect(watch.reported).toEqual(FAILS);
      write({ "src/point.ts": zero("0") });
      watch.cycle();
      expect(watch.reported).toEqual([]);
    });

    it("the file itself is fixed, renamed or removed", () => {
      const watch = begin(options);
      write({ "src/app.ts": APP_TEXT.replace("<Point>", "<{ name: string }>") });
      watch.cycle();
      expect(watch.reported).toEqual([]);
      write({ "src/app.ts": APP_TEXT });
      watch.cycle();
      expect(watch.reported).toEqual(FAILS);
      fs.renameSync(APP(), at("src/again.ts"));
      watch.roots = Object.keys(FILES).map((rel) => at(rel.replace("app", "again")));
      watch.cycle();
      expect(watch.reported).toEqual(["again: TS9999"]);
      fs.rmSync(at("src/again.ts"));
      watch.roots = watch.roots.filter((f) => !f.endsWith("again.ts"));
      watch.cycle();
      expect(watch.reported).toEqual([]);
    });

    // A cast to a type with a refined value in it is an error; any other is left as it is.
    it("a cast that was fine gets a refined value from a file further away", () => {
      const row = (level: string): string =>
        `import type { Level } from "./level";\nexport interface Row {\n  level: ${level};\n}\nexport type { Level };\n`;
      const watch = begin(options, {
        "src/level.ts": LEVEL,
        "src/point.ts": row("number"),
        "src/more.ts": FILES["src/more.ts"],
        "src/index.ts": FILES["src/index.ts"],
        "src/app.ts": `import type { Row } from "./index";
export const read = (s: string): Row => JSON.parse(s);
`,
      });
      expect(watch.reported).toEqual([]);
      write({ "src/point.ts": row("Level") });
      watch.cycle();
      expect(watch.reported).toEqual([expect.stringMatching(/^app: TS/)]);
      write({ "src/point.ts": row("number") });
      watch.cycle();
      expect(watch.reported).toEqual([]);
    });

    it("a type changes under a macro that had nothing to say", () => {
      const watch = begin(options, {
        ...FILES,
        "src/named.ts": "export declare function named<T>(): void;\n",
        "src/point.ts": NAMED,
        "src/app.ts": `import type { Point } from "./index";
import { named } from "./named";
named<Point>();
`,
      });
      expect(watch.reported).toEqual([]);
      write({ "src/point.ts": POINT });
      watch.cycle();
      expect(watch.reported).toEqual(FAILS);
    });

    it("but an edit in a function's body further away expands one file", () => {
      const point = (value: number): string =>
        `${NAMED}export function zero(): number {\n  return ${value};\n}\n`;
      const watch = begin(options, { ...FILES, "src/point.ts": point(0) });
      write({ "src/point.ts": point(1) });
      watch.cycle(); // a builder takes a first edit for another shape
      write({ "src/point.ts": point(2) });
      expect(watch.cycle()).toEqual(["point"]);
      expect(watch.reported).toEqual([]);
    });
  });

  describe.each(MODES.slice(0, 2))(
    "a type from a function's body, in a project that %s",
    (_, o) => {
      const beginWith = (from: string, use = "named<ReturnType<typeof make>>()"): WatchProgram => {
        const watch = begin(o, {
          ...FILES,
          "src/named.ts": "export declare function named<T>(): void;\n",
          "src/point.ts": from,
          "src/app.ts": `import { make } from "./index";
import { fieldsOf } from "./fields";
import { named } from "./named";
export const used = ${use};
`,
        });
        fs.appendFileSync(at("src/point.ts"), "// edited\n"); // a first edit counts as another type
        watch.cycle();
        expect(watch.reported).toEqual([]);
        return watch;
      };

      it.each([
        ["returns another", `export function make() {\n  return { name: 1 };\n}\n`],
        ["returns another arrow's", `export const make = () => {\n  return { name: 1 };\n};\n`],
        [
          "returns one that the body declares",
          `export function make() {\n  interface Made { name: number }\n  return {} as Made;\n}\n`,
        ],
        [
          "returns what a method does",
          `class Maker {\n  make() {\n    return { name: 1 };\n  }\n}\nexport const { make } = new Maker();\n`,
        ],
        [
          "gives a property its type in a constructor",
          `export class make {\n  made;\n  constructor() {\n    this.made = { name: 1 };\n  }\n}\n`,
          `named<make["made"]>()`,
        ],
      ])("that %s", (_name, from, use?: string) => {
        const watch = beginWith(from, use);
        for (const _again of [1, 2]) {
          edit("src/point.ts", "name: ", "other: ");
          watch.cycle();
          expect(watch.reported).toEqual(FAILS);
          edit("src/point.ts", "other: ", "name: ");
          watch.cycle();
          expect(watch.reported).toEqual([]);
        }
      });

      it("that returns the same one costs one file", () => {
        const watch = beginWith(`export function make() {\n  return { name: 1 };\n}\n`);
        edit("src/point.ts", "name: 1", "name: 2");
        expect(watch.cycle()).toEqual(["point"]);
      });

      it("that returns the same one after a declaration elsewhere changed", () => {
        const watch = beginWith(`export function make() {\n  return { name: 1 };\n}\n`);
        write({ "src/other.ts": "export const other = 2;\n" });
        watch.cycle();
        edit("src/point.ts", "name: 1", "name: 2");
        expect(watch.cycle()).toEqual(["point"]);
      });

      it("that goes back to an earlier one after another file changed it", () => {
        write({ "src/part.ts": `export const part = { name: 1 };\n` });
        const watch = beginWith(
          `import { part } from "./part";\nexport function make() {\n  return part;\n}\n`,
          "fieldsOf<ReturnType<typeof make>>()"
        );
        write({ "src/part.ts": `export const part = { name: 1, extra: 2 };\n` });
        watch.cycle();
        expect(watch.codeOf("app")).toContain(`["name", "extra"]`);
        edit("src/point.ts", "return part", "return { name: 1 }");
        watch.cycle();
        expect(watch.codeOf("app")).toContain(`["name"]`);
      });

      it("that goes back to an earlier one after a file went", () => {
        write({
          "src/part.ts": `export const part = { name: 1 };\n`,
          "src/part/index.ts": `export const part = { name: 1, extra: 2 };\n`,
        });
        const watch = beginWith(
          `import "./part/index";\nimport { part } from "./part";\nexport function make() {\n  return part;\n}\n`,
          "fieldsOf<ReturnType<typeof make>>()"
        );
        fs.rmSync(at("src/part.ts"));
        watch.cycle();
        expect(watch.codeOf("app")).toContain(`["name", "extra"]`);
        edit("src/point.ts", "return part", "return { name: 1 }");
        watch.cycle();
        expect(watch.codeOf("app")).toContain(`["name"]`);
      });
    }
  );

  it("and so does one behind a file that only has no guard (TS9705)", () => {
    globalRegistry.register(
      defineExpressionMacro({
        name: "unguarded",
        module: "rebuild",
        description: "Reports TS9705 and changes nothing",
        expand(ctx, call) {
          ctx.diagnostic(TS9705).at(call).emit();
          return call;
        },
      })
    );
    const zero = (value: number): string =>
      `export function unguarded(): number {\n  return ${value};\n}\n`;
    const watch = begin(OPTIONS, {
      "src/zero.ts": zero(0),
      "src/app.ts": `import { unguarded } from "./zero";\nunguarded();\n`,
    });
    write({ "src/zero.ts": zero(1) });
    watch.cycle();
    write({ "src/zero.ts": zero(2) });
    expect(watch.cycle()).toEqual(["zero"]);
    expect(watch.reported).toEqual(["app: TS9705"]);
  });

  it.each(MODES.slice(0, 2))("what a macro wrote follows a type in a project that %s", (_, o) => {
    const watch = begin(o, { ...FILES, "src/point.ts": NAMED });
    for (const field of ["y", "z"]) {
      write({ "src/point.ts": NAMED.replace("}", `  ${field}: number;\n}`) });
      watch.cycle();
      expect(watch.codeOf("app")).toContain(`["name", "${field}"]`);
    }
  });
});

describe("typesugar watch and an `@opaque` module", () => {
  const TYPE = `import "typesugar";
/** @opaque number */
export interface Num {
  readonly value: number;
}
`;
  const MAKE = `export function ToNum(n: number): Num {
  return n as unknown as Num;
}
`;
  const USE = `import { ToNum } from "./num";\nexport const app = ToNum(5);\n`;

  it.each([
    { name: "beside the type", files: { "src/num.ts": TYPE + MAKE }, edited: "src/num.ts" },
    {
      name: "in a file that the type's module exports",
      files: {
        "src/num.ts": `${TYPE}export { ToNum } from "./make";\n`,
        "src/make.ts": `import type { Num } from "./num";\n${MAKE}`,
      },
      edited: "src/make.ts",
    },
  ])("a constructor $name is no longer the value itself", ({ files, edited }) => {
    write({ ...files, "src/app.ts": USE, "src/other.ts": `export const other = 1;\n` });
    const watch = new WatchProgram([APP(), at("src/other.ts")], OPTIONS);
    const isErased = (): boolean => !/ToNum\(5\)/.test(watch.codeOf("app"));
    watch.cycle();
    expect(isErased()).toBe(true);
    edit(edited, "return n as", "return (n + 1) as");
    expect(watch.cycle()).not.toContain("other");
    expect(isErased()).toBe(false);
    // Nothing was erased in the last output, and so nothing says what it rests on.
    edit(edited, "return (n + 1) as", "return n as");
    watch.cycle();
    expect(isErased()).toBe(true);
    expect(watch.cycle()).toEqual([]);
  });
});

describe("typesugar watch emits no more than it needs to", () => {
  const COUNT = 12;
  /** `f0` calls `f1`, and so on: each promises what the next one does. */
  const link = (i: number): string =>
    i === COUNT - 1
      ? `${LABELS}export function f${i}(x: number): number {\n  ensures: { result >= 0; }\n  return Math.max(0, x);\n}\n`
      : `${LABELS}import { f${i + 1} } from "./f${i + 1}";
export function f${i}(x: number): number {
  ensures: { result >= 0; }
  const v = f${i + 1}(x);
  return v;
}
`;
  const begin = (): WatchProgram => {
    write(Object.fromEntries(Array.from({ length: COUNT }, (_, i) => [`src/f${i}.ts`, link(i)])));
    const watch = new WatchProgram([at("src/f0.ts")], OPTIONS);
    watch.cycle();
    for (let i = 0; i < COUNT; i++) fs.appendFileSync(at(`src/f${i}.ts`), "// edited\n");
    watch.cycle();
    return watch;
  };

  it("an edit in a body emits the file and those that use its promises", () => {
    const watch = begin();
    edit("src/f6.ts", "  return v;", "  const w = v;\n  return w;");
    expect(watch.cycle().sort()).toEqual(["f5", "f6"]);
  });

  it("an edit of a promise emits all whose facts could rest on it", () => {
    const watch = begin();
    edit("src/f6.ts", "result >= 0", "result >= -1");
    const emitted = watch.cycle();
    expect(emitted).toContain("f5");
    expect(emitted).not.toContain("f7");
    expect(isChecked(watch.codeOf("f5"))).toBe(true);
    expect(isChecked(watch.codeOf("f4"))).toBe(false);
  });

  it("an edit in a body that comes back to the caller", () => {
    const watch = begin();
    expect(isChecked(watch.codeOf("f5"))).toBe(false);
    edit("src/f8.ts", LABELS, `${LABELS}import { f5 } from "./f5";\n`);
    watch.cycle();
    expect(isChecked(watch.codeOf("f5"))).toBe(false);
    edit("src/f8.ts", "  return v;", "  if (v > 9) f5(v);\n  return v;");
    watch.cycle();
    expect(isChecked(watch.codeOf("f5"))).toBe(true);
  });

  it("an edit in the body of a function that doesn't say what it returns", () => {
    write({
      "src/app.ts": `import { add } from "./add";\nimport "@typesugar/contracts/syntax";\nexport const two = add(1, 1);\n`,
      "src/add.ts": "export function add(a: number, b: number) {\n  return a + b;\n}\n",
    });
    const watch = new WatchProgram([APP()], OPTIONS);
    watch.cycle();
    fs.appendFileSync(at("src/add.ts"), "// edited\n");
    watch.cycle();
    edit("src/add.ts", "a + b", "b + a");
    expect(watch.cycle()).toEqual(["add"]);
  });
});

it("typesugar watch emits one file when only a newline comes or goes at its end", () => {
  // How the CLI has a file emitted again when a file its macros read has changed.
  write({
    "src/app.ts": `import { a } from "./a";\nimport "@typesugar/contracts/syntax";\nexport const b = a + 1;\n`,
    "src/a.ts": `import "@typesugar/contracts/syntax";\nexport const a = 1;\n`,
  });
  const watch = new WatchProgram([APP()], OPTIONS);
  watch.cycle();
  fs.appendFileSync(at("src/a.ts"), "\n");
  watch.cycle();
  fs.appendFileSync(at("src/a.ts"), "\n");
  expect(watch.cycle()).toEqual(["a"]);
});

describe("what a file declares", () => {
  const of = (text: string): string =>
    declaredText(ts.createSourceFile("a.ts", text, ts.ScriptTarget.Latest, true));
  const same = (a: string, b: string): void => expect(of(b)).toBe(of(a));
  const differ = (a: string, b: string): void => expect(of(b)).not.toBe(of(a));

  it("leaves out the bodies of functions that say what they return", () => {
    same("function f(): number { return 1; }", "function f(): number { return 2; }");
    same("class C { m(): number { return 1; } }", "class C { m(): number { return 2; } }");
    same("const f = (): number => { return 1; };", "const f = (): number => { return 2; };");
  });

  it("leaves out white space at the end", () => {
    same("const a = 1;\n", "const a = 1;\n\n");
    same("function f(): void {}", "function f(): void {}\n");
  });

  it("keeps everything else", () => {
    differ("function f() { return 1; }", "function f() { return 2; }");
    differ("const f = (): number => 1;", "const f = (): number => 2;");
    differ(
      "class C { x; constructor() { this.x = 1; } }",
      "class C { x; constructor() { this.x = 2; } }"
    );
    differ("/** @a */\nfunction f(): void {}", "/** @b */\nfunction f(): void {}");
    differ("const a = 1;", "const a = 2;");
    differ("function f(a = 1): void {}", "function f(a = 2): void {}");
    differ(
      "function f(): number { requires: { a; } return 1; }",
      "function f(): number { requires: { b; } return 1; }"
    );
    differ(
      "function f(): void {} const g = 1; function h(): void {}",
      "function f(): void {} const g = 2; function h(): void {}"
    );
  });
});
