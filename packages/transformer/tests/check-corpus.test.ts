/**
 * PEP-060 item 3 W0: the check corpus. Each file in `fixtures/check-corpus/cases/` is
 * source as a user writes it, with the errors `typesugar check` must report
 * marked in place: `/*!TS2322*\/` immediately before the token the error
 * starts at. A file reports exactly its marked errors (code, line and column
 * as written) and nothing else. A file whose first lines say
 * `@corpus host-dependent: <reason>` gives different results in another host
 * (the editor, the playground); W5's parity test skips it there.
 *
 * The cases come from today's suppression and agreement suites. Here they
 * run on today's check model; from W1 the same corpus runs on the
 * expanded-program check, and every marked error is the floor it must meet.
 * See fixtures/check-corpus/README.md.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { spawn, spawnSync } from "child_process";
import { fileURLToPath } from "url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = fs.existsSync(cliPath);
const casesDir = path.join(pkgRoot, "tests", "fixtures", "check-corpus", "cases");

const MARKER = /\/\*!TS(\d+)(?:@(source|expanded))?\*\//g;

/** The two check models: today's source check, and `--check=expanded` (W1). */
type Model = "source" | "expanded";

/**
 * `TS<code>@<line>:<column>` (1-based) for each marker in `text` that applies
 * to `model`: `/*!TS2322*\/` to both, `/*!TS2693@source*\/` to one only.
 */
export function expectedErrors(text: string, model: Model = "source"): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(MARKER)) {
    if (m[2] !== undefined && m[2] !== model) continue;
    const at = m.index! + m[0].length;
    const before = text.slice(0, at);
    const line = before.split("\n").length;
    const column = at - before.lastIndexOf("\n");
    out.push(`TS${m[1]}@${line}:${column}`);
  }
  return out.sort();
}

interface SetsDiagnostic {
  file?: string;
  line?: number;
  column?: number;
  code: number;
  category: string;
  message: string;
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

/**
 * A project in a temp directory: `files` under it, a node_modules whose
 * entries link to the repo's (plus `extraModules`, real directories), and a
 * tsconfig over `src`.
 */
function makeProject(
  files: Record<string, string>,
  extraModules: Record<string, Record<string, string>> = {},
  extraOptions: Record<string, unknown> = {}
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-corpus-"));
  dirs.push(dir);
  const nm = path.join(dir, "node_modules");
  if (Object.keys(extraModules).length === 0) {
    fs.symlinkSync(path.join(repoRoot, "node_modules"), nm, "dir");
  } else {
    fs.mkdirSync(nm);
    for (const entry of fs.readdirSync(path.join(repoRoot, "node_modules"))) {
      fs.symlinkSync(path.join(repoRoot, "node_modules", entry), path.join(nm, entry));
    }
    for (const [name, moduleFiles] of Object.entries(extraModules)) {
      for (const [rel, content] of Object.entries(moduleFiles)) {
        const p = path.join(nm, name, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content);
      }
    }
  }
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        noUnusedLocals: true,
        skipLibCheck: true,
        experimentalDecorators: true,
        types: [],
        outDir: "out",
        rootDir: "src",
        ...extraOptions,
      },
      include: ["src"],
    })
  );
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  if (!files["package.json"]) {
    fs.writeFileSync(path.join(dir, "package.json"), `{"type":"module","private":true}`);
  }
  return dir;
}

/** `typesugar watch` in `dir` until its first cycle's summary; its output. */
function watchOnce(dir: string, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, "watch", ...args], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`watch printed no summary:\n${output}`));
    }, 120_000);
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      if (/Watching for file changes\./.test(output)) {
        clearTimeout(timer);
        child.kill();
        resolve(output);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
  });
}

/** The files of a module `makeProject` installed in `dir`. */
function readModule(dir: string, name: string): Record<string, string> {
  const root = path.join(dir, "node_modules", name);
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(root)) out[f] = fs.readFileSync(path.join(root, f), "utf-8");
  return out;
}

