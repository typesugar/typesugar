/**
 * Asks many questions in one message, where macros turn out to ask them one after another.
 */

import * as ts from "typescript";
import { getOrCreateWeak } from "@typesugar/core";
import type { Api, Ast, Node7, Symbol7, Sync, Type7 } from "./api.js";
import type { Nodes } from "./nodes.js";
import { placeOfSymbol } from "./one-place.js";
import type { Questions } from "./questions.js";

/**
 * Whoever asks about a second one is taken to ask about them all, and about a few without that: in a
 * message of its own, a question costs as much as several that nobody needed.
 */
const isEnough = (asked: number, all: number): boolean => asked > 1 || all <= A_FEW;
const A_FEW = 16;

/** What is asked about most nodes in a place, if about any. */
const METHODS = [
  "getSymbolAtLocation",
  "getTypeAtLocation",
  "getResolvedSignature",
  "getContextualType",
  "getTypeFromTypeNode",
  "getShorthandAssignmentValueSymbol",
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
const BEFORE_THE_USUAL = 3;

/** In how many of the files so far something was asked about the things of one sort. */
interface Habit {
  asked: number;
  all: number;
}

const isUsual = ({ asked, all }: Habit): boolean => asked * 2 > all;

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
  /** The shorthand properties whose value's type was asked for. */
  readonly typed: Set<ts.Node>;
}

interface AskedFile {
  readonly places: Map<number, Place>;
  count: number;
  /** What was asked about the file in the program before an edit. */
  readonly before: AskedNodes | undefined;
  /** What is asked about it now. */
  readonly now: AskedNodes;
}

type AskedNodes = Record<Ahead, Set<ts.Node>>;

/**
 * What the last program that worked on a file asked about it. A file that is expanded again after
 * an edit elsewhere is asked the same again. Like {@link habits}, it only decides what is sent
 * together.
 */
const askedBefore = new WeakMap<ts.SourceFile, AskedNodes>();

