/**
 * Methods of an `@opaque` type of a package that no file of the project imports: its values come
 * from another package, whose types name this one. The call becomes one of the type's function, by
 * an import that the project can resolve; where there is none, it is an error at the call.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import { createPipeline, transformCode } from "../src/pipeline.js";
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
  /** The conditions of its one entry; both of a type's declarations and of its JavaScript. */
  exports?: object;
  /** More entries. */
  entries?: Record<string, object>;
  /** More files, by name. */
  more?: Record<string, string>;
}

function install(dir: string, name: string, library: Installed): void {
  const { types, js, version, exports, entries, more = {} } = library;
  const folder = path.join(dir, "node_modules", name);
  fs.mkdirSync(folder, { recursive: true });
  const manifest = {
    ...{ name, version: version ?? "1.0.0", type: "module" },
    exports: { ".": exports ?? { types: "./index.d.ts", default: "./index.js" }, ...entries },
  };
  const texts = { "index.d.ts": types, "index.js": js, ...more };
  for (const [file, text] of Object.entries(texts)) fs.writeFileSync(path.join(folder, file), text);
  fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify(manifest));
}

/** For ES modules alone. */
const IMPORT_ONLY = { import: { types: "./index.d.ts", default: "./index.js" } };

const run = (dir: string, file: string): string =>
  execFileSync(process.execPath, [path.join(dir, "out", file)], { encoding: "utf8" });

const GUARD = `import "typesugar/required";\n`;

