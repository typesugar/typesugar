/**
 * `await` and `yield` in the parts of a `let:`/`par:` block.
 *
 * A comprehension runs most of its parts in callbacks it generates. An `await`
 * or a `yield` the user wrote there belongs to the function around the block,
 * and in a callback it doesn't even parse. The callback can't be made `async`
 * or a generator instead: over an array it would then give promises where the
 * types say values. So it is an error at the keyword.
 */
import * as ts from "typescript";
import { isLabelValueWrapper, isSyntheticNode, type MacroContext } from "@typesugar/core";
import type { DoNotationMeta } from "@typesugar/macros";
import { collectReferencedIdentifiers, type ComprehensionStep } from "./comprehension-utils.js";

type Suspension = ts.AwaitExpression | ts.YieldExpression;

interface OwnSuspension {
  suspension: Suspension;
  /** Is it evaluated only in some cases (`ok ? await x : y`)? */
  conditional: boolean;
}

/** What a user's expression is in the block, as the error calls it. */
type Place = "bind" | "step" | "guard" | "fallback" | "result";

interface Part {
  place: Place;
  /** The name a bind or a step gives its value. */
  name?: string;
  /** The label of the group of parallel binds it is in, if any. */
  group?: string;
}

export interface CheckedBlock {
  /** The block's label, as the file writes it. */
  label: string;
  /** For a block of parallel binds: the label to suggest where one bind would need another. */
  sequentialLabel?: string;
  steps: readonly ComprehensionStep[];
  /** The expression of `yield:`, when the block has one. */
  result: ts.Expression | undefined;
  /** How the block's binds are emitted. */
  doMeta: DoNotationMeta | undefined;
}

/**
 * Report each `await` and `yield` of the user's that `built`, the expression
 * generated for `block`, has inside a generated callback. Did it report any?
 *
 * Read from the generated expression, not from the order of the steps: what is
 * in a callback depends on how the instance joins its binds.
 */
