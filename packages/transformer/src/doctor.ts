/**
 * typesugar doctor -- Diagnostic checker
 *
 * Verifies that typesugar is properly configured and working.
 */

import * as fs from "fs";
import * as path from "path";
import * as nodeModule from "module";
import * as ts from "typescript";
import { config, TYPESCRIPT_SUPPORT_URL } from "@typesugar/core";
import { loadedMacroPackages, loadMacroPackages, type LoadedMacroPackage } from "./macro-loader.js";
import { macroTransformerFactory } from "./pipeline.js";
import {
  KNOWN_LANGUAGE_SERVICE_PLUGIN_NAMES,
  LANGUAGE_SERVICE_PLUGIN_NAME,
  LEGACY_BROKEN_LANGUAGE_SERVICE_PLUGIN_NAME,
  detectStack,
  findBuildConfigs,
  findConfig,
  loadsTypesugarPlugin,
} from "./init.js";
import {
  cannotRunPlugins,
  findInstalledPackage,
  findProjectTypeScript,
  projectTypeScript,
  readPackageJson,
  scriptsRunning,
  selfAndAncestors,
  tsPatchScripts,
} from "./project-packages.js";
import { createProjectHost, inProject } from "./project-typescript.js";
import { parseTsConfig, readTsConfigPlugins } from "./tsconfig-utils.js";

/** Can the project use package `name`: declared in its package.json, or installed where Node finds it? */
function hasPackage(cwd: string, name: string): boolean {
  return declaresPackage(cwd, name) || findInstalledPackage(cwd, name) !== undefined;
}

function declaresPackage(cwd: string, name: string): boolean {
  const pkg = readPackageJson(cwd);
  return name in { ...pkg?.dependencies, ...pkg?.devDependencies };
}

/**
 * Does the project compile through a patched tsc? Only then do the ts-patch
 * checks apply: a project that builds with `typesugar build`, runs under
 * `node --import typesugar/register` or uses a bundler plugin expands macros
 * without it. A script that runs `tspc` says so, and so does one that runs
 * `tsc` with the `{ "transform": "@typesugar/transformer" }` plugin in the
 * tsconfig. ts-patch as a dependency says so too, except beside a bundler
 * plugin: `typesugar init` installs both.
 */
function usesPatchedTsc(cwd: string): boolean {
  return (
    scriptsRunning(cwd, /(^|[\s;&|(])tspc(?=$|[\s;&|)])/).length > 0 ||
    runsTscWithTransform(cwd) ||
    (declaresPackage(cwd, "ts-patch") && !usesBundlerPlugin(cwd))
  );
}

function runsTscWithTransform(cwd: string): boolean {
  return scriptsRunning(cwd, /(^|[\s;&|(])tsc(?=$|[\s;&|)])/).length > 0 && hasTransformPlugin(cwd);
}

function usesBundlerPlugin(cwd: string): boolean {
  return (
    declaresPackage(cwd, "unplugin-typesugar") ||
    findBuildConfigs(cwd).some((file) => loadsTypesugarPlugin(cwd, file))
  );
}

/** Does tsconfig.json list `{ "transform": "@typesugar/transformer" }`? */
function hasTransformPlugin(cwd: string): boolean {
  const tsconfigPath = path.join(cwd, "tsconfig.json");
  if (!fs.existsSync(tsconfigPath)) return false;
  try {
    const read = readTsConfigPlugins(tsconfigPath);
    return !("error" in read) && read.plugins.some((p) => p.transform === "@typesugar/transformer");
  } catch {
    return false;
  }
}

/**
 * The scripts that run ts-patch on TypeScript 7, where it crashes. A `prepare` script that runs
 * it fails every install, whatever the project builds with.
 */
function crashingTsPatchScripts(cwd: string): string[] {
  return (projectTypeScript(cwd)?.major ?? 6) > 6 ? tsPatchScripts(cwd) : [];
}

/** For the checks that would have a project set up what its TypeScript can't run. */
const NEEDS_TYPESCRIPT_6 = "It can't run on the project's TypeScript";

const NO_PATCHED_TSC =
  "Not needed: no patched tsc (typesugar build, the Node loader and bundler plugins expand macros themselves)";

interface DiagnosticCheck {
  name: string;
  status: "pass" | "fail" | "warn" | "skip";
  message: string;
  fix?: string;
}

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

function statusIcon(status: DiagnosticCheck["status"]): string {
  switch (status) {
    case "pass":
      return `${COLORS.green}✓${COLORS.reset}`;
    case "fail":
      return `${COLORS.red}✗${COLORS.reset}`;
    case "warn":
      return `${COLORS.yellow}⚠${COLORS.reset}`;
    case "skip":
      return `${COLORS.dim}○${COLORS.reset}`;
  }
}

