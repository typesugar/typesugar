/**
 * activate() of the VS Code extension: UI on top of the tsserver plugin, the
 * single editor engine for 1.0 (PEP-060 D5). No language server is started;
 * the expansion views ask the plugin through `typescript.tsserverRequest`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { createMockTextDocument, Position, Selection, workspace } from "./mocks/vscode-mock";

type Callback = (...args: unknown[]) => unknown;

function makeContext(): any {
  return { subscriptions: [] as unknown[] };
}

let registered: Map<string, Callback>;
let executed: unknown[][];
let tsserverReply: (command: string, args: any) => unknown;
let configurePlugin: ReturnType<typeof vi.fn>;
let updates: unknown[][];

beforeEach(() => {
  registered = new Map();
  executed = [];
  updates = [];
  tsserverReply = () => undefined;
  configurePlugin = vi.fn();

  vi.spyOn(vscode.commands, "registerCommand").mockImplementation(((id: string, cb: Callback) => {
    registered.set(id, cb);
    return { dispose() {} };
  }) as any);
  vi.spyOn(vscode.commands, "executeCommand").mockImplementation((async (
    id: string,
    ...args: any[]
  ) => {
    executed.push([id, ...args]);
    if (id === "typescript.tsserverRequest") return tsserverReply(args[0], args[1]);
    return undefined;
  }) as any);
  vi.spyOn(vscode.extensions, "getExtension").mockImplementation(((id: string) =>
    id === "vscode.typescript-language-features"
      ? {
          isActive: true,
          exports: { getAPI: (v: number) => (v === 0 ? { configurePlugin } : undefined) },
          activate: async () => ({ getAPI: () => ({ configurePlugin }) }),
        }
      : undefined) as any);
  vi.spyOn(vscode.workspace, "getConfiguration").mockImplementation(
    () =>
      ({
        get: (key: string) => (key === "comptimeInEditor" ? comptimeSetting : undefined),
        has: () => false,
        inspect: () => undefined,
        update: (...args: unknown[]) => {
          updates.push(args);
          return Promise.resolve();
        },
      }) as any
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  comptimeSetting = undefined;
  (workspace as any)._setTrusted(true);
});

let comptimeSetting: boolean | undefined;

function withActiveEditor(content: string, file: string, offset: number) {
  const doc = createMockTextDocument(content, file);
  const pos = new Position(0, offset);
  const editor = { document: doc, selection: new Selection(pos, pos) };
  vi.spyOn(vscode.window, "activeTextEditor", "get").mockReturnValue(editor as any);
  return doc;
}

describe("extension activate()", () => {
  it("does not start a language server or depend on one", async () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf-8"));
    expect(Object.keys(pkg.dependencies ?? {})).not.toContain("vscode-languageclient");
    const src = fs.readFileSync(path.join(__dirname, "..", "src", "extension.ts"), "utf-8");
    expect(src).not.toMatch(/vscode-languageclient|LanguageClient/);
  });

  // deep-review tooling #6: the extension used to write
  // `typescript.validate.enable: false` into workspace settings.
  it("does not modify the user's TypeScript settings", async () => {
    const { activate } = await import("../src/extension.js");
    await activate(makeContext());
    expect(updates).toEqual([]);
  });

  it("registers the expansion commands", async () => {
    const { activate } = await import("../src/extension.js");
    await activate(makeContext());
    expect([...registered.keys()].sort()).toEqual([
      "typesugar.expandMacro",
      "typesugar.showTransformed",
    ]);
  });

  it("Expand Macro asks the tsserver plugin for the expansion at the cursor and shows it", async () => {
    const { activate, EXPAND_MACRO_REQUEST } = await import("../src/extension.js");
    await activate(makeContext());
    const src = `const f = fieldNames<User>();\n`;
    withActiveEditor(src, "/proj/src/a.ts", 12);
    tsserverReply = (command) =>
      command === EXPAND_MACRO_REQUEST
        ? {
            type: "response",
            success: true,
            body: { macroName: "fieldNames", expandedText: `["id"]` },
          }
        : undefined;
    const opened = vi.spyOn(vscode.workspace, "openTextDocument");
    const shown = vi.spyOn(vscode.window, "showTextDocument");

    await registered.get("typesugar.expandMacro")!();

    const req = executed.find((e) => e[0] === "typescript.tsserverRequest")!;
    expect(req[1]).toBe("_typesugar.expandMacro");
    expect(req[2]).toEqual({ file: "/proj/src/a.ts", position: 12 });
    expect(String(opened.mock.calls[0][0])).toMatch(/^typesugar-expansion:/);
    expect(shown).toHaveBeenCalled();
  });

  it("Show Transformed opens a diff of the plugin's transformed text", async () => {
    const { activate, SHOW_TRANSFORMED_REQUEST } = await import("../src/extension.js");
    await activate(makeContext());
    withActiveEditor(`const f = fieldNames<User>();\n`, "/proj/src/c.ts", 0);
    tsserverReply = (command) =>
      command === SHOW_TRANSFORMED_REQUEST
        ? {
            type: "response",
            success: true,
            body: { original: "a", transformed: "b", changed: true },
          }
        : undefined;
    await registered.get("typesugar.showTransformed")!();
    expect(executed.find((e) => e[0] === "typescript.tsserverRequest")![2]).toEqual({
      file: "/proj/src/c.ts",
    });
    const diff = executed.find((e) => e[0] === "vscode.diff");
    expect(diff).toBeDefined();
    expect(String(diff![2])).toMatch(/^typesugar-transformed:/);
  });

  it("the request names match the ones the tsserver plugin registers", async () => {
    const { EXPAND_MACRO_REQUEST, SHOW_TRANSFORMED_REQUEST } = await import("../src/extension.js");
    const pluginSrc = fs.readFileSync(
      path.join(__dirname, "..", "..", "transformer", "src", "language-service.ts"),
      "utf-8"
    );
    expect(pluginSrc).toContain(`export const EXPAND_MACRO_REQUEST = "${EXPAND_MACRO_REQUEST}"`);
    expect(pluginSrc).toContain(
      `export const SHOW_TRANSFORMED_REQUEST = "${SHOW_TRANSFORMED_REQUEST}"`
    );
  });

  describe("expansion views", () => {
    type Provider = { provideTextDocumentContent(uri: vscode.Uri): string };

    /** Activate, and return a function that runs a command and gives the view it opened. */
    async function views() {
      const providers = new Map<string, Provider>();
      vi.spyOn(vscode.workspace, "registerTextDocumentContentProvider").mockImplementation(((
        scheme: string,
        provider: Provider
      ) => {
        providers.set(scheme, provider);
        return { dispose() {} };
      }) as any);
      const opened = vi.spyOn(vscode.workspace, "openTextDocument");
      const { activate } = await import("../src/extension.js");
      await activate(makeContext());

      const text = (uri: vscode.Uri) => providers.get(uri.scheme)!.provideTextDocumentContent(uri);
      const transformed = async (file: string, code: string) => {
        withActiveEditor("", file, 0);
        tsserverReply = () => ({ body: { original: "", transformed: code, changed: true } });
        await registered.get("typesugar.showTransformed")!();
        return executed.filter((e) => e[0] === "vscode.diff").at(-1)![2] as vscode.Uri;
      };
      const expanded = async (file: string, macroName: string, expandedText: string) => {
        withActiveEditor("", file, 0);
        tsserverReply = () => ({ body: { macroName, expandedText } });
        await registered.get("typesugar.expandMacro")!();
        return opened.mock.calls.at(-1)![0] as unknown as vscode.Uri;
      };
      return { text, transformed, expanded };
    }

    it("keep their own text when another view opens", async () => {
      const { text, transformed, expanded } = await views();
      const a = await transformed("/p/a.ts", "A");
      const b = await transformed("/p/b.ts", "B");
      const one = await expanded("/p/a.ts", "one", "ONE");
      const two = await expanded("/p/a.ts", "two", "TWO");
      expect([a, b, one, two].map(text)).toEqual(["A", "B", "ONE", "TWO"]);
    });

    it("say so when the text is gone", async () => {
      const { text, transformed } = await views();
      const first = await transformed("/p/a.ts", "A");
      for (let i = 0; i < 50; i++) await transformed("/p/b.ts", "B");
      expect(text(first)).toMatch(/no longer available/);
    });

    it("are named after the file, so VS Code picks its language", async () => {
      const { transformed, expanded } = await views();
      expect((await transformed("/p/View.tsx", "")).path).toMatch(/\/View\.tsx$/);
      expect((await transformed("/p/a#b.ts", "")).path).toMatch(/\/a#b\.ts$/);
      expect((await expanded("/p/View.tsx", "html", "")).path).toMatch(/\/html\.tsx$/);
      expect((await expanded("/p/a.ts", "let:", "")).path).toMatch(/\/let\.ts$/);
    });
  });

  describe("when the plugin gives no answer", () => {
    async function messages(
      reply: (command: string) => unknown,
      command = "typesugar.expandMacro"
    ) {
      const { activate } = await import("../src/extension.js");
      await activate(makeContext());
      withActiveEditor("", "/p/a.ts", 0);
      tsserverReply = reply;
      const info = vi.spyOn(vscode.window, "showInformationMessage");
      const error = vi.spyOn(vscode.window, "showErrorMessage");
      await registered.get(command)!();
      return { info: info.mock.calls.map(String), error: error.mock.calls.map(String) };
    }

    it.each(["typesugar.expandMacro", "typesugar.showTransformed"])(
      "%s says typesugar is off when tsserver doesn't know the request",
      async (command) => {
        const { info, error } = await messages(() => {
          // The shape of VS Code's TypeScriptServerError for this response.
          throw Object.assign(new Error("<semantic> TypeScript Server Error (6.0.3)"), {
            serverErrorText: "Unrecognized JSON command: _typesugar.expandMacro",
          });
        }, command);
        expect(info).toEqual([expect.stringMatching(/isn't active for this file/)]);
        expect(error).toEqual([]);
      }
    );

    it("says typesugar is off when no project has the file", async () => {
      const { info } = await messages(() => ({ success: true }));
      expect(info).toEqual([expect.stringMatching(/isn't active for this file/)]);
    });

    it("says there is no macro at the cursor when typesugar is on for the file", async () => {
      const { info } = await messages((command) =>
        command === "_typesugar.showTransformed"
          ? { body: { original: "", transformed: "", changed: false } }
          : { success: true }
      );
      expect(info).toEqual([expect.stringMatching(/No macro expansion found/)]);
    });

    it("says nothing when the request was cancelled", async () => {
      const { info, error } = await messages(() => ({ type: "cancelled", reason: "x" }));
      expect([...info, ...error]).toEqual([]);
    });

    it("says when the TypeScript server isn't running", async () => {
      const { info } = await messages(() => ({ type: "noServer" }));
      expect(info).toEqual([expect.stringMatching(/server isn't running/)]);
    });

    it("reports any other failure as an error", async () => {
      const { info, error } = await messages(() => {
        throw new Error("boom");
      });
      expect(info).toEqual([]);
      expect(error).toEqual([expect.stringMatching(/expandMacro failed/)]);
    });
  });

  describe("typesugar.comptimeInEditor reaches the plugin only in a trusted workspace", () => {
    it("sends comptimeInEditor: true when set and trusted", async () => {
      comptimeSetting = true;
      const { activate } = await import("../src/extension.js");
      await activate(makeContext());
      expect(configurePlugin).toHaveBeenCalledWith("@typesugar/ts-plugin", {
        comptimeInEditor: true,
      });
    });

    it("sends comptimeInEditor: false in an untrusted workspace even when set", async () => {
      comptimeSetting = true;
      (workspace as any)._setTrusted(false);
      const { activate } = await import("../src/extension.js");
      await activate(makeContext());
      expect(configurePlugin).toHaveBeenCalledWith("@typesugar/ts-plugin", {
        comptimeInEditor: false,
      });
    });
  });
});
