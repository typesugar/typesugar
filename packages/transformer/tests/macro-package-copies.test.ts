/**
 * Two versions of one macro package in a project. The macro that runs is the version that the
 * file's import leads to, whichever was loaded first.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { config, globalRegistry, TS9708 } from "@typesugar/core";
import { checkMacroPackages } from "../src/doctor.js";
import { createPipeline } from "../src/pipeline.js";
import { resetLoadedPackages } from "../src/macro-loader.js";

let root: string;
/** Its macros stay registered for the whole process, so each test has a package of its own. */
let pkg: string;
let count = 0;
/** The folder of a macro package that has a version of its own. */
let lib: string;
/** Of the tsconfig, beside {@link COMPILER_OPTIONS}. */
let options: { paths?: Record<string, string[]>; module?: string };

function write(rel: string, content: string | object): void {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

/** The code of a version's macros: they all write `version`, and one of them is in no other version. */
const macrosOf = (version: string) => `const version = ${JSON.stringify(version)};
const about = { module: ${JSON.stringify(pkg)}, description: version };
const text = (ctx) => ctx.factory.createStringLiteral(version);
const constant = (ctx, name) =>
  ctx.factory.createVariableStatement(
    undefined,
    [ctx.factory.createVariableDeclaration(name, undefined, undefined, text(ctx))]
  );
const macros = [
  { kind: "expression", name: "which", ...about, expand: text },
  { kind: "expression", name: "onlyIn_" + version, ...about, expand: text },
  { kind: "tagged-template", name: "tag", ...about, expand: text },
  {
    kind: "attribute", name: "mark", validTargets: ["function", "class"], ...about,
    expand: (ctx, _decorator, target) => [target, constant(ctx, "by" + target.name.text)],
  },
  { kind: "derive", name: "Named", ...about, expand: (ctx) => [constant(ctx, "derivedBy")] },
  {
    kind: "labeled-block", name: "sayBlock", label: "say", syntaxModule: about.module + "/syntax",
    ...about, expand: (ctx) => constant(ctx, "saidBy"),
  },
];
`;

/** How a macros entry hands over its `macros`: it registers them, or exports the array. */
const REGISTERS = `for (const macro of macros) globalThis.__typesugar_globalRegistry__.register(macro);\n`;
const EXPORTS = "exports.__typesugar_macros__ = macros;\n";

function installVersion(
  nodeModules: string,
  version: string,
  handsOver: string,
  { folder = pkg, number = `1.0.0-${version}` } = {}
): void {
  const at = `${nodeModules}/${folder}`;
  write(`${at}/package.json`, {
    name: pkg,
    // Of two with one version, TypeScript reads only one.
    version: number,
    typesugar: { macros: "./macros.cjs" },
    exports: {
      ".": { types: "./index.d.ts", default: "./index.js" },
      "./syntax": { types: "./syntax.d.ts", default: "./syntax.js" },
      "./macros.cjs": "./macros.cjs",
      "./package.json": "./package.json",
    },
  });
  write(`${at}/index.js`, "");
  write(`${at}/syntax.js`, "");
  write(
    `${at}/index.d.ts`,
    `export declare function which(): string;
export declare function tag(strings: TemplateStringsArray): string;
export declare function mark(target: unknown, context?: unknown): void;
export interface Named<A> { readonly of: A }
export declare function onlyIn_own(): string;
export declare function onlyIn_nested(): string;
`
  );
  write(
    `${at}/syntax.d.ts`,
    `/** @syntax-labels say */
export declare const __typesugar_syntax_labels_say = true;
export declare const say: { readonly __typesugarLabel: "say" };
`
  );
  write(`${at}/macros.cjs`, macrosOf(version) + handsOver);
}

/** Makes `at` lead to `to`, as pnpm does. */
function link(to: string, at: string): void {
  fs.rmSync(path.join(root, at), { recursive: true, force: true });
  fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
  fs.symlinkSync(path.join(root, to), path.join(root, at), "junction");
}

const usesAll = (from: string) => `import { which, tag, mark, type Named } from "${from}";
import * as all from "${from}";
import "${from}/syntax";
export const called = which();
export const inNamespace = all.which();
export const tagged = tag\`x\`;
/** @mark */
export function Tagged(): void {}
@mark
export class Decorated {}
/** @derive(Named) */
export interface Point { x: number }
say: {
  called;
}
`;

const COMPILER_OPTIONS = {
  target: "ES2022",
  module: "ESNext",
  moduleResolution: "Bundler",
  strict: true,
  skipLibCheck: true,
  types: [],
};

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-copies-")));
  pkg = `@typesugar/fixture-copies-${++count}`;
  options = {};
  resetLoadedPackages();
  config.reset();
  write("package.json", { name: "app", version: "1.0.0", type: "module" });
  installVersion("node_modules", "own", EXPORTS);
  // A macro package that brings a version of its own, and runs it for its own macros.
  lib = `node_modules/@typesugar/fixture-lib-${count}`;
  installVersion(`${lib}/node_modules`, "nested", REGISTERS);
  write(`${lib}/package.json`, {
    name: `@typesugar/fixture-lib-${count}`,
    version: "1.0.0",
    typesugar: { macros: "./macros.cjs" },
    types: "./index.d.ts",
  });
  write(`${lib}/index.d.ts`, `export * from "${pkg}";\n`);
  write(`${lib}/syntax.d.ts`, `/** @syntax-labels say */\nexport { say } from "${pkg}/syntax";\n`);
  write(`${lib}/macros.cjs`, `require("${pkg}/macros.cjs");\n`);
  // One package of a workspace, with a version of its own.
  installVersion("packages/other/node_modules", "workspace", REGISTERS);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetLoadedPackages();
  config.reset();
  fs.rmSync(root, { recursive: true, force: true });
});

