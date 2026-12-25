/**
 * Asks many questions in one message, where macros turn out to ask them one after another.
 */

import * as ts from "typescript";
import type { Api, Node7, Signature7, Symbol7, Sync, Type7 } from "./api.js";
import type { Nodes } from "./nodes.js";
import type { Questions } from "./questions.js";

/** Whoever asks about more than one in so many asks about most of them. */
const ONE_IN = 16;
const isEnough = (asked: number, all: number): boolean => asked === Math.ceil(all / ONE_IN) + 1;

/** What is asked about most nodes of a kind, if about any. */
const METHODS = ["getSymbolAtLocation", "getTypeAtLocation", "getResolvedSignature"] as const;
type Ahead = (typeof METHODS)[number];

const isAhead = (method: string): method is Ahead =>
  (METHODS as readonly string[]).includes(method);

/**
 * The nodes of a file that stand in the same place (the receiver of a method, the argument of a
 * call): a macro that asks about a second one is likely to ask about them all, so the others are
 * asked about in one message.
 */
export class InTheSamePlace {
  private readonly files = new Map<
    ts.SourceFile,
    { readonly nodes: Map<string, ts.Node[]>; readonly asked: Map<string, number> }
  >();

  constructor(
    private readonly api: Api,
    private readonly checker7: Sync.Checker,
    private readonly nodes: Nodes,
    private readonly questions: Questions
  ) {}

  /** `method` is about to be asked about `node`, a node of a file that macros work on. */
  beforeAsking(method: string, node: ts.Node, node7: Node7): void {
    if (!isAhead(method) || this.questions.has(method, [node7])) return;
    const file = node.getSourceFile();
    let known = this.files.get(file);
    if (!known) this.files.set(file, (known = { nodes: nodesByPlace(file), asked: new Map() }));
    const place = placeOf(node);
    const all = known.nodes.get(place);
    if (!all) return;
    const what = `${method} ${place}`;
    const asked = (known.asked.get(what) ?? 0) + 1;
    known.asked.set(what, asked);
    if (!isEnough(asked, all.length)) return;
    const others = all.flatMap((other) => this.nodes.of(other) ?? []);
    this.ask(
      method,
      others.filter((other) => !this.questions.has(method, [other]))
    );
  }

  private ask(method: Ahead, about: readonly Node7[]): void {
    const answers = this.questions.send(method, () => this.answers(method, about));
    about.forEach((node, i) => this.questions.give(method, [node], answers[i]));
  }

  private answers(
    method: Ahead,
    about: readonly Node7[]
  ): readonly (Symbol7 | Type7 | Signature7 | undefined)[] {
    if (method !== "getResolvedSignature") return this.checker7[method](about);
    const questions = about.map((node) =>
      this.checker7.getResolvedSignature.gen(
        node as Parameters<Sync.Checker["getResolvedSignature"]>[0]
      )
    );
    return this.api.process.batch(...questions);
  }
}

function nodesByPlace(file: ts.SourceFile): Map<string, ts.Node[]> {
  const found = new Map<string, ts.Node[]>();
  const visit = (node: ts.Node): void => {
    const place = placeOf(node);
    const same = found.get(place);
    if (same) same.push(node);
    else found.set(place, [node]);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(file, visit);
  return found;
}

const ROLES = ["name", "expression", "left", "initializer", "typeName"];

function placeOf(node: ts.Node): string {
  const parent = node.parent as (ts.Node & Record<string, unknown>) | undefined;
  return `${node.kind} ${parent?.kind} ${ROLES.find((role) => parent?.[role] === node)}`;
}

const isAlias = (symbol: Symbol7): boolean =>
  ((symbol.flags as number) & ts.SymbolFlags.Alias) !== 0;

/**
 * What the exports of a module stand for. Whoever looks at many looks at them all (the scan for
 * instances), and a package has hundreds.
 */
export class Exported {
  private readonly listOf = new Map<Symbol7, { readonly all: readonly Symbol7[]; asked: number }>();

  constructor(
    private readonly api: Api,
    private readonly checker7: Sync.Checker,
    private readonly questions: Questions
  ) {}

  add(symbols: readonly Symbol7[]): void {
    const list = { all: symbols.filter(isAlias), asked: 0 };
    for (const symbol of list.all) if (!this.listOf.has(symbol)) this.listOf.set(symbol, list);
  }

  /** `symbol` is about to be asked for what it stands for. */
  beforeAsking(symbol: Symbol7): void {
    const list = this.listOf.get(symbol);
    if (!list || this.questions.has("getAliasedSymbol", [symbol])) return;
    if (!isEnough(++list.asked, list.all.length)) return;
    const others = list.all.filter((s) => !this.questions.has("getAliasedSymbol", [s]));
    const targets = this.questions.send("getAliasedSymbol", () =>
      this.api.process.batch(...others.map((s) => this.checker7.getAliasedSymbol.gen(s)))
    );
    others.forEach((s, i) => this.questions.give("getAliasedSymbol", [s], targets[i]));
  }
}
