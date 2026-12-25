/**
 * Asks many questions in one message, where macros turn out to ask them one after another.
 */

import * as ts from "typescript";
import type { Api, Ast, Node7, Symbol7, Sync, Type7 } from "./api.js";
import type { Nodes } from "./nodes.js";
import type { Questions } from "./questions.js";

/** Whoever asks about more than one in so many asks about most of them. */
const ONE_IN = 16;
const isEnough = (asked: number, all: number): boolean => asked === Math.ceil(all / ONE_IN) + 1;

/** What is asked about most nodes of a kind, if about any. */
const METHODS = [
  "getSymbolAtLocation",
  "getTypeAtLocation",
  "getResolvedSignature",
  "getContextualType",
] as const;
type Ahead = (typeof METHODS)[number];

const isAhead = (method: string): method is Ahead =>
  (METHODS as readonly string[]).includes(method);

/** Questions about a file before those that are usual for its places are asked. */
const BEFORE_THE_USUAL = 10;

/** How many of the nodes in a place, over the files so far, a method was asked about. */
interface Habit {
  asked: number;
  all: number;
}

/**
 * By method and place, for the whole process: which questions the macros in use ask. It only
 * decides which are sent together.
 */
const habits = new Map<Ahead, Map<string, Habit>>(METHODS.map((method) => [method, new Map()]));

function habitOf(method: Ahead, place: string): Habit {
  const known = habits.get(method)!;
  let habit = known.get(place);
  if (!habit) known.set(place, (habit = { asked: 0, all: 0 }));
  return habit;
}

interface AskedFile {
  readonly nodes: ReadonlyMap<string, readonly ts.Node[]>;
  /** What was asked about, by method and place. */
  readonly asked: ReadonlyMap<Ahead, Map<string, Set<Node7>>>;
  count: number;
}

/**
 * The nodes of a file that stand in the same place (the receiver of a method, the argument of a
 * call): a macro that asks about a second one is likely to ask about them all, so the others are
 * asked about in one message. Where that was so in other files, the places come together.
 */
export class InTheSamePlace {
  private readonly files = new Map<ts.SourceFile, AskedFile>();

  constructor(
    private readonly api: Api,
    private readonly checker7: Sync.Checker,
    private readonly nodes: Nodes,
    private readonly questions: Questions,
    /** For the symbols that names stand for, which are asked about next. */
    private readonly found: (symbols: readonly Symbol7[]) => void
  ) {}

  /** `method` is about to be asked about `node`, a node of a file that macros work on. */
  beforeAsking(method: string, node: ts.Node, node7: Node7): void {
    if (!isAhead(method)) return;
    const file = node.getSourceFile();
    let known = this.files.get(file);
    if (!known) {
      known = { nodes: nodesByPlace(file), asked: askedNone(), count: 0 };
      this.files.set(file, known);
    }
    const place = placeOf(node);
    const all = known.nodes.get(place);
    if (!all) return;
    const byPlace = known.asked.get(method)!;
    let asked = byPlace.get(place);
    if (!asked) byPlace.set(place, (asked = new Set()));
    if (asked.has(node7)) return;
    asked.add(node7);
    known.count += 1;
    if (known.count === BEFORE_THE_USUAL) this.askTheUsual(known);
    else if (known.count > BEFORE_THE_USUAL) habitOf(method, place).asked += 1;
    if (this.questions.has(method, [node7]) || !isEnough(asked.size, all.length)) return;
    this.ask([[method, all]]);
  }

  private askTheUsual({ nodes, asked }: AskedFile): void {
    const usual = METHODS.map((method) => {
      const places = [...nodes].filter(([place, { length }]) => {
        const habit = habitOf(method, place);
        const isUsual = habit.asked * 2 > habit.all;
        habit.all += length;
        habit.asked += asked.get(method)!.get(place)?.size ?? 0;
        return isUsual;
      });
      return [method, places.flatMap(([, all]) => all)] as const;
    });
    this.ask(usual);
  }

  private ask(about: readonly (readonly [Ahead, readonly ts.Node[]])[]): void {
    const { api, checker7, questions } = this;
    const unknown = (method: Ahead) => {
      const [, nodes = []] = about.find(([m]) => m === method) ?? [];
      const all = nodes.flatMap((node) => this.nodes.of(node) ?? []);
      return all.filter((node) => !questions.has(method, [node]));
    };
    const named = unknown("getSymbolAtLocation");
    const typed = unknown("getTypeAtLocation");
    const called = unknown("getResolvedSignature");
    const placed = unknown("getContextualType");
    if (named.length + typed.length + called.length + placed.length === 0) return;
    const [symbols, types, ...others] = questions.send("the usual questions about a file", () =>
      api.process.batch(
        checker7.getSymbolAtLocation.gen(named),
        checker7.getTypeAtLocation.gen(typed),
        ...called.map((node) => checker7.getResolvedSignature.gen(node as Ast.CallExpression)),
        ...placed.map((node) => checker7.getContextualType.gen(node as Ast.Expression))
      )
    );
    const give = (method: Ahead, nodes: readonly Node7[], answers: readonly unknown[]) =>
      nodes.forEach((node, i) => questions.give(method, [node], answers[i]));
    give("getSymbolAtLocation", named, symbols as (Symbol7 | undefined)[]);
    this.found((symbols as (Symbol7 | undefined)[]).flatMap((symbol) => symbol ?? []));
    give("getTypeAtLocation", typed, types as Type7[]);
    give("getResolvedSignature", called, others);
    give("getContextualType", placed, others.slice(called.length));
  }
}

const askedNone = (): AskedFile["asked"] => new Map(METHODS.map((method) => [method, new Map()]));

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

/**
 * The symbols of a list, the exports of a module or the properties of a type: whoever asks what
 * many of them stand for, or their types, asks it of them all, and a package has hundreds.
 */
export class InTheSameList {
  private readonly listOf = new Map<Symbol7, { readonly all: readonly Symbol7[]; asked: number }>();

  constructor(
    private readonly method: "getAliasedSymbol" | "getImmediateAliasedSymbol" | "getTypeOfSymbol",
    private readonly ask: (symbols: readonly Symbol7[]) => readonly unknown[],
    private readonly questions: Questions
  ) {}

  add(symbols: readonly Symbol7[]): void {
    const list = { all: symbols, asked: 0 };
    for (const symbol of symbols) if (!this.listOf.has(symbol)) this.listOf.set(symbol, list);
  }

  /** `symbol` is about to be asked about. */
  beforeAsking(symbol: Symbol7): void {
    const { method, questions } = this;
    const list = this.listOf.get(symbol);
    if (!list || questions.has(method, [symbol])) return;
    if (!isEnough(++list.asked, list.all.length)) return;
    const others = list.all.filter((s) => !questions.has(method, [s]));
    const answers = questions.send(method, () => this.ask(others));
    others.forEach((s, i) => questions.give(method, [s], answers[i]));
  }
}
