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
 * - a built-in on the list below, resolved to its declaration in TypeScript's
 *   lib files;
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
  isSyntheticNode,
  type MacroContext,
} from "@typesugar/core";
import type { ContractBlockDiagnostic } from "./predicate.js";

const READERS = {
  array: [
    "at",
    "concat",
    "every",
    "filter",
    "find",
    "findIndex",
    "findLast",
    "findLastIndex",
    "flat",
    "flatMap",
    "includes",
    "indexOf",
    "join",
    "lastIndexOf",
    "map",
    "reduce",
    "reduceRight",
    "slice",
    "some",
  ],
  string: [
    "at",
    "charAt",
    "charCodeAt",
    "codePointAt",
    "concat",
    "endsWith",
    "includes",
    "indexOf",
    "lastIndexOf",
    "normalize",
    "padEnd",
    "padStart",
    "repeat",
    "slice",
    "split",
    "startsWith",
    "substring",
    "toLowerCase",
    "toUpperCase",
    "trim",
    "trimEnd",
    "trimStart",
  ],
} as const;

const KEYED = ["get", "has"];
const NUMBER = ["toExponential", "toFixed", "toPrecision", "toString", "valueOf"];
const TYPED_ARRAYS = [
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
];

/** Lib interface (or global object) → its members that only compute a result. */
const PURE_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  Array: READERS.array,
  ReadonlyArray: READERS.array,
  ...Object.fromEntries(TYPED_ARRAYS.map((name) => [name, READERS.array])),
  String: READERS.string,
  Number: NUMBER,
  Map: KEYED,
  ReadonlyMap: KEYED,
  WeakMap: KEYED,
  Set: ["has"],
  ReadonlySet: ["has"],
  WeakSet: ["has"],
  ArrayConstructor: ["isArray"],
  NumberConstructor: ["isFinite", "isInteger", "isNaN", "isSafeInteger"],
  ObjectConstructor: ["entries", "hasOwn", "is", "isFrozen", "keys", "values"],
  // All of Math but `random`.
  Math: [
    ...["abs", "cbrt", "ceil", "clz32", "exp", "expm1", "floor", "fround", "hypot", "imul"],
    ...["log", "log10", "log1p", "log2", "max", "min", "pow", "round", "sign", "sqrt", "trunc"],
    ...["acos", "acosh", "asin", "asinh", "atan", "atan2", "atanh", "cos", "cosh", "sin"],
    ...["sinh", "tan", "tanh"],
  ],
  URL: ["canParse"],
};

/** Lib functions that only compute a result (`Number(x)` included). */
const PURE_GLOBALS: ReadonlySet<string> = new Set([
  "Boolean",
  "BigInt",
  "Number",
  "String",
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
]);

const PURE_METHOD_NAMES: ReadonlySet<string> = new Set(Object.values(PURE_MEMBERS).flat());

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
  /** Does this property read run a getter not known to be pure? */
  runsGetter(read: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean;
  /** Does this call run at build time, so that nothing in it runs in the check? */
  runsAtBuild(call: ts.CallExpression): boolean;
  /** Can this value be iterated again with the same result? */
  reiterable(value: ts.Expression): boolean;
}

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

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    for (const target of assignmentTargets(node)) error(node, `assigns to ${text(target)}`);
    if (ts.isDeleteExpression(node)) {
      error(node, `deletes ${text(node.expression)}`);
    } else if (ts.isNewExpression(node)) {
      error(node, `runs a constructor (${text(node)})`);
    } else if (ts.isAwaitExpression(node)) {
      error(node, "awaits");
    } else if (ts.isYieldExpression(node)) {
      error(node, "yields");
    } else if (ts.isTaggedTemplateExpression(node)) {
      error(node, `calls the template tag ${text(node.tag)}`);
    } else if (ts.isClassLike(node)) {
      error(node, "declares a class");
    } else if (ts.isCallExpression(node)) {
      if (resolver.runsAtBuild(node)) return;
      const why = resolver.impureCall(node);
      if (why) error(node, why);
    } else if (
      (ts.isForOfStatement(node) || ts.isSpreadElement(node)) &&
      !resolver.reiterable(node.expression)
    ) {
      error(node, `iterates ${text(node.expression)}, which may use it up`);
    } else if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      resolver.runsGetter(node)
    ) {
      out.push({ node, what: `reads ${text(node)}, a getter`, severity: "warning" });
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
}