/** Questions about a file before those of the last program are asked: another file can ask one. */
const BEFORE_ASKING_AGAIN = 3;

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
    /** The most nodes in a place of a file that are asked about together. */
    private readonly mostIn: (file: ts.SourceFile) => number,
    /** For the symbols that names stand for, and the types of values, which are asked about next. */
    private readonly found: (
      symbols: readonly Symbol7[],
      types: readonly OfOneSort<Type7>[]
    ) => void,
    /** The files that an edit changed, with what they were. */
    edited: readonly (readonly [was: ts.SourceFile, now: ts.SourceFile])[] = []
  ) {
    for (const [was, now] of edited) {
      const before = askedBefore.get(was);
      if (before && !askedBefore.has(now)) askedBefore.set(now, inNewText(before, was, now));
    }
  }

  /** `method` is about to be asked about `node`. */
  beforeAsking(method: string, node: ts.Node, node7: Node7): void {
    if (!isAhead(method)) return;
    const file = this.fileOf(node);
    const place = file.places.get(placeOf(node));
    const asked = place?.asked[method];
    if (!place || !asked || asked.has(node)) return;
    asked.add(node);
    file.now[method].add(node);
    file.count += 1;
    if (file.before) {
      if (file.count === BEFORE_ASKING_AGAIN) this.askAgain(node.getSourceFile(), file.before);
    } else if (file.count === BEFORE_THE_USUAL) {
      askedBefore.set(node.getSourceFile(), file.now);
      this.askTheUsual(file);
    } else if (file.count > BEFORE_THE_USUAL && asked.size === 1) {
      habitOf(method, place).asked += 1;
    }
    if (!isEnough(asked.size, place.nodes.length) || this.questions.has(method, [node7])) return;
    this.ask({ ...ofEach(() => []), [method]: place.nodes });
  }

  /** The type of the value in `{ x }` is about to be asked for: `x` is the name of `property`. */
  beforeTypeOfValue(property: ts.ShorthandPropertyAssignment): void {
    const place = this.fileOf(property).places.get(placeOf(property));
    if (!place || place.typed.has(property)) return;
    place.typed.add(property);
    if (!isEnough(place.typed.size, place.nodes.length)) return;
    const { api, checker7, questions } = this;
    const values = place.nodes.flatMap((node): [Symbol7, Node7][] => {
      const node7 = this.nodes.of(node);
      const name7 = this.nodes.of((node as ts.ShorthandPropertyAssignment).name);
      const value = node7 && questions.known<Symbol7>("getShorthandAssignmentValueSymbol", [node7]);
      if (!value || !name7) return [];
      return questions.has("getTypeOfSymbolAtLocation", [value, name7]) ? [] : [[value, name7]];
    });
    if (values.length === 0) return;
    const types = questions.send("getTypeOfSymbolAtLocation", () =>
      api.process.batch(
        ...values.map(([value, name]) => checker7.getTypeOfSymbolAtLocation.gen(value, name))
      )
    );
    values.forEach((about, i) => questions.give("getTypeOfSymbolAtLocation", about, types[i]));
  }

  private fileOf(node: ts.Node): AskedFile {
    const file = node.getSourceFile();
    let known = this.files.get(file);
    if (!known) {
      const places = placesIn(file, this.mostIn(file));
      const now = ofEach(() => new Set<ts.Node>());
      this.files.set(file, (known = { places, count: 0, before: askedBefore.get(file), now }));
    }
    return known;
  }

  private askAgain(file: ts.SourceFile, before: AskedNodes): void {
    askedBefore.set(file, this.files.get(file)!.now);
    this.ask(ofEach((method) => [...before[method]]));
  }

  private askTheUsual({ places }: AskedFile): void {
    const usual = ofEach((method) =>
      [...places.values()].flatMap((place) => {
        const habit = habitOf(method, place);
        const isWanted = isUsual(habit);
        habit.all += 1;
        if (place.asked[method].size > 0) habit.asked += 1;
        return isWanted ? place.nodes : [];
      })
    );
    this.ask(usual);
  }

  /** The types of `nodes`, which have been asked for. */
  private byPlace(nodes: readonly ts.Node[]): readonly OfOneSort<Type7>[] {
    const places = new Map<string, Type7[]>();
    for (const node of nodes) {
      const node7 = this.nodes.of(node);
      const type = node7 && this.questions.known<Type7>("getTypeAtLocation", [node7]);
      if (!type) continue;
      const sort = String(placeOf(node));
      const types = places.get(sort);
      if (types) types.push(type);
      else places.set(sort, [type]);
    }
    return [...places].map(([sort, things]) => ({ sort, things }));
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
    const { getTypeFromTypeNode: written, getShorthandAssignmentValueSymbol: values } = unknown;
    if (METHODS.every((method) => unknown[method].length === 0)) return;
    const [symbols, types, ...others] = questions.send("the usual questions about a file", () =>
      api.process.batch(
        checker7.getSymbolAtLocation.gen(named),
        checker7.getTypeAtLocation.gen(typed),
        ...called.map((node) => checker7.getResolvedSignature.gen(node as Ast.CallExpression)),
        ...placed.map((node) => checker7.getContextualType.gen(node as Ast.Expression)),
        ...written.map((node) => checker7.getTypeFromTypeNode.gen(node as Ast.TypeNode)),
        ...values.map((node) => checker7.getShorthandAssignmentValueSymbol.gen(node))
      )
    );
    const give = (method: Ahead, answers: readonly unknown[]) =>
      unknown[method].forEach((node, i) => questions.give(method, [node], answers[i]));
    give("getSymbolAtLocation", symbols as (Symbol7 | undefined)[]);
    give("getTypeAtLocation", types as Type7[]);
    give("getResolvedSignature", others);
    give("getContextualType", others.slice(called.length));
    give("getTypeFromTypeNode", others.slice(called.length + placed.length));
    give("getShorthandAssignmentValueSymbol", others.slice(others.length - values.length));
    this.found(
      (symbols as (Symbol7 | undefined)[]).flatMap((symbol) => symbol ?? []),
      this.byPlace(about.getTypeAtLocation)
    );
  }
}

/** Things that are likely to be asked the same, as others of the sort were. */
export interface OfOneSort<T> {
  readonly sort: string;
  readonly things: readonly T[];
}

