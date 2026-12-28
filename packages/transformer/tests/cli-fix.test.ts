/**
 * `check --json`, `fix` and `explain`, at the process boundary: the built CLI
 * (`dist/cli.js`) on throwaway projects. Each fix is tested as a user meets
 * it: a project with the error, `fix`, a clean `check`, and the program runs.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */
import { afterAll, describe, expect, it } from "vitest";
import Ajv from "ajv";
import { spawn, spawnSync } from "child_process";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import type { JsonDiagnostic, JsonDocument } from "../src/json-output.js";
import { cliPath, hasBuild, repoRoot } from "./cli-project.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT = 240_000;
// The repo's: the package's own `typescript` has no tsc.
const require = createRequire(path.join(repoRoot, "package.json"));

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
    types: [], // Reading Node's takes a fifth of a `check`.
    outDir: "out",
    rootDir: "src",
    ...options,
  };
  write(dir, "tsconfig.json", JSON.stringify({ compilerOptions, include: ["src"] }));
  write(dir, "package.json", JSON.stringify({ name: "fixture", private: true, type: "module" }));
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  return dir;
}

/** Installs a package in the project, beside those of the repository or in place of one. */
function addPackage(
  dir: string,
  name: string,
  files: Record<string, string>,
  version = "1.0.0"
): void {
  const [installed, own] = [repoRoot, dir].map((root) => path.join(root, "node_modules"));
  fs.unlinkSync(own);
  const scope = path.dirname(name);
  for (const at of new Set([".", scope])) {
    fs.mkdirSync(path.join(own, at), { recursive: true });
    for (const entry of fs.readdirSync(path.join(installed, at))) {
      const isOwn = [scope, path.normalize(name)].includes(path.join(at, entry));
      if (isOwn || entry.startsWith(".")) continue;
      fs.symlinkSync(fs.realpathSync(path.join(installed, at, entry)), path.join(own, at, entry));
    }
  }
  const main = { name, version, type: "module", main: "index.js", types: "index.d.ts" };
  write(own, `${name}/package.json`, JSON.stringify(main));
  for (const [rel, text] of Object.entries(files)) write(own, `${name}/${rel}`, text);
}

