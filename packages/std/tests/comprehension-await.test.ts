/**
 * `await` and `yield` in a `let:`/`par:` block. The macro moves most of a
 * block into callbacks, where neither may stand: that is an error at the
 * keyword, and whatever stays in the user's own function keeps working.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";

import "@typesugar/macros";
import "@typesugar/std/macros";

import { transformShared } from "./shared-pipeline.js";

const DO = `import "@typesugar/std/syntax/do";\n`;
const ID = `const id = <T,>(x: T): Promise<T> => Promise.resolve(x);\n`;
const BOX = `
import type { FlatMap } from "@typesugar/std";
class Box<A> {
  constructor(public value: A) {}
  flatMap<B>(f: (a: A) => Box<B>): Box<B> { return f(this.value); }
  map<B>(f: (a: A) => B): Box<B> { return new Box(f(this.value)); }
  ap(b: any): any { return b.map(this.value); }
}
const box = <A,>(a: A): Box<A> => new Box(a);
/** @impl FlatMap<Box> */
const flatMapBox: FlatMap<Box<unknown>> = {
  map: (fa: any, f: any) => fa.map(f),
  flatMap: (fa: any, f: any) => fa.flatMap(f),
};
`;
/** Static style, as fp's \`Option\`: the values have no methods. */
const OPT = `
import type { FlatMap } from "@typesugar/std";
interface Opt<A> { readonly opt: true; readonly value: A | undefined }
const some = <A,>(value: A): Opt<A> => ({ opt: true, value });
/**
 * @impl FlatMap<Opt>
 * @do-methods bind=flatMap map=map orElse=orElse style=static receiver=flatMapOpt
 */