// ---------------------------------------------------------------------------
// Through the checker (conditions in the user's source)
// ---------------------------------------------------------------------------

/** Is `node` `/re/.test(...)`'s literal, without the flags that keep a position? */
function isStatelessRegExp(node: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return ts.isRegularExpressionLiteral(node) && !/[gy][a-z]*$/.test(node.text);
}

/** `(f)`, `f!`, `f as F`: the expression inside. */
function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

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
  if (hasJsDocTag(declaration, "pure")) return true;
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

/** The name of the interface, class or `declare var` object a member belongs to. */
function containerName(declaration: ts.Declaration): string | undefined {
  const parent = declaration.parent;
  if (ts.isInterfaceDeclaration(parent) || ts.isClassDeclaration(parent)) return parent.name?.text;
  // `declare var URL: { canParse(...): boolean }`
  if (ts.isTypeLiteralNode(parent) && ts.isVariableDeclaration(parent.parent)) {
    const name = parent.parent.name;
    return ts.isIdentifier(name) ? name.text : undefined;
  }
  return undefined;
}

function memberName(declaration: ts.Declaration): string | undefined {
  const name = ts.getNameOfDeclaration(declaration);
  return name && ts.isIdentifier(name) ? name.text : undefined;
}

/**
 * A name the checker gives no type, and the type it stands for: `result` in a
 * postcondition (an implicit name, or a parameter of `ensures: (result) =>`,
 * which nothing types), or an `@invariant`'s untyped `(self) =>`.
 */
export interface Subject {
  readonly name: string;
  readonly type: ts.Type | undefined;
}

/** The value an `ensures:` block of `fn` calls `name`: what it returns, awaited. */
export function resultSubject(
  program: ts.Program,
  fn: ts.SignatureDeclaration,
  name: string | undefined
): Subject | undefined {
  if (name === undefined || isSyntheticNode(fn)) return undefined;
  const checker = program.getTypeChecker();
  const signature = checker.getSignatureFromDeclaration(fn);
  if (!signature) return undefined;
  const returned = checker.getReturnTypeOfSignature(signature);
  const isAsync = (ts.canHaveModifiers(fn) ? (ts.getModifiers(fn) ?? []) : []).some(
    (m) => m.kind === ts.SyntaxKind.AsyncKeyword
  );
  return { name, type: isAsync ? checker.getAwaitedType(returned) : returned };
}

/** The instance an `@invariant` predicate on `target` calls `self`. */
export function selfSubject(
  program: ts.Program,
  target: ts.ClassDeclaration,
  predicate: ts.Expression
): Subject | undefined {
  const name = ts.isArrowFunction(predicate) && predicate.parameters[0]?.name;
  if (!name || !ts.isIdentifier(name) || isSyntheticNode(target)) return undefined;
  return { name: name.text, type: program.getTypeChecker().getTypeAtLocation(target) };
}

/** Is `callee`, resolved to the lib's `declaration`, on the lists above? */
function isListedBuiltin(callee: ts.Expression, declaration: ts.Declaration): boolean {
  const container = containerName(declaration);
  const name = memberName(declaration);
  if (container === undefined) return name !== undefined && PURE_GLOBALS.has(name);
  if (container === "RegExp" && name === "test") {
    return ts.isPropertyAccessExpression(callee) && isStatelessRegExp(callee.expression);
  }
  // `Number(x)`: the call signature of NumberConstructor.
  if (name === undefined && ts.isCallSignatureDeclaration(declaration)) {
    return PURE_GLOBALS.has(container.replace(/Constructor$/, ""));
  }
  return name !== undefined && (PURE_MEMBERS[container]?.includes(name) ?? false);
}

