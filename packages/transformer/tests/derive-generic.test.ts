/**
 * `@derive` on a generic type is refused (PEP-073 Wave 0). On 0.5.0 a derive
 * that no field stopped went through: `Clone` copied a `T` by reference, and
 * the `.d.ts` named `Box` without its argument.
 */
import { describe, it, expect } from "vitest";
import * as std from "@typesugar/std";
import { run, transformAll, transformErrors } from "./external-types-harness.js";

const ALL = ["Eq", "Ord", "Hash", "Show", "Clone", "Debug", "Json", "Default", "TypeGuard"];
const HEAD =
  `import { derive, derived, summon } from "typesugar";\n` +
  `import type { ${ALL.join(", ")} } from "@typesugar/std";\n`;

describe("@derive on a generic type", () => {
  it.each([
    ["an interface", "interface Box<T> { value: T }", "T"],
    ["a class", "class Box<T> { constructor(public value: T) {} }", "T"],
    ["an alias", "type Box<A, B> = { a: A; b: B };", "A"],
    ["a parameter that no field uses", "interface Box<Unit> { value: number }", "Unit"],
    ["a parameter with a default", "interface Box<T = string> { value: T }", "T"],
    ["a union", `type Box<T> = { kind: "a"; value: T } | { kind: "b" };`, "T"],
  ])("is refused by every typeclass: %s", (_, declaration, parameter) => {
    const t = transformAll({
      "main.ts": `${HEAD}/** @derive(${ALL.join(", ")}) */\n${declaration}`,
    });
    const errors = transformErrors(t)["main.ts"] ?? [];
    expect(errors).toHaveLength(ALL.length);
    ALL.forEach((tc, i) => {
      expect(errors[i]).toContain(`[TS9106] Cannot derive ${tc} for 'Box'`);
      expect(errors[i]).toContain(
        `Box is generic, and one instance can't serve every ${parameter}. Declare one for each ` +
          `type that you use, such as export const ${tc[0].toLowerCase()}${tc.slice(1)}BoxString = ` +
          `derived<${tc}<Box<string>>>(), or write it by hand`
      );
    });
  });

  it("still derives for one use of it, as the message says", () => {
    const t = transformAll({
      "main.ts": `${HEAD}interface Box<T> { value: T }
export const cloneBoxString = derived<Clone<Box<string[]>>>();
const box = { value: ["a"] };
export const copy = summon<Clone<Box<string[]>>>().clone(box);
export const isCopy = copy.value !== box.value;`,
    });
    expect(transformErrors(t)).toEqual({});
    const out = run(t.code, "main.ts", { "@typesugar/std": std }) as any;
    expect([out.copy, out.isCopy]).toEqual([{ value: ["a"] }, true]);
  });
});
