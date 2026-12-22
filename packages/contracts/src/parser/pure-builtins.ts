/**
 * The standard library's functions that only compute a result (PEP-069 Wave 1,
 * BUILD-TIME ONLY): what a contract condition may call without a `@pure` mark.
 *
 * `purity.ts` resolves a call to its declaration in TypeScript's lib files and
 * looks it up here by the interface that declares it. Left out are the ones
 * that change what they are called on (`sort`, `push`, `Map.set`), read a clock
 * or a random source, or run code the checker does not see.
 */

import * as ts from "typescript";

const TO_PRIMITIVE = ["toLocaleString", "toString", "valueOf"];
const ITERATORS = ["entries", "keys", "values"];

const ARRAY = [
  ...["at", "concat", "every", "filter", "find", "findIndex", "findLast", "findLastIndex"],
  ...["flat", "flatMap", "forEach", "includes", "indexOf", "join", "lastIndexOf", "map"],
  ...["reduce", "reduceRight", "slice", "some"],
  ...["toReversed", "toSorted", "toSpliced", "with"],
  ...["toLocaleString", "toString"],
  ...ITERATORS,
];

const STRING = [
  ...["at", "charAt", "charCodeAt", "codePointAt", "concat", "endsWith", "includes", "indexOf"],
  ...["isWellFormed", "lastIndexOf", "localeCompare", "match", "matchAll", "normalize"],
  ...["padEnd", "padStart", "repeat", "replace", "replaceAll", "search", "slice", "split"],
  ...["startsWith", "substring", "toLocaleLowerCase", "toLocaleUpperCase", "toLowerCase"],
  ...["toString", "toUpperCase", "toWellFormed", "trim", "trimEnd", "trimStart", "valueOf"],
];

const DATE_PARTS = [
  "Date",
  "Day",
  "FullYear",
  "Hours",
  "Milliseconds",
  "Minutes",
  "Month",
  "Seconds",
];
const DATE = [
  ...DATE_PARTS.flatMap((part) => [`get${part}`, `getUTC${part}`]),
  ...["getTime", "getTimezoneOffset", "toDateString", "toISOString", "toJSON"],
  ...["toLocaleDateString", "toLocaleTimeString", "toTimeString", "toUTCString"],
  ...TO_PRIMITIVE,
];

const MAP = ["forEach", "get", "has", ...ITERATORS];
const SET = [
  ...["forEach", "has", ...ITERATORS],
  ...["difference", "intersection", "symmetricDifference", "union"],
  ...["isDisjointFrom", "isSubsetOf", "isSupersetOf"],
];

const TYPED_ARRAYS = [
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
];

/** Lib interface (or global object) → its members that only compute a result. */
const PURE_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  Array: ARRAY,
  ReadonlyArray: ARRAY,
  ...Object.fromEntries(TYPED_ARRAYS.map((name) => [name, ARRAY])),
  String: STRING,
  Number: ["toExponential", "toFixed", "toPrecision", ...TO_PRIMITIVE],
  BigInt: TO_PRIMITIVE,
  Boolean: ["valueOf"],
  Date: DATE,
  Map: MAP,
  ReadonlyMap: MAP,
  WeakMap: ["get", "has"],
  Set: SET,
  ReadonlySet: SET,
  WeakSet: ["has"],
  Object: ["hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable"],
  ArrayConstructor: ["from", "isArray", "of"],
  NumberConstructor: [
    ...["isFinite", "isInteger", "isNaN", "isSafeInteger", "parseFloat", "parseInt"],
  ],
  BigIntConstructor: ["asIntN", "asUintN"],
  StringConstructor: ["fromCharCode", "fromCodePoint"],
  DateConstructor: ["UTC", "parse"],
  ObjectConstructor: [
    ...["entries", "fromEntries", "getOwnPropertyNames", "getOwnPropertySymbols"],
    ...["getPrototypeOf", "hasOwn", "is", "isExtensible", "isFrozen", "isSealed"],
    ...["keys", "values"],
  ],
  JSON: ["stringify"],
  // All of Math but `random`.
  Math: [
    ...["abs", "cbrt", "ceil", "clz32", "exp", "expm1", "floor", "fround", "hypot", "imul"],
    ...["log", "log10", "log1p", "log2", "max", "min", "pow", "round", "sign", "sqrt", "trunc"],
    ...["acos", "acosh", "asin", "asinh", "atan", "atan2", "atanh", "cos", "cosh", "sin"],
    ...["sinh", "tan", "tanh"],
  ],
  URL: ["canParse"],
};

/**
 * Methods of an iterator (`m.values().every(...)`). Reading uses the iterator
 * up, so they are pure only on one made for the call.
 */
// Not `flatMap`: its function may return an iterator that someone else holds.
const ITERATOR_STEPS = ["drop", "filter", "map", "take"];
const ITERATOR_RESULTS = ["every", "find", "forEach", "reduce", "some", "toArray"];

/** Lib functions that only compute a result (`Number(x)` included). */
const PURE_GLOBALS: ReadonlySet<string> = new Set([
  "Boolean",
  "BigInt",
  "Number",
  "String",
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
]);

/** Built-in classes whose constructor only builds the value. */
const PURE_CONSTRUCTORS: ReadonlySet<string> = new Set([
  ...["Array", "Date", "Map", "RegExp", "Set", "URL", "WeakMap", "WeakSet"],
  ...TYPED_ARRAYS,
]);

