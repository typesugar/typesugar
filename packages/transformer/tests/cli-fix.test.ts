/**
 * `check --json`, `fix` and `explain`, at the process boundary: the built CLI
 * (`dist/cli.js`) on throwaway projects. Each fix is tested as a user meets
 * it: a project with the error, `fix`, a clean `check`, and the program runs.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */
import { afterAll, describe, expect, it } from "vitest";
import Ajv from "ajv";
import { spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import type { JsonDiagnostic, JsonDocument } from "../src/json-output.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = fs.existsSync(cliPath);
const TIMEOUT = 240_000;

const validate = new Ajv({ allErrors: true }).compile(
  JSON.parse(fs.readFileSync(path.join(pkgRoot, "schema", "diagnostics.schema.json"), "utf-8"))
);

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function makeProject(files: Record<string, string>, options: object = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-cli-fix-"));
  dirs.push(dir);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  const compilerOptions = {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    skipLibCheck: true,
    types: ["node"],
    outDir: "out",
    rootDir: "src",
    ...options,
  };
  write(dir, "tsconfig.json", JSON.stringify({ compilerOptions, include: ["src"] }));
  write(dir, "package.json", JSON.stringify({ name: "fixture", private: true, type: "module" }));
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  return dir;
}

function write(dir: string, rel: string, text: string): void {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf-8");

/** Not spawnSync: a blocked worker can't answer vitest, which then reports an error. */
function cli(cwd: string, ...args: string[]) {
  const child = spawn(process.execPath, [cliPath, ...args], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: TIMEOUT,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf-8").on("data", (text: string) => (stdout += text));
  child.stderr.setEncoding("utf-8").on("data", (text: string) => (stderr += text));
  return new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    }
  );
}

/** Run with `--json`; the output must be one document that fits the schema. */
async function cliJson<T = JsonDocument>(cwd: string, ...args: string[]) {
  const r = await cli(cwd, ...args, "--json");
  const document = JSON.parse(r.stdout) as T;
  expect(validate(document) ? [] : validate.errors).toEqual([]);
  return { ...r, document };
}

interface FixDocument extends Omit<JsonDocument, "diagnostics" | "summary"> {
  rounds: number;
  applied: Array<{ code: string; id: string; file: string }>;
  changedFiles: string[];
  diff?: string;
  remaining: JsonDiagnostic[];
  summary: JsonDocument["summary"] & { applied: number };
}

/** `fix`, then a clean check, then the program's output. */
async function fixAndRun(dir: string, main: string, ...args: string[]) {
  const { document, status } = await cliJson<FixDocument>(dir, "fix", ...args);
  expect(document.remaining).toEqual([]);
  expect(status).toBe(0);
  const checked = await cliJson(dir, "check");
  expect(checked.document.diagnostics).toEqual([]);
  const run = await cli(dir, "run", main);
  expect(run.stderr).toBe("");
  return { document, output: run.stdout };
}

/** The text of the lines a diagnostic's span covers, read from the file on disk. */
function spanText(dir: string, d: JsonDiagnostic): string {
  const text = read(dir, d.file!);
  expect(
    text
      .split("\n")
      .slice(0, d.start!.line - 1)
      .join("\n").length + d.start!.column
  ).toBe(d.start!.offset + (d.start!.line === 1 ? 1 : 0));
  return text.slice(d.start!.offset, d.end!.offset);
}

const GUARD = `import "typesugar/required";\n`;

describe.skipIf(!hasBuild)("check --json", () => {
  it(
    "reports macro and TypeScript errors at the source as written",
    async () => {
      const dir = makeProject({
        "src/a.ts":
          `${GUARD}import { summon } from "typesugar";\nimport type { Eq } from "typesugar";\n\n` +
          `// HKT syntax shifts the text the macros see: F<number>\n` +
          `export interface Lift<F> { lift(f: F<number>): F<string> }\n\n` +
          `interface Job { run: () => void }\n` +
          `  const e = summon<Eq<Job>>();\n` +
          `const n: number = "text";\nexport { e, n };\n`,
      });
      const { document, status, stderr } = await cliJson(dir, "check");
      expect(status).toBe(1);
      expect(document).toMatchObject({ schemaVersion: 1, command: "check", ok: false });
      expect(document.summary.errors).toBe(2);
      const missing = document.diagnostics.find((d) => d.code === "TS9001")!;
      expect(missing).toMatchObject({ source: "typesugar", severity: "error", file: "src/a.ts" });
      expect(missing.message).not.toContain("TS9001");
      expect(missing.notes.length).toBeGreaterThan(0);
      expect(missing.explanation).toBeTruthy();
      expect(spanText(dir, missing)).toBe("summon<Eq<Job>>()");
      const plain = document.diagnostics.find((d) => d.code === "TS2322")!;
      expect(plain).toMatchObject({ source: "typescript", category: null, fixes: [] });
      expect(spanText(dir, plain)).toBe("n");
      // People still get the ordinary messages.
      expect(stderr).toContain("TS9001");

      const expanded = (await cliJson(dir, "check", "--check=expanded")).document;
      expect(expanded.diagnostics.map((d) => [d.code, spanText(dir, d)]).sort()).toEqual([
        ["TS2322", "n"],
        ["TS9001", "summon<Eq<Job>>()"],
      ]);
    },
    TIMEOUT
  );

  it(
    "prints a document when the project can't be read, or a flag is wrong",
    async () => {
      const dir = makeProject({ "src/a.ts": "export const a = 1;\n" }, { target: "nope" });
      const bad = await cliJson(dir, "check");
      expect(bad.status).toBe(1);
      expect(bad.document.ok).toBe(false);
      expect(bad.document.diagnostics[0].message).toContain("--target");

      const missing = await cliJson(dir, "check", "-p", "none/tsconfig.json");
      expect(missing.status).toBe(1);
      expect(missing.document.diagnostics).toHaveLength(1);

      const flag = await cliJson(dir, "check", "--check", "sideways");
      expect(flag.status).toBe(1);
      expect(flag.document.diagnostics[0].message).toContain("sideways");
    },
    TIMEOUT
  );

  it(
    "build --json emits, keeps macro output off stdout, and says ok",
    async () => {
      const dir = makeProject({
        "src/a.ts":
          `${GUARD}import { comptime } from "typesugar";\n` +
          `export const a = comptime(() => { console.log("from comptime"); return 41 + 1; });\n`,
      });
      const { document, status } = await cliJson(dir, "build", "--verbose");
      expect(status).toBe(0);
      expect(document).toMatchObject({ command: "build", ok: true, diagnostics: [] });
      expect(read(dir, "out/a.js")).toContain("42");
    },
    TIMEOUT
  );
});

describe.skipIf(!hasBuild)("typesugar fix", () => {
  it(
    "imports what is missing, guards the leaf, activates syntax, and the program runs",
    async () => {
      const dir = makeProject({
        "src/main.ts":
          `import { origin, same } from "./point.js";\n\n` +
          `console.log(same(origin, { x: 0 }), summon<Eq<number>>().equals(1, 2));\n`,
        "src/point.ts":
          `export interface Point { x: number }\n` +
          `export const origin: Point = { x: 0 };\n` +
          `const eqPoint = derived<Eq<Point>>();\n` +
          `export const same = (a: Point, b: Point): boolean => eqPoint.equals(a, b);\n`,
      });
      const { document, output } = await fixAndRun(dir, "src/main.ts");
      expect(output).toBe("true false\n");
      const ids = document.applied.map((a) => `${a.file} ${a.id}`);
      expect(ids).toContain("src/main.ts add-import");
      expect(ids).toContain("src/point.ts add-import");
      // Only the leaf: main.ts loads point.ts, so it is covered by it.
      expect(ids.filter((i) => i.endsWith("add-required-guard"))).toEqual([
        "src/point.ts add-required-guard",
      ]);
      expect(read(dir, "src/point.ts").startsWith(GUARD)).toBe(true);
    },
    TIMEOUT
  );

  it(
    "declares the instances summon derived in place (TS9009)",
    async () => {
      const dir = makeProject({
        "src/main.ts":
          `${GUARD}import { summon, type Eq, type Show } from "typesugar";\n\n` +
          `interface P { x: number }\n\n` +
          `// The instance\nexport const eqP = summon<Eq<P>>();\n\n` +
          `// Uses one\nexport function text(p: P): string {\n  return summon<Show<P>>().show(p);\n}\n` +
          `console.log(eqP.equals({ x: 1 }, { x: 1 }), text({ x: 2 }));\n`,
      });
      const before = (await cliJson(dir, "check")).document;
      expect(before.diagnostics.map((d) => d.code)).toEqual(["TS9009", "TS9009"]);
      const { output } = await fixAndRun(dir, "src/main.ts");
      expect(output).toMatch(/^true .*2/);
      const text = read(dir, "src/main.ts");
      expect(text).toContain("export const eqP = derived<Eq<P>>();");
      expect(text).toContain("export const showP = derived<Show<P>>();");
      expect(text).toContain("// Uses one\nexport function text");
    },
    TIMEOUT
  );

  it(
    "imports an instance a package ships, for a Date under @derive(Eq) (TS9106)",
    async () => {
      const dir = makeProject({
        "src/main.ts":
          `${GUARD}import type { Eq } from "typesugar";\nimport { summon } from "typesugar";\n\n` +
          `/** @derive(Eq) */\nexport interface Event { name: string; at: Date }\n\n` +
          `const a: Event = { name: "a", at: new Date(5) };\n` +
          `console.log(summon<Eq<Event>>().equals(a, { name: "a", at: new Date(5) }));\n`,
      });
      const failed = (await cliJson(dir, "check")).document.diagnostics.find(
        (d) => d.code === "TS9106"
      )!;
      expect(spanText(dir, failed)).toBe("Event");
      expect(failed.help).toContain(`import { eqDate } from "@typesugar/std"`);
      const { output } = await fixAndRun(dir, "src/main.ts");
      expect(output).toBe("true\n");
      expect(read(dir, "src/main.ts")).toContain(`import { eqDate } from "@typesugar/std";`);
    },
    TIMEOUT
  );

  it(
    "derives the types of the fields, down to the last (TS9106)",
    async () => {
      const dir = makeProject({
        "src/main.ts":
          `${GUARD}import { summon, type Eq } from "typesugar";\nimport type { Line } from "./shapes.js";\n\n` +
          `/** @derive(Eq) */\nexport interface Drawing { lines: Line }\n\n` +
          `const at = (x: number): Drawing => ({ lines: { from: { x } } });\n` +
          `console.log(summon<Eq<Drawing>>().equals(at(1), at(1)), summon<Eq<Drawing>>().equals(at(1), at(2)));\n`,
        "src/shapes.ts":
          `export interface Point { x: number }\n\n` +
          `/** Two ends. */\nexport interface Line { from: Point }\n`,
      });
      const { output } = await fixAndRun(dir, "src/main.ts");
      expect(output).toBe("true false\n");
      const shapes = read(dir, "src/shapes.ts");
      expect(shapes.match(/@derive\(Eq\)/g)).toHaveLength(2);
      expect(shapes).toContain("Two ends.");
    },
    TIMEOUT
  );

  it(
    "activates operator and label syntax (TS9804, TS9224)",
    async () => {
      const dir = makeProject({
        "src/main.ts":
          `${GUARD}import { complex, complexToString } from "@typesugar/math";\n\n` +
          `const sum = complex(3, 4) + complex(1, -2);\nconsole.log(complexToString(sum));\n` +
          `const pairs =\nlet: {\n  x << [1, 2];\n  y << [10];\n}\nyield: { x + y }\n` +
          `console.log(pairs.join());\n`,
      });
      const { document, output } = await fixAndRun(dir, "src/main.ts");
      expect(new Set(document.applied.map((a) => a.id))).toEqual(
        new Set(["activate-operator-syntax", "activate-label-syntax"])
      );
      expect(output).toBe("4 + 2i\n11,12\n");
    },
    TIMEOUT
  );

  it(
    "turns a decorator on an interface into a JSDoc tag (TS1206)",
    async () => {
      const dir = makeProject({
        "src/main.ts":
          `${GUARD}import { derive, summon, type Eq } from "typesugar";\n\n` +
          `/** A point. */\n@derive(Eq)\nexport interface P { x: number }\n` +
          `console.log(summon<Eq<P>>().equals({ x: 1 }, { x: 2 }));\n`,
      });
      const { document, output } = await fixAndRun(dir, "src/main.ts", "--code", "TS1206");
      expect(document.applied).toMatchObject([{ code: "TS1206", id: "decorator-to-jsdoc" }]);
      expect(output).toBe("false\n");
      expect(read(dir, "src/main.ts")).toContain(
        `/** A point.\n * @derive(Eq)\n */\nexport interface P`
      );
    },
    TIMEOUT
  );

  it(
    "offers the missing match arms but does not write them",
    async () => {
      const source =
        `${GUARD}import { match } from "typesugar";\n` +
        `type S = { kind: "a"; n: number } | { kind: "b" } | { kind: "c" };\n` +
        `export const f = (s: S): number =>\n` +
        `  match(s)\n    .case({ kind: "a", n: n }).then(n)\n    .case({ kind: "b" }).then(0);\n`;
      const dir = makeProject({ "src/a.ts": source });
      const { document, status } = await cliJson<FixDocument>(dir, "fix");
      expect(status).toBe(1);
      expect(document.applied).toEqual([]);
      const [fix] = document.remaining.flatMap((d) => d.fixes);
      expect(fix).toMatchObject({ preferred: true, safe: false });
      expect(fix.edits[0].newText).toContain(`"c"`);
      expect(read(dir, "src/a.ts")).toBe(source);
    },
    TIMEOUT
  );

  it(
    "--dry-run shows a diff and writes nothing; --code limits it; comments, CRLF and a BOM stay",
    async () => {
      const source =
        `\uFEFFimport { summon } from 'typesugar'; // keep me\r\n\r\n` +
        `/*  odd   spacing */  export const r = summon<Eq<number>>( ).equals(1,1)\r\n`;
      const dir = makeProject({ "src/a.ts": source });

      const dry = await cliJson<FixDocument>(dir, "fix", "--dry-run");
      expect(dry.document.diff).toContain("+++ b/src/a.ts");
      expect(read(dir, "src/a.ts")).toBe(source);

      const one = await cliJson<FixDocument>(dir, "fix", "--code", "9705");
      expect(one.document.applied.every((a) => a.code === "TS9705")).toBe(true);
      expect(one.document.ok).toBe(false);

      const all = await cliJson<FixDocument>(dir, "fix");
      expect(all.document.ok).toBe(true);
      expect(read(dir, "src/a.ts")).toBe(
        source.replace(
          "import { summon }",
          "import 'typesugar/required';\r\nimport { summon, type Eq }"
        )
      );
    },
    TIMEOUT
  );
});

describe.skipIf(!hasBuild)("typesugar explain", { timeout: TIMEOUT }, () => {
  // Away from any project and its node_modules.
  const nowhere = os.tmpdir();

  it("prints the catalogue entry, with either spelling of the code", async () => {
    const { status, stdout } = await cli(nowhere, "explain", "TS9001");
    expect(status).toBe(0);
    expect(stdout).toContain("TS9001");
    expect((await cli(nowhere, "explain", "9001")).stdout).toBe(stdout);
  });

  it("prints JSON that fits the schema", async () => {
    const { document } = await cliJson<{ entries: Array<{ code: string; explanation: string }> }>(
      nowhere,
      "explain",
      "TS9001"
    );
    expect(document.entries).toHaveLength(1);
    expect(document.entries[0].explanation.length).toBeGreaterThan(40);
    expect(
      (await cliJson<{ entries: unknown[] }>(nowhere, "explain")).document.entries.length
    ).toBeGreaterThan(50);
  });

  it("fails for a code that isn't typesugar's", async () => {
    const { status, stderr } = await cli(nowhere, "explain", "TS2304");
    expect(status).toBe(1);
    expect(stderr).toContain("TS2304");
  });
});