export function reportSuspensionsInCallbacks(
  ctx: MacroContext,
  built: ts.Expression,
  block: CheckedBlock
): boolean {
  const parts = partsOf(block);
  let reported = false;
  const visit = (node: ts.Node, inCallback: boolean): void => {
    const part = parts.get(node);
    if (part) {
      if (!inCallback) return;
      for (const own of ownSuspensions(node, ctx)) {
        // The block around this one already reported it.
        if (ctx.getDiagnostics().some((d) => d.node === own.suspension)) continue;
        reported = true;
        const message = messageFor(ctx, own, node as ts.Expression, part, block);
        ctx.reportError(own.suspension, message);
      }
      return;
    }
    const inside = inCallback || ts.isFunctionLike(node);
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(built, false);
  return reported;
}

/** The expressions the user wrote in the block. */
function partsOf(block: CheckedBlock): Map<ts.Node, Part> {
  const parts = new Map<ts.Node, Part>();
  const add = (steps: readonly ComprehensionStep[], group?: string): void => {
    for (const step of steps) {
      switch (step.kind) {
        case "bind":
          parts.set(step.effect, { place: "bind", name: step.name, group });
          if (step.orElse) parts.set(step.orElse, { place: "fallback" });
          break;
        case "map":
          parts.set(step.expression, { place: "step", name: step.name, group });
          break;
        case "guard":
          parts.set(step.condition, { place: "guard" });
          break;
        case "parallel-group":
          add(step.steps, step.label);
          break;
      }
    }
  };
  add(block.steps);
  if (block.result) parts.set(block.result, { place: "result" });
  return parts;
}

/**
 * Every `await` and `yield` in `root` that the function around it runs: not
 * one in a function inside it, but one in what a class or a method there takes
 * from outside (`extends`, a computed name, a decorator).
 *
 * With `ctx`, not one that a comprehension nested in `root` runs in a callback
 * of its own: that comprehension is expanded next, and reports it in terms of
 * its own type.
 */
function ownSuspensions(root: ts.Node, ctx?: MacroContext): OwnSuspension[] {
  const found: OwnSuspension[] = [];
  let conditional = false;

  const visitConditionally = (node: ts.Node): void => {
    const before = conditional;
    conditional = true;
    visit(node);
    conditional = before;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isAwaitExpression(node)) {
      // The rewrite of a block in the middle of an expression awaits an async
      // arrow of its own; the user's `await` is in the block.
      const wrapped = wrappedBlock(node);
      if (wrapped) return visitStatements(wrapped.statements);
      found.push({ suspension: node, conditional });
    } else if (ts.isYieldExpression(node)) {
      found.push({ suspension: node, conditional });
    } else if (ts.isClassStaticBlockDeclaration(node)) {
      return;
    } else if (ts.isFunctionLike(node) || ts.isPropertyDeclaration(node)) {
      if (ts.canHaveDecorators(node)) ts.getDecorators(node)?.forEach(visit);
      if (node.name && ts.isComputedPropertyName(node.name)) visit(node.name);
      return;
    } else if (ts.isConditionalExpression(node)) {
      visit(node.condition);
      visitConditionally(node.whenTrue);
      return visitConditionally(node.whenFalse);
    } else if (ts.isBinaryExpression(node) && isShortCircuit(node.operatorToken.kind)) {
      visit(node.left);
      return visitConditionally(node.right);
    } else if (ts.isCallExpression(node) && ts.isOptionalChain(node)) {
      visit(node.expression);
      return node.arguments.forEach(visitConditionally);
    } else if (ts.isElementAccessExpression(node) && ts.isOptionalChain(node)) {
      visit(node.expression);
      return visitConditionally(node.argumentExpression);
    }
    ts.forEachChild(node, visit);
  };

  /** The body around a nested block: the block, its continuation, and the rewrite's `return`. */
  const visitStatements = (statements: readonly ts.Statement[]): void => {
    let afterComprehension = false;
    for (const statement of statements) {
      const macro =
        ctx && ts.isLabeledStatement(statement) && ts.isBlock(statement.statement)
          ? ctx.labelBinding(statement.label.text)?.macro.name
          : undefined;
      if (macro === "letYield" || macro === "parYield") {
        const block = (statement as ts.LabeledStatement).statement as ts.Block;
        visitSteps(block.statements, macro === "letYield");
        afterComprehension = true;
      } else {
        // The result of a comprehension is in its callback.
        if (!(afterComprehension && ts.isLabeledStatement(statement))) visit(statement);
        afterComprehension = false;
      }
    }
  };

  /** The parts of a nested comprehension that may be outside its callbacks. */
  const visitSteps = (statements: readonly ts.Statement[], sequential: boolean): void => {
    for (const statement of statements) {
      if (ts.isIfStatement(statement)) {
        visit(statement.expression);
        continue;
      }
      if (ts.isLabeledStatement(statement) && ts.isBlock(statement.statement)) {
        // A group of parallel binds. Without binds, its steps run in turn.
        const group = statement.statement.statements;
        visitSteps(group, !group.some(isBind));
      } else if (
        ts.isExpressionStatement(statement) &&
        ts.isBinaryExpression(statement.expression)
      ) {
        const { left, operatorToken, right } = statement.expression;
        if (operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          if (sequential) visit(right);
        } else if (ts.isBinaryExpression(left)) {
          // `name << effect || fallback`: the fallback is in a callback.
          visit(left.right);
        } else {
          visit(right);
        }
      }
      // What follows the first step is in its callback.
      if (sequential) return;
    }
  };

  visit(root);
  return found;
}

function isBind(statement: ts.Statement): boolean {
  return (
    ts.isExpressionStatement(statement) &&
    ts.isBinaryExpression(statement.expression) &&
    statement.expression.operatorToken.kind === ts.SyntaxKind.LessThanLessThanToken
  );
}

function isShortCircuit(kind: ts.SyntaxKind): boolean {
  switch (kind) {
    case ts.SyntaxKind.AmpersandAmpersandToken:
    case ts.SyntaxKind.BarBarToken:
    case ts.SyntaxKind.QuestionQuestionToken:
    case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
    case ts.SyntaxKind.BarBarEqualsToken:
    case ts.SyntaxKind.QuestionQuestionEqualsToken:
      return true;
    default:
      return false;
  }
}

