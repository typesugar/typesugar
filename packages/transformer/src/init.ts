/**
 * typesugar init -- Interactive project scaffolder
 *
 * Detects the existing stack and configures typesugar automatically.
 */

import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
import * as readline from "readline";
import MagicString from "magic-string";
import { TYPESCRIPT_SUPPORT_URL } from "@typesugar/core";
import { findAiDir, scaffoldAiContext } from "./ai-context.js";
import {
  findConfigProperty,
  findExportedConfig,
  parseConfigFile,
  unwrapConfig,
} from "./config-object.js";
import {
  cannotRunPlugins,
  chosenTypeScript,
  tsPatchScripts,
  type ProjectTypeScript,
} from "./project-packages.js";
import { readTsConfigPlugins } from "./tsconfig-utils.js";

interface PackageJson {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface DetectedStack {
  packageManager: "npm" | "pnpm" | "yarn" | "bun";
  bundler: "vite" | "webpack" | "esbuild" | "rollup" | "next" | "none";
  /** The TypeScript that the project chose, if it did. */
  typescript?: ProjectTypeScript;
  hasTsConfig: boolean;
  hasTsPatch: boolean;
  configFile?: string;
}

type Persona = "end-user" | "app-developer" | "extension-author";

const COLORS = {
  reset: "\x1b[0m",
  bright: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  red: "\x1b[31m",
};

function log(message: string): void {
  console.log(message);
}

function success(message: string): void {
  console.log(`${COLORS.green}✓${COLORS.reset} ${message}`);
}

function warn(message: string): void {
  console.log(`${COLORS.yellow}⚠${COLORS.reset} ${message}`);
}

function error(message: string): void {
  console.error(`${COLORS.red}✗${COLORS.reset} ${message}`);
}

function info(message: string): void {
  console.log(`${COLORS.blue}ℹ${COLORS.reset} ${message}`);
}

function header(message: string): void {
  console.log(`\n${COLORS.bright}${COLORS.cyan}${message}${COLORS.reset}\n`);
}

/**
 * Non-interactive mode (PEP-058 Wave 10).
 *
 * When set, every prompt resolves to its default instead of blocking. This is
 * what makes `init` usable from CI and from an AI coding assistant — which
 * matters, because a tool whose whole pitch includes "your agent can set this
 * up for you" must not deadlock the moment there is no TTY.
 */
let nonInteractive = false;

export function setNonInteractive(value: boolean): void {
  nonInteractive = value;
}

/**
 * Refuse to prompt when nobody can answer.
 *
 * Without this, `typesugar init` in a pipe/CI/agent context hangs forever on
 * the first question — the worst possible failure mode, because it looks like
 * a slow install rather than a wrong invocation.
 */
function requireInteractive(): void {
  if (!process.stdin.isTTY) {
    error("typesugar init needs a terminal to ask questions, but stdin is not a TTY.");
    log("");
    log("  Run it non-interactively instead:");
    log(`    ${COLORS.cyan}npx typesugar init --yes${COLORS.reset}`);
    log("");
    log("  Options:");
    log("    --yes, -y            accept the defaults for every question");
    log("    --persona <name>     end-user | app-developer | extension-author");
    log("    --ai / --no-ai       write (or skip) AI-assistant context");
    process.exit(1);
  }
}

async function prompt(question: string): Promise<string> {
  requireInteractive();

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question(`${COLORS.cyan}?${COLORS.reset} ${question} `, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function confirm(question: string, defaultYes = true): Promise<boolean> {
  if (nonInteractive) {
    log(
      `${COLORS.cyan}?${COLORS.reset} ${question} ${COLORS.dim}→ ${defaultYes ? "yes" : "no"}${COLORS.reset}`
    );
    return defaultYes;
  }

  const hint = defaultYes ? "[Y/n]" : "[y/N]";
  const answer = await prompt(`${question} ${COLORS.dim}${hint}${COLORS.reset}`);
  if (answer === "") return defaultYes;
  return answer.toLowerCase().startsWith("y");
}

async function select<T extends string>(
  question: string,
  options: { value: T; label: string }[],
  defaultValue?: T
): Promise<T> {
  if (nonInteractive) {
    const chosen = defaultValue ?? options[0].value;
    const label = options.find((o) => o.value === chosen)?.label ?? chosen;
    // Print the VALUE, not just the label — this line ends up in a CI log, and
    // `app-developer` is what a reader can act on; the prose label is not.
    log(
      `${COLORS.cyan}?${COLORS.reset} ${question} ${COLORS.dim}→ ${chosen} (${label})${COLORS.reset}`
    );
    return chosen;
  }

  log(`${COLORS.cyan}?${COLORS.reset} ${question}`);
  options.forEach((opt, i) => {
    log(`  ${COLORS.dim}${i + 1}.${COLORS.reset} ${opt.label}`);
  });

  const answer = await prompt(`Enter choice (1-${options.length}):`);
  const index = parseInt(answer, 10) - 1;

  if (index >= 0 && index < options.length) {
    return options[index].value;
  }

  warn("Invalid selection, using first option");
  return options[0].value;
}

/**
 * The config files each bundler looks for, in its own order: the first one
 * that exists is the one it loads. esbuild has none.
 */
const CONFIG_FILES: Record<string, { names: string[]; extensions: string[] }> = {
  next: { names: ["next.config"], extensions: ["js", "mjs", "ts", "mts"] },
  vite: { names: ["vite.config"], extensions: ["js", "mjs", "ts", "cjs", "mts", "cts"] },
  webpack: {
    names: ["webpack.config", ".webpack/webpack.config", ".webpack/webpackfile"],
    extensions: ["js", "mjs", "cjs", "ts", "cts", "mts"],
  },
  rollup: { names: ["rollup.config"], extensions: ["mjs", "cjs", "ts", "js"] },
};

function findBundlerConfig(cwd: string, bundler: string): string | undefined {
  const { names, extensions } = CONFIG_FILES[bundler] ?? { names: [], extensions: [] };
  return names
    .flatMap((name) => extensions.map((extension) => `${name}.${extension}`))
    .find((file) => fs.existsSync(path.join(cwd, file)));
}

/** The config files in `cwd` a build can load the plugin from, tsup's too. */
export function findBuildConfigs(cwd: string): string[] {
  return [
    ...Object.keys(CONFIG_FILES).map((bundler) => findBundlerConfig(cwd, bundler)),
    findConfig(cwd, "tsup.config"),
  ].filter((file) => file !== undefined);
}

/** The config file `name`, in any form TypeScript or JavaScript allows. */
export function findConfig(cwd: string, name: string): string | undefined {
  return ["ts", "mts", "cts", "js", "mjs", "cjs"]
    .map((extension) => `${name}.${extension}`)
    .find((file) => fs.existsSync(path.join(cwd, file)));
}

/** Does `file`, a build config or script in `cwd`, load the typesugar plugin? */
export function loadsTypesugarPlugin(cwd: string, file: string): boolean {
  const text = fs.readFileSync(path.join(cwd, file), "utf-8");
  return importsTypesugarPlugin(parseConfigFile(file, text));
}

export function detectStack(cwd: string): DetectedStack {
  const pkgPath = path.join(cwd, "package.json");
  const pkg: PackageJson = fs.existsSync(pkgPath)
    ? JSON.parse(fs.readFileSync(pkgPath, "utf-8"))
    : {};

  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };

  let packageManager: DetectedStack["packageManager"] = "npm";
  if (fs.existsSync(path.join(cwd, "pnpm-lock.yaml"))) {
    packageManager = "pnpm";
  } else if (fs.existsSync(path.join(cwd, "yarn.lock"))) {
    packageManager = "yarn";
  } else if (["bun.lock", "bun.lockb"].some((file) => fs.existsSync(path.join(cwd, file)))) {
    packageManager = "bun";
  }

  const bundlers = ["next", "vite", "webpack", "esbuild", "rollup"] as const;
  const bundler = bundlers.find((name) => allDeps[name]) ?? "none";

  return {
    packageManager,
    bundler,
    typescript: chosenTypeScript(cwd),
    hasTsConfig: fs.existsSync(path.join(cwd, "tsconfig.json")),
    hasTsPatch: "ts-patch" in allDeps,
    configFile: findBundlerConfig(cwd, bundler),
  };
}

/**
 * The tsserver plugin name init writes. It must be something a project can
 * actually resolve: `@typesugar/transformer/language-service` is a real
 * directory entry of the transformer package (which init installs). The old
 * `typesugar/language-service` was not exported by the umbrella package, so
 * the IDE plugin silently never activated.
 */
export const LANGUAGE_SERVICE_PLUGIN_NAME = "@typesugar/transformer/language-service";

/** Plugin names that load typesugar's language service (any is fine). */
export const KNOWN_LANGUAGE_SERVICE_PLUGIN_NAMES = [
  LANGUAGE_SERVICE_PLUGIN_NAME,
  "@typesugar/ts-plugin",
];

/** The broken name older `typesugar init` versions wrote. */
export const LEGACY_BROKEN_LANGUAGE_SERVICE_PLUGIN_NAME = "typesugar/language-service";

/**
 * Install commands for a persona's packages: runtime packages (imported by
 * the app's emitted code, e.g. `typesugar`) go in `dependencies`; build-time
 * tooling goes in `devDependencies`. Installing everything with `-D` broke
 * production installs (`npm ci --omit=dev`) of the user's app.
 */
export function getInstallCommands(
  pm: DetectedStack["packageManager"],
  packages: { runtime: string[]; dev: string[] }
): string[] {
  const commands: string[] = [];
  if (packages.runtime.length > 0) commands.push(getInstallCommand(pm, packages.runtime, false));
  if (packages.dev.length > 0) commands.push(getInstallCommand(pm, packages.dev, true));
  return commands;
}

function getInstallCommand(
  pm: DetectedStack["packageManager"],
  packages: string[],
  dev = true
): string {
  const pkgList = packages.join(" ");
  switch (pm) {
    case "pnpm":
      return `pnpm add ${dev ? "-D " : ""}${pkgList}`;
    case "yarn":
      return `yarn add ${dev ? "--dev " : ""}${pkgList}`;
    case "bun":
      return `bun add ${dev ? "-d " : ""}${pkgList}`;
    default:
      return `npm install ${dev ? "--save-dev " : ""}${pkgList}`;
  }
}

/** The editor's plugin and ts-patch's. */
const TSCONFIG_PLUGINS = [
  { name: LANGUAGE_SERVICE_PLUGIN_NAME },
  { transform: "@typesugar/transformer", type: "program" },
];

/**
 * Write a tsconfig.json, or add typesugar's plugins to the one there. Without
 * `withPlugins`, for a project whose TypeScript can't run them, neither gets any.
 */
export function patchTsConfig(cwd: string, withPlugins = true): boolean {
  const tsconfigPath = path.join(cwd, "tsconfig.json");

  if (!fs.existsSync(tsconfigPath)) {
    const defaultTsConfig = {
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        esModuleInterop: true,
        skipLibCheck: true,
        declaration: true,
        outDir: "./dist",
        rootDir: "./src",
        ...(withPlugins && { plugins: TSCONFIG_PLUGINS }),
      },
      include: ["src/**/*"],
    };

    fs.writeFileSync(tsconfigPath, JSON.stringify(defaultTsConfig, null, 2));
    return true;
  }

  if (!withPlugins) return true;

  try {
    const content = fs.readFileSync(tsconfigPath, "utf-8");
    // tsconfig.json is JSONC (comments, trailing commas): parse it the way
    // TypeScript does. (Comments are not preserved on write-back.)
    const parsedConfig = ts.parseConfigFileTextToJson(tsconfigPath, content);
    if (parsedConfig.error || typeof parsedConfig.config !== "object") return false;
    const tsconfig = parsedConfig.config;

    if (!tsconfig.compilerOptions) {
      tsconfig.compilerOptions = {};
    }

    if (!tsconfig.compilerOptions.plugins) {
      tsconfig.compilerOptions.plugins = [];
    }

    const plugins = tsconfig.compilerOptions.plugins as Array<{
      name?: string;
      transform?: string;
      type?: string;
    }>;

    // Replace the broken name earlier init versions wrote.
    for (const p of plugins) {
      if (p.name === LEGACY_BROKEN_LANGUAGE_SERVICE_PLUGIN_NAME)
        p.name = LANGUAGE_SERVICE_PLUGIN_NAME;
    }
    const hasLanguageService = plugins.some(
      (p) => p.name !== undefined && KNOWN_LANGUAGE_SERVICE_PLUGIN_NAMES.includes(p.name)
    );
    const hasTransformer = plugins.some((p) => p.transform === "@typesugar/transformer");

    if (!hasLanguageService) {
      plugins.unshift(TSCONFIG_PLUGINS[0]);
    }

    if (!hasTransformer) {
      plugins.push(TSCONFIG_PLUGINS[1]);
    }

    fs.writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2));
    return true;
  } catch {
    return false;
  }
}

