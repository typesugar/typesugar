/**
 * `"module": "commonjs"` under bundler resolution, its default: TypeScript reads a package's
 * `require` types, so typesugar has to look there too for what an erased method becomes.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { createPipeline } from "../src/pipeline.js";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";
import { TsServer, writePluginProbe } from "./tsserver-harness.js";

const project = cliProjects();

describe.skipIf(!hasBuild)("a CommonJS project outside node16", () => {
  it(
    "erases the methods of an @opaque type from a package with import and require types",
    async () => {
      const { cli, dir, write } = project(
        "commonjs",
        {
          "a.ts": `import "typesugar/required";
import { None, Some, type Option } from "@typesugar/fp";
const next = (o: Option<number>) => o.map((v) => v + 1).getOrElse(() => 0);
console.log(next(Some(1)), next(None));
`,
        },
        { options: { module: "commonjs" } }
      );
      write("package.json", "{}");
      const { output } = await cli("build");
      expect(output).not.toContain("error");
      const built = path.join(dir, "out", "a.js");
      expect(fs.readFileSync(built, "utf8")).toContain("require(");
      expect(execFileSync(process.execPath, [built], { encoding: "utf8" })).toBe("2 0\n");
    },
    CLI_TIMEOUT
  );

  const node10 = {
    module: "commonjs",
    moduleResolution: "node10",
    ignoreDeprecations: "6.0",
  };

  it(
    "reports each method call that node10 resolution leaves in the code",
    async () => {
      const { cli, dir, watch, write } = project(
        "node10",
        {
          "a.ts": `import "typesugar/required";
import { type Option } from "@typesugar/fp";
export const next = (o: Option<number>) => o.map((v) => v + 1).getOrElse(() => 0);
export const lengths = (all: string[]) => all.map((s) => s.length);
// @ts-expect-error
export const silenced = (o: Option<number>) => o.toArray();
import { firstOf } from "./ext";
export const viaExtension = [1, 2].firstOf().toArray();
const first = [1, 2].firstOf();
export const viaVariable = first.getOrElse(() => 0);
import { type Show } from "@typesugar/std";
/** @impl Show<Option<number>> */
export const shown: Show<Option<number>> = { show: (o) => String(o.getOrElse(() => 0)) };
import { metres } from "two-builds";
export const sum = metres(1).plus(metres(2));
`,
          "ext.ts": `import "typesugar/required";
import { None, Some, type Option } from "@typesugar/fp";
/** @extension */
export function firstOf<A>(xs: readonly A[]): Option<A> {
  return xs.length > 0 ? Some(xs[0]!) : None;
}
`,
        },
        { options: node10 }
      );
      // Where `exports` offers other declaration files than node10 finds.
      const library = {
        name: "two-builds",
        version: "1.0.0",
        types: "./index.d.ts",
        exports: { ".": "./esm/index.js", "./units": "./esm/length.js" },
      };
      const declarations = `/** @opaque number */
export interface Metres { plus(other: Metres): Metres; }
export declare function metres(n: number): Metres;
export declare function plus(a: Metres, b: Metres): Metres;
`;
      fs.mkdirSync(path.join(dir, "node_modules/two-builds/esm"), { recursive: true });
      write("node_modules/two-builds/package.json", JSON.stringify(library));
      for (const folder of ["", "esm/"]) {
        write(`node_modules/two-builds/${folder}length.d.ts`, declarations);
        write(
          `node_modules/two-builds/${folder}index.d.ts`,
          `export { metres } from "./length";\n`
        );
      }
      const watched = async () => {
        const watcher = watch();
        const output = await watcher.cycle();
        watcher.stop();
        return { output };
      };
      const runs = await Promise.all([
        cli("check"),
        cli("check", "--check=expanded"),
        cli("build"),
        watched(),
      ]);
      for (const { output } of runs) {
        const places = [...output.matchAll(/a\.ts[:(](\d+)[:,](\d+).*?TS(\d+)/g)];
        expect(places.map(([, line, column, code]) => `${line}:${column} ${code}`).sort()).toEqual([
          "10:34 9228",
          "13:68 9228",
          "15:30 9228",
          "3:46 9228",
          "3:64 9228",
          "8:46 9228",
        ]);
        expect(output).toContain(`"node10" doesn't read the "exports" of '@typesugar/fp'`);
        expect(output).toContain(`"nodenext"`);
      }

      // Once each in a bundler and in the editor too, which check the expanded code.
      const file = path.join(dir, "a.ts");
      const pipeline = createPipeline(path.join(dir, "tsconfig.json"), { strict: true });
      const found = [...pipeline.transform(file).diagnostics, ...pipeline.strictTypecheck()];
      expect(found.map((d) => d.code)).toEqual(Array(6).fill(9228));
      const server = new TsServer(dir, writePluginProbe(dir));
      try {
        server.open(file);
        const shown = await server.semanticDiagnostics(file);
        expect(shown.map((d) => `${d.start.line} ${d.code}`)).toEqual(
          [3, 3, 8, 10, 13, 15].map((line) => `${line} 9228`)
        );
      } finally {
        await server.exit();
      }
    },
    CLI_TIMEOUT
  );

  it(
    "builds a node10 project without such a call",
    async () => {
      const { cli, dir, write } = project(
        "node10-plain",
        {
          "money.ts": `import "typesugar/required";
/** @opaque number */
export interface Money { value: number; plus(other: Money): Money; }
export const Money = (n: number): Money => n as unknown as Money;
export function plus(a: Money, b: Money): Money {
  return Money((a as unknown as number) + (b as unknown as number));
}
`,
          "a.ts": `import "typesugar/required";
import { comptime } from "typesugar";
import { None, Some, type Option } from "@typesugar/fp";
import { Money } from "./money";
const some: Option<number> = Some(comptime(() => 1 + 1));
console.log(some, None, Money(1).plus(Money(2)).value);
`,
        },
        { options: node10 }
      );
      write("package.json", "{}");
      const runs = await Promise.all([cli("check"), cli("build")]);
      for (const { output } of runs) expect(output).not.toMatch(/error|TS\d/);
      const built = path.join(dir, "out", "a.js");
      expect(execFileSync(process.execPath, [built], { encoding: "utf8" })).toBe("2 null 3\n");
    },
    CLI_TIMEOUT
  );
});

