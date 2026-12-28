/**
 * `this` where a type is asked for: an `= implicit()` parameter and `summon`. TypeScript has a type
 * parameter for it, which no instance is for, and the code got one that was derived in place beside
 * the instance of the class.
 */
import { describe, expect, it } from "vitest";
import { run, transformAll, typecheck } from "./external-types-harness.js";
import * as std from "@typesugar/std";

const PACKAGES = { "@typesugar/std": std };
const HEAD = `import "typesugar/required";
import { implicit, summon, type Clone, type Eq, type Show } from "typesugar";
const loud = <A>(a: A, S: Show<A> = implicit()): string => S.show(a) + "!";
const all = <A>(a: readonly A[], S: Show<A> = implicit()): string => a.map((x) => S.show(x)).join();
`;
const SHOW_C = `/** @impl */ export const showC: Show<C> = { show: () => "constant" };\n`;

/** What `use` gives in a method of `class C`, and what is said of it. */
function inC(use: string, { tag = "", constant = "" } = {}) {
  const files = {
    "main.ts": `${HEAD}${tag}export class C { constructor(readonly n: number) {} go(other: this) { return ${use}; } }
${constant}const c = new C(1);
export const is = c.go(c);`,
  };
  const { code, diagnostics } = transformAll(files);
  expect(typecheck(code)).toEqual([]);
  return { is: run(code, "main.ts", PACKAGES).is, says: diagnostics["main.ts"], code };
}

describe("the instance of the class is taken", () => {
  const uses = `[loud(this), summon<Show<this>>().show(this), all([this, other])]`;

  it("a constant", () => {
    const { is, says } = inC(uses, { constant: SHOW_C });
    expect(is).toEqual(["constant!", "constant", "constant,constant"]);
    // remove-in 0.7.0: there are none. In 0.5 the `summon` was an error.
    const changes = says.filter((said) => said.includes("TS9054"));
    expect(changes).toHaveLength(2);
    for (const said of changes) {
      expect(said).toContain("This Show<C> is now showC. typesugar 0.5 derived one here");
      expect(said).not.toContain("help");
    }
  });

  it("one that the class derives", () => {
    const { is, says, code } = inC(uses, { tag: "/** @derive(Show) */\n" });
    expect(is).toEqual(["C(n = 1)!", "C(n = 1)", "C(n = 1),C(n = 1)"]);
    expect(says.join("\n")).not.toContain("TS9009");
    expect(code["main.ts"]).toContain("C.Show");
  });

  it("of an `Eq`, for two of them", () => {
    const same = `((a: this, b: this, E: Eq<this> = summon<Eq<this>>()) => E.equals(a, b))(this, other)`;
    const { is, code } = inC(same, { tag: "/** @derive(Eq) */\n" });
    expect(is).toBe(true);
    expect(code["main.ts"]).toContain("C.Eq");
  });
});

it("one is derived in place, as in 0.5, for a class without an instance", () => {
  const { is, says } = inC("loud(this)");
  expect(is).toBe("this(n = 1)!");
  expect(says).toEqual([expect.stringContaining("TS9009")]);
});

it("a `Clone<this>` type-checks", () => {
  const { is, says } = inC("summon<Clone<this>>().clone(this).n", {
    tag: "/** @derive(Clone) */\n",
  });
  expect({ is, says: says.filter((said) => !said.includes("TS9054")) }).toEqual({
    is: 1,
    says: [],
  });
});

it("a class with type arguments, and one that extends the class", () => {
  const files = {
    "main.ts": `${HEAD}export class Box<A> { constructor(readonly v: A) {} go() { return loud(this); } }
/** @impl */ export function showBox<A>(S: Show<A>): Show<Box<A>> { return { show: (b) => "Box " + S.show(b.v) }; }
export class C { go() { return loud(this); } }
${SHOW_C}export class D extends C { n = 2 }
export const is = [new D().go()];`,
  };
  const { code, diagnostics } = transformAll(files);
  // What the `A` of the class has isn't known in it.
  expect(diagnostics["main.ts"].filter((said) => said.startsWith("error"))).toEqual([
    expect.stringContaining("Show<A>"),
  ]);
  expect(run(code, "main.ts", PACKAGES).is).toEqual(["constant!"]);
});
