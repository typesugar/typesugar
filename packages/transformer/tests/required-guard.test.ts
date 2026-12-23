/**
 * The `import "typesugar/required";` guard: the transformer removes it, an
 * untransformed file fails on it, and TS9705 warns about a file that uses
 * typesugar and is not covered by one.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { config } from "@typesugar/core";
import "@typesugar/macros";
import { TransformationPipeline } from "../src/pipeline.js";
import tsPatchTransformer from "../src/index.js";
import { filesToGuard, transformCode } from "@typesugar/transformer-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const GUARD = `import "typesugar/required";\n`;
const USES = `import { comptime } from "@typesugar/macros";\nexport const n = comptime(() => 1 + 2);\n`;

let dir: string;
beforeEach(() => {
  // Inside the repo, so package names resolve as they do for a user.
  dir = fs.mkdtempSync(path.join(here, "__fixture_required_"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  config.reset();
});

/** Transform `main.ts` of a project; `warn` is the hosts' setting. */
function transform(
  files: Record<string, string>,
  { warn = true, options = {} as ts.CompilerOptions, cache = undefined as string | undefined } = {}
) {
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  const pipeline = new TransformationPipeline(
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      ...options,
    },
    Object.keys(files).map((f) => path.join(dir, f)),
    { cacheDir: false, diskCache: cache, transformerConfig: { warnMissingGuard: warn } }
  );
  const result = pipeline.transform(path.join(dir, "main.ts"));
  pipeline.cleanup();
  return { code: result.code, warnings: result.diagnostics.filter((d) => d.code === 9705) };
}

describe("removing the guard", () => {
  it.each(["typesugar/required", "@typesugar/core/required"])("removes %s", (specifier) => {
    const { code } = transform({ "main.ts": `/* header */\nimport "${specifier}";\n${USES}` });
    expect(code).not.toContain("required");
    expect(code).toContain("/* header */");
    expect(code).toContain("n = 3");
  });

  it("removes it from a file with no macros, which stays a module", () => {
    const { code } = transform({ "main.ts": `${GUARD}const local = 1;\nconsole.log(local);\n` });
    expect(code).not.toContain("required");
    expect(code).toContain("export {}");
  });

  it("removes it in transformCode (the playground)", () => {
    const { code } = transformCode(`${GUARD}export const a = 1;\n`, { fileName: "a.ts" });
    expect(code).not.toContain("required");
    expect(code).not.toContain("export {}");
  });

  it("keeps it in a file that opts out, which is not transformed", () => {
    const { code } = transform({ "main.ts": `"use no typesugar";\n${GUARD}${USES}` });
    expect(code).toContain(`import "typesugar/required"`);
  });

  it("leaves an import that binds something alone", () => {
    const source = `import * as r from "typesugar/required";\nexport const a = r;\n`;
    expect(transform({ "main.ts": source }).code).toContain("typesugar/required");
  });
});