function header(message: string): void {
  console.log(`\n${COLORS.bright}${COLORS.cyan}${message}${COLORS.reset}\n`);
}

function printCheck(check: DiagnosticCheck): void {
  console.log(`${statusIcon(check.status)} ${check.name}`);
  if (check.status !== "pass" && check.status !== "skip") {
    console.log(`  ${COLORS.dim}${check.message}${COLORS.reset}`);
    if (check.fix) {
      console.log(`  ${COLORS.blue}Fix:${COLORS.reset} ${check.fix}`);
    }
  }
}

function checkPackageJson(cwd: string): DiagnosticCheck {
  const pkgPath = path.join(cwd, "package.json");

  if (!fs.existsSync(pkgPath)) {
    return {
      name: "package.json exists",
      status: "fail",
      message: "No package.json found in current directory",
      fix: "Run `npm init` or `pnpm init` to create one",
    };
  }

  return {
    name: "package.json exists",
    status: "pass",
    message: "",
  };
}

/** Does tsconfig.json list typesugar's language service plugin? */
function listsEditorPlugin(cwd: string): boolean {
  const tsconfigPath = path.join(cwd, "tsconfig.json");
  if (!fs.existsSync(tsconfigPath)) return false;
  const read = readTsConfigPlugins(tsconfigPath);
  return (
    !("error" in read) &&
    read.plugins.some(
      (p) => p.name !== undefined && KNOWN_LANGUAGE_SERVICE_PLUGIN_NAMES.includes(p.name)
    )
  );
}

/** What runs typesugar inside the project's own TypeScript, which must then be 6. */
function needsTypeScript6(cwd: string): string[] {
  return [
    ...(listsEditorPlugin(cwd) ? ["your editor"] : []),
    ...(usesPatchedTsc(cwd) || crashingTsPatchScripts(cwd).length > 0 ? ["ts-patch"] : []),
    ...(declaresPackage(cwd, "ts-loader") && !usesBundlerPlugin(cwd) ? ["ts-loader"] : []),
  ];
}

/**
 * typesugar checks and builds with its own TypeScript 6, whatever the project
 * has. The project's version matters where typesugar runs inside it (the
 * editor, ts-patch, ts-loader). Before 6, `tsc` also has other defaults than
 * `typesugar check`, so their errors differ.
 */
export function checkTypeScript(cwd: string): DiagnosticCheck {
  const name = "TypeScript version";
  const fix = "npm install --save-dev typescript@6";
  // checkPackageJson reports a missing package.json.
  if (!fs.existsSync(path.join(cwd, "package.json"))) {
    return { name, status: "skip", message: "No package.json" };
  }
  if (!readPackageJson(cwd)) {
    return { name, status: "fail", message: "Could not parse package.json" };
  }

  const own = projectTypeScript(cwd);
  if (!own) {
    if (!listsEditorPlugin(cwd)) {
      return { name, status: "pass", message: "none in the project; typesugar has its own" };
    }
    return {
      name,
      status: "warn",
      message:
        "None in the project. typesugar has its own, but the editor plugin in tsconfig.json " +
        "runs in the project's (the VS Code extension has its own copy)",
      fix,
    };
  }

  const { version, major } = own;
  if (major === undefined) {
    return {
      name,
      status: "warn",
      message: `package.json asks for TypeScript ${version}, and none is installed`,
      fix: "Install the project's packages, then run typesugar doctor again",
    };
  }
  if (major === 6) return { name, status: "pass", message: `v${version}` };
  const needs = needsTypeScript6(cwd);
  if (major > 6 && needs.length === 0) {
    return { name, status: "pass", message: `${version}; typesugar runs on its own TypeScript 6` };
  }
  const reasons = [
    ...(major < 6 ? ["its errors differ from tsc's"] : []),
    ...(needs.length > 0 ? [`${needs.join(" and ")} can't run typesugar on ${version}`] : []),
  ];
  return {
    name,
    status: "warn",
    message:
      `The project has TypeScript ${version}, and typesugar uses its own TypeScript 6` +
      `${reasons.length > 0 ? `: ${reasons.join(", and ")}` : ""}. See ${TYPESCRIPT_SUPPORT_URL}`,
    fix,
  };
}

/**
 * Before Node.js 22.15 (and in 23.0 to 23.4), macro packages from outside
 * typesugar load the project's TypeScript, and 7 has nothing for them
 * (see macro-typescript.ts).
 */
