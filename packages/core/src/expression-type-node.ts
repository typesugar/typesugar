/**
 * A type written through an expression that has it: `(typeof b)["value"]`,
 * `ReturnType<typeof make>`.
 *
 * Code can hold a value whose type it has no name for: `make()` returns an
 * `Inner` its module doesn't export. Where an erasure asserts such a type
 * (erasure-assertion.ts), the expression it erases still leads to it. Also
 * used for a type that has a name but is long to write out (the inferred
 * type of a big object), where each read would repeat it in full.
 *
 * Each step pairs the node written with the checker's type for it, and a node
 * is used only when that type IS the wanted one (the same `ts.Type`). For a
 * name that is its declared type, not the one it is narrowed to at the
 * expression: the expansion doesn't keep every narrowing. What is narrower
 * is written out, `NonNullable<typeof o>` or `Extract<typeof u, { t: 1 }>`,
 * which means the same whether `o` and `u` are narrowed there or not.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { canonicalSymbol } from "./type-node-scope.js";

interface Spelled {
  readonly type: ts.Type;
  readonly node: () => ts.TypeNode;
}

/** How far from an expression's own type to look: `(typeof b)["value"]["x"]` is 2. */
const MAX_DEPTH = 3;
/** Types looked at per search, so a wide object type can't make it slow. */
const MAX_TYPES = 400;

/**
 * `wanted` written through one of the expressions in `location` (an
 * expression of the program), or undefined when none leads to it.
 */
export function typeNodeThroughExpression(
  program: ts.Program,
  checker: ts.TypeChecker,
  wanted: ts.Type,
  location: ts.Node
): ts.TypeNode | undefined {
  if (isSyntheticNode(location)) return undefined;
  const speller = new Speller(program, checker, location);
  let level: Spelled[] = speller.roots();
  const seen = new Set<ts.Type>();
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    for (const s of level) {
      const found = speller.match(s, wanted);
      if (found) return found;
    }
    const next: Spelled[] = [];
    for (const s of level) {
      if (seen.has(s.type)) continue;
      seen.add(s.type);
      if (seen.size > MAX_TYPES) return undefined;
      next.push(...speller.within(s));
    }
    level = next;
  }
  return undefined;
}

class Speller {
  private readonly f = ts.factory;
  constructor(
    private readonly program: ts.Program,
    private readonly checker: ts.TypeChecker,
    private readonly location: ts.Node
  ) {}

  /** The expressions in `location` that a type can be read from, outermost first. */
  roots(): Spelled[] {
    const out: Spelled[] = [];
    const visit = (n: ts.Node): void => {
      // Names bound inside a nested function or class mean nothing outside it.
      if (ts.isFunctionLike(n) || ts.isClassLike(n) || ts.isTypeNode(n)) return;
      if (ts.isExpression(n)) {
        const s = this.ofExpression(n);
        if (s) out.push(s);
      }
      ts.forEachChild(n, visit);
    };
    visit(this.location);
    return out;
  }

  /** `s`'s type as `wanted`: itself, without `null`/`undefined`, or one member of its union. */
  match(s: Spelled, wanted: ts.Type): ts.TypeNode | undefined {
    if (s.type === wanted) return s.node();
    const nonNull = this.checker.getNonNullableType(s.type);
    if (nonNull === wanted) return this.global("NonNullable", s.node());
    if (!nonNull.isUnion() || !nonNull.types.includes(wanted)) return undefined;
    const tag = this.discriminant(nonNull, wanted);
    return tag && this.global("Extract", s.node(), tag);
  }

  /** `{ t: 1 }`, when `member` is the only one of `union` whose `t` can be `1`. */
  private discriminant(union: ts.UnionType, member: ts.Type): ts.TypeNode | undefined {
    for (const property of this.checker.getPropertiesOfType(member)) {
      const type = this.checker.getTypeOfSymbol(property);
      if (!(type.isStringLiteral() || type.isNumberLiteral()) || !isIdentifierText(property.name)) {
        continue;
      }
      const others = union.types.filter((t) => t !== member);
      const differs = others.every((t) => {
        const other = this.checker.getPropertyOfType(t, property.name);
        const at = other && this.checker.getTypeOfSymbol(other);
        return at !== undefined && (at.isStringLiteral() || at.isNumberLiteral()) && at !== type;
      });
      const literal = differs ? this.checker.typeToTypeNode(type, undefined, undefined) : undefined;
      if (!literal) continue;
      return this.f.createTypeLiteralNode([
        this.f.createPropertySignature(undefined, property.name, undefined, literal),
      ]);
    }
    return undefined;
  }

  /** The types `s`'s type leads to: a property's, an element's, what calling it returns. */
  within(s: Spelled): Spelled[] {
    const type = this.checker.getNonNullableType(s.type);
    if (type !== s.type && !this.isGlobal("NonNullable")) return [];
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return [];
    const element = this.checker.getIndexInfoOfType(type, ts.IndexKind.Number);
    if (element) {
      const key = (): ts.TypeNode => this.f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
      return [
        {
          type: element.type,
          node: () => this.f.createIndexedAccessTypeNode(this.nonNullable(s), key()),
        },
      ];
    }
    const out: Spelled[] = [];
    for (const property of this.checker.getPropertiesOfType(type)) {
      const inner = this.property(s, property);
      if (inner) out.push(inner);
    }
    const returned = this.returned(s);
    if (returned) out.push(returned);
    return out;
  }

