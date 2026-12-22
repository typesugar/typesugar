/**
 * PEP-060 item 3 W0's measurement switches (diagnostic-sets.ts): the sets
 * `TYPESUGAR_DIAGNOSTIC_SETS` writes, the skip-A switch, and the
 * classification `scripts/measure-check-models.mjs` makes of them.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { classify, counts } from "../../../scripts/measure-check-models.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = fs.existsSync(cliPath);

interface D {
  file?: string;
  line?: number;
  column?: number;
  code: number;
  category: string;
  message: string;
  generated?: boolean;
  unmapped?: boolean;
  mappingFailure?: boolean;
  blindSpot?: boolean;
  rule?: string;
}
interface Sets {
  aRaw: D[];
  aAfterRules: D[];
  aSuppressed: D[];
  bRaw: D[];
  bAfterRules: D[];
  bDeclaredRaw: D[];
  reported: D[];
  expandedFiles: string[];
}

const TYPECLASSES = `
export type Kind<F, A> = F extends { readonly _: unknown } ? (F & { readonly __kind__: A })["_"] : never;
export type Opt<A> = A | null;
export interface OptF { readonly __kind__: unknown; readonly _: Opt<this["__kind__"]> }

/** @typeclass */
export interface Functor<F> {
  readonly map: <A, B>(fa: Kind<F, A>, f: (a: A) => B) => Kind<F, B>;
}
`;

const FILES: Record<string, string> = {
  // Line 5: an implicit conversion the TypeRewriteAssignment rule hides in A.
  // Line 6: a real mismatch.
  "src/opaque.ts": `import "typesugar";
import { type Option } from "@typesugar/fp";

declare const numberOrNull: number | null;
export const o: Option<number> = numberOrNull;
export const wrong: Option<number> = "text";
`,
  "src/tc.ts": TYPECLASSES,
  // A misspelt member: TS1360 in the generated \`satisfies\` only, placed at
  // the instance's initializer (line 3).
  "src/typo.ts": `import type { Functor, Opt, OptF } from "./tc.js";
