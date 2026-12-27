/** Which values can be passed to an extension function: what TypeScript says of the same call. */

import type * as ts from "typescript";
import { createTestProgram } from "@typesugar/test-host";
import { describe, expect, it } from "vitest";
import { receiverMatchesFirstParam } from "../src/index.js";

const DECLARED = `
interface Box<T> { value: T }
interface Labels { label?: string }
interface Marker {}
interface Id { id: number }
declare function labelled<A>(self: Labels & Box<A>): A;
declare function either<A>(self: Box<A> | readonly A[]): A;
declare function withId<A extends Id>(self: A): A;
declare function each<A extends Id>(self: readonly A[]): A;

declare function first<A>(self: Iterable<A>): A;
declare function shortest<A extends string>(self: Iterable<A>): A;
declare function flat<A extends string>(self: Iterable<Iterable<A>>): A;
declare function both<S, A>(self: S & Iterable<A>): A;
declare function lookUp<K extends string, V>(self: ReadonlyMap<K, V>): V;
declare function head<A>(self: readonly A[]): A;
declare function byName<A extends number>(self: Record<string, A>): A;
declare function byNumber<A extends string>(self: { [n: number]: A }): A;
declare function bySymbol<A extends string>(self: { [key: symbol]: A }): A;
declare function byId<A extends string>(self: { [id: \`id\${number}\`]: A }): A;
declare function run<A extends string>(self: (n: number) => A): A;
declare function make<A extends Id>(self: new () => A): A;
declare function awaited<A extends string>(self: PromiseLike<A>): A;

declare class Bag<T> { #n: number; [Symbol.iterator](): IterableIterator<T> }
declare class Words extends Bag<string> { count: number }
interface Keyed<K, V> extends Iterable<[K, V]> { size: number }
interface Names extends Iterable<string> { size: number }
declare class Stack<T> extends Array<T> { top(): T }
declare class Table<V> implements ReadonlyMap<string, V> {
  forEach(f: (value: V, key: string, map: ReadonlyMap<string, V>) => void): void;
  get(key: string): V | undefined; has(key: string): boolean; readonly size: number;
  entries(): MapIterator<[string, V]>; keys(): MapIterator<string>; values(): MapIterator<V>;
  [Symbol.iterator](): MapIterator<[string, V]>;
}

interface Functor<A> { map<B>(f: (a: A) => B): Functor<B>; extract(): A }
declare class Identity<T> { map<U>(f: (a: T) => U): Identity<U>; extract(): T }
declare class Constant<T> { map<U>(f: (a: T) => U): string; extract(): T }
declare function extracted<A extends string>(self: Functor<A>): A;

interface Groups<A> { by<K extends string>(f: (a: A) => K): Record<K, A[]> }
declare class Grouped<T> { by<K extends string>(f: (a: T) => K): Record<K, T[]> }
declare class Counted<T> { by<K extends string>(f: (a: T) => K): Record<K, number> }
declare function grouped<A extends string>(self: Groups<A>): A;
type Loop<K extends string, A> = readonly [A, Record<K, Loop<K, A>>];
interface Loops<A> { nest<K extends string>(k: K): Loop<K, A> }
declare class Looping<T> { nest<K extends string>(k: K): Loop<K, T>; more: number }
declare function looped<A extends string>(self: Loops<A>): A;
declare function patched<A extends Id>(self: Partial<A>): A;

interface Nested<A> { value: A; inner: Nested<A[]> }
declare class Nest<T> { value: T; inner: Nest<T[]> }
declare function unnested<A extends string>(self: Nested<A>): A;

declare class Secret<T> { private key: T; value: T }
declare class OpenSecret { key: string; value: string }
declare class OwnSecret extends Secret<string> { more: number }
declare function reveal<A>(self: Secret<A>): A;
interface Options<A> { fallback?: A }
declare function orElse<A>(self: Options<A>): A;

declare enum Color { red, blue }
declare namespace Sizes { const small: number }
declare class Job { id: number }
declare namespace Job { const kinds: number }
declare function byText<A>(self: Record<string, A>): A;
declare function byWord<A extends string>(self: Record<string, A>): A;
declare function box<A>(self: { value: A }): A;
declare function keyed<A extends number>(self: { [key: string]: A; a: A; b: A }): A;
declare class Listener { on(f: (g: (b: Kept, z: number) => void) => void): void; v: 1 }
declare class Kept { v: string; more: number }
interface Keep<A> { v: A }
declare function nestedCallback<A extends string, B>(self: {
  x: { on(f: (g: (b: Keep<A>, z: string) => void) => void): void } | { v: B };
  y: Keep<A>;
}): A;
declare function listen<A extends string>(self: { on(f: (a: A) => void): void }): A;
declare function merged<A>(self: { value: A; id: number }): A;
interface P<A> { b: Q<A>; v: A }
interface Q<A> { p: P<A> }
declare class R { b: S; v: number }
declare class S { p: R }
declare function stale<A extends string, B>(self: { x: P<A> | { v: B }; y: Q<A> }): A;
`;

/** Whether `value` fits the first parameter of `name`, and whether TypeScript accepts the call. */
function fits(name: string, value: string): { fits: boolean; compiles: boolean } {
  const { program, sourceFile: file } = createTestProgram(
    `${DECLARED}declare const value: ${value}; ${name}(value);`
  );
  const checker = program.getTypeChecker();
  const { expression } = file.statements.at(-1) as ts.ExpressionStatement;
  const call = expression as ts.CallExpression;
  const [signature] = checker.getTypeAtLocation(call.expression).getCallSignatures();
  const [given] = call.arguments;
  return {
    fits: receiverMatchesFirstParam(checker, checker.getTypeAtLocation(given), signature),
    compiles: program.getSemanticDiagnostics(file).length === 0,
  };
}