/**
 * Does `call` call one of the listed built-ins? (Not a `@pure` function: that
 * one may read state, so what it returned says nothing about the next call.)
 */
export function callsBuiltin(program: ts.Program, call: ts.CallExpression): boolean {
  if (isSyntheticNode(call)) return false;
  const declaration = program.getTypeChecker().getResolvedSignature(call)?.declaration;
  return (
    declaration !== undefined &&
    !ts.isJSDocSignature(declaration) &&
    program.isSourceFileDefaultLibrary(declaration.getSourceFile()) &&
    isListedBuiltin(unwrap(call.expression), declaration)
  );
}

function checkerResolver(program: ts.Program, condition: ts.Node, subject?: Subject): Resolver {
  const checker = program.getTypeChecker();
  const isLib = (d: ts.Declaration) => program.isSourceFileDefaultLibrary(d.getSourceFile());

  const symbolOf = (node: ts.Node): ts.Symbol | undefined => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  };

  /** Does `node` name the subject, rather than something the condition declares? */
  const namesSubject = (node: ts.Identifier): boolean => {
    if (node.text !== subject?.name) return false;
    const declarations = checker.getSymbolAtLocation(node)?.declarations ?? [];
    return declarations.every(
      (d) =>
        ts.isParameter(d) &&
        !d.type &&
        d.parent.pos <= condition.pos &&
        d.parent.end >= condition.end
    );
  };

  /** The type of an expression read from the subject, which the checker calls `any`. */
  const typeFromSubject = (expression: ts.Expression): ts.Type | undefined => {
    const node = unwrap(expression);
    if (ts.isIdentifier(node)) return namesSubject(node) ? subject?.type : undefined;
    if (ts.isPropertyAccessExpression(node)) {
      const property = propertyFromSubject(node);
      return property && checker.getTypeOfSymbolAtLocation(property, node);
    }
    if (ts.isElementAccessExpression(node)) {
      const of = typeFromSubject(node.expression);
      return of && checker.getIndexTypeOfType(checker.getNonNullableType(of), ts.IndexKind.Number);
    }
    if (ts.isCallExpression(node)) {
      // With several overloads there is no telling which one it is.
      const signatures = typeFromSubject(node.expression)?.getCallSignatures() ?? [];
      return signatures.length === 1 ? signatures[0].getReturnType() : undefined;
    }
    return undefined;
  };

  const propertyFromSubject = (node: ts.PropertyAccessExpression): ts.Symbol | undefined => {
    const of = typeFromSubject(node.expression);
    return of && checker.getPropertyOfType(checker.getNonNullableType(of), node.name.text);
  };

  const typeOf = (node: ts.Expression): ts.Type => {
    const type = checker.getTypeAtLocation(node);
    return type.flags & ts.TypeFlags.Any ? (typeFromSubject(node) ?? type) : type;
  };

  const calls = (call: ts.CallExpression, module: string, name: string): boolean => {
    const target = declaredExportOf(checker, unwrap(call.expression));
    return target?.module === module && target.name === name;
  };

  /** Is the function `callee` names pure? `chosen` is the overload a call of it picks. */
  const isPure = (callee: ts.Expression, chosen?: ts.Declaration): boolean => {
    // The overload picked, and every other declaration of that name (`@pure`
    // may be written on the implementation, or on the variable holding it).
    const symbol =
      symbolOf(
        ts.isPropertyAccessExpression(callee)
          ? callee.name
          : ts.isElementAccessExpression(callee)
            ? callee.argumentExpression
            : callee
      ) ?? (ts.isPropertyAccessExpression(callee) ? propertyFromSubject(callee) : undefined);
    const declarations = new Set<ts.Declaration>(symbol?.declarations ?? []);
    if (chosen) declarations.add(chosen);
    if (declarations.size === 0) return false;
    if ([...declarations].some((d) => !isLib(d) && isDeclaredPure(checker, d))) return true;

    // A user's file can merge declarations into a lib interface; what is
    // called must be the lib's own.
    return (chosen ? [chosen] : [...declarations]).every(
      (d) => isLib(d) && isListedBuiltin(callee, d)
    );
  };

  /** May a value of `type` be called? */
  const isCallable = (type: ts.Type | undefined): boolean =>
    type !== undefined &&
    (type.isUnion() ? type.types : [type]).some((t) => t.getCallSignatures().length > 0);

  /** Does `call` take a function where `argument` is? */
  const takesFunction = (call: ts.CallExpression, argument: ts.Expression): boolean => {
    if (isCallable(checker.getContextualType(argument))) return true;
    const signatures = typeFromSubject(call.expression)?.getCallSignatures() ?? [];
    return signatures.some((signature) => {
      const parameter = signature.parameters[call.arguments.indexOf(argument)];
      return parameter && isCallable(checker.getTypeOfSymbolAtLocation(parameter, call));
    });
  };

  /** The first argument that is a function not known to be pure. */
  const impureCallback = (call: ts.CallExpression): ts.Expression | undefined =>
    call.arguments.find((argument) => {
      const value = unwrap(argument);
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return false; // walked
      if (isSyntheticNode(value)) return false;
      const passed = typeOf(value);
      const isAny = (passed.flags & ts.TypeFlags.Any) !== 0;
      if (!isCallable(passed) && !(isAny && takesFunction(call, argument))) {
        return false;
      }
      return !isPure(value);
    });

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
            unwrap(call.expression),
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
    runsGetter(read) {
      if (isSyntheticNode(read)) return false;
      try {
        const symbol =
          symbolOf(ts.isPropertyAccessExpression(read) ? read.name : read.argumentExpression) ??
          (ts.isPropertyAccessExpression(read) ? propertyFromSubject(read) : undefined);
        return (symbol?.declarations ?? []).some(
          (d) => ts.isGetAccessorDeclaration(d) && !isLib(d) && !isDeclaredPure(checker, d)
        );
      } catch {
        return false; // only a warning is lost
      }
    },
    reiterable(value) {
      if (isSyntheticNode(value)) return false;
      try {
        const type = typeOf(value);
        const parts = type.isUnion() ? type.types : [type];
        return parts.every((part) => {
          const t = checker.getApparentType(part);
          if (checker.isArrayType(t) || checker.isTupleType(t)) return true;
          const members = t.isIntersection() ? t.types : [t];
          return members.some((m) => {
            const apparent = checker.getApparentType(m);
            if (checker.isArrayType(apparent) || checker.isTupleType(apparent)) return true;
            const name = apparent.symbol?.name;
            return (
              ["String", "Set", "ReadonlySet", "Map", "ReadonlyMap"].includes(name) &&
              (apparent.symbol.declarations ?? []).some(isLib)
            );
          });
        });
      } catch {
        return false;
      }
    },
  };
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
  impureCall(call) {
    const callee = call.expression;
    if (ts.isIdentifier(callee) && PURE_GLOBALS.has(callee.text)) return undefined;
    if (ts.isPropertyAccessExpression(callee)) {
      const name = callee.name.text;
      if (name === "test" && isStatelessRegExp(callee.expression)) return undefined;
      const receiver = callee.expression;
      if (ts.isIdentifier(receiver)) {
        const members =
          PURE_MEMBERS[`${receiver.text}Constructor`] ??
          (receiver.text === "Math" || receiver.text === "URL"
            ? PURE_MEMBERS[receiver.text]
            : undefined);
        if (members) {
          return members.includes(name) ? undefined : `calls ${text(callee)}`;
        }
      }
      if (PURE_METHOD_NAMES.has(name)) return undefined;
    }
    return `calls ${text(callee)}`;
  },
  runsGetter: () => false,
  reiterable: () => true,
};

/** What a parsed `@refinement` predicate does besides compute, or undefined. */
export function predicateImpurity(predicate: ts.Expression): string | undefined {
  return impuritiesIn(predicate, predicateResolver)[0]?.what;
}
