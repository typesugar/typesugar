/**
 * Contract conditions are pure (PEP-069 Wave 1, BUILD-TIME ONLY).
 *
 * An impure condition is wrong twice: the program behaves differently once its
 * check is proven away or stripped by `mode`, and it means nothing as a fact
 * (`next() > 0` says nothing about the next `next()`). So a condition may read
 * and compute, and call only what is known to have no effects:
 *
 * - a function or method declared `@pure`: the decorator from
 *   `@typesugar/type-system`, or the `@pure` JSDoc tag, which is what the
 *   decorator leaves in a published `.d.ts`;
 * - a built-in on the list in `pure-builtins.ts`, resolved to its declaration
 *   in TypeScript's lib files;
 * - `old` and `comptime`, by the package that declares them.
 *
 * A function passed to such a call (`xs.every(p)`) runs too, so it must be
 * written inline, where it is checked like the rest, or be one of the above.
 *
 * Everything is decided from declarations through the checker. A callee it
 * cannot resolve is not known to be pure, and is reported.
 */

import * as ts from "typescript";
import {
  assignmentTargets,
  declaredExportOf,
  hasJsDocTag,
  isConstVariable,
  isOwnTarget,
  isStructuredClone,
  isSyntheticNode,
  recordCrossFileRead,
  type MacroContext,
} from "@typesugar/core";
import type { ContractBlockDiagnostic } from "./predicate.js";
import {
  isListedByName,
  isListedConstructor,
  isStatelessLiteral,
  listedBuiltin,
  returnsNewIterator,
  type Builtin,
} from "./pure-builtins.js";
import { ConditionTypes, unwrap, type Subject } from "./subject-type.js";

export { resultSubject, selfSubject } from "./subject-type.js";

/** Where an impurity is, and what to say about it. */
interface Impurity {
  readonly node: ts.Node;
  /** What the condition does ("assigns to `x`"). */
  readonly what: string;
  /** An unannotated getter may be pure, so it only warns (PEP-069 D2). */
  readonly severity: "error" | "warning";
}

/** Decides calls and property reads: through the checker, or by name alone. */
interface Resolver {
  /** Why this call may have effects, or undefined when it has none. */
  impureCall(call: ts.CallExpression): string | undefined;
  /** Does this `new` only build a value? */
  onlyBuilds(call: ts.NewExpression): boolean;
  /** Does this property read run a getter not known to be pure? */
  runsGetter(read: PropertyRead): boolean;
  /** Does this call run at build time, so that nothing in it runs in the check? */
  runsAtBuild(call: ts.CallExpression): boolean;
  /** Can this value be iterated again with the same result? */
  reiterable(value: ts.Expression | ts.ArrayBindingPattern): boolean;
  /** Is this place the condition's own (a local of a callback in it)? */
  owns(target: ts.Expression): boolean;
  /** Does `x instanceof type` run the type's own `Symbol.hasInstance`? */
  hasOwnInstanceTest(type: ts.Expression): boolean;
}

/** `o.p`, `o["p"]` or `{ p }` taken from `o`. */
type PropertyRead = ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.BindingElement;

function text(node: ts.Node): string {
  try {
    const t = node.getText();
    return t.length > 60 ? `${t.slice(0, 57)}...` : t;
  } catch {
    return "this expression"; // synthesized: no source text
  }
}

