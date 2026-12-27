/**
 * How a class or an interface uses its type parameters, which says when one use of it is another:
 * a `Box<Cat>` is a `Box<Dog>` if a box only gives what it holds, and a `Check<Dog>` a `Check<Cat>`
 * if a check only takes it. TypeScript finds the same out for itself, but has no way to ask for it.
 *
 * Read from the declarations of each program, all of them written by the user.
 */

import * as ts from "typescript";
import { onlySignatureOf, parametersOf, takesEither } from "./signature-parts.js";
import { isTypeReference } from "./same-type.js";

/** `"either"`: the parameter of a method, where a narrower type and a wider one both do. */
export type ParameterUse = "given" | "taken" | "either";
type Uses = readonly ReadonlySet<ParameterUse>[];

/** `use` of what is itself used as `inside`: what a function takes that is taken is given. */
function used(use: ParameterUse, inside: ParameterUse): ParameterUse {
  if (use === "either" || inside === "either") return "either";
  return use === inside ? "given" : "taken";
}

/** `type Deep<A> = { deep: Deep<A[]> }` has no end. */
const MOST_NESTED = 5;

export class ParameterUses {
  private readonly found = new Map<ts.Symbol, Set<ParameterUse>[]>();
  /** Those of `found` that nothing is added to any more. */
  private readonly settled = new Set<ts.Symbol>();
  private visited = new Set<ts.Symbol>();
  private isChanged = false;

  private constructor(
    private readonly program: ts.Program,
    private readonly checker: ts.TypeChecker
  ) {}

  private static readonly byProgram = new WeakMap<ts.Program, ParameterUses>();
  static in(program: ts.Program, checker: ts.TypeChecker): ParameterUses {
    const uses = this.byProgram.get(program) ?? new ParameterUses(program, checker);
    this.byProgram.set(program, uses);
    return uses;
  }

  /**
   * How `target` uses each of its parameters. None for one that it doesn't use, or only in a way
   * that can't be told (`{ [K in keyof A]: A[K] }`).
   */
  of(target: ts.GenericType): Uses {
    const { checker } = this;
    if (checker.isTupleType(target)) {
      const { elementFlags } = target as ts.TupleType;
      return elementFlags.map(() => new Set(["given"]));
    }
    // Declarations use one another, so each is read again until none has a new use.
    while (!this.settled.has(target.symbol)) {
      this.visited = new Set();
      this.isChanged = false;
      this.visit(target.symbol);
      if (!this.isChanged) this.visited.forEach((symbol) => this.settled.add(symbol));
    }
    return this.found.get(target.symbol)!;
  }

  /** The uses that are known by now, after one more look at the declaration. */
  private visit(symbol: ts.Symbol): Uses {
    const declared = this.checker.getDeclaredTypeOfSymbol(symbol) as ts.InterfaceType;
    const parameters = declared.typeParameters ?? [];
    const uses = this.found.get(symbol) ?? parameters.map(() => new Set<ParameterUse>());
    this.found.set(symbol, uses);
    if (this.settled.has(symbol) || this.visited.has(symbol)) return uses;
    this.visited.add(symbol);
    const add = (i: number, use: ParameterUse): void => {
      if (uses[i].has(use)) return;
      uses[i].add(use);
      this.isChanged = true;
    };
    new Reader(this.program, this.checker, symbol, parameters, add, (other) =>
      this.visit(other)
    ).members(declared, "given", 0);
    return uses;
  }
}

/** Finds the `parameters` of one declaration in its members. */
class Reader {
  private readonly seen = new Map<ts.Type, Set<ParameterUse>>();

  constructor(
    private readonly program: ts.Program,
    private readonly checker: ts.TypeChecker,
    private readonly symbol: ts.Symbol,
    private readonly parameters: readonly ts.Type[],
    private readonly add: (parameter: number, use: ParameterUse) => void,
    private readonly usesOf: (symbol: ts.Symbol) => Uses
  ) {}

  members(type: ts.Type, use: ParameterUse, depth: number): void {
    const { checker } = this;
    for (const p of type.getProperties()) this.type(checker.getTypeOfSymbol(p), use, depth);
    for (const index of checker.getIndexInfosOfType(type)) this.type(index.type, use, depth);
    for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()])
      this.signature(signature, use, depth);
  }

  private type(type: ts.Type, use: ParameterUse, depth: number): void {
    const { checker } = this;
    const parameter = this.parameters.indexOf(type);
    if (parameter >= 0) return this.add(parameter, use);
    // `this` is the declaration with its own parameters.
    if (type.flags & ts.TypeFlags.TypeParameter && type.symbol === this.symbol) {
      return this.arguments(this.symbol, this.parameters, use, depth);
    }
    const seen = this.seen.get(type) ?? new Set();
    if (seen.has(use) || depth > MOST_NESTED) return;
    this.seen.set(type, seen.add(use));
    if (type.isUnionOrIntersection()) {
      type.types.forEach((t) => this.type(t, use, depth));
    } else if (isTypeReference(type)) {
      const all = checker.getTypeArguments(type);
      if (checker.isTupleType(type)) all.forEach((t) => this.type(t, use, depth + 1));
      else this.arguments(type.target.symbol, all, use, depth);
    } else if (type.flags & ts.TypeFlags.Object && !isNamed(type)) {
      this.members(type, use, depth + 1);
    }
  }

  private arguments(
    symbol: ts.Symbol,
    all: readonly ts.Type[],
    use: ParameterUse,
    depth: number
  ): void {
    this.usesOf(symbol).forEach((uses, i) =>
      [...uses].forEach((inside) => this.type(all[i], used(use, inside), depth + 1))
    );
  }

  /** `isCallback`: a method takes it, and then what it gives can be wider or narrower. */
  private signature(
    signature: ts.Signature,
    use: ParameterUse,
    depth: number,
    isCallback = false
  ): void {
    const { checker, program } = this;
    const isEither = !isCallback && takesEither(program, signature);
    const { first, more } = parametersOf(checker, signature);
    for (const type of [...first, ...more]) {
      const callback = isEither ? onlySignatureOf(checker, type) : undefined;
      const taken = used(use, "taken");
      if (callback) this.signature(callback, taken, depth + 1, true);
      else this.type(type, isEither ? "either" : taken, depth);
    }
    const told = checker.getTypePredicateOfSignature(signature)?.type;
    if (told) this.type(told, use, depth);
    this.type(checker.getReturnTypeOfSignature(signature), isCallback ? "either" : use, depth);
  }
}

/** A class, an interface or an enum that isn't generic. */
function isNamed({ symbol }: ts.Type): boolean {
  const { Class, Interface, Enum } = ts.SymbolFlags;
  return ((symbol?.flags ?? 0) & (Class | Interface | Enum)) !== 0;
}