export function checkMacroPackageTypeScript(
  cwd: string,
  hasHooks = "registerHooks" in nodeModule
): DiagnosticCheck {
  const name = "Macro packages from outside typesugar";
  const approved = config.get<string[]>("security.allowedMacroPackages") ?? [];
  if (approved.length === 0) return { name, status: "skip", message: "None approved" };
  const own = projectTypeScript(cwd);
  if (hasHooks || !own?.major || own.major < 7) return { name, status: "pass", message: "" };
  return {
    name,
    status: "warn",
    message: `On Node.js ${process.version} they can't run in a project on TypeScript ${own.version}. See ${TYPESCRIPT_SUPPORT_URL}`,
    fix: "Update Node.js to 22.15, 23.5 or later",
  };
}

function checkTsConfig(cwd: string): DiagnosticCheck {
  const tsconfigPath = path.join(cwd, "tsconfig.json");

  if (!fs.existsSync(tsconfigPath)) {
    return {
      name: "tsconfig.json exists",
      status: "fail",
      message: "No tsconfig.json found",
      fix: "Run `npx tsc --init` or `typesugar init`",
    };
  }

  return {
    name: "tsconfig.json exists",
    status: "pass",
    message: "",
  };
}

export function checkTransformerPlugin(cwd: string): DiagnosticCheck {
  const tsconfigPath = path.join(cwd, "tsconfig.json");

  if (!fs.existsSync(tsconfigPath)) {
    return {
      name: "Transformer plugin configured",
      status: "skip",
      message: "No tsconfig.json",
    };
  }
  if (cannotRunPlugins(projectTypeScript(cwd))) {
    return { name: "Transformer plugin configured", status: "skip", message: NEEDS_TYPESCRIPT_6 };
  }

  try {
    const read = readTsConfigPlugins(tsconfigPath);
    if ("error" in read) {
      return {
        name: "Transformer plugin configured",
        status: "fail",
        message: `Could not parse tsconfig.json: ${read.error}`,
      };
    }

    const hasTransformer = read.plugins.some((p) => p.transform === "@typesugar/transformer");

    if (!hasTransformer && !usesPatchedTsc(cwd)) {
      return {
        name: "Transformer plugin configured",
        status: "skip",
        message: NO_PATCHED_TSC,
      };
    }

    if (!hasTransformer) {
      return {
        name: "Transformer plugin configured",
        status: "fail",
        message: "@typesugar/transformer not found in tsconfig plugins",
        fix: 'Add { "transform": "@typesugar/transformer" } to compilerOptions.plugins',
      };
    }

    return {
      name: "Transformer plugin configured",
      status: "pass",
      message: "",
    };
  } catch {
    return {
      name: "Transformer plugin configured",
      status: "fail",
      message: "Could not parse tsconfig.json",
    };
  }
}

/** `<package>` or `@scope/<package>` of a module name. */
function packageOf(moduleName: string): string {
  return moduleName
    .split("/")
    .slice(0, moduleName.startsWith("@") ? 2 : 1)
    .join("/");
}

/**
 * When an editor running the project's own TypeScript can't find `plugin`: how
 * to fix it. tsserver looks in the `node_modules` holding
 * the real TypeScript and in those above it, never from the project. pnpm keeps
 * the real one in the workspace root's store, or in a store shared by every
 * project. Undefined when the plugin is found, or when the project's
 * TypeScript isn't.
 */
function fixForUnfindableEditorPlugin(cwd: string, plugin: string): string | undefined {
  // Yarn Plug'n'Play has no node_modules to look in.
  if (process.versions.pnp) return undefined;
  let typescriptDir: string;
  try {
    const manifest = nodeModule
      .createRequire(path.join(cwd, "package.json"))
      .resolve("typescript/package.json");
    typescriptDir = path.dirname(fs.realpathSync(manifest));
  } catch {
    return undefined;
  }
  const name = packageOf(plugin);
  let installDir = cwd;
  for (let dir = path.dirname(typescriptDir); ; dir = path.dirname(dir)) {
    if (path.basename(dir) === "node_modules") {
      if (fs.existsSync(path.join(dir, name, "package.json"))) return undefined;
      installDir = path.dirname(dir);
    } else if (fs.existsSync(path.join(dir, "node_modules", name, "package.json"))) {
      return undefined;
    }
    if (dir === path.dirname(dir)) break;
  }
  const fromInstallDir = path.relative(installDir, fs.realpathSync(cwd));
  const inProject = !path.isAbsolute(fromInstallDir) && fromInstallDir.split(path.sep)[0] !== "..";
  if (inProject) return `Install ${name} as a devDependency in ${installDir}`;

  const location = `the plugin's location, ${cwd}: https://typesugar.org/getting-started/editor-setup#other-editors`;
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "node_modules", name, "package.json"))) {
      return `Give the editor ${location}`;
    }
    if (dir === path.dirname(dir)) break;
  }
  return `Install ${name} as a devDependency in ${cwd}, then give the editor ${location}`;
}