/** Every impurity in `root`, functions inside it included (they may be called). */
function impuritiesIn(root: ts.Node, resolver: Resolver): Impurity[] {
  const out: Impurity[] = [];
  const error = (node: ts.Node, what: string) => out.push({ node, what, severity: "error" });
  const usesUp = (node: ts.Node, value: ts.Node) =>
    error(node, `iterates ${text(value)}, which may use it up`);

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    for (const target of assignmentTargets(node)) {
      if (!resolver.owns(target)) error(node, `assigns to ${text(target)}`);
    }
    if (ts.isDeleteExpression(node)) {
      if (!resolver.owns(node.expression)) error(node, `deletes ${text(node.expression)}`);
    } else if (ts.isNewExpression(node)) {
      if (!resolver.onlyBuilds(node)) error(node, `runs a constructor (${text(node)})`);
    } else if (ts.isAwaitExpression(node)) {
      error(node, "awaits");
    } else if (ts.isYieldExpression(node)) {
      error(node, "yields");
    } else if (ts.isTaggedTemplateExpression(node)) {
      error(node, `calls the template tag ${text(node.tag)}`);
    } else if (ts.isClassLike(node)) {
      error(node, "declares a class");
    } else if (ts.isVariableDeclarationList(node) && isUsing(node)) {
      error(node, `disposes of a resource (${text(node)})`);
    } else if (ts.isCallExpression(node)) {
      if (resolver.runsAtBuild(node)) return;
      const why = resolver.impureCall(node);
      if (why) error(node, why);
    } else if (ts.isForOfStatement(node) || ts.isSpreadElement(node)) {
      if (!resolver.reiterable(node.expression)) usesUp(node, node.expression);
    } else if (ts.isArrayBindingPattern(node)) {
      const { parent } = node;
      const value = !ts.isBindingElement(parent) && parent.initializer;
      if (!resolver.reiterable(ts.isVariableDeclaration(parent) && value ? value : node)) {
        usesUp(node, value || node);
      }
    } else if (ts.isBinaryExpression(node)) {
      const { left, right, operatorToken } = node;
      if (operatorToken.kind === ts.SyntaxKind.EqualsToken && takesFromIterable(left)) {
        if (!takesFromIterable(left, "one level") || !resolver.reiterable(right)) {
          usesUp(node, right);
        }
      } else if (
        operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
        resolver.hasOwnInstanceTest(right)
      ) {
        error(node, `runs ${text(right)}'s own Symbol.hasInstance`);
      }
    } else if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node) ||
      (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent))
    ) {
      if (resolver.runsGetter(node)) {
        out.push({ node, what: `reads ${text(node)}, a getter`, severity: "warning" });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
}

function isUsing(list: ts.VariableDeclarationList): boolean {
  const kind = list.flags & ts.NodeFlags.BlockScoped;
  return kind === ts.NodeFlags.Using || kind === ts.NodeFlags.AwaitUsing;
}

/**
 * Does the assignment pattern `target` take elements from an iterable? With
 * "one level": only at its top, so that what is iterated is the value assigned.
 */
function takesFromIterable(target: ts.Expression, depth?: "one level"): boolean {
  const node = unwrap(target);
  const parts = ts.isArrayLiteralExpression(node)
    ? node.elements.map((e) => (ts.isSpreadElement(e) ? e.expression : e))
    : ts.isObjectLiteralExpression(node)
      ? node.properties.flatMap((p) => (ts.isPropertyAssignment(p) ? [p.initializer] : []))
      : [];
  const inner = parts.some((part) =>
    takesFromIterable(ts.isBinaryExpression(part) ? part.left : part)
  );
  const outer = ts.isArrayLiteralExpression(node);
  return depth ? outer && !inner : outer || inner;
}

// ---------------------------------------------------------------------------
// Through the checker (conditions in the user's source)
// ---------------------------------------------------------------------------

/**
 * `call` as the user wrote it. The checker cannot be asked about a
 * macro-generated node (CLAUDE.md), so one with no original is undefined.
 */
function inProgram(call: ts.CallExpression): ts.CallExpression | undefined {
  const original = isSyntheticNode(call) ? ts.getOriginalNode(call) : call;
  return ts.isCallExpression(original) &&
    !isSyntheticNode(original) &&
    !isSyntheticNode(original.expression)
    ? original
    : undefined;
}

const TYPE_SYSTEM = "@typesugar/type-system";

/** Is `declaration` marked `@pure` (type-system's decorator, or the JSDoc tag)? */
function isDeclaredPure(checker: ts.TypeChecker, declaration: ts.Declaration): boolean {
  if (hasJsDocTag(declaration, "pure")) {
    // On a `let` it says nothing about what the variable holds by now. (The
    // function it starts with has the variable's tags too.)
    let holder: ts.Node = declaration;
    while (ts.isExpression(holder)) holder = holder.parent;
    return !ts.isVariableDeclaration(holder) || isConstVariable(holder);
  }
  const modifiers = (declaration as { modifiers?: ts.NodeArray<ts.ModifierLike> }).modifiers;
  return (modifiers ?? []).some((m) => {
    if (!ts.isDecorator(m)) return false;
    const callee = ts.isCallExpression(m.expression) ? m.expression.expression : m.expression;
    // The transformer expands a decorator written as a plain name only, so
    // `@ns.pure` is neither checked nor left in the `.d.ts`: not a mark.
    if (!ts.isIdentifier(callee)) return false;
    const target = declaredExportOf(checker, callee);
    return target?.module === TYPE_SYSTEM && target.name === "pure";
  });
}

function checkerResolver(program: ts.Program, condition: ts.Node, subject?: Subject): Resolver {
  const checker = program.getTypeChecker();
  const types = new ConditionTypes(program, condition, subject);
  const isLib = (d: ts.Declaration) => program.isSourceFileDefaultLibrary(d.getSourceFile());
  /** Not for a lib's own. The mark is no part of the type, so the condition's file has to say it read it. */
  const isMarkedPure = (d: ts.Declaration): boolean => {
    const isPure = isDeclaredPure(checker, d);
    recordCrossFileRead(program, d.getSourceFile(), isPure ? "used" : "seen");
    return isPure;
  };

  const resolveAlias = (symbol: ts.Symbol | undefined): ts.Symbol | undefined =>
    symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

  const calls = (call: ts.CallExpression, module: string, name: string): boolean => {
    const target = declaredExportOf(checker, unwrap(call.expression));
    return target?.module === module && target.name === name;
  };

  /**
   * The property `name` of a value of `type`: one symbol for each member of a
   * union, since the value can be any of them. None when one of them lacks it.
   */
  const properties = (type: ts.Type, name: string): ts.Symbol[] => {
    const of = checker.getApparentType(checker.getNonNullableType(type));
    if (of.isUnion()) {
      const each = of.types.map((t) => properties(t, name));
      return each.some((found) => found.length === 0) ? [] : each.flat();
    }
    if (of.isIntersection()) return of.types.flatMap((t) => properties(t, name));
    const property = resolveAlias(checker.getPropertyOfType(of, name));
    return property ? [property] : [];
  };

  /** What `callee` may name. */
  const named = (callee: ts.Expression): ts.Symbol[] => {
    const name = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)
        ? callee.argumentExpression.text
        : undefined;
    if (
      name !== undefined &&
      (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))
    ) {
      const found = properties(types.typeOf(callee.expression), name);
      if (found.length > 0) return found;
    }
    const at = ts.isPropertyAccessExpression(callee) ? callee.name : callee; // `this.#p`
    const symbol = ts.isElementAccessExpression(at)
      ? undefined
      : resolveAlias(checker.getSymbolAtLocation(at));
    return symbol ? [symbol] : [];
  };

  /** What a call of `callee` may run. `chosen` is the overload the checker picks. */
  const signaturesOf = (callee: ts.Expression, chosen?: ts.Declaration) => {
    const type = checker.getNonNullableType(types.typeOf(callee));
    const parts = type.isUnion() ? type.types : [type];
    return chosen && parts.length === 1
      ? [chosen]
      : parts.flatMap((t) => {
          const signatures = t.getCallSignatures();
          return signatures.length > 0 ? signatures.map((s) => s.declaration) : [undefined];
        });
  };

  /** Is `node` a regular expression that keeps no position between calls? */
  const isStateless = (expression: ts.Expression): boolean => {
    const node = unwrap(expression);
    if (!ts.isIdentifier(node)) return isStatelessLiteral(node);
    const [declaration, ...others] =
      resolveAlias(checker.getSymbolAtLocation(node))?.declarations ?? [];
    return (
      others.length === 0 &&
      declaration !== undefined &&
      ts.isVariableDeclaration(declaration) &&
      isConstVariable(declaration) &&
      declaration.initializer !== undefined &&
      isStatelessLiteral(unwrap(declaration.initializer))
    );
  };

  /** Does `call` give the built-in what it needs to have no effect? */
  const suits = ({ needs }: Builtin, call: ts.CallExpression | undefined): boolean => {
    if (needs === undefined) return true;
    if (!call) return false; // passed by name: anything may be given to it
    const [first] = call.arguments;
    if (needs === "stateless-receiver") {
      const callee = unwrap(call.expression);
      return ts.isPropertyAccessExpression(callee) && isStateless(callee.expression);
    }
    if (needs === "new-iterator-receiver") {
      const callee = unwrap(call.expression);
      return ts.isPropertyAccessExpression(callee) && isNewIterator(callee.expression);
    }
    if (first === undefined) return true;
    if (needs === "reusable-iterable") return !mayUseUp(first);
    // A literal is a new object each time, so its position is nobody else's.
    return (
      ts.isRegularExpressionLiteral(unwrap(first)) ||
      (types.typeOf(first).flags & ts.TypeFlags.StringLike) !== 0 ||
      isStateless(first)
    );
  };

  /** Is what `callee` names, or what `call` calls, pure? */
  const isPure = (
    expression: ts.Expression,
    call?: ts.CallExpression,
    chosen?: ts.Declaration
  ): boolean => {
    const callee = unwrap(expression);
    if (ts.isConditionalExpression(callee)) {
      return isPure(callee.whenTrue, call) && isPure(callee.whenFalse, call);
    }
    if (ts.isBinaryExpression(callee)) {
      return isPure(callee.left, call) && isPure(callee.right, call); // `a ?? b`
    }
    if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) return true; // walked
    if (isStructuredClone(program, callee)) {
      return call?.arguments.length === 1; // its options can take a buffer from the value
    }
    // `@pure` may be written on any overload, on the implementation, or on the
    // variable or property that holds the function.
    const symbols = named(callee);
    const isMarked = (symbol: ts.Symbol) =>
      (symbol.declarations ?? []).some((d) => !isLib(d) && isMarkedPure(d));
    if (symbols.length > 0 && symbols.every(isMarked)) return true;

    // A user's file can merge declarations into a lib interface; what is
    // called must be the lib's own.
    const fromSubject = types.fromSubject(callee) !== undefined;
    const declarations = signaturesOf(callee, fromSubject ? undefined : chosen);
    return (
      declarations.length > 0 &&
      declarations.every((d) => {
        if (!d || ts.isJSDocSignature(d)) return false;
        if (!isLib(d)) return isMarkedPure(d);
        const builtin = listedBuiltin(d);
        return builtin !== undefined && suits(builtin, call);
      })
    );
  };

  /** May a value of `type` be called? */
  const isCallable = (type: ts.Type | undefined): boolean =>
    type !== undefined &&
    (type.isUnion() ? type.types : [type]).some((t) => t.getCallSignatures().length > 0);

  /** Does `call` take a function where `argument` is? */
  const takesFunction = (call: ts.CallExpression, argument: ts.Expression): boolean => {
    if (isCallable(checker.getContextualType(argument))) return true;
    const signatures = types.fromSubject(call.expression)?.getCallSignatures() ?? [];
    return signatures.some((signature) => {
      const parameter = signature.parameters[call.arguments.indexOf(argument)];
      return parameter && isCallable(checker.getTypeOfSymbolAtLocation(parameter, call));
    });
  };

  /** The first argument that is a function not known to be pure. */
  const impureCallback = (call: ts.CallExpression): ts.Expression | undefined =>
    call.arguments.find((argument) => {
      if (isSyntheticNode(unwrap(argument))) return false;
      const passed = types.typeOf(argument);
      const isAny = (passed.flags & ts.TypeFlags.Any) !== 0;
      if (!isCallable(passed) && !(isAny && takesFunction(call, argument))) {
        return false;
      }
      return !isPure(argument);
    });

  /** Is each member of `type` one of the lib's collections, which can be read again? */
  const isCollection = (type: ts.Type): boolean =>
    (type.isUnion() ? type.types : [type]).every((part) => {
      const members = part.isIntersection() ? part.types : [part];
      return members.some((member) => {
        const t = checker.getApparentType(member);
        if (checker.isArrayType(t) || checker.isTupleType(t)) return true;
        return (
          COLLECTIONS.has(t.symbol?.name) && (t.symbol.declarations ?? []).some((d) => isLib(d))
        );
      });
    });

  /** Is `value` an iterator made here, so that nothing else can miss what is read? */
  const isNewIterator = (value: ts.Expression): boolean => {
    const call = unwrap(value);
    if (!ts.isCallExpression(call)) return false;
    return signaturesOf(call.expression).every((d) => {
      const builtin = d && !ts.isJSDocSignature(d) && isLib(d) ? listedBuiltin(d) : undefined;
      return builtin !== undefined && returnsNewIterator(builtin);
    });
  };

  const reiterable = (value: ts.Expression): boolean =>
    isNewIterator(value) || isCollection(types.typeOf(value));

  /** Could a call that reads all of `value` leave less for the next reader? */
  const mayUseUp = (value: ts.Expression): boolean => {
    if (reiterable(value)) return false;
    const type = checker.getNonNullableType(types.typeOf(value));
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
    return (type.isUnion() ? type.types : [type]).some(
      (t) =>
        !isCollection(t) &&
        checker.getPropertiesOfType(t).some((p) => isWellKnown(p, "iterator") || p.name === "keys")
    );
  };

  /** `node`'s answer, or `otherwise` when the checker can't give one. */
  const ask = <N extends ts.Node, T>(node: N, otherwise: T, answer: (node: N) => T): T => {
    if (isSyntheticNode(node)) return otherwise;
    try {
      return answer(node);
    } catch {
      return otherwise;
    }
  };

  return {
    runsAtBuild(call) {
      const real = inProgram(call);
      return real !== undefined && calls(real, "@typesugar/macros", "comptime");
    },
    impureCall(node) {
      const callee = text(node.expression);
      const unknown = `calls ${callee}, which is not declared @pure`;
      const call = inProgram(node);
      if (!call) return unknown;
      try {
        if (calls(call, "@typesugar/contracts", "old")) return undefined;
        const chosen = checker.getResolvedSignature(call)?.declaration;
        if (
          !isPure(
            call.expression,
            call,
            chosen && !ts.isJSDocSignature(chosen) ? chosen : undefined
          )
        ) {
          return unknown;
        }
        const callback = impureCallback(call);
        return callback
          ? `passes ${text(callback)}, which is not declared @pure, to ${callee}`
          : undefined;
      } catch (e) {
        return `calls ${callee}, which could not be resolved (${(e as Error).message})`;
      }
    },
    onlyBuilds: (node) =>
      ask(node, false, () => {
        const built = checker.getResolvedSignature(node)?.declaration;
        if (!built || ts.isJSDocSignature(built) || !isLib(built)) return false;
        const args = node.arguments ?? [];
        // `new Date()` reads the clock.
        if (types.typeOf(node).symbol?.name === "Date" && args.length === 0) return false;
        return (
          isListedConstructor(built) && !args.some((a) => !ts.isSpreadElement(a) && mayUseUp(a))
        );
      }),
    // Without an answer only a warning is lost.
    runsGetter: (read) =>
      ask(read, false, () => {
        let symbols: ts.Symbol[];
        if (ts.isBindingElement(read)) {
          const name = read.propertyName ?? read.name;
          symbols =
            ts.isIdentifier(name) && !read.dotDotDotToken
              ? properties(types.typeOfPattern(read.parent), name.text)
              : [];
        } else {
          symbols = named(read);
        }
        return symbols.some((symbol) =>
          (symbol.declarations ?? []).some(
            (d) => ts.isGetAccessorDeclaration(d) && !isLib(d) && !isMarkedPure(d)
          )
        );
      }),
    reiterable: (value) =>
      ask(value, false, () =>
        ts.isArrayBindingPattern(value)
          ? isCollection(types.typeOfPattern(value))
          : reiterable(value)
      ),
    owns: (target) => ask(target, false, () => isOwnTarget(program, target, condition)),
    hasOwnInstanceTest: (type) =>
      ask(type, false, () =>
        checker
          .getPropertiesOfType(types.typeOf(type))
          .some((p) => isWellKnown(p, "hasInstance") && !(p.declarations ?? []).every(isLib))
      ),
  };
}

