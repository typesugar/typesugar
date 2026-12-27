/**
 * `validate<T>()` is a Standard Schema (PEP-078): real libraries take it, and see its type.
 * The program is type-checked, transformed and run.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { z } from "zod";
import { formatPath } from "../index.js";
import { DIR, program, run, typeErrors } from "./helpers.js";

const SOURCE = `
import { validate } from "@typesugar/validate";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { sValidator } from "@hono/standard-validator";
import { FormApi } from "@tanstack/form-core";
import { Hono } from "hono";

interface User { name: string; tags: { n: number }[] }
const good: User = { name: "Ada", tags: [{ n: 1 }] };

export const checkUser = validate<User>();
export const standard: StandardSchemaV1<User, User> = checkUser;
export const atOnce = validate<User>(good);

export const app = new Hono().post("/users", sValidator("json", checkUser), (c) => {
  const user: User = c.req.valid("json");
  // @ts-expect-error -- the route knows the type, so it is not \`any\`
  const wrong: number = c.req.valid("json");
  return c.text(user.name);
});

export function formErrors(values: User) {
  const form = new FormApi({ defaultValues: values, validators: { onChange: checkUser } });
  form.mount();
  form.validateSync("change");
  return form.state.errorMap.onChange;
}
`;

describe("validate<T>() as a Standard Schema", () => {
  let code: string;
  let m: any;

  /** What a browser gets of `source`: its expansion, bundled with what it imports. */
  function bundled(source: string): string {
    const { outputFiles } = buildSync({
      stdin: { contents: program({ source })("source").code, resolveDir: DIR, loader: "ts" },
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
      logLevel: "silent",
    });
    return outputFiles[0].text;
  }
  const bad = { name: 1, tags: [{ n: 1 }, { n: "x" }] };
  const issues = [
    { path: ["name"], message: "expected string" },
    { path: ["tags", 1, "n"], message: "expected number" },
  ];

  beforeAll(() => {
    const expanded = program({ app: SOURCE })("app");
    expect(expanded.errors).toEqual([]);
    code = expanded.code;
    m = run(code, createRequire(import.meta.url));
  });

  it("has the types the libraries read, as written and as expanded", () => {
    expect(typeErrors({ written: SOURCE, expanded: code })).toEqual([]);
  });

  it("is still the function it was, with the standard's property", () => {
    const user = { name: "Ada", tags: [] };
    expect(m.checkUser(user)).toEqual({ value: user });
    const standard = m.checkUser["~standard"];
    expect(standard).toMatchObject({ version: 1, vendor: "typesugar" });
    expect(standard.validate(user)).toEqual({ value: user });
    expect(standard.validate(bad)).toEqual({ issues });
  });

  it("is bundled for a browser, and left out when nothing uses it", () => {
    const made = (rest: string) =>
      bundled(`import { validate } from "@typesugar/validate";
        const check = validate<{ n: string }>();
        ${rest}`);
    const used = made("export { check };");
    expect(used).toContain("~standard");
    expect(used).not.toContain("node:");
    expect(made("export const other = 1;")).not.toMatch(/standard|expected/i);
  });

  it("adds nothing to `validate<T>(value)`", () => {
    expect(code.match(/asStandard</g)).toHaveLength(1);
  });

  it("gives the paths Zod gives", () => {
    const user = z.object({ name: z.string(), tags: z.array(z.object({ n: z.number() })) });
    const paths = (schema: any) => schema["~standard"].validate(bad).issues.map((i: any) => i.path);
    expect(paths(m.checkUser)).toEqual(paths(user));
  });

  it("checks a request in Hono", async () => {
    const post = (body: unknown) =>
      m.app.request("/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const ok = await post({ name: "Ada", tags: [] });
    expect([ok.status, await ok.text()]).toEqual([200, "Ada"]);
    const refused = await post(bad);
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toEqual(issues);
  });

  it("puts each error at its field in TanStack Form", () => {
    expect(Object.keys(m.formErrors(bad))).toEqual(["name", "tags[1].n"]);
    expect(m.formErrors({ name: "Ada", tags: [] })).toBeUndefined();
  });
});

describe("formatPath", () => {
  it("writes a path as JavaScript would", () => {
    expect(formatPath([])).toBe("$");
    expect(formatPath(["tags", 1, "n"])).toBe("$.tags[1].n");
    expect(formatPath(["zip-code", "", "1", 'a"b'])).toBe('$["zip-code"][""]["1"]["a\\"b"]');
    expect(formatPath([Symbol("s")])).toBe("$[Symbol(s)]");
  });
});