export function checkLanguageServicePlugin(cwd: string): DiagnosticCheck {
  const tsconfigPath = path.join(cwd, "tsconfig.json");

  if (!fs.existsSync(tsconfigPath)) {
    return {
      name: "Language service plugin configured",
      status: "skip",
      message: "No tsconfig.json",
    };
  }
  // checkTypeScript says so if tsconfig.json lists it, or if none is installed.
  const own = projectTypeScript(cwd);
  if (own && own.major !== 6) {
    return {
      name: "Language service plugin configured",
      status: "skip",
      message: `${NEEDS_TYPESCRIPT_6} (the VS Code extension has its own copy)`,
    };
  }

  try {
    const read = readTsConfigPlugins(tsconfigPath);
    if ("error" in read) {
      return {
        name: "Language service plugin configured",
        status: "warn",
        message: `Could not parse tsconfig.json: ${read.error}`,
      };
    }

    // The name older `typesugar init` versions wrote: no package exports it,
    // so tsserver silently never loads the plugin.
    if (read.plugins.some((p) => p.name === LEGACY_BROKEN_LANGUAGE_SERVICE_PLUGIN_NAME)) {
      return {
        name: "Language service plugin configured",
        status: "fail",
        message: `"${LEGACY_BROKEN_LANGUAGE_SERVICE_PLUGIN_NAME}" does not resolve to any package — the IDE plugin never loads`,
        fix: `Replace it with { "name": "${LANGUAGE_SERVICE_PLUGIN_NAME}" } in compilerOptions.plugins (or re-run typesugar init)`,
      };
    }

    const listed = read.plugins.flatMap((p) =>
      p.name !== undefined && KNOWN_LANGUAGE_SERVICE_PLUGIN_NAMES.includes(p.name) ? [p.name] : []
    );

    if (listed.length === 0) {
      return {
        name: "Language service plugin configured",
        status: "warn",
        message: "Language service plugin not found (optional but recommended)",
        fix: `Add { "name": "${LANGUAGE_SERVICE_PLUGIN_NAME}" } to compilerOptions.plugins for IDE support`,
      };
    }

    const fixes = listed.map((plugin) => fixForUnfindableEditorPlugin(cwd, plugin));
    if (fixes.every((fix) => fix !== undefined)) {
      return {
        name: "Language service plugin configured",
        status: "warn",
        message: `tsconfig.json lists "${listed[0]}", but editors that run the project's TypeScript won't find it (the VS Code extension has its own copy)`,
        fix: fixes[0],
      };
    }

    return {
      name: "Language service plugin configured",
      status: "pass",
      message: "",
    };
  } catch {
    return {
      name: "Language service plugin configured",
      status: "warn",
      message: "Could not parse tsconfig.json",
    };
  }
}

export function checkTsPatch(cwd: string): DiagnosticCheck {
  const pkgPath = path.join(cwd, "package.json");

  if (!fs.existsSync(pkgPath)) {
    return {
      name: "ts-patch installed",
      status: "skip",
      message: "No package.json",
    };
  }

  try {
    JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    if (cannotRunPlugins(projectTypeScript(cwd))) {
      return { name: "ts-patch installed", status: "skip", message: NEEDS_TYPESCRIPT_6 };
    }
    const hasTsPatch = hasPackage(cwd, "ts-patch");

    if (!hasTsPatch && !usesPatchedTsc(cwd)) {
      return {
        name: "ts-patch installed",
        status: "skip",
        message: NO_PATCHED_TSC,
      };
    }

    if (!hasTsPatch) {
      return {
        name: "ts-patch installed",
        status: "fail",
        message: "ts-patch is required for the transformer to work with tsc",
        fix: "npm install --save-dev ts-patch",
      };
    }

    return {
      name: "ts-patch installed",
      status: "pass",
      message: "",
    };
  } catch {
    return {
      name: "ts-patch installed",
      status: "fail",
      message: "Could not parse package.json",
    };
  }
}

