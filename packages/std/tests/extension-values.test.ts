/** What the extension functions return at the edges of their input, called directly. */
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { afterEach, describe, it, expect } from "vitest";
import { MatchError } from "../src/data/match-error.js";
import { drop, dropRight, intercalate, splitAt, take, transpose } from "../src/extensions/array.js";
import {
  addDays,
  daysInMonth,
  eachDay,
  endOfMonth,
  endOfYear,
  formatDate,
  formatDateTime,
  formatISO,
  formatRelative,
  formatTime,
  isWeekday,
  isWeekend,
  startOfMonth,
  startOfYear,
} from "../src/extensions/date.js";
import { once } from "../src/extensions/function.js";
import { mapToObject, powerSet } from "../src/extensions/map.js";
import {
  ceilTo,
  divisors,
  factorial,
  fibonacci,
  floorTo,
  isOdd,
  isPerfectSquare,
  isqrt,
  lcm,
  roundTo,
  saturatingAdd,
  saturatingSub,
  toCompact,
  toDuration,
  toFileSize,
  toWords,
  truncTo,
} from "../src/extensions/number.js";
import {
  deepEqual,
  deepFreeze,
  deepMerge,
  defaults,
  diff,
  mapValues,
  ObjectExt,
  pick,
  setPath,
} from "../src/extensions/object.js";
import { lazy, mapConcurrent, memo, retry, timeout, timeoutOr } from "../src/extensions/promise.js";
import * as range from "../src/extensions/range.js";
import {
  camelCase,
  constantCase,
  ellipsis,
  fromBase64,
  fromCharCodes,
  isPalindrome,
  isUuid,
  kebabCase,
  mask,
  pascalCase,
  removeSurrounding,
  snakeCase,
  squeeze,
  stripSuffix,
  titleCase,
  toBase64,
  toNumber,
  trimIndent,
  truncate,
  words,
} from "../src/extensions/string.js";
import { plainProgram } from "./shared-pipeline.js";

describe("words() and the case converters", () => {
  it.each([
    ["MAX_RETRY_COUNT", ["MAX", "RETRY", "COUNT"]],
    ["_FOO_", ["FOO"]],
    ["fooBar", ["foo", "Bar"]],
    ["HTMLParser", ["HTML", "Parser"]],
    ["getXMLHttp2Request", ["get", "XML", "Http", "2", "Request"]],
    ["A_B", ["A", "B"]],
    ["aB", ["a", "B"]],
    ["foo-bar baz", ["foo", "bar", "baz"]],
    ["", []],
  ])("words(%j)", (input, expected) => {
    expect(words(input)).toEqual(expected);
  });

  it("read SCREAMING_SNAKE_CASE", () => {
    expect(camelCase("MAX_RETRY_COUNT")).toBe("maxRetryCount");
    expect(pascalCase("MAX_RETRY_COUNT")).toBe("MaxRetryCount");
    expect(kebabCase("FOO_BAR")).toBe("foo-bar");
    expect(snakeCase(constantCase("fooBar"))).toBe("foo_bar");
  });
});

describe("deepMerge", () => {
  it("merges plain objects at any depth, without changing its arguments", () => {
    const target = { a: { b: 1, c: { d: 2 } } } as Record<string, unknown>;
    expect(deepMerge(target, { a: { c: { e: 3 } } })).toEqual({ a: { b: 1, c: { d: 2, e: 3 } } });
    expect(target).toEqual({ a: { b: 1, c: { d: 2 } } });
  });

  it("replaces a Date, a Map, an array or a class instance", () => {
    class Point {
      constructor(readonly x: number) {}
    }
    const later = new Date(1);
    const map = new Map([["k", 2]]);
    const point = new Point(2);
    const merged = deepMerge(
      { d: new Date(0), m: new Map([["j", 1]]), p: new Point(1), xs: [1, 2] } as Record<
        string,
        unknown
      >,
      { d: later, m: map, p: point, xs: [3] }
    );
    expect(merged.d).toBe(later);
    expect(merged.m).toBe(map);
    expect(merged.p).toBe(point);
    expect(merged.xs).toEqual([3]);
    expect(deepMerge({ d: { a: 1 } } as Record<string, unknown>, { d: later }).d).toBe(later);
  });

  it("merges a plain object with the fields of a class instance", () => {
    class Options {
      host = "localhost";
      port = 1;
    }
    const merged = deepMerge({ c: new Options() } as Record<string, unknown>, { c: { port: 2 } });
    expect(merged.c).toEqual({ host: "localhost", port: 2 });
  });
});

