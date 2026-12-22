/**
 * @typesugar/graph — Macro definitions (BUILD-TIME ONLY).
 *
 * This entry imports `typescript` and is loaded by the transformer at build time
 * (via the `./macros` subpath). It must NOT be imported by application runtime
 * code — the runtime tagged-template helpers + the
 * `__typesugar_createStateMachine` helper live in the package's `.`
 * entry (see `./templates.ts`). See PEP-050.
 */

import type { StateMachineDefinition } from "./types.js";
import { parseStateMachine } from "./dsl.js";
import { verify } from "./state-machine.js";
import {
  defineTaggedTemplateMacro,
  globalRegistry,
  isSyntheticNode,
  type MacroContext,
  type TaggedTemplateMacroDef,
} from "@typesugar/core";
import ts from "typescript";

/**
 * Compile-time macro for state machine verification.
 *
 * When used with the typesugar transformer, this macro:
 * 1. Parses the state machine DSL at compile time
 * 2. Verifies the state machine structure (see `VerificationResult`)
 * 3. Reports compile-time errors for any issues
 * 4. Generates optimized code with precise state/event types
 */
export const stateMachineMacro: TaggedTemplateMacroDef = defineTaggedTemplateMacro({
  name: "stateMachine",
  module: "@typesugar/graph",
  description: "Define and verify state machines at compile time",

  expand(ctx: MacroContext, node: ts.TaggedTemplateExpression): ts.Expression {
    const { factory } = ctx;
    const template = node.template;

    let templateText: string;
    if (ts.isNoSubstitutionTemplateLiteral(template)) {
      templateText = template.text;
    } else if (ts.isTemplateExpression(template)) {
      templateText = template.head.text;
      for (const span of template.templateSpans) {
        const value = staticValue(ctx, span.expression);
        if (value === undefined) {
          ctx.reportWarning(
            span.expression,
            "This state machine is not verified at build time: the value of this interpolation " +
              "is not known. Use a literal or a `const` with a literal type, or call `verify()` " +
              "on the machine at run time."
          );
          // Fall back to the runtime tag for dynamic interpolations. The user's
          // `stateMachine` import specifier is removed by import cleanup (it
          // resolved to this macro), and ensureImport("stateMachine") would reuse
          // that doomed binding, so import the runtime tag under its own name.
          return factory.createTaggedTemplateExpression(
            ctx.ensureImport("__typesugar_stateMachineRuntime", "@typesugar/graph"),
            node.typeArguments,
            template
          );
        }
        templateText += value + span.literal.text;
      }
    } else {
      // Unknown template form, fall back to runtime
      return node;
    }

    // Parse and verify at compile time
    let definition: StateMachineDefinition;
    try {
      definition = parseStateMachine(templateText);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      ctx.reportError(node, `Invalid state machine definition: ${msg}`);
      return node;
    }

    // Verify the state machine structure
    const verification = verify(definition);

    // An endless loop can be intended, so it is not an error.
    if (verification.trappedStates.length > 0) {
      ctx.reportWarning(
        node,
        `Trapped states detected: ${verification.trappedStates.join(", ")}. ` +
          `No path leads from these states to a terminal state. ` +
          `If they should finish, add a transition out of the loop.`
      );
    }

    // Report compile-time errors for structural issues
    if (!verification.valid) {
      if (verification.undeclaredStates.length > 0) {
        ctx.reportError(
          node,
          `Unknown states: ${verification.undeclaredStates.join(", ")}. ` +
            `@initial or @terminal names them, but no transition does.`
        );
      }

      if (verification.unreachableStates.length > 0) {
        ctx.reportError(
          node,
          `Unreachable states detected: ${verification.unreachableStates.join(", ")}. ` +
            `These states cannot be reached from the initial state "${definition.initial}".`
        );
      }

      if (verification.deadEndStates.length > 0) {
        ctx.reportError(
          node,
          `Dead-end states detected: ${verification.deadEndStates.join(", ")}. ` +
            `These states have no outgoing transitions and are not marked as terminal. ` +
            `Add @terminal ${verification.deadEndStates.join(", ")} or add transitions from them.`
        );
      }

      if (verification.nondeterministic.length > 0) {
        const details = verification.nondeterministic
          .map((n) => `  - State "${n.state}" on event "${n.event}" → [${n.targets.join(", ")}]`)
          .join("\n");
        ctx.reportError(
          node,
          `Nondeterministic transitions detected:\n${details}\n` +
            `Each (state, event) pair must have exactly one target state.`
        );
      }
    }

    // Collect states and events for type generation
    const states = definition.states;
    const events = [...new Set(definition.transitions.map((t) => t.event))];

    const transitionsArray = factory.createArrayLiteralExpression(
      definition.transitions.map((t) =>
        factory.createObjectLiteralExpression([
          factory.createPropertyAssignment("from", factory.createStringLiteral(t.from)),
          factory.createPropertyAssignment("event", factory.createStringLiteral(t.event)),
          factory.createPropertyAssignment("to", factory.createStringLiteral(t.to)),
        ])
      )
    );

    const statesArray = factory.createArrayLiteralExpression(
      states.map((s) => factory.createStringLiteral(s))
    );

    const terminalArray = definition.terminal
      ? factory.createArrayLiteralExpression(
          definition.terminal.map((t) => factory.createStringLiteral(t))
        )
      : factory.createIdentifier("undefined");

    // Explicit `stateMachine<S, E>\`...\`` type arguments are what the user's
    // SOURCE is type-checked with (see the runtime tag's signature): check
    // that they name exactly the definition's states and events.
    checkTypeArguments(ctx, node, states, events);

    // The emitted instance is typed with the definition's literal unions, so
    // `create().transition("nope")` is a type error in the output.
    const literalUnion = (names: readonly string[]): ts.TypeNode =>
      names.length === 0
        ? factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)
        : factory.createUnionTypeNode(
            names.map((n) => factory.createLiteralTypeNode(factory.createStringLiteral(n)))
          );

    // The helper must be imported into the user's file: the user only imported
    // `stateMachine`, and that specifier is removed by import cleanup once it
    // resolves to this macro.
    const machine = factory.createCallExpression(
      ctx.ensureImport("__typesugar_createStateMachine", "@typesugar/graph"),
      [literalUnion(states), literalUnion(events)],
      [
        factory.createObjectLiteralExpression([
          factory.createPropertyAssignment("states", statesArray),
          factory.createPropertyAssignment("transitions", transitionsArray),
          factory.createPropertyAssignment(
            "initial",
            factory.createStringLiteral(definition.initial)
          ),
          factory.createPropertyAssignment("terminal", terminalArray),
        ]),
      ]
    );
    // Lets a bundler drop a machine nothing uses.
    return ctx.markPure(machine);
  },
});

