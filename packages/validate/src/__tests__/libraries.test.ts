/**
 * Instances for libraries that don't implement Standard Schema: the two of this package, for
 * TypeBox, and the one that the guide shows how to write. The import of the entry is enough for
 * `parse` to find one, and the instance gives the type.
 */
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import { isInvalid, NEL } from "@typesugar/fp";
import type { Checked } from "../index.js";
import { program, run, typeErrors } from "./helpers.js";

const load = createRequire(import.meta.url);
const errorsOf = (result: Checked<unknown>) => (isInvalid(result) ? NEL.toArray(result.error) : []);
const pathsOf = (result: Checked<unknown>) => errorsOf(result).map((error) => error.path);

const SAME = `
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const same = <A, B>(_: Same<A, B>) => {};
`;

describe.each([
  ["typebox", `import Type from "typebox";`, "Type.Codec(Type.String()).Decode((s) => s.length)"],
  [
    "sinclair-typebox",
    `import { Type } from "@sinclair/typebox";`,
    "Type.Transform(Type.String()).Decode((s) => s.length)",
  ],
])("@typesugar/validate/%s", (entry, imports, codec) => {
  const main = `import "typesugar/required";
import "@typesugar/validate/${entry}";
import { parse, safeParse, type Checked, type Output, type Schema } from "@typesugar/validate";
import { implicit } from "typesugar";
${imports}
${SAME}
const User = Type.Object({
  name: Type.String({ minLength: 2 }),
  tags: Type.Array(Type.Object({ n: Type.Number() })),
  "a/b~c": Type.Optional(Type.Record(Type.String(), Type.Number())),
});
export const user = (data: unknown) => safeParse(User, data);
export const name = (data: unknown) => {
  const { name, tags } = parse(User, data);
  same<typeof name, string>(true);
  same<typeof tags, { n: number }[]>(true);
  return name;
};
export const any = (data: unknown) => safeParse(Type.Any(), data);
export const loose = (data: unknown): Checked<Date> => safeParse(Type.Unsafe<Date>(Type.String()), data);
/** What a codec takes, as it doesn't run. */
const Length = ${codec}.Encode((n) => "x".repeat(n));
export const encoded = (data: unknown) => {
  const text = parse(Length, data);
  same<typeof text, string>(true);
  return text;
};
export function check<S, A = Output<S>>(schema: S, data: unknown, how: Schema<S, A> = implicit()): Checked<A> {
  return safeParse(schema, data, how);
}
export const through = (data: unknown): Checked<number> => check(Type.Number(), data);
`;
  const without = `import "typesugar/required";
import { parse } from "@typesugar/validate";
${imports}
export const read = (data: unknown) => parse(Type.String(), data);
`;
  const other = `import "typesugar/required";
import "@typesugar/validate/${entry}";
import { parse } from "@typesugar/validate";
export const read = (data: unknown) => parse({ type: "string" }, data);
`;
  const expand = program({ main, without, other });

  let code: string;

  beforeAll(() => {
    const expanded = expand("main");
    expect(expanded.errors).toEqual([]);
    code = expanded.code;
  });

  it("gives the schema's own type", () => {
    expect(typeErrors({ main: code })).toEqual([]);
  });

  it("gives the value, or every error with the keys that lead to it", () => {
    const m = run(code, load);
    const good = { name: "Ada", tags: [{ n: 1 }] };
    expect(m.user(good)).toEqual({ value: good });
    expect(m.name(good)).toBe("Ada");
    expect(m.any(1)).toEqual({ value: 1 });
    expect(m.loose("x")).toEqual({ value: "x" });
    expect(m.encoded("four")).toBe("four");
    expect(m.through(1)).toEqual({ value: 1 });
    expect(pathsOf(m.through("x"))).toEqual([[]]);
    expect(() => m.name({ ...good, name: 1 })).toThrow(/^Validation failed: \$\.name: /);
    const bad = { name: "A", tags: [{ n: 1 }, { n: "x" }], "a/b~c": { 0: "x" } };
    expect(pathsOf(m.user(bad))).toEqual([["name"], ["tags", 1, "n"], ["a/b~c", "0"]]);
    expect(new Set(pathsOf(m.user({ tags: [{}] })).map(String))).toEqual(
      new Set(["name", "tags,0,n"])
    );
    expect(pathsOf(m.user(null))).toEqual([[]]);
  });

  it("is found only where the entry is imported, and only for the library's types", () => {
    for (const name of ["without", "other"] as const)
      expect(expand(name).errors).toEqual([expect.stringContaining("No instance found for")]);
  });
});

it("an instance of your own, as the guide writes one for superstruct", () => {
  const expand = program({
    main: `import "typesugar/required";
import { NEL } from "@typesugar/fp";
import { parse, type Schema } from "@typesugar/validate";
import * as s from "superstruct";
${SAME}
/** @impl */
export function superstruct<A, X>(): Schema<s.Struct<A, X>, A> {
  return {
    validate: (struct, data) => {
      const [error, value] = struct.validate(data);
      if (!error) return { value };
      const [first, ...rest] = error.failures().map(({ path, message }) => ({ path, message }));
      return { error: NEL.of(first, ...rest) };
    },
  };
}

const User = s.object({ name: s.string(), tags: s.array(s.object({ n: s.number() })) });
export const read = (data: unknown) => {
  const user = parse(User, data);
  same<typeof user, { name: string; tags: { n: number }[] }>(true);
  return user;
};
export const byHand = (data: unknown): number => parse(s.number(), data, superstruct());
`,
  });
  const { code, errors } = expand("main");
  expect([...errors, ...typeErrors({ main: code })]).toEqual([]);
  const { read, byHand } = run(code, load);
  const good = { name: "Ada", tags: [{ n: 1 }] };
  expect(read(good)).toEqual(good);
  expect(() => read({ name: 1, tags: [{ n: "x" }] })).toThrow(/\$\.name: .*\$\.tags\[0\]\.n: /);
  expect(byHand(1)).toBe(1);
});
