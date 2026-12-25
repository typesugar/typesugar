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
  /** `<T>(self: T): T[]` */
  text: string;
  /** The kinds of type node that `text` is made of, for the counts. */
  kind: string;
  /** What to pass after the receiver: each is tried. */
  args: readonly string[];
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
export declare function clone<T>(self: T): "extension";
export declare function which<T>(self: T): "import";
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
export declare const functions: { v: number; clone: () => string };
export declare const box: Box<Money>;
export declare const set: Set<Money>;
`;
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
  ...["functions", "tagged", "box", "set", "text", "names"],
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
  ["keyof", (x) => `keyof (${x})`],
  ["template", (x) => `\`a\${string & (${x})}\``],
  ["function", (x) => `(a: ${x}) => void`],
  ["function, returned", (x) => `() => ${x}`],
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
  const add = (kind: string, text: string, args: readonly string[] = [""]): void =>
    void all.push({ kind, text, args });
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
  const keys = [`"v"`, `"n"`, `"clone"`, `"length"`, "0"];
  for (const [kind, write] of [...FORMS_OF_TWO, ...FORMS]) {
    const result = write("U");
    const two = `two: ${kind}`;
    add(two, `<T, U>(self: T, u: U): ${result}`, values);
    add(two, `<T, U>(self: readonly T[], ...u: U[]): ${result}`, [...values, "money, money"]);
    add(two, `<T, U extends T>(self: T, u?: U): ${result}`, ["", ...values]);
    add(two, `<T, U = T>(self: T): ${result}`);
    add(two, `<T, U = Money>(self: T): ${result}`);
    add(two, `<T, U>(self: T, f: (a: T) => U): ${result}`, makers);
    add(two, `<T, U>(self: readonly T[], f: (a: T) => U): ${result}`, makers);
    add(two, `<T, U extends readonly unknown[]>(self: T, ...u: U): ${result}`, values);
  }
  for (const [kind, write] of FORMS_OF_KEY) {
    add(`key: ${kind}`, `<T, K extends keyof T>(self: T, k: K): ${write("")}`, keys);
    add(
      `key: ${kind}`,
      `<T extends object, K extends keyof T>(self: T, k: readonly K[]): ${write("")}`,
      keys.map((k) => `[${k}]`)
    );
  }
  return all;
}

/** What is asked of the result of a call: a method of it, or of a part of it. */
export type Probe = "itself" | "!" | "element" | "property" | "awaited" | "choice";

