/**
 * Editor features the tsserver plugin provides now that it is the single
 * editor engine (PEP-060 D5): the custom tsserver requests behind the
 * VS Code expansion views, macro-expansion inlay hints, the trusted
 * `comptimeInEditor` opt-in, loading at most once per project, and macro
 * refactors that actually do something.
 */

import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import init, { EXPAND_MACRO_REQUEST, SHOW_TRANSFORMED_REQUEST } from "../src/language-service.js";
import { initHasher } from "../src/cache.js";
import { TransformationPipeline, type TransformResult } from "../src/pipeline.js";
import "@typesugar/macros";

const VDIR = path.resolve(__dirname, "__virtual_editor__");

type Handler = (request: ts.server.protocol.Request) => ts.server.HandlerResponse;

function fakeSession() {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    addProtocolHandler: vi.fn((command: string, handler: Handler) => {
      if (handlers.has(command)) {
        throw new Error(`Protocol handler already exists for command "${command}"`);
      }
      handlers.set(command, handler);
    }),
  };
}

interface ProjectOptions {
  config?: Record<string, unknown>;
  tsconfigPlugins?: unknown[];
  session?: ReturnType<typeof fakeSession>;
  dir?: string;
  projectName?: string;
  /** Those of the program TypeScript has made so far: all of `files` by default. */
  loaded?: string[];
}

function createProject(files: Map<string, string>, opts: ProjectOptions = {}) {
  const dir = opts.dir ?? VDIR;
  const versions = new Map<string, number>();
  const settings = (): ts.CompilerOptions => ({
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    ...(opts.tsconfigPlugins ? { plugins: opts.tsconfigPlugins as ts.PluginImport[] } : {}),
  });
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: settings,
    getScriptFileNames: () => Array.from(files.keys()).filter((f) => !f.includes("node_modules")),
    getScriptVersion: (f) => String(versions.get(f) ?? 1),
    getScriptSnapshot: (f) => {
      const c = files.get(f) ?? ts.sys.readFile(f);
      return c === undefined ? undefined : ts.ScriptSnapshot.fromString(c);
    },
    getCurrentDirectory: () => dir,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => files.has(f) || ts.sys.fileExists(f),
    readFile: (f) => files.get(f) ?? ts.sys.readFile(f),
  };
  const logger = { info: vi.fn(), msg: vi.fn() };
  const project = {
    getProjectName: () => opts.projectName ?? "/editor-project/tsconfig.json",
    getCompilerOptions: settings,
    getFileNames: () => opts.loaded ?? Array.from(files.keys()),
    getCurrentDirectory: () => dir,
    projectService: { logger },
    markAsDirty: vi.fn(),
  };
  const info = {
    languageService: ts.createLanguageService(host),
    languageServiceHost: host,
    project,
    serverHost: {},
    config: opts.config ?? {},
    session: opts.session,
  } as unknown as ts.server.PluginCreateInfo;
  const pluginModule = init({ typescript: ts });
  const proxy = pluginModule.create(info);
  const served = (f: string) => {
    const snap = host.getScriptSnapshot(f)!;
    return snap.getText(0, snap.getLength());
  };
  const edit = (f: string, text: string) => {
    files.set(f, text);
    versions.set(f, (versions.get(f) ?? 1) + 1);
  };
  return { files, proxy, host, info, served, edit, logger, project, pluginModule };
}

function request(handler: Handler, args: Record<string, unknown>) {
  return handler({ seq: 1, type: "request", command: "x", arguments: args });
}

const FIELD_NAMES_SRC =
  `import { fieldNames } from "@typesugar/macros";\n` +
  `interface User { id: number }\n` +
  `export const f = fieldNames<User>();\n`;

afterEach(() => {
  delete process.env.TYPESUGAR_COMPTIME_IN_EDITOR;
});

