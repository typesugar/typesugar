/**
 * TypeScript as the judge of what typesugar takes the result of an extension call to be.
 *
 * `recv.f(args)` is the call `f(recv, args)`, and of that one the checker knows the type. So: write
 * signatures from a grammar of type nodes, keep each call that TypeScript accepts as a plain call, and
 * compare what typesugar does with a method of its result with what the true type says.
 *
 * Nothing runs, so one program holds thousands of calls. `tests/call-results.test.ts` runs a small part.
 */

import type * as TS from "typescript";
import type { transformCode as Transform } from "../../src/transform.js";

/** The build that is judged. The functions are given, so that another one than this checkout's can be. */
export interface Build {
  ts: typeof TS;
  transformCode: typeof Transform;
}

export interface Signature {
  /** `<T>(self: T): T[]`, one for each overload; or `= expr`, for a function that an expression gives. */
  texts: readonly string[];
  /** The kinds of type node that `texts` are made of, for the counts. */
  kind: string;
  /** What to pass after the receiver: each is tried. */
  args: readonly string[];
  /** What is written after the call, before anything is asked (`.find("money")`): each is tried. */
  after: readonly string[];
}

const LIB = `
export interface Plain { id: number }
export class Money { n = 1; clone(): Money { return this; } }
export interface Tag { tag: string }
export class Wallet extends Array<Money> { clone(): Wallet { return this; } }
export class Bank extends Map<string, Money> { clone(): Bank { return this; } }
export class Safe { constructor(readonly m: Money) {} }
export class Box<X> { constructor(readonly v: X) {} get(): X { return this.v; } }
export interface Held<X> { v: X; get(): X }
export class Many<X> extends Array<X> { only(): X { return this[0]; } }
export type List<X> = { head: X; tail?: List<X> };
export type Deep<X> = X | Deep<X>[];
export type Fn = (...a: any[]) => any;
export interface Registry { money: Money; plain: Plain; moneys: Money[] }
export type Of<K, R = Registry> = K extends keyof R ? R[K] : never;
export interface Getter<K, R = Registry> { get(): R[K & keyof R]; got: R[K & keyof R] }
export interface Repo<R = Registry> { find<K extends keyof R>(k: K): R[K] | undefined; all<K extends keyof R>(k: K): R[K][] }
export interface Codec<X> { held(): X extends { v: infer V } ? V : Money; put<Y>(y: Y): Y extends X ? X : Y }
export interface Stream<X> { subscribe(f: (x: X) => void): void }
export interface Key<X> { readonly name: string }
export type Mark<X> = { readonly mark: string };
export interface MoneyKey extends Key<Money> { extra: number }
export declare function clone<T>(self: T): "extension";
export declare function reverse<T>(self: T): "extension";
export declare function which<T>(self: T): "import";
export declare function getterOf<R>(): <K extends string & keyof R>(self: K) => R[K];
export declare function mapperOf<R>(): <T>(self: T) => T | R;
export declare function wrapperOf<R>(r: R): <T>(self: T) => { v: T; r: R };
export declare const twin: <Q>(q: Q) => Q[];
export declare const boxed: <Q>(q: Q) => { v: Q };
export declare const load: <Q>(q: Q) => Promise<Q>;
export declare function convert(x: Plain): Plain;
export declare function convert(x: Money): Money;
export declare function convert(x: readonly unknown[]): Money[];
export declare const money: Money;
export declare const plain: Plain;
export declare const moneys: Money[];
export declare const plains: Plain[];
export declare const either: Plain | Money[];
export declare const some: Money | Money[];
export declare const tagged: (Money & Tag) | Money[];
export declare const wallet: Wallet;
export declare const bank: Bank;
export declare const takes: (m: Money) => number;
export declare const makes: () => Money;
export declare const holder: { v: Money };
export declare const plainHolder: { v: Plain };
export declare const record: Record<string, Money>;
export declare const later: Promise<Money>;
export declare const nested: Money[][];
export declare const plainNested: Plain[][];
export declare const tuple: [Money, Plain];
export declare const maybe: Money | undefined;
export declare const text: string;
export declare const names: ("clone" | "n")[];
export declare const key: "money";
export declare const keys: ("money" | "plain")[];
export declare const byNumber: Record<number, Money>;
export declare const byTemplate: { [k: \`id\${number}\`]: Money };
export declare const like: ArrayLike<Money>;
export declare const fields: { a: Money; b: Money };
export declare const stream: Stream<Money>;
export declare const takesHolder: (x: { v: Money }) => number;
export declare const token: Key<Money>;
export declare const moneyKey: MoneyKey;
export declare const mark: Mark<Money>;
export declare const wallets: Wallet[];
export declare const walletHolder: { v: Wallet };
export declare const laters: Promise<Money>[];
export declare const functions: { v: number; clone: () => string };
export declare const box: Box<Money>;
export declare const set: Set<Money>;
`;
/** What an argument can name. */
const NAMES = ["Money", ...LIB.matchAll(/^export declare (?:const|function) (\w+)/gm)].map((m) =>
  typeof m === "string" ? m : m[1]
);
const RECEIVERS = [
  ...[
    "money",
    "moneys",
    "plain",
    "holder",
    "either",
    "some",
    "wallet",
    "takes",
    "Safe",
    "nested",
    "tuple",
  ],
  ...["plains", "bank", "makes", "Money", "plainHolder", "record", "later", "plainNested", "maybe"],
  ...[
    "functions",
    "tagged",
    "box",
    "set",
    "text",
    "names",
    "key",
    "keys",
    "byNumber",
    "byTemplate",
  ],
  ...["like", "fields", "stream", "takesHolder", "token", "moneyKey", "mark", "wallets"],
  ...["walletHolder", "laters", "twin"],
];

