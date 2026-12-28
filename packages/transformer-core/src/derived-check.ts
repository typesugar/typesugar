/**
 * The check of files that use a value which a derive makes: `Point.Eq`, or the constructor
 * `Circle`. As written it isn't there, so what TypeScript says of such a file isn't what it says of
 * one where someone wrote the value by hand: not only at the use, but of all that is made from it
 * (`[1].map(Point)[0].x`, "is of type 'unknown'").
 *
 * So these files are checked in a program whose texts have it: those of the source, with what each
 * derive made put in below its type (derived-code.ts). Everything else is as written, and an error
 * is at the same place as in the source, moved by what was put in above it. One in the derived code
 * itself is left out, as a derive that can't be written says so itself, unless it is that the name is
 * taken: that one is at the type.
 *
 * @internal Shared by the CLI's commands and the declaration emit; browser-safe.
 */

import * as ts from "typescript";
import { isOwnSourceFile, moveSourceOfText } from "@typesugar/core";
import { moveAddedInstances } from "@typesugar/macros";
import { type DerivedPart, TextWithDerivedCode } from "./derived-code.js";
import {
  Directives,
  type ExpandedCheckFile,
  makeExpandedProgram,
  NOT_ERASABLE,
} from "./expanded-check.js";
import { leftOperators, withInstanceAdvice } from "./left-method-calls.js";

/** What is derived and what someone wrote have one name, or can't be merged. */
const NAME_TAKEN: ReadonlySet<number> = new Set([2300, 2434, 2451]);

/** TypeScript's errors about the operands of an operator. The place starts with the left one's. */
const OF_OPERANDS: ReadonlySet<number> = new Set([2362, 2365, 2367]);

export interface HiddenDiagnostic {
  readonly diagnostic: ts.Diagnostic;
  /** The suppression rule that hides it. */
  readonly rule: string;
}

export interface CheckWithDerivedCodeParams {
  /** The program of the source, from which the expansion was made. */
  readonly program: ts.Program;
  readonly host: ts.CompilerHost;
  /** Default: the program's. */
  readonly rootNames?: readonly string[];
  /** The expanded files, by `key` of their names. */
  readonly expanded: ReadonlyMap<string, ExpandedCheckFile>;
  readonly key: (fileName: string) => string;
  /** The keys of the files to check. */
  readonly files: ReadonlySet<string>;
  /** What the suppression rules hid of the errors of `program`. */
  readonly suppressed: readonly HiddenDiagnostic[];
  /** The suppression rules, over what the program with the derived code says. */
  readonly filter: (
    diagnostics: readonly ts.Diagnostic[],
    program: ts.Program,
    onHidden: (diagnostic: ts.Diagnostic, rule: string) => void
  ) => readonly ts.Diagnostic[];
}

/** A place in the program with the derived code. */
export interface PlaceWithDerivedCode {
  readonly file: ts.SourceFile;
  readonly start: number;
  readonly program: ts.Program;
}

export interface CheckWithDerivedCodeResult {
  /** The errors of the files, at their places in the source program's texts. */
  readonly diagnostics: ts.Diagnostic[];
  readonly suppressed: HiddenDiagnostic[];
  /** Where a place of the source is in the program that these errors are from. */
  placeOf(file: ts.SourceFile, start: number): PlaceWithDerivedCode | undefined;
}