describe("the editor's TypeScript", () => {
  it.each(["5.9.3", "7.1.2"])("stops with a message on %s", (version) => {
    const editor = { ...ts, version, versionMajorMinor: version.slice(0, 3) } as typeof ts;
    expect(() => init({ typescript: editor })).toThrow(
      `The editor runs TypeScript ${version}, and typesugar needs TypeScript 6 there: ` +
        "npm install --save-dev typescript@6"
    );
  });
});

describe("the files of a project that is being opened", () => {
  it("are all in the first program, not added one by one", () => {
    const names = ["a", "b", "c"].map((name) => path.join(VDIR, `ed-open-${name}.ts`));
    const files = new Map(names.map((name) => [name, FIELD_NAMES_SRC]));
    const added = vi.spyOn(TransformationPipeline.prototype, "addRootFile");
    // As tsserver answers until it has made a program.
    const { proxy } = createProject(files, { loaded: ["/editor-project/tsconfig.json"] });
    for (const name of names) proxy.getSemanticDiagnostics(name);
    expect(added).not.toHaveBeenCalled();
    added.mockRestore();
  });
});

describe("a file changed while the project is open", () => {
  const at = (name: string) => path.join(VDIR, name);
  const main = at("ed-uses-global.ts");
  /** A project whose `main` uses a global `Later`, and its expanded text now. */
  const setup = (imports = "") => {
    const files = new Map([
      [
        main,
        `import { fieldNames } from "@typesugar/macros";\n${imports}export const f = fieldNames<Later>();\n`,
      ],
    ]);
    const session = fakeSession();
    const { proxy, edit } = createProject(files, { session });
    const transformed = () => {
      proxy.getSemanticDiagnostics(main);
      const { response } = request(session.handlers.get(SHOW_TRANSFORMED_REQUEST)!, { file: main });
      return (response as { transformed: string }).transformed;
    };
    return { files, edit, transformed };
  };

  it("changes, when created, renamed or deleted, what a file that doesn't import it expands to", () => {
    const { files, transformed } = setup();
    const without = transformed();
    expect(without).not.toContain(`["id"]`);
    files.set(at("later.d.ts"), "interface Later { id: number }\n");
    expect(transformed()).toContain(`["id"]`);
    files.delete(at("later.d.ts"));
    files.set(at("renamed.d.ts"), "interface Later { key: number }\n");
    expect(transformed()).toContain(`["key"]`);
    files.delete(at("renamed.d.ts"));
    expect(transformed()).toBe(without);
  });

  it.each([
    ["an empty file", ""],
    ["a module", "export {};\n"],
  ])("makes a global count from when %s declares it until it stops", (_, text) => {
    const later = at("becomes-global.ts");
    const { edit, transformed } = setup();
    edit(later, text);
    const without = transformed();
    edit(later, "interface Later { id: number }\n");
    expect(transformed()).toContain(`["id"]`);
    edit(later, text);
    expect(transformed()).toBe(without);
  });

  it("gives the types of a package that an installed one imports, once it is there", () => {
    const { files, transformed } = setup(`import type { Later } from "through";\n`);
    const put = (pkg: string, text: string) => {
      files.set(at(`node_modules/${pkg}/package.json`), `{ "name": "${pkg}", "types": "i.d.ts" }`);
      files.set(at(`node_modules/${pkg}/i.d.ts`), text);
    };
    put("through", `export * from "deep";\n`);
    const without = transformed();
    expect(transformed()).toBe(without);
    put("deep", "export interface Later { id: number }\n");
    expect(transformed()).toContain(`["id"]`);
  });
});

