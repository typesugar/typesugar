/**
 * Label dispatch: which macro a label means in the current file (PEP-066 §6),
 * the single shared implementation used by both transformers (legacy
 * `@typesugar/transformer` and this package's pipeline).
 *
 * A label means a macro only in a file that imports it: by name
 * (`import { let as doLet } from "@typesugar/std/syntax/do"`, renameable) or
 * with a side-effect import of its syntax module, which brings in all of that
 * module's labels under their own names. `scanImportsForScope` builds each
 * file's label table (`@typesugar/core` `label-scope.ts`); every dispatch site
 * reads it through {@link getActivatedLabeledBlock} or
 * {@link getActivatedTriggerLabel}, never by label text alone, and an
 * unimported label that some registered macro offers gets the TS9224 hint.
 */

import * as ts from "typescript";
import {
  computeFileLabelScope,
  forEachDescendant,
  globalRegistry,
  globalResolutionScope,
  importEdit,
  isInOptedOutScope,
  renameImportEdits,
  replaceNodeEdit,
  reportRetiredName,
  resolveModuleFileName,
  resolveModuleInProgram,
  TS9224,
  TS9227,
  type AttributeMacro,
  type LabelBinding,
  type LabeledBlockMacro,
  type DiagnosticFix,
  type FixEdit,
  type LabelMacro,
  type MacroContext,
} from "@typesugar/core";
import { renameFix } from "./retired-names.js";

/** The slice of MacroContext the gate needs — both transformers' contexts satisfy it. */
type GateContext = Pick<MacroContext, "sourceFile" | "diagnostic" | "program">;

/** The macro `label` means in this file, as the file's imports bind it. */
export function getLabelBinding(ctx: GateContext, label: string): LabelBinding | undefined {
  return globalResolutionScope.getLabelBinding(ctx.sourceFile.fileName, label);
}

/**
 * Is `statement` (what a label is attached to) the shape `macro` expects?
 * A labeled-block macro takes a block (`let: { ... }`), or a switch for a
 * `statement: "switch"` macro (`match: switch (...) { ... }`); a trigger
 * label takes a block or an arrow (`ensures: (result) => { ... }`). A label
 * on anything else is an ordinary JavaScript label and is never a dispatch
 * candidate (`all: for (...)` must not be hijacked).
 */
export function statementFitsLabelMacro(statement: ts.Statement, macro: LabelMacro): boolean {
  if (macro.kind === "attribute") {
    return (
      ts.isBlock(statement) ||
      (ts.isExpressionStatement(statement) && ts.isArrowFunction(statement.expression))
    );
  }
  if ((macro.statement ?? "block") === "switch") return ts.isSwitchStatement(statement);
  return ts.isBlock(statement);
}

/**
 * Emit the TS9224 "label not imported" hint at `hintNode` for a label that
 * `offers` (registered macros, from any package) provide, unless the
 * file/scope opted out of macros.
 */
export function emitLabelSyntaxNotActivatedHint(
  ctx: GateContext,
  hintNode: ts.Node,
  labelName: string,
  offers: readonly LabelMacro[]
): void {
  if (offers.length === 0) return;
  if (isInOptedOutScope(ctx.sourceFile, hintNode, globalResolutionScope, "macros")) {
    return;
  }
  const modules = syntaxModulesOf(offers);
  const importable = offers.filter(
    (m) => m.syntaxModule && resolveModuleFileName(ctx.program, m.syntaxModule, ctx.sourceFile)
  );
  let help: string;
  if (modules.length === 0) {
    help = `Import ${labelName} from the syntax module of the ${offers[0].name} macro.`;
  } else if (modules.length === 1) {
    help =
      `Add \`import "${modules[0]}";\` to bring its labels into this file, or import this one ` +
      `by name (\`import { ${labelName} as ... } from "${modules[0]}";\`) to give it another name.`;
  } else {
    help =
      `Several packages offer ${labelName}: (${modules.map((m) => `"${m}"`).join(", ")}); ` +
      `import it from the one you mean, e.g. \`import "${modules[0]}";\`.`;
  }
  const hint = ctx
    .diagnostic(TS9224)
    .at(hintNode)
    .withArgs({ label: labelName, macro: [...new Set(offers.map((m) => m.name))].join(" / ") })
    .help(help);
  const isSyntax = isLabelSyntax(hintNode, offers);
  for (const fix of labelImportFixes(ctx.sourceFile, importable, isSyntax)) hint.fix(fix);
  hint.emit();
}