/** The body in `await (async () => { let: { … } return <tag>; })()`, when the rewrite wrote that. */
function wrappedBlock(node: ts.AwaitExpression): ts.Block | undefined {
  const call = node.expression;
  if (!ts.isCallExpression(call) || !ts.isParenthesizedExpression(call.expression)) return;
  const arrow = call.expression.expression;
  return isLabelValueWrapper(arrow) && ts.isBlock(arrow.body) ? arrow.body : undefined;
}

function messageFor(
  ctx: MacroContext,
  own: OwnSuspension,
  expression: ts.Expression,
  part: Part,
  block: CheckedBlock
): string {
  const keyword = ts.isAwaitExpression(own.suspension) ? "await" : "yield";
  // A block whose binds are `then` calls waits for any promise it is given.
  const { doMeta } = block;
  const bindsPromises = doMeta?.map === "then" && doMeta.style !== "static";
  const advice =
    bindsPromises && ts.isAwaitExpression(own.suspension)
      ? promiseAdvice(ctx, own.suspension, own.conditional, expression, part, block)
      : plainAdvice(ctx, keyword, own, block);
  return (
    `\`${keyword}\` can't be used here: \`${part.group ?? block.label}:\` runs this ${part.place} ` +
    `in a callback. ${advice}`
  );
}

/** What to write for an `await` in a block over promises. */
function promiseAdvice(
  ctx: MacroContext,
  suspension: ts.AwaitExpression,
  conditional: boolean,
  expression: ts.Expression,
  part: Part,
  block: CheckedBlock
): string {
  const operand = textOf(suspension.expression) ?? "promise";
  // `await` takes a value that isn't a promise, and a bind doesn't.
  const promise = isPromise(ctx, suspension.expression)
    ? operand
    : `Promise.resolve(${textOf(asArgument(suspension.expression)) ?? "…"})`;
  const whole = withoutParentheses(expression) === suspension;
  const isResult = part.place === "result" || part.place === "fallback";
  if (whole && !isResult) return `Bind the promise instead: \`${part.name} << ${promise}\`.`;
  if (isResult && isValueOf(expression, suspension)) {
    return `Leave out the \`await\`, because the ${part.place} can be a promise: \`${operand}\`.`;
  }

  // Moving it to a bind of its own would run it in every case.
  if (conditional || part.place === "fallback") {
    const inline = "(async () => …)()";
    return isResult
      ? `The ${part.place} can be a promise, so use an async function: \`${inline}\`.`
      : `Bind the promise of an async function instead: \`${part.name} << ${inline}\`.`;
  }
  const bind = `Bind the promise to a name (\`value << ${promise}\`)`;
  if (block.sequentialLabel === undefined) {
    const where = part.group ? `before the \`${part.group}:\` block` : "in a step before this one";
    return `${bind} ${where}, and use the name here.`;
  }
  if (part.place === "step") return `${bind}, and use the name in the result.`;
  return namesUsed(suspension.expression, block).length === 0
    ? `${bind} in the block, and use the name here.`
    : `Put the block in a \`${block.sequentialLabel}:\` block, bind the promise to a name ` +
        `after it (\`value << ${promise}\`), and use the name in that block's result.`;
}

/** What to write for any other `await`, and for a `yield`. */
function plainAdvice(
  ctx: MacroContext,
  keyword: string,
  own: OwnSuspension,
  block: CheckedBlock
): string {
  const operand = own.suspension.expression;
  const used = operand ? namesUsed(operand, block) : [];
  if (used.length > 0) {
    const names = used.map((name) => `\`${name}\``).join(", ");
    return (
      `It needs ${names} from the block, so it can't move in front of it either: ` +
      `write this without the block, for example with a loop.`
    );
  }
  const around = operand ? namesUsedFromAround(ctx, operand) : [];
  if (around.length > 0) {
    const names = around.map((name) => `\`${name}\``).join(", ");
    const instead = "write this without the block, for example with a loop";
    return (
      `It needs ${names} from the block around this one, so it can't move in front of that: ` +
      (keyword === "await"
        ? `if that block is over promises, bind the promise in a step there; otherwise, ${instead}.`
        : `${instead}.`)
    );
  }
  const always = own.conditional ? ` (there it runs in every case)` : "";
  return `Use \`${keyword}\` before the block${always}, and the value here.`;
}

