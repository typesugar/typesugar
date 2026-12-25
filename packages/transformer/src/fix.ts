/**
 * `typesugar fix`: apply the fixes `check --json` marks preferred and safe,
 * check again, and repeat until there is nothing left to apply.
 *
 * Every round runs `check --json` in a process of its own (a check loads
 * macro packages and keeps per-program state) on the texts edited so far,
 * which reach it through {@link OVERLAY_ENV}. Files are written once, at the
 * end, so a run that fails part-way changes nothing.
 *
 * A round that adds an error is taken back. The fixes whose own text has the new
 * error are not tried again; when there is none, those that touched its file (or
 * all, when none did) are tried in halves, until the one to blame is alone.
 */

import { spawnSync } from "child_process";
import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { helpLines } from "@typesugar/core";
import * as ts from "typescript";
import { parseErrorCode } from "./explain.js";
import {
  isAutomatic,
  JSON_SCHEMA_VERSION,
  messageOnly,
  projectArgument,
  projectRelative,
  summarize,
  writeStdout,
  type JsonDiagnostic,
  type JsonDocument,
  type JsonFix,
} from "./json-output.js";
import { FIXABLE_TS_CODES } from "./ts-error-fixes.js";
import { readTsConfig } from "./tsconfig-utils.js";
import { unifiedDiff } from "./unified-diff.js";

/** Names a JSON file of `{ [absolute path]: text }` to read instead of the disk. */
export const OVERLAY_ENV = "TYPESUGAR_FIX_OVERLAY";

const DEFAULT_ROUNDS = 25;

/** In the checking process: serve the edited texts. */
export function installOverlay(): void {
  const file = process.env[OVERLAY_ENV];
  if (!file) return;
  const texts = new Map(
    Object.entries(JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, string>)
  );
  const read = ts.sys.readFile.bind(ts.sys);
  const seen = new Map<string, string>();
  ts.sys.readFile = (name, encoding) => {
    const key = path.resolve(name);
    const known = texts.get(key) ?? seen.get(key);
    if (known !== undefined) return known;
    const text = read(name, encoding);
    if (text !== undefined && SOURCE_FILE.test(key) && !isInstalled(key)) seen.set(key, text);
    return text;
  };
  // What the edits are positioned in, whatever happens to the files meanwhile.
  process.on("exit", () => {
    const hashes = Object.fromEntries([...seen].map(([name, text]) => [name, hashOf(text)]));
    fs.writeFileSync(readsFile(file), JSON.stringify(hashes));
  });
}

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

const isInstalled = (file: string): boolean => file.split(path.sep).includes("node_modules");

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Where the check leaves the hash of each source file it read. */
const readsFile = (overlay: string): string => `${overlay}.reads`;

// ============================================================================
// Applying edits
// ============================================================================

export interface TextEdit {
  start: number;
  end: number;
  newText: string;
}

/** The modules a piece of inserted text imports. */
function importedModules(text: string): string[] {
  return ts
    .createSourceFile("insert.ts", text, ts.ScriptTarget.Latest, false)
    .statements.filter(ts.isImportDeclaration)
    .map((i) => (ts.isStringLiteral(i.moduleSpecifier) ? i.moduleSpecifier.text : ""));
}

const isSame = (a: TextEdit, b: TextEdit): boolean =>
  a.start === b.start && a.end === b.end && a.newText === b.newText;

/** Can `a` and `b`, two different edits of one text, not both apply? */
export function editsConflict(a: TextEdit, b: TextEdit): boolean {
  if (a.start === a.end && b.start === b.end) {
    if (a.start !== b.start) return false;
    // Two statements inserted in one place are fine, but not two imports of
    // one module: the second joins the first in the next round.
    const modules = importedModules(a.newText);
    return importedModules(b.newText).some((m) => modules.includes(m));
  }
  // An insertion at either end of a replaced range could mean either side.
  if (a.start === a.end) return a.start >= b.start && a.start <= b.end;
  if (b.start === b.end) return b.start >= a.start && b.start <= a.end;
  return a.start < b.end && b.start < a.end;
}

/** Two fixes inserting at one place, one of them a JSDoc tag that must stay next to its declaration? */
function separatesJSDoc(a: TextEdit, b: TextEdit): boolean {
  return a.start === b.start && [a, b].some((e) => e.newText.startsWith("/**"));
}