const COLLECTIONS: ReadonlySet<string> = new Set([
  ...["String", "Set", "ReadonlySet", "Map", "ReadonlyMap"],
]);

/** Is `property` the one named by `Symbol.<name>`? */
function isWellKnown(property: ts.Symbol, name: string): boolean {
  return String(property.escapedName).startsWith(`__@${name}`);
}

/**
 * Report every impurity in a condition (or an `@invariant` predicate).
 * Returns whether the condition is pure: only then may the prover use it.
 */
export function checkConditionPurity(
  program: ts.Program,
  condition: ts.Node,
  onDiagnostic: ContractBlockDiagnostic,
  subject?: Subject
): boolean {
  const found = impuritiesIn(condition, checkerResolver(program, condition, subject));
  for (const { node, what, severity } of found) {
    onDiagnostic(
      isSyntheticNode(node) ? condition : node,
      severity === "error"
        ? `A contract condition must be pure: this one ${what}. Its check disappears when it is ` +
            `proven or stripped, and its effect would go with it. Compute the value before the ` +
            `contract, or mark a function that has no effects @pure (from "@typesugar/type-system").`
        : `This contract condition ${what}. A getter can run any code; mark it @pure if it has ` +
            `no effects.`,
      severity
    );
  }
  return !found.some((i) => i.severity === "error");
}