/** The nodes of `asked` in the file after an edit, but for those in a statement with another text. */
function inNewText(asked: AskedNodes, was: ts.SourceFile, now: ts.SourceFile): AskedNodes {
  const same = new Map<ts.Node, ts.Node>();
  const pair = (a: ts.Node, b: ts.Node): void => {
    same.set(a, b);
    const others = childrenOf(b);
    childrenOf(a).forEach((child, i) => others[i] && pair(child, others[i]));
  };
  const textOf = (file: ts.SourceFile, at: number) => {
    const statement = file.statements[at] as ts.Statement | undefined;
    return statement && file.text.slice(statement.pos, statement.end);
  };
  const all = was.statements.length;
  const more = now.statements.length - all;
  let first = 0;
  while (first < all && textOf(was, first) === textOf(now, first)) first += 1;
  let last = all;
  while (
    last > first &&
    last + more > first &&
    textOf(was, last - 1) === textOf(now, last - 1 + more)
  ) {
    last -= 1;
  }
  was.statements.forEach((statement, i) => {
    if (i < first) pair(statement, now.statements[i]);
    else if (i >= last) pair(statement, now.statements[i + more]);
  });
  return ofEach((method) => new Set([...asked[method]].flatMap((node) => same.get(node) ?? [])));
}

function childrenOf(node: ts.Node): ts.Node[] {
  const children: ts.Node[] = [];
  ts.forEachChild(node, (child) => void children.push(child));
  return children;
}

/** By place, for every program that has the file. */
const nodesOfFiles = new WeakMap<ts.SourceFile, ReadonlyMap<number, readonly ts.Node[]>>();

/** Those with at most `most` nodes. */
function placesIn(file: ts.SourceFile, most: number): Map<number, Place> {
  const places = new Map<number, Place>();
  if (most === 0) return places;
  for (const [number, nodes] of getOrCreateWeak(nodesOfFiles, file, () => nodesByPlace(file))) {
    if (nodes.length > most) continue;
    places.set(number, { number, nodes, asked: ofEach(() => new Set()), typed: new Set() });
  }
  return places;
}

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

interface List<T> {
  /** Those that nothing was asked about yet. */
  readonly all: readonly T[];
  readonly habit: Habit;
  readonly asked: Set<T>;
}

/**
 * Things of one list, such as the exports of a module, the properties of a type or the types of
 * the arguments in a file: whoever asks something of many of them asks it of them all, and a
 * package has hundreds. Where that was so for others of the sort, all are asked about at once.
 */
export class InTheSameList<T extends Symbol7 | Type7> {
  private readonly listOf = new Map<T, List<T>>();

  constructor(
    private readonly method: string,
    private readonly ask: (all: readonly T[]) => readonly unknown[],
    private readonly questions: Questions,
    /** What else the question is about, the same for all. */
    private readonly rest: readonly unknown[] = [],
    /** For the answers of one message: they can be a list of their own. */
    private readonly found: (things: readonly T[], answers: readonly unknown[]) => void = () => {}
  ) {
    questions.watch(method, ([thing, ...rest]) => {
      if (rest.every((part, i) => part === this.rest[i])) this.beforeAsking(thing as T);
    });
  }

  add(...lists: readonly OfOneSort<T>[]): void {
    const usual = lists.flatMap(({ sort, things }) => {
      const all = [...new Set(things)].filter((t) => !this.listOf.has(t) && !this.isKnown(t));
      if (all.length === 0) return [];
      const habit = listHabitOf(`${this.method} ${sort}`);
      const isWanted = isUsual(habit);
      habit.all += 1;
      const list: List<T> = { all, habit, asked: new Set() };
      for (const thing of all) this.listOf.set(thing, list);
      return isWanted ? all : [];
    });
    this.askAbout(usual);
  }

  private beforeAsking(thing: T): void {
    const list = this.listOf.get(thing);
    if (!list || list.asked.has(thing)) return;
    list.asked.add(thing);
    if (list.asked.size === 1) list.habit.asked += 1;
    if (!isEnough(list.asked.size, list.all.length) || this.isKnown(thing)) return;
    this.askAbout(list.all.filter((other) => !this.isKnown(other)));
  }

  private isKnown(thing: T): boolean {
    return this.questions.has(this.method, [thing, ...this.rest]);
  }

  private askAbout(things: readonly T[]): void {
    if (things.length === 0) return;
    const { method, questions, rest } = this;
    const answers = questions.send(method, () => this.ask(things));
    things.forEach((thing, i) => questions.give(method, [thing, ...rest], answers[i]));
    this.found(things, answers);
  }
}

/** Those of {@link InTheSameList}, by method and sort, for the whole process as {@link habits} are. */
const listHabits = new Map<string, Habit>();

function listHabitOf(key: string): Habit {
  let habit = listHabits.get(key);
  if (!habit) listHabits.set(key, (habit = { asked: 0, all: 0 }));
  return habit;
}
