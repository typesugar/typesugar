/**
 * A refined value comes from a check, or says that it doesn't (PEP-069 D5,
 * BUILD-TIME ONLY).
 *
 * The contracts prover removes a check on `x: Positive` because `x` is
 * positive. That is only as good as the ways to make a `Positive`. The checked
 * ones are a refinement's `refine`, `from`, `safe` and `is`. TypeScript has
 * others that check nothing, and this reports them, over every expression of
 * a file:
 *
 * - a cast to a refined type;
 * - `any` where a refined type is expected;
 * - `++`/`--` on a refined variable (the result is an unchecked number, which
 *   TypeScript lets through).
 *
 * `unsafeRefine<T>(value)` is the way to do it on purpose. Its uses, and the
 * places that define a refinement, are recorded for `typesugar check
 * --contracts-report`.
 *
 * What it can't see is listed in the contracts guide, "What a removed check
 * trusts".
 *
 * Types are read through the checker, on the source as written; nothing here
 * depends on what a macro generates.
 */

import * as ts from "typescript";
import {
  ImportedUses,
  isSyntheticNode,
  packageNameOfFile,
  recordUncheckedRoute,
  refinedBrandOf,
  type MacroContext,
} from "@typesugar/core";

const TYPE_SYSTEM = "@typesugar/type-system";

// ---------------------------------------------------------------------------
// Which files can hold a refined value
// ---------------------------------------------------------------------------

/** Program → the files that reach a declaration of the brand (undefined: none, or all). */
const reaching = new WeakMap<ts.Program, ReadonlySet<ts.SourceFile> | "all" | "none">();

/**
 * Can `file` have a refined value in it: does it reach, through any chain of
 * imports, a file that declares the brand? It need not name a refined type
 * itself (`f(JSON.parse(s))`, where `f` takes one). A declaration that reaches
 * one through a global scope can be used anywhere, so then every file can.
 */
function canHoldRefined(program: ts.Program, file: ts.SourceFile): boolean {
  let files = reaching.get(program);
  if (files === undefined) reaching.set(program, (files = filesReachingBrand(program)));
  return files === "all" || (files !== "none" && files.has(file));
}

function filesReachingBrand(program: ts.Program): ReadonlySet<ts.SourceFile> | "all" | "none" {
  const checker = program.getTypeChecker();
  const all = program.getSourceFiles();
  const found = new Set(all.filter((f) => f.text.includes("__refined__")));
  if (found.size === 0) return "none";

  const importers = new Map<ts.SourceFile, ts.SourceFile[]>();
  for (const file of all) {
    for (const specifier of moduleSpecifiers(file)) {
      for (const d of checker.getSymbolAtLocation(specifier)?.declarations ?? []) {
        const target = d.getSourceFile();
        const list = importers.get(target);
        if (list) list.push(file);
        else importers.set(target, [file]);
      }
    }
  }
  const queue = [...found];
  while (queue.length > 0) {
    for (const importer of importers.get(queue.pop()!) ?? []) {
      if (!found.has(importer)) {
        found.add(importer);
        queue.push(importer);
      }
    }
  }
  return [...found].some(declaresGlobals) ? "all" : found;
}

/** Every module specifier in `file`: imports, re-exports, `import(...)` types and calls. */
function moduleSpecifiers(file: ts.SourceFile): readonly ts.StringLiteralLike[] {
  // What the program resolved, collected by TypeScript as it built the file.
  const { imports } = file as { imports?: readonly ts.StringLiteralLike[] };
  return (imports ?? []).filter((s) => !isSyntheticNode(s));
}

/**
 * Is `file` the module that declares the brand? It defines `unsafeRefine` and
 * the checked constructors, and its casts are how they work.
 */
function declaresBrand(file: ts.SourceFile): boolean {
  return (
    packageNameOfFile(file.fileName) === TYPE_SYSTEM &&
    file.statements.some(
      (s) =>
        ts.isVariableStatement(s) &&
        s.declarationList.declarations.some(
          (d) => ts.isIdentifier(d.name) && d.name.text === "__refined__"
        )
    )
  );
}

function declaresGlobals(file: ts.SourceFile): boolean {
  return (
    !ts.isExternalModule(file) ||
    file.statements.some((s) => (s.flags & ts.NodeFlags.GlobalAugmentation) !== 0)
  );
}

// ---------------------------------------------------------------------------
// Does a type hold a refined one
// ---------------------------------------------------------------------------