/** `typesugar <command>` in `dir`, with the diagnostic sets (diagnostic-sets.ts) written. */
function cli(
  dir: string,
  command: "check" | "build" | "expand",
  ...args: string[]
): {
  status: number | null;
  output: string;
  reported: SetsDiagnostic[];
  expandedFiles: string[];
  suppressedRules: Set<string>;
  rulesRegistered: number;
  generated: SetsDiagnostic[];
  dropped: Array<SetsDiagnostic & { reason: string }>;
  unaccounted: SetsDiagnostic[];
} {
  const setsFile = path.join(dir, "sets.json");
  // Never read an earlier run's sets.
  fs.rmSync(setsFile, { force: true });
  const r = spawnSync(process.execPath, [cliPath, command, ...args], {
    cwd: dir,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
    env: { ...process.env, TYPESUGAR_DIAGNOSTIC_SETS: setsFile },
  });
  const output = (r.stdout ?? "") + (r.stderr ?? "");
  if (command === "expand") {
    return {
      status: r.status,
      output,
      reported: [],
      expandedFiles: [],
      suppressedRules: new Set(),
      rulesRegistered: 0,
      generated: [],
      dropped: [],
      unaccounted: [],
    };
  }
  if (!fs.existsSync(setsFile)) throw new Error(`no diagnostic sets written:\n${output}`);
  const sets = JSON.parse(fs.readFileSync(setsFile, "utf-8"));
  return {
    status: r.status,
    output,
    reported: sets.reported as SetsDiagnostic[],
    expandedFiles: sets.expandedFiles as string[],
    suppressedRules: new Set((sets.aSuppressed as Array<{ rule: string }>).map((d) => d.rule)),
    rulesRegistered: sets.rulesRegistered ?? 0,
    generated: sets.expandedGenerated ?? [],
    dropped: sets.expandedDropped ?? [],
    unaccounted: sets.expandedUnaccounted ?? [],
  };
}

const errorsIn = (reported: SetsDiagnostic[], file: string): string[] =>
  reported
    .filter((d) => d.category === "error" && d.file === file)
    .map((d) => `TS${d.code}@${d.line}:${d.column}`)
    .sort();

describe("check corpus markers", () => {
  it("a marker gives the code and the 1-based line and column of the token after it", () => {
    expect(expectedErrors("const x = 1;\nexport const /*!TS2322*/y: string = x;\n")).toEqual([
      "TS2322@2:25",
    ]);
  });

  it("a marker for one model applies to that model only", () => {
    const text = "export const /*!TS2322@source*/a = 1, /*!TS2339@expanded*/b = 2;\n";
    expect(expectedErrors(text, "source")).toEqual(["TS2322@1:32"]);
    expect(expectedErrors(text, "expanded")).toEqual(["TS2339@1:59"]);
  });
});

const caseFiles = fs.existsSync(casesDir)
  ? fs.readdirSync(casesDir).filter((f) => f.endsWith(".ts"))
  : [];

/**
 * The cases today's check model fails, each with why; they run as `it.fails`.
 */
const SOURCE_KNOWN_FAILURES: Record<string, string> = {
  "match-switch.ts":
    "known macro bug: `match: switch` output declares pattern bindings its guards don't read (TS6198, TS6133)",
  "opaque-erasures.ts":
    "an imported @adt null variant has no value until its macro runs, so A reports TS2693 at each use (and TS6133 on the import)",
  "opaque-operator-values.ts":
    "A types `a * b` as `number`, so `Box(a * b)` is a `Box<number>` (TS2322, TS2345)",
  "opaque-imported.ts": "the same, for operator results that another file exports (TS2322)",
  "opaque-literals.ts":
    'A widens a literal inside `match`\'s arguments, so `Box("low")` is a `Box<string>` (TS2322)',
};

describe.skipIf(!hasBuild)("check corpus: today's check model", () => {
  let run: ReturnType<typeof cli>;
  beforeAll(() => {
    const files: Record<string, string> = {};
    for (const f of caseFiles) files[`src/${f}`] = fs.readFileSync(path.join(casesDir, f), "utf-8");
    run = cli(makeProject(files), "check");
  }, 180_000);

  it("the corpus has cases", () => {
    expect(caseFiles.length).toBeGreaterThan(5);
  });

  // Every rule has a case that needs it (fixtures/check-corpus/README.md),
  // so the expanded check is measured against everything the rules hide. Not
  // DerivedDeclarationReference: the files that need it are checked with what
  // the derives make in the program, where there is nothing to hide.
  it("hides an error with every rule", () => {
    expect([...run.suppressedRules].sort()).toEqual([
      "ComprehensionBlock",
      "ContractBlock",
      "ExtensionImport",
      "ExtensionMethodCall",
      "JSDocDeriveImport",
      "LabelImport",
      "MacroCallChain",
      "MatchSwitch",
      "OperatorOverload",
      "RewrittenOperatorResult",
      "TypeRewriteAssignment",
    ]);
  });

  it("every reported error is in a corpus file (none global)", () => {
    const stray = run.reported.filter(
      (d) => d.category === "error" && !caseFiles.some((f) => d.file === `src/${f}`)
    );
    expect(stray, run.output).toEqual([]);
  });

  for (const f of caseFiles) {
    const known = SOURCE_KNOWN_FAILURES[f];
    (known ? it.fails : it)(
      `${f}: reports exactly its marked errors${known ? ` (fails: ${known})` : ""}`,
      () => {
        const expected = expectedErrors(fs.readFileSync(path.join(casesDir, f), "utf-8"));
        expect(errorsIn(run.reported, `src/${f}`), run.output).toEqual(expected);
      }
    );
  }
});