const PATCH_COMMAND = "ts-patch install -s";

function patchPackageJson(cwd: string): boolean {
  return editPackageJson(cwd, (pkg) => {
    const prepare = pkg.scripts?.prepare;
    if (prepare?.includes("ts-patch")) return;
    pkg.scripts = {
      ...pkg.scripts,
      prepare: prepare ? `${PATCH_COMMAND} && ${prepare}` : PATCH_COMMAND,
    };
  });
}

/**
 * Take out of the `prepare` script what `patchPackageJson` put there, in a project that has moved
 * to TypeScript 7: ts-patch crashes on it, and with it every install. False if nothing was taken
 * out: there was nothing, or package.json can't be written.
 */
function dropTsPatch(cwd: string): boolean {
  if ((chosenTypeScript(cwd)?.major ?? 6) <= 6) return false;
  let removed = false;
  const saved = editPackageJson(cwd, (pkg) => {
    const [first, ...rest] = pkg.scripts?.prepare?.split(" && ") ?? [];
    if (first !== PATCH_COMMAND) return;
    removed = true;
    const { prepare: _, ...others } = pkg.scripts!;
    pkg.scripts = rest.length > 0 ? { ...pkg.scripts, prepare: rest.join(" && ") } : others;
  });
  if (!removed || !saved) return false;
  success('Removed ts-patch from the "prepare" script: it crashes on TypeScript 7');
  return true;
}