describe("a value and the first parameter of an extension function", () => {
  it.each([
    ["labelled", "Labels & Box<number>"],
    // `Labels` takes `Marker`, but not the whole: that has nothing in common with it.
    ["labelled", "Marker & Box<number>"],
    ["either", "Box<number> | number[]"],
    ["either", "Marker & Box<number>"],
    ["withId", "Id & Marker"],
    ["withId", "{ id: number; name: string }"],
    ["each", "readonly (Id & Marker)[]"],
    ["first", "Bag<number>"],
    ["first", "Words"],
    ["first", "Keyed<string, number>"],
    ["first", "number[]"],
    ["first", "readonly [1, 2]"],
    ["first", "string"],
    ["first", "Bag<number> | Set<number>"],
    ["shortest", "Words"],
    ["shortest", "Names"],
    ["flat", "Bag<Names>"],
    ["both", "Bag<number>"],
    ["both", "Map<string, number>"],
    ["lookUp", "Map<string, number>"],
    ["lookUp", "Table<number>"],
    ["head", "Stack<number>"],
    ["byName", "{ [key: string]: 1 | 2 }"],
    ["byName", "{ a: number; b: 1 }"],
    ["byNumber", "Record<string, string>"],
    ["byId", "Record<string, string>"],
    ["run", '(n: number) => "a"'],
    ["run", "() => string"],
    ["make", "new () => { id: number; name: string }"],
    ["awaited", "Promise<string>"],
    ["extracted", "Identity<string>"],
    ["unnested", "Nest<string>"],
    ["grouped", "Grouped<string>"],
    ["looped", "Looping<string>"],
    ["patched", "Partial<Id & { name: string }>"],
    ["reveal", "OwnSecret"],
    ["orElse", "{ fallback: number; more: string }"],
    ["orElse", "{ fallback: number } & Id"],
    ["byName", "{ a: number } & { b: 1 }"],
    ["byName", "{ [key: symbol]: number }"],
    ["bySymbol", "{ [key: string]: string }"],
    ["byNumber", "{ 0: string; a: number }"],
    ["byNumber", "string"],
    ["run", "(n: number | string) => string"],
    ["run", "<T>(n: T) => string"],
    ["run", "(...xs: number[]) => string"],
    ["listen", "{ on(f: (a: string) => void): number }"],
    ["merged", "{ value: string } & Id"],
    ["byName", "{ a: number; [Symbol.iterator]: string }"],
    ["byText", "typeof Color"],
    ["byName", "typeof Sizes"],
    ["byWord", "{ a?: string }"],
    ["byWord", "{ a: string } & { b?: string }"],
    ["byName", "{ [key: string]: number } & { brand: 1 }"],
    ["head", "readonly number[] & { readonly brand: 1 }"],
    ["keyed", "{ a: number } & { b: 1 }"],
    // The callback in `x` asks about a `Kept` for a `Keep<A>` too, turned around twice.
    ["nestedCallback", "{ x: Listener; y: Kept }"],
  ])("fit: %s(%s)", (name, value) => {
    expect(fits(name, value)).toEqual({ fits: true, compiles: true });
  });

  it.each([
    ["labelled", "Box<number> & { label: number }"],
    ["either", "Box<number> | string"],
    ["withId", "Marker"],
    ["withId", "{ id: string }"],
    ["each", "readonly Marker[]"],
    ["first", "Box<number>"],
    ["first", "number"],
    ["first", "Bag<number> | number"],
    ["first", "Bag<number> | undefined"],
    ["shortest", "Bag<number>"],
    ["shortest", "Keyed<string, string>"],
    ["flat", "Bag<Bag<number>>"],
    ["both", "Box<number>"],
    ["lookUp", "Map<number, string>"],
    ["lookUp", "Set<string>"],
    ["head", "Bag<number>"],
    ["head", "string"],
    ["head", "Uint8Array"],
    ["byName", "{ a: number; b: string }"],
    ["byName", "Bag<number>"],
    ["byNumber", "Record<string, number>"],
    ["byId", "Record<string, number>"],
    ["run", "(n: number) => number"],
    ["run", "Bag<string>"],
    ["make", "new () => Marker"],
    ["awaited", "Promise<number>"],
    ["extracted", "Identity<number>"],
    ["extracted", "Constant<string>"],
    ["unnested", "Nest<number>"],
    ["grouped", "Grouped<number>"],
    ["grouped", "Counted<string>"],
    ["looped", "Looping<number>"],
    ["patched", "Partial<{ name: string }>"],
    ["reveal", "OpenSecret"],
    ["orElse", "Id"],
    ["byName", "number[]"],
    ["byName", "readonly number[] & { readonly brand: 1 }"],
    ["byName", "string"],
    ["byName", "() => number"],
    ["byName", "Job"],
    ["byWord", "{ a?: string | null }"],
    ["byWord", "{ a: string | undefined }"],
    ["byNumber", "{ 0?: string }"],
    ["byNumber", "() => string"],
    ["run", "(x: number, y: number) => string"],
    ["box", "{ value?: string }"],
    ["byName", "{ [key: number]: string }"],
    ["byNumber", "{ 0: number }"],
    ["merged", "{ value: string } & { id: string }"],
    // The first of the two asks about an `S` inside an `R`, which isn't a `P<string>`.
    ["stale", "{ x: R; y: S }"],
  ])("don't fit: %s(%s)", (name, value) => {
    expect(fits(name, value)).toEqual({ fits: false, compiles: false });
  });
});