export const flatMapOpt = {
  map: <A, B>(fa: Opt<A>, f: (a: A) => B): Opt<B> => some(f(fa.value!)),
  flatMap: <A, B>(fa: Opt<A>, f: (a: A) => Opt<B>): Opt<B> => f(fa.value!),
  orElse: <A,>(fa: Opt<A>, f: () => Opt<A>): Opt<A> => (fa.value === undefined ? f() : fa),
};
`;

/** The errors of `code`: the text each one is at, and its message. */
function errorsOf(code: string): { at: string; message: string }[] {
  const { diagnostics } = transformShared(code);
  return diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => ({ at: code.slice(d.start, d.start + d.length), message: d.message }));
}

/** Transform `code`, which must have no errors, and run it. Its exports. */
function run(code: string): Record<string, any> {
  const { code: out, diagnostics } = transformShared(code);
  expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const js = ts.transpileModule(out, {
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  expect(js.diagnostics, out).toEqual([]);
  const module = { exports: {} as Record<string, any> };
  new Function("module", "exports", "require", js.outputText)(module, module.exports, () => ({}));
  return module.exports;
}

const async_ = (body: string) => `export const run = async () => {\n${body}\n};\n`;
const generator = (body: string) =>
  `export function* run(): Generator<any, any, any> {\n${body}\n}\n`;

describe("await in a callback of the block is an error at the await", () => {
  // What each type of block makes from a value.
  const kinds = [
    { kind: "Array", lib: "", of: (e: string) => `[${e}]` },
    { kind: "Promise", lib: "", of: (e: string) => `Promise.resolve(${e})` },
    { kind: "a class with methods", lib: BOX, of: (e: string) => `box(${e})` },
    { kind: "a static-style instance", lib: OPT, of: (e: string) => `some(${e})` },
  ];
  for (const { kind, lib, of } of kinds) {
    const places = [
      { place: "bind", steps: `x << ${of("1")}; y << ${of("await id(7)")};`, result: `x + y` },
      { place: "step", steps: `x << ${of("1")}; y = 1 + await id(7);`, result: `x + y` },
      { place: "result", steps: `x << ${of("1")};`, result: `x + await id(7)` },
    ];
    for (const { place, steps, result } of places) {
      it(`${kind}: ${place}`, () => {
        const code =
          DO + lib + ID + async_(`const r = let: { ${steps} } yield: { ${result}; }\nreturn r;`);
        const errors = errorsOf(code);
        expect(errors.map((e) => e.at)).toEqual(["await id(7)"]);
        expect(errors[0].message).toContain(`\`let:\` runs this ${place} in a callback`);
      });
    }

    it(`${kind}: the last bind of a block without a result`, () => {
      const steps = `x << ${of("1")}; y << ${of("await id(7)")};`;
      const errors = errorsOf(DO + lib + ID + async_(`const r = let: { ${steps} }\nreturn r;`));
      expect(errors.map((e) => e.at)).toEqual(["await id(7)"]);
    });

    it(`${kind}: the result and a step of par:`, () => {
      const errors = errorsOf(
        DO +
          lib +
          ID +
          async_(
            `const r = par: { x << ${of("1")}; y << ${of("2")}; z = 1 + await id(3); } yield: { x + y + z + await id(4); }\nreturn r;`
          )
      );
      expect(errors.map((e) => e.at).sort()).toEqual(["await id(3)", "await id(4)"]);
      expect(errors[0].message).toContain("`par:` runs this");
    });
  }

  it("a guard", () => {
    const errors = errorsOf(
      DO +
        ID +
        async_(`const r = let: { x << [1]; if (x > await id(0)) {} } yield: { x; }\nreturn r;`)
    );
    expect(errors.map((e) => e.at)).toEqual(["await id(0)"]);
    expect(errors[0].message).toContain("`let:` runs this guard in a callback");
  });

  it.each(["||", "??"])("a fallback after %s, on the first bind too", (operator) => {
    const code =
      DO +
      ID +
      async_(
        `const r = let: { x << Promise.reject(1) ${operator} await id(7); } yield: { x; }\nreturn r;`
      );
    const errors = errorsOf(code);
    expect(errors.map((e) => e.at)).toEqual(["await id(7)"]);
    expect(errors[0].message).toContain("`let:` runs this fallback in a callback");
  });

  it("a bind after the first of par:, when the instance chains them", () => {
    const errors = errorsOf(
      DO +
        OPT +
        ID +
        async_(
          `const r = par: { x << some(await id(1)); y << some(await id(2)); } yield: { x + y; }\nreturn r;`
        )
    );
    expect(errors.map((e) => e.at)).toEqual(["await id(2)"]);
    expect(errors[0].message).toContain("`par:` runs this bind in a callback");
  });

  it("a par: group after a bind, and what follows a group", () => {
    const errors = errorsOf(
      DO +
        ID +
        async_(
          `const r = let: { x << id(1); par: { a << id(await id(2)); b = await id(3); } c << id(await id(4)); } yield: { x + a + b + c; }\nreturn r;`
        )
    );
    const awaits = errors.filter((e) => e.message.includes("in a callback"));
    expect(awaits.map((e) => e.at)).toEqual(["await id(2)", "await id(4)", "await id(3)"]);
    expect(awaits.map((e) => /`\w+:` runs this \w+/.exec(e.message)?.[0])).toEqual([
      "`par:` runs this bind",
      "`let:` runs this bind",
      "`par:` runs this step",
    ]);
  });

  it("the first bind, after a step", () => {
    const errors = errorsOf(
      DO + ID + async_(`const r = let: { n = 1; x << [n, await id(2)]; } yield: { x; }\nreturn r;`)
    );
    expect(errors.map((e) => e.at)).toEqual(["await id(2)"]);
  });

  it("each await is reported once, and one inside another too", () => {
    const errors = errorsOf(
      DO +
        ID +
        async_(
          `const r = let: { x << [1]; y << [await id(2), await (await id(id))(3)]; } yield: { x + y; }\nreturn r;`
        )
    );
    expect(errors.map((e) => e.at).sort()).toEqual([
      "await (await id(id))(3)",
      "await id(2)",
      "await id(id)",
    ]);
  });
});

