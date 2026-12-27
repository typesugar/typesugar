/**
 * `Schema` (PEP-078): one function checks data with a schema of any library, and the result has the
 * schema's type. The program is type-checked, transformed and run. It sees this package only as an
 * installed one: through its `.d.ts`.
 */
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { isInvalid, NEL } from "@typesugar/fp";
import { type Checked, parse, parseAsync, safeParse, type Schema } from "../index.js";
import { bundled, program, run, typeErrors } from "./helpers.js";

const SCHEMAS = `
import { is, validate } from "@typesugar/validate";
import { type } from "arktype";
import * as d from "decoders";
import Joi from "joi";
import * as v from "valibot";
import * as yup from "yup";
import * as z from "zod";
import * as z3 from "zod/v3";

export interface User { name: string; tags: { n: number }[] }
export const schemas = {
  zod: z.object({ name: z.string(), tags: z.array(z.object({ n: z.number() })) }),
  zod3: z3.object({ name: z3.string(), tags: z3.array(z3.object({ n: z3.number() })) }),
  valibot: v.object({ name: v.string(), tags: v.array(v.object({ n: v.number() })) }),
  arktype: type({ name: "string", tags: type({ n: "number" }).array() }),
  decoders: d.object({ name: d.string, tags: d.array(d.object({ n: d.number })) }),
  joi: Joi.object<User>({
    name: Joi.string().required(),
    tags: Joi.array().items(Joi.object({ n: Joi.number().required() })).required(),
  }).options({ abortEarly: false }),
  validate: validate<User>(),
};
export const isUser = is<User>();
export const written = (value: unknown): value is User => isUser(value);
export const slow = yup.object({ name: yup.string().strict().required() });
`;

const MAIN = `
import "typesugar/required";
import {
  parse, parseAsync, safeParse, safeParseAsync, type Checked, type Output, type Schema,
} from "@typesugar/validate";
import { implicit } from "typesugar";
import * as z from "zod";
import { isUser, schemas, slow, written, type User } from "./__e2e_schemas.js";

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const same = <A, B>(_: Same<A, B>) => {};

export const each = (data: unknown): Record<string, Checked<User>> => ({
  zod: safeParse(schemas.zod, data),
  zod3: safeParse(schemas.zod3, data),
  valibot: safeParse(schemas.valibot, data),
  arktype: safeParse(schemas.arktype, data),
  decoders: safeParse(schemas.decoders, data),
  joi: safeParse(schemas.joi, data),
  validate: safeParse(schemas.validate, data),
});
export const guards = (data: unknown): Checked<User>[] => [safeParse(isUser, data), safeParse(written, data)];

export function readBody<S>(schema: S, body: string, how: Schema<S> = implicit()): Output<S> {
  return parse(schema, JSON.parse(body), how);
}

export function types(data: unknown) {
  const user = parse(schemas.zod, data);
  same<typeof user, { name: string; tags: { n: number }[] }>(true);
  const fromArk = parse(schemas.arktype, data);
  same<typeof fromArk, { name: string; tags: { n: number }[] }>(true);
  const fromGuard = parse(isUser, data);
  same<typeof fromGuard, User>(true);
  const generic = readBody(z.string(), "1");
  same<typeof generic, string>(true);
  const changed = parse(z.string().transform((s) => s.length), data);
  same<typeof changed, number>(true);
  // @ts-expect-error -- the result has the schema's type, not the type of the place it goes to
  const wrong: number = parse(z.string(), data);
}

export const slowly = (data: unknown): Promise<{ name: string }> => parseAsync(slow, data);
export const slowlySafe = (data: unknown) => safeParseAsync(slow, data);
export const tooSoon = (data: unknown) => parse(slow, data);
export const length = (data: unknown) => parse(z.string().transform((s) => s.length), data);
`;

const good = { name: "Ada", tags: [{ n: 1 }] };
const bad = { name: 1, tags: [{ n: 1 }, { n: "x" }] };
const errorsOf = (result: Checked<unknown>) => (isInvalid(result) ? NEL.toArray(result.error) : []);

