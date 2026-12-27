/**
 * PEP-052 Wave 3 — do-notation instance resolution scope tests.
 *
 * Phase 0 characterization: pins the CURRENT behavior of FlatMap/ParCombine
 * lookup so the scope-resolution migration (Phases 2-4) can flip assertions
 * deliberately rather than discover breakage by accident.
 *
 * NOTE the "ambient leak" test below documents the bug PEP-052 exists to fix:
 * an Effect comprehension resolves because THIS TEST PROCESS imported
 * `@typesugar/effect`, even though the transformed fixture file never does.
 * Phase 3 flips it: the fixture will need `@typesugar/effect/syntax/do` in
 * its own imports, and without it the comprehension reports "no instance in
 * scope" instead of silently depending on unrelated files' imports.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

import "@typesugar/macros";
import "@typesugar/std/macros";
import "@typesugar/effect"; // ambient seeding — see note above

import { transformShared } from "./shared-pipeline.js";

describe("PEP-052 Wave 3 phase 0: current do-notation resolution", () => {
  it("Array comprehension expands with only the std syntax/do import", () => {
    const code = `
import "@typesugar/std/syntax/do";
seq: {
  x << [1, 2, 3];
  y << [x * 10];
}
yield: { x + y }
`;
    const result = transformShared(code);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain(".flatMap(");
    expect(result.code).not.toContain("let: {");
  });

  it("Promise comprehension emits .then chains (method-name metadata)", () => {
    const code = `
import "@typesugar/std/syntax/do";
declare function fetchA(): Promise<number>;
const r =
seq: {
  a << fetchA();
}
yield: { a + 1 }
`;
    const result = transformShared(code);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain(".then(");
  });

  it("par: over Promise emits Promise.all", () => {
    const code = `
import "@typesugar/std/syntax/do";
declare function fetchA(): Promise<number>;
declare function fetchB(): Promise<number>;
par: {
  a << fetchA();
  b << fetchB();
}
yield: { a + b }
`;
    const result = transformShared(code);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain("Promise.all");
  });

  it("Effect comprehension emits Effect.flatMap static calls", () => {
    const code = `
import "@typesugar/effect/syntax/do";
import { Effect } from "effect";
const prog =
seq: {
  x << Effect.succeed(1);
  y << Effect.succeed(2);
}
yield: { x + y }
`;
    const result = transformShared(code);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain("Effect.flatMap(");
  });

  it("one effect/syntax/do import activates labels AND provides the Effect instance (Wave 3)", () => {
    const code = `
import "@typesugar/effect/syntax/do";
import { Effect } from "effect";
const prog =
seq: {
  x << Effect.succeed(1);
  y << Effect.succeed(2);
}
yield: { x + y }
`;
    const result = transformShared(code);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain("Effect.flatMap(");
    expect(result.code).not.toContain("let: {");
  });

  it("par: over Effect emits Effect.all via @do-methods metadata (Wave 3 — was broken .map/.ap before)", () => {
    const code = `
import "@typesugar/effect/syntax/do";
import { Effect } from "effect";
declare function fetchA(): import("effect").Effect.Effect<number>;
declare function fetchB(): import("effect").Effect.Effect<number>;
par: {
  a << fetchA();
  b << fetchB();
}
yield: { a + b }
`;
    const result = transformShared(code);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain("Effect.all([");
    expect(result.code).toContain("Effect.map(");
    expect(result.code).not.toContain(".ap(");
  });

  it("nested par: inside seq: over Effect joins via Effect.all (review fix — was .map/.ap)", () => {
    const code = `
import "@typesugar/effect/syntax/do";
import { Effect } from "effect";
declare function fetchA(): import("effect").Effect.Effect<number>;
declare function fetchB(): import("effect").Effect.Effect<number>;
declare function load(): import("effect").Effect.Effect<number>;
seq: {
  cfg << load();
  par: {
    a << fetchA();
    b << fetchB();
  }
}
yield: { cfg + a + b }
`;
    const result = transformShared(code);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain("Effect.all([");
    expect(result.code).not.toContain(".ap(");
  });

  it("let: over Either resolves via any fp import (scanner-visible flatMapEitherInstance)", () => {
    const code = `
import "@typesugar/std/syntax/do";
import { Right, type Either } from "@typesugar/fp";

declare function parse(s: string): Either<string, number>;
declare function validate(n: number): Either<string, number>;

const r =
seq: {
  x << parse("42");
  y << validate(x);
}
yield: { x + y }
`;
    const result = transformShared(code);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain(".flatMap(");
    expect(result.code).not.toContain("let: {");
  });

  it("no ambient leak (Phase 3): Effect does NOT resolve without a providing import in the fixture", () => {
    // The fixture imports only "effect" (the runtime library) and the std
    // marker. Before Phase 3, the FlatMap<Effect> instance leaked in from the
    // global doNotationRegistry (seeded because THIS TEST PROCESS imported
    // @typesugar/effect — cross-file leakage, the bug PEP-052 exists to fix).
    // Now: labels are activated (std marker), but no FlatMap<Effect> instance
    // is in the file's scope → TS9225 naming the exact import to add.
    const code = `
import "@typesugar/std/syntax/do";
import { Effect } from "effect";
const prog =
seq: {
  x << Effect.succeed(1);
  y << Effect.succeed(2);
}
yield: { x + y }
`;
    const result = transformShared(code);
    expect(result.code).not.toContain("Effect.flatMap(");
    const errs = result.diagnostics.filter((d) => d.code === 9225);
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(errs[0].message).toContain("Effect");
    expect(errs[0].message).toContain("@typesugar/effect/syntax/do");
  });
});

describe("PEP-052 in-memory fallback vs @do-methods tag consistency", () => {
  // The static in-memory-host fallback table in comprehension-utils.ts
  // restates the @do-methods JSDoc tags on the instance declarations. This
  // binds the two encodings so an edit to either side cannot drift silently.
  const root = new URL(".", import.meta.url).pathname;
  const EXPECTED: Array<[file: string, exportName: string, tag: string]> = [
    [
      `${root}../src/typeclasses/flatmap-instances.ts`,
      "flatMapPromise",
      "bind=then map=then orElse=catch",
    ],
    [
      `${root}../src/typeclasses/flatmap-instances.ts`,
      "flatMapIterable",
      "bind=flatMap map=map style=static receiver=flatMapIterable",
    ],
    [
      `${root}../src/typeclasses/flatmap-instances.ts`,
      "flatMapAsyncIterable",
      "bind=flatMap map=map style=static receiver=flatMapAsyncIterable",
    ],
    [
      `${root}../src/typeclasses/par-combine-instances.ts`,
      "parCombinePromise",
      "map=then all=all receiver=Promise",
    ],
    [
      `${root}../../effect/src/do-instances.ts`,
      "flatMapEffect",
      "bind=flatMap map=map orElse=catchAll style=static receiver=Effect",
    ],
    [
      `${root}../../effect/src/do-instances.ts`,
      "parCombineEffect",
      "map=map all=all style=static receiver=Effect",
    ],
  ];

  for (const [file, exportName, tag] of EXPECTED) {
    it(`${exportName} carries the @do-methods tag the fallback table assumes`, () => {
      const src = readFileSync(file, "utf8");
      const exportIdx = src.indexOf(`export const ${exportName}`);
      expect(exportIdx).toBeGreaterThan(0);
      const doc = src.slice(src.lastIndexOf("/**", exportIdx), exportIdx);
      const m = doc.match(/@do-methods\s+([^\n]+)/);
      expect(m, `${exportName} must carry a @do-methods tag`).toBeTruthy();
      expect(m![1].trim()).toBe(tag);
    });
  }
});

describe("a self-receiver instance is imported from the module it was resolved in", () => {
  // `@do-methods style=static receiver=<itself>` makes the comprehension call
  // the instance by name; when it comes from another module it must be
  // imported from THAT module (the file's own import of it), not from fp for
  // being called `Option`.
  const root = new URL(".", import.meta.url).pathname;
  const instancesFile = `${root}__do_receiver_instances.ts`;
  const instances = (brand: string, name: string, exported = true, home?: string) => `
import type { FlatMap } from "@typesugar/std";
export interface ${brand}<A> { readonly value: A }
export const mk = <A>(value: A): ${brand}<A> => ({ value });
/**
 * @impl FlatMap<${brand}>
 * @do-methods style=static receiver=${name}
${home ? ` * @do-instance-module ${home}\n` : ""} */
${exported ? "export " : ""}const ${name} = {
  map: <A, B>(fa: ${brand}<A>, f: (a: A) => B): ${brand}<B> => mk(f(fa.value)),
  flatMap: <A, B>(fa: ${brand}<A>, f: (a: A) => ${brand}<B>): ${brand}<B> => f(fa.value),
};
`;
  const user = `
