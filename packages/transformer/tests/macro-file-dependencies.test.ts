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
import { PRELUDE_SOURCE } from "./prelude-macros.js";

const INCLUDE = `import { includeStr } from "@typesugar/macros";\n`;
/** For the language service's text, which has the call of `includeStr`. */
const TEXT_OF = `import { textOf } from "./prelude";\n`;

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

  it("re-expands when a binary file read by includeBytes changes", () => {
    // Bytes that aren't valid UTF-8: decoded as text, both versions would be
    // the same replacement characters.
    const bin = path.join(dir, "x.bin");
    fs.writeFileSync(bin, Buffer.from([0x89, 0x80, 0x01]));
    const main = write(
      "main.ts",
      `import { includeBytes } from "@typesugar/macros";\nexport const b = includeBytes("./x.bin");\n`
    );
    const p = pipeline(main);
    expect(p.transform(main).code).toMatch(/137,\s*128,\s*1/);
    fs.writeFileSync(bin, Buffer.from([0x89, 0x81, 0x01]));
    expect(p.transform(main).code).toMatch(/137,\s*129,\s*1/);
  });

  it("an empty read file and a missing one are told apart", () => {
    const empty = write("empty.txt", "");
    const main = write("main.ts", `${INCLUDE}export const e = includeStr("./empty.txt");\n`);
    const p = pipeline(main);
    const r1 = p.transform(main);
    expect(r1.diagnostics.some((d) => d.severity === "error")).toBe(false);
    fs.rmSync(empty);
    const r2 = p.transform(main);
    expect(r2.diagnostics.some((d) => d.severity === "error")).toBe(true);
  });

  it("re-expands when the read file is saved while its reader is transformed", () => {
    const text = write("greeting.txt", "hello");
    const main = write("main.ts", `${INCLUDE}export const g = includeStr("./greeting.txt");\n`);
    const p = pipeline(main);
    const internals = p as unknown as { runMacroTransformer(...args: unknown[]): unknown };
    const run = internals.runMacroTransformer.bind(p);
    vi.spyOn(internals, "runMacroTransformer").mockImplementationOnce((...args) => {
      const result = run(...args);
      fs.writeFileSync(text, "goodbye");
      return result;
    });
    expect(p.transform(main).code).toContain(`"hello"`);
    expect(p.transform(main).code).toContain(`"goodbye"`);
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

describe("an instance found in another file is a dependency (PEP-073)", () => {
  const BY = (tag: string, name: string): string => `import type { Eq } from "@typesugar/std";
${tag}export const ${name}: Eq<string> = { equals: () => true, notEquals: () => false };
`;
  const GENERIC = (body: string): string => `import type { Eq } from "@typesugar/std";
export interface Box<T> { value: T }
/** @impl */ export function eqBox<A>(E: Eq<A>): Eq<Box<A>> { return ${body}; }
`;
  const MAIN = `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import type { Label } from "./label.js";
import "./by.js";
/** @derive(Eq) */ export interface Order { labels: Set<Label> }
export const asked = summon<Eq<Set<Label>>>();
`;

  it.each([
    ["in memory", false],
    ["on disk", true],
  ])("with the cache %s", (_, isOnDisk) => {
    const cache = isOnDisk ? path.join(dir, ".cache") : false;
    write("label.ts", "export type Label = string;\n");
    write("by.ts", BY("", "caseless"));
    const main = write("main.ts", MAIN);
    let p = pipeline(main, cache);
    const code = (): string => {
      if (isOnDisk) {
        p.cleanup();
        p = pipeline(main, cache);
      }
      return p.transform(main).code;
    };
    expect(code()).toContain("eqSet(eqString)");
    write("by.ts", BY("/** @impl */ ", "caseless"));
    expect(code()).toContain("eqSet(caseless)");
    // `main.ts` doesn't name this one: it comes with the type of the field.
    write("box.ts", GENERIC("null!"));
    write("label.ts", 'import type { Box } from "./box.js";\nexport type Label = Box<number>;\n');
    write("by.ts", 'export * from "./box.js";\n');
    expect(code()).toContain("eqSet(eqBox(eqNumber))");
    write("box.ts", GENERIC("null!").replace("/** @impl */ ", ""));
    expect(code()).not.toContain("eqBox");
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

/**
 * Set up the language-service plugin over `main`, with tsserver's behaviour
 * where it matters: the project version only changes when tsserver bumps it,
 * which saving a file outside the program doesn't do. Returns the program's
 * text for `main`, the watched files and the project's `markAsDirty` mock.
 */
function lsServing(main: string) {
  write("prelude.ts", PRELUDE_SOURCE);
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => compilerOptions,
    getScriptFileNames: () => [main],
    getProjectVersion: () => "1",
    // tsserver gives an untracked file a version that never changes;
    // the plugin must not rely on it for a file a macro read.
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
  const watched = new Map<string, () => void>();
  const markAsDirty = vi.fn();
  const inner = ts.createLanguageService(host);
  const info = {
    languageService: inner,
    languageServiceHost: host,
    project: {
      getProjectName: () => "/filedeps-project/tsconfig.json",
      getCompilerOptions: () => compilerOptions,
      getFileNames: () => [main],
      getCurrentDirectory: () => dir,
      markAsDirty,
      projectService: { logger: { info: vi.fn(), msg: vi.fn() } },
    },
    serverHost: {
      watchFile: (file: string, callback: () => void) => {
        watched.set(file, callback);
        return { close: () => watched.delete(file) };
      },
    },
    config: {},
  } as unknown as ts.server.PluginCreateInfo;
  const ls = init({ typescript: ts }).create(info);
  return {
    ls,
    /** The service the plugin wraps. */
    inner,
    // What the editor's checker sees, not the plugin's snapshot.
    programText: () => ls.getProgram()!.getSourceFile(main)!.text,
    watched,
    markAsDirty,
  };
}

describe("language service: a file read by a macro is a dependency", () => {
  it("served text follows a saved edit to the read file", () => {
    const text = write("greeting.txt", "hello");
    const main = write("main.ts", `${TEXT_OF}export const g = textOf("./greeting.txt");\n`);
    const { programText } = lsServing(main);
    expect(programText()).toContain(`"hello"`);
    // A different size, so the check holds even where mtime is coarse.
    fs.writeFileSync(text, "goodbye!");
    expect(programText()).toContain(`"goodbye!"`);
  });

  it("an answer given while the read file is saved has the positions of its own text", () => {
    const text = write("greeting.txt", "hello");
    const source = `${TEXT_OF}export const g = textOf("./greeting.txt"), after = 1;\n`;
    const main = write("main.ts", source);
    const { ls, inner } = lsServing(main);
    const start = source.indexOf("after");
    const answer = inner.getQuickInfoAtPosition.bind(inner);
    inner.getQuickInfoAtPosition = (...args) => {
      const info = answer(...args);
      fs.writeFileSync(text, "a much longer greeting than before");
      return info;
    };
    expect(ls.getQuickInfoAtPosition(main, start)?.textSpan).toEqual({ start, length: 5 });
  });

  it("watches the read file and marks the project dirty when it changes", () => {
    const text = write("greeting.txt", "hello");
    const main = write("main.ts", `${TEXT_OF}export const g = textOf("./greeting.txt");\n`);
    const { programText, watched, markAsDirty } = lsServing(main);
    programText();
    expect([...watched.keys()]).toEqual([text]);
    markAsDirty.mockClear();
    watched.get(text)!();
    expect(markAsDirty).toHaveBeenCalledTimes(1);
  });

  it("stops watching a file the macro no longer reads", () => {
    const a = write("a.txt", "a");
    const b = write("b.txt", "b");
    const main = write("main.ts", `${TEXT_OF}export const g = textOf("./a.txt");\n`);
    const { programText, watched } = lsServing(main);
    programText();
    expect([...watched.keys()]).toEqual([a]);
    fs.writeFileSync(main, `${TEXT_OF}export const g = textOf("./b.txt");\n// moved\n`);
    // The host's script version is constant, so make the change visible the
    // way a read-file save does: edit a, which main read last time.
    fs.writeFileSync(a, "a, changed");
    expect(programText()).toContain(`"b"`);
    expect([...watched.keys()]).toEqual([b]);
  });

  it("a .js file that a macro reads is checked on disk, not by script version", () => {
    // Outside the program, so tsserver's script version for it never changes.
    const js = write("snippet.js", "one()");
    const main = write("main.ts", `${TEXT_OF}export const s = textOf("./snippet.js");\n`);
    const { programText } = lsServing(main);
    expect(programText()).toContain(`"one()"`);
    fs.writeFileSync(js, "two(2)");
    expect(programText()).toContain(`"two(2)"`);
  });
});