/** Is `condition` pure? For a condition whose own macro reports it. */
export function isPureCondition(program: ts.Program, condition: ts.Node): boolean {
  return checkConditionPurity(program, condition, () => {});
}

/** Report through a macro's context. */
export function reportTo(ctx: MacroContext): ContractBlockDiagnostic {
  return (node, message, severity) =>
    severity === "error" ? ctx.reportError(node, message) : ctx.reportWarning(node, message);
}

// ---------------------------------------------------------------------------
// By name (`@refinement` predicates)
// ---------------------------------------------------------------------------

/**
 * A `@refinement` predicate is text in a JSDoc tag, outside the program, so
 * the checker cannot be asked about its calls. Names are enough: its free
 * names are already known to be standard globals (`prover/predicate-scope.ts`),
 * and its facts are used only for a value whose base is a primitive, so a
 * method called on `$` is one of the lib's. A function passed by name can only
 * be a standard one too, so only calls are looked at.
 */
const predicateResolver: Resolver = {
  runsAtBuild: () => false,
  impureCall: (call) => (isListedByName(call) ? undefined : `calls ${text(call.expression)}`),
  onlyBuilds: () => false,
  runsGetter: () => false,
  reiterable: () => true,
  owns: () => false,
  hasOwnInstanceTest: () => false,
};

/** What a parsed `@refinement` predicate does besides compute, or undefined. */
export function predicateImpurity(predicate: ts.Expression): string | undefined {
  return impuritiesIn(predicate, predicateResolver)[0]?.what;
}
