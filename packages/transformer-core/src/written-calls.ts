/**
 * What function-calls.ts wrote in the text of a file, for the transformer, which has to know
 * what it is that the source doesn't have so. The instances in a call are recorded by
 * `@typesugar/macros` (`recordAddedInstances`), whose lookup has to leave them out.
 *
 * Kept by SourceFile and not by the file's name: `watch` and the editor go on with the
 * SourceFiles of an earlier program, and drop them when their text changes.
 */

import * as ts from "typescript";
import {
  forEachDescendant,
  type OfferedMethod,
  recordSourceOfText,
  type SourceOfText,
} from "@typesugar/core";
import { type CheckedStart, isChainLink, readChainLink } from "./chain-start.js";

export interface WrittenCalls {
  /** What the functions are members of: `ops` for a `p.same(q)` that is `ops.same(p, q)`. */
  readonly qualifiers: ReadonlySet<string>;
  readonly chains: readonly WrittenChain[];
  // remove-in 0.7.0: this, which only TS9054 reads
  /** By where `join` starts in `near.join(a, b)`, or `same` in `same(a, b)`. */
  readonly methods: ReadonlyMap<number, WrittenMethod>;
}

// remove-in 0.7.0: this, which only TS9054 reads
/** The method that a call was written for. */
export interface WrittenMethod {
  readonly method: string;
  /** What offers it, where it is an instance's. */
  readonly offers?: OfferedMethod;
}

/** A call after a `?.`, by positions in the text that has it: `same(it!, q)` for `it?.same(q)`. */
export interface WrittenChain {
  /** Where the name before the `(` starts. */
  readonly name: number;
  /** The end of `it!`. */
  readonly value: number;
  /** Is the start of the chain written before that name (`chainLinkText`)? */
  readonly hasStart: boolean;
}

/** A {@link WrittenChain} by its nodes. */
export interface ChainedCall {
  /** The value that the `?.` tests, with the `!` after it. */
  readonly value: ts.NonNullExpression;
  /** The function, where the text has the start of the chain in its place. */
  readonly callee?: ts.Expression;
  readonly start?: CheckedStart;
}

const written = new WeakMap<ts.SourceFile, WrittenCalls>();

export function recordWrittenCalls(
  file: ts.SourceFile,
  calls: WrittenCalls & Pick<SourceOfText, "source" | "rangeOf">
): void {
  const { source, rangeOf } = calls;
  written.set(file, calls);
  recordSourceOfText(file, { source, rangeOf, startsChain: isChainLink });
}

export function writtenCallsOf(file: ts.SourceFile): WrittenCalls | undefined {
  return written.get(file);
}

const NONE: ReadonlyMap<ts.Node, ChainedCall> = new Map();

/** The calls of `file` that are written so after a `?.`, by node. */
export function chainedCallsOf(file: ts.SourceFile): ReadonlyMap<ts.Node, ChainedCall> {
  const chains = written.get(file)?.chains ?? [];
  if (chains.length === 0) return NONE;
  const byName = new Map(chains.map((chain) => [chain.name, chain]));
  const calls = new Map<WrittenChain, ts.CallExpression>();
  const values = new Map<number, ts.NonNullExpression>();
  forEachDescendant(file, (node) => {
    if (ts.isNonNullExpression(node)) values.set(node.end, node);
    if (!ts.isCallExpression(node)) return;
    const { expression } = node;
    const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
    const chain = byName.get(name.getStart(file));
    if (chain) calls.set(chain, node);
  });
  const found = new Map<ts.Node, ChainedCall>();
  for (const chain of chains) {
    const call = calls.get(chain);
    const value = values.get(chain.value);
    const link = call && chain.hasStart ? readChainLink(ts.factory, call) : undefined;
    if (!call || !value || (chain.hasStart && !link)) {
      throw new Error(`typesugar lost a call that it wrote in ${file.fileName}`);
    }
    found.set(call, { value, ...link });
  }
  return found;
}