function write(dir: string, rel: string, text: string): void {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf-8");

/** Not spawnSync: a blocked worker can't answer vitest, which then reports an error. */
function cli(cwd: string, ...args: string[]) {
  return cliWith({}, cwd, ...args);
}

function cliWith(env: Record<string, string>, cwd: string, ...args: string[]) {
  const child = spawn(process.execPath, [cliPath, ...args], {
    cwd,
    env: { ...process.env, ...env },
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
  return cliJsonWith<T>({}, cwd, ...args);
}

async function cliJsonWith<T>(env: Record<string, string>, cwd: string, ...args: string[]) {
  const r = await cliWith(env, cwd, ...args, "--json");
  const document = JSON.parse(r.stdout) as T;
  expect(validate(document) ? [] : validate.errors).toEqual([]);
  return { ...r, document };
}

interface FixDocument extends Omit<JsonDocument, "diagnostics" | "summary"> {
  rounds: number;
  applied: Array<{ code: string; id: string; file: string }>;
  rolledBack: Array<{ code: string; id: string; file: string; reason: string }>;
  untried: Array<{ code: string; id: string; file: string; reason?: string }>;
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
  const [checked, run] = await Promise.all([cliJson(dir, "check"), cli(dir, "run", main)]);
  expect(checked.document.diagnostics).toEqual([]);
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

describe.skipIf(!hasBuild)("check and build --json", { timeout: TIMEOUT }, () => {
  it("build says when it could not write its output", async () => {
    const dir = makeProject({ "src/a.ts": `export const n = 1;\n` }, { noEmitOnError: true });
    write(dir, "out", "a file");
    const { document, status } = await cliJson(dir, "build");
    expect(status).toBe(1);
    expect(document.ok).toBe(false);
    expect(document.diagnostics[0].code).toBe("TS5033");
  });

  it("treats a missing rootDir as the installed tsc does (TS5011 from TypeScript 6)", async () => {
    const dir = makeProject({ "src/a.ts": `export const n = 1;\n` }, { rootDir: undefined });
    const emitted = () => {
      const files = fs.readdirSync(path.join(dir, "out"), { recursive: true }).map(String);
      fs.rmSync(path.join(dir, "out"), { recursive: true });
      return files.sort();
    };
    const { document, status } = await cliJson(dir, "build");
    const ours = emitted();
    expect(document.diagnostics.map((d) => d.code)).toEqual(["TS5011"]);
    expect(status).toBe(1);

    const tsc = spawnSync(process.execPath, [require.resolve("typescript/lib/tsc.js")], {
      cwd: dir,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(tsc.stdout).toContain("TS5011");
    expect(tsc.status).not.toBe(0);
    expect(ours).toEqual(emitted());

    // Without output there is nothing to lay out, as with `tsc --noEmit`.
    expect((await cliJson(dir, "check")).document.diagnostics).toEqual([]);
  });

  it("reads --project=<path> from another directory, and --help is not a passed check", async () => {
    const dir = makeProject({ "src/a.ts": `export const n: string = 1;\n` }, { types: ["node"] });
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "ts-cli-elsewhere-"));
    dirs.push(elsewhere);
    const { document } = await cliJson(elsewhere, "check", `--project=${dir}/tsconfig.json`);
    // Only the file's own error: the project's `types` are found from its directory.
    expect(document.diagnostics.map((d) => d.code)).toEqual(["TS2322"]);
    const help = await cli(dir, "check", "--json", "--help");
    expect(help.stdout).toContain("USAGE");
  });
});

describe.skipIf(!hasBuild)("check: messages", { timeout: TIMEOUT }, () => {
  it("refuses an unknown --check value like any other wrong flag", async () => {
    const dir = makeProject({ "src/a.ts": `export const n = 1;\n` });
    const [json, text] = await Promise.all([
      cliJson(dir, "check", "--check=nope"),
      cli(dir, "check", "--check=nope"),
    ]);
    expect([json.status, text.status]).toEqual([1, 1]);
    expect(json.document.diagnostics[0].message).toContain("nope");
  });

  it("lists inactive label syntax before the errors it causes (TS9224)", async () => {
    const dir = makeProject({
      "src/a.ts": `${GUARD}export const n: string = 1;\nexport const p =\nseq: {\n  x << [1];\n}\nyield: { x }\n`,
    });
    const [{ document }, text] = await Promise.all([cliJson(dir, "check"), cli(dir, "check")]);
    expect(document.diagnostics[0].code).toBe("TS9224");
    expect(document.diagnostics.length).toBeGreaterThan(1);
    const printed = text.stdout + text.stderr;
    expect(printed.indexOf("TS9224")).toBeLessThan(printed.indexOf("error TS"));
  });

  it("names @derive where a type's derived member is used as a value (TS2693)", async () => {
    const dir = makeProject({
      "src/a.ts":
        `${GUARD}import type { Clone } from "typesugar";\nexport interface Posting { n: number }\n` +
        `export const c = (p: Posting) => Posting.Clone.clone(p);\n` +
        `export const o = Posting.Other;\nexport type C = Clone<Posting>;\n`,
    });
    const { document } = await cliJson(dir, "check");
    expect(document.diagnostics.map((d) => [d.code, d.help?.includes("@derive(Clone)")])).toEqual([
      ["TS2693", true],
      ["TS2693", undefined],
    ]);
  });
});

describe.skipIf(!hasBuild)("typesugar fix", () => {
  it(
    "imports what is missing, guards the leaf, activates syntax, and the program runs",
    async () => {
      const dir = makeProject({
        "src/main.ts":
          `import { comptime } from "typesugar";\nimport { origin, same } from "./point.js";\n\n` +
          `console.log(comptime(() => 1), same(origin, { x: 0 }), summon<Eq<number>>().equals(1, 2));\n`,
        "src/point.ts":
          `import { comptime } from "typesugar";\n\n` +
          `export interface Point { x: number }\n` +
          `export const origin: Point = { x: comptime(() => 0) };\n` +
          `const eqPoint = derived<Eq<Point>>();\n` +
          `export const same = (a: Point, b: Point): boolean => eqPoint.equals(a, b);\n`,
      });
      const { document, output } = await fixAndRun(dir, "src/main.ts");
      expect(output).toBe("1 true false\n");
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
      expect(text).toContain("\nconst showP = derived<Show<P>>();");
      expect(text).toContain(
        "// Uses one\nexport function text(p: P): string {\n  return showP.show(p);"
      );
    },
    TIMEOUT
  );

  it(
    "imports an instance that a package ships, where the file doesn't import the package (TS9106)",
    async () => {
      const dir = makeProject({
        "src/main.ts":
          `${GUARD}import { summon, type Eq } from "typesugar";\nimport { Tick } from "./tick.js";\n\n` +
          `/** @derive(Eq) */\nexport interface Event { name: string; at: Tick }\n\n` +
          `const at = (n: number): Event => ({ name: "a", at: new Tick(n) });\n` +
          `console.log(summon<Eq<Event>>().equals(at(1), at(1)), summon<Eq<Event>>().equals(at(1), at(2)));\n`,
        "src/tick.ts": `export { Tick } from "@typesugar/clock";\n`,
      });
      addPackage(dir, "@typesugar/clock", {
        "index.d.ts":
          `import type { Eq } from "@typesugar/std";\n` +
          `export declare class Tick { constructor(at: number); get at(): number; }\n` +
          `/** @impl */\nexport declare const eqTick: Eq<Tick>;\n`,
        "index.js":
          `export class Tick { #at; constructor(at) { this.#at = at; } get at() { return this.#at; } }\n` +
          `export const eqTick = { equals: (a, b) => a.at === b.at, notEquals: (a, b) => a.at !== b.at };\n`,
      });
      const failed = (await cliJson(dir, "check")).document.diagnostics.find(
        (d) => d.code === "TS9106"
      )!;
      expect(spanText(dir, failed)).toBe("Event");
      expect(failed.help).toContain(`import { eqTick } from "@typesugar/clock"`);
      const { output } = await fixAndRun(dir, "src/main.ts");
      expect(output).toBe("true false\n");
      expect(read(dir, "src/main.ts")).toContain(`import { eqTick } from "@typesugar/clock";`);
    },
    TIMEOUT
  );

  it(
    "derives the types of the fields, down to the last (TS9106)",
    async () => {
      const dir = makeProject({
        "src/main.ts":
          `${GUARD}import { summon, type Eq } from "typesugar";\nimport type { Line } from "./shapes.js";\n\n` +
          `/** @derive(Eq) */\nexport interface Drawing { lines?: Line[] }\n\n` +
          `const at = (x: number): Drawing => ({ lines: [{ from: { x } }] });\n` +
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
          `import { pairs } from "./pairs.js";\n` +
          `const sum = complex(3, 4) + complex(1, -2);\nconsole.log(complexToString(sum));\n` +
          `console.log(pairs.join());\n`,
        // On its own: until the block expands, its names have no type to add by.
        "src/pairs.ts": `${GUARD}export const pairs =\nseq: {\n  x << [1, 2];\n  y << [10];\n}\nyield: { x + y }\n`,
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
    "turns a decorator into a JSDoc tag (TS9232)",
    async () => {
      const dir = makeProject({
        "src/main.ts":
          `${GUARD}import { derive, summon, type Eq } from "typesugar";\n\n` +
          `/** A point. */\n@derive(Eq)\nexport interface P { x: number }\n` +
          `console.log(summon<Eq<P>>().equals({ x: 1 }, { x: 2 }));\n`,
      });
      const { document, output } = await fixAndRun(dir, "src/main.ts", "--code", "TS9232");
      expect(document.applied).toMatchObject([{ code: "TS9232", id: "decorator-to-jsdoc" }]);
      expect(output).toBe("false\n");
      expect(read(dir, "src/main.ts")).toContain(
        `/**\n * A point.\n * @derive(Eq)\n */\nexport interface P`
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

describe.skipIf(!hasBuild)("typesugar fix keeps what works", { timeout: TIMEOUT }, () => {
  const SHOW = `${GUARD}import { summon, type Show } from "typesugar";\n`;
  const EQ = `${GUARD}import { summon, type Eq } from "typesugar";\n`;

  /** `fix` with nothing applied: the files stay, and the fix is offered for review. */
  async function expectOnlyOffered(dir: string, rel: string, id: string, ...args: string[]) {
    const before = read(dir, rel);
    const { document } = await cliJson<FixDocument>(dir, "fix", ...args);
    expect(document.applied.filter((a) => a.file === rel)).toEqual([]);
    expect(read(dir, rel)).toBe(before);
    const offered = document.remaining.filter((d) => d.file === rel).flatMap((d) => d.fixes);
    expect(offered.map((f) => f.id)).toContain(id);
    expect(offered.find((f) => f.id === id)!.safe).toBe(false);
  }

  it("declares an instance above code that already uses it (TS9009)", async () => {
    const dir = makeProject({
      "src/main.ts":
        `${SHOW}interface P { x: number }\nconsole.log(text({ x: 2 }));\n` +
        `function text(p: P): string { return summon<Show<P>>().show(p); }\n`,
    });
    const before = await cli(dir, "run", "src/main.ts");
    expect(before.status).toBe(0);
    const { output } = await fixAndRun(dir, "src/main.ts");
    expect(output).toBe(before.stdout);
  });

  it("only offers an instance that something can reach first (TS9009)", async () => {
    // cycle.ts calls text() while it loads, before main.ts has run a line.
    const dir = makeProject({
      "src/main.ts":
        `${SHOW}import { early } from "./cycle.js";\nexport interface P { x: number }\n` +
        `export function text(p: P): string { return summon<Show<P>>().show(p); }\n` +
        `console.log(early);\n`,
      "src/cycle.ts": `import { text } from "./main.js";\nexport const early = text({ x: 1 });\n`,
      // The instance is made from Q's own, which is below a call.
      "src/order.ts":
        `${EQ}export interface R { q: Q }\nconsole.log("first");\n` +
        `/** @derive(Eq) */\nexport interface Q { x: number }\n` +
        `export function same(a: R, b: R): boolean { return summon<Eq<R>>().equals(a, b); }\n`,
    });
    await expectOnlyOffered(dir, "src/main.ts", "declare-derived-instance");
    await expectOnlyOffered(dir, "src/order.ts", "declare-derived-instance");
  });

  it("adds no export, and nothing between overloads (TS9009)", async () => {
    const uses = (f: string) =>
      `${SHOW}import type { P } from "./p.js";\n` +
      `export const ${f} = (p: P): string => summon<Show<P>>().show(p);\n`;
    const dir = makeProject({
      "src/p.ts": `export interface P { x: number }\n`,
      "src/a.ts": uses("fa"),
      "src/b.ts": uses("fb"),
      "src/overloaded.ts":
        `${SHOW}export interface Q { y: number }\nexport function text(q: Q): string;\n` +
        `export function text(q: Q, n: number): string;\n` +
        `export function text(q: Q): string { return summon<Show<Q>>().show(q); }\n`,
      "src/index.ts":
        `${GUARD}export * from "./a.js";\nexport * from "./b.js";\n` +
        `import { fa } from "./a.js";\nimport { text } from "./overloaded.js";\n` +
        `console.log(fa({ x: 1 }), text({ y: 2 }));\n`,
    });
    const { document } = await fixAndRun(dir, "src/index.ts");
    expect(document.applied).toHaveLength(3);
    expect(document.rolledBack).toEqual([]);
    for (const file of ["src/a.ts", "src/b.ts", "src/overloaded.ts"]) {
      expect(read(dir, file)).toMatch(/^const show\w = derived/m);
    }
  });

  it("leaves no unused import, and gives no type two instances (TS9009)", async () => {
    const dir = makeProject(
      {
        "src/consts.ts":
          `${GUARD}import { summon, type Show, type Eq } from "typesugar";\n` +
          `export interface P { p: string }\n` +
          `export const eqP = summon<Eq<P>>();\nexport const showP = summon<Show<P>>();\n`,
        "src/main.ts":
          `${EQ}interface Inner { x: number }\ninterface Outer { inner: Inner }\n` +
          `const outer = (a: Outer, b: Outer): boolean => summon<Eq<Outer>>().equals(a, b);\n` +
          `const inner = (a: Inner, b: Inner): boolean => summon<Eq<Inner>>().equals(a, b);\n` +
          `console.log(outer({ inner: { x: 1 } }, { inner: { x: 1 } }), inner({ x: 1 }, { x: 2 }));\n`,
      },
      { noUnusedLocals: true }
    );
    const { document, output } = await fixAndRun(dir, "src/main.ts");
    expect(output).toBe("true false\n");
    expect(document.rolledBack).toEqual([]);
    expect(read(dir, "src/consts.ts")).not.toContain("summon");
    // Inner has its own instance now, so its summon stays.
    const main = read(dir, "src/main.ts");
    expect(main).toContain("/** @derive(Eq) */\ninterface Inner");
    expect(main).toContain("eqOuter.equals(a, b)");
    expect(main).toContain("summon<Eq<Inner>>()");
  });

  it("offers no @derive on a field's type where that would not help (TS9001)", async () => {
    // A derived Show takes only primitive fields: it does not use an instance of Inner.
    const dir = makeProject({
      "src/main.ts":
        `${SHOW}interface Inner { x: number }\ninterface Outer { inner: Inner }\n` +
        `export const text = (o: Outer): string => summon<Show<Outer>>().show(o);\n`,
    });
    const { document } = await cliJson(dir, "check");
    expect(document.diagnostics.map((d) => [d.code, d.fixes])).toEqual([["TS9001", []]]);
  });

  it("imports a re-exported value as a value (TS2304)", async () => {
    const dir = makeProject({
      "src/index.ts": `${GUARD}export { Some };\n`,
      "src/main.ts": `import * as lib from "./index.js";\nconsole.log("Some" in lib);\n`,
    });
    const { output } = await fixAndRun(dir, "src/main.ts");
    expect(output).toBe("true\n");
    expect(read(dir, "src/index.ts")).toContain("import { Some } from");
  });

  it("imports by name the instance that came with another import (TS9053)", async () => {
    const dir = makeProject({
      "src/bag.ts":
        `import type { Eq } from "@typesugar/std";\nexport const one = 1;\n` +
        `/** @impl */ export const eqBag: Eq<number[]> = {\n` +
        `  equals: (a, b) => a.length === b.length,\n  notEquals: (a, b) => a.length !== b.length,\n};\n`,
      "src/main.ts":
        `import "typesugar/required";\nimport { summon } from "typesugar";\nimport type { Eq } from "@typesugar/std";\nimport { one } from "./bag.js";\n` +
        `/** @derive(Eq) */ interface T { bag: number[] }\n` +
        `console.log(summon<Eq<T>>().equals({ bag: [one] }, { bag: [2] }));\n`,
    });
    const { document } = await cliJson(dir, "check");
    expect(document.diagnostics.map((d) => [d.code, d.fixes.map((f) => f.id)])).toEqual([
      ["TS9053", ["import-instance"]],
    ]);
    await cli(dir, "fix", "--code", "TS9053");
    expect(read(dir, "src/main.ts")).toMatch(
      /import \{ (one, eqBag|eqBag, one) \} from ".\/bag.js"/
    );
    // What it said stays true: 0.5 compared the elements.
    const after = await cliJson(dir, "check");
    expect(after.document.diagnostics.map((d) => [d.code, d.fixes])).toEqual([["TS9054", []]]);
  });

  it("imports a default export as one, once for all the fields that use it (TS9053)", async () => {
    const dir = makeProject({
      "src/ci.ts":
        `import type { Eq } from "@typesugar/std";\nexport const one = 1;\n` +
        `/** @impl */ const ci: Eq<string> = {\n` +
        `  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),\n  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),\n};\nexport default ci;\n`,
      "src/main.ts":
        `import "typesugar/required";\nimport { summon } from "typesugar";\nimport type { Eq } from "@typesugar/std";\nimport { one } from "./ci.js";\n` +
        `/** @derive(Eq) */ interface T { a: string; b: string }\n` +
        `console.log(one, summon<Eq<T>>().equals({ a: "x", b: "y" }, { a: "X", b: "Y" }));\n`,
    });
    const { document } = await cliJson(dir, "check");
    expect(document.diagnostics.map((d) => [d.code, d.fixes.map((f) => f.id)])).toEqual([
      ["TS9053", ["import-instance"]],
    ]);
    await cli(dir, "fix", "--code", "TS9053");
    expect(read(dir, "src/main.ts")).toContain(`import ci, { one } from "./ci.js";`);
    expect((await cli(dir, "run", "src/main.ts")).stdout).toBe("1 true\n");
    const after = await cliJson(dir, "check");
    expect(after.document.diagnostics.map((d) => [d.code, d.fixes])).toEqual([["TS9054", []]]);
  });

  it.each([
    ["a named export", "export const eqBag", "", `import { eqBag } from "./eq-bag.js";`],
    [
      "a default export",
      "const eqBag",
      "export default eqBag;\n",
      `import eqBag from "./eq-bag.js";`,
    ],
  ])("imports the instance that the file lacks: %s (TS9001)", async (_, declared, more, added) => {
    const dir = makeProject({
      "src/bag.ts": `export class Bag { constructor(readonly run: () => number) {} }\n`,
      "src/eq-bag.ts":
        `import type { Eq } from "@typesugar/std";\nimport type { Bag } from "./bag.js";\n` +
        `/** @impl */ ${declared}: Eq<Bag> = {\n` +
        `  equals: (a, b) => a.run() === b.run(),\n  notEquals: (a, b) => a.run() !== b.run(),\n};\n${more}`,
      "src/index.ts": `import "./eq-bag.js";\n`,
      "src/main.ts":
        `import "typesugar/required";\nimport { summon } from "typesugar";\nimport type { Eq } from "@typesugar/std";\nimport { Bag } from "./bag.js";\n` +
        `console.log(summon<Eq<Bag>>().equals(new Bag(() => 1), new Bag(() => 1)));\n`,
    });
    const { output } = await fixAndRun(dir, "src/main.ts");
    expect(output).toBe("true\n");
    expect(read(dir, "src/main.ts")).toContain(added);
  });

  it.each([
    ["that nothing loads, as a test", "", ""],
    [
      "that loads this file",
      `import { limit } from "./main.js";\nvoid limit;\n`,
      `import "./eq-bag.js";\n`,
    ],
  ])("leaves the import of a module %s, to the user (TS9001)", async (_, loads, index) => {
    const dir = makeProject({
      "src/bag.ts": `export class Bag { constructor(readonly run: () => number) {} }\n`,
      "src/eq-bag.ts":
        `import type { Eq } from "@typesugar/std";\nimport type { Bag } from "./bag.js";\n${loads}` +
        `/** @impl */ export const eqBag: Eq<Bag> = {\n` +
        `  equals: (a, b) => a.run() === b.run(),\n  notEquals: (a, b) => a.run() !== b.run(),\n};\n`,
      "src/index.ts": `${index}export {};\n`,
      "src/main.ts":
        `import "typesugar/required";\nimport { summon } from "typesugar";\nimport type { Eq } from "@typesugar/std";\nimport { Bag } from "./bag.js";\n` +
        `export const limit = 1;\nconsole.log(summon<Eq<Bag>>().equals(new Bag(() => 1), new Bag(() => 1)));\n`,
    });
    const { document } = await cliJson(dir, "check");
    expect(document.diagnostics.map((d) => [d.code, d.fixes.map((f) => [f.id, f.safe])])).toEqual([
      ["TS9001", [["import-instance", false]]],
    ]);
  });

  it("puts an @impl after other text on a line of its own (TS9001)", async () => {
    const source = (tagged: string) =>
      `import "typesugar/required";\nimport { summon } from "typesugar";\nimport type { Eq } from "@typesugar/std";\n` +
      `class Bag { constructor(readonly run: () => number) {} }\n${tagged}\n` +
      `const eqBag: Eq<Bag> = {\n  equals: (a, b) => a.run() === b.run(),\n  notEquals: (a, b) => a.run() !== b.run(),\n};\n` +
      `console.log(summon<Eq<Bag>>().equals(new Bag(() => 1), new Bag(() => 1)));\n`;
    const dir = makeProject({ "src/main.ts": source("/** What two bags run. @impl */") });
    const { output } = await fixAndRun(dir, "src/main.ts");
    expect(output).toBe("true\n");
    expect(read(dir, "src/main.ts")).toBe(source("/** What two bags run.\n * @impl */"));
  });

  describe("a function that loses its instance as a value (TS9018)", () => {
    const LABEL = `${GUARD}import { implicit, type Implicit } from "typesugar";
export interface Label<A> { label(a: A): string }
/** @impl */ export const labelNumber: Label<number> = { label: (n) => "#" + n };
export function labelOf<A>(a: A, L: Label<A> = implicit()): string { return L.label(a); }
export function isLong<A>(a: A, L: Label<A> = implicit()): boolean { return L.label(a).length > 2; }
export function fmtNum(a: number, L: Label<number> = implicit()): string { return L.label(a); }
export function over(a: number, L?: Implicit<Label<number>>): string;
export function over(a: number, wide: boolean, L?: Implicit<Label<number>>): string;
export function over(a: number, b?: unknown, L?: unknown): string {
  return ((L ?? b) as Label<number>).label(a) + (b === true ? " wide" : "");
}
export function two(a: number, b = 0, L: Label<number> = implicit()): string { return L.label(a + b); }
export type F = (a: number) => string;
`;
    const main = (use: string) =>
      `${GUARD}import { type F, fmtNum, isLong, type Label, labelOf, over, two } from "./label.js";\nimport type { Implicit } from "typesugar";\n${use}\n`;

    it("fixes one that is given a name, a member, a result, a default and an element", async () => {
      const uses = `const f: F = labelOf;
const o: { f: F; labelOf: F } = { f: fmtNum, labelOf };
const back = (): F => labelOf;
const later = async (): Promise<F> => labelOf;
const byDefault = (g: F = labelOf): string => g(5);
const cast = labelOf as F;
const either: F = Math.random() < 2 ? labelOf : fmtNum;
const list: F[] = [labelOf];
const first: F = over;
console.log(f(1), o.f(2), o.labelOf(3), back()(4), byDefault(), cast(6), either(7), list[0](8), first(9), (await later())(10));`;
      const dir = makeProject({ "src/label.ts": LABEL, "src/main.ts": main(uses) });
      const { output } = await fixAndRun(dir, "src/main.ts");
      expect(output).toBe("#1 #2 #3 #4 #5 #6 #7 #8 #9 #10\n");
      const fixed = read(dir, "src/main.ts");
      expect(fixed).toContain("{ f: (a) => fmtNum(a), labelOf: (a) => labelOf(a) }");
      expect(fixed).toContain("const cast = ((a) => labelOf(a)) as F;");
      expect(fixed).toContain("? ((a) => labelOf(a)) : ((a) => fmtNum(a))");
    });

    it("offers it for an argument, which can be compared with another", async () => {
      const uses = `declare function pipe<A, B, C>(f: (a: A) => B, g: (b: B) => C): (a: A) => C;
(globalThis as any).pipe = (f: any, g: any) => (a: any) => g(f(a));
const each = (all: number[], f: F): string => all.map((a) => f(a)).join();
console.log([1, 2].map(labelOf), [1, 22].filter(isLong), each([3], labelOf));
console.log(await Promise.resolve(4).then(labelOf));
console.log(pipe(labelOf<number>, (s) => s.length)(55), pipe(fmtNum, (s) => s.length)(6));`;
      const dir = makeProject({ "src/label.ts": LABEL, "src/main.ts": main(uses) });
      const { document } = await cliJson(dir, "check");
      const fixes = document.diagnostics.map((d) => [d.code, d.fixes[0]] as const);
      expect(fixes.map(([code, fix]) => [code, fix.safe])).toEqual(
        Array(6).fill(["TS9018", false])
      );
      let text = read(dir, "src/main.ts");
      for (const { edits } of fixes.map(([, fix]) => fix).reverse()) {
        const [{ start, end, newText }] = edits;
        text = text.slice(0, start.offset) + newText + text.slice(end.offset);
      }
      write(dir, "src/main.ts", text);
      expect((await cliJson(dir, "check")).document.diagnostics).toEqual([]);
      const { stdout } = await cli(dir, "run", "src/main.ts");
      expect(stdout).toBe('[ "#1", "#2" ] [ 22 ] #3\n#4\n3 2\n'.replaceAll('"', "'"));
      expect(text).toContain("pipe((a: number) => labelOf<number>(a), (s) => s.length)");
    });

    it("keeps the arguments that another overload and a list take", async () => {
      const uses = `const wide: (a: number, w: boolean) => string = over;
const list: (...args: [number, number]) => string = two;
console.log(wide(1, true), list(1, 2));`;
      const dir = makeProject({ "src/label.ts": LABEL, "src/main.ts": main(uses) });
      const { output } = await fixAndRun(dir, "src/main.ts");
      expect(output).toBe("#1 wide #3\n");
      expect(read(dir, "src/main.ts")).toContain("= (a, b) => two(a, b);");
    });

    it("offers it for a value that can change: the new function reads it when it is called", async () => {
      const uses = `const all: { label: (a: number, L?: Implicit<Label<number>>) => string } = { label: fmtNum };
const original: F = all.label;
all.label = (a) => "wrapped " + original(a);
let current = fmtNum;
const saved: F = current;
current = (a) => "other" + a;
console.log(all.label(1), saved(1));`;
      const dir = makeProject({ "src/label.ts": LABEL, "src/main.ts": main(uses) });
      const { document } = await cliJson(dir, "check");
      expect(document.diagnostics.map((d) => [d.code, d.fixes[0].safe])).toEqual([
        ["TS9018", false],
        ["TS9018", false],
      ]);
    });

    it.each(["source", "expanded"])(
      "TypeScript's error goes only where it is said: %s",
      async (check) => {
        const codes = async (use: string, options?: object) => {
          const dir = makeProject({ "src/label.ts": LABEL, "src/main.ts": use }, options);
          const { document } = await cliJson(dir, "check", `--check=${check}`);
          return document.diagnostics
            .filter((d) => d.file?.endsWith("main.ts"))
            .map((d) => d.code)
            .sort();
        };
        const imports = `import { type F, fmtNum } from "./label.js";\n`;
        const mapped = "export const all: string[] = [1].map(fmtNum);\n";
        const [alone, discarded, unused, returned, byDefault] = await Promise.all([
          codes(`"use no typesugar";\n${imports}${mapped}`),
          codes(
            `${GUARD}import { cfg } from "typesugar";\n${imports}export const all = cfg("debug", [1].map(fmtNum), []);\n`
          ),
          codes(
            `${GUARD}${imports}export function one(): void {\n  const unused: F = fmtNum;\n}\n`,
            {
              noUnusedLocals: true,
            }
          ),
          codes(
            `${GUARD}${imports}export const f = (): ((a: number, i: number) => string) => {\n  return fmtNum;\n};\n`
          ),
          codes(
            `${GUARD}${imports}export const f = (g: (a: number, i: number) => string = fmtNum) => g;\n`
          ),
        ]);
        expect(alone).toEqual(["TS2345"]);
        expect(discarded).toEqual(["TS9018"]);
        expect(unused).toEqual(["TS6133", "TS9018"]);
        expect(returned).toEqual(["TS9018"]);
        expect(byDefault).toEqual(["TS9018"]);
      }
    );
  });

  it("removes the options that are gone, and only typesugar's (TS2353)", async () => {
    const dir = makeProject({
      "src/macro.ts": `import { defineExpressionMacro } from "@typesugar/core";
export const one = defineExpressionMacro({
  name: "one",
  // Reads a file, so the cache would be wrong.
  cacheable: false, // not just the call text
  module: "app",
  expand: (ctx) => ctx.factory.createNumericLiteral(1),
});
export const two = defineExpressionMacro({ name: "two", module: "app", expand: (_, call) => call, cacheable: true });
const count = () => true;
export const three = defineExpressionMacro({ name: "three", module: "app", cacheable: count(), expand: (_, call) => call });
`,
      "src/pipeline.ts": `import { createPipeline, TransformationPipeline } from "@typesugar/transformer";
export const a = createPipeline("tsconfig.json", { cacheDir: false });
export const b = new TransformationPipeline({}, [], { cacheDir: ".cache", verbose: true });
`,
      "src/shapes.ts": `import type { PipelineOptions } from "@typesugar/transformer";
const cacheDir = ".cache";
export const quoted: PipelineOptions = { "cacheDir": false /* off */, };
export const shorthand: PipelineOptions = { cacheDir };
export const heading: PipelineOptions = {
  // --- output ---

  // the cache
  cacheDir: false,
  verbose: true,
};
export const before: PipelineOptions = {
  verbose: true, // about verbose
  cacheDir: false };
export const note: PipelineOptions = {
  verbose: true, cacheDir: false, // note
  maxCacheSize: 3,
};
export const comma: PipelineOptions = {
  cacheDir: false // why
  , verbose: true
};
export const mixed: Pick<PipelineOptions, "verbose"> & { root: string } = { root: "", cacheDir: "x" };
`,
      "src/other.ts": `interface Mine { name: string }
export const mine: Mine = { name: "x", cacheDir: "mine" };
`,
    });
    const other = read(dir, "src/other.ts");
    const { document } = await cliJson<FixDocument>(dir, "fix", "--code", "TS2353");
    expect(document.applied).toHaveLength(10);
    expect(read(dir, "src/shapes.ts"))
      .toBe(`import type { PipelineOptions } from "@typesugar/transformer";
const cacheDir = ".cache";
export const quoted: PipelineOptions = {};
export const shorthand: PipelineOptions = {};
export const heading: PipelineOptions = {
  // --- output ---

  verbose: true,
};
export const before: PipelineOptions = {
  verbose: true, // about verbose
  };
export const note: PipelineOptions = {
  verbose: true,  // note
  maxCacheSize: 3,
};
export const comma: PipelineOptions = {
  verbose: true
};
export const mixed: Pick<PipelineOptions, "verbose"> & { root: string } = { root: "", cacheDir: "x" };
`);
    expect(read(dir, "src/macro.ts")).toBe(`import { defineExpressionMacro } from "@typesugar/core";
export const one = defineExpressionMacro({
  name: "one",
  module: "app",
  expand: (ctx) => ctx.factory.createNumericLiteral(1),
});
export const two = defineExpressionMacro({ name: "two", module: "app", expand: (_, call) => call });
const count = () => true;
export const three = defineExpressionMacro({ name: "three", module: "app", cacheable: count(), expand: (_, call) => call });
`);
    expect(read(dir, "src/pipeline.ts")).toContain(`createPipeline("tsconfig.json", {})`);
    expect(read(dir, "src/pipeline.ts")).toContain(`[], { verbose: true })`);
    expect(read(dir, "src/other.ts")).toBe(other);
  });

  it("only offers a name the project knows from elsewhere (TS2304)", async () => {
    const dir = makeProject({
      "src/lib.ts": `export type Box<A> = { value: A };\n`,
      "src/other.ts": `import type { Box as Either } from "./lib.js";\nexport type E = Either<number>;\n`,
      "src/main.ts":
        `import { comptime } from "typesugar";\nexport const n = comptime(() => 1);\n` +
        `export type F = Either<string, number>;\n`,
      // Nothing says that this file uses typesugar.
      "src/plain.ts": `export const isEq = (e: Eq<number>) => e;\n`,
    });
    await expectOnlyOffered(dir, "src/main.ts", "add-import", "--code", "TS2304");
    await expectOnlyOffered(dir, "src/plain.ts", "add-import", "--code", "TS2304");
  });

  it("takes back a fix that adds an error, and keeps the others", async () => {
    const name = `import { summon } from "typesugar";\nexport const one = summon<Eq<number>>();\n`;
    const dir = makeProject({
      "src/good.ts": GUARD + name,
      // While Eq has no meaning, the call is not checked.
      "src/bad.ts":
        `${GUARD}import type { Show } from "typesugar";\nexport type S = Show<number>;\n` +
        `export const same = (e: Eq<number>): boolean => e.equals(1, 1);\n` +
        `export const wrong = same("not an Eq");\n`,
    });
    const bad = read(dir, "src/bad.ts");
    const { document, status } = await cliJson<FixDocument>(dir, "fix");
    expect(status).toBe(1);
    expect(read(dir, "src/bad.ts")).toBe(bad);
    expect(read(dir, "src/good.ts")).toContain("type Eq");
    expect(document.applied.map((a) => a.file)).toEqual(["src/good.ts"]);
    expect(document.rolledBack).toMatchObject([{ file: "src/bad.ts", id: "add-import" }]);
    expect(document.rolledBack[0].reason).toContain("TS2345");
    expect(document.remaining.map((d) => d.code)).toEqual(["TS2304"]);

    const text = await cli(dir, "fix");
    expect(text.stderr).toContain("Taken back: src/bad.ts:4 TS2304");
  });

  it("keeps the other fixes of the file with the error", async () => {
    const dir = makeProject({
      "src/main.ts":
        `${GUARD}import type { Show } from "typesugar";\nexport type S = Show<number>;\n` +
        `export type O = Ord<number>;\n` +
        `export const same = (e: Eq<number>): boolean => e.equals(1, 1);\n` +
        `export const wrong = same("not an Eq");\nexport type C = Clone<number>;\n`,
    });
    const { document } = await cliJson<FixDocument>(dir, "fix");
    expect(read(dir, "src/main.ts")).toMatch(/^import type \{ (?=.*Ord)(?=.*Clone)(?!.*Eq).* \}/m);
    expect(document.applied).toHaveLength(2);
    expect(document.rolledBack).toHaveLength(1);
    expect(document.rolledBack[0].reason).toContain("TS2345");
    expect(document.remaining.map((d) => d.code)).toEqual(["TS2304"]);
  });

  it("rewrites the removed names (TS9232), and check counts them", async () => {
    const main = (label: string, include: string) =>
      `${GUARD}import "@typesugar/std/syntax/do";\nimport { ${include} } from "typesugar";\n\n` +
      `const sums = ${label}: {\n  x << [1, 2];\n  y << [x * 10];\n}\nyield: { x + y }\n` +
      `const twice = (xs: number[]) => ${label}: { x << xs; } yield: { x * 2 }\n` +
      `console.log(sums, twice([4]), ${include}("./note.txt"));\n`;
    const dir = makeProject({ "src/main.ts": main("let", "includeText"), "src/note.txt": "hi" });
    const before = await cli(dir, "check");
    expect(before.status).toBe(1);
    expect(before.stderr.match(/error TS9232/g)).toHaveLength(2);
    expect(before.stderr).toContain(
      "🧊 2 removed forms: `typesugar fix --code TS9232` rewrites them where it can."
    );
    const { document, output } = await fixAndRun(dir, "src/main.ts", "--code", "TS9232");
    expect(read(dir, "src/main.ts")).toBe(main("seq", "includeStr"));
    expect(document.applied).toHaveLength(2);
    expect(output).toBe("[ 11, 22 ] [ 8 ] hi\n");
  });

  const usesOfEq =
    `${GUARD}import type { Show } from "typesugar";\nexport type S = Show<number>;\n` +
    `export type O = Ord<number>;\n` +
    `export const same = (e: Eq<number>, f: Eq<number>): boolean => e.equals(1, 1);\n` +
    `export const wrong = same("x", "y");\n` +
    ["A", "B", "C", "D", "E"].map((n) => `export type ${n} = Eq<${n}[]>;\n`).join("");

  it("tries the uses of one name as one fix", async () => {
    const dir = makeProject({ "src/main.ts": usesOfEq });
    const { document } = await cliJson<FixDocument>(dir, "fix");
    expect(read(dir, "src/main.ts")).toMatch(/^import type \{ (?=.*Ord)(?!.*Eq).* \}/m);
    expect(document.applied).toHaveLength(1);
    expect(document.rolledBack).toHaveLength(7);
    expect(document).toMatchObject({ limitReached: false, rounds: 3, untried: [] });
  });

  it("says which fixes it had no round left to try, and the error", async () => {
    const dir = makeProject({ "src/main.ts": usesOfEq });
    const { document } = await cliJson<FixDocument>(dir, "fix", "--max-rounds", "1");
    expect(document).toMatchObject({ applied: [], rolledBack: [], limitReached: true });
    expect(document.untried).toHaveLength(8);
    expect(document.untried[0].reason).toContain("TS2345");
    const text = await cli(dir, "fix", "--max-rounds", "1");
    expect(text.stderr).toContain("Still to try: src/main.ts:4 TS2304");
    expect(text.stderr).toContain("Stopped after 1 round; raise --max-rounds to continue.");
  });

  it("lists every fix left when it has to stop, with an error only for the suspects", async () => {
    const using = `${GUARD}import type { Show } from "typesugar";\nexport type S = Show<number>;\n`;
    const dir = makeProject({
      "src/good.ts": `${using}export type O = Ord<number>;\n`,
      "src/bad.ts":
        `${using}export const same = (e: Eq<number>): boolean => e.equals(1, 1);\n` +
        `export const wrong = same("x");\n`,
    });
    const { document } = await cliJson<FixDocument>(dir, "fix", "--max-rounds", "1");
    expect(document).toMatchObject({ applied: [], rolledBack: [], limitReached: true });
    expect(document.untried.map((u) => [u.file, u.reason?.slice(0, 10)])).toEqual([
      ["src/bad.ts", "src/bad.ts"],
      ["src/good.ts", undefined],
    ]);
    const text = await cli(dir, "fix", "--max-rounds", "1");
    expect(text.stderr).not.toContain("Nothing to fix");
    expect(text.stderr).toContain("Still to try: src/good.ts:4 TS2304");
    // Three rounds are all it takes: both fixes, the good one, the bad one.
    const all = await cliJson<FixDocument>(dir, "fix", "--max-rounds", "3");
    expect(all.document).toMatchObject({ limitReached: false, untried: [] });
    expect(all.document.applied.map((f) => f.file)).toEqual(["src/good.ts"]);
    expect(all.document.rolledBack.map((f) => f.file)).toEqual(["src/bad.ts"]);
  });

  it("keeps the only fix of the file with the error when another is to blame", async () => {
    const using = `${GUARD}import type { Show } from "typesugar";\nexport type S = Show<number>;\n`;
    const dir = makeProject({
      "src/b.ts": `${using}export type T = Eq<number>;\n`,
      "src/user.ts":
        `${using}import type { T } from "./b.js";\nexport type O = Ord<number>;\n` +
        `export const t: T = "not an Eq";\n`,
    });
    const { document } = await cliJson<FixDocument>(dir, "fix");
    expect(document.applied.map((f) => f.file)).toEqual(["src/user.ts"]);
    expect(document.rolledBack.map((f) => f.file)).toEqual(["src/b.ts"]);
  });

  it("finds the fix that adds an error in a file no fix touched", async () => {
    const using = (name: string) =>
      `${GUARD}import type { Show } from "typesugar";\nexport type S = Show<number>;\n` +
      `export type T = ${name}<number>;\n`;
    const dir = makeProject({
      "src/a.ts": using("Ord"),
      "src/b.ts": using("Eq"),
      "src/c.ts": using("Clone"),
      "src/user.ts": `${GUARD}import type { T } from "./b.js";\nexport const t: T = "not an Eq";\n`,
    });
    const { document } = await cliJson<FixDocument>(dir, "fix");
    expect(document.applied.map((a) => a.file).sort()).toEqual(["src/a.ts", "src/c.ts"]);
    expect(document.rolledBack).toMatchObject([{ file: "src/b.ts", id: "add-import" }]);
    expect(document.rolledBack[0].reason).toMatch(/^src\/user\.ts.*TS2322/);
  });

  it("only offers operator syntax where a string is added to the same type (TS9804)", async () => {
    const dir = makeProject({
      "src/main.ts":
        `${GUARD}import { complex } from "@typesugar/math";\nconst z = complex(3, 4);\n` +
        `// @ts-expect-error\nexport const u = z + z;\nexport const t = z + "!";\n`,
    });
    await expectOnlyOffered(dir, "src/main.ts", "activate-operator-syntax");
  });

  it("only offers to import for a @derive that may be another tool's (TS9060)", async () => {
    const tagged =
      `/** @derive(Debug) handled by our own generator */\n` + `export interface P { x: number }\n`;
    const dir = makeProject({
      "src/theirs.ts":
        `${GUARD}import { comptime } from "typesugar";\n${tagged}` +
        `export const n = comptime(() => 1);\n`,
      "src/ours.ts":
        `${GUARD}import type { Eq } from "typesugar";\n` +
        `/** @derive(Eq, Debug) */\nexport interface Q { x: number }\n`,
    });
    await expectOnlyOffered(dir, "src/theirs.ts", "add-import");
    expect(read(dir, "src/ours.ts")).toContain("import type { Eq, Debug }");
  });

  it("only offers an instance that would serve another type too (TS9009)", async () => {
    const twins = `interface A { x: number }\ninterface B { x: number }\n`;
    const dir = makeProject({
      "src/twin.ts":
        `${SHOW}${twins}export const fa = (a: A) => summon<Show<A>>().show(a);\n` +
        `export const fb = (b: B) => summon<Show<B>>().show(b);\n`,
      "src/optional.ts":
        `${EQ}interface A { x: number }\ninterface B { x: number; y?: number }\n` +
        `export const fa = (a: A) => summon<Eq<A>>().equals(a, a);\n` +
        `export const fb = (a: B, b: B) => summon<Eq<B>>().equals(a, b);\n`,
      "src/const.ts":
        `${SHOW}${twins}const showA = summon<Show<A>>();\nexport const a = showA.show({ x: 1 });\n` +
        `export const fb = (b: B) => summon<Show<B>>().show(b);\n`,
      "src/implicit.ts":
        `${GUARD}import { implicit, type Show } from "typesugar";\n${twins}` +
        `function p<T>(v: T, S: Show<T> = implicit()): string { return S.show(v); }\n` +
        `export const fa = (a: A) => p(a);\nexport const fb = (b: B) => p(b);\n`,
      "src/field.ts":
        `${EQ}${twins}/** @derive(Eq) */\nexport interface Outer { b: B }\n` +
        `export const fa = (a: A) => summon<Eq<A>>().equals(a, a);\n`,
      "src/alone.ts":
        `${SHOW}interface A { x: number }\ninterface C { y: number }\n` +
        `export const fa = (a: A) => summon<Show<A>>().show(a);\n` +
        `export const fc = (c: C) => summon<Show<C>>().show(c);\n`,
      "src/main.ts":
        `import { fa, fb } from "./twin.js";\nimport * as optional from "./optional.js";\n` +
        `console.log(fa({ x: 1 }), fb({ x: 2 }), optional.fb({ x: 1, y: 1 }, { x: 1, y: 2 }));\n`,
    });
    const output = `A(x = 1) B(x = 2) false\n`;
    expect((await cli(dir, "run", "src/main.ts")).stdout).toBe(output);
    const { document } = await cliJson<FixDocument>(dir, "fix");
    expect(new Set(document.applied.map((a) => a.file))).toEqual(new Set(["src/alone.ts"]));
    expect(document.applied).toHaveLength(2);
    const offered = document.remaining.filter((d) => d.fixes.some((f) => !f.safe));
    expect(new Set(offered.map((d) => d.file))).toEqual(
      new Set(["twin", "optional", "const", "implicit", "field"].map((f) => `src/${f}.ts`))
    );
    expect((await cli(dir, "run", "src/main.ts")).stdout).toBe(output);
  });

  it("sees an import cycle through import = require and require (TS9009)", async () => {
    const main = (other: string) =>
      `${SHOW}import { b } from "./${other}.cjs";\nexport interface P { x: number }\n` +
      `export function text(p: P): string { return summon<Show<P>>().show(p); }\nconsole.log(b);\n`;
    const early = `export const b = m.text({ x: 1 });\n`;
    const dir = makeProject(
      {
        "src/equals.cts": main("equals-b"),
        "src/equals-b.cts": `import m = require("./equals.cjs");\n${early}`,
        "src/exported.cts": main("exported-b"),
        "src/exported-b.cts": `export import m = require("./exported.cjs");\n${early}`,
        "src/call.cts": main("call-b"),
        "src/call-b.cts": `const m = require("./call.cjs");\n${early}`,
        "src/js.cts": main("js-b"),
        "src/js-b.cjs": `const m = require("./js.cjs");\nexports.b = m.text({ x: 1 });\n`,
        "src/js-b.d.cts": `export declare const b: string;\n`,
        // A stylesheet imports nothing.
        "src/style.cts":
          `${SHOW}import "./style.css";\nexport interface P { x: number }\n` +
          `export function text(p: P): string { return summon<Show<P>>().show(p); }\n`,
        // Loaded when b() runs, after both files.
        "src/dynamic.cts": main("dynamic-b"),
        "src/dynamic-b.cts": `export const b = () => import("./dynamic.cjs");\n`,
      },
      {
        types: ["node"],
        module: "NodeNext",
        moduleResolution: "NodeNext",
        noUncheckedSideEffectImports: false,
      }
    );
    const { document } = await cliJson<FixDocument>(dir, "fix");
    const applied = document.applied.map((a) => a.file).sort();
    expect(applied).toEqual(["src/dynamic.cts", "src/style.cts"]);
    expect(document.remaining.map((d) => [d.file, d.fixes.map((f) => f.safe)]).sort()).toEqual([
      ["src/call.cts", [false]],
      ["src/equals.cts", [false]],
      ["src/exported.cts", [false]],
      ["src/js.cts", [false]],
    ]);
  });

  it("offers every module a missing name could come from (TS2304)", async () => {
    const use =
      `${GUARD}import { comptime } from "typesugar";\nexport const n = comptime(() => 1);\n` +
      `export type E = Either<string, number>;\n`;
    const offers = async (files: Record<string, string>) => {
      const dir = makeProject({ ...files, "src/main.ts": use + (files["src/main.ts"] ?? "") });
      const { document } = await cliJson<FixDocument>(dir, "fix");
      expect(document.applied).toEqual([]);
      const { fixes } = document.remaining.find((d) => d.file === "src/main.ts")!;
      expect(fixes.filter((f) => f.safe || f.preferred)).toEqual([]);
      return fixes.map((f) => /from "(.*)"/.exec(f.description)![1]);
    };
    const [named, star, own, declared, imported] = await Promise.all([
      offers({ "src/prelude.ts": `export { Either, Option } from "effect";\n` }),
      offers({ "src/prelude.ts": `export * from "effect";\n` }),
      offers({
        "src/main.ts": `import { Effect } from "effect";\nexport const e = Effect.void;\n`,
      }),
      offers({
        "src/types.d.ts": `export type Either<A, B> = { a: A } | { b: B };\nexport type Id = string;\n`,
        "src/use.ts": `import type { Id } from "./types.js";\nexport type U = Id;\n`,
      }),
      offers({
        "src/types.d.ts": `import type { Either } from "not-installed";\nexport type G = Either;\n`,
      }),
    ]);
    expect(named).toEqual(["@typesugar/fp", "./prelude", "effect"]);
    expect(star).toEqual(named);
    expect(own).toEqual(["@typesugar/fp", "effect"]);
    expect(declared).toEqual(["@typesugar/fp", "./types.js"]);
    expect(imported).toEqual(["@typesugar/fp"]);
  });

  it("imports a type-only name alike under Bundler and NodeNext (TS2304)", async () => {
    const files = {
      "src/a.ts": `${GUARD}import type { Clone } from "typesugar";\nexport type C = Clone<number>;\n`,
      "src/b.ts":
        `${GUARD}import type { Eq } from "typesugar";\nexport type C = Clone<number>;\n` +
        `export type E = Eq<number>;\n`,
    };
    const nodeNext = { module: "NodeNext", moduleResolution: "NodeNext" };
    for (const dir of [makeProject(files), makeProject(files, nodeNext)]) {
      const { document } = await cliJson<FixDocument>(dir, "fix");
      expect(document.remaining).toEqual([]);
      expect(read(dir, "src/b.ts")).toContain(`import type { Eq, Clone } from "typesugar";`);
    }
  });

  it("only offers an export of a package that any word may name (TS2304)", async () => {
    const dir = makeProject({
      "src/other.ts": `import { Some } from "@typesugar/fp";\nexport const s = Some(1);\n`,
      "src/main.ts":
        `${GUARD}import { comptime } from "typesugar";\nexport const n = comptime(() => 1);\n` +
        `export const v = isValid;\n`,
    });
    await expectOnlyOffered(dir, "src/main.ts", "add-import");
  });

  it("writes nothing when a file changed after the check read it", async () => {
    const source =
      `${GUARD}import { comptime } from "typesugar";\n` +
      `export const n = comptime(() => 1);\nexport type E = Eq<number>;\n`;
    const dir = makeProject({ "src/main.ts": source });
    const file = path.join(dir, "src", "main.ts");
    const edited = `// Added while fix was running.\n${source}`;
    // The first check changes the file as it exits.
    write(
      dir,
      "race.cjs",
      `const fs = require("fs");\n` +
        `if (process.argv[2] === "check") process.on("exit", () => ` +
        `fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(edited)}));\n`
    );
    const env = { NODE_OPTIONS: `--require ${path.join(dir, "race.cjs")}` };
    const { document, status } = await cliJsonWith<FixDocument>(env, dir, "fix");
    expect(status).toBe(1);
    expect(document).toMatchObject({ ok: false, applied: [], changedFiles: [] });
    expect(document.remaining[0].message).toContain("src/main.ts changed while");
    expect(read(dir, "src/main.ts")).toBe(edited);
  });

  it("takes back a fix whose new error reads like one that was there", async () => {
    const dir = makeProject({
      "src/main.ts":
        `${GUARD}import type { Show } from "typesugar";\nexport type S = Show<number>;\n` +
        `export const old = (e: import("typesugar").Eq<number>): boolean => e.equals(1, 1);\n` +
        `export const same = (e: Eq<number>): boolean => e.equals(1, 1);\n` +
        `export const a = old("not an Eq"), b = same("not an Eq");\n`,
    });
    const before = read(dir, "src/main.ts");
    const { document } = await cliJson<FixDocument>(dir, "fix");
    expect(read(dir, "src/main.ts")).toBe(before);
    expect(document.applied).toEqual([]);
    expect(document.rolledBack).toMatchObject([{ id: "add-import" }]);
    expect(document.remaining.map((d) => d.code)).toEqual(["TS2304", "TS2345"]);
  });

  it("only offers operator syntax where an operand may be any type (TS9804)", async () => {
    const file = (rest: string) =>
      `${GUARD}import { complex, type Complex } from "@typesugar/math";\nconst z = complex(3, 4);\n` +
      `// @ts-expect-error\nexport const w = z + z;\n${rest}`;
    const dir = makeProject({
      "src/any.ts": file(`const a: any = "q";\nexport const s = a + z;\n`),
      "src/generic.ts": file(
        `// @ts-expect-error\nexport const f = <T>(v: T, k: Complex) => v + k;\n`
      ),
      "src/append.ts": file(`export let s = "a";\ns += z;\n`),
      "src/alone.ts": file(``).replace("// @ts-expect-error\n", ""),
    });
    const { document } = await cliJson<FixDocument>(dir, "fix");
    expect(document.applied.map((a) => a.file)).toEqual(["src/alone.ts"]);
    for (const name of ["any", "generic", "append"]) {
      const offered = document.remaining.filter((d) => d.file === `src/${name}.ts`);
      expect(offered.flatMap((d) => d.fixes.map((f) => f.id))).toContain(
        "activate-operator-syntax"
      );
    }
  });

  it("keeps the import of a summon that is exported or a shorthand property (TS9009)", async () => {
    const use = `interface P { x: number }\nexport const f = (p: P): string => summon<Show<P>>().show(p);\n`;
    const dir = makeProject({
      "src/exported.ts": `${SHOW}${use}export { summon };\n`,
      "src/shorthand.ts": `${SHOW}${use}export const h = { summon };\n`,
    });
    const { document } = await cliJson<FixDocument>(dir, "fix");
    // Using `summon` as a value is an error of its own, which the fix leaves.
    const { rolledBack, remaining, applied } = document;
    expect(rolledBack).toEqual([]);
    expect(remaining.map(({ code, file }) => [code, file])).toEqual([
      ["TS9236", "src/shorthand.ts"],
    ]);
    expect(applied).toHaveLength(2);
    for (const file of ["src/exported.ts", "src/shorthand.ts"]) {
      expect(read(dir, file)).toMatch(/import \{[^}]*\bsummon\b[^}]*\} from "typesugar"/);
    }
  });

  describe("when a file can't be written", () => {
    const uses = `${SHOW}interface P { x: number }\nexport const f = (p: P): string => summon<Show<P>>().show(p);\n`;

    // The administrator may write to a read-only file.
    it.skipIf(process.getuid?.() === 0)("writes none of them", async () => {
      const dir = makeProject({ "src/a.ts": uses, "src/b.ts": uses });
      fs.chmodSync(path.join(dir, "src", "b.ts"), 0o444);
      const { document, status } = await cliJson<FixDocument>(dir, "fix");
      expect(status).toBe(1);
      expect(document).toMatchObject({ ok: false, applied: [], changedFiles: [] });
      expect(document.remaining[0].message).toContain("Nothing was written");
      expect([read(dir, "src/a.ts"), read(dir, "src/b.ts")]).toEqual([uses, uses]);
    });

    it("restores those already written, or names them", async () => {
      // The disk fails at the second file; with STUCK, at restoring the first too.
      const preload =
        `const fs = require("fs"), write = fs.writeFileSync;\nlet failed = false;\n` +
        `fs.writeFileSync = (file, ...rest) => {\n` +
        `  if (String(file).endsWith("b.ts")) { failed = true; throw new Error("disk full"); }\n` +
        `  if (failed && process.env.STUCK) throw new Error("disk full");\n` +
        `  return write(file, ...rest);\n};\n`;
      const run = async (stuck: string) => {
        const dir = makeProject({ "src/a.ts": uses, "src/b.ts": uses, "disk.cjs": preload });
        const env = { NODE_OPTIONS: `--require ${path.join(dir, "disk.cjs")}`, STUCK: stuck };
        const { document } = await cliJsonWith<FixDocument>(env, dir, "fix");
        expect(document.ok).toBe(false);
        expect(read(dir, "src/b.ts")).toBe(uses);
        return { document, a: read(dir, "src/a.ts") };
      };
      const [restored, stuck] = await Promise.all([run(""), run("1")]);
      expect(restored).toMatchObject({ a: uses, document: { applied: [], changedFiles: [] } });
      expect(stuck.a).not.toBe(uses);
      expect(stuck.document.changedFiles).toEqual(["src/a.ts"]);
    });
  });

  it("says that a tsconfig with only references checks nothing", async () => {
    const dir = makeProject({ "src/a.ts": `export const n: string = 1;\n` });
    fs.renameSync(path.join(dir, "tsconfig.json"), path.join(dir, "tsconfig.lib.json"));
    write(
      dir,
      "tsconfig.json",
      JSON.stringify({ files: [], references: [{ path: "./tsconfig.lib.json" }] })
    );
    const [check, fix, text] = await Promise.all([
      cliJson(dir, "check"),
      cliJson<FixDocument>(dir, "fix"),
      cli(dir, "check"),
    ]);
    expect([check.status, fix.status, text.status]).toEqual([0, 0, 0]);
    for (const d of [check.document.diagnostics, fix.document.remaining]) {
      expect(d).toMatchObject([{ severity: "warning", code: null }]);
      expect(d[0].message).toContain("tsconfig.lib.json");
    }
    expect(text.stdout + text.stderr).toContain("Nothing was checked");
  });

  it("prints a document for a run that can't start", async () => {
    const dir = makeProject({ "src/a.ts": `export {};\n` });
    const { document, status } = await cliJson<FixDocument>(dir, "fix", "--bogus");
    expect(status).toBe(1);
    expect(document).toMatchObject({ command: "fix", ok: false, applied: [], changedFiles: [] });
    expect(document.remaining[0].message).toContain("--bogus");
  });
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
    expect(document.entries[0].explanation).not.toMatch(/\{\w+\}/);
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

describe.skipIf(!hasBuild)("values without an @impl tag (PEP-073)", { timeout: TIMEOUT }, () => {
  // remove-in 0.7.0: this test, with TS9054
  it("tags those of a project that was written for 0.5.0, which then does what it did", async () => {
    const dir = makeProject({
      "src/money.ts": `import "typesugar/required";
import { derive } from "typesugar";
import type { Eq } from "@typesugar/std";

/** @derive(Eq) */
export interface Money { cents: number; currency: string }
export class Item { constructor(readonly name: string, readonly price: number) {} }
export const eqItem: Eq<Item> = {
  equals: (a, b) => a.name === b.name,
  notEquals: (a, b) => a.name !== b.name,
};
`,
      "src/main.ts": `import "typesugar/required";
import "@typesugar/std/syntax/do";
import "@typesugar/std/syntax/eq/ops";
import { derive, extend, implicit, summon } from "typesugar";
import { eqString, match, type Destructure, type Eq, type FlatMap, type Show } from "@typesugar/std";
import { Item, type Money } from "./money.js";

const eqAs = <A>(key: (a: A) => unknown): Eq<A> => ({
  equals: (a, b) => key(a) === key(b),
  notEquals: (a, b) => key(a) !== key(b),
});
const caseless: Eq<string> = eqAs((text) => text.toLowerCase());
const eqCents: Eq<Money> = eqAs((money) => money.cents);
const showItem: Show<Item> = { show: (item) => \`<\${item.name}>\` };

class Box<A> {
  constructor(readonly value: A) {}
  map<B>(f: (a: A) => B): Box<B> { return new Box(f(this.value)); }
  flatMap<B>(f: (a: A) => Box<B>): Box<B> { return f(this.value); }
}
const flatMapBox: FlatMap<Box<unknown>> = {} as FlatMap<Box<unknown>>;
const destructureBox: Destructure<typeof Box, Box<number> | string, number> = {
  extract: (box) => (box instanceof Box ? box.value : undefined),
};

/** @derive(Eq) */
interface Line { item: Item; total: Money }

const same = <A>(a: A, b: A, E: Eq<A> = implicit()): boolean => E.equals(a, b);
const tea = new Item("tea", 1), dearTea = new Item("tea", 2);
const aud: Money = { cents: 100, currency: "AUD" }, nzd: Money = { cents: 100, currency: "NZD" };

console.log("summon", summon<Eq<string>>().equals("A", "a"), summon<Eq<Money>>().equals(aud, nzd));
console.log("implicit", same("A" as string, "a"), same(aud, nzd));
console.log("operators", tea === dearTea, tea !== dearTea, aud === nzd);
console.log("method", extend(tea).show());
console.log("derived", summon<Eq<Line>>().equals({ item: tea, total: aud }, { item: dearTea, total: nzd }));
console.log("seq", seq: { a << new Box(1); b << new Box(a + 1); } yield: a + b);
console.log("match", match(new Box(7) as Box<number> | string).case(Box(n)).then(n).else(0));
`,
    });
    const before = [read(dir, "src/money.ts"), read(dir, "src/main.ts")].join("\n");
    const { document, output } = await fixAndRun(dir, "src/main.ts");
    // What the published 0.5.0 prints for the project as it was.
    expect(output).toBe(`summon true true
implicit true true
operators true false true
method <tea>
derived true
seq _Box { value: 3 }
match 7
`);
    expect(new Set(document.applied.map((a) => a.id))).toEqual(new Set(["add-impl-tag"]));
    const after = [read(dir, "src/money.ts"), read(dir, "src/main.ts")].join("\n");
    expect(after.replace(/^\/\*\* @impl \*\/\n/gm, "")).toBe(before);
    expect(after.match(/^\/\*\* @impl \*\/\n(export )?const \w+/gm)).toHaveLength(6);
  });

  it("leaves the choice between two of them, and a package as it is", async () => {
    const dir = makeProject({
      "src/main.ts":
        `import "typesugar/required";\nimport { summon } from "typesugar";\nimport type { Eq } from "@typesugar/std";\n` +
        `import { type Tick } from "clock";\nexport interface Item { name: string; run: () => void }\n` +
        `const byName: Eq<Item> = { equals: (a, b) => a.name === b.name, notEquals: (a, b) => a.name !== b.name };\n` +
        `const never: Eq<Item> = { equals: () => false, notEquals: () => true };\n` +
        `export const all = [byName, never], one = summon<Eq<Item>>(), two = summon<Eq<Tick>>();\n`,
    });
    addPackage(dir, "clock", {
      "index.d.ts":
        `import type { Eq } from "@typesugar/std";\nexport interface Tick { at: number; run: () => void }\n` +
        `export declare const eqTick: Eq<Tick>;\n`,
      "index.js": `export const eqTick = {};\n`,
    });
    const { document } = await cliJson(dir, "check");
    expect(document.diagnostics.map((d) => [d.code, d.help, d.fixes])).toEqual([
      ["TS9001", "Tag the one to use: write /** @impl */ above it", []],
      ["TS9001", "Declare it here: /** @impl */ const myEqTick: Eq<Tick> = eqTick;", []],
    ]);
  });

  it("says to update a package of typesugar's own from before the tag", async () => {
    const dir = makeProject({
      "src/main.ts":
        `import "typesugar/required";\nimport { summon } from "typesugar";\nimport { eqDate, type Eq } from "@typesugar/std";\n` +
        `export const all = [eqDate, summon<Eq<Date>>()];\n`,
    });
    const std = {
      "index.d.ts":
        `/** @typeclass */\nexport interface Eq<A> { equals(a: A, b: A): boolean; notEquals(a: A, b: A): boolean }\n` +
        `export declare const eqDate: Eq<Date>;\n`,
      "index.js": `export const eqDate = {};\n`,
    };
    addPackage(dir, "@typesugar/std", std, "0.5.0");
    const { document } = await cliJson(dir, "check");
    expect(document.diagnostics.map((d) => [d.code, d.help, d.fixes])).toEqual([
      ["TS9001", "Update @typesugar/std to its latest version", []],
    ]);
  });
});