/**
 * The cases the expanded-program check does not pass yet, each with why. A
 * case listed here runs as `it.fails`, so it turns red the day it passes.
 * - Known macro bugs (W0): errors B reports in code that is correct as
 *   written, fixed in their macros on the macro-fixes branch.
 */
const EXPANDED_KNOWN_FAILURES: Record<string, string> = {
  "match-switch.ts":
    "known macro bug: `match: switch` output lacks an ending return (TS2366) and declares bindings its guards don't read (TS6198, TS6133)",
};

describe.skipIf(!hasBuild)("check corpus: the expanded-program check (--check=expanded)", () => {
  let run: ReturnType<typeof cli>;
  let dir: string;
  beforeAll(() => {
    const files: Record<string, string> = {};
    for (const f of caseFiles) files[`src/${f}`] = fs.readFileSync(path.join(casesDir, f), "utf-8");
    dir = makeProject(files);
    run = cli(dir, "check", "--check=expanded");
  }, 180_000);

  it("no suppression rule is registered, so none hides anything", () => {
    expect(run.rulesRegistered).toBe(0);
    expect([...run.suppressedRules]).toEqual([]);
  });

  it("every reported error is in a corpus file (none global)", () => {
    const stray = run.reported.filter(
      (d) => d.category === "error" && !caseFiles.some((f) => d.file === `src/${f}`)
    );
    expect(stray, run.output).toEqual([]);
  });

  it("every B diagnostic is reported or dropped with its reason", () => {
    expect(run.unaccounted, run.output).toEqual([]);
    for (const d of run.dropped) expect(d.reason, JSON.stringify(d)).toBeTruthy();
  });

  // TypeScript skips A's emit under noEmitOnError when A has errors (it
  // always has some only the expansion resolves), the macros with it; and
  // under noEmit, watch's builder emits nothing to expand.
  describe("with noEmitOnError and noEmit", () => {
    const sources = () => ({
      "src/extension-methods.ts": fs.readFileSync(
        path.join(casesDir, "extension-methods.ts"),
        "utf-8"
      ),
      "src/logger.ts": fs.readFileSync(path.join(casesDir, "logger.ts"), "utf-8"),
    });
    const errors = (r: ReturnType<typeof cli>) =>
      r.reported
        .filter((d) => d.category === "error")
        .map((d) => `${d.file}:TS${d.code}@${d.line}:${d.column}`);

    it("build reports what check reports and writes nothing while there are errors", () => {
      const d = makeProject(sources(), {}, { noEmitOnError: true });
      const check = cli(d, "check", "--check=expanded");
      const build = cli(d, "build", "--check=expanded");
      expect(errors(check), check.output).toEqual(["src/extension-methods.ts:TS2339@11:29"]);
      expect(errors(build), build.output).toEqual(errors(check));
      expect(fs.existsSync(path.join(d, "out")), "no JS written").toBe(false);
    }, 180_000);

    it("build writes the JS once the errors are fixed", () => {
      const files = sources();
      files["src/extension-methods.ts"] = files["src/extension-methods.ts"].replace(
        "user./*!TS2339*/identity()",
        "user.info()"
      );
      const d = makeProject(files, {}, { noEmitOnError: true });
      const build = cli(d, "build", "--check=expanded");
      expect(errors(build), build.output).toEqual([]);
      expect(fs.readFileSync(path.join(d, "out", "extension-methods.js"), "utf-8")).toMatch(
        /log\.info\(user\)/
      );
    }, 180_000);

    it("build under a tsconfig with noEmit reports what check reports, in both models", () => {
      const d = makeProject(sources(), {}, { noEmit: true });
      for (const mode of [[], ["--check=expanded"]]) {
        const check = cli(d, "check", ...mode);
        const build = cli(d, "build", ...mode);
        expect(errors(check), check.output).toEqual(["src/extension-methods.ts:TS2339@11:29"]);
        expect(errors(build), build.output).toEqual(errors(check));
        expect(build.status).not.toBe(0);
      }
    }, 180_000);

    it("watch reports what check reports under noEmit", async () => {
      const d = makeProject(sources(), {}, { noEmit: true });
      const output = await watchOnce(d, "--check=expanded");
      expect(output).toMatch(/extension-methods\.ts\(11,29\): error TS2339/);
      expect(output).not.toMatch(/TS2551|TS6133/);
      expect(output).toMatch(/Found 1 error\. Watching for file changes\./);
    }, 180_000);
  });

  // TypeScript's watch re-emits a file only when a declaration it uses changed.
  it("watch emits the users of a constructor or a constant again when its body changes", async () => {
    const types = (body: string, five: number) => `import "typesugar";
/** @opaque number */
export interface Num { readonly value: number }
export function Num(n: number): Num { ${body} }
export const Five = ${five} as unknown as Num;
`;
    const erased = "return n as unknown as Num;";
    const d = makeProject({
      "src/types.ts": types(erased, 5),
      "src/barrel.ts": `export * from "./types.js";\n`,
      "src/use.ts": `import { Num, Five } from "./barrel.js";\nexport const r = [Num(500).value, Five.value];\n`,
    });
    const child = spawn(process.execPath, [cliPath, "watch"], { cwd: d, stdio: "pipe" });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const emits = async (values: string) => {
      const file = path.join(d, "out", "use.js");
      for (let i = 0; i < 300; i++) {
        if (fs.existsSync(file) && fs.readFileSync(file, "utf-8").includes(values)) return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      const js = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "nothing";
      throw new Error(`expected ${values} in:\n${js}\n${output}`);
    };
    const save = (text: string) => fs.writeFileSync(path.join(d, "src", "types.ts"), text);
    try {
      await emits("r = [500, 5]");
      save(types(`if (n > 100) throw new RangeError(); ${erased}`, 5));
      await emits("r = [Num(500), 5]");
      save(types(erased, 6));
      await emits("r = [500, 6]");
    } finally {
      child.kill();
    }
  }, 240_000);

  it("reports the methods of a library's type that no import specifier reaches", () => {
    const d = makeProject(
      {
        "src/main.ts": `import "typesugar";
import { Num } from "deep";
export const total = (a: Num, b: Num) => a.plus(b).value;
export const four = Num(4).value;
`,
      },
      {
        deep: {
          "package.json": JSON.stringify({
            name: "deep",
            type: "module",
            exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
          }),
          "index.d.ts": `export { Num } from "./num.js";\n`,
          "index.js": `export { Num } from "./num.js";\n`,
          "num.d.ts": `/** @opaque number */
export interface Num { readonly value: number; plus(o: Num): Num }
/** @opaque-identity */
export declare function Num(n: number): Num;
export declare function plus(a: Num, b: Num): Num;
`,
          "num.js": `export const Num = (n) => n, plus = (a, b) => a + b;\n`,
        },
      }
    );
    const r = cli(d, "build", "--check=expanded");
    expect(errorsIn(r.reported, "src/main.ts"), r.output).toEqual(["TS9228@3:44"]);
    // Its `value` needs no import, so it is erased all the same.
    expect(cli(d, "expand", "src/main.ts").output).toContain("four = Num(4);");
  }, 180_000);

  it("reports Option's methods where no subpath of @typesugar/fp resolves", () => {
    const d = makeProject(
      {
        "src/main.ts": `import "typesugar";
import { Some } from "@typesugar/fp";
export const a = Some(3).map((x) => x + 1);
`,
      },
      {},
      { moduleResolution: "Node10", ignoreDeprecations: "5.0" }
    );
    const r = cli(d, "check", "--check=expanded");
    expect(errorsIn(r.reported, "src/main.ts"), r.output).toEqual(["TS9228@3:26"]);
  }, 120_000);

  it("build --check=expanded reports what check --check=expanded reports", () => {
    const build = cli(dir, "build", "--check=expanded");
    const key = (d: SetsDiagnostic) => `${d.file}:TS${d.code}@${d.line}:${d.column}`;
    const errors = (r: ReturnType<typeof cli>) =>
      r.reported
        .filter((d) => d.category === "error")
        .map(key)
        .sort();
    expect(errors(build), build.output).toEqual(errors(run));
    expect(build.status).not.toBe(0);
  }, 180_000);

  // TS 7 readiness (W2): the expanded text is ordinary TypeScript, so a plain
  // `tsc --noEmit` over it gives what B's check gives before the policies
  // map or drop anything. Nothing in it depends on a view the checker is
  // served (W1's runtime view of @opaque types needed one).
  it("plain tsc over build --emit-expanded gives B's raw diagnostics", () => {
    const build = cli(dir, "build", "--check=expanded", "--emit-expanded", ".expanded");
    expect(build.status, build.output).not.toBe(0);
    const sets = JSON.parse(fs.readFileSync(path.join(dir, "sets.json"), "utf-8"));
    const key = (file: string, code: number, message: string) =>
      `${path.basename(file)}:TS${code}:${message.split("\n")[0]}`;
    const bRaw = (sets.bRaw as Array<SetsDiagnostic & { message: string }>)
      .filter((d) => d.category === "error")
      .map((d) => key(d.file ?? "", d.code, d.message))
      .sort();

    const expandedDir = path.join(dir, ".expanded", "src");
    const config = JSON.parse(fs.readFileSync(path.join(dir, "tsconfig.json"), "utf-8"));
    const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, dir);
    const program = ts.createProgram(
      fs.readdirSync(expandedDir).map((f) => path.join(expandedDir, f)),
      { ...options, noEmit: true, rootDir: undefined, outDir: undefined }
    );
    const plain = ts
      .getPreEmitDiagnostics(program)
      .filter((d) => d.category === ts.DiagnosticCategory.Error)
      .map((d) =>
        key(d.file?.fileName ?? "", d.code, ts.flattenDiagnosticMessageText(d.messageText, "\n"))
      )
      .sort();
    expect(plain.length).toBeGreaterThan(0);
    expect(plain).toEqual(bRaw);
  }, 180_000);

  for (const f of caseFiles) {
    const known = EXPANDED_KNOWN_FAILURES[f];
    (known ? it.fails : it)(
      `${f}: reports exactly its marked errors${known ? ` (fails: ${known})` : ""}`,
      () => {
        const text = fs.readFileSync(path.join(casesDir, f), "utf-8");
        expect(errorsIn(run.reported, `src/${f}`), run.output).toEqual(
          expectedErrors(text, "expanded")
        );
      }
    );
  }
});

