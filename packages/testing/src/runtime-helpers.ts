/**
 * Runtime helpers referenced by the code the @typesugar/testing macros emit.
 *
 * The macros build small AST calls to these functions (imported into the
 * user's file via `ctx.ensureImport(..., "@typesugar/testing")`) instead of
 * splicing large blocks of generated code. Keeping the logic here means it is
 * ordinary, type-checked, unit-tested TypeScript, and the macro output only
 * carries the compile-time data (source text, display columns, type shapes).
 *
 * The `__`-prefixed exports are implementation details of the macro output;
 * `createMockObject` is also usable directly.
 */

import { createMockFn, type MockOf } from "./mock-fn.js";

// ============================================================================
// assert() — power-assertion failure diagram
// ============================================================================

/** Values longer than this are cut, so one large array can't bury the diagram. */
const MAX_VALUE_LENGTH = 200;

/**
 * Text of a recorded value: JSON where JSON can say it, `util.inspect`-like
 * where it can't (NaN, Map, Set, Error, class instances, cycles).
 */
export function formatValue(value: unknown, maxLength = MAX_VALUE_LENGTH): string {
  let out = "";
  const ancestors: unknown[] = [];
  const full = () => out.length > maxLength;

  const list = (open: string, items: Iterable<unknown>, write: (item: unknown) => void) => {
    out += open;
    let first = true;
    for (const item of items) {
      if (full()) break;
      if (!first) out += ",";
      first = false;
      write(item);
    }
    out += open.endsWith("[") ? "]" : "}";
  };

  const write = (v: unknown): void => {
    if (typeof v === "string") {
      out += JSON.stringify(v.length > maxLength ? v.slice(0, maxLength + 1) : v);
    } else if (typeof v === "function") {
      out += `[Function${v.name ? " " + v.name : ""}]`;
    } else if (typeof v === "bigint") {
      out += `${v}n`;
    } else if (typeof v !== "object" || v === null) {
      out += Object.is(v, -0) ? "-0" : String(v);
    } else if (ancestors.includes(v)) {
      out += "[Circular]";
    } else {
      ancestors.push(v);
      writeObject(v);
      ancestors.pop();
    }
  };

  const writeObject = (v: object, useToJSON = true): void => {
    if (v instanceof Error) {
      out += `[${v.name}: ${v.message.split("\n").join("\\n")}]`;
      return;
    }
    if (v instanceof RegExp) {
      out += String(v);
      return;
    }
    if (v instanceof Map) {
      list(`Map(${v.size}) {`, v as Map<unknown, unknown>, (entry) => {
        const [key, item] = entry as [unknown, unknown];
        write(key);
        out += " => ";
        write(item);
      });
      return;
    }
    if (v instanceof Set) {
      list(`Set(${v.size}) {`, v, write);
      return;
    }
    if (v instanceof Date && Number.isNaN(v.getTime())) {
      out += "Invalid Date";
      return;
    }
    if (useToJSON && typeof (v as { toJSON?: unknown }).toJSON === "function") {
      // Once: the result may be `v` again, or a copy that still has toJSON.
      const json = (v as { toJSON(): unknown }).toJSON();
      if (typeof json === "object" && json !== null) writeObject(json, false);
      else write(json);
      return;
    }
    const className = (v.constructor as Function | undefined)?.name;
    if (Array.isArray(v)) {
      list("[", v, write);
      return;
    }
    if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
      list(`${className} [`, v as unknown as Iterable<unknown>, write);
      return;
    }
    list(className && className !== "Object" ? `${className} {` : "{", Object.keys(v), (key) => {
      out += JSON.stringify(key) + ":";
      write((v as Record<string, unknown>)[key as string]);
    });
  };

  try {
    write(value);
  } catch {
    // A getter, a Proxy trap or toJSON threw: the assertion failure matters more.
    return `[${typeof value}]`;
  }
  if (!full()) return out;
  const size = Array.isArray(value) || typeof value === "string" ? ` (length ${value.length})` : "";
  return out.slice(0, maxLength) + "…" + size;
}

function renderRow(values: Array<[number, string]>, pipes: number[]): string {
  const cells: Array<[number, string]> = values.concat(pipes.map((p) => [p, "|"]));
  cells.sort((a, b) => a[0] - b[0]);
  let s = "";
  let col = 0;
  for (const [pos, text] of cells) {
    if (pos < col) continue;
    if (col < pos) {
      s += " ".repeat(pos - col);
      col = pos;
    }
    s += text;
    col += text.length;
  }
  return s;
}