/**
 * The imports that bring a label of `offers` into `sourceFile`, as fixes: one
 * for each syntax module. A lone one is preferred; which of several is meant,
 * a person decides.
 *
 * @param isSyntax the labelled code can't be an ordinary labelled statement
 */
export function labelImportFixes(
  sourceFile: ts.SourceFile,
  offers: readonly LabelMacro[],
  isSyntax: boolean
): DiagnosticFix[] {
  const modules = syntaxModulesOf(offers);
  const { fileName, text, languageVersion } = sourceFile;
  /** How many of the file's label imports conflict (TS9227) if this is its text. */
  const conflictsIn = (text: string): number =>
    computeFileLabelScope(ts.createSourceFile(fileName, text, languageVersion), undefined).problems
      .length;
  return modules.flatMap((module) => {
    const edit = importEdit(sourceFile, module, []);
    if (!edit) return [];
    // The import brings in every label of the module, and one of them may be
    // one that the file has from elsewhere.
    const fixed = text.slice(0, edit.start) + edit.newText + text.slice(edit.end);
    return {
      id: "activate-label-syntax",
      description: `Add import "${module}"`,
      preferred: modules.length === 1,
      safe: isSyntax && conflictsIn(fixed) <= conflictsIn(text),
      edits: [edit],
    };
  });
}

function syntaxModulesOf(offers: readonly LabelMacro[]): string[] {
  return [...new Set(offers.flatMap((m) => m.syntaxModule ?? []))];
}

/**
 * Is `statement` a use of one of `offers`, whatever else? A contract's trigger
 * label, `const x = let`, or a block followed by its continuation (`yield:`).
 * A lone `all: { ... }` or a labelled switch is valid JavaScript.
 */
function isLabelSyntax(statement: ts.Node, offers: readonly LabelMacro[]): boolean {
  if (!ts.isLabeledStatement(statement)) return true;
  return offers.some(
    (m) => m.kind !== "labeled-block" || isFollowedByLabel(statement, m.continuationLabels ?? [])
  );
}

function isFollowedByLabel(stmt: ts.LabeledStatement, labels: readonly string[]): boolean {
  return labelAfter(stmt, labels) !== undefined;
}

/** The statement after `stmt` in the list it is in, when it has one of `labels`. */
function labelAfter(
  stmt: ts.Statement,
  labels: readonly string[]
): ts.LabeledStatement | undefined {
  const { parent } = stmt;
  if (
    !parent ||
    !(
      ts.isBlock(parent) ||
      ts.isSourceFile(parent) ||
      ts.isModuleBlock(parent) ||
      ts.isCaseOrDefaultClause(parent)
    )
  ) {
    return undefined;
  }
  const next = parent.statements[parent.statements.indexOf(stmt) + 1];
  return next && ts.isLabeledStatement(next) && labels.includes(next.label.text) ? next : undefined;
}

/**
 * The continuation that `stmt`, a `macro` label with no braces round it, looks
 * to have and hasn't: in `if (c) seq: { ... } yield: { ... }` the `if` ends
 * after the first block, so `yield:` is the statement after the `if`. A label
 * on anything but a block or an expression (`pure: for (...)`) is an ordinary one.
 */
export function detachedContinuation(
  stmt: ts.LabeledStatement,
  macro: LabeledBlockMacro
): ts.LabeledStatement | undefined {
  let outer: ts.Statement = stmt;
  while (
    outer.parent &&
    (ts.isIfStatement(outer.parent) ||
      ts.isIterationStatement(outer.parent, /* lookInLabeledStatements */ false) ||
      ts.isLabeledStatement(outer.parent) ||
      ts.isWithStatement(outer.parent))
  ) {
    outer = outer.parent;
  }
  if (outer === stmt) return undefined;
  const next = labelAfter(outer, macro.continuationLabels ?? []);
  const yields = next && (ts.isBlock(next.statement) || ts.isExpressionStatement(next.statement));
  return yields ? next : undefined;
}

