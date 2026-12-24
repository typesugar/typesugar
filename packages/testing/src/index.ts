/**
 * @typesugar/testing — Compile-time testing superpowers for TypeScript
 *
 * Import from "@typesugar/testing" to use these macros in your test files.
 * The transformer will expand them at compile time.
 *
 * @example
 * ```typescript
 * import {
 *   assert,
 *   staticAssert,
 *   assertSnapshot,
 *   typeAssert,
 *   assertType,
 *   typeInfo,
 *   forAll,
 *   type Equal,
 *   type Extends,
 * } from "@typesugar/testing";
 *
 * // Power assertions — sub-expression capture on failure
 * assert(users.length === activeIds.filter(id => id > 0).length);
 *
 * // Compile-time assertions — fail the BUILD, not the test
 * staticAssert(3 + 4 === 7, "basic math must work");
 *
 * // Snapshot testing with source capture
 * assertSnapshot(formatUser(testUser));
 *
 * // Type-level assertions
 * typeAssert<Equal<ReturnType<typeof parse>, AST>>();
 *
 * // Runtime type assertions with detailed field-level diagnostics
 * assertType<User>(data);  // Throws with field-by-field error details
 *
 * // Compile-time type reflection
 * const info = typeInfo<User>();  // { name: "User", fields: [...] }
 *
 * // Property-based testing with @derive(Arbitrary)
 * forAll(arbitraryUser, (user) => {
 *   expect(deserialize(serialize(user))).toEqual(user);
 * });
 * ```
 *
 * For parameterized tests, use testCases():
 * ```typescript
 * import { testCases } from "@typesugar/testing";
 *
 * function testIsBlank(input: string, expected: boolean) {
 *   expect(isBlank(input)).toBe(expected);
 * }
 * testCases(testIsBlank, [
 *   ["", true],
 *   ["hello", false],
 * ]);
 * ```
 *
 * For property-based testing, use @derive(Arbitrary):
 * ```typescript
 * import { derive } from "typesugar";
 *
 * /** @derive(Arbitrary) *\/
 * interface User {
 *   name: string;
 *   age: number;
 *   active: boolean;
 * }
 * // Generates: arbitraryUser(seed?) and arbitraryUserMany(count, seed?)
 * ```
 *
 * @packageDocumentation
 */

// Declare global `expect` for runtime fallback (provided by vitest/jest)
declare const expect: any;

// Re-export type utilities from canonical location
export {
  type Equal,
  type Extends,
  type Not,
  type And,
  type Or,
  type IsNever,
  type IsAny,
  type IsUnknown,
} from "@typesugar/type-system";

// ============================================================================
// Type-Aware Assertion Diagnostics
// ============================================================================

/**
 * Type information structure used for enhanced assertion diagnostics.
 * Populated at compile time via the `typeInfo<T>()` macro.
 */
export interface TypeInfo {
  name: string;
  kind:
    | "interface"
    | "class"
    | "type"
    | "enum"
    | "primitive"
    | "union"
    | "intersection"
    | "array"
    | "tuple"
    | "function";
  fields?: FieldInfo[];
  methods?: MethodInfo[];
  typeParameters?: string[];
}

export interface FieldInfo {
  name: string;
  type: string;
  optional: boolean;
  readonly: boolean;
}

export interface MethodInfo {
  name: string;
  parameters: ParameterInfo[];
  returnType: string;
  isAsync: boolean;
  isStatic: boolean;
}

export interface ParameterInfo {
  name: string;
  type: string;
  optional: boolean;
}

/**
 * Get compile-time type information for a type.
 *
 * This macro extracts structural type information at compile time,
 * enabling runtime validation with detailed field-level diagnostics.
 *
 * @example
 * ```typescript
 * interface User {
 *   id: number;
 *   name: string;
 *   email?: string;
 * }
 *
 * const info = typeInfo<User>();
 * // { name: "User", kind: "interface", fields: [
 * //   { name: "id", type: "number", optional: false, readonly: false },
 * //   { name: "name", type: "string", optional: false, readonly: false },
 * //   { name: "email", type: "string", optional: true, readonly: false }
 * // ]}
 * ```
 */