function editPackageJson(cwd: string, edit: (pkg: PackageJson) => void): boolean {
  const pkgPath = path.join(cwd, "package.json");
  try {
    const before = fs.readFileSync(pkgPath, "utf-8");
    const pkg = JSON.parse(before) as PackageJson;
    edit(pkg);
    if (JSON.stringify(pkg) !== JSON.stringify(JSON.parse(before))) {
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
    }
    return true;
  } catch {
    return false;
  }
}

function generateViteConfig(): string {
  return `import { defineConfig } from "vite";
import typesugar from "unplugin-typesugar/vite";

export default defineConfig({
  plugins: [typesugar()],
});
`;
}

function generateWebpackConfig(): string {
  return `const typesugar = require("unplugin-typesugar/webpack");

module.exports = {
  plugins: [typesugar.default()],
  // ... your other webpack config
};
`;
}

function generateEsbuildConfig(): string {
  return `import { build } from "esbuild";
import typesugar from "unplugin-typesugar/esbuild";

build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  outfile: "dist/bundle.js",
  plugins: [typesugar()],
});
`;
}

function generateRollupConfig(): string {
  return `import typesugar from "unplugin-typesugar/rollup";

export default {
  input: "src/index.ts",
  output: {
    file: "dist/bundle.js",
    format: "es",
  },
  plugins: [typesugar()],
};
`;
}

