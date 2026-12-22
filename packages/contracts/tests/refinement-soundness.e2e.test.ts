/**
 * Refinement facts through the real pipeline, EXECUTED: the PR #120 review
 * findings.
 *
 * - A `$` that is not the free identifier (inside a string literal) never
 *   becomes the value, so `@refinement $.startsWith("$")` proves nothing
 *   about `s.startsWith("s")`: the check stays and runs.
 * - The decidability warning means one thing (see `emitFallbackWarning`):
 *   the parameter's declared type says `@decidable compile-time`, the failed
 *   condition is one of the facts it states, and the prover could not prove
 *   it. It is reported once, through the macro context (a diagnostic, not
 *   console output). A condition stronger than the type (`x > 10` on a
 *   `Positive`) is an ordinary runtime check and does not warn.
 * - `ignoreBrands` names are resolved at the parameter and compared by
 *   declaration.
 * - The `@decidable(...)` decorator becomes the JSDoc tag in the output, so
 *   the emitted `.d.ts` still carries the decidability.
 * - A `@widens` name that is not a refined type is reported as a diagnostic.
 * - `setContractConfig()` before the first transform holds (this file has
 *   no warm-up transform: the first test is the first transform).
 */

import { describe, it, expect, afterAll, afterEach, vi } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";
// The transformer is a sibling workspace package (not a dependency of
// contracts); import its pipeline from source, as contracts-e2e does.
import { TransformationPipeline } from "../../transformer/src/pipeline.js";
import "@typesugar/contracts/macros";
import { getRefinementDeclaration } from "@typesugar/contracts/macros";
import * as contracts from "@typesugar/contracts";
import { setContractConfig } from "@typesugar/contracts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const FILES: Record<string, string> = {
  "src/types.ts": `import type { Refined } from "@typesugar/type-system";
import { decidable } from "@typesugar/contracts";
/** @refinement $.startsWith("$") */
export type Dollars = Refined<string, "Dollars">;
/**
 * @refinement $.every((v) => v > 0)
 * @decidable compile-time
 */
export type AllPositive = Refined<number[], "AllPositive">;
/**
 * A negative number.
 * @refinement $ < 0
 */
@decidable("compile-time", "linear")
export type Neg = Refined<number, "Neg">;
/**
 * @refinement $.length > 0
 * @widens Lowercase
 */
export type LowerNonEmpty = Refined<string, "LowerNonEmpty">;
`,
  "src/consumer.ts": `import "@typesugar/contracts/syntax";
import type { Positive, Port, Email } from "@typesugar/type-system";
import type { Dollars, AllPositive, Neg, LowerNonEmpty } from "./types.js";

export function dollars(s: Dollars): string {
  requires: { s.startsWith("s"); }
  return s;
}
export function positive(x: Positive): number {
  requires: { x > 0; }
  return x;
}
export function stronger(x: Positive): number {
  requires: { x > 10; }
  return x;
}
export function strongerPort(x: Port): number {
  requires: { x > 80; }
  return x;
}
export function email(e: Email): string {
  requires: { e.length > 3; }
  return e;
}
export function allPositive(xs: AllPositive): number[] {
  requires: { xs.every((v) => v > 0); }
  return xs;
}
export function neg(x: Neg): number {
  requires: { x < 0; }
  return x;
}
export function lower(s: LowerNonEmpty): string {
  requires: { s.length > 0; }
  return s;
}
`,
};

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  types: [],
};

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
afterEach(() => {
  setContractConfig({
    mode: "full",
    proveAtCompileTime: false,
    decidabilityWarnings: { warnOnFallback: "warn", warnOnSMT: "info", ignoreBrands: [] },
  });
  vi.restoreAllMocks();
});

function makeProject(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "refinement-soundness-")));
  dirs.push(dir);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

interface Output {
  code: string;
  warnings: string[];
  errors: string[];
  /** Console output mentioning decidability, which should be none. */
  console: string[];
}

function transform(rel: string, files = FILES): Output {
  const dir = makeProject(files);
  const pipeline = new TransformationPipeline(
    OPTIONS,
    Object.keys(files).map((r) => path.join(dir, r)),
    {}
  );
  const spies = (["warn", "error", "info", "log"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {})
  );
  const result = pipeline.transform(path.join(dir, rel));
  const consoleOut = spies
    .flatMap((s) => s.mock.calls.map((c) => c.map(String).join(" ")))
    .filter((m) => m.includes("decidab"));
  for (const s of spies) s.mockRestore();
  const of = (severity: string) =>
    (result.diagnostics ?? []).filter((d) => d.severity === severity).map((d) => String(d.message));
  return { code: result.code, warnings: of("warning"), errors: of("error"), console: consoleOut };
}

