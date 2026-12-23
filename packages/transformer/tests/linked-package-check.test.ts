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

const LIB = `import { Metres } from "./shapes.js";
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
export const total = Metres(1).plus(Metres(2));
`;

/** The guard here covers `index.ts`, which loads it. */
const SHAPES = `import "typesugar/required";

/** @opaque number */
export interface Metres {
  plus(other: Metres): Metres;
}
export function Metres(value: number): Metres {
  return value as unknown as Metres;
}
export function plus(self: Metres, _other: Metres): Metres {
  return self;
}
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
    this.write("lib/shapes.ts", SHAPES);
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
      expect(project.run(command)).toEqual(["index.ts(18,14) TS2322"]);
      project.write("lib/index.ts", MACRO_ERROR);
      expect(project.run(command)).toEqual(["index.ts(18,19) TS9001"]);
    }
  );

  it("has its erased values checked by `check --strict`", () => {
    const project = new Project();
    project.write("lib/shapes.ts", `${SHAPES}export const two = Metres(1).plus(Metres(1));\n`);
    expect(project.run("check --strict")).toEqual(["shapes.ts(13,30) TS9228"]);
  });

  it("gives the declarations of the project the types its macros make", () => {
    const project = new Project({ declaration: true });
    project.write(
      "app/entry.ts",
      `import { values } from "@acme/lib";\nexport const v = values;\n`
    );
    expect(project.run("build")).toEqual([]);
    const files = fs.readdirSync(path.join(project.dir, "out"), { recursive: true });
    expect(files.filter((f) => /\.[jt]s$/.test(String(f))).sort()).toEqual([
      "app/entry.d.ts",
      "app/entry.js",
    ]);
    const declared = fs.readFileSync(path.join(project.dir, "out/app/entry.d.ts"), "utf8");
    expect(declared).toBe("export declare const v: number[];\n");
  });

  describe("with an @opaque type that its entry re-exports", () => {
    const USE = `import { Metres } from "@acme/lib";\nexport const total = Metres(1).plus(Metres(2));\n`;
    const using = (entry: string): Project => {
      const project = new Project();
      project.write("lib/index.ts", entry);
      project.write("app/entry.ts", USE);
      return project;
    };

    it.each([`export * from "./shapes.js";\n`, `export { Metres, plus } from "./shapes.js";\n`])(
      "imports the function of a method from the entry: %s",
      (entry) => {
        const project = using(entry);
        expect(project.run("check --strict")).toEqual([]);
        expect(project.run("build")).toEqual([]);
        expect(fs.readFileSync(path.join(project.dir, "out/app/entry.js"), "utf8")).toMatch(
          /import \{ plus \} from "@acme\/lib";\nexport const total = plus\(/
        );
      }
    );

    it("does so in a file that doesn't import the package", () => {
      const project = using(`export * from "./shapes.js";\n`);
      project.write(
        "app/one.ts",
        `import { Metres } from "@acme/lib";\nexport const one = Metres(1);\n`
      );
      project.write(
        "app/entry.ts",
        `import { one } from "./one.js";\nexport const two = one.plus(one);\n`
      );
      expect(project.run("check --strict")).toEqual([]);
    });

    it("reports a method whose function the package doesn't export", () => {
      const project = using(`export { Metres } from "./shapes.js";\n`);
      expect(project.run("check")).toEqual(["entry.ts(2,22) TS9999"]);
    });
  });

  it("has its layers found by resolveLayer there", () => {
    const project = new Project();
    const effect = path.join(repoRoot, "packages/effect/node_modules/effect");
    fs.symlinkSync(fs.realpathSync(effect), path.join(project.dir, "node_modules/effect"));
    project.write("app/entry.ts", `export { appLayer } from "@acme/lib";\n`);
    project.write(
      "lib/index.ts",
      `import "typesugar/required";
import { resolveLayer } from "@typesugar/effect";
import { databaseLive, Database } from "./db.js";
export const appLayer = resolveLayer<Database>();
`
    );
    project.write(
      "lib/db.ts",
      `import "typesugar/required";
import { Effect } from "effect";
import { layer, service } from "@typesugar/effect";
@service
export interface Database {
  query(sql: string): Effect.Effect<string>;
}
@layer(Database)
export const databaseLive = { query: (sql: string) => Effect.succeed(sql) };
`
    );
    expect(project.run("check --strict")).toEqual([]);
  });

  it("is left alone when it is installed, not linked", () => {
    const project = new Project();
    fs.unlinkSync(path.join(project.dir, "node_modules/@acme/lib"));
    fs.renameSync(path.join(project.dir, "lib"), path.join(project.dir, "node_modules/@acme/lib"));
    project.write(
      "node_modules/@acme/lib/index.ts",
      MACRO_ERROR.replace(/^export const values.*\n/m, "")
    );
    project.write("app/entry.ts", `export { isSame } from "@acme/lib";\n`);
    expect(project.run("check")).not.toContainEqual(expect.stringMatching(/TS9\d{3}/));
  });
});
