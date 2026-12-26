/**
 * `"module": "commonjs"` under bundler resolution, its default: TypeScript reads a package's
 * `require` types, so typesugar has to look there too for what an erased method becomes.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";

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
