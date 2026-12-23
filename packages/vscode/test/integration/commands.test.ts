/**
 * Integration tests for VS Code extension commands.
 *
 * Verifies that the commands open the plugin's answer, and don't throw when there is
 * nothing to show.
 */
import * as assert from "assert";
import * as vscode from "vscode";
import { waitFor } from "./wait-for";

async function openFixture(name: string): Promise<vscode.TextEditor> {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  const [folder] = vscode.workspace.workspaceFolders ?? [];
  assert.ok(folder, "the fixture project should be open");
  const uri = vscode.Uri.joinPath(folder.uri, name);
  return vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
}

/**
 * Runs a command until a tab with a document of `scheme` opens, and returns that document's
 * URI. The commands report a failure only as a message, and the plugin has no answer until
 * tsserver has loaded the project, so one call proves nothing.
 */
function runUntilOpen(command: string, scheme: string): Promise<vscode.Uri> {
  return waitFor(`${command} opening a ${scheme}: tab`, async () => {
    await vscode.commands.executeCommand(command);
    for (const { input } of vscode.window.tabGroups.all.flatMap((group) => group.tabs)) {
      const uri =
        input instanceof vscode.TabInputTextDiff
          ? input.modified
          : input instanceof vscode.TabInputText
            ? input.uri
            : undefined;
      if (uri?.scheme === scheme) return uri;
    }
    return undefined;
  });
}

suite("Command Execution", () => {
  const EXTENSION_ID = "typesugar.typesugar-vscode";

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    if (ext && !ext.isActive) {
      await ext.activate();
    }
  });

  test("typesugar.expandMacro handles no active editor", async function () {
    this.timeout(10000);

    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    await assert.doesNotReject(
      Promise.resolve(vscode.commands.executeCommand("typesugar.expandMacro")),
      "expandMacro should not throw without editor"
    );
  });

  test("typesugar.showTransformed handles no active editor", async function () {
    this.timeout(10000);

    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    await assert.doesNotReject(
      Promise.resolve(vscode.commands.executeCommand("typesugar.showTransformed")),
      "showTransformed should not throw without editor"
    );
  });

  test("typesugar.expandMacro opens the expansion at the cursor", async () => {
    const editor = await openFixture("expands.ts");
    // The plugin answers with the nearest call when the cursor isn't in one, so the first
    // call would come back whatever position the command sent.
    const call = editor.document.getText().lastIndexOf("pipe(");
    const cursor = editor.document.positionAt(call);
    editor.selection = new vscode.Selection(cursor, cursor);

    const uri = await runUntilOpen("typesugar.expandMacro", "typesugar-expansion");
    const expansion = await vscode.workspace.openTextDocument(uri);
    assert.match(expansion.getText(), /90/);
    assert.doesNotMatch(expansion.getText(), /41/);
    assert.doesNotMatch(expansion.getText(), /pipe\(/);
  });

  test("typesugar.showTransformed opens a diff with the expanded file", async () => {
    await openFixture("expands.ts");

    const uri = await runUntilOpen("typesugar.showTransformed", "typesugar-transformed");
    const transformed = await vscode.workspace.openTextDocument(uri);
    assert.match(transformed.getText(), /export const answer/);
    assert.doesNotMatch(transformed.getText(), /pipe\(/);
  });

  test("typesugar.showTransformed opens nothing for an unsaved document", async function () {
    this.timeout(10000);

    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const doc = await vscode.workspace.openTextDocument({
      content: "export {};",
      language: "typescript",
    });
    await vscode.window.showTextDocument(doc);

    await vscode.commands.executeCommand("typesugar.showTransformed");
    assert.strictEqual(vscode.window.tabGroups.all.flatMap((group) => group.tabs).length, 1);
  });
});