export function typeInfo<T>(): TypeInfo {
  // Placeholder — transformer replaces with actual type info
  throw new Error(
    "typeInfo() was called at runtime. " +
      "This indicates the typesugar transformer is not configured correctly."
  );
}

// ============================================================================
// Power Assertions
// ============================================================================

/**
 * Assert with sub-expression capture.
 *
 * On failure, prints a diagram showing the value of every sub-expression
 * in the assertion, similar to Rust's assert_eq!, Elixir's assert, and
 * Swift's #expect.
 *
 * @param condition - The boolean expression to assert
 * @param message - Optional failure message
 *
 * @example
 * ```typescript
 * assert(users.length === filtered.length);
 * // On failure:
 * //   Power Assert Failed
 * //
 * //   assert(users.length === filtered.length)
 * //          |     |      |   |        |
 * //          |     3      |   |        2
 * //          |            |   [{...},{...}]
 * //          |          false
 * //          [{...},{...},{...}]
 * ```
 */
export function assert(condition: boolean, message?: string): void {
  // Runtime fallback — the transformer replaces this with instrumented code
  if (!condition) {
    throw new Error(
      message ?? "Power assertion failed (run with typesugar transformer for detailed output)"
    );
  }
}

// ============================================================================
// Compile-Time Assertions
// ============================================================================

/**
 * Assert a condition at compile time.
 *
 * If the condition evaluates to false during compilation, the BUILD fails
 * with a clear error message. No runtime cost — expands to `void 0`.
 *
 * @param condition - A compile-time evaluable expression
 * @param message - Optional error message for build failure
 *
 * @example
 * ```typescript
 * staticAssert(3 + 4 === 7, "basic math");
 * staticAssert(SUPPORTED_LOCALES.length > 0, "must have locales");
 * ```
 */
export function staticAssert(_condition: boolean, _message?: string): void {
  // Placeholder — transformer evaluates at compile time
}

// ============================================================================
// Parameterized Tests
// ============================================================================

/**
 * Expand a single test function into multiple parameterized test cases, as a
 * decorator: a retired form (TS9232). Write `testCases(test, [[…], […]])`.
 *
 * Each element in the array becomes a separate `it()` test case with a
 * descriptive name showing the parameter values.
 *
 * @param cases - Array of test case objects whose keys match the function parameters
 *
 * @example
 * ```typescript
 * @testCases([
 *   { input: "", expected: true },
 *   { input: "hello", expected: false },
 *   { input: "  ", expected: true },
 * ])
 * function testIsBlank(input: string, expected: boolean) {
 *   expect(isBlank(input)).toBe(expected);
 * }
 * // Expands to:
 * // it('testIsBlank (case #1: input="", expected=true)', () => { ... })
 * // it('testIsBlank (case #2: input="hello", expected=false)', () => { ... })
 * // it('testIsBlank (case #3: input="  ", expected=true)', () => { ... })
 * ```
 */
export function testCases(
  _cases: Array<Record<string, unknown>>
): MethodDecorator & ClassDecorator & PropertyDecorator;
/**
 * Run `test` once per case, each as its own `it()` test.
 *
 * A case lists the function's arguments, so TypeScript checks every value
 * against its parameter. The transformer adds the parameters' names to each
 * test's title, and the `it` the file imports; without it, the titles have the
 * values only, and `it` must be a global.
 *
 * A test fails by throwing, or by returning `false` or a promise of it.
 *
 * @param test - The test function
 * @param cases - One list of arguments per test
 * @param context - @internal What the transformer adds
 *
 * @example
 * ```typescript
 * function testIsBlank(input: string, expected: boolean) {
 *   expect(isBlank(input)).toBe(expected);
 * }
 * testCases(testIsBlank, [
 *   ["", true],
 *   ["hello", false],
 * ]);
 * // testIsBlank (case #1: input="", expected=true)
 * // testIsBlank (case #2: input="hello", expected=false)
 * ```
 */