type Form = readonly [kind: string, write: (x: string) => string];

/** Every kind of type node, around another type. */
const FORMS: readonly Form[] = [
  ["parameter", (x) => x],
  ["array", (x) => `(${x})[]`],
  ["readonly array", (x) => `readonly (${x})[]`],
  ["tuple", (x) => `[${x}, Plain]`],
  ["tuple, second", (x) => `[Plain, ${x}]`],
  ["tuple, rest", (x) => `[Plain, ...(${x})[]]`],
  ["tuple, optional", (x) => `[Plain, (${x})?]`],
  ["union, undefined", (x) => `(${x}) | undefined`],
  ["union", (x) => `(${x}) | Plain`],
  ["union, array", (x) => `(${x}) | readonly (${x})[]`],
  ["intersection", (x) => `(${x}) & Tag`],
  ["object", (x) => `{ v: ${x} }`],
  ["object, optional", (x) => `{ readonly v?: ${x} }`],
  ["object, method", (x) => `{ clone(): ${x} }`],
  ["object, method that takes", (x) => `{ add(x: ${x}): void }`],
  ["record", (x) => `Record<string, ${x}>`],
  ["index signature", (x) => `{ [k: string]: ${x} }`],
  ["index signature, number", (x) => `{ [k: number]: ${x} }`],
  ["index signature, template", (x) => `{ [k: \`id\${number}\`]: ${x} }`],
  ["array-like", (x) => `ArrayLike<${x}>`],
  ["union, record", (x) => `(${x}) | Record<string, ${x}>`],
  ["union, function", (x) => `(${x}) | (() => ${x})`],
  ["union, Promise", (x) => `(${x}) | Promise<${x}>`],
  ["union, array-like", (x) => `(${x}) | ArrayLike<${x}>`],
  ["record of names", (x) => `Record<"clone", ${x}>`],
  ["mapped", (x) => `{ [P in keyof (${x})]: (${x})[P] }`],
  ["mapped, renamed", (x) => `{ [P in keyof (${x}) as \`x\${string & P}\`]: (${x})[P] }`],
  ["mapped, to a function", (x) => `{ [P in keyof (${x})]: () => (${x})[P] }`],
  ["mapped, to itself", (x) => `{ [P in keyof (${x})]: ${x} }`],
  ["indexed", (x) => `(${x})[keyof (${x})]`],
  ["indexed, name", (x) => `(${x})["v" & keyof (${x})]`],
  ["indexed, number", (x) => `(${x})[number & keyof (${x})]`],
  ["conditional", (x) => `(${x}) extends Plain ? Plain : ${x}`],
  ["conditional, other type", (x) => `(${x}) extends Plain ? Money : ${x}`],
  ["conditional, no part of it", (x) => `(${x}) extends string ? ${x} : Money[]`],
  ["infer, element", (x) => `(${x}) extends readonly (infer E)[] ? E : ${x}`],
  ["infer, head", (x) => `(${x}) extends readonly [infer E, ...unknown[]] ? E : ${x}`],
  ["infer, tail", (x) => `(${x}) extends readonly [unknown, ...infer E] ? E : ${x}`],
  ["infer, property", (x) => `(${x}) extends { v: infer V } ? V : ${x}`],
  ["infer, returned", (x) => `(${x}) extends (...a: any[]) => infer V ? V : ${x}`],
  ["infer, taken", (x) => `(${x}) extends (a: infer V, ...b: any[]) => unknown ? V : ${x}`],
  ["infer, constructed", (x) => `(${x}) extends new (...a: any[]) => infer V ? V : ${x}`],
  [
    "infer, taken by a constructor",
    (x) => `(${x}) extends new (a: infer V, ...b: any[]) => unknown ? V : ${x}`,
  ],
  ["infer, taken by a method", (x) => `(${x}) extends { add(a: infer V): unknown } ? V : ${x}`],
  ["infer, type argument", (x) => `(${x}) extends Box<infer V> | Map<string, infer V> ? V : ${x}`],
  [
    "infer, given to a function that it takes",
    (x) => `(${x}) extends { subscribe(f: (a: infer V) => void): void } ? V : ${x}`,
  ],
  ["infer, member of what it takes", (x) => `(${x}) extends (a: { v: infer V }) => any ? V : ${x}`],
  ["infer, phantom", (x) => `(${x}) extends Key<infer V> ? V : ${x}`],
  ["infer, array", (x) => `(${x}) extends { v: infer V extends readonly unknown[] } ? V : never`],
  ["keyof", (x) => `keyof (${x})`],
  ["template", (x) => `\`a\${string & (${x})}\``],
  ["function", (x) => `(a: ${x}) => void`],
  ["function, returned", (x) => `() => ${x}`],
  ["function that takes a function", (x) => `(f: (a: ${x}) => void) => void`],
  ["interface that takes a function", (x) => `Stream<${x}>`],
  ["interface, phantom", (x) => `Key<${x}>`],
  ["alias, phantom", (x) => `Mark<${x}>`],
  ["constructor", (x) => `new (a: ${x}) => Plain`],
  ["constructor, returned", (x) => `new () => ${x}`],
  ["Readonly", (x) => `Readonly<${x}>`],
  ["Partial", (x) => `Partial<${x}>`],
  ["Omit", (x) => `Omit<${x}, "n">`],
  ["Pick", (x) => `Pick<${x}, keyof (${x})>`],
  ["Awaited", (x) => `Awaited<${x}>`],
  ["NonNullable", (x) => `NonNullable<${x}>`],
  ["Extract", (x) => `Extract<${x}, object>`],
  ["ReturnType", (x) => `ReturnType<Extract<${x}, Fn>>`],
  ["Parameters", (x) => `Parameters<Extract<${x}, Fn>>`],
  ["InstanceType", (x) => `InstanceType<Extract<${x}, new (...a: any) => any>>`],
  ["Promise", (x) => `Promise<${x}>`],
  ["Map", (x) => `Map<string, ${x}>`],
  ["Set", (x) => `Set<${x}>`],
  ["class", (x) => `Box<${x}>`],
  ["interface", (x) => `Held<${x}>`],
  ["class that is an array", (x) => `Many<${x}>`],
  ["recursive", (x) => `List<${x}>`],
  ["recursive union", (x) => `Deep<${x}>`],
];