export function patchBundlerConfig(
  cwd: string,
  bundler: DetectedStack["bundler"],
  configFile?: string
): { created: boolean; patched: boolean; alreadyConfigured?: boolean; file?: string } {
  if (bundler === "none" || bundler === "next") {
    return { created: false, patched: false };
  }

  const generators: Record<string, () => string> = {
    vite: generateViteConfig,
    webpack: generateWebpackConfig,
    esbuild: generateEsbuildConfig,
    rollup: generateRollupConfig,
  };

  const defaultFiles: Record<string, string> = {
    vite: "vite.config.ts",
    webpack: "webpack.config.js",
    esbuild: "build.js",
    rollup: "rollup.config.js",
  };

  if (!configFile) {
    const newFile = defaultFiles[bundler];
    try {
      // `wx`: a file of that name is the user's, such as an esbuild project's build script.
      fs.writeFileSync(path.join(cwd, newFile), generators[bundler](), { flag: "wx" });
      return { created: true, patched: false, file: newFile };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      configFile = newFile;
    }
  }

  const fullPath = path.join(cwd, configFile);
  const content = fs.readFileSync(fullPath, "utf-8");

  if (importsTypesugarPlugin(parseConfigFile(configFile, content))) {
    return { created: false, patched: false, alreadyConfigured: true, file: configFile };
  }

  // esbuild "configs" are arbitrary build scripts — patching one textually
  // is too risky, so those stay hint-only.
  if (bundler === "esbuild") {
    return { created: false, patched: false, file: configFile };
  }

  const patched = injectPluginIntoConfig(content, bundler, configFile);
  if (patched === undefined) {
    return { created: false, patched: false, file: configFile };
  }

  fs.writeFileSync(fullPath, patched);
  return { created: false, patched: true, file: configFile };
}

/** Does the config already load the plugin, from any entry of `unplugin-typesugar` or through `typesugar`? */
function importsTypesugarPlugin(sourceFile: ts.SourceFile): boolean {
  const isPlugin = (node: ts.Node | undefined): boolean =>
    node !== undefined &&
    ts.isStringLiteralLike(node) &&
    /^(?:unplugin-typesugar(?:\/.+)?|typesugar\/(?:vite|webpack|esbuild|rollup|tsup))$/.test(
      node.text
    );
  const visit = (node: ts.Node): boolean => {
    if (ts.isImportDeclaration(node)) {
      return !isTypeOnlyImport(node.importClause) && isPlugin(node.moduleSpecifier);
    }
    if (ts.isImportEqualsDeclaration(node) && node.isTypeOnly) return false;
    if (ts.isExternalModuleReference(node)) return isPlugin(node.expression);
    if (ts.isCallExpression(node) && isPlugin(node.arguments[0])) return true;
    return ts.forEachChild(node, visit) ?? false;
  };
  return visit(sourceFile);
}

