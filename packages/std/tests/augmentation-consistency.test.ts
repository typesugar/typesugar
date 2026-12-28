/**
 * The methods that `@typesugar/std/globals` declares are functions of std.
 *
 * Every method declared in src/globals.ts must be the function of that
 * name in the type's extension module, a member of the type's `*Ext` object,
 * and an export of the package under the same name. tsc accepts a declared
 * method whatever is imported, so one that can't be imported by its name
 * type-checks and throws when it is called.
 */

import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as std from "../src/index.js";
import * as arrays from "../src/extensions/array.js";
import * as booleans from "../src/extensions/boolean.js";
import * as dates from "../src/extensions/date.js";
import * as maps from "../src/extensions/map.js";
import * as numbers from "../src/extensions/number.js";
import * as promises from "../src/extensions/promise.js";
import * as ranges from "../src/extensions/range.js";
import * as strings from "../src/extensions/string.js";

const GLOBALS = path.resolve(__dirname, "../src/globals.ts");

/**
 * Parse globals.ts and extract method names per interface block.
 */
function parseAugmentedMethods(): Map<string, Set<string>> {
  const source = fs.readFileSync(GLOBALS, "utf-8");
  const result = new Map<string, Set<string>>();

  let currentInterface: string | null = null;
  let braceDepth = 0;
  let inDeclareGlobal = false;

  for (const line of source.split("\n")) {
    const trimmed = line.trim();

    if (trimmed === "declare global {") {
      inDeclareGlobal = true;
      continue;
    }
    if (!inDeclareGlobal) continue;

    const ifaceMatch = trimmed.match(/^interface\s+(\w+)(?:<[^>]+>)?\s*\{$/);
    if (ifaceMatch) {
      currentInterface = ifaceMatch[1];
      braceDepth = 1;
      result.set(currentInterface, new Set());
      continue;
    }

    if (currentInterface) {
      for (const ch of trimmed) {
        if (ch === "{") braceDepth++;
        if (ch === "}") braceDepth--;
      }

      const methodMatch = trimmed.match(/^(\w+)(?:<[^>]*>)?\s*\(/);
      if (methodMatch && !trimmed.startsWith("//")) {
        result.get(currentInterface)!.add(methodMatch[1]);
      }

      if (braceDepth === 0) {
        currentInterface = null;
      }
    }
  }

  return result;
}

type Functions = Record<string, unknown>;

const EXTENSIONS: Record<string, { module: Functions; ext: Functions }> = {
  Number: { module: numbers, ext: numbers.NumberExt },
  String: { module: strings, ext: strings.StringExt },
  ArrayExtensions: { module: arrays, ext: arrays.ArrayExt },
  Boolean: { module: booleans, ext: booleans.BooleanExt },
  Date: { module: dates, ext: dates.DateExt },
  Map: { module: maps, ext: maps.MapExt },
  Promise: { module: promises, ext: promises.PromiseExt },
};

/** Two types declare these, so the package exports one function that takes either. */
const SHARED = new Set(["last", "toInt"]);

describe("global augmentation consistency", () => {
  const augmented = parseAugmentedMethods();

  it("Range has every function of its module as a method, and the package exports each", () => {
    const methods = [...augmented.get("RangeExtensions")!].sort();
    expect(methods).toEqual(Object.keys(ranges).sort());
    const root = std as Functions;
    expect(methods.filter((m) => !SHARED.has(m) && root[m] !== (ranges as Functions)[m])).toEqual(
      []
    );
  });

  it("should parse augmentation declarations for all expected interfaces", () => {
    for (const iface of Object.keys(EXTENSIONS)) {
      expect(augmented.has(iface), `missing interface: ${iface}`).toBe(true);
      expect(augmented.get(iface)!.size, `${iface} has no methods`).toBeGreaterThan(0);
    }
  });

  for (const [iface, { module, ext }] of Object.entries(EXTENSIONS)) {
    const methods = [...augmented.get(iface)!];

    it(`every ${iface} method is a function of its module and of its *Ext object`, () => {
      expect(methods.filter((m) => typeof module[m] !== "function")).toEqual([]);
      expect(methods.filter((m) => ext[m] !== module[m])).toEqual([]);
    });

    it(`every ${iface} method is exported by the package under its own name`, () => {
      const root = std as Functions;
      const wrong = methods.filter((m) =>
        SHARED.has(m) ? typeof root[m] !== "function" : root[m] !== module[m]
      );
      expect(wrong).toEqual([]);
    });
  }

  it("the functions two types share take a value of either", () => {
    expect([std.toInt(true), std.toInt(false), std.toInt("42px"), std.toInt("ff", 16)]).toEqual([
      1, 0, 42, 255,
    ]);
    expect(std.toInt("x")).toBeUndefined();
    expect([std.last([1, 2]), std.last(std.to(1, 5))]).toEqual([2, 5]);
  });
});
