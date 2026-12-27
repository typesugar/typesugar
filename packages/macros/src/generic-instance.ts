/**
 * A function that is an instance (PEP-073):
 *
 *   /** @impl *\/ export function eqSet<A>(E: Eq<A>): Eq<Set<A>>
 *
 * Its return type is its head, and its parameters are what it needs. Read from
 * the declaration, so a library's `.d.ts` gives the same answer as its source.
 */

import * as ts from "typescript";
import type { ScopeInstance } from "./instance-resolver.js";
import { constraintOf, hasParameter, membersOf, type Fit } from "./type-matching.js";
import { argumentsFor } from "./tag-agreement.js";
import { isTypeReference, typeclassArguments } from "./type-arguments.js";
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
   * How well `instance` fits each of them, if it fits them all. `isWritten` asks for the types
   * as if someone wrote them: a declared `Codec<Dog, undefined>` has to give an `undefined`.
   */
  readonly fitsOf: (instance: ScopeInstance, isWritten?: boolean) => readonly Fit[] | undefined;
}

export interface GenericInstance {
  readonly head: InstanceType;
  /** The function's type parameters. */
  readonly params: readonly ts.Type[];
  /** The instance that each of its parameters takes: for one of `params`. */
  readonly needs: readonly InstanceType[];
}

/** The typeclass that `type` applies to one type (`Eq<A>`), through aliases. */
function instanceTypeOf(checker: ts.TypeChecker, type: ts.Type): InstanceType | undefined {
  const start = type.aliasSymbol ?? type.symbol;
  const symbol = followTypeclassSymbol(checker, start);
  if (!symbol) return undefined;
  const typeclass = { name: typeclassKeyName(checker, start, symbol), symbol };
  const args = typeclassArguments(checker, type, typeclass);
  return args.length === 1 ? { typeclass, type: args[0] } : undefined;
}

/** Does `node` name one of the type parameters `params`? Asks the checker only for a name that could. */
function namesOne(checker: ts.TypeChecker, node: ts.Node, params: readonly ts.Type[]): boolean {
  return (
    (ts.isIdentifier(node) &&
      params.some(
        ({ symbol }) => symbol.name === node.text && checker.getSymbolAtLocation(node) === symbol
      )) ||
    !!ts.forEachChild(node, (child) => namesOne(checker, child, params) || undefined)
  );
}

/**
 * A part of the written type that is made from a type parameter and can't be
 * compared with a type: it has no name, as `A | null` in `Pair<A, A | null>`.
 */
function namelessPart(
  checker: ts.TypeChecker,
  written: ts.TypeNode,
  params: readonly ts.Type[]
): ts.TypeNode | undefined {
  if (!namesOne(checker, written, params)) return undefined;
  const parts =
    ts.isTypeReferenceNode(written) || ts.isImportTypeNode(written)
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
            : [written];
  for (const part of parts) {
    const nameless = part === written ? written : namelessPart(checker, part, params);
    if (nameless) return nameless;
  }
  return undefined;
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
  const signature = checker.getSignatureFromDeclaration(decl);
  const made = signature?.getReturnType();
  if (!made || made.flags & ts.TypeFlags.Any) return undefined;
  const [as] = named ? argumentsFor(checker, made, named) : [];
  const head =
    named && as?.length === 1 ? { typeclass: named, type: as[0] } : instanceTypeOf(checker, made);
  if (!head) {
    return {
      fault: `the function returns ${decl.type.getText()}, not a typeclass applied to a type`,
    };
  }
  const params = signature?.typeParameters ?? [];
  const { type } = head;
  if (params.includes(type as ts.TypeParameter)) {
    return { fault: `an instance for ${text(type)} alone would fit every type` };
  }
  if (membersOf(type).some((t) => t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined))) {
    return {
      fault: `${text(type)} includes null or undefined, which TypeScript merges with that of an optional field`,
    };
  }
  const nameless =
    params.length > 0 && !type.aliasTypeArguments && !isTypeReference(type)
      ? text(type)
      : namelessPart(checker, decl.type, params)?.getText();
  if (nameless) return { fault: `${nameless} has no name to find the instance by` };
  const needs: InstanceType[] = [];
  for (const param of decl.parameters) {
    if (ts.isIdentifier(param.name) && param.name.text === "this") continue;
    const taken = checker.getTypeAtLocation(param);
    if (taken.flags & ts.TypeFlags.Any && param.type) return undefined;
    const need = instanceTypeOf(checker, taken);
    const name = param.name.getText();
    if (!need || param.dotDotDotToken) {
      return {
        fault: `the parameter ${name} isn't an instance, and nothing else can be filled in`,
      };
    }
    if (!sameTypeclassRef(need.typeclass, head.typeclass) && !isTypeclass(need.typeclass)) {
      return {
        fault: `the parameter ${name} takes ${show(need)}, and ${need.typeclass.name} has no @typeclass tag`,
      };
    }
    if (!params.includes(need.type as ts.TypeParameter)) {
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
    if (!limit || params.includes(checker.getTypeFromTypeNode(limit) as ts.TypeParameter)) continue;
    if (namesOne(checker, limit, params)) {
      return {
        fault: `${text(param)} extends ${limit.getText()}, which is made from another type parameter`,
      };
    }
  }
  return { head, params, needs };
}
