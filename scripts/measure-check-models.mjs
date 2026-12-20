#!/usr/bin/env node
/**
 * PEP-060 item 3: measure today's check model against the expanded-program
 * check, per project.
 *
 * For each project, `typesugar check` and `typesugar build` in these modes:
 *   today    — the default (A checked and filtered by the rules; B checked
 *              only in the blind-spot regions)
 *   expanded — `--check=expanded` (W1: A gets no semantic check outside
 *              policy 8; B checked everywhere and mapped back). `--strict`
 *              and W0's TYPESUGAR_MEASURE_SKIP_SOURCE_CHECK=1 are aliases
 *              of it since W1, so W0's three modes are two. `build` still
 *              emits JS from A, whose emit runs TypeScript's full check of A
 *              (the emit resolver checks every file unless only
 *              declarations are emitted), until W3 emits from B.
 * each run `--runs` times (default 5), interleaved, under `/usr/bin/time -l`
 * (wall time, maximum resident set size, peak memory footprint), with the
 * 1-minute load average recorded before each run; one extra run per mode
 * with TYPESUGAR_PROFILE=1 for the phase split; and one `check` run per mode
 * with TYPESUGAR_DIAGNOSTIC_SETS for the diagnostic sets (diagnostic-sets.ts):
 * today's differences are classified below, the expanded run's reported,
 * generated-only and dropped diagnostics are counted.
 *
 * Usage:
 *   pnpm build
 *   node scripts/measure-check-models.mjs [--runs 5] [--out <dir>] [--only <name,...>]
 *     [--project <name>=<path/to/tsconfig.json>]...   # extra projects (the case-study forks)
 *     [--no-build]                                     # check only
 *     [--sets-only]   # refresh the diagnostic sets in <out>/results.json, keep its timings
 *
 * Writes <out>/results.json and <out>/report.md (default out:
 * peps/reviews/2026-12-pep-060-item3-w1; W0's report, with its three
 * modes, is in ...-w0). `build` runs write to a temporary
 * directory through a temporary tsconfig next to the project's (removed
 * afterwards), never to the project's own outDir. macOS only (`time -l`).
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(repo, "packages/transformer/dist/cli.js");

const REPO_PROJECTS = [
  "examples/basic",
  "examples/implicits",
  "examples/standalone/hello-world",
  "examples/dry-runs/data-pipeline",
  "examples/dry-runs/effect-service",
  "examples/dry-runs/fp-domain",
  "examples/dry-runs/parser-compiler",
  "examples/dry-runs/rest-api",
  "examples/dry-runs/scientific-computing",
].map((dir) => ({ name: dir, tsconfig: path.join(repo, dir, "tsconfig.json") }));

/** The modes each command is timed in. */
const modesFor = () => ["today", "expanded"];

const MODES = {
  today: { args: [], env: {} },
  expanded: { args: ["--check=expanded"], env: {} },
};

function parseArgs(argv) {
  const opts = {
    runs: 5,
    out: path.join(repo, "peps/reviews/2026-12-pep-060-item3-w1"),
    projects: [...REPO_PROJECTS],
    only: undefined,
    build: true,
    setsOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--runs") opts.runs = Number(argv[++i]);
    else if (a === "--out") opts.out = path.resolve(argv[++i]);
    else if (a === "--only") opts.only = new Set(argv[++i].split(","));
    else if (a === "--no-build") opts.build = false;
    else if (a === "--sets-only") opts.setsOnly = true;
    else if (a === "--project") {
      const [name, tsconfig] = argv[++i].split("=");
      opts.projects.push({ name, tsconfig: path.resolve(tsconfig) });
    } else throw new Error(`unknown argument ${a}`);
  }
  if (opts.only) opts.projects = opts.projects.filter((p) => opts.only.has(p.name));
  return opts;
}

const loadAverage = () => os.loadavg()[0];

/**
 * Messages can quote absolute paths (`import("/…/file").Big`): the results
 * are shared, so make them project-relative, and name no local directory.
 */
