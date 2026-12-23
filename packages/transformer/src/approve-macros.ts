/**
 * typesugar approve-macros -- Review and approve third-party macro packages
 *
 * Scans the project the same way the real macro loader would (PEP-055's
 * manifest-based discovery), finds packages that declare `typesugar.macros`
 * but aren't `@typesugar/*`-scoped and aren't yet approved, and — after
 * confirmation — writes them into `typesugar.config.ts`'s
 * `security.allowedMacroPackages`.
 */

import * as path from "path";
import * as readline from "readline";
import * as ts from "typescript";
import { config as typesugarConfig } from "@typesugar/core";
import { createProjectHost } from "./project-typescript.js";
import { readTsConfig } from "./tsconfig-utils.js";
import { collectImportedModules, describeMacroPackage, scanMacroPackages } from "./macro-loader.js";
import { writeApprovedMacroPackages } from "./config-writer.js";

export interface ApproveMacrosOptions {
  project: string;
  yes: boolean;
  verbose: boolean;
}

const COLORS = {
  reset: "\x1b[0m",
  bright: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
};

async function confirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(
      `${COLORS.cyan}?${COLORS.reset} ${question} ${COLORS.dim}[y/N]${COLORS.reset} `,
      (answer) => {
        rl.close();
        resolve(answer.trim().toLowerCase().startsWith("y"));
      }
    );
  });
}

export async function runApproveMacros(options: ApproveMacrosOptions): Promise<void> {
  // Read the config of the project we were pointed at (searching upward
  // from its tsconfig directory), not whatever is above the cwd — the file
  // we may write below lives there (deep review 2026-10, core #35).
  const projectRoot = path.dirname(path.resolve(options.project));
  typesugarConfig.load({ searchFrom: projectRoot });

  // Fail loudly before doing anything else if the existing config couldn't
  // be loaded: the approval list in it can't be read, and writing a fresh
  // file would overwrite it (core #20).
  const loadError = typesugarConfig.getLoadError();
  if (loadError) {
    const where = loadError.filepath ? ` ${loadError.filepath}` : "";
    console.error(
      `${COLORS.red}✗${COLORS.reset} Could not load the typesugar config file${where}: ` +
        `${loadError.message}\n` +
        `  approve-macros will not modify or create a config file until this is fixed.`
    );
    process.exitCode = 1;
    return;
  }

  const parsed = readTsConfig(options.project);
  const host = createProjectHost(parsed.options);
  const program = ts.createProgram(parsed.fileNames, parsed.options, host);
  const importedModules = collectImportedModules(program);

  if (options.verbose) {
    console.log(`[typesugar] Scanned ${importedModules.size} imported package(s)`);
  }

  // Exactly the build's discovery (same files, same imports, each resolved
  // from the importing file as the build resolves it), so this lists
  // everything the build would refuse: "declares typesugar.macros, is a
  // dependency (inside node_modules), not @typesugar/*-scoped, not already
  // approved" (checked against the CURRENT allowedMacroPackages). Project
  // code (a relative import outside node_modules) is never listed: it loads
  // without approval.
  const { blocked: newlyBlocked, macrosIn } = scanMacroPackages(program);

  if (newlyBlocked.length === 0) {
    console.log(`${COLORS.green}✓${COLORS.reset} No new macro packages need approval.`);
    return;
  }

  console.log(
    `${COLORS.bright}The following package(s) declare a "typesugar.macros" entry and are not yet approved:${COLORS.reset}\n`
  );
  for (const pkg of newlyBlocked) {
    console.log(`  ${COLORS.yellow}?${COLORS.reset} ${describeMacroPackage(pkg, macrosIn)}`);
  }
  console.log(
    `\nApproving a package means its code will run at compile time, on every build,\n` +
      `for anyone who builds this project. Review each package as carefully as a\n` +
      `new production dependency before approving.\n`
  );

  if (!options.yes) {
    const approved = await confirm(`Approve ${newlyBlocked.length} package(s)?`);
    if (!approved) {
      console.log("Aborted — no changes made.");
      process.exitCode = 1;
      return;
    }
  }

  const result = writeApprovedMacroPackages({
    projectRoot,
    existingConfigPath: typesugarConfig.getConfigFilePath(),
    newPackages: newlyBlocked,
  });

  switch (result.kind) {
    case "created":
      console.log(`${COLORS.green}✓${COLORS.reset} Created ${result.path}`);
      break;
    case "patched":
      console.log(`${COLORS.green}✓${COLORS.reset} Updated ${result.path}`);
      break;
    case "unchanged":
      console.log(`${COLORS.green}✓${COLORS.reset} ${result.path} already up to date.`);
      break;
    case "manual":
      console.log(
        `${COLORS.yellow}⚠${COLORS.reset} Could not automatically patch ${result.path} ` +
          `(unrecognized shape). Add this to its "security" field by hand:\n\n${result.snippet}\n`
      );
      process.exitCode = 1;
      break;
    case "refused":
      console.error(`${COLORS.red}✗${COLORS.reset} Not writing ${result.path}: ${result.reason}.`);
      process.exitCode = 1;
      break;
  }
}
