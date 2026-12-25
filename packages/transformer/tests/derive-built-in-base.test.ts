/**
 * A type with a built-in container underneath (`interface Tags extends
 * Set<string> {}`): its fields don't say what it holds, so every derive is
 * refused (PEP-073 Wave 0). On 0.5.0 two sets of one size were equal, and a
 * clone was `{ ...a }`: `{}`.
 */
import { describe, it, expect } from "vitest";
import * as std from "@typesugar/std";
import { run, transformAll, transformErrors } from "./external-types-harness.js";

const ALL = ["Eq", "Ord", "Hash", "Show", "Clone", "Debug", "Json", "Default", "TypeGuard"];

function transform(code: string): { errors: string[]; code: Record<string, string> } {
  const t = transformAll({
    "main.ts":
      `import { derive, summon } from "typesugar";\n` +
      `import type { ${ALL.join(", ")} } from "@typesugar/std";\n${code}`,
  });
  return { errors: transformErrors(t)["main.ts"] ?? [], code: t.code };
}

describe("a derive on a type with a built-in container underneath", () => {
  it.each([
    ["an interface that extends a Set", "interface T extends Set<string> {}", "Set<string>"],
    ["one that mentions itself", "interface T extends Map<string, T> {}", "Map<string, T>"],
    ["a class", `class T extends Set<string> { label = "x"; }`, "Set<string>"],
    ["an intersection", "type T = Set<string> & { label: string };", "Set<string>"],
    [
      "a brand of a Map",
      "type T = Map<string, number> & { readonly __stock: unique symbol };",
      "Map<string, number>",
    ],
    ["a Date", "interface T extends Date { label: string }", "Date"],
    ["an array", "interface T extends Array<string> {}", "string[]"],
    ["a brand of a tuple", `type T = [number, number] & { __brand: "P" };`, "[number, number]"],
  ])("is refused: %s", (_, declaration, under) => {
    const { errors } = transform(`/** @derive(${ALL.join(", ")}) */\n${declaration}`);
    const refused = errors.filter((e) =>
      e.includes(
        `T is a ${under} underneath, and only the methods of a built-in reach what it holds, ` +
          `so a derive can't see it. Make the ${under} a field of the type, or write the ` +
          `instance by hand`
      )
    );
    expect(refused).toEqual(errors);
    expect(errors).toHaveLength(ALL.length);
  });

  it("is refused through another interface, and through Readonly", () => {
    const { errors } = transform(`interface Tags extends Set<string> {}
/** @derive(Eq) */
interface Labelled extends Tags { label: string }
/** @derive(Eq) */
type Kept = Readonly<Tags>;`);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("Labelled is a Set<string> underneath");
    expect(errors[1]).toContain("is a Set<string> underneath");
  });

  it("is refused for a union with such a member, and for a Clone that copies one", () => {
    const { errors } = transform(`/** @derive(Eq) */
type Either = { kind: "a"; n: number } | (Set<string> & { kind: "b" });
interface Tags extends Set<string> {}
/** @derive(Clone) */
interface Post { tags: Tags }`);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain(`Set<string> & { kind: "b"; } is a Set<string> underneath`);
    expect(errors[1]).toContain("Tags is a Set<string> underneath");
  });

  it("uses the instance for it, once it is written by hand", () => {
    const { errors, code } = transform(`interface Tags extends Set<string> {}
/** @impl */ const cloneTags: Clone<Tags> = { clone: (a) => new Set(a) as Tags };
/** @derive(Clone) */
interface Post { tags: Tags }
export const copy = summon<Clone<Post>>().clone({ tags: new Set(["x"]) as Tags });`);
    expect(errors).toEqual([]);
    const { copy } = run(code, "main.ts", { "@typesugar/std": std }) as any;
    expect(copy).toEqual({ tags: new Set(["x"]) });
  });

  it("isn't refused for an Error, whose fields hold what it has, nor for a type with a container in a field", () => {
    const { errors } = transform(`/** @derive(Debug, Json, Default) */
class NotFound extends Error { constructor(readonly id: string) { super("not found"); } }
interface Tea { name: string }
/** @derive(Eq, Clone, Debug) */
interface Green extends Tea { steep: number }
/** @derive(Clone, Debug) */
interface Tree { kids: Map<string, Tree> }
/** @derive(Eq, Clone) */
type Partly = Partial<Tea>;
/** @derive(Eq, Clone) */
type Both = Tea & { cups: number };`);
    expect(errors).toEqual([]);
  });

  it("isn't refused where a mapped type leaves none of its methods", () => {
    const { errors, code } = transform(`type Flags<T> = { [K in keyof T]: boolean };
/** @derive(Eq, Clone) */ interface Box extends Pick<Map<string, number>, "size"> { id: number }
/** @derive(Eq) */ type Sized = Omit<Set<string>, keyof Pick<Set<string>, Exclude<keyof Set<string>, "size">>> & { id: number };
/** @derive(Eq) */ interface Has extends Flags<Pick<Map<string, number>, "get" | "size">> { id: number }
const box: Box = { id: 1, size: 2 };
export const answers = [
  summon<Eq<Box>>().equals(box, { id: 1, size: 3 }),
  summon<Eq<Box>>().equals(box, summon<Clone<Box>>().clone(box)),
  summon<Eq<Sized>>().equals({ id: 1, size: 2 }, { id: 1, size: 3 }),
  summon<Eq<Has>>().equals({ id: 1, get: true, size: true }, { id: 1, get: false, size: true }),
];`);
    expect(errors).toEqual([]);
    const { answers } = run(code, "main.ts", { "@typesugar/std": std }) as any;
    expect(answers).toEqual([false, true, false, false]);
  });

  it("is refused where one is left", () => {
    const { errors } = transform(`/** @derive(Eq) */
interface Box extends Pick<Map<string, number>, "size" | "get"> { id: number }
/** @derive(Eq) */
interface Some extends Partial<Map<string, number>> { id: number }`);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("Box is a Map<string, number> underneath");
    expect(errors[1]).toContain("Some is a Map<string, number> underneath");
  });
});
