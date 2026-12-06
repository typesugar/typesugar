/**
 * PEP-067 Wave 1: files a macro reads are dependencies of the file that
 * calls it. Editing (or creating) the read file re-expands the call in the
 * pipeline, across a disk-cache restart, and in the language service.
 * The unplugin side (addWatchFile) is in unplugin-typesugar's
 * review-fixes.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import { TransformationPipeline } from "../src/pipeline.js";
import init from "../src/language-service.js";
import "@typesugar/macros";

const INCLUDE = `import { includeStr } from "@typesugar/macros";\n`;

// On disk (includeStr reads with fs) and inside the repo, so
// `@typesugar/macros` resolves and the path is inside the project root.
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(__dirname, "__fixture_filedeps_"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const compilerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  skipLibCheck: true,
};

function write(rel: string, content: string): string {
  const file = path.join(dir, rel);
  fs.writeFileSync(file, content);
  return file;
}

function pipeline(main: string, diskCache: string | false = false) {
  return new TransformationPipeline(compilerOptions, [main], {
    transformerConfig: { cacheDir: false },
    cacheDir: false,
    diskCache,
  });
}

describe("pipeline: a file read by a macro is a dependency", () => {
  it("records the read file in the result's dependencies", () => {
    const text = write("greeting.txt", "hello");
    const main = write("main.ts", `${INCLUDE}export const g = includeStr("./greeting.txt");\n`);
    const r = pipeline(main).transform(main);
    expect(r.code).toContain(`"hello"`);
    expect([...(r.dependencies ?? [])]).toContain(text);
  });

  it("re-expands when the read file changes (no invalidate() call)", () => {
    const text = write("greeting.txt", "hello");
    const main = write("main.ts", `${INCLUDE}export const g = includeStr("./greeting.txt");\n`);
    const p = pipeline(main);
    expect(p.transform(main).code).toContain(`"hello"`);
    fs.writeFileSync(text, "goodbye");
    expect(p.transform(main).code).toContain(`"goodbye"`);
  });

  it("re-expands when a file that was missing is created", () => {
    const main = write("main.ts", `${INCLUDE}export const g = includeStr("./later.txt");\n`);
    const p = pipeline(main);
    const r1 = p.transform(main);
    expect(r1.diagnostics.some((d) => d.severity === "error")).toBe(true);
    write("later.txt", "here now");
    const r2 = p.transform(main);
    expect(r2.code).toContain(`"here now"`);
    expect(r2.diagnostics.some((d) => d.severity === "error")).toBe(false);
  });

  it("a disk-cache entry is not served after the read file changes", () => {
    const cache = path.join(dir, ".cache");
    const text = write("greeting.txt", "hello");
    const main = write("main.ts", `${INCLUDE}export const g = includeStr("./greeting.txt");\n`);
    const p1 = pipeline(main, cache);
    expect(p1.transform(main).code).toContain(`"hello"`);
    p1.cleanup();

    fs.writeFileSync(text, "goodbye");
    const p2 = pipeline(main, cache);
    expect(p2.transform(main).code).toContain(`"goodbye"`);
  });

  it("a disk-cache entry is still served when the read file is unchanged", () => {
    const cache = path.join(dir, ".cache");
    write("greeting.txt", "hello");
    const main = write("main.ts", `${INCLUDE}export const g = includeStr("./greeting.txt");\n`);
    const p1 = pipeline(main, cache);
    p1.transform(main);
    p1.cleanup();

    const p2 = pipeline(main, cache);
    expect(p2.transform(main).code).toContain(`"hello"`);
    const stats = (p2 as unknown as { diskCache: { stats: { hits: number } } }).diskCache.stats;
    expect(stats.hits).toBe(1);
  });
});

describe("comptime fs reads are dependencies", () => {
  it("re-expands when a file read through comptime fs changes", () => {
    const text = write("data.txt", "one");
    const main = write(
      "main.ts",
      `import { comptime } from "@typesugar/macros";\n` +
        `export const d = comptime({ fs: "read" }, () => fs.readFileSync("./data.txt", "utf8"));\n`
    );
    const p = pipeline(main);
    const r1 = p.transform(main);
    expect(r1.code).toContain(`"one"`);
    expect([...(r1.dependencies ?? [])]).toContain(text);
    fs.writeFileSync(text, "two");
    expect(p.transform(main).code).toContain(`"two"`);
  });
});

describe("language service: a file read by a macro is a dependency", () => {
  it("served text follows a saved edit to the read file", () => {
    const text = write("greeting.txt", "hello");
    const main = write("main.ts", `${INCLUDE}export const g = includeStr("./greeting.txt");\n`);
    const host: ts.LanguageServiceHost = {
      getCompilationSettings: () => compilerOptions,
      getScriptFileNames: () => [main],
      // tsserver gives an untracked file a version that never changes;
      // the plugin must not rely on it for the .txt file.
      getScriptVersion: () => "1",
      getScriptSnapshot: (f) => {
        const c = ts.sys.readFile(f);
        return c === undefined ? undefined : ts.ScriptSnapshot.fromString(c);
      },
      getCurrentDirectory: () => dir,
      getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
      fileExists: ts.sys.fileExists,
      readFile: ts.sys.readFile,
    };
    const info = {
      languageService: ts.createLanguageService(host),
      languageServiceHost: host,
      project: {
        getProjectName: () => "/filedeps-project/tsconfig.json",
        getCompilerOptions: () => compilerOptions,
        getFileNames: () => [main],
        getCurrentDirectory: () => dir,
        projectService: { logger: { info: vi.fn(), msg: vi.fn() } },
      },
      serverHost: {},
      config: {},
    } as unknown as ts.server.PluginCreateInfo;
    init({ typescript: ts }).create(info);
    const served = () => {
      const snap = host.getScriptSnapshot(main)!;
      return snap.getText(0, snap.getLength());
    };

    expect(served()).toContain(`"hello"`);
    // A different size, so the check holds even where mtime is coarse.
    fs.writeFileSync(text, "goodbye!");
    expect(served()).toContain(`"goodbye!"`);
  });
});
