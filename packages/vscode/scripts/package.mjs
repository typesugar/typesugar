#!/usr/bin/env node
/**
 * Builds `typesugar-vscode-<version>.vsix`, with the TypeScript server plugin
 * and its self-contained engine inside.
 *
 * The files are staged in a temporary folder because vsce can't follow pnpm's
 * links in `node_modules`, and the stage holds only what ships.
 */
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createVSIX } from "@vscode/vsce";

const PACKAGES = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const readJson = (file) => JSON.parse(readFileSync(file, "utf-8"));
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2));

/** Stage one built file of a workspace package as `node_modules/<name>`. */
function stagePackage(packagesDir, stage, dir, distFile, manifest) {
  const { name, version, license } = readJson(join(packagesDir, dir, "package.json"));
  const dest = join(stage, "node_modules", name);
  mkdirSync(dest, { recursive: true });
  copyFileSync(join(packagesDir, dir, "dist", distFile), join(dest, distFile));
  writeJson(join(dest, "package.json"), { name, version, license, ...manifest });
  return { [name]: version };
}

/**
 * Write the VSIX into `outDir` and return its path. Throws when a built file
 * is missing: a VSIX without its engine installs and then does nothing.
 */
export async function packageExtension({ packagesDir = PACKAGES, outDir } = {}) {
  const extension = join(packagesDir, "vscode");
  // npm, which vsce asks for the dependency folders, answers with real paths.
  const stage = realpathSync(mkdtempSync(join(tmpdir(), "typesugar-vsix-")));
  try {
    const engineFile = "language-service-bundled.cjs";
    const engine = stagePackage(packagesDir, stage, "transformer", engineFile, {
      exports: { "./language-service": `./${engineFile}` },
    });
    const plugin = stagePackage(packagesDir, stage, "ts-plugin", "index.js", {
      main: "./index.js",
      dependencies: engine,
    });

    mkdirSync(join(stage, "dist"));
    copyFileSync(join(extension, "dist/extension.js"), join(stage, "dist/extension.js"));
    for (const file of ["README.md", "CHANGELOG.md", "icon.png"]) {
      copyFileSync(join(extension, file), join(stage, file));
    }
    cpSync(join(extension, "syntaxes"), join(stage, "syntaxes"), { recursive: true });
    copyFileSync(join(packagesDir, "../LICENSE"), join(stage, "LICENSE"));

    const manifest = readJson(join(extension, "package.json"));
    delete manifest.scripts;
    delete manifest.devDependencies;
    writeJson(join(stage, "package.json"), { ...manifest, dependencies: plugin });

    const packagePath = join(outDir ?? extension, `${manifest.name}-${manifest.version}.vsix`);
    await createVSIX({ cwd: stage, packagePath, useYarn: false });
    return packagePath;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await packageExtension();
}
