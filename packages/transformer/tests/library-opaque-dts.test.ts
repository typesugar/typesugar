/**
 * A library with its own `@opaque` type, built to JavaScript and `.d.ts` by
 * `typesugar build` and by tsup's `withTypesugar` (PEP-060 item 3 W2).
 *
 * The JavaScript erases `Meters(3)` to `3` and `Some(x)` to `x`. The text the
 * declarations are emitted from still has the calls, so they say `Meters` and
 * `Option<Meters>`. `Meters` is marked `@opaque-identity`, so a consumer erases
 * it too; `Km`, which converts, isn't.
 *
 * The declarations are compared byte for byte with golden files in
 * `fixtures/library-opaque/golden/`; a consumer then installs the packed
 * library, checks clean under `--check=expanded`, and is built and run, with
 * the CLI and with tsup. To update the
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

function linkModules(dir: string): void {
  const nm = path.join(dir, "node_modules");
  fs.mkdirSync(nm, { recursive: true });
  for (const name of ["typescript", "typesugar", "@typesugar", "tsup", "unplugin-typesugar"]) {
    fs.symlinkSync(path.join(repoRoot, "node_modules", name), path.join(nm, name), "dir");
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
      rootDir: "src",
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

function tsupConfig(entry: string, dts: boolean): string {
  return `import { defineConfig } from "tsup";
import { withTypesugar } from "unplugin-typesugar/tsup";
export default defineConfig(
  withTypesugar({ entry: ["${entry}"], format: ["esm"], dts: ${dts} })
);
`;
}

/** Pack the library and unpack the tarball where an install would put it. */
function installPacked(library: string, name: string, app: string): void {
  const packed = spawnSync("npm", ["pack", "--silent", "--pack-destination", app], {
    cwd: library,
    encoding: "utf-8",
    timeout: 60_000,
    shell: process.platform === "win32",
  });
  if (packed.status !== 0) throw new Error(`npm pack failed:\n${packed.stdout}${packed.stderr}`);
  const target = path.join(app, "node_modules", name);
  fs.mkdirSync(target, { recursive: true });
  const tarball = fs.readdirSync(app).find((f) => f.endsWith(".tgz"))!;
  const untar = spawnSync("tar", ["-xzf", tarball, "-C", target, "--strip-components=1"], {
    cwd: app,
    encoding: "utf-8",
  });
  if (untar.status !== 0) throw new Error(`tar failed:\n${untar.stderr}`);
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
      files: ["dist"],
      exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
    }),
    "tsconfig.json": TSCONFIG(
      builder === "typesugar-build" ? { declaration: true, outDir: "dist" } : {}
    ),
    "tsup.config.ts": tsupConfig("src/index.ts", true),
    ...sources,
  });
  const r = builder === "typesugar-build" ? spawn([cliPath, "build"], dir) : spawn([tsupCli], dir);
  if (r.status !== 0) throw new Error(`${builder} failed:\n${r.output}`);
  return dir;
}

const CONSUMER = `import { type Option } from "@typesugar/fp";
import { Km, Meters, marathon, halfMarathon, zero, parse, total, inKm, legs } from "units-lib";

const lap: Meters = Meters(400);
const sum = total([lap, lap, zero]);
const longer = marathon.add(lap).scale(2);
const trip = Km("5.5 km").plus(Km("2"));
const parsed: Option<Meters> = parse("nope");
console.log(
  JSON.stringify({
    sum: sum.value,
    longer: longer.value,
    half: inKm(halfMarathon),
    parsed,
    first: parse("5000"),
    legs,
    trip: trip.value,
    km: Km("7 km").value,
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

      it("the JavaScript is the erased values", { timeout: 180_000 }, () => {
        const js = fs
          .readdirSync(path.join(library(), "dist"))
          .filter((f) => f.endsWith(".js"))
          .map((f) => fs.readFileSync(path.join(library(), "dist", f), "utf-8"))
          .join("\n");
        expect(js).toMatch(/zero = 0;/);
        expect(js).toMatch(/Number\.isFinite\(n\) \? n : null/);
        expect(js).toMatch(/legs = \[marathon, null\]/);
        expect(js).toMatch(/scale\(marathon, 0\.5\)/);
      });

      for (const app of ["typesugar build", "tsup"] as const) {
        it(
          `a consumer of the packed library, built with ${app}: it checks clean and runs`,
          { timeout: 180_000 },
          () => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-units-app-"));
            dirs.push(dir);
            linkModules(dir);
            installPacked(library(), "units-lib", dir);
            write(dir, {
              "package.json": JSON.stringify({ name: "units-app", private: true, type: "module" }),
              "tsconfig.json": TSCONFIG({ outDir: "dist" }),
              "tsup.config.ts": tsupConfig("src/main.ts", false),
              "src/main.ts": CONSUMER,
            });
            const check = spawn([cliPath, "check", "--check=expanded"], dir);
            expect(check.status, check.output).toBe(0);
            const build =
              app === "tsup"
                ? spawn([tsupCli], dir)
                : spawn([cliPath, "build", "--check=expanded"], dir);
            expect(build.status, build.output).toBe(0);
            const js = fs.readFileSync(path.join(dir, "dist", "main.js"), "utf-8");
            // What a constructor does isn't in the .d.ts, unless it is marked.
            expect(js).toMatch(/lap = 400;/);
            expect(js).toMatch(/plus\(Km\("5\.5 km"\), Km\("2"\)\)/);
            const run = spawn([path.join(dir, "dist", "main.js")], dir);
            expect(run.status, run.output).toBe(0);
            expect(JSON.parse(run.output)).toEqual({
              sum: 800,
              longer: 85190,
              half: 21.0975,
              parsed: null,
              first: 5000,
              legs: [42195, null],
              trip: 7.5,
              km: 7,
            });
          }
        );
      }
    });
  }
});