function shareable(text, project) {
  return text
    .replaceAll(path.dirname(project.tsconfig), ".")
    .replaceAll(repo, "<repo>")
    .replaceAll(os.homedir(), "~")
    .replace(/\/(?:private\/)?(?:tmp|var\/folders)\/[^"\s)]*?\/forks\//g, "<forks>/");
}

/** One CLI run under `/usr/bin/time -l`: wall seconds, max RSS and peak footprint in MB. */
function timedRun(project, command, mode, extraEnv = {}) {
  const started = performance.now();
  const r = spawnSync(
    "/usr/bin/time",
    ["-l", process.execPath, cli, command, "-p", project, ...MODES[mode].args],
    {
      cwd: path.dirname(project),
      env: { ...process.env, ...MODES[mode].env, ...extraEnv },
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    }
  );
  const wall = (performance.now() - started) / 1000;
  const num = (re) => {
    const m = re.exec(r.stderr);
    return m ? Number(m[1]) / 1024 / 1024 : undefined;
  };
  return {
    wall,
    status: r.status,
    maxRssMB: num(/(\d+)\s+maximum resident set size/),
    peakFootprintMB: num(/(\d+)\s+peak memory footprint/),
    stdout: r.stdout,
    stderr: r.stderr,
  };
}

/**
 * A tsconfig next to the project's that sends `build`'s output to `outDir`,
 * so the project's own outDir is untouched. Next to it so that
 * typesugar.config.ts and relative paths resolve as for the original.
 */
function withTempBuildConfig(tsconfig, outDir, fn) {
  const temp = path.join(path.dirname(tsconfig), `.measure-check-models.${process.pid}.json`);
  // declarationDir only where declarations are on: TypeScript rejects it
  // otherwise (TS5069), and the build would fail before doing anything.
  const parsed = ts.getParsedCommandLineOfConfigFile(
    tsconfig,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => {},
    }
  );
  // `incremental: false` contradicts `composite` (TS6379); a build info file
  // goes to the temporary outDir either way.
  const composite = Boolean(parsed?.options.composite);
  const declarations = Boolean(parsed?.options.declaration || composite);
  fs.writeFileSync(
    temp,
    JSON.stringify({
      extends: `./${path.basename(tsconfig)}`,
      compilerOptions: {
        outDir,
        ...(declarations ? { declarationDir: outDir } : {}),
        noEmit: false,
        ...(composite ? {} : { incremental: false }),
        tsBuildInfoFile: path.join(outDir, "tsconfig.tsbuildinfo"),
      },
    })
  );
  tempConfigs.add(temp);
  try {
    return fn(temp);
  } finally {
    fs.rmSync(temp, { force: true });
    tempConfigs.delete(temp);
  }
}

/** Temporary tsconfigs not yet removed: removed on exit, interrupted or not. */
const tempConfigs = new Set();
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const f of tempConfigs) fs.rmSync(f, { force: true });
    process.exit(130);
  });
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const stats = (xs) => {
  const v = xs.filter((x) => x !== undefined);
  return v.length ? { median: median(v), min: Math.min(...v), max: Math.max(...v) } : undefined;
};

/** The phase lines of a TYPESUGAR_PROFILE=1 report (`name count total ...`): `cli.build.*` name → total ms. */
function phases(stdout, stderr) {
  const unit = { s: 1000, ms: 1, μs: 0.001 };
  const out = {};
  for (const line of `${stdout}\n${stderr}`.split("\n")) {
    const m = /^(cli\.build\.[\w.]+)\s+\d+\s+([\d.]+)(s|ms|μs)\b/.exec(line.trim());
    if (m && out[m[1]] === undefined) out[m[1]] = Number(m[2]) * unit[m[3]];
  }
  return out;
}

// --- Classification of the diagnostic sets ---------------------------------

/**
 * file:line:code. An unmapped B diagnostic's line is in the expanded text, so
 * it never matches a source position.
 */
const keyOf = (d) => `${d.unmapped ? "expanded:" : ""}${d.file ?? ""}:${d.line ?? 0}:${d.code}`;
const errorsOnly = (ds) => ds.filter((d) => d.category === "error");

/**
 * Each difference between A after the rules and B raw (errors), and the
 * extra errors of the declared `@opaque` view, with a class:
 *   phantom-or-discarded   in A only: an error the expansion removes, or one
 *                          in code a macro discarded (told apart by hand in
 *                          the PEP's W0 results; the sets don't record which
 *                          spans a macro discarded)
 *   generated-only         in B only, in generated code (Q2)
 *   mapping-failure        in B only, and the comprehension layer couldn't
 *                          place it in the text as written
 *   hidden-by-rule:<rule>  in B only, at a place a rule hid the same code in A
 *                          (TypeRewriteAssignment = implicit conversion, Q1)
 *   underlying-view        in B only, and gone when B reads `@opaque` types
 *                          as declared: an artifact of the runtime view
 *                          (control-flow narrowing of `A | null`, Q1 (a))
 *   real-error-found       in B only, inside a region A could not check
 *                          (a construct whose bound names a rule hid, or an
 *                          `@impl` instance): an error today's default check
 *                          also finds there, and that only B can see
 *   expansion-induced      in B only, on code A checked clean as written: the
 *                          expansion made it fail (a callback moved out of
 *                          its contextual type, lost narrowing); a macro bug
 *                          to fix before W6, or a false error
 *   opaque-view            in the declared view only (Q1 (b) erasure points)
 */