describe("setPath", () => {
  it("keeps an array an array, and copies it", () => {
    const before = { items: [1, 2, 3], rest: { keep: true } };
    const after = setPath(before, "items.1", 9);
    expect(after).toEqual({ items: [1, 9, 3], rest: { keep: true } });
    expect(Array.isArray(after.items)).toBe(true);
    expect(before.items).toEqual([1, 2, 3]);
    expect(setPath({ rows: [{ x: 1 }, { x: 2 }] }, "rows.1.x", 5)).toEqual({
      rows: [{ x: 1 }, { x: 5 }],
    });
  });

  it("creates the objects that are missing", () => {
    expect(setPath({} as Record<string, unknown>, "a.b", 1)).toEqual({ a: { b: 1 } });
  });
});

describe("strings", () => {
  it("words() and the converters take letters of any script", () => {
    expect(words("élanVital")).toEqual(["élan", "Vital"]);
    expect(words("ÉCOLE_e\u0301cole")).toEqual(["ÉCOLE", "e\u0301cole"]);
    expect(words("Привет мир")).toEqual(["Привет", "мир"]);
    expect(words("日本語 text")).toEqual(["日本語", "text"]);
    expect(titleCase("élan vital")).toBe("Élan Vital");
    expect(isPalindrome("日本")).toBe(false);
    expect(isPalindrome("Été")).toBe(true);
  });

  it("affixes: an empty one and an overlapping one", () => {
    expect(stripSuffix("abc", "")).toBe("abc");
    expect(removeSurrounding("aba", "ab", "ba")).toBe("aba");
    expect(removeSurrounding("*", "*")).toBe("*");
    expect(removeSurrounding("**", "*")).toBe("");
  });

  it("truncate() and ellipsis() keep to the length", () => {
    expect(truncate("hello world", 8)).toBe("hello...");
    expect(truncate("hello world", 2)).toBe("..");
    expect(truncate("hello", -1)).toBe("");
    expect(ellipsis("hello", 0)).toBe("");
  });

  it("mask() reads a position outside the string as its end", () => {
    expect([mask("abcd"), mask("abcd", 1, 3), mask("abc", 4), mask("abc", 0, 10)]).toEqual([
      "****",
      "a**d",
      "abc",
      "***",
    ]);
    expect(mask("abc", 1, -1)).toBe("abc");
  });

  it("toNumber() of a blank string is undefined", () => {
    expect([toNumber(""), toNumber("  "), toNumber(" 4 "), toNumber("0"), toNumber("x")]).toEqual([
      undefined,
      undefined,
      4,
      0,
      undefined,
    ]);
  });

  it("isUuid() takes versions 1 to 8", () => {
    expect(isUuid("018f4e9c-7b1a-7cc3-98c4-dc0c0c07398f")).toBe(true);
    expect(isUuid("018f4e9c-7b1a-9cc3-98c4-dc0c0c07398f")).toBe(false);
  });

  it("squeeze() handles newlines, emoji and $", () => {
    expect(squeeze("a\n\nb😀😀")).toBe("a\nb😀");
    expect(squeeze("a$$$$b", "$$")).toBe("a$$b");
  });

  it("base64 keeps a leading U+FEFF, and long inputs don't overflow the stack", () => {
    expect(fromBase64(toBase64("\uFEFFa"))).toBe("\uFEFFa");
    expect(fromCharCodes(Array.from({ length: 200_000 }, () => 97)).length).toBe(200_000);
    expect(trimIndent("  a\n".repeat(200_000)).startsWith("a\na")).toBe(true);
  });
});

