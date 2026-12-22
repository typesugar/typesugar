import type { Graph, StateMachineDefinition } from "./types.js";
import { createDigraph } from "./graph.js";
import { defineStateMachine } from "./state-machine.js";

const ARROW_HELP = 'Edges are written "a -> b", in undirected graphs too.';

/**
 * Parse a digraph from a compact DSL.
 *
 * Syntax — one rule per line:
 *   `nodeId -> target1, target2, ...`
 *
 * Edges can optionally carry a label in brackets:
 *   `a -> b [label], c`
 *
 * Labels may not contain commas or brackets, arrows cannot be chained
 * (`a -> b -> c`), and names may not contain another arrow (`--`, `<-`, `=>`),
 * a separate `-`, `<` or `>` at either end, brackets, or a `#` at the start or after a space. All are rejected with a
 * `SyntaxError`.
 *
 * Blank lines and lines starting with `#` are ignored.
 *
 * @example
 * ```ts
 * const g = parseDigraph(`
 *   a -> b, c
 *   b -> d
 *   c -> d
 * `);
 * ```
 */
export function parseDigraph(source: string): Graph {
  const nodes = new Set<string>();
  const edges: [string, string, string?][] = [];

  const declare = (name: string, line: string): string => {
    const problem = /--|<-|=>|- >|^[-<>]+\s|\s[-<>][-<>.]*$/.test(name)
      ? ARROW_HELP
      : /(^|\s)#/.test(name)
        ? "Comments go on their own line."
        : /[[\]]/.test(name)
          ? 'Labels follow a target: "a -> b [label]".'
          : undefined;
    if (problem) throw new SyntaxError(`Invalid node "${name}" in: "${line.trim()}". ${problem}`);
    nodes.add(name);
    return name;
  };

  for (const rawLine of source.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;

    const arrowIdx = line.indexOf("->");
    if (arrowIdx === -1) {
      declare(line, rawLine);
      continue;
    }

    // "-->", "<->" and "->>" contain "->". A name that ends in "-" has a space after it.
    if (/[-<]$/.test(line.slice(0, arrowIdx)) || line[arrowIdx + 2] === ">") {
      throw new SyntaxError(`Unknown arrow in: "${line}". ${ARROW_HELP}`);
    }
    const from = line.slice(0, arrowIdx).trim();
    if (!from) throw new SyntaxError(`Missing source node in: "${rawLine}"`);
    declare(from, rawLine);

    const targetsPart = line.slice(arrowIdx + 2).trim();
    if (!/[^\s,]/.test(targetsPart)) {
      throw new SyntaxError(`Missing targets in: "${rawLine}"`);
    }

    if (targetsPart.includes("->")) {
      throw new SyntaxError(
        `Chained arrows are not supported in: "${rawLine}". Write one "a -> b" rule per line.`
      );
    }

    for (const segment of targetsPart.split(",")) {
      const trimmed = segment.trim();
      if (!trimmed) continue;

      const bracketMatch = trimmed.match(/^([^[\]]*[^\s[\]])\s*\[([^[\]]+)\]$/);
      if (!bracketMatch && /[[\]]/.test(trimmed)) {
        throw new SyntaxError(
          `Invalid edge target "${trimmed}" in: "${rawLine}". ` +
            `Labels are written "target [label]" and may not contain commas or brackets.`
        );
      }
      if (bracketMatch) {
        edges.push([from, declare(bracketMatch[1], rawLine), bracketMatch[2]]);
      } else {
        edges.push([from, declare(trimmed, rawLine)]);
      }
    }
  }

  return createDigraph([...nodes], edges);
}

/**
 * Parse a state machine from a transition DSL.
 *
 * Syntax — one transition per line:
 *   `FromState --event--> ToState`
 *
 * Options can be specified with special directives:
 *   `@initial StateName`
 *   `@terminal State1, State2`
 *
 * `@terminal` may be repeated, and the states add up. `@initial` may appear once.
 * State names have no spaces or commas, and don't start with `#`.
 *
 * Blank lines and lines starting with `#` are ignored.
 *
 * @example
 * ```ts
 * const sm = parseStateMachine(`
 *   @initial Idle
 *   @terminal Done
 *   Idle --start--> Running
 *   Running --pause--> Paused
 *   Running --finish--> Done
 *   Paused --resume--> Running
 * `);
 * ```
 */
export function parseStateMachine(source: string): StateMachineDefinition {
  const transitions: Array<{ from: string; event: string; to: string }> = [];
  let initial: string | undefined;
  let terminal: string[] | undefined;

  for (const rawLine of source.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;

    const directive = line.match(/^@(initial|terminal)(?:\s+(.*))?$/);
    if (directive) {
      const names = (directive[2] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (names.length === 0) {
        throw new SyntaxError(`Missing state name in: "${line}"`);
      }
      const spaced = names.find((name) => /^#|\s/.test(name));
      if (spaced !== undefined) {
        throw new SyntaxError(
          `Invalid state name "${spaced}" in: "${line}". ` +
            `State names have no spaces, and comments go on their own line.`
        );
      }
      if (directive[1] === "terminal") {
        terminal = [...new Set([...(terminal ?? []), ...names])];
        continue;
      }
      if (initial !== undefined || names.length > 1) {
        throw new SyntaxError(`A state machine has one initial state, in: "${line}"`);
      }
      initial = names[0];
      continue;
    }

    const match = line.match(/^([^\s,]+)\s+--(\S+)-->\s+([^\s,#][^\s,]*)$/);
    if (!match) {
      throw new SyntaxError(
        `Invalid state machine transition: "${rawLine}". Expected: "State --event--> State"`
      );
    }
    transitions.push({ from: match[1], event: match[2], to: match[3] });
  }

  if (transitions.length === 0) {
    throw new SyntaxError("State machine definition has no transitions");
  }

  return defineStateMachine(transitions, { initial, terminal });
}
