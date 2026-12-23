#!/usr/bin/env node
/**
 * PEP-060 item 3 W2: does a change to the expansion change the JavaScript?
 *
 * Builds each project with two typesugar builds (`typesugar build`, output to
 * a temporary directory through a temporary tsconfig next to the project's)
 * and compares every emitted `.js` file byte for byte. Prints the files that
 * differ with a line diff, and exits 1 when any does.
 *
 * Usage:
 *   node scripts/compare-build-output.mjs --a <repo A> --b <repo B> \
 *     <name>=<tsconfig built with A>[,<tsconfig built with B>] ...
 *
 * `<repo>` is a typesugar checkout with `pnpm build` done; its
 * `packages/transformer/dist/cli.js` builds the project. A project resolves
 * the macro packages from its own `node_modules`, so a repo example is given
 * as two paths (one in each checkout), and a fork's project as two copies
 * whose `node_modules/@typesugar/*` link to each checkout's packages. One
 * path means the same project for both (only right when it resolves the
 * packages from neither checkout). The tsconfig's own `noEmit` is overridden.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

function parseArgs(argv) {
  const opts = { a: undefined, b: undefined, projects: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--a") opts.a = path.resolve(argv[++i]);
    else if (arg === "--b") opts.b = path.resolve(argv[++i]);
    else {
      const [name, configs] = arg.split("=");
      const [configA, configB = configA] = configs.split(",");
      opts.projects.push({ name, a: path.resolve(configA), b: path.resolve(configB) });
    }
  }
  if (!opts.a || !opts.b || opts.projects.length === 0) {
    console.error(
      "usage: compare-build-output.mjs --a <repo> --b <repo> <name>=<tsconfig>[,<tsconfig>] ..."
    );
    process.exit(2);
  }
  return opts;
}

const tempConfigs = new Set();
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const f of tempConfigs) fs.rmSync(f, { force: true });
    process.exit(130);
  });
}

/** Build `tsconfig` with `repo`'s CLI into a fresh directory; returns it and the exit status. */
function build(repo, tsconfig) {
  const cli = path.join(repo, "packages/transformer/dist/cli.js");
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-compare-"));
  const temp = path.join(path.dirname(tsconfig), `.compare-build-output.${process.pid}.json`);
  fs.writeFileSync(
    temp,
    JSON.stringify({
      extends: `./${path.basename(tsconfig)}`,
      compilerOptions: {
        outDir,
        noEmit: false,
        declaration: false,
        declarationMap: false,
        composite: false,
        incremental: false,
      },
    })
  );
  tempConfigs.add(temp);
  try {
    const r = spawnSync(process.execPath, [cli, "build", "-p", temp], {
      cwd: path.dirname(tsconfig),
      encoding: "utf-8",
      timeout: 600_000,
    });
    return { outDir, status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") };
  } finally {
    fs.rmSync(temp, { force: true });
    tempConfigs.delete(temp);
  }
}

function jsFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(full, base));
    else if (/\.[cm]?js$/.test(entry.name)) out.push(path.relative(base, full));
  }
  return out.sort();
}

/** The lines of `a` and `b` that differ, side by side (enough to read a few-line change). */
function lineDiff(a, b) {
  const la = a.split("\n");
  const lb = b.split("\n");
  const out = [];
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] === lb[i]) continue;
    out.push(`  ${i + 1}- ${la[i] ?? "<none>"}`, `  ${i + 1}+ ${lb[i] ?? "<none>"}`);
  }
  return out.join("\n");
}

const opts = parseArgs(process.argv.slice(2));
let differing = 0;
for (const project of opts.projects) {
  const a = build(opts.a, project.a);
  const b = build(opts.b, project.b);
  try {
    const filesA = jsFiles(a.outDir);
    const filesB = jsFiles(b.outDir);
    const all = [...new Set([...filesA, ...filesB])].sort();
    const changed = all.filter((f) => {
      const pa = path.join(a.outDir, f);
      const pb = path.join(b.outDir, f);
      return (
        !fs.existsSync(pa) || !fs.existsSync(pb) || !fs.readFileSync(pa).equals(fs.readFileSync(pb))
      );
    });
    const status = `exit ${a.status}/${b.status}`;
    console.log(`${project.name}: ${all.length} JS files, ${changed.length} differ (${status})`);
    if (a.status !== b.status) console.log(`  A:\n${a.output}\n  B:\n${b.output}`);
    for (const f of changed) {
      differing++;
      const pa = path.join(a.outDir, f);
      const pb = path.join(b.outDir, f);
      console.log(` ${f}`);
      console.log(
        lineDiff(
          fs.existsSync(pa) ? fs.readFileSync(pa, "utf-8") : "",
          fs.existsSync(pb) ? fs.readFileSync(pb, "utf-8") : ""
        )
      );
    }
  } finally {
    fs.rmSync(a.outDir, { recursive: true, force: true });
    fs.rmSync(b.outDir, { recursive: true, force: true });
  }
}
process.exit(differing > 0 ? 1 : 0);