describe("an untransformed file", () => {
  it("type-checks under plain tsc and fails in Node, naming the file", () => {
    const main = path.join(dir, "main.mts");
    fs.writeFileSync(main, `${GUARD}export {};\n`);
    const program = ts.createProgram([main], {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      noUncheckedSideEffectImports: true,
      skipLibCheck: true,
      noEmit: true,
      types: [],
    });
    expect(ts.getPreEmitDiagnostics(program).map((d) => d.messageText)).toEqual([]);

    const js = path.join(dir, "main.mjs");
    fs.writeFileSync(js, GUARD);
    const run = spawnSync(process.execPath, [js], { encoding: "utf-8" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("ERR_PACKAGE_PATH_NOT_EXPORTED");
    expect(run.stderr).toContain("main.mjs");
  });
});

describe("TS9705", () => {
  it("warns on a file that uses typesugar with no guard, on its first import", () => {
    const { warnings } = transform({ "main.ts": `// header\n${USES}` });
    expect(warnings).toHaveLength(1);
    expect(warnings[0].severity).toBe("warning");
    expect(warnings[0].start).toBe("// header\n".length);
  });

  it("is quiet with a guard, without macros, when opted out, and by default", () => {
    expect(transform({ "main.ts": GUARD + USES }).warnings).toEqual([]);
    expect(transform({ "main.ts": `export const a = 1;\n` }).warnings).toEqual([]);
    expect(transform({ "main.ts": `"use no typesugar";\n${USES}` }).warnings).toEqual([]);
    expect(transform({ "main.ts": USES }, { warn: false }).warnings).toEqual([]);
  });

  it('is off with requiredGuard: "off" in the project\'s config', () => {
    config.set({ requiredGuard: "off" });
    expect(transform({ "main.ts": USES }).warnings).toEqual([]);
  });

  it("is quiet when a file it loads is guarded, directly or not", () => {
    const leaf = { "leaf.ts": `${GUARD}export const leaf = 1;\n` };
    const use = `import { leaf } from "./leaf";\nconsole.log(leaf);\n`;
    expect(transform({ ...leaf, "main.ts": use + USES }).warnings).toEqual([]);
    expect(
      transform({
        ...leaf,
        "mid.ts": `export { leaf } from "./leaf";\n`,
        "main.ts": `import "./mid";\n${USES}`,
      }).warnings
    ).toEqual([]);
  });

  it("warns when the guarded file is only used for types", () => {
    const leaf = { "leaf.ts": `${GUARD}export interface Leaf { a: 1 }\n` };
    const use = `export const l = (x: Leaf) => x.a;\n`;
    for (const imp of [`import type { Leaf }`, `import { type Leaf }`, `import { Leaf }`]) {
      const main = `${imp} from "./leaf";\n${USES}${use}`;
      expect(transform({ ...leaf, "main.ts": main }).warnings, imp).toHaveLength(1);
    }
  });

  it("counts every import that is not type-only under verbatimModuleSyntax", () => {
    const files = {
      "leaf.ts": `${GUARD}export const leaf = 1;\n`,
      "main.ts": `import { leaf } from "./leaf";\n${USES}`,
    };
    expect(transform(files).warnings).toHaveLength(1);
    expect(transform(files, { options: { verbatimModuleSyntax: true } }).warnings).toEqual([]);
  });

  it("counts import-require, and not a re-export of types only", () => {
    const leaf = { "leaf.ts": `${GUARD}export const leaf = 1;\nexport type L = 1;\n` };
    const required = `import l = require("./leaf");\nconsole.log(l.leaf);\n${USES}`;
    expect(
      transform(
        { ...leaf, "main.ts": required },
        {
          options: {
            module: ts.ModuleKind.CommonJS,
            moduleResolution: ts.ModuleResolutionKind.Node10,
          },
        }
      ).warnings
    ).toEqual([]);
    const types = `export { type L } from "./leaf";\n${USES}`;
    expect(transform({ ...leaf, "main.ts": types }).warnings).toHaveLength(1);
  });

  it("is not replayed from the disk cache once fixed or turned off", () => {
    const cache = path.join(dir, "cache");
    const mid = {
      "mid.ts": `export { leaf } from "./leaf";\n`,
      "main.ts": `import "./mid";\n${USES}`,
    };
    const bare = { "leaf.ts": `export const leaf = 1;\n`, ...mid };
    const guarded = { "leaf.ts": `${GUARD}export const leaf = 1;\n`, ...mid };
    expect(transform(bare, { cache }).warnings).toHaveLength(1);
    expect(transform(guarded, { cache }).warnings).toEqual([]);
    config.set({ requiredGuard: "off" });
    fs.rmSync(cache, { recursive: true, force: true });
    expect(transform(bare, { cache }).warnings).toEqual([]);
    config.reset();
    expect(transform(bare, { cache }).warnings).toHaveLength(1);
  });

  it("is printed, not reported to tsc, under ts-patch", () => {
    const main = path.join(dir, "main.ts");
    fs.writeFileSync(main, USES);
    const program = ts.createProgram([main], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const reported: ts.Diagnostic[] = [];
    const extras = { ts, addDiagnostic: (d: ts.Diagnostic) => void reported.push(d) };
    const factory = tsPatchTransformer(program, { cacheDir: false }, extras as never);
    ts.transform(program.getSourceFile(main)!, [factory]);
    expect(reported.filter((d) => d.code === 9705)).toEqual([]);
    expect(warn.mock.calls.flat().join("\n")).toContain("TS9705");
    warn.mockRestore();
  });

  it("follows an import cycle and still warns when nothing in it is guarded", () => {
    const { warnings } = transform({
      "a.ts": `import "./main";\nexport const a = 1;\n`,
      "main.ts": `import "./a";\n${USES}`,
    });
    expect(warnings).toHaveLength(1);
  });
});

describe("filesToGuard", () => {
  /** The files chosen, from `imports`: what each file of a project imports. */
  function chosen(imports: Record<string, string[]>): string[] {
    const files = Object.keys(imports).map((name) => path.join(dir, `${name}.ts`));
    for (const [name, targets] of Object.entries(imports)) {
      const text = targets.map((t) => `import "./${t}";\n`).join("") + "export {};\n";
      fs.writeFileSync(path.join(dir, `${name}.ts`), text);
    }
    const program = ts.createProgram(files, {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
    });
    const uncovered = new Set(files.map((f) => program.getSourceFile(f)!));
    return [...filesToGuard(uncovered, program)].map((f) => path.basename(f.fileName, ".ts"));
  }

  it("chooses the leaves", () => {
    expect(
      chosen({ main: ["a", "b"], a: ["leaf"], b: ["leaf"], leaf: [], alone: [] }).sort()
    ).toEqual(["alone", "leaf"]);
  });

  it("chooses one file of a cycle, and none when the cycle loads a leaf", () => {
    expect(chosen({ main: ["a"], a: ["b"], b: ["a"] })).toHaveLength(1);
    expect(chosen({ main: ["a"], a: ["b", "leaf"], b: ["a"], leaf: [] })).toEqual(["leaf"]);
    expect(chosen({ a: ["b", "leaf"], b: ["a"], leaf: [], main: ["b"] })).toEqual(["leaf"]);
  });
});