export function testCases<Args extends unknown[]>(
  test: (...args: Args) => unknown,
  cases: ReadonlyArray<NoInfer<Readonly<Args>>>,
  context?: TestCasesContext
): void;
export function testCases(...params: unknown[]): unknown {
  // The decorator's own call, which the transformer expands.
  if (params.length < 2 && typeof params[0] !== "function") return () => {};
  const [test, cases, context = {}] = params as [unknown, unknown, TestCasesContext?];
  if (typeof test !== "function") {
    throw new TypeError("testCases(): the first argument must be the test function.");
  }
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new TypeError(
      "testCases(): the second argument must list at least one case, or nothing is tested."
    );
  }
  // A parameter named `it` may be the function under test.
  const it = [context.it, (globalThis as TestCasesContext).it].find(
    (f) => typeof f === "function" && f !== test
  );
  if (!it) {
    throw new Error(
      "testCases() found no `it` to register its tests with. Turn on your test runner's globals " +
        "(`globals: true` in vitest), or import `it` in this file and run it through typesugar."
    );
  }
  // Not forEach, which skips the holes in the list.
  for (let i = 0; i < cases.length; i++) {
    const args: unknown = cases[i];
    if (!Array.isArray(args)) {
      throw new TypeError(`testCases(): case #${i + 1} must be a list of arguments.`);
    }
    const label = context.labels?.[i] ?? args.map((v) => formatValue(v)).join(", ");
    it(`${context.name ?? (test.name || "anonymous")} (case #${i + 1}: ${label})`, () => {
      const result: unknown = test(...args);
      return typeof (result as PromiseLike<unknown> | undefined)?.then === "function"
        ? (result as PromiseLike<unknown>).then(rejectAnswer)
        : rejectAnswer(result);
    });
  }
}

/** Fail a test whose result says that it did not pass, or did not run: nothing else reads it. */
function rejectAnswer(result: unknown): void {
  if (result === false) {
    throw new Error("testCases(): the test returned false. To fail with a reason, throw an error.");
  }
  // `function*` and `(a) => () => …`: the body that was meant to test never ran.
  const isGenerator = /Generator\]$/.test(Object.prototype.toString.call(result));
  if (isGenerator || typeof result === "function") {
    throw new TypeError(
      `testCases(): the test returned a ${isGenerator ? "generator" : "function"}, which nothing runs.`
    );
  }
}

/** What the transformer adds to a `testCases()` call. */
interface TestCasesContext {
  /** The `it` in scope at the call. */
  it?: (name: string, test: () => any) => unknown;
  /** The test function's name, as written. */
  name?: string;
  /** The arguments of each case that is written in the call, for its title. */
  labels?: ReadonlyArray<string | undefined>;
}

// ============================================================================
// Snapshot Testing
// ============================================================================

/**
 * Snapshot testing with compile-time source expression capture.
 *
 * The macro captures the source text of the expression at compile time,
 * so the snapshot label includes the project-relative file path and the
 * expression that produced the value (no line number, so edits above a
 * snapshot do not orphan it).
 *
 * @param value - The value to snapshot
 * @param name - Optional snapshot name
 *
 * @example
 * ```typescript
 * assertSnapshot(formatUser(testUser));
 * // Expands to: expect(formatUser(testUser)).toMatchSnapshot("src/file.test.ts — formatUser(testUser)")
 *
 * assertSnapshot(renderComponent(props), "dark mode");
 * // Expands to: expect(renderComponent(props)).toMatchSnapshot("src/file.test.ts — renderComponent(props) [dark mode]")
 * ```
 */
export function assertSnapshot<T>(value: T, name?: string): void {
  // Runtime fallback — works with vitest/jest but without source capture
  const label = name ?? "snapshot";
  (expect as any)(value).toMatchSnapshot(label);
}

// ============================================================================
// Type Assertions
// ============================================================================