/** The code of each of `files`, in a program that has them in this order. */
function expand(files: Record<string, string>): Record<string, string> {
  for (const [file, text] of Object.entries(files)) write(file, text);
  const compilerOptions = { ...COMPILER_OPTIONS, ...options };
  write("tsconfig.json", { compilerOptions, files: Object.keys(files) });
  const projectChecker = process.env.TYPESUGAR_CHECKER === "project";
  const pipeline = createPipeline(path.join(root, "tsconfig.json"), { projectChecker });
  const out: Record<string, string> = {};
  for (const file of Object.keys(files)) {
    const { code, diagnostics } = pipeline.transform(path.join(root, file));
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    out[file] = code;
  }
  return out;
}

const own = "src/own.ts";
const called = (from: string) =>
  `import { which } from "${from}";\nexport const called = which();\n`;

const loadedFirst = () => globalRegistry.getByModuleExport(pkg, "which", "expression")?.description;

describe("two versions of a macro package", () => {
  // A tag counts only in a file that imports from the macro's own package.
  const written = (version: string, hasTag = true) => [
    `called = "${version}"`,
    `inNamespace = "${version}"`,
    `tagged = "${version}"`,
    ...(hasTag ? [`byTagged = "${version}"`] : []),
    `byDecorated = "${version}"`,
    `derivedBy = "${version}"`,
    `saidBy = "${version}"`,
  ];
  const nested = "src/nested.ts";
  const workspace = "packages/other/src/workspace.ts";

  it.each([
    ["own", "built-in", [own, nested, workspace]],
    ["nested", "built-in", [nested, workspace, own]],
    ["workspace", "built-in", [workspace, own, nested]],
    ["nested", "project", [nested, workspace, own]],
  ])("each file runs what it imports: '%s' loaded first, %s checker", (first, checker, order) => {
    if (checker === "project") {
      const typescript7 = path.join(import.meta.dirname, "../node_modules/typescript-7");
      fs.symlinkSync(fs.realpathSync(typescript7), path.join(root, "node_modules/typescript"));
    }
    vi.stubEnv("TYPESUGAR_CHECKER", checker);
    const texts: Record<string, string> = {
      [own]: usesAll(pkg),
      [nested]: usesAll(`@typesugar/fixture-lib-${count}`),
      [workspace]: usesAll(pkg),
    };
    const code = expand(Object.fromEntries(order.map((file) => [file, texts[file]])));
    expect(loadedFirst()).toBe(first);
    for (const line of written("own")) expect(code[own]).toContain(line);
    for (const line of written("nested", false)) expect(code[nested]).toContain(line);
    for (const line of written("workspace")) expect(code[workspace]).toContain(line);
  });

  it("a file of the project that passes on an import leads to the version it imports", () => {
    const code = expand({
      [own]: called(pkg),
      "packages/other/src/again.ts": `export { which } from "${pkg}";\n`,
      "src/through.ts": called("../packages/other/src/again.js"),
    });
    expect(loadedFirst()).toBe("own");
    expect(code["src/through.ts"]).toContain('called = "workspace"');
  });

  it("a function that is a macro in another version only is that function", () => {
    const text = `import { onlyIn_own, onlyIn_nested } from "${pkg}";
export const mine = onlyIn_own();
export const theirs = onlyIn_nested();
`;
    const code = expand({
      [nested]: called(`@typesugar/fixture-lib-${count}`),
      [own]: text,
    });
    expect(code[own]).toContain('mine = "own"');
    expect(code[own]).toContain("theirs = onlyIn_nested()");
  });

  describe("of a package that is installed twice, TypeScript reads the one that it finds first", () => {
    /** A library without macros, with a copy of the package that has the version `number`. */
    function installPlainLibrary(number: string): string {
      const name = `@typesugar/fixture-plain-${count}`;
      installVersion(`node_modules/${name}/node_modules`, "unread", EXPORTS, { number });
      write(`node_modules/${name}/package.json`, { name, version: "1.0.0", types: "./index.d.ts" });
      write(
        `node_modules/${name}/index.d.ts`,
        `import type { Named } from "${pkg}";\nimport "${pkg}/syntax";\n` +
          "export declare const value: Named<string>;\n"
      );
      return `import { value } from "${name}";\nexport const v = value;\n`;
    }

    it("a copy that isn't loaded has the macros of the loaded one with its version", () => {
      installVersion("node_modules", "own", EXPORTS, { number: "1.0.0" });
      const code = expand({ "src/first.ts": installPlainLibrary("1.0.0"), [own]: usesAll(pkg) });
      for (const line of written("own")) expect(code[own]).toContain(line);
    });

    it("also where the project has another version", () => {
      installVersion(`${lib}/node_modules`, "nested", REGISTERS, { number: "1.0.0" });
      const code = expand({
        "src/first.ts": installPlainLibrary("1.0.0"),
        [own]: called(pkg),
        [nested]: called(`@typesugar/fixture-lib-${count}`),
      });
      expect(code[own]).toContain('called = "own"');
      expect(code[nested]).toContain('called = "nested"');
    });
  });

  describe.each([
    ["the project's version first", false],
    ["the other version first", true],
  ])("%s", (_, otherFirst) => {
    /** The code of the project's own file and of `file`. */
    const both = (file: string, text: string, ownText = called(pkg)): [string, string] => {
      const files = [
        [own, ownText],
        [file, text],
      ];
      const code = expand(Object.fromEntries(otherFirst ? files.reverse() : files));
      return [code[own], code[file]];
    };
    const libName = () => `@typesugar/fixture-lib-${count}`;

    it("a macro package that is an ES module, and imports its version", () => {
      const at = `${lib}/node_modules/${pkg}`;
      write(`${at}/macros.mjs`, macrosOf("nested") + REGISTERS);
      write(`${at}/package.json`, {
        name: pkg,
        version: "1.0.0-nested",
        typesugar: { macros: "./macros.mjs" },
        types: "./index.d.ts",
      });
      write(`${lib}/macros.mjs`, `import "${pkg}/macros.mjs";\n`);
      write(`${lib}/package.json`, {
        name: libName(),
        version: "1.0.0",
        typesugar: { macros: "./macros.mjs" },
        types: "./index.d.ts",
      });
      const [mine, theirs] = both(nested, called(libName()));
      expect(mine).toContain('called = "own"');
      expect(theirs).toContain('called = "nested"');
    });

    it("a macro package whose version can only be imported, not required", () => {
      const at = `${lib}/node_modules/${pkg}`;
      write(`${at}/macros.mjs`, macrosOf("nested") + REGISTERS);
      write(`${at}/package.json`, {
        name: pkg,
        version: "1.0.0-nested",
        typesugar: { macros: "./macros.mjs" },
        exports: { ".": { types: "./index.d.ts" }, "./macros.mjs": { import: "./macros.mjs" } },
      });
      write(`${lib}/macros.mjs`, `import "${pkg}/macros.mjs";\n`);
      write(`${lib}/package.json`, {
        name: libName(),
        version: "1.0.0",
        typesugar: { macros: "./macros.mjs" },
        types: "./index.d.ts",
      });
      const [mine, theirs] = both(nested, called(libName()));
      expect(mine).toContain('called = "own"');
      expect(theirs).toContain('called = "nested"');
    });

    it.each(["cjs", "mjs"])("a macro package that gets them through another one: %s", (ext) => {
      const inner = `@typesugar/fixture-inner-${count}`;
      const at = `node_modules/${inner}`;
      installVersion(`${at}/node_modules`, "nested", EXPORTS);
      write(`${at}/node_modules/${pkg}/macros.mjs`, macrosOf("nested") + REGISTERS);
      write(`${at}/node_modules/${pkg}/package.json`, {
        name: pkg,
        version: "1.0.0-nested",
        typesugar: { macros: "./macros.mjs" },
        types: "./index.d.ts",
      });
      const passOn = (from: string) =>
        ext === "mjs"
          ? `import "${from}/macros.mjs";\n`
          : `module.exports = require("${from}/macros.cjs");\n`;
      for (const [folder, name, from] of [
        [at, inner, pkg],
        [lib, libName(), inner],
      ]) {
        const typesugar = { macros: `./macros.${ext}` };
        write(`${folder}/package.json`, {
          name,
          version: "1.0.0",
          typesugar,
          types: "./index.d.ts",
        });
        write(`${folder}/index.d.ts`, `export * from "${from}";\n`);
        write(`${folder}/macros.${ext}`, passOn(from));
      }
      fs.rmSync(path.join(root, lib, "node_modules"), { recursive: true });
      const [mine, theirs] = both(nested, called(libName()));
      expect(mine).toContain('called = "own"');
      expect(theirs).toContain('called = "nested"');
    });

    it("a version that is installed under another name", () => {
      installVersion("node_modules", "other", EXPORTS, { folder: `${pkg}-other` });
      // Without `exports`: with one, Node lets the package find itself by its own name.
      write(`node_modules/${pkg}-other/package.json`, {
        name: pkg,
        version: "1.0.0-other",
        typesugar: { macros: "./macros.cjs" },
        types: "./index.d.ts",
      });
      const [mine] = both(nested, called(`${pkg}-other`));
      expect(mine).toContain('called = "own"');
    });

    it("a macro package that passes on the macros of its version", () => {
      installVersion(`${lib}/node_modules`, "nested", EXPORTS);
      write(`${lib}/macros.cjs`, `module.exports = require("${pkg}/macros.cjs");\n`);
      const [mine, theirs] = both(nested, called(libName()));
      expect(mine).toContain('called = "own"');
      expect(theirs).toContain('called = "nested"');
    });

    it("a package whose macros are in another package", () => {
      for (const [nodeModules, version] of [
        ["node_modules", "own"],
        ["packages/other/node_modules", "workspace"],
      ]) {
        write(`${nodeModules}/${pkg}-macros/package.json`, {
          name: `${pkg}-macros`,
          version: `1.0.0-${version}`,
          main: "./macros.cjs",
        });
        write(`${nodeModules}/${pkg}-macros/macros.cjs`, macrosOf(version) + EXPORTS);
        write(`${nodeModules}/${pkg}/package.json`, {
          name: pkg,
          version: `1.0.0-${version}`,
          types: "./index.d.ts",
          typesugar: { macros: `${pkg}-macros` },
        });
      }
      const [mine, theirs] = both(workspace, called(pkg));
      expect(mine).toContain('called = "own"');
      expect(theirs).toContain('called = "workspace"');
    });

    it("a package whose macros are in another package, installed by pnpm", () => {
      for (const [version, importer] of [
        ["own", "node_modules"],
        ["workspace", "packages/other/node_modules"],
      ]) {
        const [at, macrosAt] = [pkg, `${pkg}-macros`].map(
          (name) => `node_modules/.pnpm/${path.basename(name)}@${version}/node_modules/${name}`
        );
        const number = `1.0.0-${version}`;
        write(`${macrosAt}/package.json`, {
          name: `${pkg}-macros`,
          version: number,
          main: "m.cjs",
        });
        write(`${macrosAt}/m.cjs`, macrosOf(version) + EXPORTS);
        const typesugar = { macros: `${pkg}-macros` };
        write(`${at}/package.json`, {
          name: pkg,
          version: number,
          typesugar,
          types: "./index.d.ts",
        });
        write(`${at}/index.d.ts`, "export declare function which(): string;\n");
        link(macrosAt, `${path.dirname(path.dirname(at))}/${pkg}-macros`);
        link(at, `${importer}/${pkg}`);
      }
      const [mine, theirs] = both(workspace, called(pkg));
      expect(mine).toContain('called = "own"');
      expect(theirs).toContain('called = "workspace"');
    });

    it("two versions of a package whose macros are in one other package", () => {
      const macros = `${pkg}-macros`;
      write(`node_modules/${macros}/package.json`, {
        name: macros,
        version: "1.0.0",
        main: "m.cjs",
      });
      write(`node_modules/${macros}/m.cjs`, macrosOf("shared") + EXPORTS);
      for (const nodeModules of ["node_modules", "packages/other/node_modules"]) {
        write(`${nodeModules}/${pkg}/package.json`, {
          name: pkg,
          version: `1.0.0-${nodeModules.length}`,
          typesugar: { macros },
          types: "./index.d.ts",
        });
      }
      write(`${lib}/package.json`, {
        name: libName(),
        version: "1.0.0",
        typesugar: { macros },
        types: "./index.d.ts",
      });
      // Loaded for a package that isn't one of the versions.
      const facade = { "src/facade.ts": called(libName()) };
      const versions = Object.entries({ [own]: called(pkg), [workspace]: called(pkg) });
      const code = expand({
        ...facade,
        ...Object.fromEntries(otherFirst ? versions.reverse() : versions),
      });
      for (const file of Object.values(code)) expect(file).toContain('called = "shared"');
    });

    it.each([
      ["doesn't load", ""],
      ["loads", `require("PKG");\n`],
    ])("macros for a library, of which their package has a version that it %s", (_, loads) => {
      for (const nodeModules of ["node_modules", `${lib}/node_modules`]) {
        write(`${nodeModules}/${pkg}/package.json`, {
          name: pkg,
          version: `1.0.0-${nodeModules.length}`,
          types: "./index.d.ts",
        });
        write(`${nodeModules}/${pkg}/index.js`, "");
      }
      write(`${lib}/macros.cjs`, loads.replace("PKG", pkg) + macrosOf("the only") + EXPORTS);
      const [mine] = both(nested, called(libName()));
      expect(mine).toContain('called = "the only"');
    });

    it("a macro package that brings another @typesugar/macros", () => {
      const macros = `${lib}/node_modules/@typesugar/macros`;
      write(`${macros}/package.json`, { name: "@typesugar/macros", version: "0.0.1" });
      write(
        `${macros}/index.js`,
        `globalThis.__typesugar_globalRegistry__.register({
  kind: "expression", name: "comptime", module: "typesugar", description: "In other words",
  expand: () => { throw new Error("the other comptime ran"); },
});
`
      );
      write(`${lib}/macros.cjs`, `require("@typesugar/macros");\nrequire("${pkg}/macros.cjs");\n`);
      const [, theirs] = both(nested, called(libName()));
      expect(theirs).toContain('called = "nested"');
    });

    it("an ES module macro package that brings another @typesugar/macros", () => {
      const macros = `${lib}/node_modules/@typesugar/macros`;
      write(`${macros}/package.json`, { name: "@typesugar/macros", version: "0.0.1" });
      write(
        `${macros}/index.mjs`,
        `globalThis.__typesugar_globalRegistry__.register({
  kind: "expression", name: "comptime", module: "typesugar", description: "In other words",
  expand: () => { throw new Error("the other comptime ran"); },
});
`
      );
      write(`${lib}/package.json`, {
        name: libName(),
        version: "1.0.0",
        typesugar: { macros: "./macros.mjs" },
        types: "./index.d.ts",
      });
      write(`${lib}/node_modules/${pkg}/macros.mjs`, macrosOf("nested") + REGISTERS);
      write(
        `${lib}/macros.mjs`,
        `import "./node_modules/@typesugar/macros/index.mjs";
import "./node_modules/${pkg}/macros.mjs";
`
      );
      const [, theirs] = both(nested, called(libName()));
      expect(theirs).toContain('called = "nested"');
    });

    it("a function of a version that isn't loaded is that function", () => {
      write(`${lib}/package.json`, { name: libName(), version: "1.0.0", types: "./index.d.ts" });
      const [mine, theirs] = both(nested, called(libName()));
      expect(mine).toContain('called = "own"');
      expect(theirs).toContain("called = which()");
    });

    it("also a version in the workspace, where the file imports the project's too", () => {
      installVersion("packages/two", "two", EXPORTS, { folder: "." });
      fs.rmSync(path.join(root, lib), { recursive: true });
      write(`${lib}/package.json`, { name: libName(), version: "1.0.0", types: "./index.d.ts" });
      write(`${lib}/index.d.ts`, `export * from "${pkg}";\n`);
      link("packages/two", `${lib}/node_modules/${pkg}`);
      const tagged = `import { tag } from "${pkg}";\nexport const tagged = tag\`x\`;\n`;
      const [mine, theirs] = both(nested, called(libName()) + tagged);
      expect(mine).toContain('called = "own"');
      expect(theirs).toContain("called = which()");
      expect(theirs).toContain('tagged = "own"');
    });

    it("a function of a version whose macros don't load is that function", () => {
      write(`packages/other/node_modules/${pkg}/macros.cjs`, `throw new Error("broken");\n`);
      const [mine, theirs] = both(workspace, called(pkg));
      expect(mine).toContain('called = "own"');
      expect(theirs).toContain("called = which()");
    });

    const derives = () =>
      `import type { Named } from "${pkg}";\n/** @derive(Named) */\nexport interface P { x: number }\n`;

    it("@derive of a type that the package passes on with `export *`", () => {
      for (const nodeModules of ["node_modules", "packages/other/node_modules"]) {
        write(`${nodeModules}/${pkg}/index.d.ts`, `export * from "${pkg}-types";\n`);
        write(`${nodeModules}/${pkg}-types/package.json`, {
          name: `${pkg}-types`,
          version: `1.0.0-${nodeModules.length}`,
          types: "./index.d.ts",
        });
        write(
          `${nodeModules}/${pkg}-types/index.d.ts`,
          "export interface Named<A> { readonly of: A }\n"
        );
      }
      const [mine, theirs] = both(workspace, derives(), derives());
      expect(mine).toContain('derivedBy = "own"');
      expect(theirs).toContain('derivedBy = "workspace"');
    });

    it("@derive of a type that a file of the package itself declares", () => {
      installVersion("packages/self", "self", EXPORTS, { folder: "." });
      const text = `import { which } from "../index.js";
export const called = which();
export interface Named<A> { readonly of: A }
/** @derive(Named) */
export interface P { x: number }
`;
      const [, theirs] = both("packages/self/src/point.ts", text, called(libName()));
      expect(theirs).toContain('called = "self"');
      expect(theirs).toContain('derivedBy = "self"');
    });

    it("declarations outside the package, by `paths`: the version that the file finds", () => {
      write(
        "types/fixture.d.ts",
        "export declare function which(): string;\nexport interface Named<A> { readonly of: A }\n"
      );
      options.paths = { [pkg]: ["./types/fixture.d.ts"] };
      const all = `${called(pkg)}${derives()}`;
      const [mine, theirs] = both(workspace, all, all);
      for (const line of ['called = "own"', 'derivedBy = "own"']) expect(mine).toContain(line);
      for (const line of ['called = "workspace"', 'derivedBy = "workspace"']) {
        expect(theirs).toContain(line);
      }
    });
  });

  /** `paths` leads the package to a folder that nothing is loaded from, with another version. */
  function leadToCheckout(): void {
    write("checkout/package.json", { name: pkg, version: "2.0.0" });
    write(
      "checkout/index.ts",
      `export function which(): string { return ""; }
export function tag(strings: TemplateStringsArray): string { return strings[0]; }
export function mark(target: unknown, context?: unknown): void {}
export interface Named<A> { readonly of: A }
`
    );
    write(
      "checkout/syntax.ts",
      `/** @syntax-labels say */
export const say = { __typesugarLabel: "say" } as const;
`
    );
    options.paths = {
      [pkg]: ["./checkout/index.ts"],
      [`${pkg}/syntax`]: ["./checkout/syntax.ts"],
    };
  }

  it("a checkout of the package that `paths` leads to: the version that the file finds", () => {
    leadToCheckout();
    const code = expand({
      "src/user.ts": usesAll("./through.js").replace(/import ".*\/syntax";/, ""),
      "src/through.ts": `export { which, tag } from "${pkg}";\nexport * from "${pkg}";\n`,
      [workspace]: usesAll(pkg),
      [own]: usesAll(pkg),
    });
    for (const line of written("workspace")) expect(code[workspace]).toContain(line);
    for (const line of written("own")) expect(code[own]).toContain(line);
    for (const line of written("own", false).slice(0, -1)) {
      expect(code["src/user.ts"]).toContain(line);
    }
  });

  it.each([
    ["`export *`", (from: string) => `export * from "${from}";`, "* as all"],
    ["`export * as`", (from: string) => `export * as all from "${from}";`, "{ all }"],
  ])("also in a namespace of a project file that has %s", (_, passOn, imported) => {
    leadToCheckout();
    const code = expand({
      "src/through.ts": passOn(pkg),
      "src/user.ts": `import ${imported} from "./through.js";\nexport const called = all.which();\n`,
    });
    expect(code["src/user.ts"]).toContain('called = "own"');
  });

  it.each([
    ["a variable", "const copy = all;\nexport const called = copy.which();"],
    ["a parameter", "export function f(copy: typeof all) {\n  const called = copy.which();\n}"],
    ["its function", "import copy = all.which;\nexport const called = copy();"],
    ["a dynamic import", "const copy = await import(PKG);\nexport const called = copy.which();"],
    ["a file", `import { passed } from "./passed.js";\nexport const called = passed.which();`],
  ])("also through a copy of a namespace: %s", (_, text) => {
    leadToCheckout();
    const user = `import * as all from PKG;\n${text}\n`.replaceAll("PKG", `"${pkg}"`);
    const passed = `import * as all from "${pkg}";\nexport const passed = all;\n`;
    const code = expand({
      "src/passed.ts": passed,
      "packages/other/src/passed.ts": passed,
      [own]: user,
      [workspace]: user,
    });
    expect(code[own]).toContain('called = "own"');
    expect(code[workspace]).toContain('called = "workspace"');
  });

  it.each([
    ["`import x = require(…)`", ""],
    ["`export =`", "./through.cjs"],
  ])("also with %s", (_, through) => {
    leadToCheckout();
    options.module = "CommonJS";
    const code = expand({
      "src/through.cts": `import all = require("${pkg}");\nexport = all;\n`,
      "src/user.cts": `import all = require("${through || pkg}");\nexport const called = all.which();\n`,
      [own]: called(pkg),
    });
    expect(code["src/user.cts"]).toContain('called = "own"');
  });

  it.each([
    ["by name", "{ say } from", "say"],
    ["renamed", "{ say as tell } from", "tell"],
    ["all at once", "", "say"],
  ])("also a label that a project file passes on: %s", (_, names, label) => {
    leadToCheckout();
    const through = (passOn: string) => `/** @syntax-labels say */\n${passOn}\n`;
    const text = `import ${names} "./through.js";\n${label}: {\n  1;\n}\nexport {};\n`;
    const code = expand({
      [own]: text,
      "src/through.ts": through(`export { say } from "${pkg}/syntax";`),
      [workspace]: text,
      "packages/other/src/through.ts": through(`export * from "${pkg}/syntax";`),
    });
    expect(code[own]).toContain('saidBy = "own"');
    expect(code[workspace]).toContain('saidBy = "workspace"');
  });

  it("a label whose syntax module is in another macro package than its macro", () => {
    const syntax = `@typesugar/fixture-syntax-${count}`;
    write(`node_modules/${syntax}/package.json`, {
      name: syntax,
      version: "1.0.0",
      typesugar: { macros: "./macros.cjs" },
      types: "./index.d.ts",
    });
    write(
      `node_modules/${syntax}/index.d.ts`,
      `/** @syntax-labels tell */\nexport declare const tell: {};\n`
    );
    write(
      `node_modules/${syntax}/macros.cjs`,
      `const expand = (ctx) => ctx.factory.createStringLiteral("syntax");
exports.__typesugar_macros__ = [{ kind: "expression", name: "other", module: "${syntax}", expand }];
`
    );
    const macros = macrosOf("own")
      .replace(`about.module + "/syntax"`, `"${syntax}"`)
      .replace(`label: "say"`, `label: "tell"`);
    write(`node_modules/${pkg}/macros.cjs`, macros + EXPORTS);
    const code = expand({
      "src/loads.ts": called(pkg),
      "src/through.ts": `/** @syntax-labels tell */\nexport { tell } from "${syntax}";\n`,
      [own]: `import { tell } from "./through.js";\ntell: {\n  1;\n}\nexport {};\n`,
    });
    expect(code[own]).toContain('saidBy = "own"');
  });

  it("a checkout of a macro package that passes on a version of its own: the installed one's", () => {
    // `lib` passes on its nested version; `paths` leads to a checkout of it, with a third version.
    const name = `@typesugar/fixture-lib-${count}`;
    installVersion("checkout/node_modules", "unloaded", REGISTERS);
    write("checkout/package.json", {
      name,
      version: "2.0.0",
      typesugar: { macros: "./macros.cjs" },
    });
    write("checkout/index.d.ts", `export * from "./inner.js";\n`);
    write("checkout/inner.d.ts", `export { which } from "${pkg}";\n`);
    write(
      "checkout/syntax.d.ts",
      `/** @syntax-labels say */\nexport { say } from "${pkg}/syntax";\n`
    );
    options.paths = {
      [name]: ["./checkout/index.d.ts"],
      [`${name}/syntax`]: ["./checkout/syntax.d.ts"],
    };
    const code = expand({
      [own]: called(pkg),
      [nested]: `import { which } from "${name}";
import * as all from "${name}";
import "${name}/syntax";
export const called = which();
export const inNamespace = all.which();
say: {
  called;
}
`,
    });
    expect(code[own]).toContain('called = "own"');
    expect(code[nested]).toContain('called = "nested"');
    expect(code[nested]).toContain('inNamespace = "nested"');
    expect(code[nested]).toContain('saidBy = "nested"');
  });

  it("a checkout of a macro package that is installed under another name", () => {
    const alias = `@typesugar/fixture-alias-${count}`;
    fs.cpSync(path.join(root, lib), path.join(root, "node_modules", alias), { recursive: true });
    installVersion("checkout/node_modules", "unloaded", REGISTERS);
    write("checkout/package.json", { name: `@typesugar/fixture-lib-${count}`, version: "2.0.0" });
    write("checkout/index.d.ts", `export { which } from "${pkg}";\n`);
    options.paths = { [alias]: ["./checkout/index.d.ts"] };
    const code = expand({ [own]: called(pkg), [nested]: called(alias) });
    expect(code[own]).toContain('called = "own"');
    expect(code[nested]).toContain('called = "nested"');
  });

  it("a library that has another version of a macro package on the way, without macros", () => {
    // lib (macros) → plain → its own lib, without macros → its own version of the package.
    const name = `@typesugar/fixture-lib-${count}`;
    const plain = `node_modules/fixture-plain-${count}`;
    write(`${lib}/index.d.ts`, `export * from "fixture-plain-${count}";\n`);
    write(`${plain}/package.json`, { name: `fixture-plain-${count}`, types: "./index.d.ts" });
    write(`${plain}/index.d.ts`, `export * from "${name}";\n`);
    const old = `${plain}/node_modules/${name}`;
    write(`${old}/package.json`, { name, version: "0.1.0", types: "./index.d.ts" });
    write(`${old}/index.d.ts`, `export * from "${pkg}";\n`);
    installVersion(`${old}/node_modules`, "old", EXPORTS);
    const code = expand({ [own]: called(pkg), [nested]: called(name) });
    expect(code[own]).toContain('called = "own"');
    expect(code[nested]).toContain("called = which()");
  });

  it("a package that is linked to another loaded version while a pipeline runs on", () => {
    fs.rmSync(path.join(root, "node_modules", pkg), { recursive: true });
    installVersion("packages/first/node_modules", "first", REGISTERS);
    const first = "packages/first/src/first.ts";
    const later = "packages/later/src/later.ts";
    const tagged = `import { which, mark } from "${pkg}";
export const called = which();
/** @mark */
export function Tagged(): void {}
`;
    for (const file of [first, workspace, later]) write(file, tagged);
    write("tsconfig.json", { compilerOptions: COMPILER_OPTIONS, files: [first, workspace, later] });
    const pipeline = createPipeline(path.join(root, "tsconfig.json"));
    const code = (file: string) => pipeline.transform(path.join(root, file)).code;
    expect([first, workspace].map(code).join()).toContain('byTagged = "workspace"');
    expect(code(later)).toContain('byTagged = "first"');
    link(`packages/other/node_modules/${pkg}`, `packages/later/node_modules/${pkg}`);
    pipeline.invalidate(path.join(root, later));
    expect(code(later)).toContain('byTagged = "workspace"');
  });

  it("two namespaces that lead to one checkout, from files that find other versions", () => {
    leadToCheckout();
    const code = expand({
      "packages/other/src/again.ts": `export * from "${pkg}";\n`,
      [workspace]: called(pkg),
      [own]: `import * as mine from "${pkg}";
import * as theirs from "../packages/other/src/again.js";
export const byMine = mine.which();
export const byTheirs = theirs.which();
`,
    });
    expect(code[own]).toContain('byMine = "own"');
    expect(code[own]).toContain('byTheirs = "workspace"');
  });

  it("a @typesugar/std that isn't loaded, through a typesugar package without macros", () => {
    pkg = "@typesugar/std";
    installVersion("node_modules", "own", EXPORTS);
    installVersion(`${lib}/node_modules`, "nested", EXPORTS);
    const name = `@typesugar/fixture-lib-${count}`;
    write(`${lib}/package.json`, { name, version: "1.0.0", types: "./index.d.ts" });
    write(`${lib}/index.d.ts`, `export * from "${pkg}";\n`);
    const code = expand({ [own]: called(pkg), [nested]: called(name) });
    expect(code[own]).toContain('called = "own"');
    expect(code[nested]).toContain("called = which()");
  });

  it("the loader is asked once about each import of a file, however many tags it has", () => {
    const tags = Array.from({ length: 20 }, (_, i) => `/** @mark */\nexport function f${i}() {}\n`);
    const imports = ["a", "b", "c"].map((name) => `import "./${name}.js";\n`);
    for (const name of ["a", "b", "c"]) write(`src/${name}.ts`, "export {};\n");
    const asked = vi.spyOn(globalRegistry, "filesFoundFor");
    const text = `${imports.join("")}import { mark } from "${pkg}";\n${tags.join("")}`;
    const code = expand({ [own]: text });
    expect(code[own]).toContain('byf19 = "own"');
    expect(asked.mock.calls.filter(([specifier]) => specifier === "./a.js")).toHaveLength(1);
    asked.mockRestore();
  });

  it("a build script of a project with the package's name is no file of that version", () => {
    write("package.json", { name: pkg, version: "2.0.0", type: "module" });
    installVersion(`${lib}/node_modules`, "nested", EXPORTS);
    write(`${lib}/macros.cjs`, `module.exports = require("${pkg}/macros.cjs");\n`);
    write("start.cjs", `exports.code = globalThis.buildInTest();\n`);
    const build = () => expand({ [nested]: called(`@typesugar/fixture-lib-${count}`) })[nested];
    vi.stubGlobal("buildInTest", build);
    const { code } = createRequire(path.join(root, "start.cjs"))("./start.cjs") as { code: string };
    expect(code).toContain('called = "nested"');
  });

  it("doctor doesn't list a version whose macros don't load", () => {
    write(`packages/other/node_modules/${pkg}/macros.cjs`, `throw new Error("broken");\n`);
    write("src/own.ts", called(pkg));
    write(workspace, called(pkg));
    write("tsconfig.json", { compilerOptions: COMPILER_OPTIONS, files: [own, workspace] });
    const { check, loaded } = checkMacroPackages(root);
    expect(check.status).toBe("pass");
    expect(loaded.filter(({ name }) => name === pkg)).toHaveLength(1);
  });

  it("doctor doesn't list a @typesugar/std whose macros don't load", () => {
    const std = "packages/other/node_modules/@typesugar/std";
    write(`${std}/package.json`, {
      name: "@typesugar/std",
      version: "0.0.1",
      typesugar: { macros: "./macros" },
      exports: {
        ".": { types: "./index.d.ts", default: "./index.cjs" },
        "./macros": "./macros.cjs",
        "./package.json": "./package.json",
      },
    });
    write(`${std}/index.d.ts`, "export declare function id<A>(a: A): A;\n");
    write(`${std}/index.cjs`, "exports.id = (a) => a;\n");
    write(`${std}/macros.cjs`, `throw new Error("broken");\n`);
    write(workspace, `import { id } from "@typesugar/std";\nexport const one = id(1);\n`);
    write("tsconfig.json", { compilerOptions: COMPILER_OPTIONS, files: [workspace] });
    const { loaded } = checkMacroPackages(root);
    expect(loaded.map(({ version }) => version)).not.toContain("0.0.1");
  });

  it.each(["cjs", "mjs"])("doctor names the versions, and where they are: %s", (ext) => {
    if (ext === "mjs") {
      write(`${lib}/macros.mjs`, `import "./node_modules/${pkg}/macros.mjs";\n`);
      write(`${lib}/node_modules/${pkg}/macros.mjs`, macrosOf("nested") + REGISTERS);
      write(`${lib}/package.json`, {
        name: `@typesugar/fixture-lib-${count}`,
        version: "1.0.0",
        typesugar: { macros: "./macros.mjs" },
        types: "./index.d.ts",
      });
    }
    write("src/own.ts", called(pkg));
    write("src/nested.ts", called(`@typesugar/fixture-lib-${count}`));
    write("tsconfig.json", { compilerOptions: COMPILER_OPTIONS, include: ["src"] });
    const { check, loaded } = checkMacroPackages(root);
    expect(check.status).toBe("warn");
    expect(check.message).toContain(
      `${pkg}: 1.0.0-own in node_modules/${pkg}, ` +
        `1.0.0-nested in node_modules/@typesugar/fixture-lib-${count}/node_modules/${pkg}`
    );
    expect(loaded.filter(({ name }) => name === pkg)).toHaveLength(2);
  });
});

