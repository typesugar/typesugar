/**
 * A project that uses a workspace package from its source: `check` and `build` check that
 * source with the project, as `tsc` does, so its macros have to be expanded there too.
 */

import { afterAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type * as ts from "typescript";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const cli = path.join(repoRoot, "packages/transformer/dist/cli.js");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-linked-")));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const LIB = `import "typesugar/required";
import "@typesugar/std/syntax/do";
import { Eq, summon } from "typesugar";

/** @extension */
function twice(self: number): number {
  return self * 2;
}

/** @derive(Eq) */
export interface Point {
  x: number;
}

export const isSame = Point.Eq.equals({ x: (1).twice() }, { x: 2 });
export const values = let: { a << [1, 2] } yield: { a + 1 };
`;

/** `file(line,column) code` of each error and warning in `output`. */
const reported = (output: string): string[] =>
  [...output.matchAll(/([^/\n]+\(\d+,\d+\)): (?:error|warning) (TS\d+)/g)].map(
    ([, place, code]) => `${place} ${code}`
  );

/** An app that imports `@acme/lib`, a folder linked into `node_modules`. */
class Project {
  readonly dir = fs.mkdtempSync(path.join(root, "p-"));

  constructor(compilerOptions: ts.server.protocol.CompilerOptions = {}) {
    this.write("node_modules/@acme/README.md", "");
    for (const linked of ["typesugar", "@typesugar"]) {
      const target = path.join(repoRoot, "node_modules", linked);
      fs.symlinkSync(target, path.join(this.dir, "node_modules", linked));
    }
    fs.symlinkSync(path.join(this.dir, "lib"), path.join(this.dir, "node_modules/@acme/lib"));
    this.write("package.json", `{ "type": "module", "private": true }`);
    this.write("lib/package.json", `{ "name": "@acme/lib", "exports": "./index.ts" }`);
    this.write("lib/index.ts", LIB);
    this.write("app/entry.ts", `export { values } from "@acme/lib";\n`);
    const options = { target: "ES2022", module: "Preserve", strict: true, types: [] };
    const output = { rootDir: ".", outDir: "out" };
    this.write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: { ...options, ...output, ...compilerOptions },
        files: ["app/entry.ts"],
      })
    );
  }

  write(file: string, text: string): void {
    fs.mkdirSync(path.dirname(path.join(this.dir, file)), { recursive: true });
    fs.writeFileSync(path.join(this.dir, file), text);
  }

  run(command: string): string[] {
    const args = [cli, ...command.split(" ")];
    const { stdout, stderr } = spawnSync(process.execPath, args, {
      cwd: this.dir,
      encoding: "utf8",
    });
    return reported(stdout + stderr);
  }
}

describe("the source of a linked package", () => {
  const TYPE_ERROR = `${LIB}export const text: string = 1;\n`;
  const MACRO_ERROR = `${LIB}export const eq = summon<Eq<RegExp>>();\n`;

  it.each(["check", "check --strict", "build", "build --strict"])(
    "has its macros expanded by `%s`",
    (command) => {
      const project = new Project();
      expect(project.run(command)).toEqual([]);
      project.write("lib/index.ts", TYPE_ERROR);
      expect(project.run(command)).toEqual(["index.ts(17,14) TS2322"]);
      project.write("lib/index.ts", MACRO_ERROR);
      expect(project.run(command)).toEqual(["index.ts(17,19) TS9001"]);
    }
  );
});
