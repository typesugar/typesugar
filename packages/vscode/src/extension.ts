/**
 * typesugar VS Code extension — UI on top of the TypeScript server plugin.
 *
 * All language intelligence (macro-aware diagnostics, completions, hover,
 * go-to-definition, references, rename, quick fixes, refactors, inlay hints)
 * comes from the tsserver plugin `@typesugar/ts-plugin`, which this extension
 * registers through `typescriptServerPlugins` in package.json. That plugin is
 * the single editor engine for 1.0 (PEP-060 D5); the extension doesn't start a
 * separate language server.
 *
 * What this module adds:
 * - "Expand Macro at Cursor" (peek of one expansion) and "Show Transformed
 *   Source" (diff of the whole file), answered by the plugin through custom
 *   tsserver requests sent with VS Code's `typescript.tsserverRequest`;
 * - the `typesugar.comptimeInEditor` setting, passed to the plugin with the
 *   TypeScript extension's `configurePlugin` API (trusted workspaces only).
 *
 * TextMate grammars are contributed declaratively in package.json.
 */

import * as vscode from "vscode";
import * as path from "path";

/** Must match the names `@typesugar/transformer/language-service` registers. */
export const EXPAND_MACRO_REQUEST = "_typesugar.expandMacro";
export const SHOW_TRANSFORMED_REQUEST = "_typesugar.showTransformed";

/** The plugin name in package.json `typescriptServerPlugins`. */
const PLUGIN_NAME = "@typesugar/ts-plugin";
const TS_EXTENSION_ID = "vscode.typescript-language-features";

interface ExpandMacroResponse {
  macroName: string;
  expandedText: string;
}
interface ShowTransformedResponse {
  original: string;
  transformed: string;
  changed: boolean;
}

/** How many expansion views keep their text, so an earlier tab can be reopened. */
const MAX_VIEWS = 50;

/**
 * The text behind the read-only expansion views, by URI. VS Code asks for a
 * document's text again when its tab is reopened, so each view needs its own.
 */
class ExpansionViews implements vscode.TextDocumentContentProvider {
  private readonly texts = new Map<string, string>();
  private count = 0;

  constructor(private readonly scheme: string) {}

  /** `fileName` names the tab, and its extension picks the language. */
  add(fileName: string, text: string): vscode.Uri {
    const uri = vscode.Uri.from({ scheme: this.scheme, path: `/${++this.count}/${fileName}` });
    this.texts.set(uri.toString(), text);
    for (const oldest of this.texts.keys()) {
      if (this.texts.size <= MAX_VIEWS) break;
      this.texts.delete(oldest);
    }
    return uri;
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return (
      this.texts.get(uri.toString()) ??
      "// This expansion is no longer available. Run the typesugar command again.\n"
    );
  }
}

const expansions = new ExpansionViews("typesugar-expansion");
const transformedFiles = new ExpansionViews("typesugar-transformed");

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const outputChannel = vscode.window.createOutputChannel("Typesugar");
  context.subscriptions.push(outputChannel);

  // The extension does NOT touch `typescript.validate.enable` or any other
  // user setting (deep-review tooling #6): the built-in TypeScript features
  // are macro-aware through the plugin.

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider("typesugar-expansion", expansions),
    vscode.workspace.registerTextDocumentContentProvider("typesugar-transformed", transformedFiles),
    vscode.commands.registerCommand("typesugar.expandMacro", () => expandMacro(outputChannel)),
    vscode.commands.registerCommand("typesugar.showTransformed", () =>
      showTransformed(outputChannel)
    )
  );

  // comptime blocks run the workspace's code with the editor's privileges, so
  // the plugin only evaluates them when the user opted in AND the workspace
  // is trusted. Re-sent when either changes.
  const sendPluginConfig = () =>
    configurePlugin(outputChannel).catch((err) =>
      outputChannel.appendLine(`configurePlugin failed: ${err}`)
    );
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("typesugar.comptimeInEditor")) void sendPluginConfig();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => void sendPluginConfig())
  );
  await sendPluginConfig();

  outputChannel.appendLine("typesugar extension activated (tsserver plugin: " + PLUGIN_NAME + ")");
}

export function deactivate(): void {
  // Nothing to stop: the plugin lives in tsserver, owned by VS Code's
  // TypeScript extension.
}

// ---------------------------------------------------------------------------
// Plugin configuration
// ---------------------------------------------------------------------------

async function configurePlugin(outputChannel: vscode.OutputChannel): Promise<void> {
  const comptimeInEditor =
    vscode.workspace.isTrusted === true &&
    vscode.workspace.getConfiguration("typesugar").get<boolean>("comptimeInEditor") === true;

  const tsExtension = vscode.extensions.getExtension(TS_EXTENSION_ID);
  if (!tsExtension) {
    outputChannel.appendLine(
      "VS Code's TypeScript extension is not available; typesugar needs it to load its plugin."
    );
    return;
  }
  const exports = (tsExtension.isActive ? tsExtension.exports : await tsExtension.activate()) as
    | { getAPI?(version: 0): { configurePlugin(id: string, config: unknown): void } | undefined }
    | undefined;
  const api = exports?.getAPI?.(0);
  if (!api) {
    outputChannel.appendLine("TypeScript extension API v0 unavailable; cannot configure plugin.");
    return;
  }
  api.configurePlugin(PLUGIN_NAME, { comptimeInEditor });
}

