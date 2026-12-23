/**
 * A package's `./macros` entry is loaded with require(), so it registers into
 * the CommonJS build of @typesugar/core and @typesugar/macros, while the
 * transformer (ESM) reads the ESM build. Every registry a `./macros` entry can
 * write must therefore be one store shared by both builds, as `globalRegistry`
 * and `instanceScanner` already are (neverthrow case study F20: fp's
 * Option/Either algebras and neverthrow's Result source were registered into
 * the CommonJS copy, so return-type specialisation never ran in an installed
 * project).
 *
 * Loads the built packages (CI's test job downloads them; locally, build
 * first).
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

async function bothBuilds(pkg: "core" | "macros") {
  const dist = path.join(root, "packages", pkg, "dist");
  // ESM first, as in the transformer, which imports these before the macro
  // loader require()s any ./macros entry.
  const esm = await import(pathToFileURL(path.join(dist, "index.js")).href);
  const cjs = require(path.join(dist, "index.cjs"));
  // Two module instances, as in a real install: each has its own functions.
  expect(cjs.registerResultSource ?? cjs.registerSyntaxMarkerFallback).not.toBe(
    esm.registerResultSource ?? esm.registerSyntaxMarkerFallback
  );
  return { cjs, esm };
}

/** Derive `typeclass` for `typeName` in `text` through the CJS build of
 * @typesugar/macros, after the ESM build has loaded (as in a `./macros`
 * entry calling into the derivation engine). */
async function deriveThroughCjs(
  text: string,
  typeclass: { module: string; name: string },
  typeName: string
) {
  const macrosDist = path.join(root, "packages", "macros", "dist");
  await import(pathToFileURL(path.join(macrosDist, "index.js")).href);
  const cjs = require(path.join(macrosDist, "index.cjs"));
  const core = require(path.join(root, "packages", "core", "dist", "index.cjs"));
  const fileName = "/f20-derive.ts";
  const options: ts.CompilerOptions = { strict: true, target: ts.ScriptTarget.ES2022, noLib: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, lang) =>
    name === fileName ? ts.createSourceFile(name, text, lang, true) : getSourceFile(name, lang);
  host.fileExists = (name) => name === fileName || ts.sys.fileExists(name);
  const program = ts.createProgram([fileName], options, host);
  const sourceFile = program.getSourceFile(fileName)!;
  let result: { expression: unknown; trace: { result: string }[] } | undefined;
  ts.transform(sourceFile, [
    (transformContext) => {
      const ctx = core.createMacroContext(program, sourceFile, transformContext);
      result = cjs.tryDeriveViaGeneric(ctx, typeclass, typeName);
      return (sf) => sf;
    },
  ]);
  return result!;
}

/** std's Eq, as derivation strategies are keyed (PEP-060 item 13). */
const STD_EQ = { module: "@typesugar/std", name: "Eq" };