describe("every way to write the block", () => {
  const BLOCK = (label: string) => `${label}: { x << [1]; y << [await id(x)]; } yield: { x + y; }`;
  it.each([
    ["statement", DO, async_(BLOCK("let"))],
    ["declaration", DO, async_(`const r = ${BLOCK("let")}\nreturn r;`)],
    ["return", DO, async_(`return ${BLOCK("let")}`)],
    ["arrow body", DO, `export const run = async () => ${BLOCK("let")}`],
    ["argument", DO, async_(`return String(${BLOCK("let").replace(/;$/, "")});`)],
    ["top level", DO, `export const r = ${BLOCK("let")}`],
    ["seq:", DO, async_(`const r = ${BLOCK("seq")}\nreturn r;`)],
    [
      "renamed",
      `import { let as each } from "@typesugar/std/syntax/do";\n`,
      async_(`const r = ${BLOCK("each")}\nreturn r;`),
    ],
  ])("%s", (_name, imports, body) => {
    const errors = errorsOf(imports + ID + body);
    expect(errors.map((e) => e.at)).toEqual(["await id(x)"]);
  });

  it("names the label as the file writes it", () => {
    const [error] = errorsOf(
      `import { par as both } from "@typesugar/std/syntax/do";\n` +
        ID +
        async_(`const r = both: { x << id(1); } yield: { x + await id(2); }\nreturn r;`)
    );
    expect(error.message).toContain("`both:` runs this result in a callback");
  });

  it.each([
    ["the nested block's first bind", `z << await id([x]);`, "await id([x])", "`x`"],
    ["its later binds", `z << [x]; w << await id([1]);`, "await id([1])", "before the block"],
    ["what needs its names", `z << [x]; w << await id([z]);`, "await id([z])", "`z`"],
    ["what binds promises in it", `z << id(x); w << await id(z);`, "await id(z)", "`w << id(z)`"],
  ])("a block inside a part of another block, %s: once", (_name, steps, at, advice) => {
    const errors = errorsOf(
      DO +
        ID +
        async_(
          `const r = let: { x << [1]; y << f(let: { ${steps} } yield: { z }); } yield: { y; }\nreturn r;`
        ) +
        `declare function f(x: unknown): number[];`
    );
    expect(errors.map((e) => e.at)).toEqual([at]);
    expect(errors[0].message).toContain(advice);
  });
});

describe("a nested block that reuses a name", () => {
  // Whether the nested block runs the `await` in a callback depends on where
  // it stands there, not on the names it reads.
  it.each([
    [`let: { x << id(await id(x)); } yield: { x }`, "await id(x)"],
    [`let: { x = await id(x); z << [x]; } yield: { z }`, "await id(x)"],
    [`par: { x << await id([x]); z << [2]; } yield: { z }`, "await id([x])"],
    [`let: { par: { x << await id([x]); z << [2]; } } yield: { z }`, "await id([x])"],
    [`let: { z << await id([v]); v << [z]; } yield: { v }`, "await id([v])"],
    [`let: { if (await id(z)) {} z << [1]; } yield: { z }`, "await id(z)"],
    [
      `let: { z << await id((() => { const z = 2; return [z]; })()); } yield: { z }`,
      "await id((() => { const z = 2; return [z]; })())",
    ],
    [`let: { z << [1] || await id([z]); } yield: { z }`, "await id([z])"],
    [`let: { z << [1]; } yield: { await id(z) }`, "await id(z)"],
    [`let: { par: { a = await id(1); b = 2; } z << [a]; } yield: { z + b }`, "await id(1)"],
  ])("%s", (nested, at) => {
    const code =
      DO +
      ID +
      `declare function f(x: unknown): number[]; declare const v: number, z: number;\n` +
      async_(`const r = let: { x << [1]; y << f(${nested}); } yield: { y; }\nreturn r;`);
    expect(errorsOf(code).map((e) => e.at)).toEqual([at]);
  });

  it("the nested block is the whole bind", () => {
    const code =
      DO +
      ID +
      async_(
        `const r = let: { x << [1]; y << let: { x << await id([x]); } yield: { x }; } yield: { y; }\nreturn r;`
      );
    expect(errorsOf(code).map((e) => e.at)).toEqual(["await id([x])"]);
  });
});