export function classify(sets) {
  const a = errorsOnly(sets.aAfterRules);
  const b = errorsOnly(sets.bRaw);
  const aKeys = new Set(a.map(keyOf));
  const bKeys = new Set(b.map(keyOf));
  const suppressedByKey = new Map(sets.aSuppressed.map((d) => [keyOf(d), d.rule]));
  const declaredKeys = new Set(errorsOnly(sets.bDeclaredRaw).map(keyOf));
  const out = [];
  for (const d of a) if (!bKeys.has(keyOf(d))) out.push({ class: "phantom-or-discarded", ...d });
  for (const d of b) {
    if (aKeys.has(keyOf(d))) continue;
    let cls;
    if (d.mappingFailure) cls = "mapping-failure";
    else if (d.generated || d.unmapped) cls = "generated-only";
    else if (suppressedByKey.has(keyOf(d))) cls = `hidden-by-rule:${suppressedByKey.get(keyOf(d))}`;
    else if (!declaredKeys.has(keyOf(d))) cls = "underlying-view";
    else if (d.blindSpot) cls = "real-error-found";
    else cls = "expansion-induced";
    out.push({ class: cls, ...d });
  }
  // By position and code only: the two views print the same error's types
  // differently (`number` against `Option<number>`).
  for (const d of errorsOnly(sets.bDeclaredRaw)) {
    if (!bKeys.has(keyOf(d))) out.push({ class: "opaque-view", ...d });
  }
  return out;
}

export function counts(sets) {
  const ruleCounts = {};
  for (const d of sets.aSuppressed) ruleCounts[d.rule] = (ruleCounts[d.rule] ?? 0) + 1;
  const bErr = errorsOnly(sets.bRaw);
  return {
    aRaw: errorsOnly(sets.aRaw).length,
    aAfterRules: errorsOnly(sets.aAfterRules).length,
    bRaw: bErr.length,
    bAfterRules: errorsOnly(sets.bAfterRules).length,
    bDeclaredRaw: errorsOnly(sets.bDeclaredRaw).length,
    reported: errorsOnly(sets.reported).length,
    suppressedByRule: ruleCounts,
    q1ImplicitConversions: ruleCounts.TypeRewriteAssignment ?? 0,
    // Every B error only in generated code, whether or not A has an error
    // at the same place (the differences list only the ones A lacks).
    q2GeneratedOnly: bErr.filter((d) => d.generated || d.unmapped).length,
  };
}

