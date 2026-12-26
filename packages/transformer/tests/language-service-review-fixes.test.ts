/**
 * Regression tests for the 2026-10 deep-review findings against the
 * language-service plugin (findings-transformer.md #17, #20; macros-a's
 * comptime-in-editor gate).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import init from "../src/language-service.js";
import { TransformationPipeline } from "../src/pipeline.js";
import "@typesugar/macros";
import { PRELUDE_SOURCE } from "./prelude-macros.js";

const VDIR = path.resolve(__dirname, "__virtual_review__");

function createProject(files: Map<string, string>, config: Record<string, unknown> = {}) {
  const versions = new Map<string, number>();
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => ({
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
    }),
    getScriptFileNames: () => Array.from(files.keys()),
    // As in tsserver, a file that doesn't exist has none.
    getScriptVersion: (f) =>
      (files.has(f) || ts.sys.fileExists(f) ? String(versions.get(f) ?? 1) : undefined)!,
    getScriptSnapshot: (f) => {
      const c = files.get(f) ?? ts.sys.readFile(f);
      return c === undefined ? undefined : ts.ScriptSnapshot.fromString(c);
    },
    getCurrentDirectory: () => VDIR,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => files.has(f) || ts.sys.fileExists(f),
    readFile: (f) => files.get(f) ?? ts.sys.readFile(f),
  };
  const logger = { info: vi.fn(), msg: vi.fn() };
  const info = {
    languageService: ts.createLanguageService(host),
    languageServiceHost: host,
    project: {
      // NOT under packages/transformer/: the plugin skips typesugar's own infra projects.
      getProjectName: () => "/review-project/tsconfig.json",
      getCompilerOptions: () => host.getCompilationSettings(),
      getFileNames: () => Array.from(files.keys()),
      getCurrentDirectory: () => VDIR,
      projectService: { logger },
    },
    serverHost: {},
    config,
  } as unknown as ts.server.PluginCreateInfo;
  const proxy = init({ typescript: ts }).create(info);
  const edit = (f: string, content: string) => {
    files.set(f, content);
    versions.set(f, (versions.get(f) ?? 1) + 1);
  };
  const served = (f: string) => {
    const snap = host.getScriptSnapshot(f)!;
    return snap.getText(0, snap.getLength());
  };
  return { proxy, host, edit, served, logger };
}

afterEach(() => {
  delete process.env.TYPESUGAR_COMPTIME_IN_EDITOR;
});

describe("finding #17: LS re-transforms a file when a dependency changes", () => {
  it("a macro's output follows an edit to a type in another file", () => {
    const lib = path.join(VDIR, "ls-dep-lib.ts");
    const main = path.join(VDIR, "ls-dep-main.ts");
    const files = new Map([
      [lib, `export interface User { id: number }\n`],
      [path.join(VDIR, "prelude.ts"), PRELUDE_SOURCE],
      [
        main,
        `import { keys } from "./prelude";\nimport type { User } from "./ls-dep-lib";\nexport const f = keys<User>();\n`,
      ],
    ]);
    const { host, edit, served } = createProject(files);
    expect(served(main)).toContain(`["id"]`);
    const v1 = host.getScriptVersion(main);

    edit(lib, `export interface User { id: number; name: string }\n`);
    expect(served(main)).toContain(`["id", "name"]`);
    expect(host.getScriptVersion(main)).not.toBe(v1);
  });
});

describe("finding #20: LS verbose logging is opt-in", () => {
  it("does not log pipeline internals by default", () => {
    const main = path.join(VDIR, "ls-quiet.ts");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const { served } = createProject(
        new Map([
          [
            main,
            `import { comptime } from "@typesugar/macros";\nexport const a = comptime(() => 1);\n`,
          ],
        ])
      );
      served(main);
      const pipelineLogs = log.mock.calls.filter((c) =>
        String(c[0]).startsWith("[typesugar] Processing:")
      );
      expect(pipelineLogs).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });
});

describe("comptime in the editor is opt-in (TYPESUGAR_COMPTIME_IN_EDITOR)", () => {
  it("leaves comptime() unexpanded by default", () => {
    const main = path.join(VDIR, "ls-comptime-off.ts");
    const { served } = createProject(
      new Map([
        [
          main,
          `import { comptime } from "@typesugar/macros";\nexport const a = comptime(() => 40 + 2);\n`,
        ],
      ])
    );
    expect(served(main)).toContain("comptime(");
  });

  it("evaluates comptime() when the user opts in", () => {
    process.env.TYPESUGAR_COMPTIME_IN_EDITOR = "1";
    const main = path.join(VDIR, "ls-comptime-on.ts");
    const { proxy } = createProject(
      new Map([
        [
          main,
          `import { comptime } from "@typesugar/macros";\nexport const a = comptime(() => 40 + 2);\n`,
        ],
      ])
    );
    const hints = proxy.provideInlayHints(main, { start: 0, length: 200 }, {});
    expect(hints.map((hint) => hint.text)).toEqual(["= 42"]);
  });
});

describe("a project with a package that isn't approved", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ls-refused-")));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const write = (rel: string, text: string) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const MACRO = `import { fieldNames } from "@typesugar/macros";\nexport const f = fieldNames<{ id: number }>();\n`;
  const refused = (proxy: ts.LanguageService, file: string) =>
    proxy
      .getSemanticDiagnostics(file)
      .some((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n").includes("acme-dep"));

  it("tries one file after a keystroke, not all, and all once the import is gone", () => {
    write("package.json", `{ "name": "app" }`);
    write(
      "node_modules/acme-dep/package.json",
      JSON.stringify({ name: "acme-dep", types: "index.d.ts", typesugar: { macros: "./m.cjs" } })
    );
    write("node_modules/acme-dep/index.d.ts", "export {};\n");
    const names = Array.from({ length: 9 }, (_, i) => path.join(dir, `src/f${i}.ts`));
    const use = path.join(dir, "src/use.ts");
    const files = new Map([...names.map((n): [string, string] => [n, MACRO]), [use, ""]]);
    files.set(use, `import "acme-dep";\n${MACRO}`);
    const { proxy, edit, served } = createProject(files);
    const tries = vi.spyOn(
      TransformationPipeline.prototype as unknown as { runTypescriptTransformer(): unknown },
      "runTypescriptTransformer"
    );
    expect(refused(proxy, names[0])).toBe(true);
    expect(tries).toHaveBeenCalledTimes(10);

    for (const key of ["\n", "\n\n"]) {
      tries.mockClear();
      edit(names[4], MACRO + key);
      expect(names.map((n) => refused(proxy, n))).toEqual(names.map(() => true));
      expect(tries).toHaveBeenCalledTimes(1);
    }

    edit(use, MACRO);
    expect(refused(proxy, use)).toBe(false);
    expect(names.map((n) => refused(proxy, n))).toEqual(names.map(() => false));
    expect(names.map((n) => served(n) === files.get(n))).toEqual(names.map(() => false));
  });

  it("keeps a macro's messages for a file that imports a package without a package.json", () => {
    write("package.json", `{ "name": "app" }`);
    write("node_modules/bare/index.d.ts", "export declare const b: number;\n");
    const file = path.join(dir, "src/a.ts");
    const text = `import "bare";\nimport { comptime } from "@typesugar/macros";\nexport const c = comptime(() => 1);\n`;
    const { proxy } = createProject(new Map([[file, text]]));
    // comptime doesn't run in the editor, which it warns about.
    const errors = () =>
      proxy
        .getSemanticDiagnostics(file)
        .filter((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n").includes("comptime"));
    expect([errors().length, errors().length, errors().length]).toEqual([1, 1, 1]);
  });
});
