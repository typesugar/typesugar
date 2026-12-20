/**
 * A type written through an expression that has it: `(typeof b)["value"]`,
 * `ReturnType<typeof make>`.
 *
 * Code can hold a value whose type it has no name for: `make()` returns an
 * `Inner` its module doesn't export. Where an erasure asserts such a type
 * (erasure-assertion.ts), the expression it erases still leads to it.
 *
 * Each step pairs the node written with the checker's type for it, and a node
 * is used only when that type IS the wanted one (the same `ts.Type`).
 * `typeof x` means what `x` is narrowed to where it is written, and the
 * expansion doesn't keep every narrowing the source has. So only a plain name
 * is written with `typeof`, its properties as `(typeof x)["p"]`, which isn't
 * narrowed; and a name the source narrowed is used only where the result is
 * the same narrowed or not (`NonNullable<typeof x>`).
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { canonicalSymbol } from "./type-node-scope.js";

interface Spelled {
  /** The type as declared. */
  readonly type: ts.Type;
  /** What a name is narrowed to at the expression, when that is something else. */
  readonly narrowed?: ts.Type;
  readonly node: () => ts.TypeNode;
  /** Its private members can be read here too. */
  readonly ownMembers?: boolean;
}

/** How far from an expression's own type to look: `(typeof b)["value"]["x"]` is 2. */
const MAX_DEPTH = 3;
/** Types looked at per search, so a wide object type can't make it slow. */
const MAX_TYPES = 400;

/**
 * The type of `e` (a name, `a.b`, a plain call) written through it, whatever
 * the checker of the source says it is; undefined when it can't be, or when
 * the source narrowed it.
 */