/** Forms of two type parameters. */
const FORMS_OF_TWO: readonly Form[] = [
  ["U", () => "U"],
  ["T | U", () => "T | U"],
  ["T & U", () => "T & U"],
  ["(T | U)[]", () => "(T | U)[]"],
  ["[T, U]", () => "[T, U]"],
  ["object of both", () => "{ v: T; u: U }"],
  ["conditional on the other", () => "T extends U ? T : U"],
  ["conditional on the other, element", () => "U extends readonly (infer E)[] ? E | T : U"],
  ["Omit & U", () => "Omit<T, keyof U> & U"],
  ["mapped to the other", () => "{ [P in keyof T]: U }"],
  ["Promise of both", () => "Promise<T & U>"],
  ["one or a record", () => "U | Record<string, T>"],
];
/** Forms of `K`, a key of an interface that only the declaration names: no argument shows that type. */
const FORMS_OF_NAME: readonly Form[] = [
  ["indexed", () => "Registry[K]"],
  ["alias with a default", () => "Of<K>"],
  ["imported alias", () => `import("./lib").Of<K>`],
  ["imported interface", () => `import("./lib").Registry[K]`],
  ["mapped", () => "{ [P in K]: Registry[P] }"],
];
const FORMS_OF_KEY: readonly Form[] = [
  ["T[K]", () => "T[K]"],
  ["T[K] | undefined", () => "T[K] | undefined"],
  ["T[K][]", () => "T[K][]"],
  ["Omit by key", () => "Omit<T, K>"],
  ["Pick by key", () => "Pick<T, K>"],
  ["Record by key", () => "Record<K, T>"],
  ["Record of T[K]", () => "Record<K, T[K]>"],
  ["Omit & Record", () => "Omit<T, K> & Record<K, Plain>"],
  ["Exclude keys", () => "{ [P in Exclude<keyof T, K>]: T[P] }"],
  ["conditional on the key", () => "K extends keyof T ? T[K] : T"],
  ["conditional on the property", () => "T[K] extends readonly (infer E)[] ? E : T[K]"],
];

const twice: readonly Form[] = FORMS.flatMap(([a, outer]) =>
  FORMS.slice(1).map(([b, inner]): Form => [`${a} of ${b}`, (x) => outer(inner(x))])
);

