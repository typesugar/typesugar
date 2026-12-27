/** What a function takes, and what a list holds, place by place. */

import * as ts from "typescript";

/** The types at each place: of `(a: string, b?: number, ...more: boolean[]) => void`, or of a tuple. */
export interface Places {
  /** Those of the first places. */
  readonly first: readonly ts.Type[];
  /** How many of them have to be there. */
  readonly required: number;
  /** What is after them, any number of times. A tuple can have more after that: `[...A[], string]`. */
  readonly more: readonly ts.Type[];
  /** Is there no end? The type of `more` isn't known for `(...args: Args) => void`. */
  readonly isOpen: boolean;
}

/** Does `holds` hold for the types at each place that `a` and `b` both have? */
export function atEachPlace(
  a: Places,
  b: Places,
  holds: (a: readonly ts.Type[], b: readonly ts.Type[]) => boolean
): boolean {
  const at = ({ first, more }: Places, i: number): readonly ts.Type[] =>
    i < first.length ? [first[i]] : more;
  // The last one is for `more`.
  const count = Math.max(a.first.length, b.first.length) + 1;
  return Array.from({ length: count }, (_, i) => [at(a, i), at(b, i)] as const).every(
    ([ofA, ofB]) => ofA.length === 0 || ofB.length === 0 || holds(ofA, ofB)
  );
}

/** What an array or a tuple holds. */
export function elementsOf(checker: ts.TypeChecker, list: ts.Type): Places {
  if (!checker.isTupleType(list)) {
    const element = list.getNumberIndexType();
    return { first: [], required: 0, more: element ? [element] : [], isOpen: true };
  }
  const { elementFlags } = (list as ts.TupleTypeReference).target;
  const { Variadic, Variable, Required } = ts.ElementFlags;
  const types = checker.getTypeArguments(list as ts.TupleTypeReference);
  const end = elementFlags.findIndex((flag) => flag & Variable);
  const isOpen = end >= 0;
  const first = isOpen ? types.slice(0, end) : types.slice(0, elementFlags.length);
  const more = types.slice(first.length, elementFlags.length).flatMap((type, i) => {
    const isSpread = elementFlags[first.length + i] & Variadic;
    return isSpread ? elementsOf(checker, type).more : [type];
  });
  return {
    first,
    required: first.filter((_, i) => elementFlags[i] & Required).length,
    more,
    isOpen,
  };
}

/** What `signature` takes. `(...args: [A, string])` takes two. */
export function parametersOf(checker: ts.TypeChecker, { parameters }: ts.Signature): Places {
  const first: ts.Type[] = [];
  let required = 0;
  for (const parameter of parameters) {
    const type = checker.getTypeOfSymbol(parameter);
    const d = parameter.valueDeclaration;
    const declaration = d && ts.isParameter(d) ? d : undefined;
    if (declaration?.dotDotDotToken) {
      const rest = elementsOf(checker, type);
      return {
        ...rest,
        required: rest.required > 0 ? first.length + rest.required : required,
        first: [...first, ...rest.first],
      };
    }
    first.push(type);
    const isOptional = declaration
      ? checker.isOptionalParameter(declaration)
      : (parameter.flags & ts.SymbolFlags.Optional) !== 0;
    if (!isOptional) required = first.length;
  }
  return { first, required, more: [], isOpen: false };
}

/**
 * May what `signature` takes be narrower as well as wider than what is needed? For a method it may,
 * and for every function without `strictFunctionTypes`.
 */
export function takesEither(program: ts.Program, { declaration: d }: ts.Signature): boolean {
  if (d && (ts.isMethodDeclaration(d) || ts.isMethodSignature(d) || ts.isConstructorDeclaration(d)))
    return true;
  const { strictFunctionTypes, strict = true } = program.getCompilerOptions();
  return !(strictFunctionTypes ?? strict);
}

/** The signature of a function type that has nothing else. */
export function onlySignatureOf(checker: ts.TypeChecker, type: ts.Type): ts.Signature | undefined {
  const value = checker.getNonNullableType(type);
  const [signature, ...more] = value.isUnion() ? [] : value.getCallSignatures();
  return more.length === 0 && value.getProperties().length === 0 ? signature : undefined;
}