describe("numbers", () => {
  it("rounding leaves a number that already has the decimals", () => {
    expect([ceilTo(1.1, 2), ceilTo(0.07, 2), floorTo(4.35, 2), floorTo(0.29, 2)]).toEqual([
      1.1, 0.07, 4.35, 0.29,
    ]);
    expect([roundTo(1.005, 2), truncTo(-1.239, 2), ceilTo(1.101, 2), floorTo(1234, -2)]).toEqual([
      1.01, -1.23, 1.11, 1200,
    ]);
    expect([roundTo(1e-9, 2), roundTo(1.5e300, 2), roundTo(Infinity, 2)]).toEqual([
      0,
      1.5e300,
      Infinity,
    ]);
    expect([roundTo(1e307, 2), ceilTo(-1.5e308, 1)]).toEqual([1e307, -1.5e308]);
    // 17 digits are more than the shifted number can hold.
    expect(ceilTo(1234567890123.4567, 4)).toBe(1234567890123.4567);
    expect(floorTo(98765432109876.54, 3)).toBe(98765432109876.54);
  });

  it("isOdd() is false for what isn't an integer", () => {
    expect([3, -3, 2, 2.5, NaN, Infinity].map(isOdd)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it("toDuration() of a negative time, and at a unit's edge", () => {
    expect([-90_000, -500, 90_000, 59_999, 3_599_999, 5_400_000].map(toDuration)).toEqual([
      "-1m 30s",
      "-500ms",
      "1m 30s",
      "1m 0s",
      "59m 59s",
      "1h 30m",
    ]);
  });

  it("toCompact() and toFileSize() move to the next unit when rounding reaches it", () => {
    expect([999, 1000, 999_949, 999_999, -999_999, 1e15].map(toCompact)).toEqual([
      "999",
      "1.0K",
      "999.9K",
      "1.0M",
      "-1.0M",
      "1000.0T",
    ]);
    expect([NaN, Infinity, -Infinity].map(toCompact)).toEqual(["NaN", "Infinity", "-Infinity"]);
    expect([toFileSize(1023), toFileSize(1_048_575), toFileSize(1_572_864)]).toEqual([
      "1023 B",
      "1 MB",
      "1.5 MB",
    ]);
  });

  it("toWords() reaches the largest safe integer", () => {
    expect(toWords(1.5e15)).toBe("one quadrillion, five hundred trillion");
    expect(toWords(Number.MAX_SAFE_INTEGER)).toMatch(/^nine quadrillion, seven trillion, /);
    expect(() => toWords(1e16)).toThrow(RangeError);
  });

  it("integer functions are exact near 2 ** 53, and end for Infinity and NaN", () => {
    expect(isqrt(94906265 ** 2 - 1)).toBe(94906264);
    expect([isPerfectSquare(94906265 ** 2 - 1), isPerfectSquare(94906265 ** 2)]).toEqual([
      false,
      true,
    ]);
    expect([isPerfectSquare(2.25), isPerfectSquare(Infinity)]).toEqual([false, false]);
    expect(lcm(94906267, 94906267)).toBe(94906267);
    expect([factorial(5), factorial(171), fibonacci(10), fibonacci(1477)]).toEqual([
      120,
      Infinity,
      55,
      Infinity,
    ]);
    for (const f of [factorial, fibonacci, divisors]) {
      expect(() => f(Infinity)).toThrow(RangeError);
      expect(() => f(NaN)).toThrow(RangeError);
    }
  });

  it("saturating arithmetic holds at both ends", () => {
    expect(saturatingAdd(Number.MIN_SAFE_INTEGER, -10)).toBe(Number.MIN_SAFE_INTEGER);
    expect(saturatingSub(Number.MAX_SAFE_INTEGER, -10)).toBe(Number.MAX_SAFE_INTEGER);
    expect([saturatingAdd(250, 10, 255), saturatingSub(5, 10, 0)]).toEqual([255, 0]);
  });
});

describe("ranges", () => {
  const by = (start: number, end: number, stride: number, inclusive = true) => ({
    start,
    end,
    stride,
    inclusive,
  });

  it("size, contains, last and reversed agree with toArray", () => {
    for (const start of [0, 0.1, 100.1, -1])
      for (const span of [0, 0.3, 0.6, 1, 2.5, 7])
        for (const stride of [0.1, 0.25, 0.3, 1, 2, -0.1, -1])
          for (const inclusive of [true, false]) {
            const r = by(start, start + Math.sign(stride) * span, stride, inclusive);
            const items = range.toArray(r);
            const label = JSON.stringify(r);
            expect(range.size(r), label).toBe(items.length);
            expect(range.last(r), label).toBe(items[items.length - 1]);
            expect(
              items.every((n) => range.contains(r, n)),
              label
            ).toBe(true);
            expect(range.toArray(range.reversed(r)).length, label).toBe(items.length);
            expect(new Set(items).size, label).toBe(items.length);
          }
  });

  it("a fractional step reaches the end, and doesn't pass it", () => {
    const tenths = range.toArray(by(0, 0.6, 0.1));
    expect(tenths.length).toBe(7);
    expect(tenths[6]).toBe(0.6);
    expect(range.toArray(by(0, 1, 0.1, false)).length).toBe(10);
    expect(range.toArray(by(1e15, 1e15 + 2.75, 1)).length).toBe(3);
    // The rounding error grows with the distance from zero, not with the length.
    for (const start of [1_700_000_000, -1_700_000_000, 1_700_000_000_000]) {
      const end = start + 0.13;
      const items = range.toArray(by(start, end, 0.01, false));
      expect(items.length).toBeGreaterThan(9);
      expect(items.filter((n) => n >= end)).toEqual([]);
      expect(range.contains(by(start, end, 0.01, false), end)).toBe(false);
    }
    expect(range.contains(by(0, 1, 0.1), 0.5)).toBe(true);
    expect(range.contains(by(0, 1, 0.1), 0.55)).toBe(false);
  });

  it("bounds and strides that aren't finite", () => {
    expect(range.size(by(1, Infinity, 1))).toBe(Infinity);
    expect(range.first(by(1, Infinity, 1))).toBe(1);
    expect(range.toArray(by(0, 5, Infinity))).toEqual([0]);
    // Up here n - 1 is n, and many elements round to the end.
    expect([2 ** 54, 1e300].map((end) => range.size(by(0, end, 1, false)))).toEqual([
      2 ** 54,
      1e300,
    ]);
    expect(range.contains(by(0, 1e300, 1, false), 5)).toBe(true);
    expect(range.size(by(1e16, 1e16 + 2, 1e-8, false))).toBeGreaterThan(9e7);
    expect(range.toArray(by(0, 5, Infinity, false))).toEqual([0]);
    expect([by(0, 5, 0), by(0, 5, NaN), by(NaN, 5, 1)].map(range.size)).toEqual([0, 0, 0]);
    expect(range.toArray(by(2 ** 53, 2 ** 53 + 2, 1)).length).toBe(3);
  });
});

describe("objects", () => {
  const hostile = () => JSON.parse('{"__proto__": {"admin": true}}') as Record<string, unknown>;

  it('"__proto__" is a key like any other', () => {
    expect(Object.keys(pick({} as Record<string, unknown>, ["__proto__"]))).toEqual([]);
    const results: object[] = [
      deepMerge({}, hostile()),
      defaults({}, hostile()),
      pick(hostile(), ["__proto__"]),
      setPath({}, "__proto__.admin", true),
      mapToObject(new Map([["__proto__", { admin: true }]])),
    ];
    for (const r of results) {
      expect(Object.getPrototypeOf(r)).toBe(Object.prototype);
      expect(Object.keys(r)).toEqual(["__proto__"]);
      expect((r as { admin?: boolean }).admin).toBeUndefined();
    }
    expect(({} as { admin?: boolean }).admin).toBeUndefined();
  });

  it("inherited names count as missing", () => {
    expect(defaults({} as Record<string, unknown>, { toString: 1 })).toEqual({ toString: 1 });
    expect(diff({}, { constructor: 1 })).toEqual({ constructor: { from: undefined, to: 1 } });
  });

  it("deepEqual: prototype-less records, errors and URLs", () => {
    expect(
      deepEqual(
        mapValues({ a: 1 }, (x) => x),
        { a: 1 }
      )
    ).toBe(true);
    expect(deepEqual(Object.create(null), [])).toBe(false);
    expect(deepEqual(new Error("a"), new Error("a"))).toBe(true);
    expect(deepEqual(new Error("a"), new Error("b"))).toBe(false);
    expect(deepEqual(new URL("https://a.example"), new URL("https://b.example"))).toBe(false);
  });

  it("deepFreeze goes below an object that is already frozen, and skips typed arrays", () => {
    const inner = { n: 1 };
    const value = deepFreeze({ frozen: Object.freeze({ inner }), bytes: new Uint8Array(1) });
    expect(Object.isFrozen(value.frozen.inner)).toBe(true);
    const loop: { self?: unknown } = {};
    loop.self = loop;
    expect(Object.isFrozen(deepFreeze(loop))).toBe(true);
  });

  it("size and isEmpty count the entries of a Map and a Set", () => {
    expect([ObjectExt.size(new Map([[1, 2]])), ObjectExt.isEmpty(new Set([1]))]).toEqual([
      1,
      false,
    ]);
    expect([ObjectExt.isEmpty({}), ObjectExt.isNotEmpty({ a: 1 })]).toEqual([true, true]);
  });
});

describe("arrays", () => {
  const xs = [1, 2, 3];

  it("a negative count takes or drops nothing", () => {
    expect(dropRight([1, 2], NaN)).toEqual([1, 2]);
    expect([take(xs, -1), drop(xs, -1), dropRight(xs, -1), dropRight(xs, 1)]).toEqual([
      [],
      xs,
      xs,
      [1, 2],
    ]);
    expect(splitAt(xs, -1)).toEqual([[], xs]);
  });

  it("transpose keeps an undefined cell, and takes 200,000 rows", () => {
    expect(transpose([[1, undefined], [2, 3], [4]])).toEqual([
      [1, 2, 4],
      [undefined, 3],
    ]);
    const rows = Array.from({ length: 200_000 }, () => [0]);
    expect(transpose(rows)[0].length).toBe(200_000);
    expect(intercalate([[1], rows.map(() => 2)], [0]).length).toBe(200_002);
  });
});

describe("dates", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it.each([
    ["America/Sao_Paulo", new Date(2018, 10, 3), 4],
    ["Asia/Beirut", new Date(2024, 2, 30), 4],
    ["America/New_York", new Date(2024, 2, 9), 4],
  ])("eachDay returns every day across a clock change in %s", (tz, day, count) => {
    process.env.TZ = tz;
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    const days = eachDay(start, addDays(start, count - 1));
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
    expect(new Set(days.map((d) => formatDate(d))).size).toBe(count);
    expect(days.length).toBe(count);
  });

  it("the start and end of a period in the years 0 to 99", () => {
    const d = new Date(2000, 1, 10);
    d.setFullYear(96);
    expect([startOfMonth(d), endOfMonth(d), startOfYear(d), endOfYear(d)].map(formatDate)).toEqual([
      "0096-02-01",
      "0096-02-29",
      "0096-01-01",
      "0096-12-31",
    ]);
    expect(formatTime(startOfMonth(d))).toBe("00:00:00");
    expect(endOfMonth(d).getMilliseconds()).toBe(999);
    expect(daysInMonth(d)).toBe(29);
  });

  it("formatRelative has singular units", () => {
    const now = new Date(2024, 0, 10);
    const ago = (ms: number) => formatRelative(new Date(now.getTime() - ms), now);
    expect([3_600_000, 7_200_000, 86_400_000, -60_000].map(ago)).toEqual([
      "1 hour ago",
      "2 hours ago",
      "1 day ago",
      "1 minute from now",
    ]);
  });

  it("an invalid date is reported as one", () => {
    const bad = new Date(NaN);
    const formatters = [formatRelative, formatISO, formatDate, formatTime, formatDateTime];
    expect(formatters.map((f) => f(bad))).toEqual(Array(5).fill("Invalid Date"));
    expect([isWeekday(bad), isWeekend(bad)]).toEqual([false, false]);
  });
});

describe("promises and functions", () => {
  it("Infinity and times past setTimeout's limit don't fire at once", async () => {
    const slow = () => new Promise<string>((r) => setTimeout(() => r("done"), 20));
    await expect(timeout(slow(), Infinity)).resolves.toBe("done");
    await expect(timeout(slow(), 2 ** 31)).resolves.toBe("done");
    await expect(timeoutOr(slow(), Infinity, "late")).resolves.toBe("done");
    await expect(timeout(slow(), 1)).rejects.toThrow("timed out after 1ms");
  });

  it("mapConcurrent rejects a concurrency below 1, and stops at the first error", async () => {
    const id = async (x: number) => x;
    for (const n of [0, -1, NaN]) {
      await expect(mapConcurrent([1], id, n)).rejects.toThrow(RangeError);
    }
    const started: number[] = [];
    const run = mapConcurrent(
      [1, 2, 3, 4],
      async (x) => {
        started.push(x);
        await null;
        if (x === 1) throw new Error("stop");
      },
      1
    );
    await expect(run).rejects.toThrow("stop");
    await new Promise((r) => setTimeout(r, 5));
    expect(started).toEqual([1]);
  });

  it("lazy and memo share a pending call and try again after a rejection", async () => {
    let calls = 0;
    const flaky = async () => {
      if (++calls === 1) throw new Error("first");
      return calls;
    };
    const get = lazy(flaky);
    await Promise.all([expect(get()).rejects.toThrow("first"), expect(get()).rejects.toThrow()]);
    expect([await get(), await get(), calls]).toEqual([2, 2, 2]);

    calls = 0;
    const byKey = memo((_: string) => flaky());
    await expect(byKey("a")).rejects.toThrow("first");
    expect([await byKey("a"), await byKey("a"), await byKey("b")]).toEqual([2, 2, 3]);
  });

  it("retry keeps what was thrown, and rejects a negative count", async () => {
    const thrown = { code: 7 };
    await expect(retry(() => Promise.reject(thrown), { retries: 1 })).rejects.toMatchObject({
      cause: thrown,
    });
    await expect(retry(async () => 1, { retries: -1 })).rejects.toThrow(RangeError);
  });

  it("once() calls again after a call that threw", () => {
    let calls = 0;
    const f = once(() => {
      if (++calls === 1) throw new Error("first");
      return calls;
    });
    expect(f).toThrow("first");
    expect([f(), f()]).toEqual([2, 2]);
  });

  it("once() doesn't call again from inside the call", () => {
    let calls = 0;
    const init: () => number | undefined = once(() => {
      calls++;
      expect(init()).toBeUndefined();
      return 7;
    });
    expect([init(), init(), calls]).toEqual([7, 7, 1]);
  });
});

describe("sets and errors", () => {
  it("powerSet refuses a set whose subsets don't fit", () => {
    expect(powerSet(new Set([1, 2, 3])).size).toBe(8);
    expect(() => powerSet(new Set(Array.from({ length: 32 }, (_, i) => i)))).toThrow(RangeError);
  });

  it("MatchError describes a value that can't be printed", () => {
    const value = Object.assign(Object.create(null) as object, { n: 1n });
    expect(new MatchError(value).message).toContain("[object Object]");
    const named = { n: 1n, toString: () => "Order 7" };
    expect(new MatchError(named).message).toContain("Order 7");
  });
});

describe("types of the array methods, under plain tsc", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.join(here, "__array_method_types.ts");
  const check = (code: string): string[] => {
    const program = plainProgram(
      new Map([[file, `import "../src/extensions/global-augmentations";\n${code}`]]),
      {
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        types: [],
      }
    );
    const sf = program.getSourceFile(file)!;
    return [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)].map(
      (d) => `TS${d.code} ${sf.text.slice(0, d.start).split("\n").length - 1}`
    );
  };

  it("accepts readonly arrays, pairs and unions of keys", () => {
    expect(
      check(`declare const ns: readonly number[];
const h: number | undefined = ns.head();
const avg: number = ns.average() + [1, 2].average();
declare const pairs: (readonly [number, string])[];
const u: [number[], string[]] = pairs.unzip();
declare const keys: ("a" | "b")[];
const b: number = keys.zipObject([1, 2]).b;
const mutable: readonly string[] = ["a"].take(1);
const flat: number[] = [[1], [2]].intercalate([0]);
const rows: number[][] = [[1], [2]].transpose();
declare const nested: readonly (readonly string[])[];
const strings: string[] = nested.flatten();
const mixed: number[] = [1, [2, 3]].flatten();`)
    ).toEqual([]);
  });

  it("arrays stay assignable to arrays of a wider element", () => {
    expect(
      check(`const m = "a-b".match(/(a)-(b)?/)!;
const c1: readonly unknown[] = m;
const c2: readonly (string | undefined)[] = m;
interface NonEmpty<A> extends ReadonlyArray<A> { readonly 0: A }
declare const ne: NonEmpty<{ a: 1; b: 2 }>;
const c3: readonly unknown[] = ne;
const c4: readonly { a: 1 }[] = ne;
class Names extends Array<string> {}
const c5: readonly unknown[] = new Names();
function widen<A extends B, B>(x: NonEmpty<A>): readonly B[] { return x; }
function tag(s: readonly unknown[], ...v: unknown[]): void {}
tag\`x\`;
const c6: readonly unknown[] = [1, "a"] as const;
declare const rows: NonEmpty<string[]>;
const c7: readonly (readonly string[])[] = rows;
declare const pairs: NonEmpty<[string, number]>;
const c8: readonly (readonly [string, unknown])[] = pairs;`)
    ).toEqual([]);
  });

  it("average, median and product are for numbers", () => {
    expect(check(`["a"].average();\n["a"].median();\n["a"].product();`)).toEqual([
      "TS2684 1",
      "TS2684 2",
      "TS2684 3",
    ]);
  });
});