describe("the work for one change in an open project", () => {
  const at = (name: string) => path.join(VDIR, name);
  const macro = `import { fieldNames } from "@typesugar/macros";\n`;
  const users = ["a", "b", "c"].map((name) => at(`ed-work-${name}.ts`));
  const user = `${macro}import type { Shared } from "./ed-work-shared";
export const f = fieldNames<Shared>();
export const g = fieldNames<Global>();
`;
  const setup = () => {
    const project = createProject(
      new Map([
        ...users.map((name) => [name, user] as const),
        [at("ed-work-shared.ts"), "export interface Shared { id: number }\n"],
        [at("ed-work-global.d.ts"), "interface Global { id: number }\n"],
      ])
    );
    const programs = new Set<ts.Program>();
    const results = new Set<TransformResult>();
    const { transform } = TransformationPipeline.prototype;
    const asked = vi.spyOn(TransformationPipeline.prototype, "transform");
    asked.mockImplementation(function (this: TransformationPipeline, fileName) {
      const result = transform.call(this, fileName);
      if (users.includes(fileName)) results.add(result);
      programs.add(this.getProgram());
      return result;
    });
    onTestFinished(() => asked.mockRestore());
    /** The programs made and the files expanded for what `change` does. */
    const workOf = (change: () => void) => {
      const before = [new Set(programs), new Set(results)] as const;
      change();
      for (const name of users) project.proxy.getSemanticDiagnostics(name);
      return {
        programs: [...programs].filter((program) => !before[0].has(program)).length,
        expanded: [...results].filter((result) => !before[1].has(result)).length,
      };
    };
    return { ...project, workOf, asked };
  };

  it("is one program, and only files that can rest on it are expanded again", async () => {
    const { workOf, edit } = setup();
    expect(workOf(() => {})).toEqual({ programs: 1, expanded: 3 });
    // The faster hash is there by now, and mustn't make every file look changed.
    await initHasher();
    const write = (name: string, text: string) => workOf(() => edit(at(name), text));
    const none = { programs: 1, expanded: 0 };
    const all = { programs: 1, expanded: 3 };
    expect(write("ed-work-new.ts", "export const n = 1;\n")).toEqual(none);
    expect(write("ed-work-empty.ts", "")).toEqual(none);
    expect(write("ed-work-shared.ts", "export interface Shared { key: number }\n")).toEqual(all);
    expect(write("ed-work-global.d.ts", "interface Global { key: number }\n")).toEqual(all);
    expect(write("ed-work-more.d.ts", "interface More {}\n")).toEqual(all);
  });

  it("asks for no file but the edited one, though a package imports one that isn't there", () => {
    const { proxy, edit, asked, files } = setup();
    files.set(at("node_modules/through/package.json"), `{ "name": "through", "types": "i.d.ts" }`);
    files.set(at("node_modules/through/i.d.ts"), `export * from "deep";\n`);
    const [first] = users;
    const text = `${user}export * from "through";\n`;
    /** As tsserver does: it brings the program up to date, then asks for each open file. */
    const type = (added: string) => {
      edit(first, `${text}${added}\n`);
      proxy.getProgram();
      for (const name of users) proxy.getSemanticDiagnostics(name);
    };
    type("");
    for (const added of ["// a", "// ab", `import "a";`]) {
      asked.mockClear();
      type(added);
      expect(new Set(asked.mock.calls.map(([name]) => name))).toEqual(new Set([first]));
    }
  });
});