/**
 * Assert a type relationship at compile time.
 *
 * The type argument must resolve to the literal type `true`.
 * If it resolves to `false`, the build fails with a clear error.
 *
 * Use with `Equal<A, B>` and `Extends<A, B>` type utilities.
 *
 * @example
 * ```typescript
 * typeAssert<Equal<1 + 1, 2>>();                    // passes
 * typeAssert<Extends<"hello", string>>();            // passes
 * typeAssert<Equal<ReturnType<typeof fn>, number>>(); // passes if fn returns number
 * ```
 */
export function typeAssert<_T extends true>(): void {
  // Type-level only — no runtime effect
}

// ============================================================================
// Runtime Type Assertions with Detailed Diagnostics
// ============================================================================

/**
 * Assert that a value matches a type at runtime with detailed diagnostics.
 *
 * Uses compile-time type information from `typeInfo<T>()` to validate
 * the value's structure. On failure, provides field-level diagnostics
 * showing exactly what's wrong.
 *
 * @param value - The value to validate
 * @param message - Optional custom error message prefix
 *
 * @example
 * ```typescript
 * interface User {
 *   id: number;
 *   name: string;
 *   email?: string;
 * }
 *
 * // Passes silently if value matches User
 * assertType<User>({ id: 1, name: "Alice" });
 *
 * // Fails with detailed diagnostics:
 * // "Type assertion failed for 'User':
 * //   - Field 'id': expected number, got string
 * //   - Field 'name': missing (required)"
 * assertType<User>({ id: "not-a-number" });
 * ```
 */
export function assertType<T>(value: unknown, message?: string): asserts value is T {
  // Runtime fallback — transformer replaces with instrumented code
  // This basic implementation validates primitive types only
  if (typeof value !== "object" || value === null) {
    const msg = message
      ? `${message}: expected object, got ${value === null ? "null" : typeof value}`
      : `Type assertion failed: expected object, got ${value === null ? "null" : typeof value}`;
    throw new Error(msg);
  }
  // Note: Full field-level validation requires the transformer.
  // This fallback only checks that the value is a non-null object.
}

// ============================================================================
// Property-Based Testing
// ============================================================================

/**
 * Check that a property holds for many generated values.
 *
 * The property fails by throwing, by returning `false`, or by returning a
 * promise that rejects or resolves to `false`. Async properties run one after
 * another, and `forAll` then returns a promise: await it, or the test ends
 * before the property has run. A count of 0 runs nothing and returns nothing.
 *
 * @param generator - Makes a value from a seed, such as the function
 *   `@derive(Arbitrary)` generates. It is called with 0, 1, 2, …
 * @param countOrProperty - The number of values (100 if left out), or the property
 * @param property - The property, when a count is given
 *
 * @example
 * ```typescript
 * forAll(arbitraryUser, (user) => {
 *   expect(deserialize(serialize(user))).toEqual(user);
 * });
 *
 * // 500 values, and a property that returns a boolean
 * forAll(arbitraryUser, 500, (user) => isValid(normalize(user)));
 *
 * // An async property
 * await forAll(arbitraryUser, async (user) => {
 *   expect(await load(await save(user))).toEqual(user);
 * });
 * ```
 */