// --- Main -------------------------------------------------------------------

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(cli)) throw new Error(`${cli} not found: run pnpm build first`);
  fs.mkdirSync(opts.out, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "measure-check-models-"));
  const commands = opts.build ? ["check", "build"] : ["check"];
  const resultsFile = path.join(opts.out, "results.json");
  const previous = opts.setsOnly ? JSON.parse(fs.readFileSync(resultsFile, "utf8")) : undefined;
  const results = previous ?? {
    date: new Date().toISOString(),
    node: process.version,
    cpus: os.cpus().length,
    memGB: Math.round(os.totalmem() / 1024 ** 3),
    runs: opts.runs,
    projects: [],
  };

  for (const project of opts.projects) {
    console.error(`== ${project.name}`);
    const kept = previous?.projects.find((p) => p.name === project.name);
    if (previous && !kept) continue;
    const entry = kept ?? { name: project.name, runs: {}, profile: {} };
    const run = (command, mode, extraEnv) =>
      command === "build"
        ? withTempBuildConfig(project.tsconfig, path.join(tmp, "out"), (cfg) => {
            const r = timedRun(cfg, command, mode, extraEnv);
            fs.rmSync(path.join(tmp, "out"), { recursive: true, force: true });
            return r;
          })
        : timedRun(project.tsconfig, command, mode, extraEnv);

    // Diagnostic sets (one check run).
    const setsFile = path.join(tmp, "sets.json");
    fs.rmSync(setsFile, { force: true });
    delete entry.setsError;
    const setsRun = run("check", "today", { TYPESUGAR_DIAGNOSTIC_SETS: setsFile });
    if (fs.existsSync(setsFile)) {
      // Messages can quote absolute paths (`import("/…/file").Big`): the
      // results are shared, so make them project-relative.
      entry.sets = JSON.parse(shareable(fs.readFileSync(setsFile, "utf8"), project));
      fs.rmSync(setsFile);
      entry.counts = counts(entry.sets);
      entry.differences = classify(entry.sets);
    } else {
      entry.setsError = setsRun.stderr.slice(-2000);
    }
    // The expanded check's sets: what it reports, generated-only, dropped.
    delete entry.expandedSetsError;
    const expandedRun = run("check", "expanded", { TYPESUGAR_DIAGNOSTIC_SETS: setsFile });
    if (fs.existsSync(setsFile)) {
      const sets = JSON.parse(shareable(fs.readFileSync(setsFile, "utf8"), project));
      fs.rmSync(setsFile);
      const errors = (ds) => (ds ?? []).filter((d) => d.category === "error");
      const dropped = {};
      for (const d of errors(sets.expandedDropped))
        dropped[d.reason] = (dropped[d.reason] ?? 0) + 1;
      entry.expanded = {
        rulesRegistered: sets.rulesRegistered ?? 0,
        reported: errors(sets.reported),
        generated: errors(sets.expandedGenerated),
        dropped,
      };
    } else {
      entry.expandedSetsError = expandedRun.stderr.slice(-2000);
    }

    if (previous) {
      // Timings kept; drop any mode the script no longer measures.
      for (const k of Object.keys(entry.runs)) {
        const [command, mode] = k.split(":");
        if (!modesFor(command).includes(mode)) {
          delete entry.runs[k];
          delete entry.summary?.[k];
          delete entry.profile?.[k];
        }
      }
      fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2) + "\n");
      continue;
    }

    // Timing, interleaved.
    for (let i = 0; i < opts.runs; i++) {
      for (const command of commands) {
        for (const mode of modesFor(command)) {
          const load = loadAverage();
          const r = run(command, mode);
          const k = `${command}:${mode}`;
          (entry.runs[k] ??= []).push({
            wall: r.wall,
            maxRssMB: r.maxRssMB,
            peakFootprintMB: r.peakFootprintMB,
            status: r.status,
            load,
          });
          console.error(
            `  ${k} #${i + 1}: ${r.wall.toFixed(2)} s, ${r.peakFootprintMB?.toFixed(0)} MB, exit ${r.status}, load ${load.toFixed(1)}`
          );
        }
      }
    }
    for (const command of commands) {
      for (const mode of modesFor(command)) {
        const r = run(command, mode, { TYPESUGAR_PROFILE: "1" });
        entry.profile[`${command}:${mode}`] = phases(r.stdout, r.stderr);
      }
    }
    entry.summary = Object.fromEntries(
      Object.entries(entry.runs).map(([k, rs]) => [
        k,
        {
          wall: stats(rs.map((r) => r.wall)),
          maxRssMB: stats(rs.map((r) => r.maxRssMB)),
          peakFootprintMB: stats(rs.map((r) => r.peakFootprintMB)),
          load: stats(rs.map((r) => r.load)),
          exit: [...new Set(rs.map((r) => r.status))],
        },
      ])
    );
    results.projects.push(entry);
    fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2) + "\n");
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.writeFileSync(path.join(opts.out, "report.md"), report(results));
  console.error(`wrote ${path.relative(repo, opts.out)}/{results.json,report.md}`);
}

const f2 = (x) => (x === undefined ? "–" : x.toFixed(2));
const f0 = (x) => (x === undefined ? "–" : x.toFixed(0));
const range = (s, f) => (s ? `${f(s.median)} (${f(s.min)}–${f(s.max)})` : "–");

