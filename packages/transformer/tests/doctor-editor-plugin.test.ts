/**
 * `typesugar doctor` looks for the editor plugin where tsserver does: from the
 * real location of the project's TypeScript, not from the project.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { checkLanguageServicePlugin } from "../src/doctor.js";

describe("checkLanguageServicePlugin", () => {
  let root: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-doctor-")));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const pkg = (dir: string, name: string) => {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, "package.json"), JSON.stringify({ name }));
  };
  const link = (target: string, at: string) => {
    fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
    fs.symlinkSync(path.join(root, target), path.join(root, at), "junction");
  };
  const project = (dir: string, plugin = "@typesugar/transformer/language-service") => {
    pkg(dir, "app");
    const config = { compilerOptions: { plugins: [{ name: plugin }] }, files: [] };
    fs.writeFileSync(path.join(root, dir, "tsconfig.json"), JSON.stringify(config));
    return path.join(root, dir);
  };

  it("passes when the plugin is installed beside TypeScript", () => {
    const cwd = project("app");
    pkg("app/node_modules/typescript", "typescript");
    pkg("app/node_modules/@typesugar/transformer", "@typesugar/transformer");
    expect(checkLanguageServicePlugin(cwd).status).toBe("pass");
  });

  it("warns when the listed plugin isn't installed", () => {
    const cwd = project("app", "@typesugar/ts-plugin");
    pkg("app/node_modules/typescript", "typescript");
    const check = checkLanguageServicePlugin(cwd);
    expect(check.status).toBe("warn");
    expect(check.message).toContain("@typesugar/ts-plugin");
    expect(check.fix).toContain(path.join(root, "app"));
  });

  it("warns when a workspace package has the plugin but TypeScript lives in the root's store", () => {
    const store = "node_modules/.pnpm";
    pkg(`${store}/typescript@6/node_modules/typescript`, "typescript");
    pkg(`${store}/transformer@1/node_modules/@typesugar/transformer`, "@typesugar/transformer");
    const cwd = project("apps/web");
    link(`${store}/typescript@6/node_modules/typescript`, "apps/web/node_modules/typescript");
    const plugin = `${store}/transformer@1/node_modules/@typesugar/transformer`;
    link(plugin, "apps/web/node_modules/@typesugar/transformer");
    const check = checkLanguageServicePlugin(cwd);
    expect(check.status).toBe("warn");
    expect(check.fix).toContain(root);
    expect(check.fix).not.toContain(path.join(root, "apps"));

    link(plugin, "node_modules/@typesugar/transformer");
    expect(checkLanguageServicePlugin(cwd).status).toBe("pass");
  });

  it("never suggests installing into a store outside the project", () => {
    pkg("store/links/typescript/node_modules/typescript", "typescript");
    const cwd = project("app");
    link("store/links/typescript/node_modules/typescript", "app/node_modules/typescript");
    const notInstalled = checkLanguageServicePlugin(cwd);
    expect(notInstalled.fix).toMatch(/^Install @typesugar\/transformer/);
    expect(notInstalled.fix).not.toContain("store");

    pkg("app/node_modules/@typesugar/transformer", "@typesugar/transformer");
    const check = checkLanguageServicePlugin(cwd);
    expect(check.status).toBe("warn");
    expect(check.fix).not.toContain("store");
    expect(check.fix).toContain(cwd);
    expect(check.fix).not.toContain("Install");
  });

  it("passes when TypeScript isn't installed: another check reports that", () => {
    expect(checkLanguageServicePlugin(project("app")).status).toBe("pass");
  });
});