/**
 * The labeled-block macro a label expands with in this file: the macro the
 * file's imports bind `label` to, when `statement` (what the label is attached
 * to) has the shape that macro expects. Pass `statement: undefined` where the
 * label has already been taken apart by the parser and is known to head a
 * block (the `const x = let` repair).
 *
 * When the file does not import the label but a registered macro offers it
 * for this shape, emits the TS9224 hint at `hintNode`. A retired spelling of
 * an imported label is reported there too. Callers pass `undefined` at peek
 * sites, so either fires once, at the labeled statement's own dispatch.
 */
export function getActivatedLabeledBlock(
  ctx: GateContext,
  label: string,
  statement: ts.Statement | undefined,
  hintNode: ts.Node | undefined
): { macro: LabeledBlockMacro; binding: LabelBinding } | undefined {
  const fits = (macro: LabelMacro) =>
    macro.kind === "labeled-block" &&
    (statement
      ? statementFitsLabelMacro(statement, macro)
      : (macro.statement ?? "block") === "block");
  const binding = getLabelBinding(ctx, label);
  if (binding) {
    const { macro } = binding;
    if (macro.kind !== "labeled-block" || !fits(macro)) return undefined;
    if (hintNode) reportRetiredLabel(ctx, hintNode, macro, binding);
    return { macro, binding };
  }
  if (hintNode) {
    emitLabelSyntaxNotActivatedHint(
      ctx,
      hintNode,
      label,
      globalRegistry.findLabelMacros(label).filter(fits)
    );
  }
  return undefined;
}

/**
 * The trigger-label attribute macro (`@contract` for `requires:`) a labeled
 * statement in a function body means in this file, when the statement has the
 * shape trigger labels take, or is any expression (`requires: x > 0;`: an
 * imported label on one can mean nothing else). Unlike {@link getActivatedLabeledBlock}, never
 * hints: the caller decides when an unimported trigger label is worth one
 * (see {@link unimportedTriggerLabelOffers}).
 */
export function getActivatedTriggerLabel(
  ctx: GateContext,
  stmt: ts.LabeledStatement
): { macro: AttributeMacro; binding: LabelBinding } | undefined {
  const binding = getLabelBinding(ctx, stmt.label.text);
  if (!binding || binding.macro.kind !== "attribute") return undefined;
  if (
    !statementFitsLabelMacro(stmt.statement, binding.macro) &&
    !ts.isExpressionStatement(stmt.statement)
  ) {
    return undefined;
  }
  return { macro: binding.macro, binding };
}

/**
 * The registered trigger-label macros offering `stmt`'s label, when the file
 * does not import that label at all (for the TS9224 hint).
 */
export function unimportedTriggerLabelOffers(
  ctx: GateContext,
  stmt: ts.LabeledStatement
): AttributeMacro[] {
  if (getLabelBinding(ctx, stmt.label.text)) return [];
  return globalRegistry
    .findLabelMacros(stmt.label.text)
    .filter((m): m is AttributeMacro => m.kind === "attribute")
    .filter((m) => statementFitsLabelMacro(stmt.statement, m));
}

/**
 * The local names of the labels `fileName` imports by name
 * (`import { let as doLet }` gives `doLet`), for import elision.
 */
export function namedLabelImports(fileName: string): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [label, binding] of globalResolutionScope.getLabelBindings(fileName)) {
    if (binding.via === "named") out.add(label);
  }
  return out;
}

/**
 * Report the file's label-import problems (TS9227): a label two side-effect
 * imports both offer, or one that is also another label's continuation.
 * Reported at the import (declaration or specifier) at the problem's span in
 * `ctx.sourceFile`; skipped when no import is there (a preprocessed copy of
 * the file whose text moved), where the position would point at the wrong text.
 */
export function reportLabelImportProblems(ctx: GateContext): void {
  const problems = globalResolutionScope.getLabelProblems(ctx.sourceFile.fileName);
  if (problems.length === 0) return;
  const sf = ctx.sourceFile;
  const at = (span: { start: number; end: number }): ts.Node | undefined => {
    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt)) continue;
      if (stmt.getStart(sf) === span.start && stmt.end === span.end) return stmt;
      const named = stmt.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) {
          if (el.getStart(sf) === span.start && el.end === span.end) return el;
        }
      }
    }
    return undefined;
  };
  for (const problem of problems) {
    const node = at(problem.span);
    if (!node) continue;
    ctx.diagnostic(TS9227).at(node).withArgs({ message: problem.message }).emit();
  }
}

