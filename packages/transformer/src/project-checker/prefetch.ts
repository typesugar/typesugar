/**
 * Asks many questions in one message, where macros turn out to ask them one after another.
 */

import * as ts from "typescript";
import { getOrCreateWeak } from "@typesugar/core";
import type { Api, Ast, Node7, Symbol7, Sync, Type7 } from "./api.js";
import type { Nodes } from "./nodes.js";
import { placeOfSymbol } from "./one-place.js";
import type { Questions } from "./questions.js";

/** Whoever asks about more than one in so many asks about most of them. */
const ONE_IN = 16;
const isEnough = (asked: number, all: number): boolean => asked === Math.ceil(all / ONE_IN) + 1;

/** What is asked about most nodes in a place, if about any. */
const METHODS = [
  "getSymbolAtLocation",
  "getTypeAtLocation",
  "getResolvedSignature",
  "getContextualType",
] as const;
type Ahead = (typeof METHODS)[number];
const ofEach = <T>(what: (method: Ahead) => T): Record<Ahead, T> =>
  Object.fromEntries(METHODS.map((method) => [method, what(method)])) as Record<Ahead, T>;

const isAhead = (method: string): method is Ahead =>
  (METHODS as readonly string[]).includes(method);

/** The node to ask about for the answer about `node`. */
export const whereToAsk = (method: string, node: ts.Node): ts.Node =>
  method === "getSymbolAtLocation" ? placeOfSymbol(node) : node;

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
const habits = ofEach(() => new Map<number, Habit>());

function habitOf(method: Ahead, place: Place): Habit {
  const known = habits[method];
  let habit = known.get(place.number);
  if (!habit) known.set(place.number, (habit = { asked: 0, all: 0 }));
  return habit;
}

/** The nodes of one file that stand in the same place. */
interface Place {
  readonly number: number;
  readonly nodes: readonly ts.Node[];
  readonly asked: Record<Ahead, Set<ts.Node>>;
}

interface AskedFile {
  readonly places: Map<number, Place>;
  count: number;
}

/**
 * The nodes of a file that stand in the same place (the receiver of a method, the argument of a
 * call): a macro that asks about a second one is likely to ask about them all, so the others are
 * asked about in one message. Where that was so in other files, the places come together.
 */
export class InTheSamePlace {
  /** Undefined for a file that macros don't work on. */
  private readonly files = new Map<ts.SourceFile, AskedFile | undefined>();

  constructor(
    private readonly api: Api,
    private readonly checker7: Sync.Checker,
    private readonly nodes: Nodes,
    private readonly questions: Questions,
    private readonly isWorkedOn: (file: ts.SourceFile) => boolean,
    /** For the symbols that names stand for, which are asked about next. */
    private readonly found: (symbols: readonly Symbol7[]) => void
  ) {}

  /** `method` is about to be asked about `node`. */
  beforeAsking(method: string, node: ts.Node, node7: Node7): void {
    if (!isAhead(method)) return;
    const file = this.fileOf(node);
    const place = file?.places.get(placeOf(node));
    const asked = place?.asked[method];
    if (!file || !place || !asked || asked.has(node)) return;
    asked.add(node);
    file.count += 1;
    if (file.count === BEFORE_THE_USUAL) this.askTheUsual(file);
    else if (file.count > BEFORE_THE_USUAL) habitOf(method, place).asked += 1;
    if (!isEnough(asked.size, place.nodes.length) || this.questions.has(method, [node7])) return;
    this.ask({ ...ofEach(() => []), [method]: place.nodes });
  }

  private fileOf(node: ts.Node): AskedFile | undefined {
    const file = node.getSourceFile();
    if (!this.files.has(file)) {
      const places = this.isWorkedOn(file) ? placesIn(file) : undefined;
      this.files.set(file, places && { places, count: 0 });
    }
    return this.files.get(file);
  }

  private askTheUsual({ places }: AskedFile): void {
    const usual = ofEach((method) =>
      [...places.values()].flatMap((place) => {
        const habit = habitOf(method, place);
        const isUsual = habit.asked * 2 > habit.all;
        habit.all += place.nodes.length;
        habit.asked += place.asked[method].size;
        return isUsual ? place.nodes : [];
      })
    );
    this.ask(usual);
  }

  private ask(about: Record<Ahead, readonly ts.Node[]>): void {
    const { api, checker7, questions } = this;
    const unknown = ofEach((method) =>
      [...new Set(about[method].map((node) => whereToAsk(method, node)))].flatMap((node) => {
        const node7 = this.nodes.of(node);
        return node7 && !questions.has(method, [node7]) ? [node7] : [];
      })
    );
    const { getSymbolAtLocation: named, getTypeAtLocation: typed } = unknown;
    const { getResolvedSignature: called, getContextualType: placed } = unknown;
    if (METHODS.every((method) => unknown[method].length === 0)) return;
    const [symbols, types, ...others] = questions.send("the usual questions about a file", () =>
      api.process.batch(
        checker7.getSymbolAtLocation.gen(named),
        checker7.getTypeAtLocation.gen(typed),
        ...called.map((node) => checker7.getResolvedSignature.gen(node as Ast.CallExpression)),
        ...placed.map((node) => checker7.getContextualType.gen(node as Ast.Expression))
      )
    );
    const give = (method: Ahead, answers: readonly unknown[]) =>
      unknown[method].forEach((node, i) => questions.give(method, [node], answers[i]));
    give("getSymbolAtLocation", symbols as (Symbol7 | undefined)[]);
    give("getTypeAtLocation", types as Type7[]);
    give("getResolvedSignature", others);
    give("getContextualType", others.slice(called.length));
    this.found((symbols as (Symbol7 | undefined)[]).flatMap((symbol) => symbol ?? []));
  }
}

/** By place, for every program that has the file. */
const nodesOfFiles = new WeakMap<ts.SourceFile, ReadonlyMap<number, readonly ts.Node[]>>();

const placesIn = (file: ts.SourceFile): Map<number, Place> =>
  new Map(
    [...getOrCreateWeak(nodesOfFiles, file, () => nodesByPlace(file))].map(([number, nodes]) => [
      number,
      { number, nodes, asked: ofEach(() => new Set()) },
    ])
  );

function nodesByPlace(file: ts.SourceFile): ReadonlyMap<number, readonly ts.Node[]> {
  const places = new Map<number, ts.Node[]>();
  const visit = (node: ts.Node): void => {
    const number = placeOf(node);
    const nodes = places.get(number);
    if (nodes) nodes.push(node);
    else places.set(number, [node]);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(file, visit);
  return places;
}

const ROLES = ["name", "expression", "left", "initializer", "typeName"];

/** The kind of a node, that of its parent, and which part of the parent it is, in one number. */
function placeOf(node: ts.Node): number {
  const parent = node.parent as (ts.Node & Record<string, unknown>) | undefined;
  const role = ROLES.findIndex((role) => parent?.[role] === node) + 1;
  return (node.kind * 1000 + (parent?.kind ?? 0)) * 10 + role;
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