export interface Outcome {
  probe: Probe;
  call: string;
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
   */
  result: "right" | "wrong" | "broken" | "false warning";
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
  const { getSourceFile, fileExists, readFile, directoryExists } = host;
  host.directoryExists = (name) => name === "/judge" || directoryExists!(name);
  return (files) => {
    const text = (name: string): string | undefined => files[name.replace(/^\/judge\//, "")];
    host.getCurrentDirectory = () => "/judge";
    host.fileExists = (name) => text(name) !== undefined || fileExists(name);
    host.readFile = (name) => text(name) ?? readFile(name);
    host.getSourceFile = (name, version) => {
      const own = text(name);
      if (own !== undefined) return ts.createSourceFile(name, own, version, true);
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
  /**
   * How many receivers to keep for each signature, half of them with the method in the result. A signature
   * of one type parameter whose types aren't nested gets `simple` of them.
   */
  receivers: number;
  simple: number;
  /** How many random chains of two calls to judge, and the seed for them. */
  chains?: { count: number; seed: number };
}

export function judge(build: Build, options: JudgeOptions): Tally {
  const { ts } = build;
  const createProgram = programs(build);

  // Which signatures are there? `infer` in a union can be an error, or a constraint that isn't met.
  const declare = (sig: Signature, i: number): string =>
    `export declare function f${i}${sig.text};`;
  const written = options.signatures.map(declare);
  const first = createProgram({ "sigs.ts": `${LIB}${written.join("\n")}` });
  const offset = LIB.split("\n").length - 1;
  const bad = wrongLines(ts, first, "sigs.ts");
  const usable = options.signatures.flatMap((sig, i) => (bad.has(i + offset) ? [] : [{ sig, i }]));
  const lib = LIB + written.map((line, i) => (bad.has(i + offset) ? "" : line)).join("\n");
  const imports = (names: Iterable<string>): string =>
    `import { ${[...new Set([...RECEIVERS, "Money", ...names])].join(", ")} } from "./lib";`;

  /** The cases that TypeScript accepts as plain calls, with the type of each. */
  const accepted = (cases: readonly Case[]) => {
    const calls = cases.map(({ receiver, steps }) =>
      steps.reduce((on, { index, args }) => `f${index}(${on}${args && `, ${args}`})`, receiver)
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

  const cases = usable.flatMap(({ sig, i }) =>
    sig.args.flatMap((args) =>
      RECEIVERS.map((receiver): Case => ({ receiver, steps: [{ index: i, args }] }))
    )
  );
  const one = accepted(cases);
  const outcomes: Outcome[] = [];
  const kept = keep(ts, one.checker, one.found, (index) =>
    /^(result|receiver): (?!.* of )/.test(options.signatures[index].kind)
      ? options.simple
      : options.receivers
  );
  outcomes.push(
    ...compare(build, createProgram, lib, imports, options.signatures, one.checker, kept)
  );

  if (options.chains) {
    const { count, seed } = options.chains;
    const random = randomFrom(seed);
    const pick = <A>(from: readonly A[]): A => from[random(from.length)];
    const pairs = Array.from({ length: count }, (): Case => {
      const { value } = pick(one.found);
      const { sig, i } = pick(usable);
      return { ...value, steps: [...value.steps, { index: i, args: pick(sig.args) }] };
    });
    const two = accepted(pairs);
    outcomes.push(
      ...compare(build, createProgram, lib, imports, options.signatures, two.checker, two.found)
    );
  }
  return { signatures: usable.length, outcomes };
}

interface Found {
  value: Case;
  type: TS.Type;
  at: TS.Node;
}

/**
 * Has a value of `type` a method `clone`? "in part": one of the types of a union has. Undefined if
 * nothing is known of it, as of a record, which may have a member of any name.
 */
function hasClone(
  ts: typeof TS,
  checker: TS.TypeChecker,
  given: TS.Type
): boolean | "in part" | undefined {
  const type = checker.getNonNullableType(given);
  const { Any, Unknown, Never, Instantiable } = ts.TypeFlags;
  if ((given.flags | type.flags) & (Any | Unknown | Never | Instantiable)) return undefined;
  if (type.isUnion()) {
    const parts = type.types.map((part) => hasClone(ts, checker, part));
    if (parts.every((part) => part === true)) return true;
    if (parts.includes(true) || parts.includes("in part")) return "in part";
    return parts.includes(undefined) ? undefined : false;
  }
  const apparent = checker.getApparentType(type);
  const member = checker.getPropertyOfType(apparent, "clone");
  if (!member) return checker.getIndexTypeOfType(apparent, ts.IndexKind.String) ? undefined : false;
  const held = checker.getTypeOfSymbol(member);
  if (held.flags & Any) return undefined;
  // As for any value: a field that is only a function at times is no method.
  const parts = checker.getNonNullableType(held);
  return (parts.isUnion() ? parts.types : [parts]).every((t) => t.getCallSignatures().length > 0);
}

/** Up to `countOf` receivers of each signature, those whose result has the method and others by turns. */
function keep(
  ts: typeof TS,
  checker: TS.TypeChecker,
  found: readonly Found[],
  countOf: (signature: number) => number
): Found[] {
  const bySignature = new Map<number, Found[]>();
  for (const one of found) {
    const { index } = one.value.steps[0];
    bySignature.set(index, [...(bySignature.get(index) ?? []), one]);
  }
  return [...bySignature].flatMap(([index, inOrder]) => {
    const count = countOf(index);
    // Not the first receivers each time.
    const start = index % inOrder.length;
    const all = [...inOrder.slice(start), ...inOrder.slice(0, start)];
    const own = all.filter(({ type }) => partsOf(ts, checker, type).some(([, t]) => has(t)));
    function has(type: TS.Type): boolean {
      return (hasClone(ts, checker, type) ?? false) !== false;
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
  checker: TS.TypeChecker,
  found: readonly Found[]
): Outcome[] {
  const { ts, transformCode } = build;
  const questions = found.flatMap(({ value, type, at }) => {
    const call = value.steps.reduce(
      (on, { index, args }) => `${on}.f${index}(${args})`,
      value.receiver
    );
    const sig = value.steps.map(({ index }) => all[index]);
    const about = {
      signature: sig.map(({ text }) => text).join("  then  "),
      kind: sig.map(({ kind }) => kind).join(" -> "),
    };
    return partsOf(ts, checker, type).flatMap(([probe, part, after]) => {
      const on = after === "await" ? `(await ${call}!)!` : call + after;
      const ask = { ...about, type: checker.typeToString(part, at), call: on, at };
      const own = hasClone(ts, checker, part);
      const asked = own === undefined ? [] : [{ ...ask, probe, part, own, method: "clone" }];
      const inner = checker.getIndexTypeOfType(part, ts.IndexKind.Number);
      const isAnyInside = inner && inner.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never);
      if (probe !== "!" || own === undefined || isAnyInside) return asked;
      return [...asked, { ...ask, probe: "choice" as const, part, own: false, method: "which" }];
    });
  });

  const outcomes: Outcome[] = [];
  const PART = 200;
  for (let from = 0; from < questions.length; from += PART) {
    const part = questions.slice(from, from + PART);
    const names = new Set(part.flatMap(({ call }) => call.match(/\bf\d+/g) ?? []));
    const text = [
      imports([...names, "clone", "which"]),
      `/** @extension */ const Own = { which(self: Money | Money[]) { return 1; } };`,
      ...part.map(({ call, method }, i) => `export const a${i} = async () => ${call}.${method}();`),
    ].join("\n");
    const program = createProgram({ "lib.ts": lib, "main.ts": text });
    const done = transformCode(text, { program, fileName: "/judge/main.ts" });
    const lines = program.getSourceFile("/judge/main.ts")!;
    const said = new Map<number, string[]>();
    for (const { start, message } of done.diagnostics) {
      const { line } = lines.getLineAndCharacterOfPosition(start);
      said.set(line - 2, [...(said.get(line - 2) ?? []), message]);
    }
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
      // The extension under test was never called: `f` doesn't take such a receiver as a method.
      if (/\.f\d+\(/.test(args.length > 0 ? args[0].getText(output) : rest)) return;
      const chosen = ts.isIdentifier(callee) ? "import" : args.length > 0 ? "own" : undefined;
      const messages = said.get(i) ?? [];
      const isRight =
        method === "clone"
          ? (chosen === undefined) === (own !== false)
          : chosen === (isMeantByOwn(checker, type, at) ? "own" : "import");
      const result = isRight
        ? !own && messages.length > 0
          ? "false warning"
          : "right"
        : messages.length > 0
          ? own
            ? "right"
            : "false warning"
          : chosen
            ? "wrong"
            : "broken";
      outcomes.push({ ...about, own, call: `${call}.${method}()`, result });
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
