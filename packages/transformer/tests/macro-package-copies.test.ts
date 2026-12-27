/**
 * Two versions of one macro package in a project. The macro that runs is the version that the
 * file's import leads to, whichever was loaded first.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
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

function write(rel: string, content: string | object): void {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

/** A version whose macros all write `version`. It has one macro that no other version has. */
function installVersion(nodeModules: string, version: string, registersItself: boolean): void {
  const at = `${nodeModules}/${pkg}`;
  write(`${at}/package.json`, {
    name: pkg,
    // Of two with one version, TypeScript reads only one.
    version: `1.0.0-${version}`,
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
  write(
    `${at}/macros.cjs`,
    `const version = ${JSON.stringify(version)};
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
${
  registersItself
    ? "for (const macro of macros) globalThis.__typesugar_globalRegistry__.register(macro);"
    : "exports.__typesugar_macros__ = macros;"
}
`
  );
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
  resetLoadedPackages();
  config.reset();
  write("package.json", { name: "app", version: "1.0.0", type: "module" });
  installVersion("node_modules", "own", false);
  // A macro package that brings a version of its own, and runs it for its own macros.
  const lib = `node_modules/@typesugar/fixture-lib-${count}`;
  installVersion(`${lib}/node_modules`, "nested", true);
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
  installVersion("packages/other/node_modules", "workspace", true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetLoadedPackages();
  config.reset();
  fs.rmSync(root, { recursive: true, force: true });
});

/** The code of each of `files`, in a program that has them in this order. */
function expand(files: Record<string, string>): Record<string, string> {
  for (const [file, text] of Object.entries(files)) write(file, text);
  write("tsconfig.json", { compilerOptions: COMPILER_OPTIONS, files: Object.keys(files) });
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
  const own = "src/own.ts";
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
      [own]: `import { which } from "${pkg}";\nexport const called = which();\n`,
      "packages/other/src/again.ts": `export { which } from "${pkg}";\n`,
      "src/through.ts": `import { which } from "../packages/other/src/again.js";\nexport const called = which();\n`,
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
      [nested]: `import { which } from "@typesugar/fixture-lib-${count}";\nexport const called = which();\n`,
      [own]: text,
    });
    expect(code[own]).toContain('mine = "own"');
    expect(code[own]).toContain("theirs = onlyIn_nested()");
  });

  it("doctor names the versions, and where they are", () => {
    write("src/own.ts", `import { which } from "${pkg}";\nexport const called = which();\n`);
    write(
      "src/nested.ts",
      `import { which } from "@typesugar/fixture-lib-${count}";\nexport const called = which();\n`
    );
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
