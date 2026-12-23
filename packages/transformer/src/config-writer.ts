/**
 * `typesugar.config.ts` writer for `typesugar approve-macros` (PEP-055).
 *
 * Nothing else in this repo writes back to a project's own config file, so
 * this is genuinely new territory. Three cases, in order of how much of the
 * existing file we can trust ourselves to preserve:
 *
 * 1. No config file exists — build one from scratch via `ts.factory` +
 *    the printer. Pure AST codegen, no exception needed.
 * 2. A `.ts`/`.js`/`.cjs`/`.mjs` file exists and its default export (or
 *    `module.exports =`) is a recognizable `defineConfig({...})`/`{...}`
 *    object-literal shape — patch it. This is the exception-worthy part:
 *    the replacement content is built via `ts.factory`, but it's spliced
 *    into the ORIGINAL file text (via `MagicString`) rather than the whole
 *    file being AST-rebuilt and reprinted, because a full reprint would
 *    discard whatever comments/formatting the human who wrote this config
 *    file has elsewhere in it. See CLAUDE.md.
 * 3. Anything else (a data file cosmiconfig also recognizes, like
 *    `package.json`/`.typesugarrc.yaml`, or a `.ts`/`.js` file whose
 *    default export isn't a recognizable shape, e.g. a function, or may
 *    already set the property through a spread or a variable) — don't guess. Report the exact snippet to add by hand.
 *    Nothing is silently dropped.
 */

import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import MagicString from "magic-string";
import {
  findConfigProperty,
  findExportedConfig,
  parseConfigFile,
  unwrapConfig,
} from "./config-object.js";

export interface WriteApprovedMacroPackagesOptions {
  /** Project root to create a fresh `typesugar.config.ts` in, if none exists. */
  projectRoot: string;
  /** Path to the config file cosmiconfig found, if any (`config.getConfigFilePath()`). */
  existingConfigPath: string | undefined;
  /** New package names to add to `security.allowedMacroPackages`. */
  newPackages: string[];
}

export type ConfigWriteResult =
  | { kind: "created"; path: string }
  | { kind: "patched"; path: string }
  | { kind: "unchanged"; path: string }
  | { kind: "manual"; path: string; snippet: string }
  /** Nothing written: a config file already exists at `path` but the caller
   *  didn't pass it as `existingConfigPath` (it wasn't found or failed to
   *  load), so creating a fresh file would overwrite the user's config. */
  | { kind: "refused"; path: string; reason: string };

const PATCHABLE_EXTENSIONS = /\.(ts|js|cjs|mjs)$/;

/** Every file name cosmiconfig could treat as the project's config (plus
 *  `.mjs`, which a user may have written even though it can't be loaded
 *  synchronously). Used only to refuse to clobber one. */
const CONFIG_FILE_NAMES = [
  "typesugar.config.ts",
  "typesugar.config.js",
  "typesugar.config.cjs",
  "typesugar.config.mjs",
  ".typesugarrc",
  ".typesugarrc.json",
  ".typesugarrc.yaml",
  ".typesugarrc.yml",
  ".typesugarrc.js",
  ".typesugarrc.cjs",
  ".typesugarrc.ts",
];

const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });

export function writeApprovedMacroPackages(
  options: WriteApprovedMacroPackagesOptions
): ConfigWriteResult {
  const { projectRoot, existingConfigPath, newPackages } = options;

  if (!existingConfigPath) {
    // Deep review 2026-10 (core #20): "no config path" used to be taken to
    // mean "no config file", but it also happens when a config file exists
    // and failed to load (or wasn't found from the caller's search dir).
    // Never create a file over one that's already there.
    const present = CONFIG_FILE_NAMES.map((n) => path.join(projectRoot, n)).find((p) =>
      fs.existsSync(p)
    );
    if (present) {
      return {
        kind: "refused",
        path: present,
        reason:
          "a config file already exists here but was not loaded; fix it (or remove it) " +
          "and re-run, or add the entries by hand",
      };
    }
    const targetPath = path.join(projectRoot, "typesugar.config.ts");
    // `wx`: fail rather than overwrite if the file appeared in the meantime.
    fs.writeFileSync(targetPath, renderFreshConfig(newPackages), { encoding: "utf-8", flag: "wx" });
    return { kind: "created", path: targetPath };
  }

  if (!PATCHABLE_EXTENSIONS.test(existingConfigPath)) {
    return { kind: "manual", path: existingConfigPath, snippet: renderSnippet(newPackages) };
  }

  const originalText = fs.readFileSync(existingConfigPath, "utf-8");
  const patched = tryPatchExistingConfig(existingConfigPath, originalText, newPackages);

  if (patched === undefined) {
    return { kind: "manual", path: existingConfigPath, snippet: renderSnippet(newPackages) };
  }
  if (patched === originalText) {
    return { kind: "unchanged", path: existingConfigPath };
  }

  fs.writeFileSync(existingConfigPath, patched, "utf-8");
  return { kind: "patched", path: existingConfigPath };
}

// ============================================================================
// Case 1: fresh file
// ============================================================================

function renderFreshConfig(newPackages: string[]): string {
  const importDecl = ts.factory.createImportDeclaration(
    undefined,
    ts.factory.createImportClause(
      false,
      undefined,
      ts.factory.createNamedImports([
        ts.factory.createImportSpecifier(
          false,
          undefined,
          ts.factory.createIdentifier("defineConfig")
        ),
      ])
    ),
    ts.factory.createStringLiteral("@typesugar/core")
  );

  const exportDefault = ts.factory.createExportAssignment(
    undefined,
    false,
    ts.factory.createCallExpression(ts.factory.createIdentifier("defineConfig"), undefined, [
      ts.factory.createObjectLiteralExpression([buildSecurityProperty(newPackages)], true),
    ])
  );

  const sourceFile = ts.factory.createSourceFile(
    [importDecl, exportDefault],
    ts.factory.createToken(ts.SyntaxKind.EndOfFileToken),
    ts.NodeFlags.None
  );

  return printer.printFile(sourceFile);
}

// ============================================================================
// Case 2: patch an existing, recognizable config file
// ============================================================================

function tryPatchExistingConfig(
  fileName: string,
  originalText: string,
  newPackages: string[]
): string | undefined {
  const sourceFile = parseConfigFile(fileName, originalText);
  const exported = findExportedConfig(sourceFile);
  const configObj = exported && unwrapConfig(exported.expression);
  if (!configObj || !ts.isObjectLiteralExpression(configObj)) return undefined;

  const s = new MagicString(originalText);

  // "unknown": adding the property would override a value this can't see, such
  // as the approvals in `...base` or a shorthand `security`.
  const securityProp = findConfigProperty(configObj, "security");
  if (securityProp === "unknown") return undefined;
  if (securityProp === "absent") {
    insertProperty(
      s,
      sourceFile,
      configObj,
      printProperty(buildSecurityProperty(newPackages), sourceFile)
    );
    return s.toString();
  }

  if (!ts.isObjectLiteralExpression(securityProp.initializer)) return undefined;
  const securityObj = securityProp.initializer;

  const allowedProp = findConfigProperty(securityObj, "allowedMacroPackages");
  if (allowedProp === "unknown") return undefined;
  if (allowedProp === "absent") {
    insertProperty(
      s,
      sourceFile,
      securityObj,
      printProperty(buildAllowedMacroPackagesProperty(newPackages), sourceFile)
    );
    return s.toString();
  }

  if (!ts.isArrayLiteralExpression(allowedProp.initializer)) return undefined;
  const existingArray = allowedProp.initializer;

  const existingNames = new Set(
    existingArray.elements.filter(ts.isStringLiteralLike).map((el) => el.text)
  );
  const toAppend = newPackages.filter((p) => !existingNames.has(p));
  if (toAppend.length === 0) return originalText;

  appendStrings(s, sourceFile, existingArray, toAppend);
  return s.toString();
}

