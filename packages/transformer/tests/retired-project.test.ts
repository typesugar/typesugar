/**
 * `typesugar fix --code TS9232` on a project that uses every retired form
 * (PEP-070 Wave 3, `fixtures/retired-forms`), with the built CLI: what it
 * rewrites, what it leaves to a person, and that the program does the same.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { check as scan } from "../../../scripts/one-form.mjs";
import type { JsonDiagnostic } from "../src/json-output.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(here, "..", "dist", "cli.js");
const TIMEOUT = 240_000;

let dir: string;

/** Not spawnSync: a blocked worker can't answer vitest, which then reports an error. */
function cli(...args: string[]) {
  const child = spawn(process.execPath, [cliPath, ...args], {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: TIMEOUT,
  });
  const out = { stdout: "", stderr: "" };
  child.stdout.setEncoding("utf-8").on("data", (text: string) => (out.stdout += text));
  child.stderr.setEncoding("utf-8").on("data", (text: string) => (out.stderr += text));
  return new Promise<typeof out>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", () => resolve(out));
  });
}

/** The expanded program has the names that `@mock`, `@service` and `@codec` declare. */
async function check(): Promise<JsonDiagnostic[]> {
  return JSON.parse((await cli("check", "--check=expanded", "--json")).stdout).diagnostics;
}

const fix = async () => JSON.parse((await cli("fix", "--code", "TS9232", "--json")).stdout);

/** What the program prints. */
const run = async () => JSON.parse((await cli("run", "src/main.ts")).stdout);

/** What the scanner that keeps retired forms out of the docs, which has lists of its own, finds. */
const scanned = () => {
  // `typesugar run` keeps a cache there too.
  const files = fs.readdirSync(path.join(dir, "src")).filter((f) => f.endsWith(".ts"));
  return scan(
    dir,
    files.map((f) => path.join("src", f))
  );
};

/** Each file with the retired names in it: a warning for a name comes once per file. */
const names = (found: Array<{ file: string; form: string }>) => {
  const name = (form: string) => /use extension|@?[\w.]+/.exec(form)![0];
  return [...new Set(found.map((f) => `${path.basename(f.file)}: ${name(f.form)}`))].sort();
};

const lines = (diagnostics: JsonDiagnostic[]) =>
  diagnostics.map((d) => `${path.basename(d.file!, ".ts")}: ${d.message}`).sort();

