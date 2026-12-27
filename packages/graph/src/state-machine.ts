import type {
  Graph,
  StateMachineDefinition,
  StateMachineInstance,
  Transition,
  VerificationResult,
} from "./types.js";
import { adjacencyList, createDigraph } from "./graph.js";
import { eqString, hashString } from "@typesugar/std";
import { bfs, detectCycles, reverseGraph } from "./algorithms.js";
import { graphLike } from "./typeclass.js";

/**
 * Build a state machine definition from a list of transitions.
 * States are inferred from the transitions unless explicitly provided.
 */
export function defineStateMachine(
  transitions: Array<{ from: string; event: string; to: string }>,
  options?: { initial?: string; terminal?: string[] }
): StateMachineDefinition {
  const stateSet = new Set<string>();
  for (const t of transitions) {
    stateSet.add(t.from);
    stateSet.add(t.to);
  }
  const states = [...stateSet];
  const initial = options?.initial ?? transitions[0]?.from ?? states[0];
  if (!initial) {
    throw new Error("Cannot define a state machine with no states");
  }
  return {
    states,
    transitions: transitions.map((t) => ({
      from: t.from,
      event: t.event,
      to: t.to,
    })),
    initial,
    terminal: options?.terminal,
  };
}

/**
 * Verify a state machine definition for structural issues.
 *
 * `trappedStates` doesn't affect `valid`: a service that runs forever and can
 * only end by failing has them on purpose.
 *
 * `cycles` is computed lazily, on first read: enumerating every elementary
 * cycle is exponential for densely connected machines (e.g. a "reset" event
 * from every state), and `valid` doesn't depend on it. The `stateMachine`
 * macro calls `verify()` at build time and never reads `cycles`.
 */
export function verify(sm: StateMachineDefinition): VerificationResult {
  const states = allStates(sm);
  const undeclared = [...new Set([sm.initial, ...(sm.terminal ?? [])])].filter(
    (s) => !states.has(s)
  );
  const reached = reachableStates(sm);
  // From an undeclared initial state nothing is reachable, which says nothing
  // about the other states.
  const unreachable = states.has(sm.initial) ? [...states].filter((s) => !reached.has(s)) : [];
  const deadEnds = deadEndStates(sm);
  // A mistyped terminal name would make every state that leads to it look trapped.
  const trapped =
    undeclared.length > 0 ? [] : trappedStates(sm, deadEnds).filter((s) => reached.has(s));
  const nondet = nondeterministicTransitions(sm);
  let cycles: string[][] | undefined;

  return {
    valid: [undeclared, unreachable, deadEnds, nondet].every((l) => l.length === 0),
    undeclaredStates: undeclared,
    unreachableStates: unreachable,
    deadEndStates: deadEnds,
    trappedStates: trapped,
    nondeterministic: nondet,
    get cycles() {
      return (cycles ??= detectCycles(toGraph(sm), graphLike(), eqString, hashString));
    },
  };
}

/** Create an immutable state machine instance. */
export function createInstance<S extends string, E extends string>(
  sm: StateMachineDefinition,
  initialState?: S
): StateMachineInstance<S, E> {
  const current = (initialState ?? sm.initial) as S;

  const transitionMap = new Map<string, Transition[]>();
  for (const t of sm.transitions) {
    if (!transitionMap.has(t.from)) transitionMap.set(t.from, []);
    transitionMap.get(t.from)!.push(t);
  }

  function buildInstance(state: S): StateMachineInstance<S, E> {
    return {
      current: state,
      transition(event: E): StateMachineInstance<S, E> {
        const ts = transitionMap.get(state) ?? [];
        const match = ts.find((t) => t.event === (event as string));
        if (!match) {
          throw new Error(`No transition from state "${state}" on event "${event as string}"`);
        }
        return buildInstance(match.to as S);
      },
      canTransition(event: E): boolean {
        const ts = transitionMap.get(state) ?? [];
        return ts.some((t) => t.event === (event as string));
      },
      availableEvents(): E[] {
        const ts = transitionMap.get(state) ?? [];
        return [...new Set(ts.map((t) => t.event))] as E[];
      },
    };
  }

  return buildInstance(current);
}

/** The listed states, then any that only a transition names. */
function allStates(sm: StateMachineDefinition): Set<string> {
  return new Set([...sm.states, ...sm.transitions.flatMap((t) => [t.from, t.to])]);
}

/** Convert a state machine to its underlying directed graph. */
export function toGraph(sm: StateMachineDefinition): Graph {
  return createDigraph(
    [...sm.states],
    sm.transitions.map((t) => [t.from, t.to, t.event])
  );
}

