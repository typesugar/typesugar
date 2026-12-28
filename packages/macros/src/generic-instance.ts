/**
 * A function that is an instance (PEP-073):
 *
 *   /** @impl *\/ export function eqSet<A>(E: Eq<A>): Eq<Set<A>>
 *
 * Its return type is its head, and its parameters are what it needs. Read from
 * the declaration, so a library's `.d.ts` gives the same answer as its source.
 */

import * as ts from "typescript";
import { isErrorType, type MacroContext } from "@typesugar/core";
import { insideImplicit } from "./implicit-names.js";
import type { Fitting } from "./instance-lookup.js";
import { boundOf, constraintOf, hasParameter, type Fit } from "./type-matching.js";
import { argumentsFor } from "./tag-agreement.js";
import { namesOne, typeclassArguments } from "./type-arguments.js";
import { isTypeReference, membersOf } from "./same-type.js";
import {
  followTypeclassSymbol,
  sameTypeclassRef,
  typeclassKeyName,
  type TypeclassRef,
} from "./typeclass-identity.js";

/** A typeclass applied to a type: what a use asks for, or what a generic instance makes or needs. */
export interface InstanceType {
  readonly typeclass: TypeclassRef;
  readonly type: ts.Type;
  /** `type` as a message writes it, where only some of its members were asked for. */
  readonly text?: string;
  /** For a use of a typeclass that is applied to several types. */
  readonly others?: OtherTypes;
}

/** The second and later types of `Conv<Metres, string>`. */
export interface OtherTypes {
  /** Undefined for one that the call doesn't say. */
  readonly types: readonly (ts.Type | undefined)[];
  /**
   * How well an instance that fits the first type fits each of these, if it fits them all.
   * `isWritten` asks for the types as if someone wrote them: a declared `Codec<Dog, undefined>`
   * has to give an `undefined`.
   */
  readonly fitsOf: (fitting: Fitting, isWritten?: boolean) => readonly Fit[] | undefined;
}

/** What a typeclass is applied to, for a message. */
export type Asked = Pick<InstanceType, "type" | "text"> & {
  readonly others?: Pick<OtherTypes, "types">;
};

/** `Eq<Set<Money>>`. */
export function soughtText(ctx: Pick<MacroContext, "typeChecker">, sought: InstanceType): string {
  return `${sought.typeclass.name}<${typesText(ctx, sought)}>`;
}

/** All that the typeclass is applied to: `Metres, string`. */
export function typesText(
  { typeChecker }: Pick<MacroContext, "typeChecker">,
  { type, text, others }: Asked
): string {
  const rest = others?.types.map((t) => (t ? typeChecker.typeToString(t) : "unknown")) ?? [];
  return [text ?? typeChecker.typeToString(type), ...rest].join(", ");
}

/** What a generic instance makes. */
export interface MadeType extends Omit<InstanceType, "others"> {
  /** The second and later types of its typeclass: `K` of `SetLike<Set<K>, K>`. */
  readonly rest: readonly ts.Type[];
}

export interface GenericInstance {
  readonly head: MadeType;
  /** The function's type parameters. */
  readonly params: readonly ts.Type[];
  /** The instance that each of its parameters takes: for one of `params`. */
  readonly needs: readonly InstanceType[];
}

/** The typeclass that `type` applies to a type (`Eq<A>`) or to several, through aliases. */
function instanceTypeOf(checker: ts.TypeChecker, type: ts.Type): MadeType | undefined {
  const start = type.aliasSymbol ?? type.symbol;
  const symbol = followTypeclassSymbol(checker, start);
  if (!symbol) return undefined;
  const typeclass = { name: typeclassKeyName(checker, start, symbol), symbol };
  const [first, ...rest] = typeclassArguments(checker, type, typeclass);
  return first && { typeclass, type: first, rest };
}

/** The first type of a head of several, as it is written. The others are found by what it gives. */
function firstArgument(written: ts.TypeNode, rest: readonly ts.Type[]): ts.TypeNode {
  if (rest.length === 0 || !isNamed(written)) return written;
  return written.typeArguments?.length === rest.length + 1 ? written.typeArguments[0] : written;
}

/** `Map<A, B>` or `import("./b.js").Map<A, B>`. */
function isNamed(node: ts.TypeNode): node is ts.TypeReferenceNode | ts.ImportTypeNode {
  return ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node);
}

/** Does nearly every type meet it? `unknown` and `{}` take a string as well as a number. */
function saysNothing(checker: ts.TypeChecker, bound: ts.Type): boolean {
  const unlike = [checker.getStringType(), checker.getNumberType()];
  return membersOf(bound).some((t) =>
    unlike.every((other) => checker.isTypeAssignableTo(other, t))
  );
}

/** Why a type parameter can't be the first type of an instance, if it can't: only its bound says for which types that is. */
function boundFault(checker: ts.TypeChecker, param: ts.Type): string | undefined {
  const name = checker.typeToString(param);
  const bound = boundOf(checker, param);
  if (!bound) return `an instance for ${name} alone would fit every type`;
  if (saysNothing(checker, bound)) {
    return `an instance for every ${name} that extends ${constraintOf(param)!.getText()} would fit nearly every type`;
  }
  return nullFault(checker, bound);
}

function nullFault(checker: ts.TypeChecker, type: ts.Type): string | undefined {
  return membersOf(type).some((t) => t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))
    ? `${checker.typeToString(type)} includes null or undefined, which TypeScript merges with that of an optional field`
    : undefined;
}

const symbolsOf = (params: readonly ts.Type[]) => params.map(({ symbol }) => symbol);