/**
 * The text an interpolation adds to the template, when it is known at build
 * time: a literal, or a name declared with a single string or number literal
 * type. The type at the use won't do: it can be narrowed by an assignment that
 * a function call has since undone.
 */
function staticValue(ctx: MacroContext, expr: ts.Expression): string | undefined {
  if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr)) return expr.text;
  // A synthetic node is outside the checker's contract.
  if (isSyntheticNode(expr)) return undefined;
  const type = declaredType(ctx.typeChecker, expr, new Set());
  return type && (type.isStringLiteral() || type.isNumberLiteral())
    ? String(type.value)
    : undefined;
}

/**
 * The declared type of the `const`, enum, class or namespace that `expr` names,
 * or of a property reached through one. Undefined when `expr` is anything else,
 * or when TypeScript inferred the type from an expression, because that type can
 * be narrowed too. `seen` stops at a `const` defined in terms of itself.
 */
function declaredType(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  seen: Set<ts.Declaration>
): ts.Type | undefined {
  let named: ts.Symbol | undefined;
  if (ts.isIdentifier(expr)) {
    named = checker.getSymbolAtLocation(expr);
  } else if (ts.isPropertyAccessExpression(expr) && !expr.questionDotToken) {
    const receiver = declaredType(checker, expr.expression, seen);
    named = receiver && checker.getPropertyOfType(receiver, expr.name.text);
  }
  const symbol =
    named && named.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(named) : named;
  if (!symbol) return undefined;
  const container =
    ts.SymbolFlags.Enum |
    ts.SymbolFlags.EnumMember |
    ts.SymbolFlags.Class |
    ts.SymbolFlags.ValueModule;
  const declarations = symbol.declarations ?? [];
  const isDeclared =
    (symbol.flags & container) !== 0 ||
    (declarations.length > 0 && declarations.every((d) => fixesType(checker, d, seen)));
  return isDeclared ? checker.getTypeOfSymbol(symbol) : undefined;
}

