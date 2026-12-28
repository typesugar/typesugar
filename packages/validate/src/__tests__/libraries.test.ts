/**
 * Instances for libraries that don't implement Standard Schema: the two of this package, for
 * TypeBox, and the one that the guide shows how to write. The import of the entry is enough for
 * `parse` to find one, and the instance gives the type.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Checked } from "../index.js";
import { pathOfPointer } from "../libraries/json-pointer.js";
import { errorsOf, load, program, run, SAME, typeErrors } from "./helpers.js";

const pathsOf = (result: Checked<unknown>) => errorsOf(result).map((error) => error.path);

it("reads a step below an array as its index, unless it names a property", () => {
  // TypeBox 0.34 looks at the properties of an array when its `AllowArrayObject` is set.
  expect(pathOfPointer("/0/length", [["x"]])).toEqual([0, "length"]);
});

describe.each([
  ["typebox", `import Type from "typebox";`, "Codec"],
  ["sinclair-typebox", `import { Type } from "@sinclair/typebox";`, "Transform"],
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
const Closed = Type.Intersect([Type.Object({ a: Type.String() }), Type.Object({ b: Type.String() })], {
  unevaluatedProperties: false,
});
export const closed = (data: unknown) => safeParse(Closed, data);
export const any = (data: unknown) => safeParse(Type.Any(), data);
export const loose = (data: unknown): Checked<Date> => safeParse(Type.Unsafe<Date>(Type.String()), data);
/** What a codec takes, as it doesn't run. */
const Length = Type.${codec}(Type.String()).Decode((s) => s.length).Encode((n) => "x".repeat(n));
export const encoded = (data: unknown) => {
  const text = parse(Length, data);
  same<typeof text, string>(true);
  return text;
};
export function check<S, A = Output<S>>(
  schema: S, data: unknown, how: Schema<S, A> = implicit()
): Checked<NoInfer<A>> {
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
    // TypeBox 1 names the right `b`, too, in its error for `unevaluatedProperties`.
    expect(pathsOf(m.closed({ a: 1, b: "" }))).toContainEqual(["a"]);
    expect(pathsOf(m.closed({ a: 1, b: "" }))).not.toContainEqual(["b"]);
    // A set, because TypeBox 0.34 gives two errors for a property that is missing.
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

it("an instance of your own: the guide's, for superstruct", () => {
  const guide = readFileSync(
    new URL("../../../../docs/guides/validate.md", import.meta.url),
    "utf8"
  );
  const [example] = guide.split("```typescript\n").filter((text) => text.includes(`"superstruct"`));
  const expand = program({
    main: `import "typesugar/required";
const data: unknown = { x: 1 };
${example.slice(0, example.indexOf("```"))}
${SAME}
same<typeof point, { x: number }>(true);
export { point };
const User = s.object({ name: s.string(), tags: s.array(s.object({ n: s.number() })) });
export const read = (data: unknown) => parse(User, data);
export const byHand = (data: unknown): number => parse(s.number(), data, superstruct());
`,
  });
  const { code, errors } = expand("main");
  expect([...errors, ...typeErrors({ main: code })]).toEqual([]);
  const { point, read, byHand } = run(code, load);
  expect(point).toEqual({ x: 1 });
  expect(() => read({ name: 1, tags: [{ n: "x" }] })).toThrow(/\$\.name: .*\$\.tags\[0\]\.n: /);
  expect(byHand(1)).toBe(1);
});