describe("one function for every library", () => {
  let codes: { schemas: string; main: string };
  let m: any;

  beforeAll(() => {
    const expand = program({ schemas: SCHEMAS, main: MAIN });
    const [schemas, main] = [expand("schemas"), expand("main")];
    expect([...schemas.errors, ...main.errors]).toEqual([]);
    codes = { schemas: schemas.code, main: main.code };
    const load = createRequire(import.meta.url);
    const made = run(codes.schemas, load);
    m = run(codes.main, (id) => (id === "./__e2e_schemas.js" ? made : load(id)));
  });

  it("gives each schema's own type", () => {
    const names = (code: string) => code.replaceAll("__e2e_schemas", "__e2e_out_schemas");
    expect(typeErrors({ schemas: codes.schemas, main: names(codes.main) })).toEqual([]);
  });

  it("gives the value", () => {
    for (const [library, result] of Object.entries(m.each(good)))
      expect([library, result]).toEqual([library, { value: good }]);
    expect(m.guards(good)).toEqual([{ value: good }, { value: good }]);
    expect(m.length("four")).toBe(4);
  });

  it("gives every error with the same path", () => {
    for (const [library, result] of Object.entries(m.each(bad)))
      expect([library, errorsOf(result as Checked<unknown>).map((e) => e.path)]).toEqual([
        library,
        [["name"], ["tags", 1, "n"]],
      ]);
  });

  it("gives one error for a type guard, which says only no", () => {
    for (const result of m.guards(bad))
      expect(errorsOf(result)).toEqual([{ path: [], message: "Validation failed" }]);
  });

  it("waits for a library that checks asynchronously", async () => {
    await expect(m.slowly({ name: "Ada" })).resolves.toEqual({ name: "Ada" });
    await expect(m.slowly({})).rejects.toThrow("Validation failed: $.name: ");
    expect(errorsOf(await m.slowlySafe({})).map((e) => e.path)).toEqual([["name"]]);
  });

  it("doesn't take a promise for a value", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    expect(() => m.tooSoon({ name: "Ada" })).toThrow(/Use parseAsync or safeParseAsync/);
    await new Promise((resolve) => setTimeout(resolve, 5));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

it("is bundled for a browser", () => {
  const code = bundled(`import "typesugar/required";
import { is, parse } from "@typesugar/validate";
export const read = (data: unknown) => parse(is<string>(), data);`);
  expect(code).not.toMatch(/node:|traverse/); // none of Node.js, nor all of fp's lists
});

it("finds an instance of your own, and nothing for what isn't a schema", () => {
  const expand = program({
    own: `import "typesugar/required";
import { NEL } from "@typesugar/fp";
import { parse, type Schema } from "@typesugar/validate";
interface OneOf<A> { readonly values: readonly A[] }
/** @impl */
export function oneOf<A>(): Schema<OneOf<A>, A> {
  return {
    validate: ({ values }, data) =>
      values.includes(data as A)
        ? { value: data as A }
        : { error: NEL.of({ path: [], message: "expected one of " + values.join(", ") }) },
  };
}
type Size = "s" | "m";
const size: OneOf<Size> = { values: ["s", "m"] };
export const read = (data: unknown): Size => parse<OneOf<Size>, Size>(size, data);`,
    none: `import "typesugar/required";
import { parse } from "@typesugar/validate";
export const read = (data: unknown) => parse({ name: "string" }, data);`,
  });
  const own = expand("own");
  expect([...own.errors, ...typeErrors({ own: own.code })]).toEqual([]);
  const { read } = run(own.code, createRequire(import.meta.url));
  expect(read("s")).toBe("s");
  expect(() => read("l")).toThrow("$: expected one of s, m");
  expect(expand("none").errors).toEqual([
    expect.stringContaining("No instance found for `Schema<{ name: string; }, unknown>`"),
  ]);
});

describe("an instance passed by hand", () => {
  /** Another library's schema: a list of words. */
  interface Words {
    readonly words: readonly string[];
  }
  const oneOf: Schema<Words, string> = {
    validate: ({ words }, data) =>
      words.includes(data as string)
        ? { value: data as string }
        : { error: NEL.of({ path: [], message: "not one of the words" }) },
  };

  it("decides the type and the errors", () => {
    const word: string = parse({ words: ["a", "b"] }, "a", oneOf);
    expect(word).toBe("a");
    expect(errorsOf(safeParse({ words: ["a"] }, "z", oneOf))).toEqual([
      { path: [], message: "not one of the words" },
    ]);
    expect(() => parse({ words: ["a"] }, "z", oneOf)).toThrow("$: not one of the words");
  });

  it("that fails for its own reasons is not an invalid value", async () => {
    const broken: Schema<Words, string> = { validate: () => Promise.reject(new Error("offline")) };
    await expect(parseAsync({ words: [] }, 1, broken)).rejects.toThrow("offline");
    expect(() => safeParse({ words: [] }, 1, broken)).toThrow(TypeError);
  });
});
