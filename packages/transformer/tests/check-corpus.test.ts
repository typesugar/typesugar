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
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = fs.existsSync(cliPath);
const casesDir = path.join(pkgRoot, "tests", "fixtures", "check-corpus", "cases");

const MARKER = /\/\*!TS(\d+)\*\//g;

/** `TS<code>@<line>:<column>` (1-based) for each marker in `text`. */
export function expectedErrors(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(MARKER)) {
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
  extraModules: Record<string, Record<string, string>> = {}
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
        skipLibCheck: true,
        experimentalDecorators: true,
        types: [],
        outDir: "out",
        rootDir: "src",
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

/** `typesugar <command>` in `dir`, with the diagnostic sets (diagnostic-sets.ts) written. */
function cli(
  dir: string,
  command: "check" | "expand",
  ...args: string[]
): {
  status: number | null;
  output: string;
  reported: SetsDiagnostic[];
  expandedFiles: string[];
  suppressedRules: Set<string>;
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
  if (command !== "check") {
    return {
      status: r.status,
      output,
      reported: [],
      expandedFiles: [],
      suppressedRules: new Set(),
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
});

const caseFiles = fs.existsSync(casesDir)
  ? fs.readdirSync(casesDir).filter((f) => f.endsWith(".ts"))
  : [];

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

  // The rules with no case yet (fixtures/check-corpus/README.md). When one
  // gains a case, move it to the other list.
  it("hides an error with every rule but the four with no case yet", () => {
    expect([...run.suppressedRules].sort()).toEqual([
      "ComprehensionBlock",
      "ContractBlock",
      "DerivedCompanionAccess",
      "ExtensionMethodCall",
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
    it(`${f}: reports exactly its marked errors`, () => {
      const expected = expectedErrors(fs.readFileSync(path.join(casesDir, f), "utf-8"));
      expect(errorsIn(run.reported, `src/${f}`), run.output).toEqual(expected);
    });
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

  it("the expansion specialises the call to return the Option's representation", () => {
    const r = cli(dir, "expand", "src/main.ts");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toMatch(
      /export const o: Option<number> = __typesugar___half_Option_\d+__\(4\)/
    );
    expect(r.output).toMatch(/\(n % 2 \? null : n \/ 2\)/);
  });

  // Fails today: check reports TS2322 at `o`. Passes once check reads the
  // expanded program (PEP-060 item 3 W1).
  it.fails("check reports no error on the specialised call", () => {
    const r = cli(dir, "check");
    // The macro package loaded and the call was specialised, so a failure
    // below is F21's TS2322, not a broken fixture.
    if (!r.expandedFiles.includes("src/main.ts")) throw new Error("fixture: nothing expanded");
    expect(errorsIn(r.reported, "src/main.ts"), r.output).toEqual([]);
  });

  it("today's check reports the TS2322 that F21 describes (the reason the case above fails)", () => {
    const r = cli(dir, "check");
    expect(r.expandedFiles).toContain("src/main.ts");
    expect(errorsIn(r.reported, "src/main.ts"), r.output).toEqual(["TS2322@5:14"]);
  });
});
