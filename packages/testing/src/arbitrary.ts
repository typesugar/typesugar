/**
 * `@derive(Arbitrary)`: random value generators built from a type.
 *
 * The generator is derived from the checker's `ts.Type`, never from printed
 * type text, so every value it returns belongs to the type. A type it can't
 * build a value for (a function, a private member, a branded primitive, ...) is
 * an error at the derive, not a placeholder in the generated data.
 *
 * The type is first read into a graph of {@link Node}s, one per `ts.Type`. A
 * node used more than once becomes a local function in the output, so shared
 * and recursive types are emitted once. Recursion ends by depth: past
 * MAX_DEPTH, arrays are empty, optional parts are absent, and a union takes the
 * member that ends soonest.
 */

import * as ts from "typescript";
import { defineDeriveMacro, type DeriveTypeInfo, type MacroContext } from "@typesugar/core";
import { constStatement, dataToExpression, propertyName, runtimeRef } from "./codegen.js";

/** Recursive objects and containers inside each other before recursion ends. */
const MAX_DEPTH = 4;

/** Types inside each other. A generic type that grows as it recurses has no end. */
const MAX_NESTING = 200;

/** Different types in one generator. */
const MAX_NODES = 5000;

/** How to make a value of one type. */
type Shape =
  | { kind: "leaf"; make: () => ts.Expression }
  | { kind: "union"; members: Node[] }
  | { kind: "array" | "set"; item: Node }
  | { kind: "map"; key: Node; value: Node }
  | { kind: "tuple"; before: Node[]; optional: Node[]; rest?: Node; after: Node[] }
  | {
      kind: "object";
      fields: { name: string; value: Node; optional: boolean }[];
      index?: { key: "string" | "digit"; value: Node };
      /** Optional members never generated; an index signature's keys must avoid them. */
      absent: string[];
    };

interface Node {
  shape: Shape;
  /** Places the value is used; a node used twice is emitted as a function. */
  uses: number;
  /** Nested objects in the smallest value; Infinity if every value is endless. */
  height: number;
  /** A value can contain another value of the same node. */
  recursive: boolean;
  /** Recursive, or contains a recursive node. */
  deep: boolean;
  functionName?: string;
}

/** A type no value can be generated for; the message says where and why. */
class Unsupported extends Error {}