// ---------------------------------------------------------------------------
// Custom tsserver requests
// ---------------------------------------------------------------------------

const PLUGIN_OFF =
  "typesugar isn't active for this file. It needs a tsconfig.json project that includes the file.";

/** What `typescript.tsserverRequest` resolves to: a response, or VS Code's stand-in for one. */
interface TsServerReply<T> {
  type?: string;
  body?: T;
}

/** The request ended without an answer about the file; `message` says why, if the user should know. */
class NoAnswer extends Error {}

/**
 * Send one of the plugin's custom requests. VS Code's
 * `typescript.tsserverRequest` only forwards non-built-in commands whose name
 * starts with `_`. Resolves to undefined when the plugin has nothing to show.
 */
async function tsserverRequest<T>(command: string, args: object): Promise<T | undefined> {
  let reply: TsServerReply<T> | undefined;
  try {
    reply = await vscode.commands.executeCommand<TsServerReply<T> | undefined>(
      "typescript.tsserverRequest",
      command,
      args
    );
  } catch (error) {
    // tsserver knows the request only once the plugin is running in some project.
    // VS Code's error keeps the server's own text in `serverErrorText`.
    const { message, serverErrorText } = error as { message?: string; serverErrorText?: string };
    if (`${message}\n${serverErrorText}`.includes("Unrecognized JSON command")) {
      throw new NoAnswer(PLUGIN_OFF);
    }
    throw error;
  }
  if (reply?.type === "cancelled") throw new NoAnswer();
  if (reply?.type === "noServer") {
    throw new NoAnswer("typesugar: VS Code's TypeScript server isn't running.");
  }
  return reply?.body ?? undefined;
}

function activeTypeScriptEditor(): vscode.TextEditor | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return undefined;
  if (editor.document.uri.scheme !== "file") {
    void vscode.window.showInformationMessage("typesugar: open a TypeScript file on disk first.");
    return undefined;
  }
  return editor;
}

async function expandMacro(outputChannel: vscode.OutputChannel): Promise<void> {
  const editor = activeTypeScriptEditor();
  if (!editor) return;
  const file = editor.document.uri.fsPath;
  const position = editor.document.offsetAt(editor.selection.active);

  try {
    const result = await tsserverRequest<ExpandMacroResponse>(EXPAND_MACRO_REQUEST, {
      file,
      position,
    });
    if (!result) {
      // An empty reply also means that no project with typesugar has the file.
      // Show Transformed has an answer for every file typesugar is on for.
      if (!(await tsserverRequest<ShowTransformedResponse>(SHOW_TRANSFORMED_REQUEST, { file }))) {
        throw new NoAnswer(PLUGIN_OFF);
      }
      void vscode.window.showInformationMessage("No macro expansion found at the cursor.");
      return;
    }

    // A label macro's name ends in a colon (`seq:`).
    const name = result.macroName.replace(/[^\w$-]/g, "");
    const extension = file.endsWith("x") ? ".tsx" : ".ts";
    const previewUri = expansions.add(name + extension, result.expandedText);
    const doc = await vscode.workspace.openTextDocument(previewUri);
    await vscode.window.showTextDocument(doc, {
      preview: true,
      viewColumn: vscode.ViewColumn.Beside,
    });
  } catch (error) {
    reportRequestError(outputChannel, "expandMacro", error);
  }
}

async function showTransformed(outputChannel: vscode.OutputChannel): Promise<void> {
  const editor = activeTypeScriptEditor();
  if (!editor) return;
  const fileName = path.basename(editor.document.fileName);

  try {
    const result = await tsserverRequest<ShowTransformedResponse>(SHOW_TRANSFORMED_REQUEST, {
      file: editor.document.uri.fsPath,
    });
    if (!result) {
      void vscode.window.showInformationMessage(PLUGIN_OFF);
      return;
    }
    if (!result.changed) {
      void vscode.window.showInformationMessage("No macros expanded in this file.");
      return;
    }

    const transformedUri = transformedFiles.add(fileName, result.transformed);
    await vscode.commands.executeCommand(
      "vscode.diff",
      editor.document.uri,
      transformedUri,
      `${fileName} — Macro Expansion`
    );
  } catch (error) {
    reportRequestError(outputChannel, "showTransformed", error);
  }
}

function reportRequestError(
  outputChannel: vscode.OutputChannel,
  what: string,
  error: unknown
): void {
  if (error instanceof NoAnswer) {
    if (error.message) void vscode.window.showInformationMessage(error.message);
    return;
  }
  outputChannel.appendLine(`${what} error: ${error}`);
  void vscode.window.showErrorMessage(`typesugar: ${what} failed. See the Typesugar output.`);
}