  /** `(…)["name"]`, for a public property of `s`'s type. */
  private property(s: Spelled, property: ts.Symbol): Spelled | undefined {
    const { name } = property;
    // `__@iterator@…`, `__#1@#x`: no key a type can write.
    if (!isPublic(property) || name.startsWith("__")) return undefined;
    return {
      type: this.checker.getTypeOfSymbol(property),
      node: () =>
        this.f.createIndexedAccessTypeNode(
          this.nonNullable(s),
          this.f.createLiteralTypeNode(this.f.createStringLiteral(name))
        ),
    };
  }

  private nonNullable(s: Spelled): ts.TypeNode {
    return this.checker.getNonNullableType(s.type) === s.type
      ? s.node()
      : this.global("NonNullable", s.node())!;
  }

  private ofExpression(e: ts.Expression): Spelled | undefined {
    if (ts.isParenthesizedExpression(e)) return this.ofExpression(e.expression);
    const query = this.entityName(e);
    if (query) {
      const symbol = this.checker.getSymbolAtLocation(e);
      const type =
        symbol && e.kind !== ts.SyntaxKind.ThisKeyword
          ? this.checker.getTypeOfSymbol(symbol)
          : this.checker.getTypeAtLocation(e);
      return { type, node: () => this.f.createTypeQueryNode(query()) };
    }
    if (ts.isNonNullExpression(e)) {
      const inner = this.ofExpression(e.expression);
      const type = inner && this.checker.getNonNullableType(inner.type);
      if (!inner || !type || !this.isGlobal("NonNullable")) return undefined;
      return type === inner.type
        ? inner
        : { type, node: () => this.global("NonNullable", inner.node())! };
    }
    if (ts.isAwaitExpression(e)) {
      const inner = this.ofExpression(e.expression);
      const type = inner && this.checker.getAwaitedType(inner.type);
      if (!inner || !type || !this.isGlobal("Awaited")) return undefined;
      return { type, node: () => this.global("Awaited", inner.node())! };
    }
    if (ts.isCallExpression(e)) {
      const callee = this.ofExpression(e.expression);
      return callee && this.returned(callee);
    }
    if (ts.isNewExpression(e)) {
      const ctor = this.ofExpression(e.expression);
      const signatures = ctor?.type.getConstructSignatures() ?? [];
      if (!ctor || signatures.length !== 1 || signatures[0].typeParameters?.length) {
        return undefined;
      }
      if (!this.isGlobal("InstanceType")) return undefined;
      return {
        type: signatures[0].getReturnType(),
        node: () => this.global("InstanceType", ctor.node())!,
      };
    }
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) {
      const object = this.ofExpression(e.expression);
      if (!object) return undefined;
      const holder = this.checker.getNonNullableType(object.type);
      if (holder !== object.type && !this.isGlobal("NonNullable")) return undefined;
      const property = this.checker.getPropertyOfType(holder, e.name.text);
      return property && this.property(object, property);
    }
    return undefined;
  }

  /** `ReturnType<…>` of a type with one plain (not generic) call signature. */
  private returned(callee: Spelled): Spelled | undefined {
    const signatures = this.checker.getNonNullableType(callee.type).getCallSignatures();
    if (signatures.length !== 1 || signatures[0].typeParameters?.length) return undefined;
    if (callee.type !== this.checker.getNonNullableType(callee.type)) return undefined;
    if (!this.isGlobal("ReturnType")) return undefined;
    const type = signatures[0].getReturnType();
    // A type predicate's or `this`' type depends on the call.
    if (type.flags & ts.TypeFlags.TypeParameter) return undefined;
    return { type, node: () => this.global("ReturnType", callee.node())! };
  }

  /** `a.b.c` or `this.b` as `typeof` can name it. */
  private entityName(e: ts.Expression): (() => ts.EntityName) | undefined {
    if (e.flags & ts.NodeFlags.OptionalChain) return undefined;
    if (e.kind === ts.SyntaxKind.ThisKeyword) return () => this.f.createIdentifier("this");
    if (ts.isIdentifier(e)) {
      const symbol = this.checker.getSymbolAtLocation(e);
      const { text } = e;
      // A property's name (`{ q: … }`) is an identifier too, but names no value here.
      const inScope = this.checker.resolveName(
        text,
        this.location,
        ts.SymbolFlags.Value,
        /*excludeGlobals*/ false
      );
      if (
        !symbol ||
        !inScope ||
        canonicalSymbol(this.checker, inScope) !== canonicalSymbol(this.checker, symbol)
      ) {
        return undefined;
      }
      return () => this.f.createIdentifier(text);
    }
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) {
      const left = this.entityName(e.expression);
      const name = e.name.text;
      return left && (() => this.f.createQualifiedName(left(), name));
    }
    return undefined;
  }

  /** Does `name` at the location mean the standard library's utility type? */
  private isGlobal(name: string): boolean {
    const symbol = this.checker.resolveName(name, this.location, ts.SymbolFlags.Type, false);
    return !!symbol?.declarations?.some((d) =>
      this.program.isSourceFileDefaultLibrary(d.getSourceFile())
    );
  }

  private global(name: string, ...args: ts.TypeNode[]): ts.TypeNode | undefined {
    return this.isGlobal(name) ? this.f.createTypeReferenceNode(name, args) : undefined;
  }
}

function isPublic(property: ts.Symbol): boolean {
  const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
  return (property.declarations ?? []).every((d) => !(ts.getCombinedModifierFlags(d) & hidden));
}

function isIdentifierText(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(name);
}
