/** What `package.json` contributes to VS Code, against the code that backs it. */
import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";

const root = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8"));
const extensionSource = fs.readFileSync(path.join(root, "src/extension.ts"), "utf-8");
const commandIds: string[] = pkg.contributes.commands.map((c: { command: string }) => c.command);

describe("package.json contributions", () => {
  // VS Code answers a `workspaceContains` glob with a search that skips
  // node_modules, so an event that looks for the installed package never fires.
  it("activates when a TypeScript file opens", () => {
    expect(pkg.activationEvents).toEqual(["onLanguage:typescript", "onLanguage:typescriptreact"]);
  });

  // .github/workflows/release.yml runs these by name.
  it("has the scripts the release runs", () => {
    expect(Object.keys(pkg.scripts)).toEqual(expect.arrayContaining(["prepackage", "package"]));
  });

  // `typescript.tsserverRequest` drops the plugin's requests before 1.96.
  it("asks for a VS Code that forwards the plugin's requests", () => {
    expect(pkg.engines.vscode).toBe("^1.96.0");
  });

  it("registers the tsserver plugin", () => {
    expect(pkg.contributes.typescriptServerPlugins).toEqual([
      { name: "@typesugar/ts-plugin", enableForWorkspaceTypeScriptVersions: true },
    ]);
  });

  it("stays off in an untrusted workspace", () => {
    expect(pkg.capabilities.untrustedWorkspaces.supported).toBe(false);
  });

  it("every contributed command is registered by extension.ts", () => {
    expect(commandIds.length).toBeGreaterThan(0);
    for (const id of commandIds) expect(extensionSource).toContain(`registerCommand("${id}"`);
  });

  it.each(["editor/context", "commandPalette"])(
    "offers every command in %s for TS files",
    (menu) => {
      const entries: Array<{ command: string; when: string }> = pkg.contributes.menus[menu];
      expect(entries.map((e) => e.command)).toEqual(commandIds);
      for (const { when } of entries) {
        expect(when).toBe("editorLangId == typescript || editorLangId == typescriptreact");
      }
    }
  );

  it("declares only settings the extension reads", () => {
    expect(Object.keys(pkg.contributes.configuration.properties)).toEqual([
      "typesugar.comptimeInEditor",
    ]);
  });

  // tsserver's semantic tokens are TypeScript's own fixed set, so a custom type
  // here would never be used.
  it("declares no semantic token types", () => {
    expect(pkg.contributes.semanticTokenTypes).toBeUndefined();
  });
});