describe("custom tsserver requests for the VS Code expansion views", () => {
  it(`${SHOW_TRANSFORMED_REQUEST} returns the original and transformed text of a project file`, () => {
    const main = path.join(VDIR, "ed-show.ts");
    const session = fakeSession();
    createProject(new Map([[main, FIELD_NAMES_SRC]]), { session });

    const handler = session.handlers.get(SHOW_TRANSFORMED_REQUEST)!;
    expect(handler).toBeDefined();
    const res = request(handler, { file: main });
    expect(res.responseRequired).toBe(true);
    const body = res.response as { original: string; transformed: string; changed: boolean };
    expect(body.changed).toBe(true);
    expect(body.original).toBe(FIELD_NAMES_SRC);
    expect(body.transformed).toContain(`["id"]`);
  });

  it(`${EXPAND_MACRO_REQUEST} returns the expansion at an offset inside the macro call`, () => {
    const main = path.join(VDIR, "ed-expand.ts");
    const session = fakeSession();
    createProject(new Map([[main, FIELD_NAMES_SRC]]), { session });

    const offset = FIELD_NAMES_SRC.indexOf("fieldNames<User>") + 3;
    const res = request(session.handlers.get(EXPAND_MACRO_REQUEST)!, {
      file: main,
      position: offset,
    });
    const body = res.response as { macroName: string; expandedText: string } | null;
    expect(body).not.toBeNull();
    expect(body!.macroName).toBe("fieldNames");
    expect(body!.expandedText).toContain(`"id"`);
  });

  it(`${EXPAND_MACRO_REQUEST} returns null away from any macro`, () => {
    const main = path.join(VDIR, "ed-expand-none.ts");
    const session = fakeSession();
    const src = `export const plain = 1;\n` + " ".repeat(400) + `\nexport const other = 2;\n`;
    createProject(new Map([[main, src]]), { session });
    const res = request(session.handlers.get(EXPAND_MACRO_REQUEST)!, {
      file: main,
      position: src.indexOf("other"),
    });
    expect(res.response ?? null).toBeNull();
  });

  it("registers each handler once per session and routes a request to the project that has the file", () => {
    const session = fakeSession();
    const a = path.join(VDIR, "proj-a", "a.ts");
    const b = path.join(VDIR, "proj-b", "b.ts");
    createProject(new Map([[a, `export const a = 1;\n`]]), {
      session,
      projectName: "/proj-a/tsconfig.json",
    });
    createProject(new Map([[b, FIELD_NAMES_SRC]]), {
      session,
      projectName: "/proj-b/tsconfig.json",
    });

    expect(session.addProtocolHandler).toHaveBeenCalledTimes(2); // one per command, not per project
    const res = request(session.handlers.get(SHOW_TRANSFORMED_REQUEST)!, { file: b });
    expect((res.response as { transformed: string }).transformed).toContain(`["id"]`);
  });

  it("answers null (not an error) for a file no typesugar project has", () => {
    const session = fakeSession();
    createProject(new Map([[path.join(VDIR, "x.ts"), `export const x = 1;\n`]]), { session });
    const res = request(session.handlers.get(SHOW_TRANSFORMED_REQUEST)!, {
      file: path.join(VDIR, "not-in-any-project.ts"),
    });
    expect(res.responseRequired).toBe(true);
    expect(res.response ?? null).toBeNull();
  });
});

describe("loaded twice on one project (tsconfig plugin + the VS Code extension's global plugin)", () => {
  it("the second load is a no-op instead of transforming already-transformed code", () => {
    const main = path.join(VDIR, "ed-twice.ts");
    const files = new Map([[main, FIELD_NAMES_SRC]]);
    const first = createProject(files);
    const second = {
      ...first.info,
      languageService: first.proxy,
    } as unknown as ts.server.PluginCreateInfo;
    const proxy2 = init({ typescript: ts }).create(second);
    expect(proxy2).toBe(first.proxy);
    const hints = first.proxy.provideInlayHints(main, { start: 0, length: 200 }, {});
    expect(hints.map((hint) => hint.text)).toEqual([`= ["id"]`]);
  });
});

describe("macro-expansion inlay hints", () => {
  it("shows the expansion after an expression-macro call", () => {
    const main = path.join(VDIR, "ed-hints.ts");
    const { proxy, served } = createProject(new Map([[main, FIELD_NAMES_SRC]]));
    served(main);
    const hints = proxy.provideInlayHints(
      main,
      { start: 0, length: FIELD_NAMES_SRC.length },
      undefined
    );
    const callEnd = FIELD_NAMES_SRC.indexOf("fieldNames<User>()") + "fieldNames<User>()".length;
    const hint = hints.find((h) => h.position === callEnd);
    expect(hint).toBeDefined();
    expect(hint!.text).toContain(`"id"`);
    expect(hint!.text.startsWith("= ")).toBe(true);
  });

  it("adds no hint outside the requested span", () => {
    const main = path.join(VDIR, "ed-hints-span.ts");
    const { proxy, served } = createProject(new Map([[main, FIELD_NAMES_SRC]]));
    served(main);
    const hints = proxy.provideInlayHints(main, { start: 0, length: 10 }, undefined);
    expect(hints.some((h) => h.text.includes(`"id"`))).toBe(false);
  });
});

