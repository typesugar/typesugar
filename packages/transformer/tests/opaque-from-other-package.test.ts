/**
 * Methods of an `@opaque` type of a package that no file of the project imports: its values come
 * from another package, whose types name this one. The call becomes one of the type's function, by
 * an import that the project can resolve; where there is none, it is an error at the call.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { createPipeline } from "../src/pipeline.js";
import { CLI_TIMEOUT, cliProjects, found, hasBuild } from "./cli-project.js";

const project = cliProjects();

/** The declarations and JavaScript of an amount with a method, `doubled`. */
const amount = (name: string) => ({
  types: `/** @opaque number */
export interface ${name} { doubled(): number }
export declare function doubled(self: ${name}): number;
`,
  js: `export const doubled = (self) => self * 2;\n`,
});

interface Installed {
  types: string;
  js: string;
  version?: string;
  /** More files, by name. */
  more?: Record<string, string>;
}

function install(dir: string, name: string, { types, js, version, more = {} }: Installed): void {
  const folder = path.join(dir, "node_modules", name);
  fs.mkdirSync(folder, { recursive: true });
  const exports = { ".": { types: "./index.d.ts", default: "./index.js" } };
  const manifest = { name, version: version ?? "1.0.0", type: "module", exports };
  const texts = { "index.d.ts": types, "index.js": js, ...more };
  for (const [file, text] of Object.entries(texts)) fs.writeFileSync(path.join(folder, file), text);
  fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify(manifest));
}

const GUARD = `import "typesugar/required";\n`;

describe.skipIf(!hasBuild)("a method of an @opaque type that no file imports", () => {
  it(
    "is a call of its function, by the package or by a relative path",
    async () => {
      const weight = amount("Weight");
      const { cli, dir, write } = project("named", {
        "a.ts": `${GUARD}import { cash } from "till";
import { cup } from "bank";
import { load } from "./scale.js";
console.log(cash.doubled(), cup.doubled(), load.doubled());
`,
        "weight.d.ts": weight.types,
        "scale.d.ts": `import type { Weight } from "./weight.js";\nexport declare const load: Weight;\n`,
      });
      install(dir, "money", amount("Money"));
      install(dir, "till", {
        types: `import type { Money } from "money";\nexport declare const cash: Money;\n`,
        js: `export const cash = 1;\n`,
      });
      // The file that declares the type has no entry of its own.
      const coin = amount("Coin");
      install(dir, "coins", {
        types: `export { type Coin, doubled } from "./coin.js";\n`,
        js: `export * from "./coin.js";\n`,
        more: { "coin.d.ts": coin.types, "coin.js": coin.js },
      });
      install(dir, "bank", {
        types: `import type { Coin } from "coins";\nexport declare const cup: Coin;\n`,
        js: `export const cup = 2;\n`,
      });
      const [checked, built] = await Promise.all([cli("check", "--check=expanded"), cli("build")]);
      expect(checked.output).not.toMatch(/TS\d/);
      expect(built.output).not.toMatch(/TS\d/);
      write("out/package.json", `{ "type": "module" }`);
      write("out/weight.js", weight.js);
      write("out/scale.js", `export const load = 3;\n`);
      const run = execFileSync(process.execPath, [path.join(dir, "out/a.js")], {
        encoding: "utf8",
      });
      expect(run).toBe("2 4 6\n");
    },
    CLI_TIMEOUT
  );

  it(
    "is an error that says what to do, where the project can't import the function",
    async () => {
      const { cli, dir, write } = project(
        "unnamed",
        {
          "a.ts": `${GUARD}import { cash, euro, cup } from "till";
export const all = [
  cash.doubled(),
  euro.doubled(),
  cup.doubled(),
  load.doubled(),
];
import { load } from "scale";
`,
        },
        { options: { paths: { scale: ["./types/scale.d.ts"] } } }
      );
      fs.mkdirSync(path.join(dir, "types"));
      write("types/weight.d.ts", amount("Weight").types);
      write(
        "types/scale.d.ts",
        `import type { Weight } from "./weight.js";\nexport declare const load: Weight;\n`
      );
      const till = path.join(dir, "node_modules/till");
      install(dir, "till", {
        types: `import type { Money } from "money";
import type { Rate } from "rates";
import type { Coin } from "coins";
export declare const cash: Money;
export declare const euro: Rate;
export declare const cup: Coin;
`,
        js: `export const cash = 1, euro = 2, cup = 3;\n`,
      });
      install(till, "money", amount("Money"));
      install(till, "rates", amount("Rate"));
      install(dir, "rates", { ...amount("Rate"), version: "2.0.0" });
      const coin = amount("Coin");
      install(dir, "coins", {
        types: `export type { Coin } from "./coin.js";\n`,
        js: "",
        more: { "coin.d.ts": coin.types, "coin.js": coin.js },
      });
      const runs = await Promise.all([
        cli("check"),
        cli("check", "--check=expanded"),
        cli("build"),
      ]);
      for (const { output, failed } of runs) {
        expect(failed).toBe(true);
        const places = ["4,8", "5,8", "6,7", "7,8"];
        expect(found(output)).toEqual(places.map((place) => `a.ts(${place}) TS9228`));
        expect(output).toContain(`it is in 'money', which this project can't import`);
        expect(output).toContain(`Add 'money' to the dependencies in package.json`);
        expect(output).toContain(
          `this project has another copy of 'rates' than the one that 'Rate' comes from`
        );
        expect(output).toContain(`no entry of 'coins' exports it`);
        expect(output).toMatch(/no import of this project leads to '.*weight\.d\.ts'/);
      }
    },
    CLI_TIMEOUT
  );

  it("is expanded again by a bundler when another file's import begins or stops to lead to it", () => {
    const { dir, write } = project("bundled", {
      "a.ts": `${GUARD}import { cash } from "till";\nexport const all = cash.doubled();\n`,
      "b.ts": "",
    });
    install(dir, "till", {
      types: `import type { Money } from "money";\nexport declare const cash: Money;\n`,
      js: "",
    });
    install(path.join(dir, "node_modules/till"), "money", amount("Money"));
    const pipeline = createPipeline(path.join(dir, "tsconfig.json"), {});
    const expanded = (b: string) => {
      write("b.ts", b);
      pipeline.invalidate(path.join(dir, "b.ts"));
      const { code, diagnostics } = pipeline.transform(path.join(dir, "a.ts"));
      return [code.includes("doubled(cash)"), ...diagnostics.map((d) => d.code)];
    };
    const plain = "export const one = 1;\n";
    expect(expanded(plain)).toEqual([false, 9228]);
    const leads = `import "./node_modules/till/node_modules/money/index.js";\n`;
    expect(expanded(leads + plain)).toEqual([true]);
    expect(expanded(plain)).toEqual([false, 9228]);
  });
});