/** Whether a `const` or property gets its type from an annotation or a literal. */
function fixesType(
  checker: ts.TypeChecker,
  declaration: ts.Declaration,
  seen: Set<ts.Declaration>
): boolean {
  if (seen.has(declaration)) return false;
  seen.add(declaration);
  if (ts.isPropertySignature(declaration)) return true;
  if (ts.isPropertyAssignment(declaration)) {
    return isLiteralValue(checker, declaration.initializer, seen);
  }
  if (ts.isVariableDeclaration(declaration)) {
    const scope = ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped;
    if (scope !== ts.NodeFlags.Const) return false;
  } else if (!ts.isPropertyDeclaration(declaration)) {
    return false;
  }
  const { type, initializer } = declaration;
  // An ambient `const` has no initializer.
  return !!type || !initializer || isLiteralValue(checker, initializer, seen);
}

/** Whether `expr` is a literal, an object literal, or a name declared as one. */
function isLiteralValue(
  checker: ts.TypeChecker,
  expr: ts.Expression,
  seen: Set<ts.Declaration>
): boolean {
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    (ts.isAssertionExpression(expr) && ts.isConstTypeReference(expr.type))
  ) {
    return isLiteralValue(checker, expr.expression, seen);
  }
  if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr)) return true;
  if (ts.isObjectLiteralExpression(expr)) {
    return !expr.properties.some((p) => ts.isSpreadAssignment(p));
  }
  return declaredType(checker, expr, seen) !== undefined;
}

/**
 * Report an error when explicit `stateMachine<S, E>` type arguments do not
 * name exactly the definition's states (S) and events (E). A type argument
 * that is not a union of string literals (e.g. `string`) is not checked.
 */
function checkTypeArguments(
  ctx: MacroContext,
  node: ts.TaggedTemplateExpression,
  states: readonly string[],
  events: readonly string[]
): void {
  const args = node.typeArguments;
  if (!args || args.length === 0) return;
  const expected: [string, readonly string[]][] = [
    ["states", states],
    ["events", events],
  ];
  args.slice(0, 2).forEach((arg, i) => {
    // Synthetic type nodes are outside the checker's contract.
    if (isSyntheticNode(arg)) return;
    const t = ctx.typeChecker.getTypeFromTypeNode(arg);
    const members = t.isUnion() ? t.types : [t];
    if (!members.every((m) => m.isStringLiteral())) return;
    const given = new Set(members.map((m) => (m as ts.StringLiteralType).value));
    const [what, names] = expected[i];
    const missing = names.filter((n) => !given.has(n));
    const extra = [...given].filter((n) => !names.includes(n));
    if (missing.length === 0 && extra.length === 0) return;
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`missing ${missing.map((n) => `"${n}"`).join(", ")}`);
    if (extra.length > 0) {
      parts.push(`not in the definition: ${extra.map((n) => `"${n}"`).join(", ")}`);
    }
    ctx.reportError(
      arg,
      `stateMachine type argument for ${what} does not match the definition (${parts.join("; ")}). ` +
        `Expected ${names.map((n) => `"${n}"`).join(" | ") || "never"}.`
    );
  });
}

/**
 * Register all graph macros with the global registry.
 */
export function register(): void {
  globalRegistry.register(stateMachineMacro);
}

// Auto-register on import (the transformer loads this entry for its side effects).
register();