/** All of the signatures: a type to depth two for the result, then for the receiver, then two parameters. */
export function signatures(): Signature[] {
  const all: Signature[] = [];
  const add = (
    kind: string,
    text: string | readonly string[],
    args: readonly string[] = [""],
    after: readonly string[] = [""]
  ): void => void all.push({ kind, texts: [text].flat(), args, after });
  const all1 = [...FORMS, ...twice];
  for (const [kind, write] of all1) {
    const result = write("T");
    add(`result: ${kind}`, `<T>(self: T): ${result}`);
    add(`result: ${kind}`, `<T>(self: readonly T[]): ${result}`);
    add(`result: ${kind}`, `<T extends readonly unknown[]>(self: T): ${result}`);
  }
  const plain = ["T", "T[]", "T | undefined", "{ v: T }"];
  all1.forEach(([kind, write], i) => {
    add(`receiver: ${kind}`, `<T>(self: ${write("T")}): ${plain[i % plain.length]}`);
    add(`receiver: ${kind}`, `<T extends object>(self: ${write("T")}): ${plain[(i + 1) % 4]}`);
  });
  const values = ["money", "plain", "moneys", "holder"];
  const makers = ["(a) => a", "(a) => [a]", "() => money", "(a: any) => a"];
  const generic = [...GENERIC_CALLBACKS, "convert", "(a) => twin(a)", OVERLOADED_CALLBACK];
  const keys = [`"v"`, `"n"`, `"clone"`, `"length"`, "0"];
  for (const [kind, write] of [...FORMS_OF_TWO, ...FORMS]) {
    const result = write("U");
    const two = `two: ${kind}`;
    add(two, `<T, U>(self: T, u: U): ${result}`, [...values, "stream", "token", "twin"]);
    add(two, `<T, U>(self: readonly T[], ...u: U[]): ${result}`, [
      ...values,
      "money, money",
      "...moneys",
    ]);
    // `u` is the second of the tuple, and `moneys` comes after it.
    add(two, `<T, U, V>(self: T, v: V, u: U, w?: unknown): ${result}`, ["...tuple, moneys"]);
    add(two, `<T, U>(self: T, make: new () => U): ${result}`, ["Money"]);
    add(two, `<T, U extends T>(self: T, u?: U): ${result}`, ["", ...values]);
    add(two, `<T, U = T>(self: T): ${result}`);
    add(two, `<T, U = Money>(self: T): ${result}`);
    add(
      `${two}, conditional default`,
      `<T, U = T extends { v: infer V } ? V : T>(self: T): ${result}`
    );
    add(two, `<T, U>(self: T, f: (a: T) => U): ${result}`, [...makers, ...generic]);
    add(two, `<T, U>(self: readonly T[], f: (a: T) => U): ${result}`, [...makers, ...generic]);
    add(two, `<T, U extends readonly unknown[]>(self: T, ...u: U): ${result}`, values);
    add(two, `<T, U>(self: T, u: T | Record<string, U>): ${result}`, ["fields", "record", "money"]);
  }
  for (const [kind, write] of FORMS_OF_KEY) {
    add(`key: ${kind}`, `<T, K extends keyof T>(self: T, k: K): ${write("")}`, keys);
    add(
      `key: ${kind}`,
      `<T extends object, K extends keyof T>(self: T, k: readonly K[]): ${write("")}`,
      keys.map((k) => `[${k}]`)
    );
  }
  // A type parameter that two arguments show, one of them in any form.
  for (const [kind, write] of FORMS) {
    const given = [...values, "{ n: 1 }", "makes", "fields", "() => ({ n: 1 })"];
    add(`argument: ${kind}`, `<T>(self: T, u: ${write("T")}): T`, given);
    add(`argument: ${kind}`, `<T>(self: readonly T[], u: ${write("T")}): T[]`, given);
  }
  // An array in what the receiver has to be: what is given for it may be of a class of its own.
  for (const extended of ["{ v: readonly unknown[] }", "readonly (readonly unknown[])[]"]) {
    for (const [kind, write] of [...FORMS_OF_KEY.slice(0, 3), ...FORMS]) {
      const one = extended.startsWith("{") ? `T["v"]` : "T[number]";
      const result = kind.startsWith("T[K]") ? write("").replaceAll("T[K]", one) : write(one);
      add(`array inside: ${kind}`, `<T extends ${extended}>(self: T): ${result}`);
    }
  }
  const named = [
    ...FORMS_OF_NAME,
    ...FORMS.slice(1).map(([a, f]): Form => [`${a} of a name`, () => f("Registry[K]")]),
  ];
  for (const [kind, write] of named) {
    add(`name: ${kind}`, `<K extends keyof Registry>(self: K): ${write("")}`);
    add(`name: ${kind}`, `<K extends keyof Registry>(self: readonly K[]): ${write("")}`);
    add(`name: ${kind}, by default`, `<K extends keyof Registry, U = ${write("")}>(self: K): U`);
    add(`name: ${kind}, by default`, `<K extends keyof Registry, U = ${write("")}>(self: K): U[]`);
  }
  // Members with type parameters of their own, and defaults of an interface.
  const finds = [`.find("money")`, `.find("plain")`, `.all("money")`];
  const puts = [".held()", ".put(money)", ".put(plain)"];
  const gets = [".get()", ".got"];
  add("member: of a name", "<T>(self: T): Repo", [""], finds);
  add("member: of what is given", "<T>(self: T): Repo<T>", [""], [`.find("v")`, `.all("v")`]);
  add("member: of what is given", "<T>(self: T): Repo<{ money: T; plain: Plain }>", [""], finds);
  add("member: of a default", "<K extends string>(self: K): Getter<K>", [""], gets);
  add("member: of a default", "<T>(self: T): Getter<keyof T, T>", [""], gets);
  for (const [kind, write] of FORMS) {
    add(`member: conditional, ${kind}`, `<T>(self: T): Codec<${write("T")}>`, [""], puts);
  }
  // Functions that an expression gives.
  for (const from of ["getterOf<Registry>()", "getterOf<{ money: { v: Money } }>()"]) {
    add("factory: of a name", `= ${from}`);
  }
  for (const from of ["mapperOf<Money>()", "mapperOf<Plain>()", "mapperOf<Money[]>()"]) {
    add("factory: of a type", `= ${from}`);
  }
  add("factory: of a value", "= wrapperOf(money)", [""], ["", ".r", ".v"]);
  add("factory: of a member", `= (null! as Repo["find"])`);
  add("factory: of a function", "= twin");
  add("factory: of an overloaded function", "= convert");
  // Overloads: one that takes the receiver last, one for a type that is known, one by an argument.
  for (const [kind, write] of [...FORMS_OF_TWO.slice(0, 1), ...FORMS]) {
    const result = write("T");
    if (kind === "U") continue;
    const overloads = `overloads: ${kind}`;
    add(overloads, [`<T>(self: T): ${result}`, `(how?: string): <T>(self: T) => ${result}`]);
    add(overloads, ["(self: Plain): Plain", `<T>(self: T): ${result}`]);
    add(
      overloads,
      [`<T>(self: T, how: "a"): T[]`, `<T>(self: T, how: "b"): ${result}`],
      [`"a"`, `"b"`]
    );
  }
  return all;
}