/** @impl Functor<OptF> */
export const typoFunctor = {
  mapp: <A, B>(fa: Opt<A>, f: (a: A) => B): Opt<B> => (fa === null ? null : f(fa)),
};
`,
  "src/plain.ts": `export const n: number = "x";\n`,
};

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function project(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-sets-"));
  dirs.push(dir);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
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
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

function check(dir: string, env: Record<string, string> = {}): { sets: Sets; output: string } {
  const setsFile = path.join(dir, `sets-${Object.keys(env).join("-") || "default"}.json`);
  const r = spawnSync(process.execPath, [cliPath, "check"], {
    cwd: dir,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
    env: { ...process.env, ...env, TYPESUGAR_DIAGNOSTIC_SETS: setsFile },
  });
  const output = (r.stdout ?? "") + (r.stderr ?? "");
  expect(fs.existsSync(setsFile), output).toBe(true);
  return { sets: JSON.parse(fs.readFileSync(setsFile, "utf-8")) as Sets, output };
}

const at = (ds: D[], file: string, code: number, line?: number) =>
  ds.filter(
    (d) =>
      d.file === file &&
      d.code === code &&
      d.category === "error" &&
      (line === undefined || d.line === line)
  );

describe.skipIf(!hasBuild)("TYPESUGAR_DIAGNOSTIC_SETS", () => {
  let sets: Sets;
  let output: string;
  beforeAll(() => {
    ({ sets, output } = check(project()));
  }, 120_000);

  it("A raw holds the implicit conversion; the rules hide it, by TypeRewriteAssignment", () => {
    expect(at(sets.aRaw, "src/opaque.ts", 2322, 5), output).toHaveLength(1);
    expect(at(sets.aAfterRules, "src/opaque.ts", 2322, 5)).toHaveLength(0);
    const hidden = sets.aSuppressed.filter((d) => d.file === "src/opaque.ts" && d.line === 5);
    expect(hidden.map((d) => d.rule)).toEqual(["TypeRewriteAssignment"]);
  });

  it("the real mismatch is in every set", () => {
    for (const set of [sets.aRaw, sets.aAfterRules, sets.bRaw, sets.bAfterRules, sets.reported]) {
      expect(at(set, "src/opaque.ts", 2322, 6), output).toHaveLength(1);
    }
  });

  it("B in the runtime view has no error at the conversion; the declared view has one", () => {
    expect(at(sets.bRaw, "src/opaque.ts", 2322, 5)).toHaveLength(0);
    expect(at(sets.bDeclaredRaw, "src/opaque.ts", 2322, 5)).toHaveLength(1);
  });

  it("an error only in generated code is marked, at the instance as written", () => {
    const ts1360 = at(sets.bRaw, "src/typo.ts", 1360);
    expect(ts1360, output).toHaveLength(1);
    expect(ts1360[0]).toMatchObject({ line: 3, generated: true, blindSpot: true });
    // Today's default check reports it (the instance is a blind-spot region).
    expect(at(sets.reported, "src/typo.ts", 1360, 3)).toHaveLength(1);
  });

  it("lists the files the macros changed", () => {
    expect(sets.expandedFiles).toContain("src/typo.ts");
    expect(sets.expandedFiles).not.toContain("src/plain.ts");
  });

  it("the measure script counts Q1 and Q2 from the sets", () => {
    const c = counts(sets);
    expect(c.q1ImplicitConversions).toBe(1);
    expect(c.q2GeneratedOnly).toBe(1);
    expect(c.suppressedByRule.TypeRewriteAssignment).toBe(1);
  });
});

describe.skipIf(!hasBuild)("TYPESUGAR_MEASURE_SKIP_SOURCE_CHECK", () => {
  it("A gets no semantic check; B's check still reports the errors, at their source positions", () => {
    const { sets, output } = check(project(), { TYPESUGAR_MEASURE_SKIP_SOURCE_CHECK: "1" });
    expect(
      sets.aRaw.filter((d) => d.category === "error"),
      output
    ).toEqual([]);
    expect(at(sets.reported, "src/plain.ts", 2322, 1)).toHaveLength(1);
    expect(at(sets.reported, "src/opaque.ts", 2322, 6)).toHaveLength(1);
    // The runtime view hides the conversion in B, as the rule did in A.
    expect(at(sets.reported, "src/opaque.ts", 2322, 5)).toHaveLength(0);
  }, 120_000);
});

describe("measure-check-models classify()", () => {
  const d = (file: string, line: number, code: number, extra: Partial<D> = {}): D => ({
    file,
    line,
    column: 1,
    code,
    category: "error",
    message: `m${code}`,
    ...extra,
  });
  const base: Sets = {
    aRaw: [],
    aAfterRules: [],
    aSuppressed: [],
    bRaw: [],
    bAfterRules: [],
    bDeclaredRaw: [],
    reported: [],
    expandedFiles: [],
  };

  it("gives each difference between A after rules and B raw one class", () => {
    const sets: Sets = {
      ...base,
      aAfterRules: [d("a.ts", 1, 2304), d("a.ts", 2, 2322)],
      aSuppressed: [d("a.ts", 6, 2322, { rule: "TypeRewriteAssignment" })],
      bRaw: [
        d("a.ts", 2, 2322), // in both: no difference
        d("a.ts", 3, 1360, { generated: true }),
        d("a.ts", 4, 2551, { blindSpot: true }),
        d("a.ts", 5, 7006),
        d("a.ts", 6, 2322),
        d("a.ts", 7, 18047),
        d("a.ts", 9, 2322, { mappingFailure: true }),
        // An unmapped one's line is in the expanded text: no match with A's line 2.
        d("a.ts", 2, 2322, { unmapped: true }),
      ],
      bDeclaredRaw: [
        d("a.ts", 2, 2322),
        d("a.ts", 3, 1360),
        d("a.ts", 4, 2551),
        d("a.ts", 5, 7006),
        d("a.ts", 6, 2322),
        d("a.ts", 9, 2322),
        // Same place and code as B raw's, printed differently: not a difference.
        d("a.ts", 4, 2551, { message: "printed differently" }),
        d("a.ts", 8, 2740),
      ],
    };
    const got = classify(sets).map((x: D & { class: string }) => `${x.class} ${x.line} ${x.code}`);
    expect(got).toEqual([
      "phantom-or-discarded 1 2304",
      "generated-only 3 1360",
      "real-error-found 4 2551",
      "expansion-induced 5 7006",
      "hidden-by-rule:TypeRewriteAssignment 6 2322",
      "underlying-view 7 18047",
      "mapping-failure 9 2322",
      "generated-only 2 2322",
      "opaque-view 8 2740",
    ]);
  });
});