export function report(results) {
  const lines = [
    `# PEP-060 item 3: check models measured`,
    ``,
    `Generated by \`scripts/measure-check-models.mjs\` on ${results.date.slice(0, 10)}: Node ${results.node}, ${results.cpus} CPUs, ${results.memGB} GB, ${results.runs} runs per mode, interleaved. Times are wall seconds, median (min–max); memory is the peak memory footprint in MB (median, min–max); load is the 1-minute load average before each run (median, min–max). "Ratio" is expanded over today, of the medians.`,
    ``,
    `## Time and memory`,
    ``,
    `| Project | Command | today s | expanded s | ratio | today MB | expanded MB | ratio | exit (today/expanded) | load |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
  ];
  const ratio = (a, b) => (a && b ? (b.median / a.median).toFixed(2) : "–");
  for (const p of results.projects) {
    for (const command of ["check", "build"]) {
      const s = (m) => p.summary?.[`${command}:${m}`];
      if (!s("today")) continue;
      lines.push(
        `| ${p.name} | ${command} | ${range(s("today").wall, f2)} | ${range(s("expanded")?.wall, f2)} | ${ratio(s("today").wall, s("expanded")?.wall)} | ${range(s("today").peakFootprintMB, f0)} | ${range(s("expanded")?.peakFootprintMB, f0)} | ${ratio(s("today").peakFootprintMB, s("expanded")?.peakFootprintMB)} | ${["today", "expanded"].map((m) => s(m)?.exit.join(",") ?? "–").join(" / ")} | ${range(s("today").load, (x) => x.toFixed(0))} |`
      );
    }
  }
  lines.push(
    ``,
    `## The expanded check's errors`,
    ``,
    `What \`check --check=expanded\` reports, how many of those are only in generated code (placed at the macro call, Q2 (a)), and the B errors it did not report, by policy.`,
    ``,
    `| Project | rules registered | reported | generated only | dropped |`,
    `| --- | --- | --- | --- | --- |`
  );
  for (const p of results.projects) {
    const e = p.expanded;
    if (!e) {
      lines.push(`| ${p.name} | sets not written | | | |`);
      continue;
    }
    const dropped = Object.entries(e.dropped)
      .map(([r, n]) => `${r} ${n}`)
      .join(", ");
    lines.push(
      `| ${p.name} | ${e.rulesRegistered} | ${e.reported.length} | ${e.generated.length} | ${dropped || "–"} |`
    );
  }
  lines.push(``, `### Reported by the expanded check`, ``);
  for (const p of results.projects) {
    if (!p.expanded?.reported.length) continue;
    const generated = new Set(
      p.expanded.generated.map((d) => `${d.file}:${d.line}:${d.column}:${d.code}`)
    );
    lines.push(
      `#### ${p.name}`,
      ``,
      `| Where | Code | Generated | Message |`,
      `| --- | --- | --- | --- |`
    );
    for (const d of p.expanded.reported) {
      const where = d.file ? `${d.file}:${d.line ?? "?"}:${d.column ?? "?"}` : "(global)";
      const msg = d.message.split("\n")[0].slice(0, 140).replace(/`/g, "'").replace(/\|/g, "\\|");
      const gen = generated.has(`${d.file}:${d.line}:${d.column}:${d.code}`) ? "yes" : "";
      lines.push(`| \`${where}\` | TS${d.code} | ${gen} | \`${msg}\` |`);
    }
    lines.push(``);
  }
  lines.push(
    ``,
    `## Diagnostic sets (errors)`,
    ``,
    `A = the unexpanded program, B = the expanded program. "Q1" counts the implicit \`@opaque\` conversions the TypeRewriteAssignment rule hid in A; "declared" is B with \`@opaque\` interfaces as declared; "Q2" counts all of B's errors only in generated code (the differences below list only those A has no error at). These columns come from today's \`check\` run.`,
    ``,
    `| Project | A raw | A after rules | B raw | B after rules | B declared | reported | Q1 | Q2 | hidden by rule |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`
  );
  for (const p of results.projects) {
    const c = p.counts;
    if (!c) {
      lines.push(`| ${p.name} | sets not written | | | | | | | | |`);
      continue;
    }
    const rules = Object.entries(c.suppressedByRule)
      .map(([r, n]) => `${r} ${n}`)
      .join(", ");
    lines.push(
      `| ${p.name} | ${c.aRaw} | ${c.aAfterRules} | ${c.bRaw} | ${c.bAfterRules} | ${c.bDeclaredRaw} | ${c.reported} | ${c.q1ImplicitConversions} | ${c.q2GeneratedOnly} | ${rules || "–"} |`
    );
  }
  lines.push(``, `## Differences between A after rules and B raw`, ``);
  for (const p of results.projects) {
    if (!p.differences?.length) continue;
    lines.push(
      `### ${p.name}`,
      ``,
      `| Class | Where | Code | Message |`,
      `| --- | --- | --- | --- |`
    );
    for (const d of p.differences) {
      const where = d.file ? `${d.file}:${d.line ?? "?"}:${d.column ?? "?"}` : "(global)";
      // In a code span, so Markdown leaves `__name__` and `*` alone.
      const msg = d.message.split("\n")[0].slice(0, 140).replace(/`/g, "'").replace(/\|/g, "\\|");
      lines.push(`| ${d.class} | \`${where}\` | TS${d.code} | \`${msg}\` |`);
    }
    lines.push(``);
  }
  return lines.join("\n") + "\n";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