describe("what to write instead", () => {
  const message = (body: string, lib = "") => {
    const errors = errorsOf(DO + lib + ID + async_(`const r = ${body}\nreturn r;`));
    expect(errors).toHaveLength(1);
    return errors[0].message;
  };

  it("over promises: bind the promise", () => {
    expect(message(`let: { x << id(1); y << await id(x); } yield: { x + y; }`)).toContain(
      "`y << id(x)`"
    );
    expect(message(`let: { x << id(1); y = await id(x); } yield: { x + y; }`)).toContain(
      "`y << id(x)`"
    );
    expect(message(`let: { x << id(1) || await id(2); } yield: { x; }`)).toContain("`id(2)`");
    expect(message(`let: { x << id(1) ?? await id(2); } yield: { x; }`)).toContain("`id(2)`");
    expect(message(`let: { x << id(1); } yield: { await id(x); }`)).toContain("`id(x)`");
  });

  it("over promises, inside a larger expression: a bind of its own", () => {
    const text = message(`let: { x << id(1); } yield: { 1 + await id(x); }`);
    expect(text).toContain("`value << id(x)`");
  });

  it("over promises, in some cases only: not a bind, which would always run", () => {
    expect(message(`let: { x << id(1); } yield: { x > 5 ? await id(x) : 0; }`)).toContain(
      "Leave out the `await`"
    );
    expect(message(`let: { x << id(1); } yield: { x > 5 ? 1 + await id(x) : 0; }`)).toContain(
      "`(async () => …)()`"
    );
    expect(message(`let: { x << id(1); y = x > 5 && await id(x); } yield: { y; }`)).toContain(
      "`y << (async () => …)()`"
    );
    expect(message(`let: { x << id(1) || 1 + await id(2); } yield: { x; }`)).toContain(
      "`(async () => …)()`"
    );
    expect(message(`let: { x << [1]; } yield: { x > 5 && await id(2); }`)).toContain(
      "runs in every case"
    );
  });

  it("in a nested block, when it needs a name of the block around it", () => {
    const lib = `declare function g(x: unknown): Promise<number>;\n`;
    for (const nested of [
      `let: { z << [1]; w << [await id(x)]; } yield: { w }`,
      `let: { z << [1]; } yield: { z + await id(x) }`,
    ]) {
      const text = message(`let: { x << id(1); y << g(${nested}); } yield: { y; }`, lib);
      expect(text).toContain("`x` from the block around this one");
      expect(text).not.toContain("before the block");
    }
    const inResult = message(
      `let: { x << id(1); } yield: { g(let: { z << [1]; w << [await id(x)]; } yield: { w }); }`,
      lib
    );
    expect(inResult).toContain("`x` from the block around this one");
  });

  it("over promises, when the value may not be one", () => {
    expect(message(`let: { x << id(1); y << await (x, 5); } yield: { y; }`)).toContain(
      "`y << Promise.resolve((x, 5))`"
    );
    const text = message(
      `let: { x << id(1); y << await (cached ?? id(x)); } yield: { x + y; }`,
      `declare const cached: number | undefined;\n`
    );
    expect(text).toContain("`y << Promise.resolve(cached ?? id(x))`");
  });

  it("over anything else: await before the block, unless it needs a name of the block", () => {
    expect(message(`let: { x << [1]; y << await id([2]); } yield: { x + y; }`)).toContain(
      "before the block"
    );
    const text = message(`let: { x << [1]; y << await id([x]); } yield: { x + y; }`);
    expect(text).toContain("`x`");
    expect(text).not.toContain("`y << id([x])`");
  });
});

describe("what the errors suggest over promises works", () => {
  it.each([
    [`let: { x << id(1); y << id(x + 1); } yield: { x + y; }`, 3],
    [`let: { x << Promise.reject(1) || id(2); } yield: { x; }`, 2],
    [`let: { x << Promise.reject(1) || (async () => 1 + await id(2))(); } yield: { x; }`, 3],
    [`let: { x << id(1); } yield: { id(x + 1); }`, 2],
    [`let: { x << id(1); } yield: { x > 5 ? id(x) : 0; }`, 0],
    [`let: { x << id(1); y << (async () => x > 5 ? 1 : 1 + await id(x))(); } yield: { y; }`, 2],
    [`let: { x << id(1); y << Promise.resolve(5); } yield: { x + y; }`, 6],
    [`let: { x << id(1); value << id(x + 1); } yield: { x + value; }`, 3],
    [`par: { x << id(1); value << id(5); } yield: { x + value; }`, 6],
    [`seq: { par: { x << id(1); y << id(2); } value << id(x + y); } yield: { x + value; }`, 4],
  ])("%s", async (block, expected) => {
    const { run: start } = run(DO + ID + async_(`const r = ${block}\nreturn r;`));
    expect(await start()).toBe(expected);
  });

  it("over a par: block whose result needs the promise", () => {
    const [error] = errorsOf(
      DO + ID + async_(`const r = par: { x << id(1); } yield: { 1 + await id(x); }\nreturn r;`)
    );
    expect(error.message).toContain("in a `seq:` block");
    expect(error.message).toContain("`value << id(x)`");
  });
});