describe("registries a ./macros entry writes are shared by the CJS and ESM builds (F20)", () => {
  // Runs first, so this file loads the ESM build before the CJS one.
  // Review of #124: a strategy reads state private to the copy that defined
  // it, so loading the CJS copy after the ESM one must not replace the ESM
  // copy's built-in strategies (summon<Eq<Union>>() returned null).
  it("loading the other build keeps the first build's built-in derivations", async () => {
    const dist = path.join(root, "packages", "macros", "dist");
    const esm = await import(pathToFileURL(path.join(dist, "index.js")).href);
    const eq = esm.getGenericDerivation(STD_EQ);
    expect(eq).toBeDefined();
    require(path.join(dist, "index.cjs"));
    expect(esm.getGenericDerivation(STD_EQ)).toBe(eq);
  });

  // Review of #124: whichever copy registered a strategy, it must read the
  // same mirror state as the copy that calls it. The CJS copy computes the
  // union's mirror; the Eq strategy in the shared table is the ESM copy's.
  it("a derivation called through the other build finds its mirror types", async () => {
    const shape = `export type F20Shape =
      | { kind: "circle"; r: number }
      | { kind: "square"; side: number };`;
    const result = await deriveThroughCjs(shape, STD_EQ, "F20Shape");
    expect(result.expression).not.toBeNull();
  });

  // Review of #124: the shared Clone strategy (ESM) refuses with the ESM
  // build's DerivationRefused; the CJS caller must still report it as a
  // failed derivation, not throw it.
  it("a refusal from the other build's strategy is a failed derivation, not a throw", async () => {
    const secret = `export class F20Secret { #k = 1; x = 2; }`;
    const result = await deriveThroughCjs(
      secret,
      { module: "@typesugar/std", name: "Clone" },
      "F20Secret"
    );
    expect(result.expression).toBeNull();
    expect(result.trace.some((t: { result: string }) => t.result === "rejected")).toBe(true);
  });

  // The transformer (ESM) records the instances a `@derive` generates in this pass;
  // a macro loaded from a `./macros` entry looks them up through the CJS build.
  it("the instance scanner", async () => {
    const { cjs, esm } = await bothBuilds("macros");
    expect(esm.instanceScanner).toBeDefined();
    expect(cjs.instanceScanner).toBe(esm.instanceScanner);
  });

  it("result sources", async () => {
    const { cjs, esm } = await bothBuilds("macros");
    cjs.registerResultSource({
      name: "F20 source",
      type: { module: "f20-lib", name: "Result" },
      ok: [{ module: "f20-lib", name: "ok" }],
      err: [{ module: "f20-lib", name: "err" }],
    });
    expect(esm.getResultSources().map((s: { name: string }) => s.name)).toContain("F20 source");
  });

  it("result algebras", async () => {
    const { cjs, esm } = await bothBuilds("macros");
    cjs.registerResultAlgebra({
      name: "F20 algebra",
      targetTypes: [{ module: "f20-lib", name: "Target" }],
      rewriteOk: (_ctx: unknown, v: unknown) => v,
      rewriteErr: (_ctx: unknown, e: unknown) => e,
      preservesError: true,
    });
    expect(esm.getResultAlgebras().map((a: { name: string }) => a.name)).toContain("F20 algebra");
  });

  it("generic derivations", async () => {
    const { cjs, esm } = await bothBuilds("macros");
    const strategy = { typeclassName: "F20Show", deriveProduct: () => "", deriveSum: () => "" };
    cjs.registerGenericDerivation({ module: "f20-lib", name: "F20Show" }, strategy);
    expect(esm.hasGenericDerivation({ module: "f20-lib", name: "F20Show" })).toBe(true);
  });

  it("syntax-marker fallbacks", async () => {
    const { cjs, esm } = await bothBuilds("core");
    cjs.registerSyntaxMarkerFallback("f20-lib/syntax/x", { methods: ["F20"] });
    expect(esm.getSyntaxMarkerFallback("f20-lib/syntax/x")).toBeDefined();
  });

  it("diagnostic suppression rules", async () => {
    const { cjs, esm } = await bothBuilds("core");
    const rule = { name: "f20-rule", errorCodes: [99999], shouldSuppress: () => false };
    cjs.registerDiagnosticSuppressionRule(rule);
    expect(esm.getDiagnosticSuppressionRules().map((r: { name: string }) => r.name)).toContain(
      "f20-rule"
    );
  });

  it("type rewrite providers", async () => {
    const { cjs, esm } = await bothBuilds("core");
    const before = esm.hasTypeRewriteProviders();
    const unregister = cjs.registerTypeRewriteProvider(() => []);
    try {
      expect(esm.hasTypeRewriteProviders()).toBe(true);
    } finally {
      unregister();
    }
    expect(esm.hasTypeRewriteProviders()).toBe(before);
  });

  it("config loaded or set in one build is read by the other", async () => {
    const { cjs, esm } = await bothBuilds("core");
    try {
      esm.config.set({ f20: { mode: "shared" } });
      expect(cjs.config.get("f20.mode")).toBe("shared");
    } finally {
      esm.config.reset();
    }
  });

  it("exports registered for import suggestions", async () => {
    const { cjs, esm } = await bothBuilds("core");
    try {
      cjs.registerExport({ name: "F20Thing", module: "f20-lib", kind: "typeclass" });
      expect(esm.getExportIndex().typeclassToModule.get("F20Thing")).toBe("f20-lib");
    } finally {
      esm.resetExportIndex();
    }
  });

  it('the resolution scope ("use no typesugar") the transformer records', async () => {
    const { cjs, esm } = await bothBuilds("core");
    const sf = ts.createSourceFile(
      "/f20-optout.ts",
      "export const x = 1;",
      ts.ScriptTarget.ES2022,
      true
    );
    esm.globalResolutionScope.setOptedOut(sf.fileName, true);
    try {
      expect(cjs.isInOptedOutScope(sf, sf.statements[0])).toBe(true);
    } finally {
      esm.globalResolutionScope.clearScope(sf.fileName);
    }
  });

  it("the suppression audit mode", async () => {
    const { cjs, esm } = await bothBuilds("core");
    esm.setDiagnosticSuppressionAuditMode(true);
    try {
      expect(cjs.isDiagnosticSuppressionAuditEnabled()).toBe(true);
    } finally {
      esm.setDiagnosticSuppressionAuditMode(undefined);
    }
  });
});
