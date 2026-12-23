/**
 * Integration tests: the tsserver plugin is the language engine.
 *
 * These run in the Extension Development Host. They check that VS Code's
 * TypeScript server loaded `@typesugar/ts-plugin` (registered through
 * `typescriptServerPlugins`) and that its custom requests — the ones behind
 * "Expand Macro at Cursor" and "Show Transformed Source" — answer.
 */
import * as assert from "assert";
import * as vscode from "vscode";
import { waitFor } from "./wait-for";

suite("tsserver plugin", () => {
  const EXTENSION_ID = "typesugar.typesugar-vscode";
  let fixture: vscode.Uri | undefined;

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    if (ext && !ext.isActive) {
      await ext.activate();
    }
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (workspaceFolders?.length) {
      fixture = vscode.Uri.joinPath(workspaceFolders[0].uri, "expands.ts");
    }
  });

  test("_typesugar.showTransformed returns the plugin's transformed text", async () => {
    assert.ok(fixture, "the fixture project should be open");
    const doc = await vscode.workspace.openTextDocument(fixture);
    await vscode.window.showTextDocument(doc);

    // No body until tsserver has loaded the project and the plugin.
    const body = await waitFor("_typesugar.showTransformed", async () => {
      const response = await vscode.commands.executeCommand<{
        body?: { original: string; transformed: string; changed: boolean };
      }>("typescript.tsserverRequest", "_typesugar.showTransformed", { file: doc.uri.fsPath });
      return response?.body;
    });

    assert.strictEqual(body.original, doc.getText());
    assert.strictEqual(body.changed, true);
    assert.doesNotMatch(body.transformed, /pipe\(/);
  });
});