/** Is `inner`, when it is evaluated, the value of `expression`? */
function isValueOf(expression: ts.Expression, inner: ts.Expression): boolean {
  const e = withoutParentheses(expression);
  if (e === inner) return true;
  if (ts.isConditionalExpression(e)) {
    return isValueOf(e.whenTrue, inner) || isValueOf(e.whenFalse, inner);
  }
  return (
    ts.isBinaryExpression(e) && isShortCircuit(e.operatorToken.kind) && isValueOf(e.right, inner)
  );
}

/** Is every value of `expression` one with a `then`? Yes, too, when its type isn't known. */
function isPromise(ctx: MacroContext, expression: ts.Expression): boolean {
  if (isSyntheticNode(expression)) return true;
  const type = ctx.typeChecker.getTypeAtLocation(expression);
  return (type.isUnion() ? type.types : [type]).every(
    (t) => (t.flags & ts.TypeFlags.Any) !== 0 || t.getProperty("then") !== undefined
  );
}

/** The names the block gives that `expression` reads. */
function namesUsed(expression: ts.Expression, block: CheckedBlock): string[] {
  const read = collectReferencedIdentifiers(expression);
  return block.steps
    .flatMap((step) => (step.kind === "parallel-group" ? step.steps : [step]))
    .flatMap((step) => (step.kind === "guard" || step.name === "_" ? [] : [step.name]))
    .filter((name) => read.has(name));
}

/** The names `expression` reads that the comprehensions around its own block bind. */
function namesUsedFromAround(ctx: MacroContext, expression: ts.Expression): string[] {
  const read = collectReferencedIdentifiers(expression);
  const names = new Set<string>();
  const addNames = (statements: readonly ts.Statement[]): void => {
    for (const statement of statements) {
      if (ts.isLabeledStatement(statement) && ts.isBlock(statement.statement)) {
        addNames(statement.statement.statements);
      } else if (ts.isExpressionStatement(statement)) {
        let left = statement.expression;
        while (ts.isBinaryExpression(left)) left = left.left;
        if (ts.isIdentifier(left) && read.has(left.text)) names.add(left.text);
      }
    }
  };
  for (let node: ts.Node = expression; node.parent; node = node.parent) {
    if (ts.isFunctionLike(node) && !isLabelValueWrapper(node)) break;
    if (!ts.isLabeledStatement(node)) continue;
    if (!ts.isBlock(node.parent) && !ts.isSourceFile(node.parent)) continue;
    // In a step the comprehension is this statement; in its result, the one before.
    const siblings = node.parent.statements;
    for (const main of [node, siblings[siblings.indexOf(node) - 1]]) {
      if (!main || !ts.isLabeledStatement(main) || !ts.isBlock(main.statement)) continue;
      const macro = ctx.labelBinding(main.label.text)?.macro.name;
      if (macro === "letYield" || macro === "parYield") addNames(main.statement.statements);
    }
  }
  names.delete("_");
  return [...names];
}

/** `expression` as the only argument of a call: a comma keeps its parentheses. */
function asArgument(expression: ts.Expression): ts.Expression {
  const inner = withoutParentheses(expression);
  const isComma =
    ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.CommaToken;
  return isComma ? expression : inner;
}

function withoutParentheses(expression: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(expression)
    ? withoutParentheses(expression.expression)
    : expression;
}

/** `expression` as the file writes it, when that is short and has nothing else to report. */
function textOf(expression: ts.Expression): string | undefined {
  if (ownSuspensions(expression).length > 0) return undefined;
  const text = expression.getSourceFile()?.text.slice(expression.getStart(), expression.end);
  return text && text.length <= 60 && !/[\n`]/.test(text) ? text : undefined;
}