const isAny = (type: ts.Type): boolean =>
  (type.flags & ts.TypeFlags.Any) !== 0 &&
  // The type of a name TypeScript could not resolve is reported as that.
  (type as { intrinsicName?: string }).intrinsicName !== "error";

/** A value inside another: an array element, a tuple member or a property. */
interface Part {
  readonly type: ts.Type;
  /** The same part of another type, if it has one. */
  of(other: ts.Type): ts.Type | undefined;
}

class RefinedTypes {
  private readonly held = new Map<ts.Type, ts.Type | undefined>();
  private readonly holdsAny = new Map<ts.Type, boolean>();

  constructor(private readonly checker: ts.TypeChecker) {}

  /**
   * The refined type that `type` is, or holds as an array element, tuple
   * member, property or promised value (one level deep; members of a union are
   * looked through).
   */
  heldBy(type: ts.Type): ts.Type | undefined {
    if (!this.held.has(type)) {
      this.held.set(
        type,
        this.oneOf(type) ?? firstOf(this.partsOf(type), (part) => this.oneOf(part.type))
      );
    }
    return this.held.get(type);
  }

  /**
   * Would `any` reach a refined type if a value of type `from` were used as
   * `to`? The refined type it would reach.
   */
  reachedByAny(from: ts.Type, to: ts.Type): ts.Type | undefined {
    if (isAny(from)) return this.heldBy(to);
    if (!this.heldBy(to)) return undefined;
    if (from.isUnion()) return firstOf(from.types, (member) => this.reachedByAny(member, to));
    return firstOf(this.partsOf(to), (part) => {
      const refined = this.oneOf(part.type);
      const source = refined && part.of(from);
      return source && membersOf(source).some(isAny) ? refined : undefined;
    });
  }

  /**
   * Is `type` any, or something that holds one? Asked of every expression
   * before its contextual type, which costs more: most stop here.
   */
  mayHoldAny(type: ts.Type): boolean {
    let holds = this.holdsAny.get(type);
    if (holds === undefined) {
      holds =
        membersOf(type).some(isAny) ||
        firstOf(this.partsOf(type), (part) => membersOf(part.type).some(isAny) || undefined) ===
          true;
      this.holdsAny.set(type, holds);
    }
    return holds;
  }

  /** `type` itself, or the member of a union, or a type parameter's bound, that is refined. */
  private oneOf(type: ts.Type): ts.Type | undefined {
    return firstOf(membersOf(type), (member) => {
      if (refinedBrandOf(member)) return member;
      if (!(member.flags & BOUNDED)) return undefined;
      const bound = this.checker.getBaseConstraintOfType(member);
      return bound && bound !== member && membersOf(bound).some((b) => refinedBrandOf(b))
        ? member
        : undefined;
    });
  }