function isTypeOnlyImport(clause: ts.ImportClause | undefined): boolean {
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const names = clause.namedBindings;
  if (clause.name || !names || !ts.isNamedImports(names)) return false;
  return names.elements.length > 0 && names.elements.every((element) => element.isTypeOnly);
}

/**
 * The object literal a bundler config evaluates to: exported as it is, from
 * `defineConfig(...)`, from a function's only `return`, or through a `const`.
 * Undefined for any other shape, such as an array of configs.
 */
function findBundlerConfigObject(
  expression: ts.Expression,
  sourceFile: ts.SourceFile
): ts.ObjectLiteralExpression | undefined {
  const expr = unwrapConfig(expression);
  if (ts.isObjectLiteralExpression(expr)) return expr;
  if (ts.isIdentifier(expr)) {
    const initializer = sourceFile.statements
      .filter(ts.isVariableStatement)
      .flatMap((stmt) => [...stmt.declarationList.declarations])
      .find((d) => ts.isIdentifier(d.name) && d.name.text === expr.text)?.initializer;
    // One step: a chain (or a cycle) of names is not worth following.
    return initializer && !ts.isIdentifier(initializer)
      ? findBundlerConfigObject(initializer, sourceFile)
      : undefined;
  }
  if (ts.isArrowFunction(expr) && !ts.isBlock(expr.body)) {
    return findBundlerConfigObject(expr.body, sourceFile);
  }
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    const returned: Array<ts.Expression | undefined> = [];
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node)) returned.push(node.expression);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(expr.body, visit);
    const [only] = returned;
    const value = returned.length === 1 && only ? unwrapConfig(only) : undefined;
    return value && ts.isObjectLiteralExpression(value) ? value : undefined;
  }
  return undefined;
}

/**
 * Add the typesugar plugin to an existing bundler config: `typesugar()` as the
 * first element of the config's own `plugins: [...]`, and its import (or
 * `require`) after the last one. Undefined when the config has no such array;
 * the caller then prints how to add it by hand.
 *
 * The syntax tree says where; the two insertions go into the text, which
 * leaves the user's comments and formatting as they are.
 */
export function injectPluginIntoConfig(
  content: string,
  bundler: "vite" | "webpack" | "rollup",
  fileName = `${bundler}.config.ts`
): string | undefined {
  const sourceFile = parseConfigFile(fileName, content);
  const exported = findExportedConfig(sourceFile);
  const config = exported && findBundlerConfigObject(exported.expression, sourceFile);
  const plugins = config && findConfigProperty(config, "plugins");
  if (!plugins || typeof plugins === "string") return undefined;
  if (!ts.isArrayLiteralExpression(plugins.initializer)) return undefined;

  if (bindsName(sourceFile, "typesugar")) return undefined;

  const s = new MagicString(content);
  const { elements } = plugins.initializer;
  s.appendLeft(
    plugins.initializer.getStart(sourceFile) + 1,
    `typesugar()${elements.length > 0 ? ", " : ""}`
  );

  // unplugin's CommonJS entry has the factory on `.default`.
  const imports = sourceFile.statements.filter(ts.isImportDeclaration);
  const useRequire = exported.commonJs && imports.length === 0;
  const importLine = useRequire
    ? `const typesugar = require("unplugin-typesugar/${bundler}").default;`
    : `import typesugar from "unplugin-typesugar/${bundler}";`;
  const anchor = useRequire
    ? sourceFile.statements
        .filter((stmt) => stmt.end <= plugins.pos && (isPrologue(stmt) || isRequire(stmt)))
        .at(-1)
    : imports.at(-1);
  if (anchor) {
    const comments = ts.getTrailingCommentRanges(content, anchor.getEnd());
    s.appendLeft(comments?.at(-1)?.end ?? anchor.getEnd(), `\n${importLine}`);
  } else {
    // A `#!` line must stay first.
    const start = ts.getShebang(content)?.length;
    if (start === undefined) s.prepend(`${importLine}\n`);
    else s.appendLeft(start, `\n${importLine}`);
  }
  return s.toString();
}