describe("comptimeInEditor comes only from the editor, never from the repository's tsconfig", () => {
  const SRC = `import { comptime } from "@typesugar/macros";\nexport const a = comptime(() => 40 + 2);\n`;

  type Project = ReturnType<typeof createProject>;
  /** The values that the editor shows after the calls. */
  const values = ({ proxy }: Project, main: string) =>
    proxy.provideInlayHints(main, { start: 0, length: SRC.length }, {}).map((hint) => hint.text);

  it("is honoured when the editor supplied it (plugin config not present in tsconfig)", () => {
    const main = path.join(VDIR, "ed-ct-editor.ts");
    const project = createProject(new Map([[main, SRC]]), {
      config: { name: "@typesugar/ts-plugin", comptimeInEditor: true },
    });
    expect(values(project, main)).toEqual(["= 42"]);
  });

  it("is ignored when the repository's own tsconfig plugin entry sets it", () => {
    const main = path.join(VDIR, "ed-ct-tsconfig.ts");
    const entry = { name: "@typesugar/transformer/language-service", comptimeInEditor: true };
    const project = createProject(new Map([[main, SRC]]), {
      config: entry,
      tsconfigPlugins: [entry],
    });
    expect(values(project, main)).toEqual([]);
  });

  it("follows onConfigurationChanged (the editor toggling the setting) at runtime", () => {
    const main = path.join(VDIR, "ed-ct-runtime.ts");
    const all = createProject(new Map([[main, SRC]]));
    const { pluginModule, project } = all;
    expect(values(all, main)).toEqual([]);
    project.markAsDirty.mockClear();
    pluginModule.onConfigurationChanged!({ comptimeInEditor: true });
    expect(project.markAsDirty).toHaveBeenCalled();
    expect(values(all, main)).toEqual(["= 42"]);
    pluginModule.onConfigurationChanged!({ comptimeInEditor: false });
    expect(values(all, main)).toEqual([]);
  });
});

