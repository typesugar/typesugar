/**
 * What TypeScript infers for ordinary calls. Vitest doesn't check types, so the
 * first test compiles this file.
 */
import { describe, it, expect, expectTypeOf } from "vitest";
import { fileURLToPath } from "node:url";
import * as Immutable from "immutable";
import * as ts from "typescript";
import {
  filterEntries,
  getOrElse,
  mapValues,
  nativeMapLike,
  nativeSetLike,
  readonlySetLike,
  union,
} from "../src/index.js";
import { immutableMapLike, immutableMapOfLike, immutableSetLike } from "../src/immutable.js";

describe("types come from the collection", () => {
  it("in this file", { timeout: 60_000 }, () => {
    const file = fileURLToPath(import.meta.url);
    const program = ts.createProgram([file], {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: ["node"],
    });
    const errors = ts.getPreEmitDiagnostics(program, program.getSourceFile(file));
    expect(errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual([]);
  });

  it("sets", () => {
    expectTypeOf(union(new Set([1]), new Set([2]), nativeSetLike())).toEqualTypeOf<Set<number>>();
    const strings: ReadonlySet<string> = new Set(["a"]);
    expectTypeOf(union(strings, strings, readonlySetLike())).toEqualTypeOf<ReadonlySet<string>>();
    const ours = union(Immutable.Set([1]), Immutable.Set([2]), immutableSetLike());
    expectTypeOf(ours).toEqualTypeOf<Immutable.Set<number>>();
  });

  it("maps, and their callbacks", () => {
    const native = filterEntries(new Map([["a", 1]]), (k, v) => k.length > v, nativeMapLike());
    expectTypeOf(native).toEqualTypeOf<Map<string, number>>();
    const entries = Immutable.Map([["ann", 3] as [string, number]]);
    const doubled = mapValues(entries, (v) => v * 2, immutableMapLike());
    expectTypeOf(doubled).toEqualTypeOf<Immutable.Map<string, number>>();
  });

  it("an Immutable.js map made from an object, which has a type of its own", () => {
    const m = Immutable.Map({ ann: 3, bob: 5 });
    const high = filterEntries(
      m,
      (name, score) => name !== "ann" && score > 4,
      immutableMapOfLike()
    );
    expect([...high]).toEqual([["bob", 5]]);
    expectTypeOf(getOrElse(m, "ann", 1, immutableMapOfLike())).toEqualTypeOf<number>();
    const scores: Immutable.Map<string, number> = m;
    expect(filterEntries(scores, (_, score) => score > 4, immutableMapLike()).size).toBe(1);
  });
});