export function checkTsPatchActive(cwd: string): DiagnosticCheck {
  const tsDir = findProjectTypeScript(cwd);
  const tsPath = tsDir && path.join(tsDir, "lib", "typescript.js");
  const own = projectTypeScript(cwd);
  if (cannotRunPlugins(own)) {
    const scripts = crashingTsPatchScripts(cwd);
    if (scripts.length > 0) {
      return {
        name: "ts-patch active",
        status: "fail",
        message: `ts-patch crashes on TypeScript ${own.version}. Scripts that run it: ${scripts.join(", ")}`,
        fix:
          "Take ts-patch out of them, and build with `typesugar build` instead of `tspc`. " +
          "Or npm install --save-dev typescript@6",
      };
    }
    if (!usesPatchedTsc(cwd)) {
      return { name: "ts-patch active", status: "skip", message: NO_PATCHED_TSC };
    }
    return {
      name: "ts-patch active",
      status: "warn",
      message: `tsc doesn't expand macros on TypeScript ${own.version}: ts-patch can't run typesugar there`,
      fix:
        "Build with `typesugar build`, and remove ts-patch and the transform plugin in tsconfig.json. " +
        "Or npm install --save-dev typescript@6",
    };
  }

  if (!tsPath || !fs.existsSync(tsPath)) {
    return {
      name: "ts-patch active",
      status: "skip",
      message: "TypeScript not installed in node_modules",
    };
  }

  try {
    // ts-patch prepends a `/// tsp-module:` header block to every module it
    // patches (see ts-patch's patch-detail.ts: tspHeaderBlockStart). Check
    // for that definitive marker in the file head instead of grepping the
    // whole ~8MB file for a fuzzy substring — the old check matched the
    // bare string "tsp" anywhere, which false-positives on identifiers
    // like "tspan" in unpatched builds.
    const fd = fs.openSync(tsPath, "r");
    const head = Buffer.alloc(4096);
    const bytesRead = fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);
    const isPatched = head.toString("utf-8", 0, bytesRead).includes("/// tsp-module:");

    if (!isPatched && !usesPatchedTsc(cwd)) {
      return {
        name: "ts-patch active",
        status: "skip",
        message: NO_PATCHED_TSC,
      };
    }

    if (!isPatched) {
      return {
        name: "ts-patch active",
        status: "fail",
        message: "TypeScript is not patched. The transformer will not run.",
        fix: "Run `npx ts-patch install` (or add it to your prepare script)",
      };
    }

    return {
      name: "ts-patch active",
      status: "pass",
      message: "",
    };
  } catch {
    return {
      name: "ts-patch active",
      status: "warn",
      message: "Could not verify ts-patch status",
    };
  }
}

export function checkPrepareScript(cwd: string): DiagnosticCheck {
  const pkgPath = path.join(cwd, "package.json");

  if (!fs.existsSync(pkgPath)) {
    return {
      name: "prepare script configured",
      status: "skip",
      message: "No package.json",
    };
  }

  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    // A workspace runs its root's prepare script for every package in it.
    const patchesTypeScript = [
      pkg,
      ...[...selfAndAncestors(path.dirname(cwd))].map(readPackageJson),
    ].some((p) => p?.scripts?.prepare?.includes("ts-patch"));

    if (cannotRunPlugins(projectTypeScript(cwd))) {
      return { name: "prepare script configured", status: "skip", message: NEEDS_TYPESCRIPT_6 };
    }
    if (!usesPatchedTsc(cwd)) {
      return {
        name: "prepare script configured",
        status: "skip",
        message: NO_PATCHED_TSC,
      };
    }

    if (!patchesTypeScript) {
      return {
        name: "prepare script configured",
        status: "warn",
        message: "No ts-patch in prepare script. ts-patch may be lost after npm install.",
        fix: 'Add "prepare": "ts-patch install -s" to scripts in package.json',
      };
    }

    return {
      name: "prepare script configured",
      status: "pass",
      message: "",
    };
  } catch {
    return {
      name: "prepare script configured",
      status: "warn",
      message: "Could not parse package.json",
    };
  }
}

export function checkTransformerPackage(cwd: string): DiagnosticCheck {
  const pkgPath = path.join(cwd, "package.json");

  if (!fs.existsSync(pkgPath)) {
    return {
      name: "@typesugar/transformer installed",
      status: "skip",
      message: "No package.json",
    };
  }

  try {
    JSON.parse(fs.readFileSync(pkgPath, "utf-8"));

    if (!hasPackage(cwd, "@typesugar/transformer") && !hasPackage(cwd, "typesugar")) {
      return {
        name: "@typesugar/transformer installed",
        status: "fail",
        message: "typesugar transformer package not found in dependencies",
        fix: "npm install --save-dev @typesugar/transformer",
      };
    }

    return {
      name: "@typesugar/transformer installed",
      status: "pass",
      message: "",
    };
  } catch {
    return {
      name: "@typesugar/transformer installed",
      status: "fail",
      message: "Could not parse package.json",
    };
  }
}

