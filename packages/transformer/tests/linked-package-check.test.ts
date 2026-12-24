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
import { createPipeline } from "../src/pipeline.js";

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
export const values = seq: { a << [1, 2] } yield: { a + 1 };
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

    const imported = (project: Project): string | undefined => {
      expect(project.run("build --strict")).toEqual([]);
      const js = fs.readFileSync(path.join(project.dir, "out/app/entry.js"), "utf8");
      return /import \{ plus \} from "(.*)"/.exec(js)?.[1];
    };

    it("prefers the entry that the file loads already", () => {
      const project = using(`import "./server.js";\nexport * from "./shapes.js";\n`);
      project.write("lib/server.ts", `throw new Error("only on a server");\n`);
      project.write("lib/client.ts", `export * from "./shapes.js";\n`);
      const entries = { ".": "./index.ts", "./client": "./client.ts" };
      project.write("lib/package.json", JSON.stringify({ name: "@acme/lib", exports: entries }));
      project.write(
        "app/entry.ts",
        `import type { Metres as M } from "@acme/lib";\n${USE.replace("@acme/lib", "@acme/lib/client")}export type Total = M;\n`
      );
      expect(imported(project)).toBe("@acme/lib/client");
    });

    it("takes a module that the file imports only types from last", () => {
      const project = using(`export * from "./shapes.js";\n`);
      project.write(
        "lib/server.ts",
        `export * from "./shapes.js";\nthrow new Error("only on a server");\n`
      );
      const entries = { "./server": "./server.ts", ".": "./index.ts" };
      project.write("lib/package.json", JSON.stringify({ name: "@acme/lib", exports: entries }));
      project.write(
        "app/one.ts",
        `import { Metres } from "@acme/lib";\nexport const one = Metres(1);\n`
      );
      project.write(
        "app/entry.ts",
        `import type { Metres } from "@acme/lib/server";\nimport { one } from "./one.js";\nexport const two: Metres = one.plus(one);\n`
      );
      expect(imported(project)).toBe("@acme/lib");
    });

    it.each([`import type { Metres } from "@acme/lib";\n`, ""])(
      "takes the main entry before one that the file doesn't import: %j",
      (types) => {
        const project = using(`export * from "./shapes.js";\n`);
        project.write(
          "lib/server.ts",
          `export * from "./shapes.js";\nthrow new Error("only on a server");\n`
        );
        const entries = { "./server": "./server.ts", ".": "./index.ts" };
        project.write("lib/package.json", JSON.stringify({ name: "@acme/lib", exports: entries }));
        project.write(
          "app/one.ts",
          `import { Metres } from "@acme/lib";\nexport type { Metres as Loaded } from "@acme/lib/server";\nexport const one = Metres(1);\n`
        );
        const annotation = types && ": Metres";
        project.write(
          "app/entry.ts",
          `${types}import { one } from "./one.js";\nexport const two${annotation} = one.plus(one);\n`
        );
        expect(imported(project)).toBe("@acme/lib");
      }
    );

    it("finds a function that the type's file re-exports with `export *`", () => {
      const project = using(`export * from "./shapes.js";\n`);
      const [declared, methods] = SHAPES.split("export function plus");
      project.write("lib/shapes.ts", `${declared}export * from "./methods.js";\n`);
      project.write(
        "lib/methods.ts",
        `import type { Metres } from "./shapes.js";\nexport function plus${methods}`
      );
      expect(imported(project)).toBe("@acme/lib");
    });

    it("takes a package that re-exports the linked one", () => {
      const project = using(`export * from "./shapes.js";\n`);
      project.write("ui/package.json", `{ "name": "@acme/ui", "exports": "./index.ts" }`);
      project.write("ui/index.ts", `export * from "@acme/lib";\n`);
      // As pnpm links it: only the package that lists it finds it.
      const scope = path.join(project.dir, "node_modules/@acme");
      fs.symlinkSync(path.join(project.dir, "ui"), path.join(scope, "ui"));
      project.write("ui/node_modules/@acme/README.md", "");
      fs.renameSync(path.join(scope, "lib"), path.join(project.dir, "ui/node_modules/@acme/lib"));
      project.write("app/entry.ts", USE.replace("@acme/lib", "@acme/ui"));
      expect(imported(project)).toBe("@acme/ui");
    });

    it.each([
      `export { Metres } from "./shapes.js";\n`,
      `export { Metres } from "./shapes.js";\nexport type * from "./shapes.js";\n`,
      `export { Metres } from "./shapes.js";\nexport type { plus } from "./shapes.js";\n`,
    ])("reports a method whose function the package doesn't export: %s", (entry) => {
      expect(using(entry).run("check")).toEqual(["entry.ts(2,22) TS9999"]);
    });

    it("keeps the relative import when the project has the package's files itself", () => {
      const project = using(`export type * from "./shapes.js";\n`);
      fs.unlinkSync(path.join(project.dir, "node_modules/@acme/lib"));
      project.write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: {
            ...{ target: "ES2022", module: "Preserve", strict: true, types: [] },
            ...{ rootDir: ".", outDir: "out", paths: { "@acme/lib": ["./lib/index.ts"] } },
          },
          include: ["app", "lib"],
        })
      );
      project.write(
        "app/one.ts",
        `import { Metres } from "../lib/shapes.js";\nexport const one = Metres(1);\n`
      );
      project.write(
        "app/entry.ts",
        `import type { Metres } from "@acme/lib";\nimport { one } from "./one.js";\nexport const two: Metres = one.plus(one);\n`
      );
      expect(imported(project)).toBe("../lib/shapes.js");
    });
  });

  it.each([true, "incremental"] as const)(
    "has its macros expanded in the strict check of the bundler plugins: %s",
    (strict) => {
      const project = new Project();
      const { dir } = project;
      const pipeline = createPipeline(path.join(dir, "tsconfig.json"), { strict });
      const check = () => {
        const errors = pipeline.strictTypecheck();
        return errors.map((d) => `${d.file && path.basename(d.file.fileName)} TS${d.code}`);
      };
      expect(check()).toEqual([]);
      project.write("lib/index.ts", TYPE_ERROR);
      pipeline.invalidate(path.join(dir, "lib/index.ts"));
      expect(check()).toEqual(["index.ts TS2322"]);
      project.write("lib/index.ts", LIB);
      pipeline.invalidate(path.join(dir, "lib/index.ts"));
      expect(check()).toEqual([]);
    }
  );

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