function isPrivate(node: ts.Declaration): boolean {
  const flags = ts.getCombinedModifierFlags(node);
  return (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !== 0;
}

/** Parts every value has: their heights bound the value's height from below. */
function requiredParts(shape: Shape): Node[] {
  if (shape.kind === "tuple") return [...shape.before, ...shape.after];
  if (shape.kind === "object") return shape.fields.filter((x) => !x.optional).map((x) => x.value);
  return [];
}

function allParts(shape: Shape): Node[] {
  switch (shape.kind) {
    case "leaf":
      return [];
    case "union":
      return shape.members;
    case "array":
    case "set":
      return [shape.item];
    case "map":
      return [shape.key, shape.value];
    case "tuple":
      return [
        ...shape.before,
        ...shape.optional,
        ...(shape.rest ? [shape.rest] : []),
        ...shape.after,
      ];
    case "object":
      return [...shape.fields.map((x) => x.value), ...(shape.index ? [shape.index.value] : [])];
  }
}

/** Reads a type into nodes. */
class TypeReader {
  readonly nodes: Node[] = [];
  private readonly byType = new Map<ts.Type, Node>();
  /** Nodes of optional parts, whose type is read without its `undefined`. */
  private readonly presentByType = new Map<ts.Type, Node>();
  private nesting = 0;

  constructor(
    private readonly ctx: MacroContext,
    private readonly checker: ts.TypeChecker
  ) {}

  read(type: ts.Type, path: string): Node {
    return this.memo(this.byType, type, path, () => this.shapeOf(type, path));
  }

  private readPresent(type: ts.Type, path: string): Node {
    if (!type.isUnion()) return this.read(type, path);
    const members = type.types.filter((t) => !(t.flags & ts.TypeFlags.Undefined));
    if (members.length === type.types.length) return this.read(type, path);
    if (members.length === 1) return this.read(members[0], path);
    return this.memo(this.presentByType, type, path, () => this.unionOf(members, path));
  }

  private memo(cache: Map<ts.Type, Node>, type: ts.Type, path: string, shape: () => Shape): Node {
    const known = cache.get(type);
    if (known) {
      known.uses++;
      return known;
    }
    if (this.nodes.length >= MAX_NODES) throw this.unsupported(type, path, "is too large");
    const node: Node = {
      // Replaced below; a recursive type finds its node here before that.
      shape: { kind: "union", members: [] },
      uses: 1,
      height: Infinity,
      recursive: false,
      deep: false,
    };
    if (this.nesting >= MAX_NESTING) {
      const start = path.length > 60 ? `${path.slice(0, 60)}…` : path;
      throw this.unsupported(type, start, `is nested more than ${MAX_NESTING} types deep`);
    }
    cache.set(type, node);
    this.nodes.push(node);
    this.nesting++;
    node.shape = shape();
    this.nesting--;
    return node;
  }

  private unsupported(type: ts.Type, path: string, why: string): Unsupported {
    return new Unsupported(`can't generate '${path}': '${this.checker.typeToString(type)}' ${why}`);
  }

  private unionOf(types: readonly ts.Type[], path: string): Shape {
    return { kind: "union", members: types.map((t) => this.read(t, path)) };
  }

  private shapeOf(type: ts.Type, path: string): Shape {
    const f = this.ctx.factory;
    const flags = type.flags;
    const leaf = (make: () => ts.Expression): Shape => ({ kind: "leaf", make });
    const data = (value: unknown) => leaf(() => dataToExpression(f, value));
    const helper = (name: string) => leaf(() => helperCall(this.ctx, name));

    // Any value will do.
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return data(undefined);
    if (flags & ts.TypeFlags.Boolean) return helper("boolean");
    if (type.isUnion()) return this.unionOf(type.types, path);
    if (type.isStringLiteral()) {
      if (!(flags & ts.TypeFlags.EnumLiteral)) return data(type.value);
      // A string enum's members accept no string literal, and the enum's name
      // may not be in scope here.
      return leaf(() => asAny(f, f.createStringLiteral(type.value)));
    }
    if (type.isNumberLiteral()) return data(type.value);
    if (flags & ts.TypeFlags.BooleanLiteral) {
      return data(this.checker.isTypeAssignableTo(type, this.checker.getTrueType()));
    }
    if (flags & ts.TypeFlags.BigIntLiteral) {
      const { negative, base10Value } = (type as ts.LiteralType).value as ts.PseudoBigInt;
      return leaf(() => {
        const literal = f.createBigIntLiteral(`${base10Value}n`);
        return negative
          ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, literal)
          : literal;
      });
    }
    if (flags & ts.TypeFlags.String) return helper("string");
    if (flags & ts.TypeFlags.Number) return helper("number");
    if (flags & ts.TypeFlags.BigInt) return helper("bigint");
    if (flags & ts.TypeFlags.Null) return data(null);
    if (flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return data(undefined);
    if (flags & ts.TypeFlags.NonPrimitive) return data({});
    if (flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))
      return this.readObject(type, path);
    throw this.unsupported(type, path, "has no generator");
  }

  private readObject(type: ts.Type, path: string): Shape {
    if (this.checker.isTupleType(type)) return this.readTuple(type as ts.TupleTypeReference, path);
    if (this.checker.isArrayType(type)) {
      const [item] = this.checker.getTypeArguments(type as ts.TypeReference);
      return { kind: "array", item: this.read(item, `${path}[]`) };
    }
    return this.readLibraryType(type, path) ?? this.readFields(type, path);
  }

  private readTuple(type: ts.TupleTypeReference, path: string): Shape {
    const shape: Shape = { kind: "tuple", before: [], optional: [], after: [] };
    this.checker.getTypeArguments(type).forEach((element, i) => {
      const at = `${path}[${i}]`;
      const kind = type.target.elementFlags[i];
      if (kind & ts.ElementFlags.Variadic) {
        throw this.unsupported(type, path, "has a generic element");
      }
      if (kind & ts.ElementFlags.Rest) shape.rest = this.read(element, at);
      else if (kind & ts.ElementFlags.Optional) shape.optional.push(this.readPresent(element, at));
      else (shape.rest ? shape.after : shape.before).push(this.read(element, at));
    });
    return shape;
  }

  /** `Date`, `Map` and `Set`: matched by name, but only as declared by TypeScript's own library. */
  private readLibraryType(type: ts.Type, path: string): Shape | undefined {
    const symbol = type.getSymbol();
    const isLibrary = symbol
      ?.getDeclarations()
      ?.some((d) => this.ctx.program.isSourceFileDefaultLibrary(d.getSourceFile()));
    if (!symbol || !isLibrary) return undefined;
    const typeArguments = () => this.checker.getTypeArguments(type as ts.TypeReference);
    switch (symbol.name) {
      case "Date":
        return { kind: "leaf", make: () => helperCall(this.ctx, "date") };
      case "Set":
      case "ReadonlySet":
        return { kind: "set", item: this.read(typeArguments()[0], `${path}[]`) };
      case "Map":
      case "ReadonlyMap": {
        const [key, value] = typeArguments();
        return {
          kind: "map",
          key: this.read(key, `${path} (key)`),
          value: this.read(value, `${path} (value)`),
        };
      }
      default:
        return undefined;
    }
  }

  private readFields(type: ts.Type, path: string): Shape {
    if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) {
      throw this.unsupported(type, path, "is a function");
    }
    const parts = type.isIntersection() ? type.types : [type];
    if (parts.some((p) => !(p.flags & ts.TypeFlags.Object))) {
      throw this.unsupported(type, path, "is not a plain object type");
    }
    const shape: Shape = { kind: "object", fields: [], absent: [] };

    // Generated string keys are letters, so they never fall under a number
    // signature, but they could match a template one.
    const signatures = this.checker.getIndexInfosOfType(type);
    const signature = (flag: ts.TypeFlags) => signatures.find((s) => s.keyType.flags & flag);
    const byString = signature(ts.TypeFlags.String);
    const byNumber = signature(ts.TypeFlags.Number);
    if (signatures.length > (byString ? 1 : 0) + (byNumber ? 1 : 0)) {
      throw this.unsupported(type, path, "has a template or symbol index signature");
    }
    const index = byString ?? byNumber;
    if (index) {
      const value = this.read(index.type, `${path}[${byString ? "string" : "number"}]`);
      shape.index = { key: byString ? "string" : "digit", value };
    }

    for (const prop of this.checker.getPropertiesOfType(type)) {
      const at = `${path}.${prop.name}`;
      const propType = this.checker.getTypeOfSymbol(prop);
      const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
      const isFunction = this.checker.getNonNullableType(propType).getCallSignatures().length > 0;
      if (optional && isFunction) {
        shape.absent.push(prop.name);
        continue;
      }
      const key = String(prop.escapedName);
      if (key.startsWith("__@")) throw this.unsupported(type, path, "has a symbol-keyed member");
      if (key.startsWith("__#") || prop.declarations?.some(isPrivate)) {
        throw this.unsupported(type, path, "has a private member");
      }
      // `x?: never` and `x?: undefined`: only absent.
      if (optional && propType.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Never)) {
        shape.absent.push(prop.name);
        continue;
      }
      const value = optional ? this.readPresent(propType, at) : this.read(propType, at);
      shape.fields.push({ name: prop.name, value, optional });
    }
    return shape;
  }
}