/** Words a Mermaid state diagram reads as syntax, in any letter case, and the IDs it uses itself. */
const MERMAID_WORDS = new Set(
  "accdescr acctitle as class classdef click default direction end hide href note root root_end root_start scale state style".split(
    " "
  )
);

/**
 * Draw a state machine as a Mermaid state diagram, for a README, a pull request
 * or any other page that renders Mermaid.
 *
 * @example
 * ```ts
 * toMermaid(parseStateMachine(`
 *   @initial Draft
 *   @terminal Published
 *   Draft --publish--> Published
 * `));
 * // stateDiagram-v2
 * //   [*] --> Draft
 * //   Draft --> Published: publish
 * //   Published --> [*]
 * ```
 */
export function toMermaid(sm: StateMachineDefinition): string {
  // Mermaid IDs are plain words. Any other name gets a generated ID and keeps
  // its text as the label.
  const isPlain = (name: string): boolean =>
    /^[A-Za-z]\w*$/.test(name) &&
    !/direction$/i.test(name) &&
    !MERMAID_WORDS.has(name.toLowerCase());
  const escape = (text: string): string =>
    text
      .replace(/[^\p{L}\p{N} _.,-]/gu, (c) => `#${c.codePointAt(0)};`)
      // Mermaid reads "direction TB" as a statement wherever it is in a line,
      // even with the line break between the two words.
      .replace(/d(?=irection(?:\s|$))/gi, (c) => `#${c.codePointAt(0)};`);

  const names = new Set([
    sm.initial,
    ...sm.states,
    ...sm.transitions.flatMap((t) => [t.from, t.to]),
    ...(sm.terminal ?? []),
  ]);
  const ids = new Map<string, string>();
  const lines = ["stateDiagram-v2"];
  let next = 1;
  for (const name of names) {
    if (isPlain(name)) {
      ids.set(name, name);
      continue;
    }
    while (names.has(`s${next}`)) next++;
    ids.set(name, `s${next}`);
    lines.push(`  state "${escape(name)}" as s${next++}`);
  }

  lines.push(`  [*] --> ${ids.get(sm.initial)}`);
  for (const t of sm.transitions) {
    lines.push(`  ${ids.get(t.from)} --> ${ids.get(t.to)}: ${escape(t.event)}`);
  }
  for (const name of new Set(sm.terminal ?? [])) lines.push(`  ${ids.get(name)} --> [*]`);
  return lines.join("\n");
}

/** Find all states reachable from the initial state. */
export function reachableStates(sm: StateMachineDefinition): Set<string> {
  return new Set(bfs(toGraph(sm), sm.initial, graphLike(), eqString, hashString));
}

/** Find states with no outgoing transitions that aren't terminal. */
export function deadEndStates(sm: StateMachineDefinition): string[] {
  const terminal = new Set(sm.terminal ?? []);
  const hasOutgoing = new Set(sm.transitions.map((t) => t.from));
  return [...allStates(sm)].filter((s) => !hasOutgoing.has(s) && !terminal.has(s));
}

/** States from which no terminal state and no dead end can be reached. */
function trappedStates(sm: StateMachineDefinition, deadEnds: readonly string[]): string[] {
  if (!sm.terminal || sm.terminal.length === 0) return [];
  const reversed = adjacencyList(reverseGraph(toGraph(sm)));
  const leavesLoop = new Set([...sm.terminal, ...deadEnds]);
  // Iteration reaches the states added below.
  for (const state of leavesLoop) {
    for (const source of reversed.get(state) ?? []) leavesLoop.add(source);
  }
  return [...allStates(sm)].filter((s) => !leavesLoop.has(s));
}

/** Transitions where one state and event lead to several targets. */
export function nondeterministicTransitions(
  sm: StateMachineDefinition
): Array<{ state: string; event: string; targets: string[] }> {
  const grouped = new Map<string, Map<string, Set<string>>>();
  for (const t of sm.transitions) {
    if (!grouped.has(t.from)) grouped.set(t.from, new Map());
    const eventMap = grouped.get(t.from)!;
    if (!eventMap.has(t.event)) eventMap.set(t.event, new Set());
    eventMap.get(t.event)!.add(t.to);
  }

  const results: Array<{ state: string; event: string; targets: string[] }> = [];
  for (const [state, eventMap] of grouped) {
    for (const [event, targets] of eventMap) {
      if (targets.size > 1) {
        results.push({ state, event, targets: [...targets] });
      }
    }
  }
  return results;
}
