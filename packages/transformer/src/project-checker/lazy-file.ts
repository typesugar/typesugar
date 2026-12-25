/**
 * Declaration files that are parsed when something reads their syntax. A program has hundreds
 * of them, and the project's own checker reads them itself: macros look into a few.
 */

import * as ts from "typescript";
import { type ModuleFacts, scanModule } from "./import-scan.js";

/** The fields that a program sets on a file, or that don't need its syntax. */
type Internal = { -readonly [K in keyof ts.SourceFile]: ts.SourceFile[K] } & {
  path: string;
  imports: readonly ts.StringLiteral[];
  moduleAugmentations: readonly (ts.StringLiteral | ts.Identifier)[];
  ambientModuleNames: readonly string[];
  externalModuleIndicator: unknown;
  parseDiagnostics: readonly ts.DiagnosticWithLocation[];
};

/** What the parser and the binder find. */
const FROM_SYNTAX = [
  ...["statements", "endOfFileToken", "identifiers", "nodeCount", "identifierCount"],
  ...["commentDirectives", "bindDiagnostics", "bindSuggestionDiagnostics"],
  ...["symbol", "locals", "symbolCount", "classifiableNames", "endFlowNode", "nextContainer"],
] as const;

/** Of the files that haven't been parsed. */
const unparsed = new WeakMap<ts.SourceFile, ModuleFacts>();

export const isParsed = (file: ts.SourceFile): boolean => !unparsed.has(file);

/** Has a file an `export as namespace X`? */
export const isAlsoGlobal = (file: ts.SourceFile): boolean =>
  unparsed.get(file)?.isAlsoGlobal ?? file.statements.some(ts.isNamespaceExportDeclaration);

/**
 * `ts.createSourceFile` for a declaration file, which is parsed and bound when its syntax is
 * read. `compilerOptions` are those of its program.
 */
export function createLazyFile(
  fileName: string,
  text: string,
  options: ts.CreateSourceFileOptions,
  compilerOptions: ts.CompilerOptions
): ts.SourceFile {
  const facts = scanModule(text);
  if (!facts) return ts.createSourceFile(fileName, text, options);

  // With the comments that a file starts with, which have its `/// <reference>`s.
  const start = (ts.getLeadingCommentRanges(text, 0) ?? []).at(-1)?.end ?? 0;
  const file = ts.createSourceFile(fileName, text.slice(0, start), options) as Internal;
  file.text = text;
  file.end = text.length;
  file.externalModuleIndicator = facts.isModule || undefined;
  file.imports = facts.imports;
  file.moduleAugmentations = facts.augmentations;
  file.ambientModuleNames = facts.ambientModules;
  for (const name of [...facts.imports, ...facts.augmentations]) statementOf(name).parent = file;
  (file as { lineMap?: unknown }).lineMap = undefined;

  const set = (key: string, value: unknown) =>
    Object.defineProperty(file, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  const parse = () => {
    unparsed.delete(file);
    if (process.env.WHO) (globalThis as any).__who?.(fileName, text.length); // TEMP
    const parsed = ts.createSourceFile(fileName, text, options) as Internal;
    for (const key of FROM_SYNTAX) set(key, parsed[key as keyof ts.SourceFile]);
    file.flags = parsed.flags;
    file.externalModuleIndicator = parsed.externalModuleIndicator;
    file.parseDiagnostics = parsed.parseDiagnostics.map((d) => ({ ...d, file }));
    // It gives the nodes their parents: the statements get `file`.
    const { bindSourceFile } = ts as unknown as {
      bindSourceFile(file: ts.SourceFile, options: ts.CompilerOptions): void;
    };
    bindSourceFile(file, compilerOptions);
    file.imports = facts.imports.map((name) => inTree(file, name));
    file.moduleAugmentations = facts.augmentations.map((name) => inTree(file, name));
  };
  unparsed.set(file, facts);
  for (const key of FROM_SYNTAX) {
    Object.defineProperty(file, key, {
      get() {
        parse();
        return file[key as keyof ts.SourceFile];
      },
      set: (value) => set(key, value),
      enumerable: true,
      configurable: true,
    });
  }
  return file;
}

function statementOf(name: ts.Node): { parent: ts.Node } {
  let node = name;
  while (node.parent) node = node.parent;
  return node as { parent: ts.Node };
}

/** The node of the syntax tree in the place of one that the scan made. */
function inTree<N extends ts.Node>(file: ts.SourceFile, made: N): N {
  const find = (node: ts.Node): ts.Node | undefined =>
    node.pos === made.pos && node.end === made.end && node.kind === made.kind
      ? node
      : ts.forEachChild(node, (child) =>
          child.pos <= made.pos && child.end >= made.end ? find(child) : undefined
        );
  const found = find(file);
  if (!found) throw new Error(`${file.fileName} has no ${ts.SyntaxKind[made.kind]} at ${made.pos}`);
  return found as N;
}