/** A package whose `import` and `require` conditions lead to other files: `<entry>.d.mts` and `.d.cts`. */
function dualPackage(dir: string, name: string, texts: Record<string, string>): void {
  const root = path.join(dir, "node_modules", name);
  fs.mkdirSync(root, { recursive: true });
  const exports: Record<string, object> = {};
  for (const entry of new Set(Object.keys(texts).map((file) => file.split(".")[0]))) {
    const condition = (m: "m" | "c") => ({
      types: `./${entry}.d.${m}ts`,
      default: `./${entry}.${m}js`,
    });
    exports[entry === "index" ? "." : `./${entry}`] = {
      import: condition("m"),
      require: condition("c"),
    };
  }
  const manifest = { name, version: "1.0.0", exports };
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(manifest));
  for (const [file, text] of Object.entries(texts)) fs.writeFileSync(path.join(root, file), text);
}

describe.skipIf(!hasBuild)("a CommonJS project finds instances where its imports lead", () => {
  const TYPECLASS = "/** @typeclass */\nexport interface Unit<A> { unit(): A }\n";
  /** `name`, an instance for `number`, in the files for `import` and for `require`. */
  const instance = (name: string, value: number, from?: string) => ({
    ts: `${from ? `import type { Unit } from "${from}";\n` : TYPECLASS}/** @impl */\nexport declare const ${name}: Unit<number>;\n`,
    js: `{ unit: () => ${value} }`,
  });
  const [ofImport, ofRequire] = [instance("byImport", 1), instance("byRequire", 2)];
  const own = {
    "index.d.mts": ofImport.ts,
    "index.mjs": `export const byImport = ${ofImport.js};\n`,
    "index.d.cts": ofRequire.ts,
    "index.cjs": `exports.byRequire = ${ofRequire.js};\n`,
  };
  const USE = `import "typesugar/required";
import { summon } from "typesugar";
import type { Unit } from "PACKAGE";
export const one = summon<Unit<number>>();
console.log(one.unit());
`;

  /** What `a.ts` prints, and its code. */
  async function build(
    name: string,
    from: string,
    install: (dir: string) => void
  ): Promise<{ printed: string; code: string }> {
    const { cli, dir, write } = project(name, { "a.ts": USE.replace("PACKAGE", from) });
    write("package.json", `{ "type": "commonjs", "private": true }`);
    install(dir);
    const { output } = await cli("build");
    expect(output).not.toMatch(/error|warning/);
    const built = path.join(dir, "out", "a.js");
    return {
      printed: execFileSync(process.execPath, [built], { encoding: "utf8" }),
      code: fs.readFileSync(built, "utf8"),
    };
  }

  it(
    "in the entry of the typeclass's package",
    async () => {
      const { printed, code } = await build("cjs-own", "units", (dir) =>
        dualPackage(dir, "units", own)
      );
      expect(code).toContain("byRequire");
      expect(printed).toBe("2\n");
    },
    CLI_TIMEOUT
  );

  it(
    "in the /instances entry of a package that it imports the typeclass through",
    async () => {
      const { printed, code } = await build("cjs-through", "hub", (dir) => {
        dualPackage(dir, "hub", {
          "index.d.mts": `export type { Unit } from "units";\nexport type {} from "./instances.mjs";\n`,
          "index.mjs": "export {};\n",
          "index.d.cts": `export type { Unit } from "units";\nexport type {} from "./instances.cjs";\n`,
          "index.cjs": "",
          "instances.d.mts": `export { byImport } from "units";\n`,
          "instances.mjs": `export { byImport } from "units";\n`,
          "instances.d.cts": `export { byRequire } from "units";\n`,
          "instances.cjs": `exports.byRequire = require("units").byRequire;\n`,
        });
        // Only `hub` can import it, as with pnpm.
        dualPackage(path.join(dir, "node_modules", "hub"), "units", own);
      });
      expect(code).toContain('require("hub/instances")');
      expect(code).toContain("byRequire");
      expect(printed).toBe("2\n");
    },
    CLI_TIMEOUT
  );
});