/** Insertions in one place keep their order. */
const inOrder = (edits: readonly TextEdit[]): TextEdit[] =>
  [...edits].sort((a, b) => a.start - b.start);

/** Apply edits that don't conflict. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let out = "";
  let at = 0;
  for (const edit of inOrder(edits)) {
    out += text.slice(at, edit.start) + edit.newText;
    at = edit.end;
  }
  return out + text.slice(at);
}

function parseErrorCount(file: string, text: string): number {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  return (sf as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length ?? 0;
}

/**
 * The files `fix` may write: the project's (those the tsconfig names, and
 * those under its directory), never one of an installed package, whether by
 * its path or by where a link leads.
 */
export function mayEdit(file: string, root: string, listed: ReadonlySet<string>): boolean {
  if (/\.d\.[cm]?ts$/.test(file)) return false;
  let real: string;
  let realRoot: string;
  try {
    real = fs.realpathSync(file);
    realRoot = fs.realpathSync(root);
  } catch {
    return false;
  }
  if ([file, real].some(isInstalled)) return false;
  if (listed.has(file)) return true;
  const inside = (dir: string, f: string): boolean => {
    const rel = path.relative(dir, f);
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  return inside(root, file) && inside(realRoot, real);
}

// ============================================================================
// The command
// ============================================================================

interface FixOptions {
  project: string;
  dryRun: boolean;
  json: boolean;
  codes: ReadonlySet<string>;
  maxRounds: number;
  /** Passed on to `check`. */
  checkArgs: string[];
}

interface AppliedFix {
  code: string | null;
  file: string | null;
  line: number | null;
  id: string;
  description: string;
}

/** A fix taken back, and the first error it would have added. */
interface RolledBackFix extends AppliedFix {
  reason: string;
}

/** A fix still to try; `reason` is an error that it may have added. */
interface UntriedFix extends AppliedFix {
  reason?: string;
}

const describedFix = (d: JsonDiagnostic, fix: JsonFix): AppliedFix => ({
  code: d.code,
  file: d.file,
  line: d.start?.line ?? null,
  id: fix.id,
  description: fix.description,
});

/** An applied fix with what is needed to take it back. */
interface Applied {
  key: string;
  fix: AppliedFix;
  /** By file, an absolute path. */
  edits: ReadonlyMap<string, readonly TextEdit[]>;
}

interface EditedFile {
  /** As read, without a byte order mark. */
  before: string;
  text: string;
  bytes: Buffer;
}

const HELP = `
USAGE:
  typesugar fix [options]

Apply the fixes typesugar is sure of, check again, and repeat until none is
left. Exits 0 when no errors remain, 1 when some do.

OPTIONS:
  -p, --project <path>   Path to tsconfig.json (default: tsconfig.json)
  --dry-run              Print a diff and write nothing
  --code <TS9xxx>        Fix only this error code (repeat it, or separate
                         codes with commas)
  --max-rounds <n>       Stop after n rounds of fixing (default: ${DEFAULT_ROUNDS})
  --check=expanded       Check the expanded program, as \`typesugar check\` does
  --json                 Report what was applied and what remains as JSON
  -h, --help             Show this help message
`;

function usageError(message: string): never {
  throw new Error(`${message}\nRun \`typesugar fix --help\` for the options.`);
}

function parseFixArgs(args: readonly string[]): FixOptions {
  const codes = new Set<string>();
  const options: FixOptions = {
    project: "tsconfig.json",
    dryRun: false,
    json: false,
    codes,
    maxRounds: DEFAULT_ROUNDS,
    checkArgs: [],
  };
  for (let i = 0; i < args.length; i++) {
    const [name, inline] = splitOption(args[i]);
    const value = (): string => inline ?? args[++i] ?? usageError(`${name} needs a value`);
    if (name === "--project" || name === "-p") options.project = value();
    else if (name === "--dry-run") options.dryRun = true;
    else if (name === "--json" || args[i] === "--format=json") options.json = true;
    else if (name === "--code") {
      for (const text of value().split(",")) {
        const code = parseErrorCode(text.trim());
        if (code === undefined)
          usageError(`--code needs an error code such as TS9001, got: ${text}`);
        codes.add(`TS${code}`);
      }
    } else if (name === "--max-rounds") {
      const rounds = Number(value());
      if (!Number.isInteger(rounds) || rounds < 1) usageError("--max-rounds needs a whole number");
      options.maxRounds = rounds;
    } else if (name === "--check") {
      const mode = value();
      if (mode !== "expanded" && mode !== "source") {
        usageError(`--check needs "expanded" or "source", got: ${mode}`);
      }
      options.checkArgs.push(`--check=${mode}`);
    } else if (name === "--strict") options.checkArgs.push(args[i]);
    else if (name === "--help" || name === "-h") {
      console.log(HELP);
      process.exit(0);
    } else usageError(`Unknown option for fix: ${args[i]}`);
  }
  // TypeScript's own errors that macros make valid are hidden from a check;
  // asking for one of them by its code brings them back.
  if ([...FIXABLE_TS_CODES].some((c) => codes.has(`TS${c}`))) {
    options.checkArgs.push("--show-suppressed-diagnostics");
  }
  return options;
}

function splitOption(arg: string): [string, string | undefined] {
  const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
  return eq === -1 ? [arg, undefined] : [arg.slice(0, eq), arg.slice(eq + 1)];
}

function check(options: FixOptions, files: ReadonlyMap<string, EditedFile>, tmp: string) {
  const overlay = path.join(tmp, "overlay.json");
  fs.writeFileSync(
    overlay,
    JSON.stringify(Object.fromEntries([...files].map(([f, { text }]) => [f, text])))
  );
  const child = spawnSync(
    process.execPath,
    [
      ...process.execArgv,
      process.argv[1],
      "check",
      "--json",
      "--project",
      options.project,
      ...options.checkArgs,
    ],
    {
      encoding: "utf-8",
      env: { ...process.env, [OVERLAY_ENV]: overlay },
      maxBuffer: Infinity,
      // The check's human output would repeat errors this run may fix.
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  if (child.error) throw child.error;
  try {
    const document = JSON.parse(child.stdout) as JsonDocument;
    const reads = JSON.parse(fs.readFileSync(readsFile(overlay), "utf-8")) as Record<
      string,
      string
    >;
    return { document, reads: new Map(Object.entries(reads)) };
  } catch {
    throw new Error(`typesugar check did not finish:\n${child.stderr}`);
  }
}

/** The fixes that give a type an instance at one use of it (TS9009). */
const IN_PLACE_FIXES: ReadonlySet<string> = new Set([
  "declare-derived-instance",
  "summon-to-derived",
]);

const textEdit = (e: JsonFix["edits"][number]): TextEdit => ({
  start: e.start.offset,
  end: e.end.offset,
  newText: e.newText,
});

/** Identifies one fix of one place, so that it is never applied twice. */
function fixKey(d: JsonDiagnostic, fix: JsonFix, text: string | undefined): string {
  const line = d.start && text !== undefined ? text.split("\n")[d.start.line - 1] : "";
  return JSON.stringify([d.code, d.file, d.message, line, fix.id, fix.edits.map((e) => e.newText)]);
}

/** Files that could not all be written, and the ones that are changed on disk now. */
class WriteError extends Error {
  constructor(
    message: string,
    readonly changed: readonly string[]
  ) {
    super(message);
  }
}

function changedMeanwhile(root: string, file: string): Error {
  return new Error(
    `${projectRelative(root, file)} changed while typesugar fix was running; nothing was written.`
  );
}

/** Where a position of the text before `edits` is in the text after them. */
export function mapPosition(edits: readonly TextEdit[], at: number): number {
  let shift = 0;
  for (const e of edits) {
    if (e.end <= at) shift += e.newText.length - (e.end - e.start);
    // Inside what was replaced: where the replacement starts.
    else if (e.start < at) shift += e.start - at;
  }
  return at + shift;
}

/** Is `at`, a position of the text after `edits`, in what one of `own` wrote? */
export function isWrittenBy(
  own: readonly TextEdit[],
  edits: readonly TextEdit[],
  at: number
): boolean {
  let shift = 0;
  for (const e of inOrder(edits)) {
    const start = e.start + shift;
    if (at >= start && at < start + e.newText.length && own.some((o) => isSame(o, e))) return true;
    shift += e.newText.length - (e.end - e.start);
  }
  return false;
}

/** `error` on one line, as the reason for not applying a fix. */
function reasonOf(error: JsonDiagnostic): string {
  const at = error.start ? `(${error.start.line},${error.start.column})` : "";
  const where = error.file ? `${error.file}${at}: ` : "";
  return `${where}${error.code ? `${error.code}: ` : ""}${error.message}`;
}

/**
 * `fixes` in the units that can only be applied or taken back whole: each use of
 * a name not imported has the same edit, and two uses on a line the same key.
 */
function unitsOf(fixes: readonly Applied[]): Applied[][] {
  let units: Array<{ marks: Set<string>; fixes: Applied[] }> = [];
  for (const a of fixes) {
    const marks = [a.key, JSON.stringify([...a.edits])];
    const isJoined = (u: (typeof units)[number]) => marks.some((mark) => u.marks.has(mark));
    const joined = units.filter(isJoined);
    units = units.filter((u) => !isJoined(u));
    units.push({
      marks: new Set([...marks, ...joined.flatMap((u) => [...u.marks])]),
      fixes: [...joined.flatMap((u) => u.fixes), a],
    });
  }
  return units.map((u) => u.fixes);
}

/** The rounds of a run: what is applied, taken back and still to try. Exported for its tests. */
export class Fixer {
  readonly files = new Map<string, EditedFile>();
  readonly applied: Applied[] = [];
  readonly rolledBack: RolledBackFix[] = [];
  private readonly done = new Set<string>();
  /** Groups of fixes of which one added `error`: each waits for its own round. */
  private readonly suspects: Array<{ fixes: readonly Applied[]; error: JsonDiagnostic }> = [];
  /** The texts and the number of fixes before the last round, and its edits. */
  private last = {
    texts: new Map<string, string>(),
    applied: 0,
    edits: new Map<string, readonly TextEdit[]>(),
  };
  /** The hash of each file on disk the last check read. */
  reads: ReadonlyMap<string, string> = new Map();

  constructor(
    private readonly root: string,
    private readonly listed: ReadonlySet<string>,
    private readonly codes: ReadonlySet<string>
  ) {}

  private open(file: string): EditedFile | undefined {
    const known = this.files.get(file);
    if (known) return known;
    if (!mayEdit(file, this.root, this.listed)) return undefined;
    const bytes = fs.readFileSync(file);
    const decoded = bytes.toString("utf-8");
    // Not UTF-8: writing it back would change more than the edits.
    if (!Buffer.from(decoded, "utf-8").equals(bytes)) return undefined;
    const before = decoded.startsWith("\uFEFF") ? decoded.slice(1) : decoded;
    // The edits are for the text the check read.
    const read = this.reads.get(file);
    if (read !== undefined && read !== hashOf(before)) throw changedMeanwhile(this.root, file);
    const opened = { before, text: before, bytes };
    this.files.set(file, opened);
    return opened;
  }

  /** Apply the round's fixes that fit together; returns how many. */
  round(diagnostics: readonly JsonDiagnostic[]): number {
    const waiting = new Set(this.suspects.flatMap((group) => group.fixes.map((a) => a.key)));
    let count = this.take(diagnostics, (key) => !waiting.has(key));
    while (count === 0 && this.suspects.length > 0) {
      const group = new Set(this.suspects.shift()!.fixes.map((a) => a.key));
      count = this.take(diagnostics, (key) => group.has(key));
    }
    // A fix in place still waits when the `@derive` it waited for can't be applied.
    return count || this.take(diagnostics, () => true);
  }

  /** The fixes of `diagnostics` that a further round could try. */
  untried(diagnostics: readonly JsonDiagnostic[]): UntriedFix[] {
    const errors = new Map(
      this.suspects.flatMap(({ fixes, error }) => fixes.map((a) => [a.key, error] as const))
    );
    return this.candidates(diagnostics)
      .filter(({ fix }) => this.propose(fix, new Map()))
      .map(({ d, fix, key }) => {
        const error = errors.get(key);
        return { ...describedFix(d, fix), ...(error && { reason: reasonOf(error) }) };
      });
  }

  /** The fixes of `diagnostics` to apply without asking, unless they were tried. */
  private candidates(diagnostics: readonly JsonDiagnostic[]) {
    return diagnostics.flatMap((d) => {
      if (this.codes.size > 0 && !(d.code && this.codes.has(d.code))) return [];
      const fix = d.fixes.find(isAutomatic);
      if (!fix || fix.edits.length === 0) return [];
      const own = d.file === null ? undefined : this.open(path.resolve(this.root, d.file));
      const key = fixKey(d, fix, own?.text);
      return this.done.has(key) ? [] : [{ d, fix, key }];
    });
  }

  private take(diagnostics: readonly JsonDiagnostic[], mayTry: (key: string) => boolean): number {
    const accepted = new Map<string, TextEdit[]>();
    const results = new Map<string, string>();
    const taken: Applied[] = [];
    const derives = (d: JsonDiagnostic) => d.fixes.some((f) => f.id === "add-derive");
    const ordered = [...diagnostics.filter(derives), ...diagnostics.filter((d) => !derives(d))];
    let isDeriveWaiting = false;
    for (const { d, fix, key } of this.candidates(ordered)) {
      // Both make an instance, perhaps of the same type: declare one only when no
      // type is about to get its own, in this round or a later one.
      if (
        IN_PLACE_FIXES.has(fix.id) &&
        (isDeriveWaiting || taken.some((t) => t.fix.id === "add-derive"))
      )
        continue;
      if (!mayTry(key)) {
        // One not in the queue can't be applied, so nothing waits for it.
        isDeriveWaiting ||=
          fix.id === "add-derive" &&
          this.suspects.some((group) => group.fixes.some((a) => a.key === key));
        continue;
      }
      const proposal = this.propose(fix, accepted);
      if (!proposal) continue;
      for (const [file, { edits, text }] of proposal) {
        accepted.set(file, edits);
        results.set(file, text);
      }
      taken.push({
        key,
        fix: describedFix(d, fix),
        edits: new Map(
          [...proposal.keys()].map((file) => [
            file,
            fix.edits.filter((e) => path.resolve(this.root, e.file) === file).map(textEdit),
          ])
        ),
      });
    }
    this.last = { texts: this.texts(), applied: this.applied.length, edits: accepted };
    for (const [file, text] of results) this.files.get(file)!.text = text;
    for (const { key } of taken) this.done.add(key);
    this.applied.push(...taken);
    return taken.length;
  }

  private texts(): Map<string, string> {
    return new Map([...this.files].map(([file, { text }]) => [file, text]));
  }

  /**
   * Errors of `after` that `before`, the check of the texts before the last
   * round, does not have. An error is the same when its code is, at the place
   * the edits moved it to. A file with more errors than it had has a new one
   * even so: several can share a place.
   */
  addedErrors(before: JsonDocument, after: JsonDocument): JsonDiagnostic[] {
    const errors = (d: JsonDocument) => d.diagnostics.filter((e) => e.severity === "error");
    const key = (d: JsonDiagnostic, edits: readonly TextEdit[]) =>
      JSON.stringify([d.file, d.code, d.start ? mapPosition(edits, d.start.offset) : d.message]);
    const editsOf = (d: JsonDiagnostic) =>
      (d.file !== null && this.last.edits.get(path.resolve(this.root, d.file))) || [];
    const known = new Set(errors(before).map((d) => key(d, editsOf(d))));
    const added = errors(after).filter((d) => !known.has(key(d, [])));
    if (added.length > 0) return added;
    const left = new Map<string | null, number>();
    for (const d of errors(before)) left.set(d.file, (left.get(d.file) ?? 0) + 1);
    return errors(after).filter((d) => {
      const n = (left.get(d.file) ?? 0) - 1;
      left.set(d.file, n);
      return n < 0;
    });
  }

  /** Take the last round back, and don't try again the fixes `added` is most likely from. */
  rollBack(added: readonly JsonDiagnostic[]): void {
    for (const [file, edited] of this.files) {
      edited.text = this.last.texts.get(file) ?? edited.before;
    }
    const round = this.applied.splice(this.last.applied);
    for (const { key } of round) this.done.delete(key);

    const fileOf = (d: JsonDiagnostic) => (d.file ? path.resolve(this.root, d.file) : "");
    const wrote = (a: Applied, d: JsonDiagnostic) =>
      !!d.start &&
      isWrittenBy(
        a.edits.get(fileOf(d)) ?? [],
        this.last.edits.get(fileOf(d)) ?? [],
        d.start.offset
      );
    const units = unitsOf(round);
    const errorIn = (unit: readonly Applied[], is: (a: Applied, d: JsonDiagnostic) => boolean) =>
      added.find((d) => unit.some((a) => is(a, d)));
    const inText = units.filter((unit) => errorIn(unit, wrote));
    if (inText.length > 0) {
      for (const unit of inText) this.drop(unit, errorIn(unit, wrote)!);
      return;
    }
    // The others of the round may be to blame even if only one touched the file.
    if (units.length === 1) return this.drop(units[0], added[0]);
    const touched = (a: Applied, d: JsonDiagnostic) => a.edits.has(fileOf(d));
    const inFile = units.filter((unit) => errorIn(unit, touched));
    const suspects = inFile.length > 0 ? inFile : units;
    const half = Math.ceil(suspects.length / 2);
    for (const group of [suspects.slice(0, half), suspects.slice(half)]) {
      const fixes = group.flat();
      if (fixes.length === 0) continue;
      this.suspects.push({ fixes, error: errorIn(fixes, touched) ?? added[0] });
    }
  }

  /** Never try `unit` again: it added `error`. */
  private drop(unit: readonly Applied[], error: JsonDiagnostic): void {
    for (const { key, fix } of unit) {
      this.done.add(key);
      this.rolledBack.push({ ...fix, reason: reasonOf(error) });
    }
  }

  /** The files with all of `fix`'s edits added to the accepted ones, or undefined. */
  private propose(fix: JsonFix, accepted: ReadonlyMap<string, TextEdit[]>) {
    const next = new Map<string, { edits: TextEdit[]; text: string }>();
    for (const e of fix.edits) {
      const file = path.resolve(this.root, e.file);
      const target = this.open(file);
      if (!target) return undefined;
      const edit = textEdit(e);
      if (edit.start < 0 || edit.end < edit.start || edit.end > target.text.length)
        return undefined;
      const edits = next.get(file)?.edits ?? [...(accepted.get(file) ?? [])];
      // Several errors can have one fix (each use of a name not imported).
      if (!edits.some((o) => isSame(o, edit))) {
        if (edits.some((o) => editsConflict(o, edit))) return undefined;
        if (accepted.get(file)?.some((o) => separatesJSDoc(o, edit))) return undefined;
        edits.push(edit);
      }
      next.set(file, { edits, text: "" });
    }
    for (const [file, change] of next) {
      const { text } = this.files.get(file)!;
      change.text = applyEdits(text, change.edits);
      if (parseErrorCount(file, change.text) > parseErrorCount(file, text)) return undefined;
    }
    return next;
  }

  changed(): Array<[string, EditedFile]> {
    return [...this.files].filter(([, f]) => f.text !== f.before);
  }

  /** Write every changed file, or none when one was edited meanwhile or can't be written. */
  write(): void {
    const changed = this.changed();
    for (const [file, { bytes }] of changed) {
      if (!fs.readFileSync(file).equals(bytes)) throw changedMeanwhile(this.root, file);
    }
    for (const [file] of changed) {
      try {
        fs.accessSync(file, fs.constants.W_OK);
      } catch (error) {
        throw new Error(`Nothing was written: ${messageOf(error)}`);
      }
    }
    for (const [i, [file, { bytes, text }]] of changed.entries()) {
      const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "\uFEFF" : "";
      try {
        fs.writeFileSync(file, bom + text, "utf-8");
      } catch (error) {
        const left = this.restore(changed.slice(0, i + 1));
        const state = left.length > 0 ? "Some files stay changed" : "No file was changed";
        throw new WriteError(`${state}: ${messageOf(error)}`, left);
      }
    }
  }

  /** Put files back as they were; returns those that could not be. */
  private restore(files: ReadonlyArray<[string, EditedFile]>): string[] {
    return files.flatMap(([file, { bytes }]) => {
      try {
        if (!fs.readFileSync(file).equals(bytes)) fs.writeFileSync(file, bytes);
        return [];
      } catch {
        return [file];
      }
    });
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function describe(d: JsonDiagnostic): string {
  const at = d.start ? `(${d.start.line},${d.start.column})` : "";
  const lines = [`${d.file ?? ""}${at}: ${d.severity} ${d.code ?? ""}: ${d.message}`];
  if (d.help) lines.push(...helpLines(d.help).map((line) => `  = help: ${line}`));
  for (const f of d.fixes) lines.push(`  = fix to review: ${f.description}`);
  return lines.join("\n");
}

/** Returns the exit code. */
export function runFix(args: readonly string[]): number {
  try {
    return fixProject(parseFixArgs(args));
  } catch (error) {
    // `--json` has a document whatever stops the run.
    const message = messageOf(error);
    console.error(message);
    if (!args.includes("--json") && !args.includes("--format=json")) return 1;
    const remaining = [messageOnly(message)];
    printJson({
      schemaVersion: JSON_SCHEMA_VERSION,
      command: "fix",
      project: projectArgument(args),
      ok: false,
      dryRun: args.includes("--dry-run"),
      rounds: 0,
      limitReached: false,
      summary: { applied: 0, ...summarize(remaining, 0).summary },
      applied: [],
      rolledBack: [],
      untried: [],
      changedFiles:
        error instanceof WriteError
          ? error.changed.map((f) =>
              projectRelative(path.dirname(path.resolve(projectArgument(args))), f)
            )
          : [],
      remaining,
    });
    return 1;
  }
}

function printJson(document: object): void {
  writeStdout(JSON.stringify(document, null, 2) + "\n");
}

function fixProject(options: FixOptions): number {
  const root = path.dirname(path.resolve(options.project));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-fix-"));
  try {
    const first = check(options, new Map(), tmp);
    let document = first.document;
    let rounds = 0;
    let fixer: Fixer | undefined;
    let untried: UntriedFix[] = [];
    // No files checked: the project itself could not be read.
    if (document.summary.files > 0) {
      const listed = new Set(readTsConfig(options.project).fileNames.map((f) => path.resolve(f)));
      fixer = new Fixer(root, listed, options.codes);
      fixer.reads = first.reads;
      const diagnostics = () => [...document.diagnostics, ...(document.suppressed ?? [])];
      while (rounds < options.maxRounds) {
        if (fixer.round(diagnostics()) === 0) break;
        rounds++;
        const { document: next, reads } = check(options, fixer.files, tmp);
        const added = fixer.addedErrors(document, next);
        // The check of the texts before the round still holds.
        if (added.length > 0) fixer.rollBack(added);
        else {
          document = next;
          fixer.reads = reads;
        }
      }
      if (rounds === options.maxRounds) untried = fixer.untried(diagnostics());
    }
    const changed = fixer?.changed() ?? [];
    if (!options.dryRun) fixer?.write();
    const diff = options.dryRun
      ? changed
          .map(([f, { before, text }]) => unifiedDiff(projectRelative(root, f), before, text))
          .join("")
      : undefined;
    const limitReached = untried.length > 0;

    const applied = (fixer?.applied ?? []).map((a) => a.fix);
    const rolledBack = fixer?.rolledBack ?? [];
    if (options.json) {
      printJson({
        schemaVersion: JSON_SCHEMA_VERSION,
        command: "fix",
        project: options.project,
        ok: document.ok,
        dryRun: options.dryRun,
        rounds,
        limitReached,
        summary: { applied: applied.length, ...document.summary },
        applied,
        rolledBack,
        untried,
        changedFiles: changed.map(([f]) => projectRelative(root, f)),
        ...(diff === undefined ? {} : { diff }),
        remaining: document.diagnostics,
      });
      return document.ok ? 0 : 1;
    }

    if (diff) writeStdout(diff);
    const verb = options.dryRun ? "Would apply" : "Applied";
    for (const a of applied) {
      console.error(`${verb}: ${a.file ?? ""}:${a.line ?? ""} ${a.code ?? ""} ${a.description}`);
    }
    for (const a of rolledBack) {
      console.error(
        `Taken back: ${a.file ?? ""}:${a.line ?? ""} ${a.code ?? ""} ${a.description}\n` +
          `  = it would add an error: ${a.reason}`
      );
    }
    if (applied.length === 0 && !limitReached) console.error("Nothing to fix automatically.");
    for (const d of document.diagnostics) console.error(describe(d));
    for (const a of untried) {
      console.error(
        `Still to try: ${a.file ?? ""}:${a.line ?? ""} ${a.code ?? ""} ${a.description}` +
          (a.reason ? `\n  = this fix or another adds an error: ${a.reason}` : "")
      );
    }
    if (limitReached) {
      const count = `${rounds} round${rounds === 1 ? "" : "s"}`;
      console.error(`Stopped after ${count}; raise --max-rounds to continue.`);
    }
    const { errors, warnings } = document.summary;
    console.error(
      `\n🧊 ${applied.length} fix${applied.length === 1 ? "" : "es"} in ${changed.length} ` +
        `file${changed.length === 1 ? "" : "s"}; ${errors} error${errors === 1 ? "" : "s"} and ` +
        `${warnings} warning${warnings === 1 ? "" : "s"} remain.`
    );
    return document.ok ? 0 : 1;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
