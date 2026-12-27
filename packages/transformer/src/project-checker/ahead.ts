/**
 * What is likely to be asked next about the symbols and types that a macro gets, asked for them
 * all at once: a macro that looks into the types of some values does so for them all.
 */

import * as ts from "typescript";
import type { Api, Signature7, Sync, Symbol7, Type7 } from "./api.js";
import { type Objects, sevenOf } from "./objects.js";
import { InTheSameList, type OfOneSort } from "./prefetch.js";
import type { Questions } from "./questions.js";

const { SymbolFlags, TypeFlags } = ts;

const isA = (symbol: Symbol7, flag: ts.SymbolFlags) => ((symbol.flags as number) & flag) !== 0;
const isOf = (type: Type7, flags: ts.TypeFlags) => ((type.flags as number) & flags) !== 0;

const isAlias = (symbol: Symbol7) => isA(symbol, SymbolFlags.Alias);
/** Its type is asked for: a method is no data. */
const isData = (symbol: Symbol7) => !isA(symbol, SymbolFlags.Method);

const defined = <T>(things: readonly (T | undefined)[]): T[] => things.flatMap((t) => t ?? []);

const inEach = <A, B>(
  lists: readonly OfOneSort<A>[],
  change: (things: readonly A[]) => readonly B[]
): OfOneSort<B>[] => lists.map(({ sort, things }) => ({ sort, things: change(things) }));

/** An interface has signatures for every type argument, or for none: it is asked first. */
export const calledFor = (type: ts.Type): ts.Type => (type as ts.TypeReference).target ?? type;

/** The methods that are asked about one thing at a time. */
type OfOne<T> = {
  [M in keyof Sync.Checker]: Sync.Checker[M] extends { gen(thing: T): unknown } ? M : never;
}[keyof Sync.Checker];

export class AskingAhead {
  private readonly aliased: InTheSameList<Symbol7>;
  private readonly aliasedNext: InTheSameList<Symbol7>;
  private readonly typesOf: InTheSameList<Symbol7>;
  private readonly unionMembers: InTheSameList<Type7>;
  private readonly symbolsOfTypes: InTheSameList<Type7>;
  private readonly calls: InTheSameList<Type7>;
  private readonly properties: InTheSameList<Type7>;
  private readonly indexInfos: InTheSameList<Type7>;

  constructor(
    { process, sync }: Api,
    seven: Sync.Checker,
    private readonly questions: Questions,
    private readonly objects: Objects
  ) {
    const each =
      <T extends Symbol7 | Type7>(method: OfOne<T>) =>
      (things: readonly T[]) =>
        process.batch(...things.map((thing) => (seven[method] as unknown as Asks<T>).gen(thing)));

    this.aliased = new InTheSameList("getAliasedSymbol", each("getAliasedSymbol"), questions, {
      found: (_, symbols) =>
        this.typesOf.add({ sort: "exported", things: defined(symbols as Symbol7[]) }),
    });
    this.aliasedNext = new InTheSameList(
      "getImmediateAliasedSymbol",
      each("getImmediateAliasedSymbol"),
      questions,
      {
        // An import is often followed to its end, through the files that export it again.
        found: (_, next) =>
          this.aliasedNext.add({
            sort: "behind names",
            things: defined(next as Symbol7[]).filter(isAlias),
          }),
      }
    );
    this.typesOf = new InTheSameList(
      "getTypeOfSymbol",
      (symbols: readonly Symbol7[]) => seven.getTypeOfSymbol(symbols),
      questions,
      {
        // Whoever looks for a method in what a file imports looks in all of it, and at its functions.
        found: (symbols, types) => {
          const ofObjects = (has: (symbol: Symbol7) => boolean) =>
            (types as Type7[]).filter((t, i) => isOf(t, TypeFlags.Object) && has(symbols[i]));
          const others = ofObjects((s) => !isA(s, SymbolFlags.Property));
          this.calls.add({ sort: "of names", things: others.map(this.called) });
          this.properties.add({ sort: "imported", things: ofObjects(isAlias) });
        },
      }
    );
    this.unionMembers = new InTheSameList(
      "getTypes",
      (types: readonly Type7[]) =>
        process.batch(...types.map((t) => (t as unknown as Sync.UnionType).getTypes.gen())),
      questions
    );
    this.symbolsOfTypes = new InTheSameList(
      "getSymbol",
      (types: readonly Type7[]) => process.batch(...types.map((t) => t.getSymbol.gen())),
      questions
    );
    this.calls = new InTheSameList(
      "getSignaturesOfType",
      (types: readonly Type7[]) => {
        const { Call } = sync.SignatureKind;
        return process.batch(...types.map((t) => seven.getSignaturesOfType.gen(t, Call)));
      },
      questions,
      { rest: [ts.SignatureKind.Call] }
    );
    this.properties = new InTheSameList(
      "getPropertiesOfType",
      each("getPropertiesOfType"),
      questions
    );
    this.indexInfos = new InTheSameList(
      "getIndexInfosOfType",
      each("getIndexInfosOfType"),
      questions
    );
  }

  /** These are what the names in a file stand for. */
  names(symbols: readonly Symbol7[]): void {
    const things = symbols.filter(isAlias);
    for (const list of [this.aliased, this.aliasedNext, this.typesOf]) {
      list.add({ sort: "names", things });
    }
    this.typesOf.add({
      sort: "values",
      things: symbols.filter((s) => isA(s, SymbolFlags.Variable)),
    });
  }

  /** These are what a module exports. */
  exports(symbols: readonly Symbol7[]): void {
    this.aliased.add({ sort: "exports", things: symbols.filter(isAlias) });
  }

  /** These are the properties of one type. */
  propertiesOfType(symbols: readonly Symbol7[]): void {
    this.typesOf.add({ sort: "properties", things: symbols.filter(isData) });
  }

  /** These are the types of values. Their calls come first: a function's properties are rarely asked for. */
  types(given: readonly OfOneSort<Type7>[]): void {
    const { questions, objects } = this;
    const { checker } = objects.owner;
    const isUnion = (type: Type7) => isOf(type, TypeFlags.Union);
    this.unionMembers.add(...inEach(given, (types) => types.filter(isUnion)));
    const membersOf = (type: Type7) => questions.known<readonly Type7[]>("getTypes", [type]) ?? [];
    const structured = inEach(given, (types) =>
      [...new Set([...types, ...types.filter(isUnion).flatMap(membersOf)])].filter(
        (type) =>
          isOf(type, TypeFlags.Object | TypeFlags.Intersection) &&
          !checker.isTupleType(objects.type(type))
      )
    );
    this.symbolsOfTypes.add(...structured);
    this.calls.add(...inEach(structured, (types) => types.map(this.called)));
    const isFunction = (type: Type7) =>
      !!questions.known<readonly Signature7[]>("getSignaturesOfType", [
        this.called(type),
        ts.SignatureKind.Call,
      ])?.length;
    const others = inEach(structured, (types) => types.filter((type) => !isFunction(type)));
    this.indexInfos.add(...others);
    const withData = inEach(others, (types) =>
      types.filter((type) => !checker.isArrayType(objects.type(type)))
    );
    this.properties.add(...withData);
    const propertiesOf = (type: Type7) =>
      questions.known<readonly Symbol7[]>("getPropertiesOfType", [type]) ?? [];
    this.typesOf.add(...inEach(withData, (types) => types.flatMap(propertiesOf).filter(isData)));
  }

  private readonly called = (type: Type7): Type7 =>
    sevenOf(calledFor(this.objects.type(type))) as Type7;
}

interface Asks<T> {
  gen(thing: T): never;
}
