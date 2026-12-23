/**
 * @typesugar/graph — runtime tagged-template helpers (Case-1, PEP-050).
 *
 * This module is **runtime-only** and does NOT import `typescript`. It exposes:
 * - the `digraph`/`graph`/`stateMachine` tagged-template functions (which parse
 *   the DSL at runtime), and
 * - `__typesugar_createStateMachine`, the runtime helper that the
 *   `stateMachine` macro emits calls to.
 *
 * The macro *definitions* (which import `typescript`) live in the `./macros`
 * entry, loaded by the transformer at build time. See PEP-050.
 */

import type { Graph, StateMachineDefinition, StateMachineInstance } from "./types.js";
import { parseDigraph, parseStateMachine } from "./dsl.js";
import { createGraph as createUndirectedGraph } from "./graph.js";
import { createInstance } from "./state-machine.js";

/**
 * Tagged template literal for creating directed graphs from the DSL.
 *
 * @example
 * ```ts
 * const g = digraph`
 *   a -> b, c
 *   b -> d
 *   c -> d
 * `;
 * ```
 */
export function digraph(strings: TemplateStringsArray, ...values: unknown[]): Graph {
  return parseDigraph(interpolate(strings, values));
}

/**
 * Tagged template literal for creating undirected graphs from the DSL.
 *
 * Uses the same arrow syntax as `digraph`, but edges are bidirectional.
 *
 * @example
 * ```ts
 * const g = graph`
 *   a -> b, c
 *   b -> d
 * `;
 * ```
 */
export function graph(strings: TemplateStringsArray, ...values: unknown[]): Graph {
  const parsed = parseDigraph(interpolate(strings, values));
  return createUndirectedGraph(
    parsed.nodes.map((n) => n.id),
    parsed.edges.map((e) => [e.from, e.to, e.label])
  );
}

/**
 * Tagged template literal for defining state machines from the DSL.
 *
 * **Compile-time features:**
 * - Parses and validates the state machine definition at compile time
 * - Reports unreachable states, dead ends, and nondeterminism as compile errors
 * - Generates type-safe state and event union types
 *
 * Returns the definition augmented with a `create()` helper to instantiate it.
 *
 * @example
 * ```ts
 * const sm = stateMachine`
 *   @initial Idle
 *   @terminal Done
 *   Idle --start--> Running
 *   Running --stop--> Done
 * `;
 *
 * const instance = sm.create();
 * ```
 *
 * In your source, TypeScript checks this call against this signature, and a
 * `TemplateStringsArray` cannot carry the DSL text, so states and events are
 * `string` unless you pass them as type arguments:
 * ``stateMachine<"Idle" | "Running" | "Done", "start" | "stop">`...` ``.
 * The macro checks those against the definition (an error if they differ), and
 * the code it emits is always typed with the definition's literal unions.
 */
export function stateMachine<S extends string = string, E extends string = string>(
  strings: TemplateStringsArray,
  ...values: unknown[]
): StateMachineDefinition & {
  create: <S2 extends string = S, E2 extends string = E>() => StateMachineInstance<S2, E2>;
} {
  return __typesugar_createStateMachine<S, E>(parseStateMachine(interpolate(strings, values)));
}

/**
 * Adds `create()` to a definition. The `stateMachine` macro emits a call to
 * this with the definition it read from the template. Not part of the public API.
 */
export function __typesugar_createStateMachine<
  S extends string = string,
  E extends string = string,
>(
  def: StateMachineDefinition & {
    readonly __verified?: true;
    readonly __stateCount?: number;
    readonly __eventCount?: number;
  }
): StateMachineDefinition & {
  create: <S2 extends string = S, E2 extends string = E>() => StateMachineInstance<S2, E2>;
} {
  return {
    ...def,
    create: <S2 extends string = S, E2 extends string = E>() => createInstance<S2, E2>(def),
  };
}

function interpolate(strings: TemplateStringsArray, values: unknown[]): string {
  let result = strings[0];
  for (let i = 0; i < values.length; i++) {
    result += String(values[i]) + strings[i + 1];
  }
  return result;
}

/**
 * Runtime `stateMachine` tag under a name the macro can import. The macro
 * emits this when a template has non-literal interpolations (which it can't
 * evaluate at build time): the user's own `stateMachine` import specifier is
 * removed by the transformer's import cleanup, so the fallback can't refer to
 * it. Not part of the public API.
 */
export const __typesugar_stateMachineRuntime = stateMachine;

/**
 * Called by code that an earlier version of the `stateMachine` macro emitted.
 */
export function __typesugar_createStateMachineInstance<
  S extends string = string,
  E extends string = string,
>(def: StateMachineDefinition) {
  return createInstance<S, E>(def);
}
