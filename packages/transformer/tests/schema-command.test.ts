/** `typesugar schema pull` where the provider can't be run (PEP-067). */
import * as fs from "node:fs";
import Module from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSchemaCommand } from "../src/schema-command.js";

let dir: string;
let printed: string;
// pnpm runs a package's command with a NODE_PATH that has every package it
// installed, so this repository's own graphql provider would be found.
const NODE_PATH = process.env.NODE_PATH;
function lookIn(nodePath: string | undefined): void {
  if (nodePath === undefined) delete process.env.NODE_PATH;
  else process.env.NODE_PATH = nodePath;
  (Module as unknown as { _initPaths(): void })._initPaths();
}
beforeEach(() => {
  lookIn(undefined);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "schema-command-"));
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  printed = "";
  for (const method of ["log", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((text) => void (printed += `${text}\n`));
  }
});
afterEach(() => {
  lookIn(NODE_PATH);
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true });
});

describe("typesugar schema pull", () => {
  it("says that graphql is not on npm yet when it isn't installed", async () => {
    expect(await runSchemaCommand(["pull", "graphql", "--url", "http://localhost"])).toBe(1);
    expect(printed).toContain(`@typesugar/graphql is not installed in ${dir}.`);
    expect(printed).toContain("was not on npm yet when this version of typesugar was released");
    expect(printed).toContain("PEP-067-schema-providers.md");
    expect(printed).not.toMatch(/npm (i|install)|pnpm add/);
  });

  it("names the provider there is for any other name", async () => {
    expect(await runSchemaCommand(["pull", "nothing"])).toBe(1);
    expect(printed).toBe(
      `@typesugar/nothing is not installed in ${dir}. The one provider is graphql.\n`
    );
  });

  it("says so when an installed package has no schema to pull", async () => {
    const pkg = path.join(dir, "node_modules/@typesugar/other");
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, "package.json"), '{ "exports": { ".": "./index.js" } }');
    expect(await runSchemaCommand(["pull", "other"])).toBe(1);
    expect(printed).toBe("@typesugar/other has no schema to pull. The one provider is graphql.\n");
  });

  it("says so when graphql is installed but isn't built", async () => {
    const pkg = path.join(dir, "node_modules/@typesugar/graphql");
    fs.mkdirSync(pkg, { recursive: true });
    const exports = { "./pull": "./dist/pull.cjs" };
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ exports }));
    expect(await runSchemaCommand(["pull", "graphql"])).toBe(1);
    expect(printed).toContain(
      "@typesugar/graphql is installed, but its pull command can't be found."
    );
    expect(printed).toContain("Is it built?");
    expect(printed).not.toContain("not installed");
  });

  it("prints its usage, with the state of the provider", async () => {
    expect(await runSchemaCommand(["--help"])).toBe(0);
    expect(await runSchemaCommand([])).toBe(0);
    expect(await runSchemaCommand(["push", "graphql"])).toBe(1);
    expect(printed.match(/Usage: typesugar schema pull/g)).toHaveLength(3);
    expect(printed).toContain("not\non npm yet");
  });
});