export function typeNodeOfExpression(
  program: ts.Program,
  checker: ts.TypeChecker,
  e: ts.Expression
): ts.TypeNode | undefined {
  if (isSyntheticNode(e)) return undefined;
  const speller = new Speller(program, checker, e);
  const s = speller.ofExpression(e);
  if (!s || s.narrowed) return undefined;
  // `o.p` declared nullable and tested: `NonNullable<(typeof o)["p"]>`.
  const at = checker.getTypeAtLocation(e);
  return at.flags & ts.TypeFlags.Any ? s.node() : speller.match(s, at, true);
}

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

  /**
   * `s`'s type as `wanted`: itself, without `null`/`undefined`, or one member
   * of its union. `own` when `s` is the expression whose type `wanted` is.
   */
  match(s: Spelled, wanted: ts.Type, own = false): ts.TypeNode | undefined {
    // True of the type as declared and as narrowed, so of anything between.
    const both = (is: (t: ts.Type) => boolean): boolean =>
      is(s.type) && (!s.narrowed || is(s.narrowed));
    // `ReturnType<typeof weight>` for `weight(s)`: the signature's `2 | 1` and
    // the call's are the same type, though not always the same object. Only
    // for the expression's own type: another value typed `any`, `{}` or
    // `Readonly<P>` is no stand-in for a `P`.
    const loose = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
    const same = (t: ts.Type): boolean =>
      t === wanted ||
      (own &&
        !(t.flags & loose) &&
        !(wanted.flags & loose) &&
        this.checker.isTypeAssignableTo(t, wanted) &&
        this.checker.isTypeAssignableTo(wanted, t));
    if (both(same)) return s.node();
    const nonNull = (t: ts.Type): ts.Type => this.checker.getNonNullableType(t);
    if (both((t) => nonNull(t) === wanted)) return this.global("NonNullable", s.node());
    const declared = nonNull(s.type);
    if (!declared.isUnion() || !declared.types.includes(wanted)) return undefined;
    if (!both((t) => this.constituents(nonNull(t)).includes(wanted))) return undefined;
    const tag = this.discriminant(declared, wanted);
    return tag && this.global("Extract", s.node(), tag);
  }

  private constituents(t: ts.Type): readonly ts.Type[] {
    return t.isUnion() ? t.types : [t];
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
    if (!this.hasMembers(s)) return [];
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return [];
    const element = this.element(s, ts.IndexKind.Number);
    if (element) return [element];
    const out: Spelled[] = [];
    for (const property of this.checker.getPropertiesOfType(type)) {
      if (this.mayDependOnLocation(property)) continue;
      const inner = this.property(s, property);
      if (inner) out.push(inner);
    }
    const returned = this.returned(s);
    if (returned) out.push(returned);
    return out;
  }

  /**
   * Could `property`'s type be inferred from the very code being typed: `C["g"]`
   * in `get g() { return this.b.value; }`? A member with no type annotation, of
   * the class or object the location is in, unless it is a field whose
   * initializer uses nothing of it.
   */
  private mayDependOnLocation(property: ts.Symbol): boolean {
    const usesThis = (n: ts.Node): boolean =>
      n.kind === ts.SyntaxKind.ThisKeyword || ts.forEachChild(n, usesThis) === true;
    return (property.declarations ?? []).some((d) => {
      if ((d as ts.PropertyDeclaration).type || ts.isSourceFile(d.parent)) return false;
      let child: ts.Node = this.location;
      for (; child.parent && child.parent !== d.parent; child = child.parent);
      if (!child.parent) return false;
      return (
        child === d ||
        !(ts.isPropertyDeclaration(d) || ts.isPropertyAssignment(d)) ||
        (d.initializer !== undefined && usesThis(d.initializer))
      );
    });
  }

  /** `(…)["name"]`, for a public property of `s`'s type. */
  private property(s: Spelled, property: ts.Symbol): Spelled | undefined {
    const { name } = property;
    // `__@iterator@…`, `#x`: no key a type can write.
    if (/^(__|#)/.test(name)) return undefined;
    if (!isPublic(property) && !s.ownMembers) return undefined;
    return {
      type: this.checker.getTypeOfSymbol(property),
      node: () =>
        this.f.createIndexedAccessTypeNode(
          this.nonNullable(s),
          this.f.createLiteralTypeNode(this.f.createStringLiteral(name))
        ),
    };
  }

  /** `(…)[number]`, for a type with an index signature. */
  private element(s: Spelled, kind: ts.IndexKind): Spelled | undefined {
    const info = this.checker.getIndexInfoOfType(this.checker.getNonNullableType(s.type), kind);
    const key =
      kind === ts.IndexKind.Number ? ts.SyntaxKind.NumberKeyword : ts.SyntaxKind.StringKeyword;
    return (
      info && {
        type: info.type,
        node: () =>
          this.f.createIndexedAccessTypeNode(
            this.nonNullable(s),
            this.f.createKeywordTypeNode(key)
          ),
      }
    );
  }

  /** `(…)["name"]`: a property, or what an index signature gives for it. */
  private member(s: Spelled, name: string): Spelled | undefined {
    if (!this.hasMembers(s)) return undefined;
    const holder = this.checker.getNonNullableType(s.type);
    const property = this.checker.getPropertyOfType(holder, name);
    if (property) return this.property(s, property);
    const numeric = String(Number(name)) === name;
    return (
      (numeric ? this.element(s, ts.IndexKind.Number) : undefined) ??
      this.element(s, ts.IndexKind.String)
    );
  }

  /** Can `(…)["p"]` be read from `s`, with the same meaning narrowed or not? */
  private hasMembers(s: Spelled): boolean {
    const type = this.checker.getNonNullableType(s.type);
    if (s.narrowed && this.checker.getNonNullableType(s.narrowed) !== type) return false;
    return type === s.type || this.isGlobal("NonNullable");
  }

  private nonNullable(s: Spelled): ts.TypeNode {
    return this.checker.getNonNullableType(s.type) === s.type
      ? s.node()
      : this.global("NonNullable", s.node())!;
  }

  ofExpression(e: ts.Expression): Spelled | undefined {
    if (ts.isParenthesizedExpression(e)) return this.ofExpression(e.expression);
    if (ts.isIdentifier(e)) return this.ofName(e);
    if (e.kind === ts.SyntaxKind.ThisKeyword) return this.ofThis(e);
    if (ts.isNonNullExpression(e)) {
      const inner = this.ofExpression(e.expression);
      if (!inner || !this.hasMembers(inner)) return undefined;
      const type = this.checker.getNonNullableType(inner.type);
      return type === inner.type && !inner.narrowed
        ? inner
        : { type, node: () => this.global("NonNullable", inner.node())! };
    }
    if (ts.isAwaitExpression(e)) {
      const inner = this.ofExpression(e.expression);
      const type = inner && this.checker.getAwaitedType(inner.type);
      if (!inner || inner.narrowed || !type || !this.isGlobal("Awaited")) return undefined;
      return { type, node: () => this.global("Awaited", inner.node())! };
    }
    if (ts.isCallExpression(e)) {
      const callee = this.ofExpression(e.expression);
      return callee && this.returned(callee);
    }
    if (ts.isNewExpression(e)) {
      const ctor = this.ofExpression(e.expression);
      const signatures = ctor?.type.getConstructSignatures() ?? [];
      if (
        !ctor ||
        ctor.narrowed ||
        signatures.length !== 1 ||
        signatures[0].typeParameters?.length
      ) {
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
      return object && this.member(object, e.name.text);
    }
    if (ts.isElementAccessExpression(e)) {
      const object = this.ofExpression(e.expression);
      const key = this.checker.getTypeAtLocation(e.argumentExpression);
      if (!object) return undefined;
      if (key.isStringLiteral() || key.isNumberLiteral()) {
        return this.member(object, String(key.value));
      }
      if (!this.hasMembers(object)) return undefined;
      if (key.flags & ts.TypeFlags.Number) return this.element(object, ts.IndexKind.Number);
      if (key.flags & ts.TypeFlags.String) return this.element(object, ts.IndexKind.String);
    }
    return undefined;
  }

  /** `ReturnType<…>` of a type with one plain (not generic) call signature. */
  private returned(callee: Spelled): Spelled | undefined {
    const signatures = this.checker.getNonNullableType(callee.type).getCallSignatures();
    if (signatures.length !== 1 || signatures[0].typeParameters?.length) return undefined;
    if (callee.narrowed || callee.type !== this.checker.getNonNullableType(callee.type)) {
      return undefined;
    }
    if (!this.isGlobal("ReturnType")) return undefined;
    const type = signatures[0].getReturnType();
    // A type predicate's or `this`' type depends on the call.
    if (type.flags & ts.TypeFlags.TypeParameter) return undefined;
    return { type, node: () => this.global("ReturnType", callee.node())! };
  }

  /** `typeof x`. */
  private ofName(e: ts.Identifier): Spelled | undefined {
    const { checker } = this;
    const { text } = e;
    const symbol = ts.isShorthandPropertyAssignment(e.parent)
      ? checker.getShorthandAssignmentValueSymbol(e.parent)
      : checker.getSymbolAtLocation(e);
    // A property's name (`{ q: … }`) is an identifier too, but names no value here.
    const inScope = checker.resolveName(
      text,
      this.location,
      ts.SymbolFlags.Value,
      /*excludeGlobals*/ false
    );
    if (
      !symbol ||
      !inScope ||
      canonicalSymbol(checker, inScope) !== canonicalSymbol(checker, symbol)
    ) {
      return undefined;
    }
    const at = checker.getTypeAtLocation(e);
    const declaration = symbol.valueDeclaration;
    // `let z; z = make()`: such a variable's type is what was last assigned to
    // it, which the expansion keeps.
    const type = isEvolving(declaration) ? at : checker.getTypeOfSymbol(symbol);
    const query = (): ts.TypeNode => this.f.createTypeQueryNode(this.f.createIdentifier(text));
    if (declaration && ts.isParameter(declaration) && declaration.initializer) {
      // `b = make()` is `Box` in the body, and `Box | undefined` to a caller,
      // which is what `typeof b` means in a declaration file.
      if (checker.getNonNullableType(type) !== type || at !== type) return undefined;
      if (!this.isGlobal("NonNullable")) return undefined;
      return { type, node: () => this.global("NonNullable", query())! };
    }
    return { type, narrowed: at === type ? undefined : at, node: query };
  }

  /**
   * `this` in a class: the class by its name, `C` or `C<A>`. (`typeof this`
   * means nothing in a declaration file, which a getter that returns
   * `this.b.value` would put it in.) A private member has no type there
   * either, so where those are written it is read only if the code reads on
   * (`this.b.value.k`), as then just that result can reach one.
   */
  private ofThis(e: ts.Expression): Spelled | undefined {
    const { checker } = this;
    const container = classOfThis(e);
    const name = container?.name;
    const symbol = name && checker.getSymbolAtLocation(name);
    if (!container || !name || !symbol) return undefined;
    const inScope = checker.resolveName(name.text, this.location, ts.SymbolFlags.Type, false);
    if (!inScope || canonicalSymbol(checker, inScope) !== canonicalSymbol(checker, symbol)) {
      return undefined;
    }
    const { declaration, composite } = this.program.getCompilerOptions();
    const ownMembers = !(declaration || composite) || this.isReadFurther();
    if (isInStatic(e, container)) {
      return {
        type: checker.getTypeOfSymbol(symbol),
        node: () => this.f.createTypeQueryNode(this.f.createIdentifier(name.text)),
        ownMembers,
      };
    }
    const parameters = container.typeParameters?.map((p) => p.name.text);
    return {
      type: checker.getDeclaredTypeOfSymbol(symbol),
      node: () =>
        this.f.createTypeReferenceNode(
          name.text,
          parameters?.map((p) => this.f.createTypeReferenceNode(p))
        ),
      ownMembers,
    };
  }

  /** Is the location the object of a further `.x`, `[x]` or call? */
  private isReadFurther(): boolean {
    let child = this.location;
    while (ts.isParenthesizedExpression(child.parent) || ts.isNonNullExpression(child.parent)) {
      child = child.parent;
    }
    const { parent } = child;
    return (
      (ts.isPropertyAccessExpression(parent) ||
        ts.isElementAccessExpression(parent) ||
        ts.isCallExpression(parent)) &&
      parent.expression === child
    );
  }

  private isGlobal(name: string): boolean {
    return isStandardType(this.program, this.checker, name, this.location);
  }

  private global(name: string, ...args: ts.TypeNode[]): ts.TypeNode | undefined {
    return this.isGlobal(name) ? this.f.createTypeReferenceNode(name, args) : undefined;
  }
}

/**
 * Does `name` at `location` mean the standard library's type (`NonNullable`),
 * not one the user declared? By its declaration.
 */
export function isStandardType(
  program: ts.Program,
  checker: ts.TypeChecker,
  name: string,
  location: ts.Node
): boolean {
  const symbol = checker.resolveName(name, location, ts.SymbolFlags.Type, false);
  return !!symbol?.declarations?.some((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()));
}

/** The class that `this` at `e` is an instance of, or (in a static member) is. */
function classOfThis(e: ts.Node): ts.ClassLikeDeclaration | undefined {
  const member = memberOfThis(e);
  return member && ts.isClassLike(member.parent) ? member.parent : undefined;
}

function isInStatic(e: ts.Node, container: ts.ClassLikeDeclaration): boolean {
  const member = memberOfThis(e);
  return (
    member !== undefined &&
    member.parent === container &&
    (ts.isClassStaticBlockDeclaration(member) ||
      (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0)
  );
}

/** The class member whose `this` the one at `e` is. */
function memberOfThis(e: ts.Node): ts.ClassElement | undefined {
  for (let n = e.parent; n && !ts.isSourceFile(n); n = n.parent) {
    if (ts.isClassElement(n) && ts.isClassLike(n.parent)) return n;
    if (ts.isModuleBlock(n) || (ts.isFunctionLike(n) && !ts.isArrowFunction(n))) return undefined;
  }
  return undefined;
}

/** A variable with neither a type nor an initializer. */
function isEvolving(declaration: ts.Declaration | undefined): boolean {
  return (
    !!declaration &&
    ts.isVariableDeclaration(declaration) &&
    !declaration.type &&
    !declaration.initializer &&
    ts.isVariableStatement(declaration.parent.parent)
  );
}

function isPublic(property: ts.Symbol): boolean {
  const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
  return (property.declarations ?? []).every((d) => !(ts.getCombinedModifierFlags(d) & hidden));
}

function isIdentifierText(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(name);
}