export function checkUnplugin(cwd: string): DiagnosticCheck {
  const pkgPath = path.join(cwd, "package.json");

  if (!fs.existsSync(pkgPath)) {
    return {
      name: "unplugin-typesugar (for bundlers)",
      status: "skip",
      message: "No package.json",
    };
  }

  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };

    const name = "unplugin-typesugar (for bundlers)";
    const tsupConfig = findConfig(cwd, "tsup.config");
    const hasConfig =
      tsupConfig !== undefined || ["vite", "webpack", "rollup"].some((bundler) => allDeps[bundler]);

    // Declared or installed is no sign of use: a config has to load the plugin.
    // Vitest's only runs tests, so it counts when nothing else can answer.
    const configs = findBuildConfigs(cwd);
    const vitestConfig = findConfig(cwd, "vitest.config");
    if (configs.length === 0 && vitestConfig) configs.push(vitestConfig);
    const scripts = Object.values<unknown>(pkg.scripts ?? {})
      .flatMap((script) => String(script).match(/[\w./-]+\.[cm]?[jt]s\b/g) ?? [])
      .filter((file) => fs.statSync(path.join(cwd, file), { throwIfNoEntry: false })?.isFile());
    if ([...configs, ...scripts].some((file) => loadsTypesugarPlugin(cwd, file))) {
      return { name, status: "pass", message: "" };
    }

    if (!hasConfig && !allDeps["esbuild"]) {
      return { name, status: "skip", message: "No bundler detected" };
    }
    if (!hasConfig) {
      return {
        name,
        status: "skip",
        message: "Can't tell: esbuild has no config file, and no script in package.json loads it",
      };
    }
    // `typesugar init` patches the detected bundler's own config, no other.
    const { configFile } = detectStack(cwd);
    let use = "run typesugar init";
    if (configFile) use = `add it to \`plugins\` in ${configFile} (or run typesugar init)`;
    else if (tsupConfig) use = `wrap the config in ${tsupConfig} in withTypesugar()`;
    else if (vitestConfig) use = `add it to \`plugins\` in ${vitestConfig}`;
    return {
      name,
      status: "warn",
      message: "Bundler detected but it doesn't use unplugin-typesugar",
      fix: hasPackage(cwd, "unplugin-typesugar")
        ? use[0].toUpperCase() + use.slice(1)
        : `npm install --save-dev unplugin-typesugar, then ${use}`,
    };
  } catch {
    return {
      name: "unplugin-typesugar (for bundlers)",
      status: "warn",
      message: "Could not parse package.json",
    };
  }
}

function checkSkipLibCheck(cwd: string): DiagnosticCheck {
  const tsconfigPath = path.join(cwd, "tsconfig.json");

  if (!fs.existsSync(tsconfigPath)) {
    return {
      name: "skipLibCheck enabled",
      status: "skip",
      message: "No tsconfig.json",
    };
  }

  try {
    if (!parseTsConfig(tsconfigPath).options.skipLibCheck) {
      return {
        name: "skipLibCheck enabled",
        status: "warn",
        message: "skipLibCheck is not enabled — @typesugar/fp declarations may produce errors",
        fix: 'Add "skipLibCheck": true to compilerOptions in tsconfig.json',
      };
    }

    return {
      name: "skipLibCheck enabled",
      status: "pass",
      message: "",
    };
  } catch {
    return {
      name: "skipLibCheck enabled",
      status: "skip",
      message: "Could not parse tsconfig.json",
    };
  }
}

/**
 * The file of the project's `@typesugar/macros`: the one it sees, else the one that the typesugar
 * package it has depends on (pnpm without hoisting and Plug'n'Play hide that one from it).
 */
function projectMacros(cwd: string): string | undefined {
  const project = nodeModule.createRequire(path.join(cwd, "package.json"));
  for (const via of [undefined, "typesugar", "@typesugar/transformer"]) {
    try {
      const from = via === undefined ? project : nodeModule.createRequire(project.resolve(via));
      return from.resolve("@typesugar/macros");
    } catch {
      // Not from here.
    }
  }
  return undefined;
}