/** The rows under one source line: pipes, then values, shortest first. */
function renderValues(items: Array<[number, string]>): string {
  if (items.length === 0) return "";
  let remaining = items.slice().sort((a, b) => a[1].length - b[1].length || a[0] - b[0]);
  let rows =
    renderRow(
      [],
      remaining.map((x) => x[0])
    ) + "\n";
  while (remaining.length > 0) {
    const row: Array<[number, string]> = [];
    const next: Array<[number, string]> = [];
    let lastEnd = -Infinity;
    for (const item of remaining) {
      if (item[0] >= lastEnd + 1) {
        row.push(item);
        lastEnd = item[0] + item[1].length;
      } else {
        next.push(item);
      }
    }
    rows +=
      renderRow(
        row,
        next.map((x) => x[0])
      ) + "\n";
    remaining = next;
  }
  return rows;
}

/**
 * Throw the power-assert failure diagram.
 *
 * @param source - the asserted expression's source text
 * @param positions - offset in `source` where each recorded value is drawn
 * @param values - recorded sub-expression values, by index. A sparse array:
 *   an index that is absent was never evaluated (short-circuit), and is
 *   omitted from the diagram rather than evaluated a second time.
 * @param message - optional user message
 * @internal emitted by the `assert` macro
 */
export function __powerAssertFail(
  source: string,
  positions: readonly number[],
  values: readonly unknown[],
  message?: unknown
): never {
  const items: Array<[number, string]> = [];
  for (let i = 0; i < positions.length; i++) {
    if (!(i in values)) continue;
    items.push([positions[i], formatValue(values[i])]);
  }

  let diagram = "\n\nPower Assert Failed" + (message ? ": " + String(message) : "") + "\n\n";

  // Each source line is followed by the values that belong to it. Lines after
  // the first keep their relative indentation, not the file's.
  const lines = source.split("\n");
  const indents = lines.slice(1).filter((l) => l.trim() !== "");
  const dedent = Math.min(...indents.map((l) => l.length - l.trimStart().length));
  let offset = 0;
  lines.forEach((line, i) => {
    const prefix = i === 0 ? "  assert(" : "    ";
    const cut = i === 0 ? 0 : Math.min(dedent, line.length);
    // A tab as one space: the rows below pad with one space per character.
    const text = line.slice(cut).trimEnd().split("\t").join(" ");
    diagram += prefix + text + (i === lines.length - 1 ? ")" : "") + "\n";
    const here = items.filter(([pos]) => pos >= offset && pos <= offset + line.length);
    diagram += renderValues(
      here.map(([pos, value]) => [pos - offset - cut + prefix.length, value])
    );
    offset += line.length + 1;
  });

  const error = new Error(diagram);
  // The top frame should be the assertion, not this helper.
  (Error as { captureStackTrace?: (e: Error, below: Function) => void }).captureStackTrace?.(
    error,
    __powerAssertFail
  );
  throw error;
}

// ============================================================================
// assertType<T>() — shape check driven by compile-time type info
// ============================================================================

/** The `typeof` results / checks a type can be validated against at runtime. */
export type __TypeCheck = "string" | "number" | "boolean" | "bigint" | "symbol" | "array";

/** A runtime-checkable description of a type, computed by the `assertType` macro. */
export type __TypeSpec =
  /** any / unknown / something not checkable at runtime — always passes */
  | { kind: "any" }
  /** primitives and unions of primitives / literals */
  | {
      kind: "primitive";
      checks: readonly __TypeCheck[];
      literals: readonly (string | number | boolean | null | undefined)[];
    }
  /** arrays and tuples */
  | { kind: "array" }
  /** object types: field-level checks */
  | { kind: "object"; fields: readonly __FieldSpec[] };

export interface __FieldSpec {
  name: string;
  /** display text of the field's type */
  type: string;
  optional: boolean;
  /** primitive checks the field must satisfy (empty: unchecked) */
  checks: readonly __TypeCheck[];
  /** literal values the field may take (empty: unchecked) */
  literals: readonly (string | number | boolean | null | undefined)[];
}

