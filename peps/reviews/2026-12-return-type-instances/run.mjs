// node run.mjs [TypeScript version...]: checks each program with today's `Kind` and the new one, using the TypeScript versions
// that the repository has installed, and compares the errors with the lines marked `want: error`.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dirname;
const store = join(process.env.REPO ?? join(here, "../../.."), "node_modules/.pnpm");
const versions = process.argv.length > 2 ? process.argv.slice(2) : ["5.9.3", "6.0.3", "7.1.2"];
const programs = readdirSync(join(here, "programs")).map((f) => `programs/${f}`);
const dir = mkdtempSync(join(tmpdir(), "return-type-"));

function tsc(version, kind, files, more = {}) {
  const config = `tsconfig-${kind}.json`;
  const paths = { kind: [`./kind-${kind}.ts`], lib: [`./out-${kind}/published/lib.d.ts`] };
  const compilerOptions = {
    strict: true,
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    types: [],
    paths,
    noEmit: true,
    ...more,
  };
  writeFileSync(join(dir, config), JSON.stringify({ compilerOptions, files }));
  const ts = join(store, `typescript@${version}/node_modules/typescript`);
  const [command, ...args] = version.startsWith("7")
    ? [join(ts, "bin/tsc")]
    : ["node", join(ts, "lib/tsc.js")];
  const run = spawnSync(command, [...args, "-p", config, "--pretty", "false"], {
    cwd: dir,
    encoding: "utf8",
  });
  // An error without a place is one of the configuration, and then nothing was checked.
  if (run.error || /^error TS/m.test(run.stdout))
    throw run.error ?? new Error(run.stdout.slice(0, 500));
  return [...run.stdout.matchAll(/^(\S+)\((\d+),\d+\): error/gm)].map((m) => `${m[1]}:${m[2]}`);
}

let failed = false;
try {
  cpSync(here, dir, { recursive: true });
  for (const version of versions)
    for (const kind of ["today", "new"]) {
      tsc(version, kind, ["published/lib.ts"], {
        noEmit: false,
        declaration: true,
        emitDeclarationOnly: true,
        rootDir: ".",
        outDir: `out-${kind}`,
      });
      const errors = new Set(tsc(version, kind, [...programs, "published/user.ts"]));
      for (const file of [...programs, "published/user.ts"]) {
        const lines = readFileSync(join(dir, file), "utf8").split("\n");
        const wanted = lines.flatMap((l, i) =>
          l.includes("// want: error") ? [`${file}:${i + 1}`] : []
        );
        const got = [...errors].filter((e) => e.startsWith(`${file}:`));
        const extra = got.filter((e) => !wanted.includes(e)),
          missing = wanted.filter((e) => !got.includes(e));
        console.log(
          version,
          kind.padEnd(5),
          file.padEnd(32),
          `${wanted.length - missing.length} of ${wanted.length} wanted errors, ${extra.length} false ones`
        );
        if (kind === "new" && extra.length + missing.length > 0) {
          failed = true;
          console.log("  false:", extra.join(" "), "missing:", missing.join(" "));
        }
      }
    }
} finally {
  rmSync(dir, { recursive: true });
}
process.exitCode = failed ? 1 : 0;
