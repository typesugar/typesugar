/** As cli-watch-errors.test.ts, for what a package or an import that a macro wrote brings in. */

import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { hasBuild } from "./cli-project.js";
import {
  FILES,
  GUARD,
  POINT,
  type Typescript,
  at,
  begin,
  check,
  checked,
  cleanUp,
  codes,
  dir,
  outputs,
  startWatch,
  write,
} from "./watched-project.js";

/**
 * A project whose `use.ts` has a macro call that becomes `(null! as import("../gen/hidden").H)`.
 * Nothing else leads to `gen`. Its files are `gen`, and `deep.ts`.
 */
function beginWithHidden(gen: Record<string, string>, typescript: Typescript): void {
  begin({ noEmit: true, rootDir: "." }, { ...typescript, files: {} });
  const writeAll = (folder: string, texts: Record<string, string>): void => {
    fs.mkdirSync(path.join(dir, folder));
    for (const [name, text] of Object.entries(texts)) {
      fs.writeFileSync(path.join(dir, folder, name), text);
    }
  };
  const exports = {
    ".": { types: "./index.d.ts" },
    "./macros": "./macros.cjs",
    "./package.json": "./package.json",
  };
  writeAll("node_modules/typed", {
    "package.json": JSON.stringify({
      name: "typed",
      version: "1.0.0",
      typesugar: { macros: "./macros" },
      exports,
    }),
    "index.d.ts": "export declare function typed(): any;\n",
    "macros.cjs": `const ts = require("typescript"), f = ts.factory;
const type = f.createImportTypeNode(f.createLiteralTypeNode(f.createStringLiteral("../gen/hidden")), undefined, f.createIdentifier("H"));
const expand = () => f.createParenthesizedExpression(f.createAsExpression(f.createNonNullExpression(f.createNull()), type));
exports.__typesugar_macros__ = [{ kind: "expression", name: "typed", module: "typed", description: "", expand }];
`,
  });
  fs.writeFileSync(
    path.join(dir, ".typesugarrc.json"),
    JSON.stringify({ security: { allowedMacroPackages: ["typed"] } })
  );
  writeAll("gen", gen);
  write("use.ts", `${GUARD}import { typed } from "typed";\nexport const s: string = typed().v;\n`);
  write("deep.ts", "export type D = string;\n");
}