/** Fill in `height`, `recursive` and `deep`. */
function analyse(nodes: readonly Node[]): void {
  const heightOf = ({ shape }: Node): number => {
    if (shape.kind === "union") return Math.min(...shape.members.map((m) => m.height));
    const required = requiredParts(shape);
    return required.length === 0 ? 0 : 1 + Math.max(...required.map((p) => p.height));
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const node of nodes) {
      const height = heightOf(node);
      if (height < node.height) {
        node.height = height;
        changed = true;
      }
    }
  }
  const reachable = (from: Node): Set<Node> => {
    const seen = new Set<Node>();
    const todo = allParts(from.shape).slice();
    for (let next = todo.pop(); next; next = todo.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      todo.push(...allParts(next.shape));
    }
    return seen;
  };
  const reached = new Map<Node, Set<Node>>();
  for (const node of nodes) {
    // Every cycle passes through a node that is used twice.
    if (node.uses < 2 || node.shape.kind === "leaf") continue;
    const seen = reachable(node);
    if (!seen.has(node)) continue;
    node.recursive = true;
    reached.set(node, seen);
  }
  // The other nodes of those cycles, then everything that leads to one.
  const entries = [...reached.keys()];
  for (const node of nodes) {
    if (node.shape.kind === "leaf") continue;
    const seen = reachable(node);
    node.deep = node.recursive || entries.some((e) => seen.has(e));
    node.recursive ||= entries.some((e) => seen.has(e) && reached.get(e)!.has(node));
  }
}

