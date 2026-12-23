/**
 * Regression tests for deep-review findings #21 (For.from), #23 (memoize),
 * #24 (IOApp exit codes).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import * as syntax from "./index.js";
import { runInNewContext } from "node:vm";
import { memoize } from "./pipe.js";
import { List } from "../data/list.js";
import { IO } from "../io/io.js";
import { IOApp, AppError, fail, ioApp } from "../io/io-app.js";

describe("For.from placeholder is not public (#21)", () => {
  it("syntax barrel does not export For", () => {
    expect("For" in syntax).toBe(false);
  });
});

describe("memoize keys (#23)", () => {
  it("distinguishes NaN / null / undefined / -0 / '1' vs 1", () => {
    let calls = 0;
    const f = memoize((x: unknown) => {
      calls++;
      return typeof x === "number" ? (Object.is(x, -0) ? "-0" : String(x)) : String(x);
    });
    expect(f(NaN)).toBe("NaN");
    expect(f(null)).toBe("null");
    expect(f(undefined)).toBe("undefined");
    expect(f(Infinity)).toBe("Infinity");
    expect(f(0)).toBe("0");
    expect(f(-0)).toBe("-0");
    expect(f(1)).toBe("1");
    expect(f("1")).toBe("1");
    expect(calls).toBe(8);
    f(NaN);
    f({ a: 1 });
    f({ a: 1 });
    expect(calls).toBe(9);
  });

  // For each pair, a result computed for one must not be returned for the other.
  class Box {
    #value: number;
    constructor(value: number) {
      this.#value = value;
    }
    get value() {
      return this.#value;
    }
  }
  const adder = (n: number) => (x: number) => x + n;
  const shared = { a: 1 };
  const sparse: unknown[] = [];
  sparse.length = 1;
  const differing: [name: string, one: unknown, other: unknown][] = [
    ["Maps", new Map([["a", 1]]), new Map()],
    ["Sets", new Set([1]), new Set([2])],
    ["RegExps", /a/, /b/],
    ["Errors", new Error("a"), new Error("b")],
    ["Dates", new Date(0), new Date(1)],
    ["a Date and its text", new Date(0), new Date(0).toJSON()],
    ["objects with private fields", new Box(1), new Box(2)],
    ["closures with the same source", adder(1), adder(2)],
    ["closures inside an object", { f: adder(1) }, { f: adder(2) }],
    ["symbols with the same description", Symbol("s"), Symbol("s")],
    ["symbol-keyed properties", { [Symbol.iterator]: 1 }, { [Symbol.iterator]: 2 }],
    ["a class instance and a plain object", Object.assign(new Box(1), shared), shared],
    ["typed arrays of different types", new Uint8Array([1]), new Int8Array([1])],
    ["an array given a class's prototype", Object.setPrototypeOf([1], Box.prototype), [1]],
    ["URLs", new URL("https://a.b/"), new URL("https://a.b/c")],
    ["an array and an object", ["x"], { 0: "x" }],
    ["a hole and undefined", sparse, [undefined]],
    ["nesting that prints alike", [["a"], "b"], [["a", "b"]]],
  ];
  for (const [name, one, other] of differing) {
    it(`does not mix up ${name}`, () => {
      const self = memoize((x: unknown) => ({ x }));
      expect(self(one).x).toBe(one);
      expect(self(other).x).toBe(other);
      expect(self(one).x).toBe(one);
    });
  }

  it("shares results between equal data", () => {
    const record = Object.assign(Object.create(null) as object, { k: 1 });
    const make = () => ({
      a: [1, { b: "x" }],
      at: new Date(5),
      bytes: [new Uint8Array([1, 2]), Buffer.from("ab")],
      otherRealm: runInNewContext("({ a: [1] })") as unknown,
      url: new URL("https://a.b/"),
      record: Object.assign(Object.create(null) as object, record),
    });
    let calls = 0;
    const f = memoize((_: unknown) => ++calls);
    expect([f(make()), f(make()), calls]).toEqual([1, 1, 1]);
  });

  it("works in an engine with no URL or Buffer", () => {
    vi.stubGlobal("URL", undefined);
    vi.stubGlobal("Buffer", undefined);
    try {
      expect(memoize((m: Map<number, number>) => m.size)(new Map([[1, 1]]))).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("accepts a deeply nested argument, such as a long List", () => {
    let calls = 0;
    const size = memoize((l: List<number>) => (calls++, List.length(l)));
    const numbers = Array.from({ length: 10_000 }, (_, i) => i);
    expect(size(List.fromArray(numbers))).toBe(10_000);
    expect(size(List.fromArray(numbers))).toBe(10_000);
    expect(calls).toBe(1);
  });

  it("recomputes after an argument is changed in place", () => {
    const size = memoize((m: Map<string, number>) => m.size);
    const map = new Map([["a", 1]]);
    expect(size(map)).toBe(1);
    map.set("b", 2);
    expect(size(map)).toBe(2);

    class Counter {
      n = 0;
    }
    const read = memoize((c: Counter) => c.n);
    const counter = new Counter();
    expect(read(counter)).toBe(0);
    counter.n = 1;
    expect(read(counter)).toBe(1);
  });

  it("accepts cyclic arguments", () => {
    const cycle = (label: string) => {
      const node: { label: string; self?: unknown } = { label };
      node.self = node;
      return node;
    };
    const label = memoize((n: { label: string }) => n.label);
    expect([label(cycle("a")), label(cycle("b")), label(cycle("a"))]).toEqual(["a", "b", "a"]);
  });

  it("maxSize bounds the cache", () => {
    let calls = 0;
    const f = memoize(
      (x: number) => {
        calls++;
        return x;
      },
      { maxSize: 2 }
    );
    f(1);
    f(2);
    f(3); // evicts 1
    f(1);
    expect(calls).toBe(4);
    f(3);
    expect(calls).toBe(4);
  });
});

describe("IOApp honours AppError.exitCode (#24)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("main exits with the AppError's code", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    class App extends IOApp {
      run() {
        return fail("nope", 3);
      }
    }
    await new App().main([]);
    expect(exit).toHaveBeenCalledWith(3);
  });

  it("main exits 1 for other errors", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    class App extends IOApp {
      run() {
        return IO.raiseError<number>(new Error("x"));
      }
    }
    await new App().main([]);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("ioApp builder's error path uses the AppError's code", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    ioApp().run(IO.raiseError(new AppError("bad", 7)));
    await new Promise((r) => setTimeout(r, 10));
    expect(exit).toHaveBeenCalledWith(7);
  });
});
