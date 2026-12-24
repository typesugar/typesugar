/**
 * `typesugar fix --code TS9232` on a project that uses every removed form
 * (PEP-070, `fixtures/retired-forms`), with the built CLI: what it rewrites,
 * and what it leaves to a person.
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

/** The errors for removed forms. TypeScript has more, about what they no longer declare. */
async function check(): Promise<JsonDiagnostic[]> {
  const { diagnostics } = JSON.parse((await cli("check", "--check=expanded", "--json")).stdout);
  return diagnostics.filter((d: JsonDiagnostic) => d.code === "TS9232");
}

const fix = async () => JSON.parse((await cli("fix", "--code", "TS9232", "--json")).stdout);

/** What the scanner that keeps retired forms out of the docs, which has lists of its own, finds. */
const scanned = () => {
  const files = fs.readdirSync(path.join(dir, "src")).filter((f) => f.endsWith(".ts"));
  return scan(
    dir,
    files.map((f) => path.join("src", f))
  );
};

/** Each file with the retired names in it: a name is reported once per file. */
const names = (found: Array<{ file: string; form: string }>) => {
  const name = (form: string) => /use extension|@?[\w.]+/.exec(form)![0];
  return [...new Set(found.map((f) => `${path.basename(f.file)}: ${name(f.form)}`))].sort();
};

const lines = (diagnostics: JsonDiagnostic[]) =>
  diagnostics.map((d) => `${path.basename(d.file!, ".ts")}: ${d.message}`).sort();

describe.skipIf(!fs.existsSync(cliPath))("a project that uses every removed form", () => {
  let before: JsonDiagnostic[];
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
    before = await check();
    foundBefore = scanned();
    fixed = await fix();
  }, TIMEOUT);

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("each is an error that says what to write", () => {
    expect(lines(before)).toEqual([
      "account: `@contract` was removed: delete it, the `requires:` and `ensures:` blocks are enough",
      "account: `@contract` was removed: delete it, the `requires:` and `ensures:` blocks are enough",
      "checks: `@laws` was removed: write `laws(instance, myLaws, { arbitrary })` in a test file",
      "checks: `@mock` was removed: write `mock<T>()`",
      "checks: `@testCases` was removed: write `testCases(test, [[…], […]])` after the function",
      "checks: `@verifyLaws` was removed: write `laws(instance, myLaws, { arbitrary })` in a test file",
      "comprehensions: `all:` was removed: write `par:`",
      "comprehensions: `let:` was removed: write `seq:`",
      'extensions: `"use extension"` was removed: delete it, it had no effect',
      "extensions: `registerExtension` was removed: write `/** @extension */` on the declaration",
      "extensions: `registerExtensions` was removed: write `/** @extension */` on the declaration",
      'greeting: `@cfgAttr` as a decorator was removed: write `/** @cfgAttr("!tracing") */`',
      "greeting: `includeText` was removed: write `includeStr`",
      "people: `@derive` as a decorator was removed: write `/** @derive(Eq, Clone) */`",
      "people: `@deriving` was removed: write `@derive`",
      "people: `@impl` as a decorator was removed: write `/** @impl Show<Person> */`",
      "people: `@instance` was removed: write `@impl`",
      "people: `@typeclass` as a decorator was removed: write `/** @typeclass */`",
      "saved: `@codec` as a decorator was removed: write `/** @codec(2) */`",
      'saved: `@defaultValue` as a decorator was removed: write `/** @defaultValue("light") */`',
      'saved: `@renamed` as a decorator was removed: write `/** @renamed(2, "caption") */`',
      "saved: `@since` as a decorator was removed: write `/** @since(2) */`",
      "services: `@layer` was removed: write `layer<Service, [Requires]>(impl)` around the implementation",
      "services: `@layer` was removed: write `layer<Service, [Requires]>(impl)` around the implementation",
      "services: `@service` as a decorator was removed: write `/** @service */`",
      "services: `@service` as a decorator was removed: write `/** @service */`",
      "shapes: `match(value, { … })` was removed: write `match(value).case(…).then(…)`",
      "shapes: `match(value, { … })` was removed: write `match(value).case(…).then(…)`",
      "shapes: `match(value, { … })` was removed: write `match(value).case(…).then(…)`",
    ]);
  });

  it("the docs' scanner finds the same forms", () => {
    const warned = before.map((d) => ({ file: d.file!, form: d.message }));
    expect(names(foundBefore)).toEqual(names(warned));
  });

  it(
    "fix leaves what a person has to decide, with the form to write",
    async () => {
      expect(fixed.rolledBack).toEqual([]);
      const left = await check();
      expect(lines(left)).toEqual([
        "account: `@contract` was removed: delete it, the `requires:` and `ensures:` blocks are enough",
        "account: `@contract` was removed: delete it, the `requires:` and `ensures:` blocks are enough",
        "checks: `@laws` was removed: write `laws(instance, myLaws, { arbitrary })` in a test file",
        "checks: `@mock` was removed: write `mock<T>()`",
        "checks: `@testCases` was removed: write `testCases(test, [[…], […]])` after the function",
        "checks: `@verifyLaws` was removed: write `laws(instance, myLaws, { arbitrary })` in a test file",
        "extensions: `registerExtension` was removed: write `/** @extension */` on the declaration",
        "extensions: `registerExtensions` was removed: write `/** @extension */` on the declaration",
        "services: `@layer` was removed: write `layer<Service, [Requires]>(impl)` around the implementation",
        "services: `@layer` was removed: write `layer<Service, [Requires]>(impl)` around the implementation",
        "shapes: `match(value, { … })` was removed: write `match(value).case(…).then(…)`",
        "shapes: `match(value, { … })` was removed: write `match(value).case(…).then(…)`",
        "shapes: `match(value, { … })` was removed: write `match(value).case(…).then(…)`",
      ]);
      for (const d of left) expect(d.help).toBeTruthy();
      const at = (file: string, line: number) => `${path.basename(file)}:${line}`;
      // The scanner reports a removed function where it is called, too.
      const reported = new Set(left.map((d) => at(d.file!, d.start!.line)));
      const found = scanned().filter((f) => !/^registerExtension/.test(f.form));
      expect(found.filter((f) => !reported.has(at(f.file, f.line)))).toEqual([]);
    },
    TIMEOUT
  );

  it(
    "a second fix changes nothing",
    async () => {
      expect(fixed.changedFiles.length).toBeGreaterThan(0);
      expect((await fix()).changedFiles).toEqual([]);
    },
    TIMEOUT
  );
});
