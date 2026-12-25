/**
 * Each derive marker `typesugar` exports is also a TYPE, the typeclass it
 * derives, so one import serves both `@derive(Clone)` and `Clone<Point>`.
 * Without the type, `summon<Clone<Point>>()` is `any` and `copy === p` is never
 * rewritten: the operator rewrite needs `copy`'s type.
 *
 * These tests read the BUILT package (`dist/*.d.ts`), as a consumer does. Each
 * test builds one program for all its cases, because the program is the cost.
 */
import { it, expect } from "vitest";
import * as path from "node:path";
import * as ts from "typescript";
import { transformCode } from "@typesugar/transformer";

const pkgRoot = path.resolve(__dirname, "..");
const FILE = path.join(pkgRoot, "tests", "__derive_marker_types__.ts");

/** Plain `tsc` (no typesugar) on `code`, resolving `typesugar` to the built package. */
function plainTsc(code: string) {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    experimentalDecorators: true,
    skipLibCheck: false,
    noEmit: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  host.readFile = (f) => (f === FILE ? code : readFile(f));
  host.fileExists = (f) => f === FILE || fileExists(f);
  const program = ts.createProgram([FILE], options, host);
  const sf = program.getSourceFile(FILE)!;
  const checker = program.getTypeChecker();
  const diagnostics = ts
    .getPreEmitDiagnostics(program)
    .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
  const typeOf = (name: string): string => {
    let out = "?";
    const visit = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name) {
        out = checker.typeToString(checker.getTypeAtLocation(n.name));
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
  };
  return { diagnostics, typeOf };
}

const POINT = `class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}`;

const MARKERS = [
  "Eq",
  "Ord",
  "Clone",
  "Debug",
  "Hash",
  "Default",
  "Json",
  "TypeGuard",
  "Show",
  "Semigroup",
  "Monoid",
];

it("plain tsc: every marker is std's typeclass, and summon returns it", () => {
  const r = plainTsc(`import { derive, summon, typeInfo, ${MARKERS.join(", ")} } from "typesugar";
import type { TypeInfo, FieldInfo, MethodInfo, ParameterInfo } from "typesugar";
import { defineConfig, type MacroContext, type MacroKind, type TypesugarConfig } from "typesugar";
import type * as core from "@typesugar/core";
import type * as std from "@typesugar/std";
import type * as fp from "@typesugar/fp";
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
${MARKERS.map((n) => `export const same${n}: Same<${n}<number>, std.${n}<number>> = true;`).join("\n")}
export const sameCore: [
  Same<MacroContext, core.MacroContext>,
  Same<MacroKind, core.MacroKind>,
  Same<ReturnType<typeof defineConfig>, TypesugarConfig>,
] = [true, true, true];
export const isKind: MacroKind = "expression";
export const sameFpShow: Same<Show<number>, fp.Show<number>> = true;
/** @derive(Eq, Clone) */
${POINT}
const p = new Point(1, 2);
export const copy = summon<Clone<Point>>().clone(p);
export const eq = summon<Eq<Point>>().equals(p, copy);
export const info: TypeInfo = typeInfo<Point>();
export const fields: FieldInfo[] | undefined = info.fields;
export const methods: MethodInfo[] | undefined = info.methods;
export const params: ParameterInfo[] | undefined = methods?.[0]?.parameters;
`);
  expect(r.diagnostics).toEqual([]);
  expect(r.typeOf("copy")).toBe("Point");
  expect(r.typeOf("eq")).toBe("boolean");
});

it("the transformer: an unannotated summon result drives `===`, and a renamed marker is the same typeclass", () => {
  const r = transformCode(
    `import "@typesugar/std/syntax/eq/ops";
import { derive, summon, Eq, Clone, Clone as Copyable } from "typesugar";
/** @derive(Eq, Clone) */
${POINT}
const p = new Point(1, 2);
const copy = summon<Clone<Point>>().clone(p);
export const same = copy === p;
export const renamed = summon<Copyable<Point>>().clone(p);
`,
    { fileName: FILE }
  );
  expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  expect(r.code).toContain("const copy = Point.Clone.clone(p);");
  expect(r.code).toMatch(/export const same = Point\.Eq\.equals\(copy, p\)|a\.x === b\.x/);
  expect(r.code).not.toContain("copy === p");
  expect(r.code).toContain("export const renamed = Point.Clone.clone(p);");
});