/**
 * A part of the written type that is made from a type parameter and can't be
 * compared with a type: it has no name, as `A | null` in `Pair<A, A | null>`.
 */
function namelessPart(
  checker: ts.TypeChecker,
  written: ts.TypeNode,
  params: readonly ts.Type[]
): ts.TypeNode | undefined {
  const parts = isNamed(written)
    ? (written.typeArguments ?? [])
    : ts.isTupleTypeNode(written)
      ? written.elements
      : ts.isArrayTypeNode(written)
        ? [written.elementType]
        : ts.isParenthesizedTypeNode(written) ||
            ts.isNamedTupleMember(written) ||
            ts.isOptionalTypeNode(written) ||
            ts.isRestTypeNode(written) ||
            (ts.isTypeOperatorNode(written) && written.operator === ts.SyntaxKind.ReadonlyKeyword)
          ? [written.type]
          : undefined;
  if (!parts) return namesOne(checker, written, symbolsOf(params)) ? written : undefined;
  for (const part of parts) {
    const nameless = namelessPart(checker, part, params);
    if (nameless) return nameless;
  }
  return undefined;
}

/**
 * Why an instance can't be found by `type`, the first type of a head and `written` so, if it can't.
 * `params` are the function's type parameters.
 */
function firstTypeFault(
  checker: ts.TypeChecker,
  type: ts.Type,
  written: ts.TypeNode,
  params: readonly ts.Type[]
): string | undefined {
  if (params.includes(type)) return boundFault(checker, type);
  const fault = nullFault(checker, type);
  if (fault || !namesOne(checker, written, symbolsOf(params))) return fault;
  const hasName = !!type.aliasTypeArguments || isTypeReference(type);
  const nameless = hasName
    ? namelessPart(checker, written, params)?.getText()
    : checker.typeToString(type);
  return nameless && `${nameless} has no name to find the instance by`;
}

/**
 * What the function `decl` is an instance of, or `fault`: why it can't be one
 * (TS9012), as what follows "This @impl tag can't work:". Undefined where the
 * checker has no types to tell by: the typeclass is imported from a module that
 * the host can't resolve. `isTypeclass` tells a typeclass from another generic
 * type, such as `Box<A>`; the function's own tag says that what it makes is one.
 * `named` is the typeclass that a long tag names: `Eq`,
 * above a function that makes an `Ord<Set<A>>`.
 */
export function readGenericInstance(
  checker: ts.TypeChecker,
  decl: ts.FunctionDeclaration,
  isTypeclass: (tc: TypeclassRef) => boolean,
  named?: TypeclassRef
): GenericInstance | { readonly fault: string } | undefined {
  const text = (t: ts.Type): string => checker.typeToString(t);
  const show = ({ typeclass, type }: InstanceType): string => `${typeclass.name}<${text(type)}>`;
  if (!decl.type) return { fault: "the function has no written return type" };
  // Not by the signature: about written types, the project's checker is asked in one message.
  const made = checker.getTypeFromTypeNode(decl.type);
  if (made.flags & ts.TypeFlags.Any) return undefined;
  const [as] = named ? argumentsFor(checker, made, named) : [];
  const head =
    named && as?.length
      ? { typeclass: named, type: as[0], rest: as.slice(1) }
      : instanceTypeOf(checker, made);
  if (!head) {
    return {
      fault: `the function returns ${decl.type.getText()}, not a typeclass applied to a type`,
    };
  }
  const params = (decl.typeParameters ?? []).map((p) => checker.getTypeAtLocation(p));
  const { type } = head;
  // Its bound comes from a module that the host can't resolve.
  const bound = boundOf(checker, type);
  if (bound && isErrorType(bound)) return undefined;
  const fault = firstTypeFault(checker, type, firstArgument(decl.type, head.rest), params);
  if (fault) return { fault };
  const needs: InstanceType[] = [];
  for (const param of decl.parameters) {
    if (ts.isIdentifier(param.name) && param.name.text === "this") continue;
    const filledIn = insideImplicit(param.type, checker);
    const taken = filledIn
      ? checker.getTypeFromTypeNode(filledIn)
      : checker.getTypeAtLocation(param);
    if (taken.flags & ts.TypeFlags.Any && param.type) return undefined;
    const need = instanceTypeOf(checker, taken);
    const name = param.name.getText();
    if (!need || param.dotDotDotToken) {
      return {
        fault: `the parameter ${name} isn't an instance, and nothing else can be filled in`,
      };
    }
    if (need.rest.length > 0) {
      return { fault: `the parameter ${name} takes an instance for several types` };
    }
    if (!sameTypeclassRef(need.typeclass, head.typeclass) && !isTypeclass(need.typeclass)) {
      return {
        fault: `the parameter ${name} takes ${show(need)}, and ${need.typeclass.name} has no @typeclass tag`,
      };
    }
    if (!params.includes(need.type)) {
      return {
        fault: `the parameter ${name} takes ${show(need)}, which isn't for one of the function's own type parameters`,
      };
    }
    needs.push(need);
  }
  for (const param of params) {
    if (!hasParameter(checker, type, param)) {
      return { fault: `nothing in ${text(type)} says what ${text(param)} is` };
    }
    const limit = constraintOf(param);
    if (!limit || params.includes(checker.getTypeFromTypeNode(limit))) continue;
    if (namesOne(checker, limit, symbolsOf(params))) {
      const from = namesOne(checker, limit, symbolsOf([param]))
        ? "the parameter itself"
        : "another type parameter";
      return { fault: `${text(param)} extends ${limit.getText()}, which is made from ${from}` };
    }
  }
  return { head, params, needs };
}