describe.skipIf(!hasBuild)("a method of an @opaque type that no file imports", () => {
  it(
    "is a call of its function, by the package or by a relative path",
    async () => {
      const weight = amount("Weight");
      const { cli, dir, write } = project("named", {
        // CommonJS can't import `money`; the file after it can.
        "0.cts": `export const zero = 0;\n`,
        "a.ts": `${GUARD}import { cash } from "till";
import { cup } from "bank";
import { load } from "./scale.js";
console.log(cash.doubled(), cup.doubled(), load.doubled());
`,
        "weight.d.ts": weight.types,
        "scale.d.ts": `import type { Weight } from "./weight.d.ts";\nexport declare const load: Weight;\n`,
      });
      install(dir, "money", { ...amount("Money"), exports: IMPORT_ONLY });
      install(dir, "till", {
        types: `import type { Money } from "money";\nexport declare const cash: Money;\n`,
        js: `export const cash = 1;\n`,
      });
      // The file that declares the type has no entry of its own, and a function that none exports.
      const coin = amount("Coin");
      install(dir, "coins", {
        types: `export { type Coin, doubled } from "./coin.js";\n`,
        js: `export * from "./coin.js";\n`,
        more: {
          "coin.d.ts": `${coin.types}export declare function internal(self: Coin): void;\n`,
          "coin.js": coin.js,
        },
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
      expect(run(dir, "a.js")).toBe("2 4 6\n");
    },
    CLI_TIMEOUT
  );

  it(
    "has its import after those of the project's files, which it may depend on",
    async () => {
      const weight = amount("Weight");
      const { cli, dir, write } = project("cycle", {
        "a.ts": `${GUARD}import { load } from "./scale.js";\nconsole.log(load.doubled());\n`,
        "scale.ts": `import type { Weight } from "./weight.js";
import { unit } from "./weight.js";
export const two = 2;
export const load: Weight = unit();
`,
        "weight.d.ts": `${weight.types}export declare function unit(): Weight;\n`,
      });
      const built = await cli("build");
      expect(built.output).not.toMatch(/TS\d/);
      write("out/package.json", `{ "type": "module" }`);
      // Started first, it would start `scale.js`, which needs a `unit` that isn't there yet.
      write(
        "out/weight.js",
        `import { two } from "./scale.js";
export const unit = () => 3;
export const doubled = (self) => self * two;
`
      );
      expect(run(dir, "a.js")).toBe("6\n");
    },
    CLI_TIMEOUT
  );

  it(
    "is an error that says what to do, where a file can't import the function",
    async () => {
      const files = ["a.ts", "b/b.ts", "c.cts", "d.ts"];
      const options = { paths: { scale: ["./types/scale.d.ts"] } };
      const { cli, dir, write } = project("unnamed", {}, { files, options });
      for (const folder of ["b", "types"]) fs.mkdirSync(path.join(dir, folder));
      write(
        "a.ts",
        `${GUARD}import { cash, euro, cup, tip } from "till";
console.log(
  cash.doubled(),
  euro.doubled(),
  cup.doubled(),
  tip.doubled(),
);
`
      );
      const tips = `${GUARD}import { tip } from "till";\nconsole.log(tip.doubled());\n`;
      write("b/package.json", `{ "type": "module", "private": true, "name": "b" }`);
      write("b/b.ts", tips);
      write("c.cts", tips);
      const load = `${GUARD}import { load } from "scale";\nexport const all = load.doubled();\n`;
      write("d.ts", load);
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
import type { Tip } from "tips";
export declare const cash: Money;
export declare const euro: Rate;
export declare const cup: Coin;
export declare const tip: Tip;
`,
        js: `export const cash = 1, euro = 2, cup = 3, tip = 4;\n`,
      });
      install(till, "money", amount("Money"));
      install(till, "rates", amount("Rate"));
      // The same version, and another copy all the same.
      install(dir, "rates", amount("Rate"));
      const coin = amount("Coin");
      const coins = (entry: string): void =>
        install(dir, "coins", {
          types: entry,
          js: `export * from "./coin.js";\n`,
          more: { "coin.d.ts": coin.types, "coin.js": coin.js },
        });
      coins(`export type * from "./coin.js";\n`);
      install(dir, "tips", { ...amount("Tip"), exports: IMPORT_ONLY });
      install(path.join(dir, "b"), "tips", { ...amount("Tip"), version: "2.0.0" });

      const runs = await Promise.all([
        cli("check"),
        cli("check", "--check=expanded"),
        cli("build"),
      ]);
      for (const { output, failed } of runs) {
        expect(failed).toBe(true);
        const places = ["a.ts(4,8)", "a.ts(5,8)", "a.ts(6,7)", "b.ts(3,17)", "c.cts(3,17)"];
        expect(found(output)).toEqual([...places, "d.ts(3,25)"].map((place) => `${place} TS9228`));
        expect(output).toContain(`it is in 'money', which isn't installed for this file`);
        expect(output).toContain(`Add 'money' to the dependencies in package.json`);
        const copies = (name: string, a: string, b: string) =>
          expect(output.replaceAll(`${dir}/`, "")).toContain(
            `from the copy of '${name}' in '${a}', and this file would import the one in '${b}'`
          );
        copies("rates", "node_modules/till/node_modules/rates", "node_modules/rates");
        copies("tips", "node_modules/tips", "b/node_modules/tips");
        expect(output).toContain(`no entry of 'coins' that this project loads exports it`);
        expect(output).toContain(`the "exports" of 'tips' have nothing for a CommonJS module`);
        expect(output).toMatch(/no relative import of this project leads to '.*weight\.d\.ts'/);
      }

      // What each of them says to do.
      const inTill = path.join(till, "node_modules");
      fs.renameSync(path.join(inTill, "money"), path.join(dir, "node_modules/money"));
      fs.rmSync(path.join(inTill, "rates"), { recursive: true });
      fs.rmSync(path.join(dir, "b/node_modules"), { recursive: true });
      coins(`export * from "./coin.js";\n`);
      write(
        "d.ts",
        `import type { Weight } from "./types/weight.d.ts";\n${load}export type W = Weight;\n`
      );
      fs.renameSync(path.join(dir, "c.cts"), path.join(dir, "c.mts"));
      const config = fs.readFileSync(path.join(dir, "tsconfig.json"), "utf8");
      write("tsconfig.json", config.replace("c.cts", "c.mts"));
      const built = await cli("build");
      expect(built.output).not.toMatch(/TS\d/);
      write("out/package.json", `{ "type": "module" }`);
      expect(["a.js", "b/b.js", "c.mjs"].map((file) => run(dir, file))).toEqual([
        "2 4 6 8\n",
        "8\n",
        "8\n",
      ]);
    },
    CLI_TIMEOUT
  );

  it("is expanded again by a bundler when another file's import begins or stops to lead to it", () => {
    const { dir, write } = project(
      "bundled",
      {
        "a.ts": `${GUARD}import { load } from "scale";\nexport const all = load.doubled();\n`,
        "b.ts": "",
        "weight.d.ts": amount("Weight").types,
        "scale.d.ts": `import type { Weight } from "./weight.js";\nexport declare const load: Weight;\n`,
      },
      { files: ["a.ts", "b.ts"], options: { paths: { scale: ["./scale.d.ts"] } } }
    );
    const pipeline = createPipeline(path.join(dir, "tsconfig.json"), {});
    const [a, b] = [path.join(dir, "a.ts"), path.join(dir, "b.ts")];
    const expanded = (text: string) => {
      write("b.ts", text);
      pipeline.invalidate(b);
      const { code, diagnostics } = pipeline.transform(a);
      return [code.includes("doubled(load)"), ...diagnostics.map((d) => d.code)];
    };
    const restsOn = (text: string) => pipeline.getDependents(b, text).has(a);
    const plain = "export const one = 1;\n";
    expect(expanded(plain)).toEqual([false, 9228]);
    const leads = `import type { Weight } from "./weight.js";\nexport type W = Weight;\n`;
    expect(restsOn(leads + plain)).toBe(true);
    expect(expanded(leads + plain)).toEqual([true]);
    expect(restsOn(`${leads}export const two = 2;\n`)).toBe(false);
    expect(restsOn(plain)).toBe(true);
    expect(expanded(plain)).toEqual([false, 9228]);
  });

  it(
    "is looked at again by a cached run and a bundler, when an install has the import lead elsewhere",
    async () => {
      const { cli, dir, write } = project("installed", {}, { files: ["app/a.ts"] });
      fs.mkdirSync(path.join(dir, "app"));
      write("app/a.ts", `${GUARD}import { cash } from "till";\nconsole.log(cash.doubled());\n`);
      write("app/package.json", `{ "type": "module", "private": true }`);
      install(dir, "money", amount("Money"));
      install(dir, "till", {
        types: `import type { Money } from "money";\nexport declare const cash: Money;\n`,
        js: `export const cash = 1;\n`,
      });
      const pipeline = createPipeline(path.join(dir, "tsconfig.json"), {});
      const codes = () =>
        pipeline.transform(path.join(dir, "app/a.ts")).diagnostics.map((d) => d.code);
      expect(codes()).toEqual([]);
      expect((await cli("run", "app/a.ts")).output).toBe("2\n");

      install(path.join(dir, "app"), "money", { ...amount("Money"), version: "2.0.0" });
      pipeline.invalidate(path.join(dir, "app/node_modules/money/package.json"));
      expect(codes()).toEqual([9228]);
      expect((await cli("run", "app/a.ts")).output).toContain("TS9228");

      fs.rmSync(path.join(dir, "app/node_modules"), { recursive: true });
      pipeline.invalidate(path.join(dir, "app/node_modules/money/package.json"));
      expect(codes()).toEqual([]);
      expect((await cli("run", "app/a.ts")).output).toBe("2\n");
    },
    CLI_TIMEOUT
  );
});

describe("the import of an @opaque type's function", () => {
  const TILL = {
    types: `import type { Money } from "money";\nexport declare const cash: Money;\n`,
    js: `export const cash = 1;\n`,
  };
  const USE = `${GUARD}import { cash } from "till";\nconsole.log(cash.doubled());\n`;

  /** The code of `file`, and what was reported: the code, the note and the first help. */
  function expand(
    name: string,
    file: string,
    text: string,
    libraries: Record<string, Installed>,
    options: object = {}
  ) {
    const { dir } = project(name, { [file]: text }, { options });
    for (const [library, installed] of Object.entries(libraries)) install(dir, library, installed);
    const pipeline = createPipeline(path.join(dir, "tsconfig.json"), {});
    const { code, diagnostics } = pipeline.transform(path.join(dir, file));
    return { code, said: diagnostics.map((d) => `TS${d.code} ${d.message}`).join("\n") };
  }

  it("isn't from an entry with another function of the name in an earlier `export *`", () => {
    const stars = (...from: string[]) => ({
      types: `${from.map((f) => `export * from "./${f}.js";\n`).join("")}export type { Money } from "./coin.js";\n`,
      js: "",
      more: { "coin.d.ts": amount("Money").types, "other.d.ts": amount("Other").types },
    });
    const both = expand("stars", "a.ts", USE, { till: TILL, money: stars("other", "coin") });
    expect(both.said).toContain("no entry of 'money' that this project loads exports it");
    const one = expand("star", "a.ts", USE, { till: TILL, money: stars("coin") });
    expect(one.said).toBe("");
    expect(one.code).toContain(`import { doubled } from "money"`);
  });

  it("isn't by an entry with types alone, nor by an import of the other module format", () => {
    const { code, said } = expand("types-only", "a.ts", USE, {
      till: TILL,
      money: {
        types: `export * from "./coin.js";\n`,
        js: "",
        entries: { "./coin": { types: "./coin.d.ts" } },
        more: { "coin.d.ts": amount("Money").types },
      },
    });
    expect(said).toBe("");
    expect(code).toContain(`import { doubled } from "money"`);

    const asked = `${GUARD}import type { Money } from "money" with { "resolution-mode": "import" };
export const twice = (m: Money) => m.doubled();\n`;
    const money = { ...amount("Money"), exports: IMPORT_ONLY };
    expect(expand("mode", "a.cts", asked, { money }).said).toContain(
      `the "exports" of 'money' have nothing for a CommonJS module`
    );
  });

  it("has a reason of its own where the module format isn't it", () => {
    const till = { ...TILL, types: TILL.types.replace(`"money"`, `"../money/index.js"`) };
    const money = {
      ...amount("Money"),
      exports: { node: { types: "./index.d.ts", default: "./index.js" } },
    };
    const options = { module: "ESNext", moduleResolution: "bundler" };
    expect(expand("no-entry", "a.ts", USE, { till, money }, options).said).toContain(
      "none of the entries of 'money' that typesugar tried leads to it"
    );
  });

  it("names an entry that the project doesn't load", () => {
    const { said } = expand("unread", "a.ts", USE, {
      till: { ...TILL, types: TILL.types.replace(`"money"`, `"money/types"`) },
      money: {
        types: `export * from "./coin.js";\n`,
        js: "",
        entries: { "./types": { types: "./types.d.ts", default: "./index.js" } },
        more: {
          "coin.d.ts": amount("Money").types,
          "types.d.ts": `export type { Money } from "./coin.js";\n`,
        },
      },
    });
    expect(said).toContain("Import 'money' in this file, if it exports 'doubled'");
  });

  it("isn't for a union that no single call takes, which is an error", () => {
    const text = `${GUARD}import type { Money, Coin, Box } from "money";
export const either = (x: Money | Coin) => x.doubled();
export const boxes = (x: Box<number> | Box<string>) => x.list();
export const one = (x: Box<number>) => x.list();\n`;
    const money = {
      types: `import type { Coin } from "coins";
export type { Coin };
${amount("Money").types}/** @opaque A */
export interface Box<A> { list(): A[] }
export declare function list<A>(self: Box<A>): A[];\n`,
      js: "",
    };
    const { code, said } = expand("unions", "a.ts", text, { money, coins: amount("Coin") });
    expect(said.match(/^TS\d+/gm)).toEqual(["TS9228", "TS9228"]);
    // The checker lists the two in the order that it came across them.
    expect(said).toMatch(
      /'(Money' and 'Coin|Coin' and 'Money)' each have a function of their own for '\.doubled\(\)'/
    );
    expect(said).toContain("no single call of 'list'");
    expect(code).toContain("one = (x: Box<number>) => list(x)");
  });

  it("is found in files that only the caller has", () => {
    const text = `${GUARD}import { cash } from "till";\nimport "./b.js";\nconsole.log(cash.doubled());\n`;
    const dir = path.resolve("/nowhere/only-in-memory");
    const manifest = JSON.stringify({
      type: "module",
      exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
    });
    const files = new Map(
      Object.entries({
        "a.ts": text,
        "b.ts": `import type { Money } from "money";\nexport type M = Money;\n`,
        "package.json": `{ "type": "module" }`,
        "node_modules/till/package.json": manifest.replace("{", `{ "name": "till", `),
        "node_modules/till/index.d.ts": TILL.types,
        "node_modules/money/package.json": manifest.replace("{", `{ "name": "money", `),
        "node_modules/money/index.d.ts": `export * from "./coin.js";\n`,
        "node_modules/money/coin.d.ts": amount("Money").types,
      }).map(([file, content]) => [path.join(dir, file), content])
    );
    const { code, diagnostics } = transformCode(text, {
      fileName: path.join(dir, "a.ts"),
      compilerOptions: {
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        types: [],
      },
      readFile: (file) => files.get(path.normalize(file)) ?? ts.sys.readFile(file),
      fileExists: (file) => files.has(path.normalize(file)) || ts.sys.fileExists(file),
    });
    expect(diagnostics).toEqual([]);
    expect(code).toContain(`import { doubled } from "money"`);
  });
});