/** Functions with a type parameter of their own, as callbacks. */
const GENERIC_CALLBACKS = ["twin", "boxed", "load"];
/** An extension that returns an array of what such a callback returns. */
const MAPS = "<T, U>(self: readonly T[], f: (a: T) => U): (U)[]";

/**
 * A callback that gives an overloaded function a parameter without a type. In a call of an extension as a method,
 * TypeScript itself takes the first overload: `a` has no type there.
 */
export const OVERLOADED_CALLBACK = "(a) => convert(a)";

/** What is asked of the result of a call: a method of it, or of a part of it. */
export type Probe = "itself" | "!" | "element" | "property" | "awaited" | "choice";

export interface Outcome {
  probe: Probe;
  call: string;
  /** `Signature.after` */
  after: string;
  signature: string;
  kind: string;
  /** What the checker says of the plain call. */
  type: string;
  /** Has that a method of the name? "in part": one of the types of a union has. */
  own: boolean | "in part";
  /**
   * - `wrong`: the value has the method, or another extension is meant, and typesugar calls one without a word
   * - `broken`: the value has no such method, and the call stays as written without a word
   * - `false warning`: as `broken`, with a warning; or a warning where the right one is called
   * - `right`: including a warning where the value has the method
   * - `dropped`: not asked, as a call before the method stays as written: typesugar can't tell what
   *   that is called on, or its function doesn't take it
   * - `skipped`: not asked, as TypeScript doesn't say whether the value has the method (`any`, `unknown`,
   *   a record, which may have a member of any name)
   */
  result: "right" | "wrong" | "broken" | "false warning" | "dropped" | "skipped";
  /** Is there a warning or an error? */
  isSaid: boolean;
}

export interface Tally {
  /** How many signatures TypeScript has no error in. */
  signatures: number;
  outcomes: Outcome[];
}

interface Case {
  /** One call, or two in a row. */
  steps: readonly { index: number; args: string }[];
  receiver: string;
  after: string;
}

/** A small random number generator, so that each run is the same. */
export function randomFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

const OPTIONS = (ts: typeof TS): TS.CompilerOptions => ({
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
});

