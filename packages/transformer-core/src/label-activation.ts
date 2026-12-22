/**
 * PEP-052 label-syntax activation gate — the single shared implementation
 * used by both transformers (legacy `@typesugar/transformer` and this
 * package's pipeline).
 *
 * Labeled-block macros (`let:`/`par:` do-notation) and attribute
 * trigger-labels (`requires:`/`ensures:` contracts) only expand in files
 * that activate them via a `@syntax-labels <macroName>` marker import.
 * `globalRegistry.getLabeledBlock` is the raw, activation-UNAWARE lookup;
 * every label dispatch site must go through {@link getActivatedLabeledBlock}
 * (or check {@link globalResolutionScope.isLabelSyntaxActivated} and emit the
 * hint via {@link emitLabelSyntaxNotActivatedHint}) so import-scoped
 * activation cannot be bypassed.
 */

import * as ts from "typescript";
import {
  globalRegistry,
  globalResolutionScope,
  importEdit,
  isInOptedOutScope,
  resolveModuleFileName,
  TS9224,
  type LabeledBlockMacro,
  type DiagnosticFix,
  type MacroContext,
} from "@typesugar/core";

/** The slice of MacroContext the gate needs — both transformers' contexts satisfy it. */
type GateContext = Pick<MacroContext, "sourceFile" | "diagnostic" | "program">;

/**
 * Emit the TS9224 "label syntax not activated" hint at `hintNode`, unless the
 * file/scope opted out of macros. Shared by labeled-block dispatch and the
 * attribute trigger-label path.
 */
export function emitLabelSyntaxNotActivatedHint(
  ctx: GateContext,
  hintNode: ts.Node,
  labelName: string,
  macro: Pick<LabeledBlockMacro, "name" | "syntaxModule"> &
    Partial<Pick<LabeledBlockMacro, "continuationLabels">> & { kind?: string }
): void {
  if (isInOptedOutScope(ctx.sourceFile, hintNode, globalResolutionScope, "macros")) {
    return;
  }
  ctx
    .diagnostic(TS9224)
    .at(hintNode)
    .withArgs({ label: labelName, macro: macro.name })
    .help(
      macro.syntaxModule
        ? `Add \`import "${macro.syntaxModule}";\` to activate ${labelName}: blocks in this file.`
        : `Import a module carrying a \`@syntax-labels ${macro.name}\` marker to activate ${labelName}: blocks in this file.`
    )
    .fix(macro.syntaxModule ? activationFix(ctx, hintNode, macro.syntaxModule, macro) : undefined)
    .emit();
}

/**
 * The import that activates `macro`'s labels. Safe when the code can't be an
 * ordinary labelled statement: a contract's trigger label, `const x = let`,
 * or a block followed by its continuation (`yield:`). A lone `all: { ... }`
 * or a labelled switch is valid JavaScript, so a person decides.
 */
function activationFix(
  ctx: GateContext,
  hintNode: ts.Node,
  syntaxModule: string,
  macro: { continuationLabels?: string[]; kind?: string }
): DiagnosticFix | undefined {
  if (!resolveModuleFileName(ctx.program, syntaxModule, ctx.sourceFile)) return undefined;
  const edit = importEdit(ctx.sourceFile, syntaxModule, []);
  if (!edit) return undefined;
  return {
    id: "activate-label-syntax",
    description: `Add import "${syntaxModule}"`,
    preferred: true,
    safe:
      macro.kind !== "labeled-block" ||
      !ts.isLabeledStatement(hintNode) ||
      isFollowedByLabel(hintNode, macro.continuationLabels ?? []),
    edits: [edit],
  };
}

function isFollowedByLabel(stmt: ts.LabeledStatement, labels: readonly string[]): boolean {
  const parent = stmt.parent;
  if (!parent || !(ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isModuleBlock(parent))) {
    return false;
  }
  const next = parent.statements[parent.statements.indexOf(stmt) + 1];
  return !!next && ts.isLabeledStatement(next) && labels.includes(next.label.text);
}

/**
 * Look up a labeled-block macro for a label, applying the PEP-052
 * `@syntax-labels` activation gate: the macro only expands when the current
 * file imports a module carrying a `@syntax-labels <macro.name>` marker.
 *
 * When the macro matches but is NOT activated, emits the TS9224 hint at
 * `hintNode`. Callers pass `undefined` at peek sites (so the hint fires once,
 * at the labeled statement's own dispatch) and for labels that are not
 * block-shaped (ordinary loop labels that happen to collide — those are never
 * dispatch candidates; enforce the shape check at the call site).
 */
export function getActivatedLabeledBlock(
  ctx: GateContext,
  labelName: string,
  hintNode: ts.Node | undefined
): LabeledBlockMacro | undefined {
  const macro = globalRegistry.getLabeledBlock(labelName);
  if (!macro) return undefined;
  if (globalResolutionScope.isLabelSyntaxActivated(ctx.sourceFile.fileName, macro.name)) {
    return macro;
  }
  if (hintNode) {
    emitLabelSyntaxNotActivatedHint(ctx, hintNode, labelName, macro);
  }
  return undefined;
}

/**
 * Is `stmt` shaped as the labeled-block macro for its label (if any) expects?
 * `let: { ... }` needs a block, `match: switch (...) { ... }` a switch
 * (`LabeledBlockMacro.statement`). Checked before the activation gate, so an
 * ordinary label on a loop (`all: for (...)`) never warns or dispatches.
 */
export function isLabeledBlockShaped(stmt: ts.LabeledStatement): boolean {
  const macro = globalRegistry.getLabeledBlock(stmt.label.text);
  if ((macro?.statement ?? "block") === "switch") return ts.isSwitchStatement(stmt.statement);
  return ts.isBlock(stmt.statement);
}