function asAny(f: ts.NodeFactory, expr: ts.Expression): ts.Expression {
  return f.createAsExpression(expr, f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword));
}

/** `__arbitrary.<name>(_rng, ...args)` */
function helperCall(ctx: MacroContext, name: string, ...args: ts.Expression[]): ts.Expression {
  const f = ctx.factory;
  return f.createCallExpression(
    f.createPropertyAccessExpression(runtimeRef(ctx, "__arbitrary"), name),
    undefined,
    [f.createIdentifier("_rng"), ...args]
  );
}

/** Turns nodes into the body of the generator. */
class Emitter {
  private readonly f: ts.NodeFactory;

  constructor(private readonly ctx: MacroContext) {
    this.f = ctx.factory;
  }

  /** The statements that return a value of `root`. */
  body(root: Node, nodes: readonly Node[]): ts.Statement[] {
    const f = this.f;
    const shared = nodes.filter((n) => n.uses > 1 && n.shape.kind !== "leaf");
    shared.forEach((n, i) => (n.functionName = `_generate${i}`));
    const functions = shared.map((n) =>
      constStatement(
        f,
        n.functionName!,
        this.arrow(
          this.inline(n, 0),
          n.deep
            ? [
                f.createParameterDeclaration(
                  undefined,
                  undefined,
                  "_depth",
                  undefined,
                  f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword)
                ),
              ]
            : [],
          f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword)
        )
      )
    );
    const depth = root.deep ? [constStatement(f, "_depth", f.createNumericLiteral(MAX_DEPTH))] : [];
    return [...functions, ...depth, f.createReturnStatement(this.value(root, 0))];
  }

  private arrow(
    body: ts.Expression,
    parameters: ts.ParameterDeclaration[] = [],
    type?: ts.TypeNode
  ): ts.Expression {
    return this.f.createArrowFunction(
      undefined,
      undefined,
      parameters,
      type,
      this.f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      ts.isObjectLiteralExpression(body) || ts.isAsExpression(body)
        ? this.f.createParenthesizedExpression(body)
        : body
    );
  }

  /** A value of `node`, `used` levels of depth below the enclosing function. */
  private value(node: Node, used: number): ts.Expression {
    const f = this.f;
    if (!node.functionName) return this.inline(node, used);
    const depth = f.createIdentifier("_depth");
    const left =
      used === 0
        ? depth
        : f.createBinaryExpression(depth, ts.SyntaxKind.MinusToken, f.createNumericLiteral(used));
    return f.createCallExpression(
      f.createIdentifier(node.functionName),
      undefined,
      node.deep ? [left] : []
    );
  }

  /** `_depth > <used>` if `node` can recurse, as an argument that may be left out. */
  private more(node: Node, used: number): ts.Expression[] {
    if (!node.deep) return [];
    const f = this.f;
    return [
      f.createBinaryExpression(
        f.createIdentifier("_depth"),
        ts.SyntaxKind.GreaterThanToken,
        f.createNumericLiteral(used)
      ),
    ];
  }

  private inline(node: Node, used: number): ts.Expression {
    const { f, ctx } = this;
    const { shape } = node;
    const inside = node.recursive && shape.kind !== "union" ? used + 1 : used;
    const thunk = (n: Node) => this.arrow(this.value(n, inside));
    const emptyArray = () => f.createArrayLiteralExpression([]);
    const arrayOf = (items: Node, item: ts.Expression) =>
      items.height === Infinity
        ? emptyArray()
        : helperCall(ctx, "array", item, ...this.more(items, used));

    switch (shape.kind) {
      case "leaf":
        return shape.make();

      case "union": {
        // Shallowest first, so the ones that end the recursion are a prefix.
        const members = shape.members
          .filter((m) => m.height < Infinity)
          .sort((a, b) => a.height - b.height);
        if (members.length === 1) return this.value(members[0], used);
        const ending = members.filter((m) => m.height === members[0].height).length;
        const limit =
          node.deep && ending < members.length
            ? [
                f.createConditionalExpression(
                  this.more(node, used)[0],
                  f.createToken(ts.SyntaxKind.QuestionToken),
                  f.createNumericLiteral(members.length),
                  f.createToken(ts.SyntaxKind.ColonToken),
                  f.createNumericLiteral(ending)
                ),
              ]
            : [];
        const choices = f.createArrayLiteralExpression(members.map(thunk));
        return helperCall(ctx, "oneOf", choices, ...limit);
      }

      case "array":
        return arrayOf(shape.item, thunk(shape.item));

      case "set":
        return helperCall(ctx, "set", arrayOf(shape.item, thunk(shape.item)));

      case "map": {
        const { key, value } = shape;
        if (key.height === Infinity || value.height === Infinity) {
          return helperCall(ctx, "map", emptyArray());
        }
        const entry = f.createArrayLiteralExpression([
          this.value(key, inside),
          this.value(value, inside),
        ]);
        return helperCall(ctx, "map", arrayOf(key.deep ? key : value, this.arrow(entry)));
      }

      case "tuple": {
        const elements = shape.before.map((n) => this.value(n, inside));
        if (shape.optional.length > 0) {
          const endless = shape.optional.findIndex((n) => n.height === Infinity);
          const optional = f.createArrayLiteralExpression(
            (endless < 0 ? shape.optional : shape.optional.slice(0, endless)).map(thunk)
          );
          elements.push(
            f.createSpreadElement(
              helperCall(
                ctx,
                "prefix",
                optional,
                // A rest element can only follow all the optional ones.
                shape.rest && endless < 0
                  ? this.arrow(arrayOf(shape.rest, thunk(shape.rest)))
                  : this.arrow(emptyArray()),
                ...this.more(node, used)
              )
            )
          );
        } else if (shape.rest) {
          elements.push(f.createSpreadElement(arrayOf(shape.rest, thunk(shape.rest))));
        }
        elements.push(...shape.after.map((n) => this.value(n, inside)));
        const literal = f.createArrayLiteralExpression(elements);
        // A spread may be too long for optional elements, as far as the checker knows.
        return shape.optional.length > 0 ? asAny(f, literal) : literal;
      }

      case "object": {
        const members: ts.ObjectLiteralElementLike[] = [];
        const { index } = shape;
        if (index && index.value.height < Infinity) {
          const optional = shape.fields.filter((x) => x.optional).map((x) => x.name);
          const optionalNames = [...optional, ...shape.absent];
          members.push(
            f.createSpreadAssignment(
              helperCall(
                ctx,
                "record",
                f.createStringLiteral(index.key),
                dataToExpression(f, optionalNames),
                thunk(index.value),
                ...this.more(index.value, used)
              )
            )
          );
        }
        for (const field of shape.fields) {
          if (field.value.height === Infinity) continue;
          const property = f.createPropertyAssignment(
            // As a plain key, `__proto__` sets the prototype.
            field.name === "__proto__"
              ? f.createComputedPropertyName(f.createStringLiteral(field.name))
              : propertyName(f, field.name),
            this.value(field.value, inside)
          );
          members.push(
            field.optional
              ? f.createSpreadAssignment(
                  helperCall(
                    ctx,
                    "optional",
                    this.arrow(f.createObjectLiteralExpression([property])),
                    ...this.more(field.value, used)
                  )
                )
              : property
          );
        }
        const literal = f.createObjectLiteralExpression(members, true);
        // `Record<string, string> & { id: number }` accepts no object literal.
        return index && shape.fields.length > 0 ? asAny(f, literal) : literal;
      }
    }
  }
}