describe("yield in a generator", () => {
  it.each([
    ["bind", `let: { x << [1]; y << [(yield 7) as number]; } pure: { x + y; }`],
    ["result", `let: { x << [1]; } pure: { x + ((yield 7) as number); }`],
    ["step", `let: { x << [1]; y = (yield 7) as number; } pure: { x + y; }`],
    ["result", `par: { x << [1]; } pure: { x + ((yield 7) as number); }`],
  ])("in a %s", (place, block) => {
    const errors = errorsOf(DO + generator(`const r = ${block}\nreturn r;`));
    expect(errors.map((e) => e.at)).toEqual(["yield 7"]);
    expect(errors[0].message).toContain(`runs this ${place} in a callback`);
    expect(errors[0].message).toContain("before the block");
  });

  it("in the first bind it works", () => {
    const { run: start } = run(
      DO + generator(`const r = let: { x << ((yield 7) as number[]); } pure: { x + 1; }\nreturn r;`)
    );
    const g = start();
    expect(g.next().value).toBe(7);
    expect(g.next([1, 2])).toEqual({ value: [2, 3], done: true });
  });

  it("yield: itself is still TS9223", () => {
    const { diagnostics } = transformShared(
      DO + generator(`const r = let: { x << [1]; } yield: { x; }\nreturn r;`)
    );
    expect(diagnostics.filter((d) => d.severity === "error").map((d) => d.code)).toEqual([9223]);
  });
});

describe("what stays in the user's function keeps working", () => {
  it.each([
    ["the first bind", `let: { x << await id([1, 2]); y << [x]; } yield: { x * y; }`, [1, 4]],
    ["the only bind", `let: { x << await id([1, 2]); }`, [1, 2]],
    [
      "the first step of a leading group without binds",
      `let: { par: { a = await id(1); b = 2; } z << [a]; } yield: { z + b; }`,
      [3],
    ],
    ["a leading step", `let: { n = await id(3); x << [n]; } yield: { x + n; }`, [6]],
    ["a leading guard", `let: { if (await id(true)) {} x << await id([1]); } yield: { x; }`, [1]],
    [
      "the binds of par: over arrays",
      `par: { x << await id([1, 2]); y << await id([3]); } yield: { x + y; }`,
      [4, 5],
    ],
    [
      "the binds of a leading group",
      `let: { par: { x << await id([1, 2]); y << await id([3]); } } yield: { x + y; }`,
      [4, 5],
    ],
    [
      "the binds of par: over promises",
      `par: { x << id(await id(1)); y << await id(id(3)); z << id(5) } yield: { x + z; }`,
      6,
    ],
  ])("%s", async (_name, block, expected) => {
    const { run: start } = run(DO + ID + async_(`const r = ${block}\nreturn r;`));
    expect(await start()).toEqual(expected);
  });

  it("par: with .map().ap()", async () => {
    const { run: start } = run(
      DO +
        BOX +
        ID +
        async_(
          `const r = par: { x << box(await id(1)); y << box(await id(2)); } yield: { x + y; }\nreturn { value: r.value };`
        )
    );
    expect(await start()).toEqual({ value: 3 });
  });

  it("a function of the user's own inside the block", async () => {
    const { run: start } = run(
      DO +
        ID +
        async_(`const r = let: {
          x << [1, 2];
          f = async () => (await id(x)) + 1;
          g << [async function () { for await (const v of [id(x)]) return v; }];
        } yield: { [f(), g(), new (class { async m() { return await id(x); } })().m()]; }
        return Promise.all(r.flat());`)
    );
    expect(await start()).toEqual([2, 1, 1, 3, 2, 2]);
  });

  it("the function's body, but not what the enclosing function evaluates", () => {
    const at = (result: string) =>
      errorsOf(
        DO + ID + async_(`const r = let: { x << [1]; } yield: { ${result}; }\nreturn r;`)
      ).map((e) => e.at);
    expect(at(`(class extends (await id(Object)) { async m() { await id(1); } })`)).toEqual([
      "await id(Object)",
    ]);
    expect(at(`(class { async [await id("k")]() { await id(1); } })`)).toEqual([`await id("k")`]);
    expect(at(`(class { static [await id("p")] = 1; })`)).toEqual([`await id("p")`]);
    expect(at(`({ async [await id("k")]() { await id(1); } })`)).toEqual([`await id("k")`]);
    expect(at(`({ get [await id("k")]() { return 1; } })`)).toEqual([`await id("k")`]);
  });
});
