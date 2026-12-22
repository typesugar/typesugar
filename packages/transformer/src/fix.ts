/**
 * `typesugar fix`: apply the fixes `check --json` marks preferred and safe,
 * check again, and repeat until there is nothing left to apply.
 *
 * Every round runs `check --json` in a process of its own (a check loads
 * macro packages and keeps per-program state) on the texts edited so far,
 * which reach it through {@link OVERLAY_ENV}. Files are written once, at the
 * end, so a run that fails part-way changes nothing.
 */

import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { parseErrorCode } from "./explain.js";
import {
  isAutomatic,
  JSON_SCHEMA_VERSION,
  projectRelative,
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

const DEFAULT_ROUNDS = 10;

/** In the checking process: serve the edited texts. */
export function installOverlay(): void {
  const file = process.env[OVERLAY_ENV];
  if (!file) return;
  const texts = new Map(
    Object.entries(JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, string>)
  );
  const read = ts.sys.readFile.bind(ts.sys);
  ts.sys.readFile = (name, encoding) => texts.get(path.resolve(name)) ?? read(name, encoding);
}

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

/** Apply edits that don't conflict; insertions in one place keep their order. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  const ordered = edits.map((edit, i) => ({ edit, i }));
  ordered.sort((a, b) => a.edit.start - b.edit.start || a.i - b.i);
  let out = "";
  let at = 0;
  for (const { edit } of ordered) {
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
  if ([file, real].some((f) => f.split(path.sep).includes("node_modules"))) return false;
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
  console.error(`${message}\nRun \`typesugar fix --help\` for the options.`);
  process.exit(1);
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
    } else if (name === "--check") options.checkArgs.push(`--check=${value()}`);
    else if (name === "--strict") options.checkArgs.push(args[i]);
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
    return JSON.parse(child.stdout) as JsonDocument;
  } catch {
    throw new Error(`typesugar check did not finish:\n${child.stderr}`);
  }
}

/** Identifies one fix of one place, so that it is never applied twice. */
function fixKey(d: JsonDiagnostic, fix: JsonFix, text: string | undefined): string {
  const line = d.start && text !== undefined ? text.split("\n")[d.start.line - 1] : "";
  return JSON.stringify([d.code, d.file, d.message, line, fix.id, fix.edits.map((e) => e.newText)]);
}

class Fixer {
  readonly files = new Map<string, EditedFile>();
  readonly applied: AppliedFix[] = [];
  private readonly done = new Set<string>();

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
    const opened = { before, text: before, bytes };
    this.files.set(file, opened);
    return opened;
  }

  /** Apply the round's fixes that fit together; returns how many. */
  round(diagnostics: readonly JsonDiagnostic[]): number {
    const accepted = new Map<string, TextEdit[]>();
    const results = new Map<string, string>();
    const taken: string[] = [];
    for (const d of diagnostics) {
      if (this.codes.size > 0 && !(d.code && this.codes.has(d.code))) continue;
      const fix = d.fixes.find(isAutomatic);
      if (!fix || fix.edits.length === 0) continue;
      const own = d.file === null ? undefined : this.files.get(path.resolve(this.root, d.file));
      const key = fixKey(d, fix, own?.text);
      if (this.done.has(key)) continue;
      const proposal = this.propose(fix, accepted);
      if (!proposal) continue;
      for (const [file, { edits, text }] of proposal) {
        accepted.set(file, edits);
        results.set(file, text);
      }
      taken.push(key);
      this.applied.push({
        code: d.code,
        file: d.file,
        line: d.start?.line ?? null,
        id: fix.id,
        description: fix.description,
      });
    }
    for (const [file, text] of results) this.files.get(file)!.text = text;
    for (const key of taken) this.done.add(key);
    return taken.length;
  }

  /** The files with all of `fix`'s edits added to the accepted ones, or undefined. */
  private propose(fix: JsonFix, accepted: ReadonlyMap<string, TextEdit[]>) {
    const next = new Map<string, { edits: TextEdit[]; text: string }>();
    for (const e of fix.edits) {
      const file = path.resolve(this.root, e.file);
      const target = this.open(file);
      if (!target) return undefined;
      const edit = { start: e.start.offset, end: e.end.offset, newText: e.newText };
      if (edit.start < 0 || edit.end < edit.start || edit.end > target.text.length)
        return undefined;
      const edits = next.get(file)?.edits ?? [...(accepted.get(file) ?? [])];
      // Several errors can have one fix (each use of a name not imported).
      if (!edits.some((o) => isSame(o, edit))) {
        if (edits.some((o) => editsConflict(o, edit))) return undefined;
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

  /** Write every changed file, or none when one was edited meanwhile. */
  write(): void {
    const changed = this.changed();
    for (const [file, { bytes }] of changed) {
      if (!fs.readFileSync(file).equals(bytes)) {
        throw new Error(
          `${projectRelative(this.root, file)} changed while typesugar fix was running; nothing was written.`
        );
      }
    }
    for (const [file, { bytes, text }] of changed) {
      const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "\uFEFF" : "";
      fs.writeFileSync(file, bom + text, "utf-8");
    }
  }
}

function describe(d: JsonDiagnostic): string {
  const at = d.start ? `(${d.start.line},${d.start.column})` : "";
  const lines = [`${d.file ?? ""}${at}: ${d.severity} ${d.code ?? ""}: ${d.message}`];
  if (d.help) lines.push(`  = help: ${d.help}`);
  for (const f of d.fixes) lines.push(`  = fix to review: ${f.description}`);
  return lines.join("\n");
}

/** Returns the exit code. */
export function runFix(args: readonly string[]): number {
  const options = parseFixArgs(args);
  const root = path.dirname(path.resolve(options.project));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-fix-"));
  try {
    let document = check(options, new Map(), tmp);
    let rounds = 0;
    let fixer: Fixer | undefined;
    let pending = false;
    // No files checked: the project itself could not be read.
    if (document.summary.files > 0) {
      const listed = new Set(readTsConfig(options.project).fileNames.map((f) => path.resolve(f)));
      fixer = new Fixer(root, listed, options.codes);
      while (rounds < options.maxRounds) {
        const count = fixer.round([...document.diagnostics, ...(document.suppressed ?? [])]);
        pending = count > 0;
        if (!pending) break;
        rounds++;
        document = check(options, fixer.files, tmp);
      }
    }
    const changed = fixer?.changed() ?? [];
    if (!options.dryRun) fixer?.write();
    const diff = options.dryRun
      ? changed
          .map(([f, { before, text }]) => unifiedDiff(projectRelative(root, f), before, text))
          .join("")
      : undefined;
    const limitReached = pending && rounds === options.maxRounds;

    const applied = fixer?.applied ?? [];
    if (options.json) {
      writeStdout(
        JSON.stringify(
          {
            schemaVersion: JSON_SCHEMA_VERSION,
            command: "fix",
            project: options.project,
            ok: document.ok,
            dryRun: options.dryRun,
            rounds,
            limitReached,
            summary: { applied: applied.length, ...document.summary },
            applied,
            changedFiles: changed.map(([f]) => projectRelative(root, f)),
            ...(diff === undefined ? {} : { diff }),
            remaining: document.diagnostics,
          },
          null,
          2
        ) + "\n"
      );
      return document.ok ? 0 : 1;
    }

    if (diff) writeStdout(diff);
    const verb = options.dryRun ? "Would apply" : "Applied";
    for (const a of applied) {
      console.error(`${verb}: ${a.file ?? ""}:${a.line ?? ""} ${a.code ?? ""} ${a.description}`);
    }
    if (applied.length === 0) console.error("Nothing to fix automatically.");
    for (const d of document.diagnostics) console.error(describe(d));
    if (limitReached) {
      console.error(`Stopped after ${rounds} rounds; run typesugar fix again to continue.`);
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
