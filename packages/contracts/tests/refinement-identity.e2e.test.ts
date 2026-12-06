/**
 * Refinement facts by declaration, through the real pipeline, EXECUTED.
 *
 * One on-disk project, one Program. Two modules each declare a refined `Pos`
 * with different facts (`$ > 0` and `$ > 10`); a consumer uses both through
 * renamed imports, plus the built-in `Positive` through a renamed import and
 * a local alias. With `proveAtCompileTime`, a check is elided exactly when
 * the facts of the type the parameter names prove it, which the tests
 * observe by running the output: an elided check lets a bad value through.
 * The consumer's output is identical whatever order the files are
 * transformed in, since nothing is registered while a file expands.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";
// The transformer is a sibling workspace package (not a dependency of
// contracts); import its pipeline from source, as contracts-e2e does.
import { TransformationPipeline } from "../../transformer/src/pipeline.js";
import "@typesugar/contracts/macros";
import * as contracts from "@typesugar/contracts";
import { setContractConfig } from "@typesugar/contracts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const FILES: Record<string, string> = {
  "src/a/pos.ts": `import type { Refined } from "@typesugar/type-system";
/** @refinement $ > 0 */
export type Pos = Refined<number, "Pos">;
`,
  "src/b/pos.ts": `import type { Refined } from "@typesugar/type-system";
/** @refinement $ > 10 */
export type Pos = Refined<number, "Pos">;
`,
  "src/custom.ts": `import type { Refined } from "@typesugar/type-system";
import { decidable } from "@typesugar/contracts";
/** @refinement $ < 0 */
@decidable("runtime")
export type Neg = Refined<number, "Neg">;
`,
  "src/consumer.ts": `import "@typesugar/contracts/syntax";
import type { Pos as PosA } from "./a/pos.js";
import type { Pos as PosB } from "./b/pos.js";
import type { Neg } from "./custom.js";
import type { Positive as P, Port } from "@typesugar/type-system";
type Local = P;

export function viaA(x: PosA): number {
  requires: { x > 5; }
  return x;
}
export function viaB(x: PosB): number {
  requires: { x > 5; }
  return x;
}
export function renamed(x: P): number {
  requires: { x > 0; }
  return x;
}
export function local(x: Local): number {
  requires: { x >= 0; }
  return x;
}
export function port(x: Port): number {
  requires: { Number.isInteger(x); }
  return x;
}
export function neg(x: Neg): number {
  requires: { x < 0; }
  return x;
}
export function plain(x: number): number {
  requires: { x > 0; }
  return x;
}
`,
};

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
afterEach(() => {
  setContractConfig({ mode: "full", proveAtCompileTime: false });
});

function makeProject(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "refinement-identity-")));
  dirs.push(dir);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  for (const [rel, content] of Object.entries(FILES)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

interface Output {
  code: string;
  errors: string[];
}

function transformInOrder(order: string[]): Record<string, Output> {
  const dir = makeProject();
  const pipeline = new TransformationPipeline(
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
    },
    Object.keys(FILES).map((rel) => path.join(dir, rel)),
    {}
  );
  const out: Record<string, Output> = {};
  for (const rel of order) {
    const result = pipeline.transform(path.join(dir, rel));
    out[rel] = {
      code: result.code,
      errors: (result.diagnostics ?? [])
        .filter((d) => d.severity === "error")
        .map((d) => String(d.message)),
    };
  }
  return out;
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

const ORDERS: Record<string, string[]> = {
  "definers first": ["src/a/pos.ts", "src/b/pos.ts", "src/custom.ts", "src/consumer.ts"],
  "consumer first": ["src/consumer.ts", "src/custom.ts", "src/b/pos.ts", "src/a/pos.ts"],
  interleaved: ["src/b/pos.ts", "src/consumer.ts", "src/a/pos.ts", "src/custom.ts"],
};

describe("refinement facts by declaration (executed)", () => {
  // The first transform that loads the contracts macros resets the contracts
  // config, so a setContractConfig() made before it is lost. Load them once
  // up front so each test's setting holds.
  beforeAll(() => {
    transformInOrder(["src/consumer.ts"]);
  });

  for (const [label, order] of Object.entries(ORDERS)) {
    it(`elides exactly the proven checks (${label})`, () => {
      setContractConfig({ proveAtCompileTime: true });
      const out = transformInOrder(order);
      for (const [file, o] of Object.entries(out)) expect(o.errors, file).toEqual([]);
      const m = load(out["src/consumer.ts"].code);

      // a's Pos only says x > 0: the check stays.
      expect(() => m.viaA(3)).toThrow(contracts.PreconditionError);
      // b's Pos says x > 10: proven, elided, so a bad value gets through.
      expect(m.viaB(3)).toBe(3);
      // Built-in Positive through a renamed import, and a local alias of it
      // (x >= 0 comes from Positive's @widens NonNegative).
      expect(m.renamed(-1)).toBe(-1);
      expect(m.local(-1)).toBe(-1);
      // Port @widens Int.
      expect(m.port(1.5)).toBe(1.5);
      // A user type with the decorator form of @decidable keeps its facts.
      expect(m.neg(1)).toBe(1);
      // No refined type, no facts.
      expect(() => m.plain(-1)).toThrow(contracts.PreconditionError);

      // The decorator on the type alias is gone from the output.
      expect(out["src/custom.ts"].code).not.toContain("@decidable");
    });
  }

  it("gives byte-identical output in every order", () => {
    setContractConfig({ proveAtCompileTime: true });
    const outputs = Object.values(ORDERS).map((order) => transformInOrder(order));
    for (const file of Object.keys(FILES)) {
      const codes = outputs.map((o) => o[file].code);
      expect(new Set(codes).size, file).toBe(1);
    }
  });

  it("keeps every check when proveAtCompileTime is off", () => {
    const m = load(transformInOrder(ORDERS["definers first"])["src/consumer.ts"].code);
    expect(() => m.viaB(3)).toThrow(contracts.PreconditionError);
    expect(() => m.renamed(-1)).toThrow(contracts.PreconditionError);
  });
});
