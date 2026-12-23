/**
 * A macro package from outside typesugar runs on the engine's TypeScript, also
 * in a project whose own is TypeScript 7, which has no compiler API. Everything
 * else in the process keeps the project's.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as nodeModule from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const installed = path.resolve(pkgRoot, "../../node_modules/@typesugar");

/** A package whose macro `versions()` becomes what `expression` gives in its macros entry. */
function macroPackage(name: string, folder: string, macros: Record<string, string>) {
  const at = `node_modules/${name}`;
  return {
    [`${at}/package.json`]: JSON.stringify({
      name,
      version: "1.0.0",
      typesugar: { macros: "./macros" },
      exports: {
        ".": { types: "./index.d.ts", default: "./index.js" },
        "./macros": `./${folder}/macros.js`,
        "./package.json": "./package.json",
      },
    }),
    [`${at}/index.js`]: "export {};\n",
    [`${at}/index.d.ts`]: "export declare function versions(): string;\n",
    ...Object.fromEntries(
      Object.entries(macros).map(([f, text]) => [`${at}/${folder}/${f}`, text])
    ),
  };
}

const definition = (name: string, expression = `ts.version + " " + library`) => `[{
  kind: "expression", name: "versions", module: "${name}", description: "",
  expand: () => ts.factory.createStringLiteral(${expression}),
}]`;

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({
    name: "app",
    type: "module",
    typesugar: {
      requiredGuard: "off",
      security: { allowedMacroPackages: ["required-macros", "imported-macros", "inner-macros"] },
    },
  }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      rootDir: "src",
      outDir: "out",
      types: [],
    },
    include: ["src"],
  }),
  "own/tsconfig.json": JSON.stringify({
    compilerOptions: { target: "ES2022", module: "NodeNext", rootDir: "src", types: [] },
    include: ["src"],
  }),
  // The first file's package loads another macro package, which the second file uses by itself.
  "src/a-imported.ts": `import { versions } from "imported-macros";\nexport const v = versions();\n`,
  "src/b-inner.ts": `import { versions } from "inner-macros";\nexport const v = versions();\n`,
  "src/required.ts": `import { versions } from "required-macros";\nexport const v = versions();\n`,
  "node_modules/typescript/package.json": JSON.stringify({
    name: "typescript",
    version: "7.1.2",
    exports: { ".": "./version.cjs" },
  }),
  "node_modules/typescript/version.cjs": `exports.version = "7.1.2";\n`,
  "node_modules/library/package.json": JSON.stringify({ name: "library", main: "index.js" }),
  "node_modules/library/index.js": `module.exports =
  require("typescript").version + " " + require("reached-macros/macros").version;
`,
  ...macroPackage("reached-macros", "dist", {
    "macros.js": `exports.version = require("typescript").version;\n`,
  }),
  ...macroPackage("required-macros", "dist/cjs", {
    // It has no name, so it isn't the package's.
    "package.json": JSON.stringify({ type: "commonjs" }),
    "macros.js": `const ts = require("typescript");
const library = require("library");
exports.__typesugar_macros__ = ${definition("required-macros")};
`,
  }),
  ...macroPackage("imported-macros", "dist", {
    "package.json": JSON.stringify({ type: "module" }),
    "macros.js": `import * as ts from "./typescript.js";
import library from "library";
import { inner } from "inner-macros/macros";
export const __typesugar_macros__ = ${definition("imported-macros", `ts.version + " " + library + " " + inner`)};
`,
    "typescript.js": `export * from "typescript";\n`,
  }),
  ...macroPackage("inner-macros", "dist", {
    "package.json": JSON.stringify({ type: "module" }),
    "macros.js": `import * as ts from "typescript/lib/typescript.js";
export const inner = ts.version;
export const __typesugar_macros__ = ${definition("inner-macros", "ts.version")};
`,
  }),
  // A project that is a macro package too.
  "own/package.json": JSON.stringify({
    name: "own",
    type: "module",
    typesugar: { requiredGuard: "off", macros: "./macros.js" },
    exports: { ".": "./src/lib.ts", "./macros": "./macros.js" },
  }),
  "own/macros.js": `import * as ts from "typescript";
export const __typesugar_macros__ = ${definition("own", "ts.version")};
`,
  "own/src/lib.ts": "export declare function versions(): string;\n",
  "own/src/main.ts": `import { versions } from "./lib.js";
import { version } from "typescript";
console.log(versions(), version);
`,
};

let dir: string;

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ts-macro-typescript-")));
  for (const [name, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  fs.symlinkSync(installed, path.join(dir, "node_modules/@typesugar"), "dir");
  // This one has the engine's TypeScript already, as pnpm shares it. What it loads doesn't.
  fs.mkdirSync(path.join(dir, "node_modules/imported-macros/node_modules"));
  fs.symlinkSync(
    fs.realpathSync(path.join(pkgRoot, "../core/node_modules/typescript")),
    path.join(dir, "node_modules/imported-macros/node_modules/typescript"),
    "dir"
  );
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function build(): Promise<string> {
  return new Promise((resolve) =>
    execFile(process.execPath, [cliPath, "build"], { cwd: dir }, (_, stdout, stderr) =>
      resolve(stdout + stderr)
    )
  );
}

describe.runIf("registerHooks" in nodeModule)("in a project on TypeScript 7", () => {
  it("macro packages run on TypeScript 6, and their libraries on the project's", async () => {
    const output = await build();
    const versionsIn = (file: string) => {
      expect(fs.existsSync(path.join(dir, "out", file)), output).toBe(true);
      return /v = "(.*)"/.exec(fs.readFileSync(path.join(dir, "out", file), "utf-8"))?.[1];
    };
    expect(versionsIn("required.js")).toBe(`${ts.version} 7.1.2 ${ts.version}`);
    expect(versionsIn("a-imported.js")).toBe(`${ts.version} 7.1.2 ${ts.version} ${ts.version}`);
    expect(versionsIn("b-inner.js")).toBe(ts.version);
  });

  it("a project that is a macro package keeps its own TypeScript outside its macros", () => {
    const { stdout, stderr } = spawnSync(
      process.execPath,
      ["--import", "@typesugar/transformer/register", "src/main.ts"],
      { cwd: path.join(dir, "own"), encoding: "utf-8" }
    );
    expect(stdout.trim(), stderr).toBe(`${ts.version} 7.1.2`);
  });
});
