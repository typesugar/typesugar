/**
 * Instances of types that hold themselves, and instances that are used above their declaration
 * (PEP-073, "Recursion"). Those of types without an end are in `fixtures/instance-goals/endless.ts`.
 */
import { describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import { run, transformAll, typecheck } from "./external-types-harness.js";

const HEAD = `import { derive, derived, summon } from "typesugar";
import type { Eq, Clone } from "@typesugar/std";
`;

const expanded = (source: string) => {
  const t = transformAll({ "main.ts": HEAD + source });
  return { ...t, said: t.diagnostics["main.ts"].join("\n") };
};

/** The exports of `source`, which has to expand without a message and type-check after it. */
function ran(source: string): Record<string, unknown> {
  const { code, said } = expanded(source);
  expect(said).toBe("");
  expect(typecheck(code)).toEqual([]);
  return run(code, "main.ts", { "@typesugar/std": std });
}

describe("a type that holds itself", () => {
  it("is compared and copied at every level", () => {
    const { same, isCopy } = ran(`/** @derive(Eq, Clone) */
export interface Tree { name: string; children: Set<Tree>; by: Map<string, Tree | null> }
const tree = (name: string, ...children: Tree[]): Tree =>
  ({ name, children: new Set(children), by: new Map([["none", null], ["first", children[0] ?? null]]) });
const make = (leaf: string) => tree("a", tree("b"), tree("c", tree(leaf)));
export const same = [make("d"), make("e")].map((t) => Tree.Eq.equals(make("d"), t));
const one = make("d"), copy = Tree.Clone.clone(one);
export const isCopy = Tree.Eq.equals(one, copy) && [...copy.children].every((c) => !one.children.has(c));
`);
    expect(same).toEqual([true, false]);
    expect(isCopy).toBe(true);
  });

  it("can be two types, in either order", () => {
    const { same } =
      ran(`/** @derive(Eq) */ export interface Folder { files: Set<File_>; up?: Folder }
/** @derive(Eq) */ export interface File_ { name: string; links: Map<string, Folder> }
const folder = (name: string, up?: Folder): Folder =>
  ({ files: new Set([{ name, links: up ? new Map([["up", up]]) : new Map() }]), up });
export const same = ["a", "b"].map((n) => Folder.Eq.equals(folder("x", folder("a")), folder("x", folder(n))));
`);
    expect(same).toEqual([true, false]);
  });

  it("can be asked for in its own method", () => {
    const { same } = ran(`export interface Node_ { n: number; next: Set<Node_> }
/** @impl */ export const eqNode: Eq<Node_> = {
  equals: (a, b) => a.n === b.n && summon<Eq<Set<Node_>>>().equals(a.next, b.next),
  notEquals: (a, b) => !eqNode.equals(a, b),
};
const node = (n: number, ...next: Node_[]): Node_ => ({ n, next: new Set(next) });
export const same = [2, 3].map((n) => eqNode.equals(node(1, node(2)), node(1, node(n))));
`);
    expect(same).toEqual([true, false]);
  });
});

describe("a type whose parts go on without an end", () => {
  const end = /After 32 levels it still needs another: the type has no end/;
  const refusal = (tc: string, types: string): string =>
    expanded(`${types}
/** @derive(${tc}) */
export interface P { a: Grow<string> }
`).said;

  it("is refused if they are handled in place", () => {
    const types = "type Grow<A> = [A, Grow<A[]> | null];";
    for (const tc of ["Eq", "Clone"]) expect(refusal(tc, types), tc).toMatch(end);
  });

  it("is refused if each is in a container of the one before", () => {
    expect(refusal("Clone", "interface Grow<A> { a: A; next: Set<Grow<A[]>> }")).toMatch(end);
  });
});

describe("an instance declared below its use", () => {
  it("can be used in a function that runs later, and in a derive", () => {
    const { same } = ran(`export const isSame = (a: Set<Late>, b: Set<Late>) =>
  summon<Eq<Set<Late>>>().equals(a, b);
/** @derive(Eq) */ export interface Holder { all: Set<Late>; own: Own[] }
/** @derive(Eq) */ export interface Late { n: number }
export interface Own { n: number }
/** @impl */ export const eqOwn: Eq<Own> = { equals: () => true, notEquals: () => false };
const holder = (n: number, own: number): Holder => ({ all: new Set([{ n }]), own: [{ n: own }] });
export const same = [
  isSame(new Set([{ n: 1 }]), new Set([{ n: 1 }])),
  Holder.Eq.equals(holder(1, 1), holder(1, 2)),
  Holder.Eq.equals(holder(1, 1), holder(2, 1)),
];
`);
    expect(same).toEqual([true, true, false]);
  });

  it("is a copy for a derived one that is asked for itself", () => {
    const { code, said } = expanded(`export const it = summon<Eq<Late>>();
/** @derive(Eq) */ export interface Late { n: number }
`);
    expect(said).toContain("[TS9009]");
    expect(said).not.toContain("error");
    expect(run(code, "main.ts").it.equals({ n: 1 }, { n: 1 })).toBe(true);
  });

  it.each([
    [
      "a derived one that a generic one needs",
      "/** @derive(Eq) */ export interface Late { n: number }",
      "Late.Eq",
    ],
    [
      "a constant that a generic one needs",
      "export interface Late { n: number }\n/** @impl */ export const eqLate: Eq<Late> = { equals: () => true, notEquals: () => false };",
      "eqLate",
    ],
  ])("is refused for %s", (_, declaration, instance) => {
    const { said } = expanded(`export const it = summon<Eq<Set<Late>>>();\n${declaration}\n`);
    expect(said).toContain("[TS9001]");
    expect(said).toContain(instance);
    expect(said).toMatch(/Move/i);
  });

  it("is refused for a constant that is asked for itself", () => {
    const { said } = expanded(`export const it = summon<Eq<Late>>();
export interface Late { n: number }
/** @impl */ export const eqLate: Eq<Late> = { equals: () => true, notEquals: () => false };
`);
    expect(said).toContain("[TS9001]");
    expect(said).toMatch(/eqLate[^]*Move/i);
  });
});
