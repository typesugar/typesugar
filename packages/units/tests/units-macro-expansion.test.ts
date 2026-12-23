/**
 * MU-3 / MU-21: the `units` macro's expansion, executed.
 *
 * Runs real source through the in-memory transformer (`transformCode`), then
 * EXECUTES the output with `@typesugar/units` bound to this package's runtime
 * entry. The bug class here (a bare constructor identifier with its import
 * stripped → ReferenceError, or a capture of a user's local `meters`) only
 * shows up when the generated code runs, so these tests do not grep text.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import "../src/macros.js"; // registers the `units` macro
import * as unitsRuntime from "../src/index.js";
import { transformCode } from "../../transformer-core/src/index.js";

const FILE = "/virtual/units-macro-expansion.ts";

function expand(source: string) {
  const result = transformCode(source, { fileName: FILE });
  const messages = (result.diagnostics ?? []).map((d) => String(d.message));
  return { code: result.code, messages };
}

/** Transpile the transformed TS to CJS and run it; returns its exports. */
function run(code: string): Record<string, unknown> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, unknown> };
  const req = (id: string) => {
    if (id === "@typesugar/units") return unitsRuntime;
    throw new Error(`unexpected require(${id})`);
  };
  new Function("require", "module", "exports", js)(req, mod, mod.exports);
  return mod.exports;
}

describe("units macro expansion (executed)", () => {
  it("tagged template with only `units` imported runs and yields the right quantity", () => {
    const { code, messages } = expand(
      `import { units } from "@typesugar/units";\nexport const speed = units\`100 km/h\`;\n`
    );
    expect(messages).toEqual([]);
    // The macro must have expanded (not fallen back to the runtime tag).
    expect(code).not.toContain("units`");
    const out = run(code);
    const speed = out.speed as unitsRuntime.Unit<unitsRuntime.Velocity>;
    expect(speed).toBeInstanceOf(unitsRuntime.Unit);
    expect(speed.value).toBeCloseTo(100 / 3.6, 12);
    expect(speed.symbol).toBe("km/h");
  });

  it('call forms units("5 m") and units(5, "kg") run with only `units` imported', () => {
    const { code, messages } = expand(
      `import { units } from "@typesugar/units";\n` +
        `export const a = units("5 m");\nexport const b = units(5, "kg");\n`
    );
    expect(messages).toEqual([]);
    const out = run(code);
    expect((out.a as unitsRuntime.Unit<unitsRuntime.Length>).toString()).toBe("5 m");
    expect((out.b as unitsRuntime.Unit<unitsRuntime.Mass>).toString()).toBe("5 kg");
  });

  it("does not capture a top-level user binding with the constructor's name", () => {
    const { code, messages } = expand(
      `import { units } from "@typesugar/units";\n` +
        `export const meters = 42;\nexport const d = units\`5 m\`;\n`
    );
    expect(messages).toEqual([]);
    const out = run(code);
    expect(out.meters).toBe(42);
    expect((out.d as unitsRuntime.Unit<unitsRuntime.Length>).toString()).toBe("5 m");
  });

  it("does not capture a local binding with the constructor's name, at any depth", () => {
    const { code, messages } = expand(
      `import { units } from "@typesugar/units";\n` +
        `export function f() { const meters = (n: number) => n * 1000; return [meters(1), units\`5 m\`]; }\n` +
        `export function g(b: boolean) { if (b) { var meters = 1; } return [meters!, units\`5 m\`]; }\n` +
        `export function h(x: number) { switch (x) { case 0: const meters = 1; return meters; default: return units\`5 m\`; } }\n`
    );
    expect(messages).toEqual([]);
    const { f, g, h } = run(code) as Record<string, (arg?: unknown) => any>;
    expect(f().map(String)).toEqual(["1000", "5 m"]);
    expect(g(true).map(String)).toEqual(["1", "5 m"]);
    expect(String(h(1))).toBe("5 m");
  });

  it("a literal without a unit is a dimensionless quantity", () => {
    const { code, messages } = expand(
      `import { units, meters } from "@typesugar/units";\n` +
        `export const n = units\`42\`;\nexport const m = n.mul(meters(2));\n`
    );
    expect(messages).toEqual([]);
    const out = run(code);
    expect(out.n).toBeInstanceOf(unitsRuntime.Unit);
    expect((out.n as unitsRuntime.Unit<unitsRuntime.Dimensionless>).value).toBe(42);
    expect(String(out.m)).toBe("84");
  });

  it("negative literals expand and run (prefix-minus, not a negative numeric literal)", () => {
    const { code, messages } = expand(
      `import { units } from "@typesugar/units";\n` +
        `export const a = units\`-5 m\`;\nexport const b = units("-2.5 kg");\nexport const c = units\`-3\`;\n`
    );
    expect(messages).toEqual([]);
    const out = run(code);
    expect((out.a as unitsRuntime.Unit<unitsRuntime.Length>).value).toBe(-5);
    expect((out.a as unitsRuntime.Unit<unitsRuntime.Length>).toString()).toBe("-5 m");
    expect((out.b as unitsRuntime.Unit<unitsRuntime.Mass>).value).toBe(-2.5);
    expect(String(out.c)).toBe("-3");
  });

  it("leaves another module's function named `units` alone (math's modUnits)", () => {
    // @typesugar/math exports its own `units(modulus)` as `modUnits`. Once the
    // import resolves, the call's original export name is `units`; the units
    // macro must still only fire for the placeholder from @typesugar/units.
    const files: Record<string, string> = {
      [FILE]:
        `import { units as modUnits } from "./modular";\n` + `export const u = modUnits(6);\n`,
      "/virtual/modular.ts": `export function units(n: number): number[] { return [n]; }\n`,
    };
    const host: ts.CompilerHost = {
      getSourceFile: (f, v) =>
        f in files
          ? ts.createSourceFile(f, files[f], v, true)
          : f.includes("lib.") && f.endsWith(".d.ts")
            ? ts.createSourceFile(f, "", v, true)
            : undefined,
      getDefaultLibFileName: () => "lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "/",
      getDirectories: () => [],
      fileExists: (f) => f in files,
      readFile: (f) => files[f],
      getCanonicalFileName: (f) => f,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    };
    const result = transformCode(files[FILE], { fileName: FILE, compilerHost: host });
    const messages = (result.diagnostics ?? []).map((d) => String(d.message));
    expect(messages).toEqual([]);
    expect(result.code).toContain("modUnits(6)");
  });

  it("rejects Object.prototype keys as units with a diagnostic (MU-21)", () => {
    for (const key of ["toString", "hasOwnProperty", "constructor", "__proto__"]) {
      const { messages } = expand(
        `import { units } from "@typesugar/units";\nexport const w = units\`5 ${key}\`;\n`
      );
      expect(messages.join("\n")).toContain(`Unknown unit: ${key}`);
      const { messages: m2 } = expand(
        `import { units } from "@typesugar/units";\nexport const w = units(5, "${key}");\n`
      );
      expect(m2.join("\n")).toContain(`Unknown unit: ${key}`);
    }
  });
});

describe("units runtime fallback (MU-21)", () => {
  it("throws Unknown unit for Object.prototype keys", () => {
    const tag = (s: string) =>
      unitsRuntime.units(Object.assign([s], { raw: [s] }) as unknown as TemplateStringsArray);
    for (const key of ["toString", "hasOwnProperty", "constructor", "__proto__", "valueOf"]) {
      expect(() => tag(`5 ${key}`)).toThrow(`Unknown unit: ${key}`);
    }
    expect(tag("5 m").toString()).toBe("5 m");
  });
});