export function checkMacroRegistration(cwd: string): DiagnosticCheck {
  // Load the PROJECT's own @typesugar/macros and read the registry of the
  // @typesugar/core that it uses.
  const macros = projectMacros(cwd);
  if (macros === undefined) {
    return {
      name: "Macro registration",
      status: "skip",
      message: "@typesugar/macros is not installed in this project",
    };
  }

  try {
    const macrosRequire = nodeModule.createRequire(macros);
    macrosRequire(macros);
    const { globalRegistry } = macrosRequire("@typesugar/core") as {
      globalRegistry: { getAll(): unknown[] };
    };
    const all = globalRegistry.getAll();

    if (all.length === 0) {
      return {
        name: "Macro registration",
        status: "warn",
        message: "0 macros registered — macros may not be loading correctly",
        fix: "Ensure @typesugar/macros is installed, or check for ESM/CJS dual-instance issues",
      };
    }

    return {
      name: "Macro registration",
      status: "pass",
      message: `${all.length} macros registered`,
    };
  } catch (e) {
    return {
      name: "Macro registration",
      status: "warn",
      message: `Could not load @typesugar/macros: ${e instanceof Error ? e.message : String(e)}`,
      // One cause: another version of typesugar (a global one) runs this, with its own macros.
      fix: "Run the project's own copy (npx typesugar doctor), or reinstall the typesugar packages",
    };
  }
}

/**
 * Actually expand a macro with this project's tsconfig: build a program
 * containing a probe file in the project directory (so `typesugar` resolves
 * from the project), run the real macro transformer over it, and check that
 * the `comptime` call was replaced. The old version only type-checked the
 * probe and never ran the transformer.
 */
