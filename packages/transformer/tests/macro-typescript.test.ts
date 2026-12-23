/**
 * A macro package from outside typesugar runs on the engine's TypeScript, also
 * in a project whose own is TypeScript 7, which has no compiler API. Everything
 * else in the process keeps the project's.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as nodeModule from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const installed = path.resolve(pkgRoot, "../../node_modules/@typesugar");

/** A package whose macro `versions()` becomes the versions its macros entry and a library of it load. */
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

const definition = (name: string) => `[{
  kind: "expression", name: "versions", module: "${name}", description: "",
  expand: () => ts.factory.createStringLiteral(ts.version + " " + library),
}]`;

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({
    name: "app",
    type: "module",
    typesugar: {
      requiredGuard: "off",
      security: { allowedMacroPackages: ["required-macros", "imported-macros"] },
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
  "src/required.ts": `import { versions } from "required-macros";\nexport const v = versions();\n`,
  "src/imported.ts": `import { versions } from "imported-macros";\nexport const v = versions();\n`,
  "node_modules/typescript/package.json": JSON.stringify({
    name: "typescript",
    version: "7.1.2",
    exports: { ".": "./version.cjs" },
  }),
  "node_modules/typescript/version.cjs": `exports.version = "7.1.2";\n`,
  "node_modules/library/package.json": JSON.stringify({ name: "library", main: "index.js" }),
  "node_modules/library/index.js": `module.exports = require("typescript").version;\n`,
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
    "macros.js": `import * as ts from "typescript";
import library from "library";
export const __typesugar_macros__ = ${definition("imported-macros")};
`,
  }),
  "old-node.cjs": `delete require("node:module").registerHooks;\n`,
};

let dir: string;

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ts-macro-typescript-")));
  for (const [name, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  fs.symlinkSync(installed, path.join(dir, "node_modules/@typesugar"), "dir");
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function build(...nodeOptions: string[]): Promise<string> {
  const args = [...nodeOptions, cliPath, "build"];
  return new Promise((resolve) =>
    execFile(process.execPath, args, { cwd: dir }, (_, stdout, stderr) => resolve(stdout + stderr))
  );
}

describe("macro packages from outside typesugar, in a project on TypeScript 7", () => {
  it.runIf("registerHooks" in nodeModule)(
    "load TypeScript 6, and their libraries the project's",
    async () => {
      const output = await build();
      for (const file of ["out/required.js", "out/imported.js"]) {
        expect(fs.existsSync(path.join(dir, file)), output).toBe(true);
        const text = fs.readFileSync(path.join(dir, file), "utf-8");
        expect(text).toContain(`v = "${ts.version} 7.1.2"`);
      }
    }
  );

  it("say which Node they need on one that can't give it to them", async () => {
    const output = await build("--require", "./old-node.cjs");
    for (const name of ["required-macros", "imported-macros"]) {
      expect(output).toMatch(
        new RegExp(
          `'${name}'.*: it needs TypeScript 6 and finds TypeScript 7\\.1\\.2\\. ` +
            `typesugar gives it one on Node 22\\.15 or later, and this is ${process.version}`
        )
      );
    }
  });
});