describe("macro refactors", () => {
  it("offers only actions that produce an edit (no do-nothing 'Expand …')", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-ls-refactor-"));
    try {
      fs.writeFileSync(
        path.join(dir, "typesugar.manifest.json"),
        JSON.stringify({ version: 1, macros: { expression: { fieldNames: {}, comptime: {} } } })
      );
      const main = path.join(dir, "main.ts");
      const { proxy } = createProject(new Map([[main, FIELD_NAMES_SRC]]), { dir });
      const pos = FIELD_NAMES_SRC.indexOf("fieldNames<User>") + 2;
      const refactors = proxy.getApplicableRefactors(main, pos, undefined);
      const ours = refactors.find((r) => r.name === "typesugar-macro");
      for (const action of ours?.actions ?? []) {
        const edits = proxy.getEditsForRefactor(
          main,
          ts.getDefaultFormatCodeSettings(),
          pos,
          "typesugar-macro",
          action.name,
          undefined
        );
        expect(edits?.edits.length ?? 0, action.description).toBeGreaterThan(0);
      }
      expect((ours?.actions ?? []).some((a) => a.description.startsWith("Expand"))).toBe(false);

      // ...while "Wrap in comptime(...)" on a selection still works, edit and all.
      const sel = { pos: FIELD_NAMES_SRC.indexOf("fieldNames<User>()"), end: 0 };
      sel.end = sel.pos + "fieldNames<User>()".length;
      const wrap = proxy
        .getApplicableRefactors(main, sel, undefined)
        .find((r) => r.name === "typesugar-macro")
        ?.actions.find((a) => a.description === "Wrap in comptime(...)");
      expect(wrap).toBeDefined();
      const wrapEdits = proxy.getEditsForRefactor(
        main,
        ts.getDefaultFormatCodeSettings(),
        sel,
        "typesugar-macro",
        wrap!.name,
        undefined
      );
      expect(wrapEdits!.edits[0].textChanges[0].newText).toBe("comptime(() => fieldNames<User>())");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("quick fixes from the data typesugar fix uses", () => {
  /** The file after the first typesugar fix for `code` at `at`. */
  function quickFix(src: string, code: number, at: string): string | undefined {
    const main = path.join(VDIR, "ed-fix.ts");
    const { proxy } = createProject(new Map([[main, src]]));
    proxy.getSemanticDiagnostics(main);
    const start = src.indexOf(at);
    const fixes = proxy.getCodeFixesAtPosition(main, start, start + at.length, [code], {}, {});
    const fix = fixes.find((f) => f.fixName === "typesugar-fix");
    if (!fix) return undefined;
    expect(fix.changes.map((c) => c.fileName)).toEqual([main]);
    return [...fix.changes[0].textChanges]
      .sort((a, b) => b.span.start - a.span.start)
      .reduce(
        (text, { span, newText }) =>
          text.slice(0, span.start) + newText + text.slice(span.start + span.length),
        src
      );
  }

  it("imports the extension that a method call lacks (TS2339)", () => {
    const src =
      `import "typesugar/required";\nimport { clamp } from "@typesugar/std";\n` +
      `export const f = (n: number) => n.clamp(0, 3) + Number(n.isEven());\n`;
    expect(quickFix(src, 2339, "isEven")).toBe(src.replace("{ clamp }", "{ clamp, isEven }"));
  });

  it("declares an instance instead of summoning it (TS9009), below HKT syntax", () => {
    const src =
      `import "typesugar/required";\nimport { summon, type Eq } from "typesugar";\n` +
      `export interface Lift<F> { lift(f: F<number>): F<string> }\n` +
      `interface P { x: number }\nexport const eqP = summon<Eq<P>>();\n`;
    expect(quickFix(src, 9009, "summon<Eq<P>>()")).toBe(
      src.replace("{ summon,", "{ derived,").replace("= summon<", "= derived<")
    );
  });

  it("imports a typesugar name TypeScript can't find (TS2304)", () => {
    const src = `import { summon } from "typesugar";\nexport const e = summon<Eq<number>>();\n`;
    expect(quickFix(src, 2304, "Eq")).toBe(src.replace("{ summon }", "{ summon, type Eq }"));
  });
});

describe("information from macros (a skipped specialization, TS9602)", () => {
  const file = path.join(VDIR, "skipped.ts");
  const call = "max(1, 2, ordNumber)";
  const code = `import { ordNumber, type Ord } from "@typesugar/std";
import { fieldNames } from "@typesugar/macros";
export const names = fieldNames<{ id: number; name: string }>();
const max = <A>(a: A, b: A, O: Ord<A>): A => (O.compare(a, b) < 0 ? b : a);
export const m = ${call};
`;
  /** The category and the text of each TS9602 (not the diagnostic: printing its file runs out of memory). */
  const about = (ds: readonly ts.Diagnostic[]) =>
    ds
      .filter((d) => d.code === 9602)
      .map((d) => [d.category, code.slice(d.start!, d.start! + d.length!)]);
  const hint = [ts.DiagnosticCategory.Suggestion, call];

  it("is a suggestion at the call as written, and no warning", () => {
    const { proxy } = createProject(new Map([[file, code]]));
    expect(about(proxy.getSemanticDiagnostics(file))).toEqual([]);
    expect(about(proxy.getSuggestionDiagnostics(file))).toEqual([hint]);
  });

  it("is there whichever is asked for first, from one transform", () => {
    const { proxy, logger } = createProject(new Map([[file, code]]));
    const transforms = () =>
      logger.info.mock.calls.filter(([m]) => /\] Transformed .*skipped\.ts/.test(m)).length;
    expect(about(proxy.getSuggestionDiagnostics(file))).toEqual([hint]);
    expect(transforms()).toBe(1);
    proxy.getSemanticDiagnostics(file);
    expect(about(proxy.getSuggestionDiagnostics(file))).toEqual([hint]);
    expect(transforms()).toBe(1);
  });
});
