/**
 * Macro identity in the registry (PEP-060 item 8; arch-engine R5).
 *
 * A macro is identified by (kind, module, exportName ?? name), not by its
 * bare name: two packages may register the
 * same name and both stay loaded, and the import the user wrote decides which
 * one expands. Concrete case: @typesugar/validate's `assert<T>()` and
 * @typesugar/testing's `assert(cond)` — loading the second used to throw
 * "Expression macro 'assert' is already registered", order-dependently.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import {
  computeFileLabelScope,
  createRegistry,
  defineExpressionMacro,
  defineAttributeMacro,
  defineDeriveMacro,
  defineLabeledBlockMacro,
  defineTaggedTemplateMacro,
  defineTypeMacro,
  MissingMacroModuleError,
} from "@typesugar/core";
import type { MacroDefinition, MacroRegistry } from "@typesugar/core";

const id = (_ctx: unknown, call: ts.CallExpression) => call;

const validateAssert = defineExpressionMacro({
  name: "assert",
  module: "@typesugar/validate",
  description: "Generate an assertion function",
  expand: id,
});
const testingAssert = defineExpressionMacro({
  name: "assert",
  module: "@typesugar/testing",
  description: "Assert with sub-expression capture",
  expand: id,
});

function registerAll(registry: MacroRegistry, macros: MacroDefinition[]): void {
  for (const m of macros) registry.register(m);
}

describe("module-qualified macro identity", () => {
  for (const [label, order] of [
    ["validate first", [validateAssert, testingAssert]],
    ["testing first", [testingAssert, validateAssert]],
  ] as const) {
    it(`two modules' same-named macros coexist (${label})`, () => {
      const registry = createRegistry();
      expect(() => registerAll(registry, [...order])).not.toThrow();
      expect(registry.getByModuleExport("@typesugar/validate", "assert", "expression")).toBe(
        validateAssert
      );
      expect(registry.getByModuleExport("@typesugar/testing", "assert", "expression")).toBe(
        testingAssert
      );
      // Candidates are listed in registration order; both are present.
      expect(new Set(registry.getCandidates("assert", "expression"))).toEqual(
        new Set([validateAssert, testingAssert])
      );
      // A bare-name lookup cannot choose between two modules: it never
      // silently returns whichever loaded first.
      expect(registry.getExpression("assert")).toBeUndefined();
      expect(registry.getAll().filter((m) => m.name === "assert")).toHaveLength(2);
    });
  }

  it("a bare-name lookup still finds a name with a single provider", () => {
    const registry = createRegistry();
    registry.register(testingAssert);
    expect(registry.getExpression("assert")).toBe(testingAssert);
  });

  it("re-registering the same (module, name) is idempotent and keeps the first object", () => {
    const registry = createRegistry();
    registry.register(validateAssert);
    // An ESM and a CJS (or src and dist) copy of the same package: same
    // identity, same definition, different object.
    const copy = { ...validateAssert };
    expect(() => registry.register(copy)).not.toThrow();
    expect(registry.getByModuleExport("@typesugar/validate", "assert", "expression")).toBe(
      validateAssert
    );
    expect(registry.getCandidates("assert", "expression")).toEqual([validateAssert]);
  });

  it("two different definitions for the same (module, name) still error, naming both", () => {
    const registry = createRegistry();
    registry.register(validateAssert);
    const other = defineExpressionMacro({
      name: "assert",
      module: "@typesugar/validate",
      description: "Something else entirely",
      expand: id,
    });
    expect(() => registry.register(other)).toThrow(
      /'assert'.*@typesugar\/validate.*already registered/s
    );
  });

  it("the same name in different kinds of one module coexists", () => {
    const registry = createRegistry();
    const attr = defineAttributeMacro({
      name: "mock",
      module: "@typesugar/testing",
      expand: (_c, _d, target) => target,
    });
    const expr = defineExpressionMacro({ name: "mock", module: "@typesugar/testing", expand: id });
    registry.register(attr);
    registry.register(expr);
    expect(registry.getByModuleExport("@typesugar/testing", "mock", "attribute")).toBe(attr);
    expect(registry.getByModuleExport("@typesugar/testing", "mock", "expression")).toBe(expr);
  });

  it("refuses a macro that doesn't say its module, whatever its kind, and says what to add", () => {
    // As JavaScript, or a cast, may write it: the type asks for the module.
    const said = (name: string) => ({ name, module: "", expand: id }) as never;
    for (const macro of [
      defineExpressionMacro(said("nowhere")),
      defineAttributeMacro(said("nowhere")),
      defineDeriveMacro(said("nowhere")),
      defineTaggedTemplateMacro(said("nowhere")),
      defineTypeMacro(said("nowhere")),
      { ...testingAssert, name: "nowhere", module: undefined } as never,
    ]) {
      const registry = createRegistry();
      const register = () => registry.register(macro);
      expect(register).toThrow(MissingMacroModuleError);
      expect(register).toThrow(
        "The definition of 'nowhere' has no `module`. " +
          'Add the package that exports it, as in `module: "my-macros"`'
      );
      expect(registry.getAll()).toEqual([]);
    }
  });

  it("labels are identified per package: two packages may offer the same label (PEP-066 §6)", () => {
    const registry = createRegistry();
    const expand = () => [] as ts.Statement[];
    const a = defineLabeledBlockMacro({
      name: "a",
      label: "go",
      syntaxModule: "pkg-a/syntax",
      expand,
    });
    const b = defineLabeledBlockMacro({
      name: "b",
      label: "go",
      syntaxModule: "pkg-b/syntax",
      expand,
    });
    registry.register(a);
    registry.register(b);
    expect(registry.getLabelMacro("pkg-a", "go")).toBe(a);
    expect(registry.getLabelMacro("pkg-b", "go")).toBe(b);
    expect(registry.findLabelMacros("go")).toEqual([a, b]);
    // The same label twice from ONE package is still a conflict.
    expect(() =>
      registry.register(
        defineLabeledBlockMacro({ name: "c", label: "go", syntaxModule: "pkg-a/other", expand })
      )
    ).toThrow(/Label 'go' of package 'pkg-a'/);
  });

  it("a label macro needs no module: its syntax module exports its labels", () => {
    const registry = createRegistry();
    const macro = { name: "x", label: "x", syntaxModule: "pkg-x/syntax", expand: () => [] };
    registry.register(defineLabeledBlockMacro(macro));
    expect(registry.getLabelMacro("pkg-x", "x")?.name).toBe("x");
  });

  it("a label macro must declare the syntax module that exports its labels", () => {
    const registry = createRegistry();
    expect(() =>
      registry.register(defineLabeledBlockMacro({ name: "x", label: "x", expand: () => [] }))
    ).toThrow(/declares no `syntaxModule`/);
  });

  it("getAll lists each macro once (exportName aliases and multi-label macros included)", () => {
    const registry = createRegistry();
    const aliased = defineExpressionMacro({
      name: "config.when",
      exportName: "when",
      module: "typesugar",
      expand: id,
    });
    const multi = defineLabeledBlockMacro({
      name: "multi",
      label: ["m1", "m2"],
      syntaxModule: "@test/multi/syntax",
      expand: () => [],
    });
    registry.register(aliased);
    registry.register(multi);
    expect(registry.getAll()).toEqual([aliased, multi]);
    expect(registry.getExpression("when")).toBe(aliased);
    expect(registry.getExpression("config.when")).toBe(aliased);
    // A label is identified by (package of its syntax module, label name).
    expect(registry.getLabelMacro("@test/multi", "m2")).toBe(multi);
  });
});

describe("two installed versions of a package", () => {
  const macroOf = (description: string) =>
    defineExpressionMacro({ name: "go", module: "pkg", description, expand: id });
  const labelOf = (description: string, label: string[]) =>
    defineLabeledBlockMacro({
      name: "steps",
      label,
      syntaxModule: "pkg/syntax",
      description,
      expand: () => [],
    });
  const [one, two] = ["/app/node_modules/pkg", "/app/node_modules/lib/node_modules/pkg"];

  it("each keeps its macro, and a file of the package says which", () => {
    const registry = createRegistry();
    const [first, second] = [macroOf("1"), macroOf("2")];
    registry.loadFrom(
      () => one,
      () => registry.register(first)
    );
    registry.loadFrom(
      () => two,
      () => registry.register(second)
    );
    expect(registry.getAll()).toEqual([first]);
    expect(registry.getExpression("go")).toBe(first);
    expect(registry.copyFor(first, [`${two}/index.d.ts`])).toBe(second);
    expect(registry.copyFor(second, ["/app/src/a.ts", `${one}/index.d.ts`])).toBe(first);
    expect(registry.copyFor(second, ["/app/src/a.ts"])).toBe(second);
  });

  it("a version that isn't loaded has no macros", () => {
    const registry = createRegistry();
    const macro = macroOf("1");
    registry.loadFrom(
      () => one,
      () => registry.register(macro)
    );
    expect(registry.copyFor(macro, [`${one}/index.d.ts`])).toBe(macro);
    expect(registry.copyFor(macro, [`${two}/index.d.ts`])).toBeUndefined();
  });

  it("a macro or a label that only the other version has isn't there", () => {
    const registry = createRegistry();
    const [first, second] = [labelOf("1", ["a"]), labelOf("2", ["a", "b"])];
    registry.loadFrom(
      () => one,
      () => registry.register(first)
    );
    registry.loadFrom(
      () => two,
      () => registry.register(second)
    );
    expect(registry.getLabelMacro("pkg", "a", [`${two}/syntax.d.ts`])).toBe(second);
    expect(registry.getLabelMacro("pkg", "b")).toBe(second);
    expect(registry.getLabelMacro("pkg", "b", [`${one}/syntax.d.ts`])).toBeUndefined();
    // Where imports don't resolve, both versions are one offer of a label.
    const file = ts.createSourceFile("/app/a.ts", `import "pkg/syntax";`, ts.ScriptTarget.Latest);
    const { bindings, problems } = computeFileLabelScope(file, undefined, registry);
    expect(problems).toEqual([]);
    expect(bindings.get("a")?.macro).toBe(first);
    expect(bindings.get("b")?.macro).toBe(second);
  });

  it("a macro that no loader brought is the only one: what a loader brings is left out", () => {
    const registry = createRegistry();
    const [own, ownLabel] = [macroOf("1"), labelOf("1", ["a"])];
    for (const macro of [own, ownLabel]) registry.register(macro);
    registry.loadFrom(
      () => two,
      () => [macroOf("2"), labelOf("2", ["a"])].forEach((macro) => registry.register(macro))
    );
    expect(registry.getAll()).toEqual([own, ownLabel]);
    expect(registry.copyFor(own, [`${two}/index.d.ts`])).toBe(own);
    expect(registry.getLabelMacro("pkg", "a", [`${two}/syntax.d.ts`])).toBe(ownLabel);
    expect(() => registry.register(macroOf("2"))).toThrow(/already registered/);
  });

  it("two definitions from one folder are a conflict, and a macro stays in its first folder", () => {
    const registry = createRegistry();
    const macro = macroOf("1");
    const load = (folder: string, loaded: ReturnType<typeof macroOf>) =>
      registry.loadFrom(
        () => folder,
        () => registry.register(loaded)
      );
    load(one, macro);
    expect(() => load(one, macroOf("2"))).toThrow(/already registered/);
    load(two, macro);
    expect(registry.copyFor(macro, [`${one}/index.d.ts`])).toBe(macro);
    expect([...registry.loadedFolders()]).toEqual([one]);
  });
});