export function checkWithDerivedCode(
  params: CheckWithDerivedCodeParams
): CheckWithDerivedCodeResult {
  const { program: source, host: base, key, files } = params;
  const texts = new Map<string, TextWithDerivedCode>();
  for (const { fileName, text } of source.getSourceFiles()) {
    const code = params.expanded.get(key(fileName))?.derived?.();
    if (code) texts.set(key(fileName), new TextWithDerivedCode(text, code));
  }
  const textOf = (fileName: string) => texts.get(key(fileName))?.text;
  const host: ts.CompilerHost = Object.create(base);
  host.readFile = (fileName) => textOf(fileName) ?? base.readFile(fileName);
  const { program } = makeExpandedProgram({
    program: source,
    rootNames: params.rootNames ?? source.getRootFileNames(),
    options: source.getCompilerOptions(),
    host,
    expandedText: textOf,
    // Applied below, by the lines of the source, and also to what `leftOperators` finds.
    withoutDirectives: (fileName) => files.has(key(fileName)),
    isWhole: (fileName) => files.has(key(fileName)),
    reuse: source.getSourceFiles().every(isOwnSourceFile) ? source : undefined,
  });

  /** `d` at its place in the source, or the derived code that it is in. */
  const inSource = <D extends ts.DiagnosticRelatedInformation>(d: D): D | DerivedPart => {
    const file = d.file && source.getSourceFile(d.file.fileName);
    if (!file || d.start === undefined) return d;
    const text = texts.get(key(file.fileName));
    if (!text) return { ...d, file };
    const start = text.toSource(d.start);
    if (typeof start === "number") return { ...d, file, ...text.spanInSource(start, d) };
    return NAME_TAKEN.has(d.code) && start.name ? { ...d, file, ...start.name } : start;
  };
  const related = (d: ts.DiagnosticRelatedInformation): ts.DiagnosticRelatedInformation[] => {
    const placed = inSource(d);
    if ("messageText" in placed) return [placed];
    // "'Eq' is declared here": at the type that derives it.
    const file = d.file && source.getSourceFile(d.file.fileName);
    return placed.name ? [{ ...d, file, ...placed.name }] : [];
  };
  const placedOf = new Map<ts.Diagnostic, ts.Diagnostic>();
  const place = (d: ts.Diagnostic): ts.Diagnostic | undefined => {
    const placed = inSource(d);
    if (!("messageText" in placed)) return undefined;
    const { relatedInformation } = d;
    if (!relatedInformation) return placed;
    return { ...placed, relatedInformation: relatedInformation.flatMap(related) };
  };

  const { declaration, composite } = program.getCompilerOptions();
  const found: ts.Diagnostic[] = [];
  const ofSyntax: ts.Diagnostic[] = [];
  const operators: ts.Diagnostic[] = [];
  const unused: ts.Diagnostic[] = [];
  for (const file of program.getSourceFiles()) {
    if (!files.has(key(file.fileName))) continue;
    const written = source.getSourceFile(file.fileName);
    const text = texts.get(key(file.fileName));
    if (written) ofSyntax.push(...source.getSyntacticDiagnostics(written));
    if (written && file !== written) {
      moveAddedInstances(written, file, (start) => text?.fromSource(start) ?? start);
      moveSourceOfText(written, file, (offset) => {
        const place = text?.toSource(offset) ?? offset;
        return typeof place === "number" ? place : place.at;
      });
    }
    const directives = written && new Directives(written);
    // `namespace Shop { interface Item {} }` is erasable as written, and no longer with `Item.Eq` in it.
    const isOwn = ({ code, start }: ts.Diagnostic): boolean =>
      code !== NOT_ERASABLE ||
      !written ||
      source.getSemanticDiagnostics(written).some((w) => w.code === code && w.start === start);
    for (const d of program.getSemanticDiagnostics(file)) {
      const placed = place(d);
      if (!placed || !isOwn(placed) || directives?.accept(placed)) continue;
      placedOf.set(d, placed);
      found.push(d);
    }
    if (written) {
      const isWritten = (node: ts.Node) => typeof text?.toSource(node.getStart(file)) !== "object";
      const left = leftOperators({ program: source, file: written }, { program, file, isWritten });
      operators.push(...left.filter((d) => !directives?.accept(d)));
    }
    unused.push(...(directives?.unused() ?? []));
    if (!declaration && !composite) continue;
    for (const d of program.getDeclarationDiagnostics(file)) {
      const placed = place(d);
      if (!placed) continue;
      placedOf.set(d, placed);
      found.push(d);
    }
  }

  /**
   * An instance that doesn't go with its call, where the source has no error: a type in the call
   * comes from a derived value. The rule leaves such an error to the macros, which didn't see it.
   */
  const isOnlyHere = ({ diagnostic: { file, start }, rule }: HiddenDiagnostic): boolean =>
    rule === "DecidingInstance" &&
    !params.suppressed.some(
      ({ diagnostic: d, rule: r }) => r === rule && d.file === file && d.start === start
    );
  const suppressed: HiddenDiagnostic[] = [];
  const ofInstances: ts.Diagnostic[] = [];
  const filtered = params.filter(found, program, (d, rule) => {
    const hidden = { diagnostic: placedOf.get(d) ?? d, rule };
    if (isOnlyHere(hidden)) ofInstances.push(withInstanceAdvice(hidden.diagnostic));
    else suppressed.push(hidden);
  });
  // A rule can put an error of its own in place of one that it hides.
  const ofTypes = filtered.flatMap((d) => placedOf.get(d) ?? place(d) ?? []);
  const isSaid = (operator: ts.Diagnostic): boolean =>
    ofTypes.some(
      (d) =>
        OF_OPERANDS.has(d.code) &&
        d.file?.fileName === operator.file?.fileName &&
        d.start === operator.start
    );
  return {
    diagnostics: [
      ...ofSyntax,
      ...ofTypes,
      ...ofInstances,
      ...operators.filter((d) => !isSaid(d)),
      ...unused,
    ],
    suppressed,
    placeOf({ fileName }, start) {
      const file = program.getSourceFile(fileName);
      if (!file || !files.has(key(fileName))) return undefined;
      const text = texts.get(key(fileName));
      return { file, start: text?.fromSource(start) ?? start, program };
    },
  };
}
