/**
 * A library with its own `@opaque` type, built to JavaScript and `.d.ts` by
 * `typesugar build` and by tsup's `withTypesugar` (PEP-060 item 3 W2).
 *
 * The expansion erases `Meters(3)` to `3` and `Some(x)` to `x`, so the
 * expanded program declarations are emitted from would infer `number` and
 * `Meters | null`. Each erasure asserts the type the source had (`(3 satisfies
 * number) as unknown as Meters`), so the declarations say `Meters` and
 * `Option<Meters>` as written, and the JavaScript is the erased value.
 *
 * The declarations are compared byte for byte with golden files in
 * `fixtures/library-opaque/golden/`; a consumer then uses the type from the
 * published `.d.ts` and checks clean under `--check=expanded`. To update the
 * goldens after an intended change, run with `UPDATE_GOLDEN=1`.
 *
 * Spawns the BUILT CLI and tsup (`pnpm build`).
 */

import { describe, it, expect, afterAll } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const tsupCli = path.join(repoRoot, "node_modules", "tsup", "dist", "cli-default.js");
const fixture = path.join(pkgRoot, "tests", "fixtures", "library-opaque");
const hasBuild =
  fs.existsSync(cliPath) &&
  fs.existsSync(tsupCli) &&
  fs.existsSync(path.join(repoRoot, "packages", "unplugin-typesugar", "dist", "tsup.js"));

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function write(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
}

function linkModules(dir: string, extra: Record<string, string> = {}): void {
  const nm = path.join(dir, "node_modules");
  fs.mkdirSync(nm, { recursive: true });
  for (const name of ["typescript", "typesugar", "@typesugar", "tsup", "unplugin-typesugar"]) {
    fs.symlinkSync(path.join(repoRoot, "node_modules", name), path.join(nm, name), "dir");
  }
  for (const [name, target] of Object.entries(extra)) {
    fs.symlinkSync(target, path.join(nm, name), "dir");
  }
}

const TSCONFIG = (extra: Record<string, unknown>) =>
  JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      skipLibCheck: true,
      types: [],
      ...extra,
    },
    include: ["src"],
  });

function spawn(args: string[], cwd: string) {
  const r = spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 180_000,
  });
  return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") };
}

type Builder = "typesugar-build" | "tsup";

function buildLibrary(builder: Builder): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-units-lib-"));
  dirs.push(dir);
  linkModules(dir);
  const sources: Record<string, string> = {};
  for (const f of fs.readdirSync(path.join(fixture, "src"))) {
    sources[`src/${f}`] = fs.readFileSync(path.join(fixture, "src", f), "utf-8");
  }
  write(dir, {
    "package.json": JSON.stringify({
      name: "units-lib",
      version: "1.0.0",
      type: "module",
      exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
    }),
    "tsconfig.json": TSCONFIG(
      builder === "typesugar-build" ? { declaration: true, outDir: "dist" } : {}
    ),
    "tsup.config.ts": `import { defineConfig } from "tsup";
import { withTypesugar } from "unplugin-typesugar/tsup";
export default defineConfig(
  withTypesugar({ entry: ["src/index.ts"], format: ["esm"], dts: true })
);
`,
    ...sources,
  });
  const r = builder === "typesugar-build" ? spawn([cliPath, "build"], dir) : spawn([tsupCli], dir);
  if (r.status !== 0) throw new Error(`${builder} failed:\n${r.output}`);
  return dir;
}

const CONSUMER = `import { type Option } from "@typesugar/fp";
import { Meters, marathon, halfMarathon, zero, parse, total, inKm, legs } from "units-lib";

const lap: Meters = Meters(400);
const sum = total([lap, lap, zero]);
const longer = marathon.add(lap).scale(2);
const parsed: Option<Meters> = parse("nope");
console.log(
  JSON.stringify({
    sum: sum.value,
    longer: longer.value,
    half: inKm(halfMarathon),
    parsed,
    first: parse("5000"),
    legs,
  })
);
`;

describe.skipIf(!hasBuild)("a library's own @opaque type, in its .d.ts", () => {
  for (const builder of ["typesugar-build", "tsup"] as const) {
    describe(builder, () => {
      let built: string | undefined;
      const library = () => (built ??= buildLibrary(builder));

      it("the declarations match the golden files", { timeout: 180_000 }, () => {
        const goldenDir = path.join(fixture, "golden", builder);
        const emitted = fs
          .readdirSync(path.join(library(), "dist"))
          .filter((f) => f.endsWith(".d.ts"))
          .sort();
        if (process.env.UPDATE_GOLDEN) {
          for (const f of emitted) {
            fs.copyFileSync(path.join(library(), "dist", f), path.join(goldenDir, f));
          }
        }
        expect(emitted).toEqual(fs.readdirSync(goldenDir).sort());
        for (const f of emitted) {
          expect(fs.readFileSync(path.join(library(), "dist", f), "utf-8"), f).toBe(
            fs.readFileSync(path.join(goldenDir, f), "utf-8")
          );
        }
      });

      it(
        "the JavaScript is the erased values, with no assertion left",
        { timeout: 180_000 },
        () => {
          const js = fs
            .readdirSync(path.join(library(), "dist"))
            .filter((f) => f.endsWith(".js"))
            .map((f) => fs.readFileSync(path.join(library(), "dist", f), "utf-8"))
            .join("\n");
          expect(js).not.toMatch(/satisfies|as unknown/);
          expect(js).toMatch(/zero = 0;/);
          expect(js).toMatch(/Number\.isFinite\(n\) \? n : null/);
          expect(js).toMatch(/legs = \[marathon, null\]/);
          expect(js).toMatch(/scale\(marathon, 0\.5\)/);
        }
      );

      it(
        "a consumer uses the type from the .d.ts: it checks clean and runs",
        { timeout: 180_000 },
        () => {
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-units-app-"));
          dirs.push(dir);
          linkModules(dir, { "units-lib": library() });
          write(dir, {
            "package.json": JSON.stringify({ name: "units-app", private: true, type: "module" }),
            "tsconfig.json": TSCONFIG({ outDir: "dist" }),
            "src/main.ts": CONSUMER,
          });
          const check = spawn([cliPath, "check", "--check=expanded"], dir);
          expect(check.status, check.output).toBe(0);
          const build = spawn([cliPath, "build", "--check=expanded"], dir);
          expect(build.status, build.output).toBe(0);
          const js = fs.readFileSync(path.join(dir, "dist", "main.js"), "utf-8");
          expect(js).not.toMatch(/satisfies|as unknown/);
          const run = spawn([path.join(dir, "dist", "main.js")], dir);
          expect(run.status, run.output).toBe(0);
          expect(JSON.parse(run.output)).toEqual({
            sum: 800,
            longer: 85190,
            half: 21.0975,
            parsed: null,
            first: 5000,
            legs: [42195, null],
          });
        }
      );
    });
  }
});