/** What such a file reports besides: a call that a macro left, where the macro says so as well. */
const LEFT_AS_METHOD: Record<string, string[]> = { "typeclass-methods.ts": ["TS2339@19:68"] };

/**
 * Today's check takes the errors of a file that uses a value which a derive makes from a program
 * that has the value (transformer-core's derived-check.ts). With such a use added to it, a case
 * reports what it does without: none gets lost, none is added, and each is still at its place.
 */
describe.skipIf(!hasBuild)("check corpus: with a use of a derived companion in each file", () => {
  let run: ReturnType<typeof cli>;
  beforeAll(() => {
    const files: Record<string, string> = {
      "src/used.ts": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Used { x: number }
`,
    };
    for (const f of caseFiles) {
      files[`src/${f}`] = `${fs.readFileSync(path.join(casesDir, f), "utf-8")}
import { Used } from "./used.js";
export const isUsed = Used.Eq.equals({ x: 1 }, { x: 1 });
`;
    }
    run = cli(makeProject(files), "check");
  }, 180_000);

  it("every reported error is in a corpus file (none global)", () => {
    const stray = run.reported.filter(
      (d) => d.category === "error" && !caseFiles.some((f) => d.file === `src/${f}`)
    );
    expect(stray, run.output).toEqual([]);
  });

  for (const f of caseFiles) {
    const known = SOURCE_KNOWN_FAILURES[f];
    (known ? it.fails : it)(
      `${f}: reports exactly its marked errors${known ? ` (fails: ${known})` : ""}`,
      () => {
        const text = fs.readFileSync(path.join(casesDir, f), "utf-8");
        const errors = [...expectedErrors(text, "source"), ...(LEFT_AS_METHOD[f] ?? [])];
        expect(errorsIn(run.reported, `src/${f}`), run.output).toEqual(errors.sort());
      }
    );
  }
});

/**
 * neverthrow case study F21. Return-type specialisation rewrites
 * `const o: Option<number> = half(4)` (`half` returns a class-based Result,
 * registered with `registerResultSource`) to a specialised copy returning
 * `number | null`, and the build is right; but today's check types the
 * source as written, where a class Result isn't an `Option`, and reports
 * TS2322. Checking the expanded program fixes it (PEP-060 item 3 W1). The
 * Result here is neverthrow's shape without the dependency; re-point it when
 * PEP-062 Wave 4 replaces `registerResultSource` with `ApplicativeError`
 * instances.
 */
describe.skipIf(!hasBuild)("check corpus: neverthrow F21 (class-based Result)", () => {
  const RESULT_JS = `export class Ok { constructor(value) { this.value = value; } isOk() { return true; } }
export class Err { constructor(error) { this.error = error; } isOk() { return false; } }
export const ok = (value) => new Ok(value);
export const err = (error) => new Err(error);
`;
  const RESULT_DTS = `export declare class Ok<T, E> { readonly value: T; constructor(value: T); isOk(): this is Ok<T, E>; }
export declare class Err<T, E> { readonly error: E; constructor(error: E); isOk(): this is Ok<T, E>; }
export type Result<T, E> = Ok<T, E> | Err<T, E>;
export declare function ok<T, E = never>(value: T): Ok<T, E>;
export declare function err<T = never, E = unknown>(error: E): Err<T, E>;
`;
  const MACROS_CJS = `"use strict";
const { registerResultSource } = require("@typesugar/macros");
registerResultSource({
  name: "class Result",
  type: { module: "class-result", name: "Result" },
  ok: [{ module: "class-result", name: "ok" }],
  err: [{ module: "class-result", name: "err" }],
});
`;
  const MAIN = `import { type Option } from "@typesugar/fp";
import { type Result, err, ok } from "class-result";

const half = (n: number): Result<number, string> => (n % 2 ? err("odd") : ok(n / 2));
export const o: Option<number> = half(4);
`;
  let dir: string;
  beforeAll(() => {
    dir = makeProject(
      {
        "src/main.ts": MAIN,
        "package.json": JSON.stringify({
          type: "module",
          private: true,
          dependencies: { "class-result": "*" },
        }),
        ".typesugarrc.json": JSON.stringify({
          security: { allowedMacroPackages: ["class-result"] },
        }),
      },
      {
        "class-result": {
          "package.json": JSON.stringify({
            name: "class-result",
            version: "1.0.0",
            type: "module",
            main: "index.js",
            types: "index.d.ts",
            typesugar: { macros: "./macros.cjs" },
            peerDependencies: { "@typesugar/macros": "*" },
          }),
          "index.js": RESULT_JS,
          "index.d.ts": RESULT_DTS,
          "macros.cjs": MACROS_CJS,
        },
      }
    );
  }, 60_000);

  // The checked text's copy still returns `None` and `Some(n / 2)`.
  it("the expansion specialises the call to return the Option's representation", () => {
    const r = cli(dir, "expand", "src/main.ts");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toMatch(
      /export const o: Option<number> = __typesugar___half_Option_\d+__\(4\);/
    );
    expect(r.output).toMatch(/\(n % 2 \? null : n \/ 2\)/);
  });

  // The expanded-program check (W1) types the specialised call, which
  // returns the Option's representation: no error, and no rule registered.
  it("check --check=expanded reports no error on the specialised call", () => {
    const r = cli(dir, "check", "--check=expanded");
    if (!r.expandedFiles.includes("src/main.ts")) throw new Error("fixture: nothing expanded");
    expect(r.rulesRegistered).toBe(0);
    expect(errorsIn(r.reported, "src/main.ts"), r.output).toEqual([]);
    expect(r.status, r.output).toBe(0);
  });

  // Fails with today's default check: it reports TS2322 at `o`. Passes when
  // the expanded check becomes the default (PEP-060 item 3 W6).
  it.fails("check reports no error on the specialised call", () => {
    const r = cli(dir, "check");
    // The macro package loaded and the call was specialised, so a failure
    // below is F21's TS2322, not a broken fixture.
    if (!r.expandedFiles.includes("src/main.ts")) throw new Error("fixture: nothing expanded");
    expect(errorsIn(r.reported, "src/main.ts"), r.output).toEqual([]);
  });

  // An error that is only in the specialised copy is reported at the call
  // the copy was made for, not in the copy (Q2 (a)).
  it("an error in the specialised copy is reported at the call", () => {
    const copyDir = makeProject(
      {
        "src/main.ts": `import { type Option } from "@typesugar/fp";
import { type Result, err, ok } from "class-result";

const half = (n: number): Result<number, string> => {
  const r = ok(n / 2);
  if (r.value > 10) return err("big");
  return n % 2 ? err("odd") : r;
};
export const o: Option<number> = half(4);
`,
        "package.json": fs.readFileSync(path.join(dir, "package.json"), "utf-8"),
        ".typesugarrc.json": fs.readFileSync(path.join(dir, ".typesugarrc.json"), "utf-8"),
      },
      { "class-result": readModule(dir, "class-result") }
    );
    // The copy binds `r` to the Option's representation (a number) but
    // keeps `r.value`: a specialiser bug (PEP-060 item 3, known macro bugs).
    expect(cli(copyDir, "expand", "src/main.ts").output).toMatch(/const r = n \/ 2;[^]*r\.value/);
    const r = cli(copyDir, "check", "--check=expanded");
    // Line 9, column 34: `half(4)`.
    expect(errorsIn(r.reported, "src/main.ts"), r.output).toEqual(["TS2339@9:34"]);
    expect(r.generated.map((d) => `TS${d.code}@${d.line}:${d.column}`)).toEqual(["TS2339@9:34"]);
  });

  // The checked text's copies import `Some` and `None` under names of their
  // own: none the file has, and one for each module that exports a `Some`.
  it("two copies, for types of two modules that both export Some", () => {
    const twoDir = makeProject(
      {
        "src/main.ts": `import { type Option } from "@typesugar/fp";
import { type Maybe } from "maybe";
import { type Result, err, ok } from "class-result";

const __Some_checked = 1, __None_checked = 2;
const half = (n: number): Result<number, string> => (n % 2 ? err("odd") : ok(n / 2));
const name = (n: number): Result<string, string> => (n % 2 ? err("odd") : ok("even"));
export const o: Option<number> = half(4);
export const m: Maybe<string> = name(4);
export const wrong: Maybe<number> = name(4);
export const sum = __Some_checked + __None_checked;
`,
        "package.json": fs.readFileSync(path.join(dir, "package.json"), "utf-8"),
        ".typesugarrc.json": fs.readFileSync(path.join(dir, ".typesugarrc.json"), "utf-8"),
      },
      {
        "class-result": {
          ...readModule(dir, "class-result"),
          "macros.cjs": `${MACROS_CJS}
require("@typesugar/macros").registerResultAlgebra({
  name: "Maybe",
  targetTypes: [{ module: "maybe", name: "Maybe" }],
  rewriteOk: (ctx, value) => value,
  rewriteErr: (ctx) => ctx.factory.createIdentifier("undefined"),
  preservesError: false,
});
`,
        },
        maybe: {
          "package.json": JSON.stringify({ name: "maybe", type: "module", types: "index.d.ts" }),
          "index.d.ts": `/** @opaque A | undefined */
export interface Maybe<A> { readonly value: A | undefined }
/** @opaque-identity */
export declare function Some<A>(a: A): Maybe<A>;
export declare const None: Maybe<never>;
`,
        },
      }
    );
    const expanded = cli(twoDir, "expand", "src/main.ts").output;
    expect(expanded).toMatch(/\(n % 2 \? null : n \/ 2\)/);
    expect(expanded).toMatch(/\(n % 2 \? undefined : "even"\)/);
    const r = cli(twoDir, "check", "--check=expanded");
    expect(errorsIn(r.reported, "src/main.ts"), r.output).toEqual(["TS2322@10:14"]);
  });

  it("today's check reports the TS2322 that F21 describes (the reason the case above fails)", () => {
    const r = cli(dir, "check");
    expect(r.expandedFiles).toContain("src/main.ts");
    expect(errorsIn(r.reported, "src/main.ts"), r.output).toEqual(["TS2322@5:14"]);
  });
});
