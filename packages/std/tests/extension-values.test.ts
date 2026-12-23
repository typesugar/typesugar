/** What the string and object extension functions return, called directly. */
import { describe, it, expect } from "vitest";
import {
  camelCase,
  constantCase,
  kebabCase,
  pascalCase,
  snakeCase,
  words,
} from "../src/extensions/string.js";
import { deepMerge, setPath } from "../src/extensions/object.js";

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