/** Transpile to CJS and evaluate; `@typesugar/contracts` is the real runtime. */
function load(tsCode: string): Record<string, any> {
  const js = ts.transpileModule(tsCode, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports: Record<string, any> = {};
  const req = (id: string) => (id === "@typesugar/contracts" ? contracts : {});
  new Function("require", "exports", "module", js)(req, exports, { exports });
  return exports;
}

const decidabilityWarnings = (o: Output) =>
  [...o.warnings, ...o.errors].filter((m) => m.includes("@decidable compile-time"));

describe("refinement facts are sound (executed)", () => {
  // First in the file on purpose: no transform has loaded the contracts
  // macros yet, and the setting must still hold.
  it("honours setContractConfig() made before the first transform", () => {
    setContractConfig({ proveAtCompileTime: true });
    const m = load(transform("src/consumer.ts").code);
    // Proven from Positive's facts, so elided: a bad value gets through.
    expect(m.positive(-1)).toBe(-1);
  });

  it("a $ inside a string literal is not the value: the check stays", () => {
    setContractConfig({ proveAtCompileTime: true });
    const out = transform("src/consumer.ts");
    const m = load(out.code);
    // `$.startsWith("$")` once read as `s.startsWith("s")` and elided this.
    expect(() => m.dollars("$x")).toThrow(contracts.PreconditionError);
    expect(m.dollars("sx")).toBe("sx");
    // Email's regex keeps its `$` anchor; the unrelated check stays.
    expect(() => m.email("a@b")).toThrow(contracts.PreconditionError);
  });

  it("does not warn for a condition stronger than the type", () => {
    setContractConfig({ proveAtCompileTime: true });
    const out = transform("src/consumer.ts");
    const all = decidabilityWarnings(out);
    expect(all.some((m) => m.includes("x > 10"))).toBe(false);
    expect(all.some((m) => m.includes("x > 80"))).toBe(false);
    // Nothing goes to the console any more.
    expect(out.console).toEqual([]);
    const m = load(out.code);
    expect(() => m.stronger(5)).toThrow(contracts.PreconditionError);
    expect(() => m.strongerPort(80)).toThrow(contracts.PreconditionError);
  });

  it("warns once, as a diagnostic, when a compile-time claim is not proven", () => {
    setContractConfig({ proveAtCompileTime: true });
    const out = transform("src/consumer.ts");
    // AllPositive says `$.every((v) => v > 0)` is decidable at compile time;
    // the prover does not read arrow functions, so its own claim fell back.
    expect(decidabilityWarnings(out)).toEqual([
      "[typesugar] Refined type AllPositive (parameter 'xs') is @decidable compile-time, but the prover " +
        "could not prove xs.every((v) => v > 0), which the type states; a runtime check was emitted",
    ]);
    expect(out.console).toEqual([]);
    expect(() => load(out.code).allPositive([-1])).toThrow(contracts.PreconditionError);
  });

  it("reports an error instead when warnOnFallback is error", () => {
    setContractConfig({
      proveAtCompileTime: true,
      decidabilityWarnings: { warnOnFallback: "error", warnOnSMT: "info", ignoreBrands: [] },
    });
    const out = transform("src/consumer.ts");
    expect(out.errors.filter((m) => m.includes("AllPositive"))).toHaveLength(1);
    expect(out.warnings.filter((m) => m.includes("AllPositive"))).toEqual([]);
  });

  it("ignoreBrands names a refined type as the consumer's file sees it", () => {
    setContractConfig({
      proveAtCompileTime: true,
      decidabilityWarnings: {
        warnOnFallback: "warn",
        warnOnSMT: "info",
        ignoreBrands: ["AllPositive"],
      },
    });
    expect(decidabilityWarnings(transform("src/consumer.ts"))).toEqual([]);

    // Imported under another name, `AllPositive` resolves to nothing there.
    const renamed = {
      ...FILES,
      "src/consumer.ts": FILES["src/consumer.ts"]
        .replace("AllPositive, Neg", "AllPositive as AP, Neg")
        .replace("xs: AllPositive", "xs: AP"),
    };
    expect(decidabilityWarnings(transform("src/consumer.ts", renamed))).toHaveLength(1);
    setContractConfig({
      proveAtCompileTime: true,
      decidabilityWarnings: { warnOnFallback: "warn", warnOnSMT: "info", ignoreBrands: ["AP"] },
    });
    expect(decidabilityWarnings(transform("src/consumer.ts", renamed))).toEqual([]);
  });

  it("reports a @widens name that is not a refined type", () => {
    // Facts (and their problems) are read when the prover runs.
    setContractConfig({ proveAtCompileTime: true });
    const out = transform("src/consumer.ts");
    expect(
      out.warnings.some(
        (m) =>
          m.includes("LowerNonEmpty") &&
          m.includes('"Lowercase"') &&
          m.includes("not a refined type")
      )
    ).toBe(true);
  });
});

describe("@decidable(...) survives into the emitted declarations", () => {
  it("becomes the JSDoc tag, merged into the alias's own JSDoc", () => {
    const out = transform("src/types.ts");
    expect(out.errors).toEqual([]);
    expect(out.code).not.toContain("@decidable(");
    expect(out.code).toContain(
      "/**\n * A negative number.\n * @refinement $ < 0\n * @decidable compile-time linear\n */\n" +
        "export type Neg"
    );
  });

  it("reads back from the .d.ts emitted for the expanded file", () => {
    const expanded = transform("src/types.ts").code;
    const dir = makeProject({ "src/types.ts": expanded });
    const file = path.join(dir, "src/types.ts");
    let dts = "";
    ts.createProgram([file], { ...OPTIONS, declaration: true, emitDeclarationOnly: true }).emit(
      undefined,
      (name, text) => {
        if (name.endsWith(".d.ts")) dts = text;
      }
    );
    expect(dts).toContain("@decidable compile-time linear");

    // A library consumer's program sees the published declaration.
    const lib = makeProject({ "src/types.d.ts": dts });
    const program = ts.createProgram([path.join(lib, "src/types.d.ts")], OPTIONS);
    const decl = program
      .getSourceFile(path.join(lib, "src/types.d.ts"))!
      .statements.filter(ts.isTypeAliasDeclaration)
      .find((d) => d.name.text === "Neg")!;
    const neg = getRefinementDeclaration(program, decl)!;
    expect({
      predicate: neg.predicate,
      decidability: neg.decidability,
      s: neg.preferredStrategy,
    }).toEqual({
      predicate: "$ < 0",
      decidability: "compile-time",
      s: "linear",
    });
  });
});