/** Warn when the label at `use`, which `binding` gives its meaning, is an older spelling. */
function reportRetiredLabel(
  ctx: Pick<MacroContext, "sourceFile" | "diagnostic" | "program">,
  use: ts.Node,
  macro: LabeledBlockMacro,
  binding: LabelBinding
): void {
  const { label, exportName } = binding;
  const to = macro.retiredLabels?.[exportName];
  if (!to || isInOptedOutScope(ctx.sourceFile, use, globalResolutionScope, "macros")) return;
  const statement = ts.isLabeledStatement(use) ? use : undefined;
  reportRetiredName(ctx, statement?.label ?? use, `${label}:`, () => {
    const edits = statement ? renameLabelEdits(ctx, macro, binding, to) : [];
    return {
      form: label === exportName ? `\`${label}:\`` : `\`${exportName}\`, imported as \`${label}\``,
      instead: label === exportName ? `write \`${to}:\`` : `import \`${to}\``,
      help: `\`${to}:\` does the same, from the same import.`,
      fix: renameFix(`${exportName}:`, `${to}:`, edits),
    };
  });
}

function renameLabelEdits(
  { program, sourceFile }: Pick<MacroContext, "sourceFile" | "program">,
  macro: LabeledBlockMacro,
  { label, exportName, via, specifierSpan }: LabelBinding,
  to: string
): FixEdit[] {
  const isOff = (node: ts.Node) =>
    isInOptedOutScope(sourceFile, node, globalResolutionScope, "macros");
  const labels: ts.Identifier[] = [];
  const exported: ts.Identifier[] = [];
  const fits = (node: ts.LabeledStatement) => statementFitsLabelMacro(node.statement, macro);
  const isLoopCalledTo = (node: ts.Node) =>
    ts.isLabeledStatement(node) && node.label.text === to && !fits(node);
  forEachDescendant(sourceFile, (node) => {
    if (ts.isLabeledStatement(node)) {
      if (node.label.text !== label || !fits(node) || isOff(node)) return;
      labels.push(node.label);
    } else if (ts.isExportSpecifier(node)) {
      const local = node.propertyName ?? node.name;
      if (ts.isIdentifier(local) && local.text === label) exported.push(local);
    }
  });
  // A block inside a loop can't have the loop's name.
  if (labels.some((l) => ts.findAncestor(l, isLoopCalledTo))) return [];
  if (via === "named") {
    const specifier = importSpecifierAt(sourceFile, specifierSpan?.start);
    if (!specifier || !exportsBeside(program, sourceFile, specifier, to)) return [];
    return renameImportEdits(sourceFile, specifier, to, [...labels, ...exported]);
  }
  const target = globalResolutionScope.getLabelBinding(sourceFile.fileName, to);
  if (target?.macro !== macro || label !== exportName) return [];
  return labels.flatMap((l) => replaceNodeEdit(l, to, sourceFile) ?? []);
}

/**
 * Does the module that `specifier` imports from export `to` too, from the file
 * that declares the label it has now? A file that passes one label on may not.
 */
function exportsBeside(
  program: ts.Program,
  sourceFile: ts.SourceFile,
  specifier: ts.ImportSpecifier,
  to: string
): boolean {
  const from = specifier.parent.parent.parent.moduleSpecifier;
  const moduleFile =
    ts.isStringLiteral(from) && resolveModuleInProgram(program, from.text, sourceFile);
  const checker = program.getTypeChecker();
  const module = moduleFile ? checker.getSymbolAtLocation(moduleFile) : undefined;
  // The label was read by the name of its own module, which has every label.
  if (!module) return true;
  const declared = (name: string): ts.Symbol | undefined => {
    const symbol = checker.tryGetMemberInModuleExports(name, module);
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  };
  const fileOf = (symbol: ts.Symbol | undefined) => symbol?.declarations?.[0]?.getSourceFile();
  const old = fileOf(declared((specifier.propertyName ?? specifier.name).text));
  const next = declared(to);
  return next !== undefined && next.name === to && fileOf(next) === old;
}

function importSpecifierAt(
  sourceFile: ts.SourceFile,
  start: number | undefined
): ts.ImportSpecifier | undefined {
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const named = statement.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    const found = named.elements.find((e) => e.getStart(sourceFile) === start);
    if (found) return found;
  }
  return undefined;
}