/** Calls that read all of an iterable argument, so an iterator would be used up. */
const READS_ITERABLE: Readonly<Record<string, readonly string[]>> = {
  ArrayConstructor: ["from"],
  ObjectConstructor: ["fromEntries"],
  Set: SET.filter((name) => /^is|tion$|erence$|^union$/.test(name)),
  ReadonlySet: SET.filter((name) => /^is|tion$|erence$|^union$/.test(name)),
};

/** String methods that take a regular expression and move its `lastIndex`. */
const TAKES_REGEXP: readonly string[] = ["match", "matchAll", "replace", "replaceAll", "search"];

const PURE_METHOD_NAMES: ReadonlySet<string> = new Set(
  Object.entries(PURE_MEMBERS).flatMap(([owner, names]) =>
    owner === "String" ? names.filter((n) => !TAKES_REGEXP.includes(n)) : names
  )
);

/** A lib function that only computes a result, given the right arguments. */
export interface Builtin {
  /** The interface, class or object that declares it; undefined for a global function. */
  readonly owner: string | undefined;
  readonly name: string;
  /** What its arguments, or what it is called on, must be. */
  readonly needs?:
    | "stateless-receiver"
    | "new-iterator-receiver"
    | "stateless-pattern"
    | "reusable-iterable";
}

/** The listed function that `declaration`, one of the lib's, declares. */
export function listedBuiltin(declaration: ts.Declaration): Builtin | undefined {
  const owner = containerName(declaration);
  const name = memberName(declaration);
  if (owner === undefined) {
    return name !== undefined && PURE_GLOBALS.has(name) ? { owner, name } : undefined;
  }
  if (name === undefined) {
    // `Number(x)`: the call signature of NumberConstructor.
    const called = owner.replace(/Constructor$/, "");
    return ts.isCallSignatureDeclaration(declaration) && PURE_GLOBALS.has(called)
      ? { owner: undefined, name: called }
      : undefined;
  }
  if (owner === "RegExp" && (name === "test" || name === "exec")) {
    return { owner, name, needs: "stateless-receiver" };
  }
  if (owner === "IteratorObject" && [...ITERATOR_STEPS, ...ITERATOR_RESULTS].includes(name)) {
    return { owner, name, needs: "new-iterator-receiver" };
  }
  if (!PURE_MEMBERS[owner]?.includes(name)) return undefined;
  if (owner === "String" && TAKES_REGEXP.includes(name)) {
    return { owner, name, needs: "stateless-pattern" };
  }
  if (READS_ITERABLE[owner]?.includes(name)) return { owner, name, needs: "reusable-iterable" };
  return { owner, name };
}

/** Does `new` on the lib's construct signature `declaration` only build a value? */
export function isListedConstructor(declaration: ts.Declaration): boolean {
  const owner = containerName(declaration)?.replace(/Constructor$/, "");
  return owner !== undefined && PURE_CONSTRUCTORS.has(owner);
}

/** Does this lib function return an iterator made for this call (`m.keys()`)? */
export function returnsNewIterator({ owner, name }: Builtin): boolean {
  // `m.keys().map(f)` is as new as `m.keys()`, which `needs` asks about.
  if (owner === "IteratorObject") return ITERATOR_STEPS.includes(name);
  return ITERATORS.includes(name) || name === "matchAll";
}

/** A regular expression literal without the flags that keep a position between calls. */
export function isStatelessLiteral(node: ts.Expression): boolean {
  return ts.isRegularExpressionLiteral(node) && !/[gy][a-z]*$/.test(node.text);
}

/** The name of the interface, class or `declare var` object a member belongs to. */
function containerName(declaration: ts.Declaration): string | undefined {
  const parent = declaration.parent;
  if (ts.isInterfaceDeclaration(parent) || ts.isClassDeclaration(parent)) return parent.name?.text;
  // `declare var URL: { canParse(...): boolean }`
  if (ts.isTypeLiteralNode(parent) && ts.isVariableDeclaration(parent.parent)) {
    const name = parent.parent.name;
    return ts.isIdentifier(name) ? name.text : undefined;
  }
  return undefined;
}

function memberName(declaration: ts.Declaration): string | undefined {
  const name = ts.getNameOfDeclaration(declaration);
  return name && ts.isIdentifier(name) ? name.text : undefined;
}

// ---------------------------------------------------------------------------
// By name, for a `@refinement` predicate (see `purity.ts`)
// ---------------------------------------------------------------------------

/** Is `callee` one of these, going by the names alone? */
export function isListedByName(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return PURE_GLOBALS.has(callee.text);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const receiver = callee.expression;
  const name = callee.name.text;
  if (name === "test") return isStatelessLiteral(receiver);
  if (TAKES_REGEXP.includes(name)) {
    const [pattern] = call.arguments;
    return ts.isRegularExpressionLiteral(pattern) || ts.isStringLiteralLike(pattern);
  }
  const members = ts.isIdentifier(receiver)
    ? (PURE_MEMBERS[`${receiver.text}Constructor`] ??
      (["JSON", "Math", "URL"].includes(receiver.text) ? PURE_MEMBERS[receiver.text] : undefined))
    : undefined;
  return members ? members.includes(name) : PURE_METHOD_NAMES.has(name);
}
