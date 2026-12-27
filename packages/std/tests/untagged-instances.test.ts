/**
 * Comprehensions and `match` use an instance only if it has an `@impl` tag, and say
 * which one lacks it (PEP-073).
 */
import { describe, expect, it } from "vitest";

import "@typesugar/macros";
import "@typesugar/std/macros";

import { transformShared } from "./shared-pipeline.js";

const HEAD = `import "@typesugar/std/syntax/do";
import { match, type Destructure, type FlatMap, type ParCombine } from "@typesugar/std";
class Box<A> {
  constructor(readonly value: A) {}
  map<B>(f: (a: A) => B): Box<B> { return new Box(f(this.value)); }
  ap<B, C>(this: Box<(b: B) => C>, b: Box<B>): Box<C> { return new Box(this.value(b.value)); }
  flatMap<B>(f: (a: A) => Box<B>): Box<B> { return f(this.value); }
}
declare const box: Box<number>;
export { match, box, type Destructure, type FlatMap, type ParCombine };
`;

function said(code: string): string[] {
  const { diagnostics } = transformShared(HEAD + code);
  return diagnostics.map((d) => `${d.severity}: ${d.message}`);
}

describe("comprehensions", () => {
  const flatMapBox = "const flatMapBox: FlatMap<Box<unknown>> = {} as never;\n";
  const parBox = "const parBox: ParCombine<Box<unknown>> = {} as never;\n";

  it("seq: names a FlatMap without a tag", () => {
    expect(said(`${flatMapBox}export const sum = seq: { a << box; b << box; } yield: a + b;`))
      .toMatchInlineSnapshot(`
      [
        "error: [typesugar] [TS9225] No FlatMap instance for 'Box' is in scope
        = note: flatMapBox (__shared_case.ts:11) is a FlatMap<Box>, but has no @impl tag, so nothing uses it by itself
        = help: Add /** @impl */ above it",
      ]
    `);
  });

  it("par: says that it goes without the ParCombine it had", () => {
    expect(said(`${parBox}export const sum = par: { a << box; b << box; } yield: a + b;`))
      .toMatchInlineSnapshot(`
      [
        "warning: [typesugar] [TS9054] This par: now has no ParCombine. typesugar 0.5 used parBox
        = note: parBox (__shared_case.ts:11) has no @impl tag
        = help: To use it, add /** @impl */ above it
        = help: To keep this, do nothing. This warning goes in a later release",
      ]
    `);
  });

  // The values have no `map` to go by, so it is an error, which says it all.
  it.each(["ParCombine", "FlatMap"])("par: names a %s without a tag", (typeclass) => {
    const code = `class Task<A> { constructor(readonly run: () => A) {} }
declare const task: Task<number>;
const forTask: ${typeclass}<Task<unknown>> = {} as never;
export const sum = par: { a << task; b << task; } yield: a + b;`;
    expect(said(code)).toEqual([
      `error: [typesugar] [TS9225] No ParCombine instance for 'Task' is in scope
  = note: forTask (__shared_case.ts:13) is a ${typeclass}<Task>, but has no @impl tag, so nothing uses it by itself
  = help: Add /** @impl */ above it`,
    ]);
  });

  it("seq: says that it now uses another instance", () => {
    const code = `const flatMapLazy: FlatMap<Iterable<unknown>> = {} as never;
declare const all: Iterable<number>;
export const pairs = seq: { a << all; b << all; } yield: a + b;`;
    expect(said(code)).toMatchInlineSnapshot(`
      [
        "warning: [typesugar] [TS9054] This seq: now uses flatMapIterable. typesugar 0.5 used flatMapLazy
        = note: flatMapLazy (__shared_case.ts:11) has no @impl tag
        = help: To use it, add /** @impl */ above it
        = help: To keep flatMapIterable, do nothing. This warning goes in a later release",
      ]
    `);
  });
});

describe("match", () => {
  const extract = (name: string, type: string) =>
    `const destructure${name}: Destructure<typeof ${name}, ${type}, number> = { extract: () => 1 };\n`;

  it("says that a pattern now only tests the class", () => {
    const code = `${extract("Box", "unknown")}export const n = match(box).case(Box(v)).then(1).else(0);`;
    expect(said(code)).toMatchInlineSnapshot(`
      [
        "warning: [typesugar] [TS9054] This Box(...) now tests for the class Box. typesugar 0.5 used destructureBox
        = note: destructureBox (__shared_case.ts:11) has no @impl tag
        = help: To use it, add /** @impl */ above it
        = help: To keep this, do nothing. This warning goes in a later release",
      ]
    `);
  });

  it("names what lacks a tag where a pattern needs an instance", () => {
    const code = `interface Pt { x: number }
function Pt(x: number): Pt { return { x }; }
declare const pt: Pt;
${extract("Pt", "Pt")}export const n = match(pt).case(Pt(x)).then(1).else(0);`;
    expect(said(code)).toEqual([
      expect.stringContaining(
        "no Destructure instance for Pt is in scope (destructurePt has no /** @impl */ tag)"
      ),
    ]);
  });

  it("says nothing for the second of two that 0.5 warned of, if the first has a tag", () => {
    const code = `/** @impl */ ${extract("Box", "unknown")}const other: Destructure<typeof Box, unknown, number> = { extract: () => 2 };
export const n = match(box).case(Box(v)).then(v).else(0);`;
    expect(said(code)).toEqual([]);
  });
});