import "@typesugar/std/syntax/do";
import { mk } from "./__do_receiver_instances";
export const r =
seq: {
  x << mk(1);
  y << mk(2);
}
yield: { x + y }
`;
  const run = (brand: string, name: string, exported = true, home?: string) =>
    transformShared(user, {
      fileName: `${root}__do_receiver_user.ts`,
      files: { [instancesFile]: instances(brand, name, exported, home) },
    });

  it("a user Option instance is not imported from @typesugar/fp", () => {
    const result = run("Option", "myFlatMapOption");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain("myFlatMapOption.flatMap(");
    expect(result.code).not.toContain("@typesugar/fp");
    expect(result.code).toMatch(
      /import \{[^}]*\bmyFlatMapOption\b[^}]*\} from "\.\/__do_receiver_instances"/
    );
  });

  it("an instance the imported module does not export is not imported from it", () => {
    // The resolver accepts a non-exported local of an imported module; that
    // specifier can't supply it, so the module its tag names is used.
    const result = run("Option", "flatMapOption", false, "./__do_receiver_home");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain("flatMapOption.flatMap(");
    expect(result.code).not.toMatch(
      /import \{[^}]*\bflatMapOption\b[^}]*\} from "\.\/__do_receiver_instances"/
    );
    expect(result.code).toMatch(
      /import \{[^}]*\bflatMapOption\b[^}]*\} from "\.\/__do_receiver_home"/
    );
  });

  it("an instance that no module is known to export is an error, not fp's of the same name", () => {
    const result = run("Option", "flatMapOption", false);
    expect(result.diagnostics.map((d) => d.message).join("\n")).toContain(
      "The instance for 'Option', 'flatMapOption', isn't exported by its module"
    );
    expect(result.code).not.toContain("@typesugar/fp");
  });

  it("a user instance for a brand with no known module is imported, not left unbound", () => {
    const result = run("Box", "flatMapBox");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain("flatMapBox.flatMap(");
    expect(result.code).toMatch(
      /import \{[^}]*\bflatMapBox\b[^}]*\} from "\.\/__do_receiver_instances"/
    );
  });
});