  private *partsOf(type: ts.Type): Iterable<Part> {
    const { checker } = this;
    for (const member of membersOf(type)) {
      const target =
        member.flags & BOUNDED ? (checker.getBaseConstraintOfType(member) ?? member) : member;
      if (!(target.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) continue;
      if (checker.isArrayType(target) || checker.isTupleType(target)) {
        const elements = checker.getTypeArguments(target as ts.TypeReference);
        for (const [i, type] of elements.entries()) {
          yield {
            type,
            of: (other) => {
              const parts =
                checker.isArrayType(other) || checker.isTupleType(other)
                  ? checker.getTypeArguments(other as ts.TypeReference)
                  : [];
              return parts[i] ?? parts[0];
            },
          };
        }
        continue;
      }
      // A function is not data that `any` came in with.
      if (target.getCallSignatures().length > 0) continue;
      const awaited = checker.getAwaitedType(target);
      if (awaited && awaited !== target) {
        yield { type: awaited, of: (other) => checker.getAwaitedType(other) };
        continue;
      }
      const index = checker.getIndexTypeOfType(target, ts.IndexKind.String);
      if (index) {
        yield {
          type: index,
          of: (other) =>
            checker.getIndexTypeOfType(other, ts.IndexKind.String) ??
            other
              .getProperties()
              .map((p) => checker.getTypeOfSymbol(p))
              .find(isAny),
        };
      }
      for (const property of checker.getPropertiesOfType(target)) {
        if (property.flags & ts.SymbolFlags.Method) continue;
        yield {
          type: checker.getTypeOfSymbol(property),
          of: (other) => {
            const same = other.getProperty(property.name);
            return same
              ? checker.getTypeOfSymbol(same)
              : checker.getIndexTypeOfType(other, ts.IndexKind.String);
          },
        };
      }
    }
  }
}

/** Types with a bound to ask about instead. */
const BOUNDED = ts.TypeFlags.TypeParameter | ts.TypeFlags.IndexedAccess;

const membersOf = (type: ts.Type): readonly ts.Type[] => (type.isUnion() ? type.types : [type]);

function firstOf<A, B>(items: Iterable<A>, f: (item: A) => B | undefined): B | undefined {
  for (const item of items) {
    const found = f(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

const typesOf = new WeakMap<ts.Program, RefinedTypes>();

function refinedTypes(program: ts.Program): RefinedTypes {
  let types = typesOf.get(program);
  if (!types) typesOf.set(program, (types = new RefinedTypes(program.getTypeChecker())));
  return types;
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

const HOW =
  "Use the refinement's .refine() (throws), .from() or .safe(), or test the value with .is(). " +
  "If you know that it holds, say so with unsafeRefine<T>(value) from " +
  `"${TYPE_SYSTEM}", which --contracts-report lists.`;

/** Report every unchecked way into a refined type in `ctx.sourceFile`. */
export function checkRefinedRoutes(ctx: MacroContext): void {
  const { program, sourceFile, typeChecker: checker } = ctx;
  if (!canHoldRefined(program, sourceFile) || declaresBrand(sourceFile)) return;
  const types = refinedTypes(program);
  const uses = new ImportedUses(checker, sourceFile, TYPE_SYSTEM, RECORDED);

  const nameOf = (type: ts.Type, held: ts.Type): string => {
    const name = checker.typeToString(type, sourceFile);
    return type === held || type.isUnion()
      ? name
      : `${name} (which holds ${checker.typeToString(held, sourceFile)})`;
  };

  const reportAny = (node: ts.Expression, expected: ts.Type, held: ts.Type): void =>
    ctx.reportError(
      node,
      `This has type any, or holds one, and is used as the refined type ${nameOf(expected, held)}, ` +
        `so nothing checks the value. The contracts prover removes checks on the strength of that ` +
        `type. ${HOW}`
    );

  /** `node` is used where its contextual type, or `expected`, is wanted. */
  const flows = (node: ts.Expression | undefined, expected?: ts.Type): void => {
    if (!node || ts.isSpreadElement(node) || ts.isOmittedExpression(node)) return;
    const inner = unwrap(node);
    // A literal's own parts are looked at one by one, but not what it spreads.
    if (ts.isArrayLiteralExpression(inner) && !inner.elements.some(ts.isSpreadElement)) return;
    if (ts.isObjectLiteralExpression(inner) && !inner.properties.some(ts.isSpreadAssignment)) {
      return;
    }
    const type = checker.getTypeAtLocation(node);
    if (!types.mayHoldAny(type)) return;
    const wanted = expected ?? checker.getContextualType(node);
    const held = wanted && types.reachedByAny(type, wanted);
    if (held) reportAny(node, wanted, held);
  };

  const cast = (node: ts.AsExpression | ts.TypeAssertion): void => {
    if (ts.isConstTypeReference(node.type)) return;
    const target = checker.getTypeFromTypeNode(node.type);
    const held = types.heldBy(target);
    if (!held) return;
    const source = checker.getTypeAtLocation(node.expression);
    if (isAny(source) || !checker.isTypeAssignableTo(source, target)) {
      ctx.reportError(
        node,
        `This casts to the refined type ${nameOf(target, held)}, which checks nothing. The ` +
          `contracts prover removes checks on the strength of that type. ${HOW}`
      );
      return;
    }
    flows(node.expression, target);
  };

  /** Spread arguments: which parameters they fill isn't known, so any may be one. */
  const spread = (call: ts.CallExpression | ts.NewExpression): void => {
    const args = call.arguments ?? [];
    const first = args.findIndex(ts.isSpreadElement);
    if (first < 0) return;
    const parameters = checker.getResolvedSignature(call)?.getParameters().slice(first) ?? [];
    for (const arg of args) {
      if (!ts.isSpreadElement(arg)) continue;
      const type = checker.getTypeAtLocation(arg.expression);
      const element = isAny(type) ? type : checker.getIndexTypeOfType(type, ts.IndexKind.Number);
      if (!element || !membersOf(element).some(isAny)) continue;
      const wanted = firstOf(parameters, (p) => {
        const parameter = checker.getTypeOfSymbolAtLocation(p, call);
        const held = types.heldBy(parameter);
        return held && { parameter, held };
      });
      if (wanted) reportAny(arg.expression, wanted.parameter, wanted.held);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      cast(node);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      for (const arg of node.arguments ?? []) flows(arg);
      spread(node);
    } else if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isBindingElement(node) ||
      ts.isPropertyAssignment(node)
    ) {
      flows(node.initializer);
    } else if (ts.isShorthandPropertyAssignment(node)) {
      const symbol = checker.getShorthandAssignmentValueSymbol(node);
      const type = symbol && checker.getTypeOfSymbolAtLocation(symbol, node.name);
      if (type && types.mayHoldAny(type)) {
        const object = checker.getContextualType(node.parent);
        const wanted = firstOf(object ? membersOf(object) : [], (m) => {
          const property = m.getProperty(node.name.text);
          return property && checker.getTypeOfSymbol(property);
        });
        const held = wanted && types.reachedByAny(type, wanted);
        if (held) reportAny(node.name, wanted, held);
      }
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) flows(element);
    } else if (ts.isReturnStatement(node) || ts.isYieldExpression(node)) {
      flows(node.expression);
    } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) {
      flows(node.body);
    } else if (ts.isJsxExpression(node) && ts.isJsxAttribute(node.parent)) {
      flows(node.expression);
    } else if (ts.isBinaryExpression(node) && isPlainAssignment(node.operatorToken.kind)) {
      flows(node.right, checker.getTypeAtLocation(node.left));
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      const type = checker.getTypeAtLocation(node.operand);
      const held = types.heldBy(type);
      if (held) {
        ctx.reportError(
          node,
          `This changes a variable of the refined type ${nameOf(type, held)} to a number that ` +
            `nothing checks. Compute the new value and refine it. ${HOW}`
        );
      }
    }
    recordRoute(ctx, uses, node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

/** `=`, `??=`, `||=`, `&&=`: the right side's value is stored as it is. */
function isPlainAssignment(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.EqualsToken ||
    kind === ts.SyntaxKind.QuestionQuestionEqualsToken ||
    kind === ts.SyntaxKind.BarBarEqualsToken ||
    kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken
  );
}

function unwrap(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node)) {
    node = node.expression;
  }
  return node;
}

// ---------------------------------------------------------------------------
// Routes to record
// ---------------------------------------------------------------------------

/** The exports whose uses the report lists. */
const RECORDED: ReadonlySet<string> = new Set([
  "unsafeRefine",
  "refinement",
  "composeRefinements",
  "Vec",
]);

/** Record `node` if it uses one of them to make a refined value unchecked, or defines a refinement. */
function recordRoute(ctx: MacroContext, uses: ImportedUses, node: ts.Node): void {
  const name = uses.at(node);
  if (!name) return;
  const { parent } = node;
  const typeOf = (call: ts.Node) =>
    ctx.typeChecker.typeToString(ctx.typeChecker.getTypeAtLocation(call), call);
  if (name === "Vec") {
    // Only `Vec.from<T, N>(array)`, which takes the length on trust.
    if (ts.isPropertyAccessExpression(parent) && isUncheckedVecFrom(ctx.typeChecker, parent)) {
      record(ctx, "Vec.from", node, typeOf(parent.parent));
    }
    return;
  }
  const called = ts.isCallExpression(parent) && parent.expression === node;
  record(ctx, name, node, called ? typeOf(parent) : undefined);
}

/** `Vec.from<T, N>(array)`: the deprecated overload with no length to check. */
function isUncheckedVecFrom(checker: ts.TypeChecker, access: ts.PropertyAccessExpression): boolean {
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.expression !== access || access.name.text !== "from") {
    return false;
  }
  const signature = checker.getResolvedSignature(call)?.declaration;
  return (
    signature !== undefined &&
    !ts.isJSDocSignature(signature) &&
    packageNameOfFile(signature.getSourceFile().fileName) === TYPE_SYSTEM &&
    signature.parameters.length === 1 &&
    signature.typeParameters?.length === 2
  );
}

function record(ctx: MacroContext, route: string, node: ts.Node, type: string | undefined): void {
  const start = node.getStart(ctx.sourceFile);
  recordUncheckedRoute(ctx.program, {
    file: ctx.sourceFile,
    start,
    length: node.end - start,
    route,
    type,
  });
}