export function forAll<T, R = unknown>(
  generator: (seed: number) => T,
  property: (value: T) => R
): ForAllResult<R>;
export function forAll<T, R = unknown>(
  generator: (seed: number) => T,
  count: number,
  property: (value: T) => R
): ForAllResult<R>;
export function forAll<T, R = unknown>(
  generator: (seed: number) => T,
  countOrProperty: number | ((value: T) => R),
  property?: (value: T) => R
): ForAllResult<R>;
export function forAll<T>(
  generator: (seed: number) => T,
  countOrProperty: number | ((value: T) => unknown),
  property?: (value: T) => unknown
): void | Promise<void> {
  const count = typeof countOrProperty === "number" ? countOrProperty : 100;
  const prop = typeof countOrProperty === "function" ? countOrProperty : property!;

  const failure = (i: number, value: T, reason: string) =>
    new Error(
      `Property failed after ${i + 1} tests.\n` +
        `Failing input: ${formatValue(value, Infinity)}\n` +
        `Error: ${reason}`
    );
  const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const checkResult = (i: number, value: T, result: unknown) => {
    if (result === false) throw failure(i, value, "the property returned false");
  };
  const call = (i: number, value: T): unknown => {
    try {
      return prop(value);
    } catch (e) {
      throw failure(i, value, reasonOf(e));
    }
  };

  const continueAsync = async (i: number, value: T, pending: unknown): Promise<void> => {
    for (;;) {
      let result: unknown;
      try {
        result = await pending;
      } catch (e) {
        throw failure(i, value, reasonOf(e));
      }
      checkResult(i, value, result);
      if (++i >= count) return;
      value = generator(i);
      pending = call(i, value);
    }
  };

  for (let i = 0; i < count; i++) {
    const value = generator(i);
    const result = call(i, value);
    if (typeof (result as PromiseLike<unknown> | undefined)?.then === "function") {
      return continueAsync(i, value, result);
    }
    checkResult(i, value, result);
  }
}

/** A promise when the property returns one; either when its type doesn't say. */
export type ForAllResult<R> = [R] extends [never]
  ? void
  : unknown extends R
    ? void | Promise<void>
    : R extends PromiseLike<unknown>
      ? Promise<void>
      : void;

// ============================================================================
// Mock Utilities
// ============================================================================

/**
 * Runtime placeholder token for `@derive(Arbitrary)`: the name a file imports
 * so a JSDoc `/** @derive Arbitrary *\/` applies (a JSDoc derive needs its
 * derivable imported), and so the decorator form's argument resolves.
 *
 * The derive generates primitives, literals, enums, unions, objects, arrays,
 * tuples, records, `Date`, `Map` and `Set`, nested and recursive. Any other
 * required member (a method, a private member, a branded primitive) is a
 * compile error; an optional method is left out.
 */
export const Arbitrary = "Arbitrary";

export { type MockOf, type MockFn, createMockFn } from "./mock-fn.js";
import type { MockOf } from "./mock-fn.js";
import { formatValue } from "./runtime-helpers.js";

// Runtime helpers referenced by macro output (and `createMockObject`, usable directly).
export {
  createMockObject,
  __powerAssertFail,
  __assertTypeCheck,
  __seededRandom,
  __arbitrary,
  type __TypeSpec,
  type __FieldSpec,
  type __TypeCheck,
} from "./runtime-helpers.js";

/**
 * Runtime placeholder for mock<T>() expression macro.
 *
 * When the typesugar transformer is configured, this call is replaced
 * at compile time with a fully typed mock object that tracks all method
 * calls and supports stubbing.
 *
 * @example
 * ```typescript
 * interface UserService {
 *   getUser(id: string): Promise<User>;
 * }
 *
 * const mockUserService = mock<UserService>();
 * mockUserService.getUser.mockResolvedValue({ id: "1", name: "Alice" });
 *
 * await mockUserService.getUser("123");
 * expect(mockUserService._calls.getUser).toEqual([["123"]]);
 * ```
 */
export function mock<T>(_defaults?: Partial<T>): MockOf<T> {
  throw new Error(
    "mock<T>() was called at runtime. " +
      "This indicates the typesugar transformer is not configured correctly. " +
      "Use createMockObject<T>([...methodNames]) or createMockFn() directly for runtime mocking."
  );
}

// ============================================================================
// Macro Definitions
// ============================================================================
//
// Macro definitions that import TypeScript are NOT exported from the main entry
// point. This avoids bundling TypeScript into user code at runtime.
//
// Import from "@typesugar/testing/macros" if you need access to:
//   - assertMacro, staticAssertMacro, typeAssertMacro, etc.
//   - createMacroTestContext, parseSource
//   - ArbitraryDerive
//   - mockAttribute, mockExpressionMacro