/** Does the file declare or import `name` anywhere? */
function bindsName(sourceFile: ts.SourceFile, name: string): boolean {
  const visit = (node: ts.Node): boolean =>
    ((ts.isVariableDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isParameter(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isImportClause(node) ||
      ts.isImportSpecifier(node) ||
      ts.isNamespaceImport(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name) &&
      node.name.text === name) ||
    (ts.forEachChild(node, visit) ?? false);
  return visit(sourceFile);
}

/** `"use strict";` */
function isPrologue(stmt: ts.Statement): boolean {
  return ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression);
}

/** `const x = require("...")`, with or without a property read or call on the result. */
function isRequire(stmt: ts.Statement): boolean {
  const init = ts.isVariableStatement(stmt)
    ? stmt.declarationList.declarations[0]?.initializer
    : undefined;
  let expr: ts.Expression | undefined = init;
  while (expr) {
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
      return expr.expression.text === "require";
    }
    if (!ts.isCallExpression(expr) && !ts.isPropertyAccessExpression(expr)) return false;
    expr = expr.expression;
  }
  return false;
}

export function createExampleFile(cwd: string): void {
  const srcDir = path.join(cwd, "src");
  if (!fs.existsSync(srcDir)) {
    fs.mkdirSync(srcDir, { recursive: true });
  }

  const examplePath = path.join(srcDir, "typesugar-example.ts");
  if (fs.existsSync(examplePath)) {
    return;
  }

  const content = `/**
 * typesugar Example
 *
 * This file demonstrates basic typesugar features.
 * Run \`typesugar build\` or your bundler to see macro expansion.
 */

// Can't be resolved, on purpose: the typesugar transformer removes this import, so a
// file built without the transformer fails to bundle or load.
import "typesugar/required";

import { comptime, derive, Eq, Clone, Debug, Json } from "typesugar";

// Method syntax (.equals(), .clone(), ...) is opt-in per file (PEP-052):
// each side-effect import below activates one family of derived methods.
import "@typesugar/std/syntax/eq"; // .equals()
import "@typesugar/std/syntax/clone"; // .clone()
import "@typesugar/std/syntax/debug"; // .debug()
import "@typesugar/std/syntax/json"; // .toJson()

// Compile-time evaluation: this runs at build time, not runtime
const BUILD_TIME = comptime(new Date().toISOString());
const COMPUTED_VALUE = comptime(() => {
  let sum = 0;
  for (let i = 1; i <= 100; i++) sum += i;
  return sum;
});

console.log(\`Built at: \${BUILD_TIME}\`);
console.log(\`Sum of 1-100: \${COMPUTED_VALUE}\`);

// Auto-derived implementations
@derive(Eq, Clone, Debug, Json)
class User {
  constructor(
    public id: number,
    public name: string,
    public email: string,
  ) {}
}

const user1 = new User(1, "Alice", "alice@example.com");
const user2 = user1.clone();

console.log(user1.debug());
console.log(\`Equal: \${user1.equals(user2)}\`);
console.log(\`JSON: \${JSON.stringify(user1.toJson())}\`);
`;

  fs.writeFileSync(examplePath, content);
}

/**
 * `runtime` lists every package `createExampleFile`'s file imports: a strict
 * package manager such as pnpm doesn't make a dependency's own dependencies
 * importable.
 */
export function getPackagesForPersona(
  persona: Persona,
  bundler: DetectedStack["bundler"],
  typescript?: ProjectTypeScript
): { runtime: string[]; dev: string[] } {
  const dev: string[] = ["@typesugar/transformer"];
  if (!typescript) dev.push("typescript@6");

  if (bundler !== "none") {
    dev.push("unplugin-typesugar");
  }

  switch (persona) {
    case "end-user":
      return { runtime: [], dev };

    case "app-developer":
      return {
        runtime: ["typesugar", "@typesugar/std"],
        dev,
      };

    case "extension-author":
      return {
        runtime: ["typesugar", "@typesugar/std", "@typesugar/core"],
        dev: [...dev, "@typesugar/testing"],
      };
  }
}

/**
 * Scaffold AI-assistant context into the project (PEP-058 Wave 6).
 *
 * `aiMode` is the CLI's `--ai` / `--no-ai`; `undefined` means "ask".
 */
async function scaffoldAiContextStep(cwd: string, aiMode: boolean | undefined): Promise<void> {
  const aiDir = findAiDir();
  if (!aiDir) return; // package installed without its ai/ assets — nothing to do

  let wanted = aiMode;
  if (wanted === undefined) {
    header("AI assistant context");
    log("typesugar can write an AGENTS.md describing how macros work in this");
    log("project, so Claude Code / Cursor / Copilot don't break your build by");
    log("'cleaning up' macro imports or hand-writing generated code.");
    log("");
    wanted = await confirm("Add AI assistant context (AGENTS.md)?", true);
  }
  if (!wanted) return;

  // Install the Claude Code skill when the project already uses Claude Code,
  // or when --ai was passed explicitly (an opt-in for everything).
  const installSkill = aiMode === true || fs.existsSync(path.join(cwd, ".claude"));

  const result = scaffoldAiContext(cwd, aiDir, installSkill);

  if (result.agentsMd === "created") success("Created AGENTS.md");
  else if (result.agentsMd === "updated") success("Updated the typesugar section of AGENTS.md");
  else info("AGENTS.md already up to date");

  if (result.claudePointer === "created") {
    success("Created CLAUDE.md (points at AGENTS.md)");
  } else if (result.claudePointer === "exists") {
    info("CLAUDE.md exists — add this line so Claude Code picks up the context:");
    log(`    ${COLORS.cyan}See @AGENTS.md for typesugar usage rules.${COLORS.reset}`);
  }

  if (result.skill === "installed") {
    success("Installed the typesugar skill (.claude/skills/typesugar/)");
  }
}