export const ArbitraryDerive = defineDeriveMacro({
  name: "Arbitrary",
  module: "@typesugar/testing",
  exportName: "Arbitrary",
  description: "Generate a random value generator (Arbitrary instance) for property-based testing",

  expand(
    ctx: MacroContext,
    target: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration,
    typeInfo: DeriveTypeInfo
  ): ts.Statement[] {
    const f = ctx.factory;
    const { name } = typeInfo;
    const fnName = `arbitrary${name}`;
    let body: ts.Statement[];
    try {
      if (typeInfo.typeParameters.length > 0) {
        throw new Unsupported(`can't generate '${name}': it is generic; derive a concrete type`);
      }
      if (!typeInfo.type) throw new Unsupported(`can't generate '${name}': its type is unknown`);
      const reader = new TypeReader(ctx, ctx.typeChecker);
      const root = reader.read(typeInfo.type, name);
      analyse(reader.nodes);
      if (root.height === Infinity) {
        const { strict, strictNullChecks = strict } = ctx.program.getCompilerOptions();
        throw new Unsupported(
          `can't generate '${name}': every value contains another, without end` +
            (strictNullChecks ? "" : " (without strictNullChecks, `| null` is not part of a type)")
        );
      }
      body = new Emitter(ctx).body(root, reader.nodes);
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      ctx.reportError(target, `@derive(Arbitrary) ${e.message}`);
      return [];
    }
    // The seeded PRNG is a runtime helper imported once per file (not a
    // top-level function emitted per derived type, which collided — TS2393).
    const seeded = runtimeRef(ctx, "__seededRandom");
    const id = (text: string) => f.createIdentifier(text);
    const typeRef = () => f.createTypeReferenceNode(name);
    const numberType = () => f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
    const exportMod = () => [f.createModifier(ts.SyntaxKind.ExportKeyword)];
    const seedDefined = () =>
      f.createBinaryExpression(
        id("seed"),
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
        f.createIdentifier("undefined")
      );

    // export function arbitraryX(seed?: number): X {
    //   const _rng = seed !== undefined ? __seededRandom(seed) : Math.random;
    //   return <value>;
    // }
    const single = f.createFunctionDeclaration(
      exportMod(),
      undefined,
      fnName,
      undefined,
      [
        f.createParameterDeclaration(
          undefined,
          undefined,
          id("seed"),
          f.createToken(ts.SyntaxKind.QuestionToken),
          numberType()
        ),
      ],
      typeRef(),
      f.createBlock(
        [
          constStatement(
            f,
            id("_rng"),
            f.createConditionalExpression(
              seedDefined(),
              f.createToken(ts.SyntaxKind.QuestionToken),
              f.createCallExpression(seeded, undefined, [id("seed")]),
              f.createToken(ts.SyntaxKind.ColonToken),
              f.createPropertyAccessExpression(f.createIdentifier("Math"), "random")
            )
          ),
          ...body,
        ],
        true
      )
    );

    // export function arbitraryXMany(count: number, seed?: number): X[] {
    //   const results: X[] = [];
    //   for (let i = 0; i < count; i++)
    //     results.push(arbitraryX(seed !== undefined ? seed + i : undefined));
    //   return results;
    // }
    const many = f.createFunctionDeclaration(
      exportMod(),
      undefined,
      `${fnName}Many`,
      undefined,
      [
        f.createParameterDeclaration(undefined, undefined, id("count"), undefined, numberType()),
        f.createParameterDeclaration(
          undefined,
          undefined,
          id("seed"),
          f.createToken(ts.SyntaxKind.QuestionToken),
          numberType()
        ),
      ],
      f.createArrayTypeNode(typeRef()),
      f.createBlock(
        [
          constStatement(
            f,
            id("results"),
            f.createArrayLiteralExpression([]),
            f.createArrayTypeNode(typeRef())
          ),
          f.createForStatement(
            f.createVariableDeclarationList(
              [
                f.createVariableDeclaration(
                  id("i"),
                  undefined,
                  undefined,
                  f.createNumericLiteral(0)
                ),
              ],
              ts.NodeFlags.Let
            ),
            f.createBinaryExpression(id("i"), ts.SyntaxKind.LessThanToken, id("count")),
            f.createPostfixUnaryExpression(id("i"), ts.SyntaxKind.PlusPlusToken),
            f.createBlock(
              [
                f.createExpressionStatement(
                  f.createCallExpression(
                    f.createPropertyAccessExpression(id("results"), "push"),
                    undefined,
                    [
                      f.createCallExpression(f.createIdentifier(fnName), undefined, [
                        f.createConditionalExpression(
                          seedDefined(),
                          f.createToken(ts.SyntaxKind.QuestionToken),
                          f.createBinaryExpression(id("seed"), ts.SyntaxKind.PlusToken, id("i")),
                          f.createToken(ts.SyntaxKind.ColonToken),
                          f.createIdentifier("undefined")
                        ),
                      ]),
                    ]
                  )
                ),
              ],
              true
            )
          ),
          f.createReturnStatement(id("results")),
        ],
        true
      )
    );

    return [single, many];
  },
});