/** Add `values` after the array's last element, on lines of their own if it has one. */
function appendStrings(
  s: MagicString,
  sourceFile: ts.SourceFile,
  array: ts.ArrayLiteralExpression,
  values: string[]
): void {
  const printed = values.map((value) =>
    printer.printNode(ts.EmitHint.Unspecified, ts.factory.createStringLiteral(value), sourceFile)
  );
  const last = array.elements.at(-1);
  if (!last) {
    s.appendLeft(array.getStart(sourceFile) + 1, printed.join(", "));
    return;
  }
  const lineOf = (pos: number) => sourceFile.getLineAndCharacterOfPosition(pos).line;
  if (lineOf(last.getStart(sourceFile)) === lineOf(array.getStart(sourceFile))) {
    s.appendLeft(last.getEnd(), printed.map((value) => `, ${value}`).join(""));
    return;
  }
  appendOnNewLines(s, sourceFile, array.elements, printed);
}

/**
 * Add `printed` after the last of `members`, each on its own line. A comment
 * after that last member belongs to it, so the new lines go below it.
 */
function appendOnNewLines(
  s: MagicString,
  sourceFile: ts.SourceFile,
  members: ts.NodeArray<ts.Node>,
  printed: string[]
): void {
  const last = members[members.length - 1];
  const indent = getIndentOfNode(sourceFile, last);
  if (!members.hasTrailingComma) s.appendLeft(last.getEnd(), ",");
  const afterLast = members.hasTrailingComma ? members.end : last.getEnd();
  const comments = ts.getTrailingCommentRanges(sourceFile.text, afterLast);
  s.appendLeft(
    comments?.at(-1)?.end ?? afterLast,
    printed.map((text) => `\n${indent}${text}`).join(",") + (members.hasTrailingComma ? "," : "")
  );
}

/** Insert a printed property's text as a new member of `obj`, matching the
 *  indentation of `obj`'s existing first property (or its own indent + 2
 *  spaces, if `obj` is empty). */
function insertProperty(
  s: MagicString,
  sourceFile: ts.SourceFile,
  obj: ts.ObjectLiteralExpression,
  printedPropertyText: string
): void {
  if (obj.properties.length > 0) {
    appendOnNewLines(s, sourceFile, obj.properties, [printedPropertyText]);
  } else {
    const indent = getIndentOfNode(sourceFile, obj) + "  ";
    const openBraceEnd = obj.getStart(sourceFile) + 1;
    s.appendLeft(
      openBraceEnd,
      `\n${indent}${printedPropertyText}\n${getIndentOfNode(sourceFile, obj)}`
    );
  }
}

function getIndentOfNode(sourceFile: ts.SourceFile, node: ts.Node): string {
  const start = node.getStart(sourceFile);
  const lineStart = sourceFile.text.lastIndexOf("\n", start) + 1;
  return sourceFile.text.slice(lineStart, start).match(/^\s*/)?.[0] ?? "";
}

function printProperty(prop: ts.PropertyAssignment, sourceFile: ts.SourceFile): string {
  return printer.printNode(ts.EmitHint.Unspecified, prop, sourceFile);
}

// ============================================================================
// Shared node builders
// ============================================================================

function buildSecurityProperty(newPackages: string[]): ts.PropertyAssignment {
  return ts.factory.createPropertyAssignment(
    "security",
    ts.factory.createObjectLiteralExpression([buildAllowedMacroPackagesProperty(newPackages)], true)
  );
}

function buildAllowedMacroPackagesProperty(newPackages: string[]): ts.PropertyAssignment {
  return ts.factory.createPropertyAssignment(
    "allowedMacroPackages",
    ts.factory.createArrayLiteralExpression(
      newPackages.map((p) => ts.factory.createStringLiteral(p)),
      false
    )
  );
}

// ============================================================================
// Case 3: manual snippet
// ============================================================================

function renderSnippet(newPackages: string[]): string {
  const dummySourceFile = ts.createSourceFile("snippet.ts", "", ts.ScriptTarget.Latest);
  return printer.printNode(
    ts.EmitHint.Unspecified,
    buildSecurityProperty(newPackages),
    dummySourceFile
  );
}
