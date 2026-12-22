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
    return factory.createCallExpression(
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
  },
});

/**
 * The text an interpolation adds to the template, when it is known at build
 * time: a literal, or a name whose type is a single string or number literal.
 * Other expressions stay in the output even when their type is a literal,
 * because dropping a call would drop its effects.
 */
function staticValue(ctx: MacroContext, expr: ts.Expression): string | undefined {
  if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr)) return expr.text;
  const isName = ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr);
  // A synthetic node is outside the checker's contract.
  if (!isName || isSyntheticNode(expr)) return undefined;
  const type = ctx.typeChecker.getTypeAtLocation(expr);
  return type.isStringLiteral() || type.isNumberLiteral() ? String(type.value) : undefined;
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