/** Programs of files in memory. The library files of TypeScript are read once. */
function programs({ ts }: Build): (files: Record<string, string>) => TS.Program {
  const options = OPTIONS(ts);
  const host = ts.createCompilerHost(options, true);
  const read = new Map<string, TS.SourceFile | undefined>();
  let lib: TS.SourceFile | undefined;
  const { getSourceFile, fileExists, readFile, directoryExists } = host;
  host.directoryExists = (name) => name === "/judge" || directoryExists!(name);
  return (files) => {
    const text = (name: string): string | undefined => files[name.replace(/^\/judge\//, "")];
    host.getCurrentDirectory = () => "/judge";
    host.fileExists = (name) => text(name) !== undefined || fileExists(name);
    host.readFile = (name) => text(name) ?? readFile(name);
    host.getSourceFile = (name, version) => {
      const own = text(name);
      if (own !== undefined) {
        if (name === "/judge/lib.ts" && lib?.text === own) return lib;
        const file = ts.createSourceFile(name, own, version, true);
        if (name === "/judge/lib.ts") lib = file;
        return file;
      }
      if (!read.has(name)) read.set(name, getSourceFile(name, version));
      return read.get(name);
    };
    const names = Object.keys(files).map((name) => `/judge/${name}`);
    return ts.createProgram(names, options, host);
  };
}

/** The lines of `file` that TypeScript has an error in. */
function wrongLines(ts: typeof TS, program: TS.Program, file: string): Set<number> {
  const source = program.getSourceFile(`/judge/${file}`)!;
  const all = [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source),
  ];
  return new Set(all.map((d) => source.getLineAndCharacterOfPosition(d.start ?? 0).line));
}

export interface JudgeOptions {
  signatures: readonly Signature[];
  /** The method that is called on each result: `reverse` is one that a `readonly` array doesn't have. */
  method?: "clone" | "reverse";
  /**
   * How many receivers to try with each signature, and how many to keep of those that it takes, for each of
   * its arguments: half of them with the method in the result. Every one if not given.
   */
  receivers?: { tried: number; kept: number };
  /**
   * How many random chains of two calls to try, and the seed for them. Each result that is made of an array is
   * asked too after a call with a generic callback: random chains hardly ever have one.
   */
  chains?: { count: number; seed: number };
  /** Only one of `of` equal parts: together they ask the same as all at once. */
  part?: { index: number; of: number };
}

export function judge(build: Build, options: JudgeOptions): Tally {
  const { ts } = build;
  const { method = "clone" } = options;
  const createProgram = programs(build);
  const { index: partIndex, of } = options.part ?? { index: 0, of: 1 };
  const isInPart = (i: number): boolean => i % of === partIndex;

  // Which signatures are there? `infer` in a union can be an error, or a constraint that isn't met.
  const declare = ({ texts }: Signature, i: number): string =>
    texts
      .map((t) =>
        t.startsWith("=") ? `export const f${i} ${t};` : `export declare function f${i}${t};`
      )
      .join(" ");
  const written = options.signatures.map(declare);
  const first = createProgram({ "lib.ts": `${LIB}${written.join("\n")}` });
  const offset = LIB.split("\n").length - 1;
  const bad = wrongLines(ts, first, "lib.ts");
  const usable = options.signatures.flatMap((sig, i) => (bad.has(i + offset) ? [] : [{ sig, i }]));
  const lib = LIB + written.map((line, i) => (bad.has(i + offset) ? "" : line)).join("\n");
  const imports = (names: Iterable<string>): string =>
    `import { ${[...new Set([...NAMES, ...names])].join(", ")} } from "./lib";`;

  /** The cases that TypeScript accepts as plain calls, with the type of each. */
  const accepted = (cases: readonly Case[]) => {
    const calls = cases.map(
      ({ receiver, steps, after }) =>
        steps.reduce((on, { index, args }) => `f${index}(${on}${args && `, ${args}`})`, receiver) +
        after
    );
    const names = new Set(cases.flatMap(({ steps }) => steps.map(({ index }) => `f${index}`)));
    // In a function each: the checker would look through all the lines before it for what a name holds.
    const text = `${imports(names)}\n${calls.map((c, i) => `const c${i} = () => ${c};`).join("\n")}`;
    const program = createProgram({ "lib.ts": lib, "plain.ts": text });
    const wrong = wrongLines(ts, program, "plain.ts");
    const checker = program.getTypeChecker();
    const [, ...statements] = program.getSourceFile("/judge/plain.ts")!.statements;
    const found = cases.flatMap((value, i) => {
      if (wrong.has(i + 1)) return [];
      const [decl] = (statements[i] as TS.VariableStatement).declarationList.declarations;
      const { body } = decl.initializer as TS.ArrowFunction;
      return [{ value, type: checker.getTypeAtLocation(body), at: decl.name }];
    });
    return { checker, found };
  };

  const { tried, kept } = options.receivers ?? { tried: RECEIVERS.length, kept: RECEIVERS.length };
  const cases = usable
    .filter(({ i }) => isInPart(i))
    .flatMap(({ sig, i }) =>
      sig.args.flatMap((args) =>
        sig.after.flatMap((after) =>
          RECEIVERS.filter((_, r) => (r + 7 * i) % RECEIVERS.length < tried).map(
            (receiver): Case => ({ receiver, steps: [{ index: i, args }], after })
          )
        )
      )
    );
  const one = accepted(cases);
  const outcomes = compare(
    build,
    createProgram,
    lib,
    imports,
    options.signatures,
    method,
    one.checker,
    options.receivers ? keep(ts, one.checker, one.found, kept, method) : one.found
  );

  if (options.chains) {
    const { count, seed } = options.chains;
    const random = randomFrom(seed);
    const pick = <A>(from: readonly A[]): A => from[random(from.length)];
    const step = () => {
      const { sig, i } = pick(usable);
      return { step: { index: i, args: pick(sig.args) }, after: pick(sig.after) };
    };
    const pairs = Array.from({ length: count }, (): Case => {
      const [a, b] = [step(), step()];
      return { receiver: pick(RECEIVERS), steps: [a.step, b.step], after: b.after };
    });
    const maps = usable.filter(({ sig }) => sig.texts[0] === MAPS).map(({ i }) => i);
    const ofArray = usable.filter(({ sig }) =>
      sig.texts[0].startsWith("<T extends readonly unknown[]>(")
    );
    for (const index of maps) {
      for (const args of GENERIC_CALLBACKS) {
        for (const { i } of ofArray) {
          const steps = [
            { index, args },
            { index: i, args: "" },
          ];
          pairs.push({ receiver: "moneys", steps, after: "" });
        }
      }
    }
    const two = accepted(pairs.filter((_, i) => isInPart(i)));
    outcomes.push(
      ...compare(
        build,
        createProgram,
        lib,
        imports,
        options.signatures,
        method,
        two.checker,
        two.found
      )
    );
  }
  return { signatures: usable.filter(({ i }) => isInPart(i)).length, outcomes };
}

interface Found {
  value: Case;
  type: TS.Type;
  at: TS.Node;
}

/**
 * Has a value of `type` a method `name`? "in part": one of the types of a union has. Undefined if
 * nothing is known of it, as of a record, which may have a member of any name.
 */
function hasMethod(
  ts: typeof TS,
  checker: TS.TypeChecker,
  given: TS.Type,
  name: string
): boolean | "in part" | undefined {
  const type = checker.getNonNullableType(given);
  const { Any, Unknown, Never, Instantiable } = ts.TypeFlags;
  if ((given.flags | type.flags) & (Any | Unknown | Never | Instantiable)) return undefined;
  if (type.isUnion()) {
    const parts = type.types.map((part) => hasMethod(ts, checker, part, name));
    if (parts.every((part) => part === true)) return true;
    if (parts.includes(true) || parts.includes("in part")) return "in part";
    return parts.includes(undefined) ? undefined : false;
  }
  const apparent = checker.getApparentType(type);
  const member = checker.getPropertyOfType(apparent, name);
  if (!member) return checker.getIndexTypeOfType(apparent, ts.IndexKind.String) ? undefined : false;
  const held = checker.getTypeOfSymbol(member);
  if (held.flags & Any) return undefined;
  // As for any value: a field that is only a function at times is no method.
  const parts = checker.getNonNullableType(held);
  return (parts.isUnion() ? parts.types : [parts]).every((t) => t.getCallSignatures().length > 0);
}

/** Up to `count` receivers for each signature and its arguments, half of them with the method in the result. */
function keep(
  ts: typeof TS,
  checker: TS.TypeChecker,
  found: readonly Found[],
  count: number,
  method: string
): Found[] {
  const byCall = new Map<string, Found[]>();
  for (const one of found) {
    const [{ index, args }] = one.value.steps;
    const call = `${index}(${args})${one.value.after}`;
    const others = byCall.get(call);
    if (others) others.push(one);
    else byCall.set(call, [one]);
  }
  return [...byCall.values()].flatMap((all) => {
    const own = all.filter(({ type }) => partsOf(ts, checker, type).some(([, t]) => has(t)));
    function has(type: TS.Type): boolean {
      return (hasMethod(ts, checker, type, method) ?? false) !== false;
    }
    const others = all.filter((one) => !own.includes(one));
    const half = Math.max(count - others.length, Math.ceil(count / 2));
    return [...own.slice(0, half), ...others.slice(0, count - Math.min(half, own.length))];
  });
}

/** The value and the parts of it that a program can go on with, by what is written after the call. */
function partsOf(
  ts: typeof TS,
  checker: TS.TypeChecker,
  given: TS.Type
): Array<[probe: Probe, type: TS.Type, after: string]> {
  const type = checker.getNonNullableType(given);
  const parts: Array<[Probe, TS.Type, string]> = [
    ["itself", given, ""],
    ["!", type, "!"],
  ];
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never | ts.TypeFlags.Unknown)) return parts;
  const isObject = (t: TS.Type): boolean => {
    const some = checker.getNonNullableType(t);
    return some.isUnion()
      ? some.types.some(isObject)
      : (some.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0;
  };
  const first = checker.getPropertyOfType(type, "0");
  const element = first
    ? checker.getTypeOfSymbol(first)
    : checker.getIndexTypeOfType(type, ts.IndexKind.Number);
  if (element && isObject(element)) parts.push(["element", element, "![0]!"]);
  if (checker.getPropertyOfType(type, "then")) {
    const awaited = checker.getAwaitedType(type);
    if (awaited) parts.push(["awaited", awaited, "await"]);
  } else if (!element) {
    for (const property of checker.getPropertiesOfType(type)) {
      const held = checker.getTypeOfSymbol(property);
      if (!/^[a-z]\w*$/.test(property.name) || !isObject(held)) continue;
      if (held.getCallSignatures().length > 0) continue;
      parts.push(["property", held, `!.${property.name}!`]);
      break;
    }
  }
  return parts;
}