export interface InitOptions {
  /** Accept every default without prompting (CI / AI-agent friendly). */
  yes?: boolean;
  /** Skip the persona question by answering it up front. */
  persona?: Persona;
  /** Write (true) or skip (false) AI-assistant context. undefined = ask. */
  ai?: boolean;
}

function warnAboutPlugins(typescript: ProjectTypeScript): void {
  warn(
    `This project's TypeScript is ${typescript.version}. Editors and ts-patch need 6 to run typesugar,`
  );
  log("  so init doesn't set them up. The typesugar commands and the bundler plugins work.");
  log(`  See ${TYPESCRIPT_SUPPORT_URL}`);
}

/** Name what is left of a setup for TypeScript 6, in a project on another. */
function reportLeftovers(cwd: string, typescript: ProjectTypeScript): void {
  const scripts = tsPatchScripts(cwd);
  if (scripts.length > 0) {
    warn(`These scripts run ts-patch, which can't run typesugar here: ${scripts.join(", ")}`);
    if ((typescript.major ?? 0) > 6) {
      log(
        "  Take it out of them: it crashes on this TypeScript, and fails `npm install` in prepare."
      );
    }
    log("  Build with `typesugar build` instead of `tspc`.");
  }
  const read = readTsConfigPlugins(path.join(cwd, "tsconfig.json"));
  const unused = [
    ...(detectStack(cwd).hasTsPatch ? ["ts-patch in package.json"] : []),
    ...(!("error" in read) &&
    read.plugins.some(
      (p) =>
        p.transform === "@typesugar/transformer" ||
        KNOWN_LANGUAGE_SERVICE_PLUGIN_NAMES.includes(p.name ?? "")
    )
      ? ["typesugar's plugins in tsconfig.json"]
      : []),
  ];
  if (unused.length > 0) info(`You can remove what needs TypeScript 6: ${unused.join(", ")}`);
}