function describe(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

function passes(
  v: unknown,
  checks: readonly __TypeCheck[],
  literals: readonly (string | number | boolean | null | undefined)[]
): boolean {
  if (checks.length === 0 && literals.length === 0) return true;
  for (const lit of literals) if (v === lit) return true;
  for (const c of checks) {
    if (c === "array" ? Array.isArray(v) : typeof v === c) return true;
  }
  return false;
}

function expectedText(
  checks: readonly __TypeCheck[],
  literals: readonly (string | number | boolean | null | undefined)[]
): string {
  return [
    ...checks,
    ...literals.map((l) => (l === undefined ? "undefined" : JSON.stringify(l))),
  ].join(" | ");
}

/**
 * Validate `value` against a compile-time type description and throw a
 * field-level diagnostic on mismatch.
 *
 * @internal emitted by the `assertType` macro
 */
export function __assertTypeCheck(
  value: unknown,
  typeName: string,
  spec: __TypeSpec,
  message?: unknown
): void {
  const prefix =
    `Type assertion failed for '${typeName}'` +
    (message !== undefined ? ": " + String(message) : "");

  switch (spec.kind) {
    case "any":
      return;
    case "primitive":
      if (!passes(value, spec.checks, spec.literals)) {
        throw new Error(
          `${prefix}: expected ${expectedText(spec.checks, spec.literals)}, got ${
            typeof value === "string" ? JSON.stringify(value) : describe(value)
          }`
        );
      }
      return;
    case "array":
      if (!Array.isArray(value)) {
        throw new Error(`${prefix}: expected array, got ${describe(value)}`);
      }
      return;
    case "object": {
      if (typeof value !== "object" || value === null) {
        throw new Error(`${prefix}: expected object, got ${describe(value)}`);
      }
      const errors: string[] = [];
      for (const field of spec.fields) {
        const actual = (value as Record<string, unknown>)[field.name];
        if (actual === undefined) {
          if (!field.optional) {
            errors.push(`Field '${field.name}': missing (required, expected ${field.type})`);
          }
          continue;
        }
        if (!passes(actual, field.checks, field.literals)) {
          errors.push(
            `Field '${field.name}': expected ${expectedText(field.checks, field.literals)}, got ${
              typeof actual === "string" && field.literals.length > 0
                ? JSON.stringify(actual)
                : describe(actual)
            }`
          );
        }
      }
      if (errors.length > 0) {
        throw new Error(prefix + "\n  - " + errors.join("\n  - "));
      }
      return;
    }
  }
}

// ============================================================================
// @derive(Arbitrary) — seeded PRNG
// ============================================================================

/**
 * Seeded random numbers in [0, 1) (mulberry32). Its output mixes every bit of
 * the seed, so the consecutive seeds `forAll` passes give unrelated values.
 *
 * @internal emitted by the `Arbitrary` derive
 */
export function __seededRandom(seed: number): () => number {
  // The fraction counts too, so `Math.random()` works as a seed.
  let state = (Math.floor(seed) ^ Math.floor((seed % 1) * 4294967296)) | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Random = () => number;

/** Integer in [0, n). */
const below = (rng: Random, n: number) => Math.floor(rng() * n);

const MAX_ITEMS = 5;

/**
 * Generators for the parts of a type. `more` is false where a recursive type
 * has to end. A part made by a callback is typed `any`: the derive has checked
 * it against the type, which the emitted code may not be able to name.
 *
 * @internal emitted by the `Arbitrary` derive
 */
export const __arbitrary = {
  string: (rng: Random): string =>
    String.fromCharCode(...Array.from({ length: below(rng, 20) + 1 }, () => below(rng, 26) + 97)),
  number: (rng: Random): number => rng() * 200 - 100,
  boolean: (rng: Random): boolean => rng() < 0.5,
  bigint: (rng: Random): bigint => BigInt(below(rng, 201) - 100),
  /** Whole milliseconds from 1970 to 2100. */
  date: (rng: Random): Date => new Date(below(rng, 4102444800000)),
  /** One of the first `limit` choices. */
  oneOf: (rng: Random, choices: readonly (() => unknown)[], limit = choices.length): any =>
    choices[below(rng, limit)](),
  array: (rng: Random, item: () => unknown, more = true): any[] =>
    more ? Array.from({ length: below(rng, MAX_ITEMS + 1) }, item) : [],
  set: (_rng: Random, items: any[]): Set<any> => new Set(items),
  map: (_rng: Random, entries: any[]): Map<any, any> => new Map(entries),
  /** The first few of a tuple's optional elements, and after all of them the rest. */
  prefix: (
    rng: Random,
    items: readonly (() => unknown)[],
    rest: () => unknown[],
    more = true
  ): any[] => {
    const count = more ? below(rng, items.length + 1) : 0;
    const taken = items.slice(0, count).map((item) => item());
    return more && count === items.length ? [...taken, ...rest()] : taken;
  },
  /** An optional property: `{}`, or the object that holds it. */
  optional: (rng: Random, part: () => object, more = true): any =>
    more && rng() < 0.5 ? part() : {},
  /** Index signature members, none of them named in `except`. */
  record: (
    rng: Random,
    key: "string" | "digit",
    except: readonly string[],
    value: () => unknown,
    more = true
  ): any =>
    Object.fromEntries(
      __arbitrary
        .array(
          rng,
          () => [key === "string" ? __arbitrary.string(rng) : below(rng, 100), value()],
          more
        )
        .filter(([name]) => !except.includes(String(name)))
    ),
};

// ============================================================================
// mock<T>() / @mock — mock objects
// ============================================================================

/**
 * Build a mock object with one tracked {@link createMockFn} per method name,
 * plus `_calls` (per-method argument lists) and `_reset()`.
 *
 * This is what `mock<T>()` and `@mock` expand to (the macro supplies the
 * method names from the type), and it can be called directly without the
 * transformer.
 *
 * @example
 * ```typescript
 * const svc = createMockObject<UserService>(["getUser", "createUser"]);
 * svc.getUser.mockReturnValue(user);
 *
 * // function defaults become the persistent implementation
 * const repo = createMockObject<Repo>(["get"], { get: async (id) => ({ id }) });
 * ```
 */
export function createMockObject<T>(
  methodNames: readonly string[],
  defaults?: Partial<T>
): MockOf<T> {
  const defs = (defaults ?? {}) as Record<string, unknown>;
  // Reads through the prototype, so a class instance's methods count, but not
  // what every object inherits (`toString`).
  const defaultFor = (name: string): unknown =>
    defs[name] === (Object.prototype as unknown as Record<string, unknown>)[name]
      ? undefined
      : defs[name];
  const calls: Record<string, unknown[][]> = {};
  const mockObj: Record<string, unknown> = { _calls: calls };
  const resets: (() => void)[] = [];

  for (const name of methodNames) {
    const inner = createMockFn<(...args: any[]) => any>();
    const own: unknown[][] = [];
    calls[name] = own;

    const tracked = function (this: unknown, ...args: any[]) {
      own.push(args);
      return inner.apply(this, args);
    } as any;
    // Forward the MockFn API; chainable methods return the tracked function.
    for (const key of Object.keys(inner)) {
      const member = (inner as any)[key];
      if (typeof member === "function") {
        tracked[key] = (...a: any[]) => {
          const r = member(...a);
          return r === inner ? tracked : r;
        };
      }
    }
    Object.defineProperty(tracked, "calls", {
      get: () => inner.calls,
      enumerable: true,
    });
    // A function default is the mock's persistent implementation, exactly as if
    // `mockImplementation(fn)` had been called: `mockReset()` clears it.
    const def = defaultFor(name);
    if (typeof def === "function") inner.mockImplementation(def as (...args: any[]) => any);
    mockObj[name] = tracked;
    resets.push(() => tracked.mockReset());
  }

  // Everything else in the defaults (plain values, or keys that are not methods)
  // is copied onto the mock as a plain property.
  for (const key of Object.keys(defs)) {
    if (key === "_calls" || key === "_reset") continue;
    if (methodNames.includes(key) && typeof defs[key] === "function") continue;
    mockObj[key] = defs[key];
  }

  mockObj._reset = () => {
    for (const name of methodNames) calls[name].length = 0;
    for (const reset of resets) reset();
    // A default or the test may have replaced a method, perhaps with another mock.
    for (const name of methodNames) {
      const current = mockObj[name] as { mockReset?: unknown } | null | undefined;
      if (typeof current?.mockReset === "function") current.mockReset();
    }
  };

  return mockObj as unknown as MockOf<T>;
}