describe.skipIf(!fs.existsSync(cliPath))("a project that uses every retired form", () => {
  let before: { diagnostics: JsonDiagnostic[]; result: Record<string, unknown> };
  let foundBefore: ReturnType<typeof scanned>;
  let fixed: { changedFiles: string[]; rolledBack: unknown[] };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-retired-"));
    fs.cpSync(path.join(here, "fixtures", "retired-forms"), path.join(dir, "src"), {
      recursive: true,
    });
    fs.symlinkSync(path.join(here, "../../../node_modules"), path.join(dir, "node_modules"), "dir");
    const compilerOptions = {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      skipLibCheck: true,
      types: ["node"],
    };
    const files = {
      "tsconfig.json": { compilerOptions, include: ["src"] },
      "package.json": { private: true, type: "module", typesugar: { requiredGuard: "off" } },
    };
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), JSON.stringify(content));
    }
    before = { diagnostics: await check(), result: await run() };
    foundBefore = scanned();
    fixed = await fix();
  }, TIMEOUT);

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("each is a warning, and nothing else is wrong", () => {
    expect(lines(before.diagnostics)).toEqual([
      "account: `@contract` is a retired form: delete it, the `requires:` and `ensures:` blocks are enough",
      "checks: `@laws` is a retired form: write `laws(sum, () => [], { arbitrary })` in a test file",
      "checks: `@mock` is a retired form: write `const mockUsers = mock<Users>();`",
      "checks: `@testCases` is a retired form: write `testCases(areDifferent, [[…], […]])` after the function",
      "checks: `@verifyLaws` is a retired form: write `laws(product, monoidLaws, { arbitrary })` in a test file",
      "comprehensions: `all:` is a retired form: write `par:`",
      "comprehensions: `let:` is a retired form: write `seq:`",
      'extensions: `"use extension"` is a retired form: delete it, it has no effect',
      "extensions: `registerExtension` is a retired form: write `/** @extension */` on the declaration",
      "extensions: `registerExtensions` is a retired form: write `/** @extension */` on the declaration",
      'greeting: `@cfgAttr` as a decorator is a retired form: write `/** @cfgAttr("!tracing") */`',
      "greeting: `includeText` is a retired form: write `includeStr`",
      "people: `@derive` as a decorator is a retired form: write `/** @derive(Eq, Clone) */`",
      "people: `@deriving` is a retired form: write `@derive`",
      "people: `@impl` as a decorator is a retired form: write `/** @impl Show<Person> */`",
      "people: `@instance` is a retired form: write `@impl`",
      "people: `@typeclass` as a decorator is a retired form: write `/** @typeclass */`",
      "saved: `@codec` as a decorator is a retired form: write `/** @codec(2) */`",
      'saved: `@defaultValue` as a decorator is a retired form: write `/** @defaultValue("light") */`',
      'saved: `@renamed` as a decorator is a retired form: write `/** @renamed(2, "caption") */`',
      "saved: `@since` as a decorator is a retired form: write `/** @since(2) */`",
      "services: `@layer` is a retired form: write `layer<Clock>(…)`",
      "services: `@layer` is a retired form: write `layer<Log, [Clock]>(…)`",
      "services: `@service` as a decorator is a retired form: write `/** @service */`",
      "services: `@service` as a decorator is a retired form: write `/** @service */`",
      "shapes: `match(value, { … })` is a retired form: write `match(value).case(…).then(…)`",
      "shapes: `match(value, { … })` is a retired form: write `match(value).case(…).then(…)`",
      "shapes: `match(value, { … })` is a retired form: write `match(value).case(…).then(…)`",
    ]);
    expect(before.diagnostics.filter((d) => d.code !== "TS9232")).toEqual([]);
  });

  it("the docs' scanner finds the same forms", () => {
    const warned = before.diagnostics.map((d) => ({ file: d.file!, form: d.message }));
    expect(names(foundBefore)).toEqual(names(warned));
  });

  it(
    "fix leaves what a person has to decide, with the form to write",
    async () => {
      expect(fixed.rolledBack).toEqual([]);
      const left = await check();
      expect(lines(left)).toEqual([
        "checks: `@laws` is a retired form: write `laws(sum, () => [], { arbitrary })` in a test file",
        "checks: `@verifyLaws` is a retired form: write `laws(product, monoidLaws, { arbitrary })` in a test file",
        "services: `@layer` is a retired form: write `layer<Log, [Clock]>(…)`",
        "shapes: `match(value, { … })` is a retired form: write `match(value).case(…).then(…)`",
      ]);
      for (const d of left) expect(d.help).toBeTruthy();
      expect(scanned().map((f) => `${path.basename(f.file)}:${f.line}`)).toEqual(
        left.map((d) => `${path.basename(d.file!)}:${d.start!.line}`).sort()
      );
    },
    TIMEOUT
  );

  it(
    "the program does the same, and a second fix changes nothing",
    async () => {
      expect(before.result).toMatchObject({
        halved: 5,
        corners: [0, 4, 0],
        withdrawn: [6, expect.stringMatching(/amount <= this\.balance/)],
        tests: [
          [expect.any(String), "no error: undefined"],
          [expect.any(String), "no error: undefined"],
        ],
      });
      expect(await run()).toEqual(before.result);
      expect(fixed.changedFiles.length).toBeGreaterThan(0);
      expect((await fix()).changedFiles).toEqual([]);
    },
    TIMEOUT
  );
});