export function tryMacroExpansion(cwd: string, verbose: boolean): DiagnosticCheck {
  const name = "Macro expansion test";
  const testCode = `import { comptime } from "typesugar";\nexport const x = comptime(() => 40 + 2);\n`;

  try {
    const configPath = path.join(cwd, "tsconfig.json");
    if (!fs.existsSync(configPath)) {
      return { name, status: "skip", message: "No tsconfig.json" };
    }

    try {
      nodeModule.createRequire(path.join(cwd, "package.json")).resolve("typesugar");
    } catch {
      return { name, status: "skip", message: "typesugar is not installed in this project" };
    }

    if ("error" in readTsConfigPlugins(configPath)) {
      return { name, status: "skip", message: "Could not read tsconfig.json" };
    }

    const compilerOptions = { ...parseTsConfig(configPath).options, noEmit: true };

    const probePath = path.join(cwd, "__typesugar_doctor_probe__.ts");
    const host = createProjectHost(compilerOptions);
    const originalGetSourceFile = host.getSourceFile.bind(host);
    const originalFileExists = host.fileExists.bind(host);
    const originalReadFile = host.readFile.bind(host);
    host.fileExists = (f) => path.resolve(f) === probePath || originalFileExists(f);
    host.readFile = (f) => (path.resolve(f) === probePath ? testCode : originalReadFile(f));
    host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) =>
      path.resolve(fileName) === probePath
        ? ts.createSourceFile(fileName, testCode, languageVersion, true, ts.ScriptKind.TS)
        : originalGetSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);

    const program = inProject(configPath, () =>
      ts.createProgram([probePath], compilerOptions, host)
    );
    const sourceFile = program.getSourceFile(probePath);
    if (!sourceFile) {
      return { name, status: "warn", message: "Could not create the probe program" };
    }

    const macroErrors: string[] = [];
    const factory = macroTransformerFactory(program, {
      verbose,
      onDiagnostic: (d) => {
        if (d.category === ts.DiagnosticCategory.Error) {
          macroErrors.push(ts.flattenDiagnosticMessageText(d.messageText, " "));
        }
      },
    });
    const result = ts.transform(sourceFile, [factory], compilerOptions);
    // Inspect the transformed AST: the comptime call must be gone and the
    // folded literal 42 present.
    let comptimeCallLeft = false;
    let has42 = false;
    const inspect = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "comptime"
      ) {
        comptimeCallLeft = true;
      }
      if (ts.isNumericLiteral(node) && node.text === "42") has42 = true;
      ts.forEachChild(node, inspect);
    };
    inspect(result.transformed[0]);
    result.dispose();

    if (macroErrors.length > 0) {
      return { name, status: "fail", message: `Macro errors: ${macroErrors.join("; ")}` };
    }
    if (comptimeCallLeft || !has42) {
      return {
        name,
        status: "fail",
        message: "comptime() was not expanded — the macro transformer is not registering macros",
        fix: "Ensure typesugar and @typesugar/macros are installed and resolvable from this project",
      };
    }

    return { name, status: "pass", message: "comptime(() => 40 + 2) expanded to 42" };
  } catch (e) {
    return {
      name,
      status: "warn",
      message: `Could not run test: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/**
 * The macro packages that a build of the project loads, with a warning where two copies of one
 * are loaded: each file runs the one it imports, which may not be the one that is meant.
 */
export function checkMacroPackages(cwd: string): {
  check: DiagnosticCheck;
  loaded: readonly LoadedMacroPackage[];
} {
  const name = "Macro packages";
  const none = (check: Omit<DiagnosticCheck, "name">) => ({
    check: { name, ...check },
    loaded: [],
  });
  const configPath = path.join(cwd, "tsconfig.json");
  if (!fs.existsSync(configPath)) return none({ status: "skip", message: "No tsconfig.json" });
  try {
    const { fileNames, options } = parseTsConfig(configPath);
    if (fileNames.length === 0) return none({ status: "skip", message: "No files" });
    const program = inProject(configPath, () =>
      ts.createProgram(fileNames, options, createProjectHost(options))
    );
    loadMacroPackages(program);
    const loaded = loadedMacroPackages();
    const versions = new Map<string, LoadedMacroPackage[]>();
    for (const pkg of loaded) versions.set(pkg.name, [...(versions.get(pkg.name) ?? []), pkg]);
    const several = [...versions].filter(([, found]) => found.length > 1);
    if (several.length === 0) return { check: { name, status: "pass", message: "" }, loaded };
    const places = several.map(([pkg, found]) => {
      const where = found.map((p) => {
        const inside = path.relative(cwd, p.folder);
        return `${p.version} in ${inside.startsWith("..") ? p.folder : inside}`;
      });
      return `${pkg}: ${where.join(", ")}`;
    });
    const check: DiagnosticCheck = {
      name,
      status: "warn",
      message: `More than one copy is loaded, and each file uses the one it imports. ${places.join("; ")}`,
      fix: "If you didn't mean this, install one version of each package",
    };
    return { check, loaded };
  } catch (e) {
    return none({ status: "warn", message: e instanceof Error ? e.message : String(e) });
  }
}

export async function runDoctor(verbose: boolean): Promise<void> {
  const cwd = process.cwd();

  header("🧊 typesugar doctor");

  console.log(`Checking typesugar configuration in: ${cwd}\n`);

  const macroPackages = checkMacroPackages(cwd);
  const checks: DiagnosticCheck[] = [
    checkPackageJson(cwd),
    checkTypeScript(cwd),
    checkMacroPackageTypeScript(cwd),
    checkTsConfig(cwd),
    checkTransformerPackage(cwd),
    checkTransformerPlugin(cwd),
    checkLanguageServicePlugin(cwd),
    checkTsPatch(cwd),
    checkTsPatchActive(cwd),
    checkPrepareScript(cwd),
    checkUnplugin(cwd),
    checkSkipLibCheck(cwd),
    checkMacroRegistration(cwd),
    macroPackages.check,
    tryMacroExpansion(cwd, verbose),
  ];

  let passCount = 0;
  let failCount = 0;
  let warnCount = 0;

  for (const check of checks) {
    printCheck(check);

    switch (check.status) {
      case "pass":
        passCount++;
        break;
      case "fail":
        failCount++;
        break;
      case "warn":
        warnCount++;
        break;
    }
  }

  console.log("");

  if (verbose) {
    console.log(`${COLORS.dim}Detailed info:${COLORS.reset}`);
    console.log(`  Working directory: ${cwd}`);
    console.log(`  TypeScript version: ${ts.version}`);
    console.log(`  Node.js version: ${process.version}`);
    console.log(`  Macro packages:`);
    for (const { name, version, folder } of macroPackages.loaded) {
      console.log(`    ${name} ${version}: ${folder}`);
    }
    console.log("");
  }

  if (failCount > 0) {
    console.log(
      `${COLORS.red}${COLORS.bright}${failCount} issue${failCount === 1 ? "" : "s"} found${COLORS.reset}`
    );
    console.log(
      `\nRun ${COLORS.cyan}typesugar init${COLORS.reset} to fix configuration automatically.`
    );
    process.exit(1);
  } else if (warnCount > 0) {
    console.log(
      `${COLORS.yellow}${COLORS.bright}${warnCount} warning${warnCount === 1 ? "" : "s"}${COLORS.reset}`
    );
    console.log(`${COLORS.green}All critical checks passed.${COLORS.reset}`);
  } else {
    console.log(`${COLORS.green}${COLORS.bright}✨ All checks passed!${COLORS.reset}`);
    console.log("\n🧊 typesugar is properly configured and ready to use.");
  }
}