function compare(
  build: Build,
  createProgram: (files: Record<string, string>) => TS.Program,
  lib: string,
  imports: (names: Iterable<string>) => string,
  all: readonly Signature[],
  asks: string,
  checker: TS.TypeChecker,
  found: readonly Found[]
): Outcome[] {
  const { ts, transformCode } = build;
  const skipped: (Pick<Outcome, "after" | "signature" | "kind" | "type" | "call" | "probe"> & {
    at: TS.Node;
  })[] = [];
  const questions = found.flatMap(({ value, type, at }) => {
    const call =
      value.steps.reduce((on, { index, args }) => `${on}.f${index}(${args})`, value.receiver) +
      value.after;
    const sig = value.steps.map(({ index }) => all[index]);
    const about = {
      after: value.after,
      signature: sig.map(({ texts }) => texts.join("; ")).join("  then  "),
      kind: sig.map(({ kind }) => kind).join(" -> "),
    };
    return partsOf(ts, checker, type).flatMap(([probe, part, after]) => {
      const on = after === "await" ? `(await ${call}!)!` : call + after;
      const ask = { ...about, type: checker.typeToString(part, at), call: on, at };
      const own = hasMethod(ts, checker, part, asks);
      if (own === undefined) skipped.push({ ...ask, probe });
      const asked = own === undefined ? [] : [{ ...ask, probe, part, own, method: asks }];
      const inner = checker.getIndexTypeOfType(part, ts.IndexKind.Number);
      const isAnyInside = inner && inner.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never);
      if (probe !== "!" || own === undefined || isAnyInside) return asked;
      return [...asked, { ...ask, probe: "choice" as const, part, own: false, method: "which" }];
    });
  });

  const outcomes = skipped.map(
    ({ at: _, ...about }): Outcome => ({ ...about, own: false, result: "skipped", isSaid: false })
  );
  const PART = 200;
  for (let from = 0; from < questions.length; from += PART) {
    const part = questions.slice(from, from + PART);
    const names = new Set(part.flatMap(({ call }) => call.match(/\bf\d+/g) ?? []));
    const text = [
      imports([...names, asks, "which"]),
      `/** @extension */ const Own = { which(self: Money | Money[]) { return 1; } };`,
      ...part.map(({ call, method }, i) => `export const a${i} = async () => ${call}.${method}();`),
    ].join("\n");
    const program = createProgram({ "lib.ts": lib, "main.ts": text });
    const done = transformCode(text, { program, fileName: "/judge/main.ts" });
    const lines = program.getSourceFile("/judge/main.ts")!;
    const said = new Set(
      done.diagnostics.map(({ start }) => lines.getLineAndCharacterOfPosition(start).line - 2)
    );
    if (done.diagnostics.some(({ message }) => message.startsWith("Transform failed"))) {
      throw new Error(done.diagnostics[0].message);
    }
    const written = new Map<string, TS.Expression>();
    const output = ts.createSourceFile("out.ts", done.code, ts.ScriptTarget.ES2022, true);
    for (const statement of output.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      const [{ name, initializer }] = statement.declarationList.declarations;
      if (initializer && ts.isArrowFunction(initializer)) {
        written.set(name.getText(output), initializer.body as TS.Expression);
      }
    }
    part.forEach(({ at, part: type, own, method, call, ...about }, i) => {
      const { expression: callee, arguments: args } = written.get(`a${i}`) as TS.CallExpression;
      const rest = callee.getText(output);
      const chosen = ts.isIdentifier(callee) ? "import" : args.length > 0 ? "own" : undefined;
      const isSaid = said.has(i);
      const asked = { ...about, own, call: `${call}.${method}()`, isSaid };
      if (/\.f\d+\(/.test(args.length > 0 ? args[0].getText(output) : rest)) {
        outcomes.push({ ...asked, result: "dropped" });
        return;
      }
      const isRight =
        method === asks
          ? (chosen === undefined) === (own !== false)
          : chosen === (isMeantByOwn(checker, type, at) ? "own" : "import");
      const result = isRight
        ? !own && isSaid
          ? "false warning"
          : "right"
        : isSaid
          ? own
            ? "right"
            : "false warning"
          : chosen
            ? "wrong"
            : "broken";
      outcomes.push({ ...asked, result });
    });
  }
  return outcomes;
}

/** Is `Own.which`, which takes a `Money` or an array of them, the one for `type`? */
function isMeantByOwn(checker: TS.TypeChecker, type: TS.Type, at: TS.Node): boolean {
  const lib = checker.getSymbolsInScope(at, 0x200000 /* Alias */);
  const money = lib.find((s) => s.name === "money")!;
  const moneys = lib.find((s) => s.name === "moneys")!;
  const [one, many] = [money, moneys].map((s) =>
    checker.getTypeOfSymbol(checker.getAliasedSymbol(s))
  );
  const fits = (t: TS.Type): boolean =>
    t.isUnion()
      ? t.types.every(fits)
      : checker.isTypeAssignableTo(t, one) || checker.isTypeAssignableTo(t, many);
  return fits(checker.getNonNullableType(type));
}
