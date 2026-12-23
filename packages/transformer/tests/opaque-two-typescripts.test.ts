/**
 * `@opaque` types of a published library in a program that another copy of
 * TypeScript made: `tspc` runs `tsc.js`, and the editor its own. Two copies
 * can't work on one SourceFile (each numbers symbols and nodes itself), so the
 * program that core's `representation-probe.ts` asks must share none.
 *
 * Runs `tspc` with the BUILT transformer (`pnpm build`).
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { valueAccessorOf } from "@typesugar/core";
import { REPRESENTATIONS, SHARED } from "./fixtures/opaque-representations.js";

const repoRoot = path.resolve(__dirname, "..", "..", "..");
const tspc = path.join(repoRoot, "node_modules", "ts-patch", "bin", "tspc.js");
const hasBuild = fs.existsSync(path.join(repoRoot, "packages/transformer/dist/index.js"));

const compilerOptions = {
  target: "ES2022",
  module: "ESNext",
  moduleResolution: "Bundler",
  strict: true,
  skipLibCheck: true,
  types: [],
  lib: ["ES2023", "DOM", "DOM.Iterable"],
};
const options = ts.convertCompilerOptionsFromJson(compilerOptions, "").options;

const MONEY = `/** @opaque { value: number; currency: string } */
export interface W { readonly value: number }
/** @opaque-identity */
export function W(a: { value: number; currency: string }): W { return a as unknown as W; }`;
const CASES = [
  ...REPRESENTATIONS,
  ["money", MONEY, `{ value: 5, currency: "AUD" }`, "v.value + 1", 6] as const,
];

let dir: string;
const at = (name: string) => path.join(dir, name);

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-two-ts-")));
  for (const d of ["lib-src", "src", "node_modules"]) fs.mkdirSync(at(d));
  for (const name of ["typescript", "typesugar", "@typesugar"]) {
    fs.symlinkSync(path.join(repoRoot, "node_modules", name), at(`node_modules/${name}`), "dir");
  }
  // The library, built by plain TypeScript, and a module that uses each type.
  fs.writeFileSync(at("lib-src/shared.ts"), SHARED);
  for (const [name, declarations, argument, read] of CASES) {
    fs.writeFileSync(at(`lib-src/t_${name}.ts`), `${declarations}\nexport {};\n`);
    fs.writeFileSync(
      at(`src/u_${name}.ts`),
      `import "typesugar";\nimport * as _t from "publib/t_${name}";\nconst v = _t.W(${argument});\nexport const r = ${read};\n`
    );
  }
  const sources = fs.readdirSync(at("lib-src")).map((f) => at(`lib-src/${f}`));
  const outDir = at("node_modules/publib");
  ts.createProgram(sources, { ...options, declaration: true, outDir }).emit();
  const exports = { "./*": { types: "./*.d.ts", default: "./*.js" } };
  fs.writeFileSync(
    path.join(outDir, "package.json"),
    JSON.stringify({ name: "publib", version: "1.0.0", type: "module", exports })
  );
  fs.writeFileSync(at("package.json"), `{"type":"module"}`);
  const plugins = [{ transform: "@typesugar/transformer", type: "program" }];
  fs.writeFileSync(
    at("tsconfig.json"),
    JSON.stringify({
      compilerOptions: { ...compilerOptions, plugins, outDir: "out", rootDir: "src" },
      include: ["src"],
    })
  );
}, 120_000);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!hasBuild)("tspc", () => {
  it("reads `value` as a build with one TypeScript does", { timeout: 120_000 }, () => {
    const env = { ...process.env, TSP_CACHE_DIR: at("cache") };
    const node = (args: string[]) =>
      spawnSync(process.execPath, args, { cwd: dir, env, encoding: "utf-8" });
    const built = node([tspc, "-p", ".", "--pretty", "false", "--noEmitOnError", "false"]);
    expect(built.stdout + built.stderr).not.toMatch(/could not ask/);
    const names = CASES.map(([name]) => name);
    fs.writeFileSync(
      at("run.mjs"),
      `const out = {};
for (const n of ${JSON.stringify(names)}) {
  try { out[n] = (await import("./out/u_" + n + ".js")).r; } catch (e) { out[n] = "THROWS " + e.message; }
}
console.log(JSON.stringify(out));
process.exit(0);`
    );
    const ran = node(["run.mjs"]);
    const want = Object.fromEntries(CASES.map(([name, , , , value]) => [name, value]));
    expect(JSON.parse(ran.stdout)).toEqual(JSON.parse(JSON.stringify(want)));
  });
});

describe("a program of another copy of TypeScript", () => {
  // The project's: pnpm may have installed it and the engine's as one file.
  const require = createRequire(path.join(repoRoot, "package.json"));
  const file = require.resolve("typescript");
  const own = require.cache[file];
  delete require.cache[file];
  const other = require(file) as typeof ts;
  if (own) require.cache[file] = own;

  const programOf = (T: typeof ts): ts.Program =>
    T.createProgram(
      CASES.map(([name]) => at(`src/u_${name}.ts`)),
      { ...options, noEmit: true }
    );
  const errorsOf = (T: typeof ts, program: ts.Program): unknown[] =>
    T.getPreEmitDiagnostics(program).map((d) => [d.file?.fileName, d.start, d.code]);
  // Read from this copy's own parse: a foreign node isn't for its JSDoc functions.
  const tagOf = (text: string): string => {
    const [opaque] = ts
      .createSourceFile("t.ts", text, ts.ScriptTarget.Latest, true)
      .statements.filter((s) => ts.isInterfaceDeclaration(s) && s.name.text === "W");
    const tag = ts.getJSDocTags(opaque!).find((t) => t.tagName.text === "opaque");
    return ts.getTextOfJSDocComment(tag?.comment) ?? "";
  };
  const answers = (program: ts.Program): unknown[] =>
    CASES.map(([name]) => {
      const source = program.getSourceFile(at(`node_modules/publib/t_${name}.d.ts`))!;
      const opaque = source.statements.find(
        (s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === "W"
      )!;
      return [name, valueAccessorOf(opaque, tagOf(source.text), program)];
    });

  it("gets the answers its own copy would, and keeps its errors", { timeout: 60_000 }, () => {
    expect(other).not.toBe(ts);
    const asked = programOf(other);
    // Before `asked` is first checked: that is when its checker could be damaged.
    expect(answers(asked)).toEqual(answers(programOf(ts)));
    expect(errorsOf(other, asked)).toEqual(errorsOf(other, programOf(other)));
  });
});