describe.runIf(hasBuild)("typesugar watch reports what check would", () => {
  afterEach(cleanUp);

  it.each([
    { args: [] },
    { args: ["--strict"] },
    { args: [], with7: true },
    { args: [], asks7: true },
  ])(
    "in the source of a linked package: %j",
    async ({ args, ...typescript }: { args: string[]; with7?: boolean; asks7?: boolean }) => {
      begin({ noUnusedLocals: true }, { ...typescript, files: {} });
      const lib = path.join(dir, "lib");
      fs.mkdirSync(lib);
      fs.mkdirSync(at("node_modules"));
      fs.symlinkSync(lib, at("node_modules/lib"), "dir");
      const text = `${GUARD}import "@typesugar/std/syntax/do";
import { summon } from "typesugar";
import { Eq } from "@typesugar/std";
/** @derive(Eq) */
${POINT}export const origin: Point = { x: 0 };
export const list = seq: { a << [1, 2] } yield: { a + 1 };
export const isSame = summon<Eq<Point>>().equals(origin, origin);
`;
      fs.writeFileSync(path.join(lib, "index.ts"), text);
      write("app.ts", `export { isSame } from "lib";\n`);
      const watch = startWatch(args);
      await watch.expect([]);
      const broken = `${text}export const wrong: string = 1;\nsummon<Eq<RegExp>>();\n`;
      fs.writeFileSync(path.join(lib, "index.ts"), broken);
      await watch.expect(["index.ts TS2322", "index.ts TS9001"]);
      write("app.ts", `export { list } from "lib";\n`);
      await watch.expect(["index.ts TS2322", "index.ts TS9001"]);
      fs.writeFileSync(path.join(lib, "index.ts"), text);
      await watch.expect([]);
    },
    120_000
  );

  it.each([
    ["at once, where a file imports it", `import "money";\n`, ["other.ts TS2882"], false],
    ["at the next edit, where none does", "export {};\n", [], true],
  ])(
    "where the project gets a link that only a package had: %s",
    async (_, other, errors, isEdited) => {
      begin({}, { files: {} });
      const folderOf = (name: string): string => at(`node_modules/.store/${name}/node_modules`);
      const put = (name: string, text: string): void => {
        const folder = path.join(folderOf(name), name);
        fs.mkdirSync(folder, { recursive: true });
        const manifest = JSON.stringify({ name, types: "i.d.ts" });
        fs.writeFileSync(path.join(folder, "package.json"), manifest);
        fs.writeFileSync(path.join(folder, "i.d.ts"), text);
      };
      const link = (name: string, folder: string): void =>
        fs.symlinkSync(path.join(folderOf(name), name), path.join(folder, name), "junction");
      put(
        "money",
        `/** @typeclass */
export interface Label<A> { of(a: A): string }
/** @impl Label<string> */
export declare const plain: Label<string>;
`
      );
      put("till", `export type { Label } from "money";\n`);
      link("money", folderOf("till"));
      link("till", at("node_modules"));
      write(
        "main.ts",
        `${GUARD}import { summon } from "typesugar";
import type { Label } from "till";
export const label = summon<Label<string>>();
`
      );
      write("other.ts", other);
      const watch = startWatch();
      await watch.expect(["main.ts TS9001", ...errors]);
      link("money", at("node_modules"));
      checked.clear(); // It doesn't look at `node_modules`.
      if (isEdited) write("other.ts", `${other}// edited\n`);
      await watch.expect([]);
      expect(outputs()["main.js"]).toContain("label = plain");
    },
    60_000
  );

  it("where only another file imports the package that has the instance (PEP-073)", async () => {
    begin({});
    for (const name of Object.keys(FILES)) fs.rmSync(at(name));
    const lib = path.join(dir, "lib");
    const inLib = (name: string, text: string): void =>
      fs.writeFileSync(path.join(lib, name), text);
    fs.mkdirSync(lib);
    fs.mkdirSync(at("node_modules"));
    fs.symlinkSync(lib, at("node_modules/lib"), "dir");
    const exports = { ".": "./index.ts", "./tc": "./tc.ts" };
    inLib("package.json", JSON.stringify({ name: "lib", type: "module", exports }));
    inLib("tc.ts", `${GUARD}/** @typeclass */ export interface Label<A> { of(): string }\n`);
    const plain = (tag: string): string =>
      `${GUARD}${tag}export const plain: import("./tc.js").Label<string> = { of: () => "" };\n`;
    inLib("index.ts", plain("/** @impl */ "));
    write(
      "main.ts",
      `${GUARD}import { summon } from "typesugar";
import type { Label } from "lib/tc";
export const label = summon<Label<string>>();
`
    );
    write("other.ts", "export const z = 1;\n");
    const watch = startWatch();
    const step = async (expected: string[]): Promise<void> => {
      const [report, fresh] = await Promise.all([watch.settled(), check()]);
      expect(codes(report)).toEqual(expected);
      expect(report).toEqual(fresh);
      checked.clear();
    };
    await step(["main.ts TS9001"]);
    write("other.ts", 'export * from "lib";\n');
    await step([]);
    expect(outputs()["main.js"]).toContain("label = plain");
    inLib("index.ts", plain(""));
    await step(["main.ts TS9001"]);
    inLib("index.ts", plain("/** @impl */ "));
    await step([]);
    write("other.ts", "export const z = 1;\n");
    await step(["main.ts TS9001"]);
  }, 60_000);

  it("where only another file imports a package that has the same method (PEP-073)", async () => {
    begin({});
    for (const name of Object.keys(FILES)) fs.rmSync(at(name));
    const pretty = at("node_modules/pretty");
    fs.mkdirSync(pretty, { recursive: true });
    const manifest = { name: "pretty", version: "1.0.0", types: "index.d.ts" };
    fs.writeFileSync(path.join(pretty, "package.json"), JSON.stringify(manifest));
    fs.writeFileSync(
      path.join(pretty, "index.d.ts"),
      `/** @typeclass */ export interface Pretty<A> { show(a: A): string }
/** @impl */ export declare const prettyNumber: Pretty<number>;
export declare const other: number;
`
    );
    const main = (imports: string): string =>
      `${GUARD}import { extend } from "typesugar";\n${imports}export const text = extend(5).show();\n`;
    const b = 'export { other } from "pretty";\n';
    write("main.ts", main(""));
    write("b.ts", b);
    const watch = startWatch();
    const step = async (expected: string[]): Promise<void> => {
      const [report, fresh] = await Promise.all([watch.settled(), check()]);
      expect(codes(report)).toEqual(expected);
      expect(report).toEqual(fresh);
      checked.clear();
      if (expected.length === 0) expect(outputs()["main.js"]).toContain("showNumber.show(5)");
    };
    await step([]);
    write("main.ts", main('import "pretty";\n'));
    await step(["main.ts TS9999"]);
    write("main.ts", main(""));
    await step([]);
    fs.rmSync(at("b.ts"));
    await step([]);
    write("b.ts", b);
    await step([]);
  }, 60_000);

  it("where another file has the instance that a module exports by name (PEP-073)", async () => {
    begin({});
    for (const name of Object.keys(FILES)) fs.rmSync(at(name));
    const caseless = (tag: string): string =>
      `${GUARD}import type { Eq } from "typesugar";
${tag}export const caseless: Eq<string> = { equals: () => true, notEquals: () => false };
`;
    write("deep.ts", caseless("/** @impl */ "));
    write("instances.ts", 'export { caseless } from "./deep.js";\n');
    write(
      "main.ts",
      `${GUARD}import { summon, type Eq } from "typesugar";
import { caseless } from "./instances.js";
void caseless;
export const eq = summon<Eq<string>>();
`
    );
    const watch = startWatch();
    const step = async (expected: string[], used: string): Promise<void> => {
      const [report, fresh] = await Promise.all([watch.settled(), check()]);
      expect(codes(report)).toEqual(expected);
      expect(report).toEqual(fresh);
      expect(outputs()["main.js"]).toContain(`eq = ${used}`);
    };
    await step([], "caseless");
    write("deep.ts", caseless(""));
    await step(["main.ts TS9054"], "eqString");
    write("deep.ts", caseless("/** @impl */ "));
    await step([], "caseless");
  }, 60_000);

  it.each([{ with7: true as const }, { asks7: true as const }])(
    "after an edit to a file that only a macro's output imports: %j",
    async (typescript) => {
      const hidden = (type: string): string =>
        `import type { D } from "../src/deep";\nexport interface H { v: ${type} }\n`;
      beginWithHidden({}, typescript);
      const [file, moved] = ["hidden.ts", "hidden.d.ts"].map((name) => path.join(dir, "gen", name));
      const watch = startWatch();
      const next = async (): Promise<string[]> => codes(await watch.settled());
      expect(await next()).toEqual(["use.ts TS2307"]);
      fs.writeFileSync(file, hidden("D"));
      expect(await next()).toEqual([]);
      write("deep.ts", "export type D = number;\n");
      expect(await next()).toEqual(["use.ts TS2322"]);
      fs.writeFileSync(file, hidden("string"));
      expect(await next()).toEqual([]);
      fs.rmSync(file);
      expect(await next()).toEqual(["use.ts TS2307"]);
      fs.writeFileSync(moved, hidden("D"));
      expect(await next()).toEqual(["use.ts TS2322"]);
    },
    60_000
  );

  // The method's file doesn't see the package's entry, which decides what can be imported from it.
  it.each([
    { equals: "E: Eq<A> = implicit()" },
    { equals: "E: Eq<A> = implicit()", asks7: true as const },
    { equals: "E?: Eq<A>" },
  ])(
    "after a linked package exports the function of an @opaque method, or doesn't any more: %j",
    async ({ equals, ...typescript }) => {
      begin({}, { ...typescript, files: {} });
      const lib = path.join(dir, "lib");
      fs.mkdirSync(lib);
      fs.mkdirSync(at("node_modules"));
      fs.symlinkSync(lib, at("node_modules/lib"), "dir");
      const inLib = (name: string, text: string): void =>
        fs.writeFileSync(path.join(lib, name), text);
      const exports = { ".": "./index.ts", "./make": "./make.ts" };
      inLib("package.json", JSON.stringify({ name: "lib", type: "module", exports }));
      inLib(
        "money.ts",
        `${GUARD}import { implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
/** @opaque readonly A[] */
export interface Money<A> { total(x: A): boolean }
export function total<A>(self: Money<A>, x: A, ${equals}): boolean {
  return E !== undefined && E.equals(x, x);
}
`
      );
      inLib(
        "make.ts",
        `import type { Money } from "./money.js";
export const make = <A,>(...xs: A[]): Money<A> => xs as never;
`
      );
      inLib("index.ts", `export { type Money } from "./money.js";\n`);
      write("other.ts", `import type { Money } from "lib";\nexport type Other = Money<1>;\n`);
      write("made.ts", `import { make } from "lib/make";\nexport const made = make(1);\n`);
      write(
        "use.ts",
        `${GUARD}import { made } from "./made.js";\nexport const all = made.total(2);\n`
      );
      const watch = startWatch();
      const step = async (canImport: boolean): Promise<void> => {
        const report = await watch.asCheck();
        expect(report.errors === 0).toBe(canImport);
        expect(codes(report).includes("use.ts TS9228")).toBe(!canImport);
      };
      await step(false);
      inLib("index.ts", `export { type Money, total } from "./money.js";\n`);
      await step(true);
      inLib("index.ts", `export { type Money } from "./money.js";\n`);
      await step(false);
    },
    60_000
  );

  it("after another file's import says where the functions of an @opaque type come from", async () => {
    begin({ paths: { scale: ["./src/scale.d.ts"] } }, { files: {} });
    write(
      "weight.d.ts",
      `/** @opaque number */
export interface Weight { doubled(): number }
export declare function doubled(self: Weight): number;
`
    );
    // `scale` may be JavaScript in another place, where nothing says that a path leads to.
    write(
      "scale.d.ts",
      `import type { Weight } from "./weight.js";\nexport declare const load: Weight;\n`
    );
    write("use.ts", `${GUARD}import { load } from "scale";\nexport const all = load.doubled();\n`);
    const beside = (first: string): void => write("beside.ts", `${first}export const one = 1;\n`);
    beside("");
    const watch = startWatch();
    await watch.expect(["use.ts TS9228"]);
    beside(`import type { Weight } from "./weight.js";\nexport type W = Weight;\n`);
    await watch.expect([]);
    expect(outputs()["use.js"]).toContain("doubled(load)");
    beside("");
    await watch.expect(["use.ts TS9228"]);
  }, 60_000);
});