describe("another version of @typesugar/macros than the transformer's", () => {
  const importing = `import { comptime } from "typesugar";\nexport const x = comptime(() => 40 + 2);\n`;

  /** `typesugar`, with `version` of the package that has its macros. */
  function installTypesugar(version: string): void {
    write("node_modules/typesugar/package.json", {
      name: "typesugar",
      version,
      typesugar: { macros: "@typesugar/macros" },
      types: "./index.d.ts",
    });
    write("node_modules/typesugar/index.d.ts", `export { comptime } from "@typesugar/macros";\n`);
    write("node_modules/@typesugar/macros/package.json", {
      name: "@typesugar/macros",
      version,
      main: "./index.cjs",
      types: "./index.d.ts",
    });
    write(
      "node_modules/@typesugar/macros/index.d.ts",
      "export declare function comptime<T>(f: () => T): T;\n"
    );
    write("node_modules/@typesugar/macros/index.cjs", `globalThis.olderMacrosRan = true;\n`);
  }

  function build() {
    write("src/a.ts", importing);
    write("tsconfig.json", { compilerOptions: COMPILER_OPTIONS, include: ["src"] });
    return createPipeline(path.join(root, "tsconfig.json"), {}).transform(
      path.join(root, "src/a.ts")
    );
  }

  it("is a warning on the import, and that version doesn't run", () => {
    installTypesugar("0.0.1");
    const { code, diagnostics } = build();
    expect(code).toContain("x = 42");
    expect(diagnostics.map(({ code, severity }) => [code, severity])).toEqual([
      [TS9708.code, "warning"],
    ]);
    expect(diagnostics[0].message).toMatch(
      /'typesugar' comes with version 0\.0\.1 of @typesugar\/macros here, .* is version \d+\.\d+\.\d+/
    );
    expect("olderMacrosRan" in globalThis).toBe(false);
  });

  it("is none where the versions are the same", () => {
    const own = path.join(import.meta.dirname, "../../macros/package.json");
    installTypesugar(JSON.parse(fs.readFileSync(own, "utf-8")).version);
    expect(build().diagnostics).toEqual([]);
  });
});