export async function runInit(verbose: boolean, options: InitOptions = {}): Promise<void> {
  const cwd = process.cwd();
  const aiMode = options.ai;

  setNonInteractive(options.yes === true);

  header("🧊 typesugar init");

  log("Detecting your project setup...\n");
  const stack = detectStack(cwd);

  info(`Package manager: ${COLORS.bright}${stack.packageManager}${COLORS.reset}`);
  info(`Bundler: ${COLORS.bright}${stack.bundler}${COLORS.reset}`);
  info(`TypeScript: ${stack.typescript?.version ?? "will be installed"}`);
  info(`tsconfig.json: ${stack.hasTsConfig ? "exists" : "will be created"}`);
  info(`ts-patch: ${stack.hasTsPatch ? "installed" : "will be installed on TypeScript 6"}`);

  if (stack.configFile) {
    info(`Config file: ${stack.configFile}`);
  }

  log("");

  const persona = await select<Persona>(
    "What describes you best?",
    [
      {
        value: "end-user",
        label: "I'm using a library built with typesugar",
      },
      {
        value: "app-developer",
        label: "I want to use typesugar in my app/library",
      },
      {
        value: "extension-author",
        label: "I want to write custom macros or extensions",
      },
    ],
    // Non-interactive default: `app-developer` — the middle option, and the
    // only one that is never *wrong*. `end-user` would under-install (no macro
    // packages), `extension-author` would over-install.
    options.persona ?? "app-developer"
  );

  const packages = getPackagesForPersona(persona, stack.bundler, stack.typescript);

  log("");
  header("Installation Plan");

  if (packages.runtime.length > 0) {
    info(`Runtime packages: ${packages.runtime.join(", ")}`);
  }
  info(`Dev packages: ${packages.dev.join(", ")}`);

  const proceed = await confirm("\nProceed with installation?");
  if (!proceed) {
    log("Aborted.");
    process.exit(0);
  }

  log("");
  header("Installing packages...");

  const installCmds = getInstallCommands(stack.packageManager, packages);

  const { execSync } = await import("child_process");
  const install = (installCmd: string): void => {
    info(`Running: ${installCmd}`);
    log("");
    try {
      execSync(installCmd, { cwd, stdio: "inherit" });
      success("Packages installed");
    } catch {
      // Yarn 1 and bun run the `prepare` script here, on the TypeScript that they just installed.
      if (dropTsPatch(cwd)) return install(installCmd);
      const typescript = chosenTypeScript(cwd);
      if (cannotRunPlugins(typescript)) reportLeftovers(cwd, typescript);
      error("Package installation failed, so init stopped there.");
      log(`\nFix the error above and run typesugar init again. The command was:\n  ${installCmd}`);
      process.exit(1);
    }
  };
  dropTsPatch(cwd);
  installCmds.forEach(install);
  dropTsPatch(cwd);

  // Only now is the project's TypeScript known: `latest` or `^7.1.2` may say something else than
  // what was installed before.
  const typescript = chosenTypeScript(cwd);
  const withPlugins = !typescript || typescript.major === 6;
  if (!withPlugins) {
    warnAboutPlugins(typescript);
  } else if (!stack.hasTsPatch) {
    getInstallCommands(stack.packageManager, { runtime: [], dev: ["ts-patch"] }).forEach(install);
  }

  header("Configuring project...");

  if (patchTsConfig(cwd, withPlugins)) {
    if (withPlugins) success("tsconfig.json configured with typesugar transformer");
    else if (stack.hasTsConfig) info("tsconfig.json needs no changes");
    else success("Created tsconfig.json");
  } else {
    warn("Could not patch tsconfig.json - please add the plugin manually");
  }

  if (!withPlugins) {
    reportLeftovers(cwd, typescript);
  } else if (patchPackageJson(cwd)) {
    success('Added "prepare" script for ts-patch');
  }

  if (stack.bundler === "next") {
    warn("Next.js is not yet supported by `typesugar init` — no plugin was configured.");
    log("  The transformer must be wired manually through a custom webpack config;");
    log("  see https://typesugar.org/getting-started/environments/webpack for the");
    log("  building blocks. Track Next.js support in the typesugar issue tracker.");
  }

  const bundlerResult = patchBundlerConfig(cwd, stack.bundler, stack.configFile);
  if (bundlerResult.created) {
    success(`Created ${bundlerResult.file} with typesugar plugin`);
  } else if (bundlerResult.patched) {
    success(`Patched ${bundlerResult.file}: added unplugin-typesugar to plugins`);
  } else if (bundlerResult.alreadyConfigured) {
    success(`${bundlerResult.file} already configured with unplugin-typesugar`);
  } else if (bundlerResult.file) {
    warn(`${bundlerResult.file} exists - add unplugin-typesugar manually`);
    log(`\n  Example for ${stack.bundler}:`);
    log(`  import typesugar from "unplugin-typesugar/${stack.bundler}";`);
    log(`  // Add typesugar() to your plugins array`);
  }

  if (persona !== "end-user") {
    createExampleFile(cwd);
    success("Created src/typesugar-example.ts");
  }

  // AI-assistant context (PEP-058 Wave 6). Offered to every persona — the
  // end-user persona (someone consuming a typesugar-powered library) is
  // exactly who benefits most from their assistant knowing not to "clean up"
  // a macro import.
  await scaffoldAiContextStep(cwd, aiMode);

  if (withPlugins) {
    header("Running ts-patch install...");
    try {
      execSync("npx ts-patch install -s", { cwd, stdio: "inherit" });
      success("ts-patch installed");
    } catch {
      warn("ts-patch install failed - run manually: npx ts-patch install");
    }
  }

  header("✨ Setup complete!");

  log("Next steps:");
  log("");
  log(`  1. ${COLORS.dim}Build your project:${COLORS.reset}`);

  if (stack.bundler === "vite") {
    log(`     ${COLORS.cyan}npx vite build${COLORS.reset}`);
  } else if (stack.bundler === "next") {
    log(`     ${COLORS.cyan}npx next build${COLORS.reset}`);
  } else {
    log(`     ${COLORS.cyan}npx typesugar build${COLORS.reset}`);
  }

  log("");
  log(`  2. ${COLORS.dim}Check macro expansion:${COLORS.reset}`);
  log(`     ${COLORS.cyan}npx typesugar expand src/typesugar-example.ts${COLORS.reset}`);

  log("");
  log(`  3. ${COLORS.dim}Run diagnostics if issues arise:${COLORS.reset}`);
  log(`     ${COLORS.cyan}npx typesugar doctor${COLORS.reset}`);

  log("");
  info("Documentation: https://typesugar.org/getting-started/");
  log("");
}
