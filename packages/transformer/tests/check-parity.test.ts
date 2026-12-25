/**
 * Where `typesugar check` and `typesugar check --check=expanded` disagree.
 *
 * The default check types the source and hides the errors macro expansion
 * would remove; the expanded check types the expanded program, so it is the
 * reference for what a real error is. `fixtures/check-parity/` is checked once
 * by each, as one project. Every difference is accepted in the source, by a
 * marker right before the token the error starts at:
 *
 * - `/*!TS2322@expanded*\/`: only the expanded check reports it, so the default
 *   check misses a real error.
 * - `/*!TS2322@source*\/`: only the default check reports it, so it rejects a
 *   valid program (or reports the mistake under another code).
 * - `/*!TS2322*\/`: both report it.
 *
 * A fix to either check fails the case until its marker goes; a new
 * difference fails it until it is fixed or marked. The check corpus
 * (check-corpus.test.ts) states what must be reported; this file lists what is
 * known to be wrong.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const casesDir = path.join(pkgRoot, "tests", "fixtures", "check-parity");
const caseFiles = fs.readdirSync(casesDir).filter((f) => f.endsWith(".ts"));

type Model = "source" | "expanded";
const MARKER = /\/\*!TS(\d+)(?:@(source|expanded))?\*\//g;

/** Markers in a row are about the one token after them. */
const REST_OF_ROW = /^(?:\/\*!TS\d+(?:@(?:source|expanded))?\*\/)*/;

/** `TS<code>@<line>:<column>`, 1-based, for each marker that applies to `model`. */
function marked(text: string, model: Model): string[] {
  return [...text.matchAll(MARKER)]
    .filter((m) => m[2] === undefined || m[2] === model)
    .map((m) => {
      const end = m.index + m[0].length;
      const before = text.slice(0, end + REST_OF_ROW.exec(text.slice(end))![0].length);
      return `TS${m[1]}@${before.split("\n").length}:${before.length - before.lastIndexOf("\n")}`;
    })
    .sort();
}

interface Diagnostic {
  file?: string;
  line?: number;
  column?: number;
  code: number;
  category: string;
}

let dir: string;

/** The errors `typesugar check` reports in the project, by file. */
function check(model: Model): Promise<Map<string, string[]>> {
  const setsFile = path.join(dir, `${model}.json`);
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [cliPath, "check", ...(model === "expanded" ? ["--check=expanded"] : [])],
      {
        cwd: dir,
        timeout: 120_000,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, TYPESUGAR_DIAGNOSTIC_SETS: setsFile },
      }
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", reject);
    child.on("close", () => {
      if (!fs.existsSync(setsFile)) {
        reject(new Error(`no diagnostic sets written:\n${output}`));
        return;
      }
      const sets = JSON.parse(fs.readFileSync(setsFile, "utf-8"));
      const byFile = new Map<string, string[]>();
      for (const d of sets.reported as Diagnostic[]) {
        if (d.category !== "error") continue;
        const file = d.file ?? "(no file)";
        byFile.set(file, [...(byFile.get(file) ?? []), `TS${d.code}@${d.line}:${d.column}`].sort());
      }
      resolve(byFile);
    });
  });
}

describe.skipIf(!fs.existsSync(cliPath))("the default check against --check=expanded", () => {
  let reported: Record<Model, Map<string, string[]>>;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-parity-"));
    fs.symlinkSync(path.resolve(pkgRoot, "../../node_modules"), path.join(dir, "node_modules"));
    fs.cpSync(casesDir, path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), `{"type":"module","private":true}`);
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          skipLibCheck: true,
          types: [],
          outDir: "out",
          rootDir: "src",
        },
        include: ["src"],
      })
    );
    const [source, expanded] = await Promise.all([check("source"), check("expanded")]);
    reported = { source, expanded };
  }, 180_000);

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("no error is outside the cases", () => {
    const files = caseFiles.map((f) => `src/${f}`);
    for (const errors of Object.values(reported)) {
      expect([...errors.keys()].filter((f) => !files.includes(f))).toEqual([]);
    }
  });

  for (const f of caseFiles) {
    it(`${f}: the checks differ only where marked`, () => {
      const text = fs.readFileSync(path.join(casesDir, f), "utf-8");
      expect({
        source: reported.source.get(`src/${f}`) ?? [],
        expanded: reported.expanded.get(`src/${f}`) ?? [],
      }).toEqual({ source: marked(text, "source"), expanded: marked(text, "expanded") });
    });
  }
});
