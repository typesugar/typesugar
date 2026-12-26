/**
 * Calls of extensions, written as the calls of functions that they are: `p.same(q)` is
 * `same(p, q)` in the text that TypeScript parses.
 *
 * For a file with a call that leaves an `= implicit()` parameter to typesugar. Which instance
 * goes there is decided by what TypeScript infers for the call: `A` in
 * `same<A>(self: A, other: A, E: Eq<A> = implicit())`. For `p.same(q)` it infers nothing, as it
 * knows no such method, and a call that the transformer makes is none that it can be asked
 * about. So the call is in the program as one of the function, and gets what that gets.
 *
 * It is a rewrite of the text (CLAUDE.md), as the one of label expressions is, for the same
 * reason: it has to be there before the program is. What each call is comes from the types of the
 * program before, by the choices of the transformer's own rewrite (rewriting.ts). A type that
 * is known only once another call is written (`xs.kept().same(ys)`) needs one more program.
 *
 * `it?.same(q)` is written as its checked text (chain-start.ts), and the transformer makes the
 * JavaScript of it (optional-chain.ts, by written-calls.ts).
 */

import * as ts from "typescript";
import {
  forEachDescendant,
  isInOptedOutScope,
  isOptionalLink,
  linkedType,
  type ChainLink,
  type MacroDefinition,
  type RawSourceMap,
  skipNonNull,
} from "@typesugar/core";
import {
  chooseExtensionMatch,
  type ExtensionCalls,
  extensionCallsOf,
  extensionCallSignatures,
  importClauseBindings,
  isMethodCall,
  implicitLeft,
  localExtensionDeclarations,
  type MethodCall,
  operatorActivation,
} from "@typesugar/macros";
import { ChainTypes, chainLinkText, type CheckedStart } from "./chain-start.js";
import { resolveMacroFromSymbol } from "./import-resolution.js";
import {
  companionFor,
  companionModuleSpecifier,
  companionType,
  programTypeRewrites,
} from "./rewriting.js";
import { encodeMappings, type SourceSegment } from "./source-map-utils.js";
import { recordWrittenCalls, type WrittenChain } from "./written-calls.js";

/** The function that a call is written as one of. */
interface Callee {
  /** `same`, or `ops` for `ops.same`. */
  readonly root: string;
  readonly member?: string;
  /** The module that `root` is imported from under that name, for a companion function. */
  readonly from?: { readonly name: string; readonly module: string };
}

type Answer =
  | Callee
  /** No extension's, or for the transformer to say what is wrong with it. */
  | "none"
  /** TypeScript has no type for what it is called on, so far. */
  | "unknown";

/** A piece of the written text. */
interface Piece {
  readonly text: string;
  /** Where it is from: each character of a copy, or all of what is `made` for the place. */
  readonly from: number;
  readonly kind: "copy" | "moved" | "made";
  readonly at: number;
}

export interface WrittenFile {
  /** The text that the calls were found in. */
  readonly original: string;
  readonly source: string;
  readonly sourceMap: RawSourceMap;
}

/**
 * The files of a build whose extension calls are written as calls of functions. A new one for
 * each build: what the calls are depends on every file.
 */
export class FunctionCalls {
  private readonly files = new Map<
    string,
    /** The text that it has in the program, and what it had in the one before. */
    { text: string; before?: string; readonly calls?: CallsOfFile }
  >();
  private readonly mayHaveAny: boolean;

  constructor(
    program: ts.Program,
    private readonly isProjectFile: (file: ts.SourceFile) => boolean,
    /** Loads the macros of the program: `extend(p)` is no value to call a function with. */
    private readonly prepare: () => void
  ) {
    // An `= implicit()` is in a source, never in a declaration file.
    this.mayHaveAny = program
      .getSourceFiles()
      .some((file) => !file.isDeclarationFile && file.text.includes("implicit"));
  }

  /**
   * The files with calls that `program` tells the function of and that aren't written yet.
   * The next program is to have those texts. None: `program` is the last one.
   */
  next(program: ts.Program): Map<ts.SourceFile, WrittenFile> {
    if (!this.mayHaveAny) return new Map();
    if (this.files.size === 0) this.prepare();
    const found = this.search(program, false);
    // What is left has the type of another in it that nothing says more about.
    return found.size > 0 ? found : this.search(program, true);
  }

  private search(program: ts.Program, isLast: boolean): Map<ts.SourceFile, WrittenFile> {
    const found = new Map<ts.SourceFile, WrittenFile>();
    for (const file of program.getSourceFiles()) {
      if (!this.isProjectFile(file)) continue;
      let known = this.files.get(file.fileName);
      // Another text than it was given: the file was saved in between.
      if (known?.text !== file.text) {
        if (known?.before === file.text) {
          throw new Error(
            `typesugar can't give TypeScript the text that it wrote for ${file.fileName}`
          );
        }
        known = { text: file.text, calls: CallsOfFile.in(program, file) };
        this.files.set(file.fileName, known);
      }
      const written = known.calls?.next(program, file, isLast);
      if (!written) continue;
      known.before = known.text;
      known.text = written.source;
      found.set(file, written);
    }
    return found;
  }
}

/** The method calls of a file, by the text that they were found in. */
class CallsOfFile {
  /** Those that may be of an extension, the ones inside another first. */
  private readonly open: Set<MethodCall>;
  private readonly callees = new Map<MethodCall, Callee>();
  /** How the chain after a `?.` starts, by the link with it. */
  private readonly starts = new Map<ChainLink, { readonly start: CheckedStart | undefined }>();
  private text: CallText;

  private constructor(
    private readonly base: ts.SourceFile,
    calls: readonly MethodCall[]
  ) {
    this.open = new Set(calls);
    this.text = new CallText(base, new Map(), new Map());
  }

  /** Undefined for a file with no call that may leave an `= implicit()` parameter. */
  static in(program: ts.Program, file: ts.SourceFile): CallsOfFile | undefined {
    const named = methodCallsOf(file);
    if (named.size === 0) return undefined;
    const { all, implicit } = extensionNames(program, file, named);
    if (implicit.size === 0) return undefined;
    const calls = [...all].flatMap((name) => named.get(name) ?? []).sort((a, b) => a.end - b.end);
    const found = new CallsOfFile(file, calls);
    const search = new CallSearch(program, file);
    const isNeeded = calls.some((call) => {
      if (!implicit.has(call.expression.name.text)) return false;
      const callee = search.calleeOf(call);
      return callee === "unknown" || (callee !== "none" && search.leavesImplicit(call));
    });
    return isNeeded ? found : undefined;
  }

  next(program: ts.Program, file: ts.SourceFile, isLast: boolean): WrittenFile | undefined {
    if (this.open.size > 0) {
      const search = new CallSearch(program, file);
      const found: MethodCall[] = [];
      const inFile = this.text.isAsFound ? undefined : callsByName(file);
      for (const call of this.open) {
        // `xs.map((x) => x.kept()).same(ys)`: an array of something, so far.
        if (!isLast && this.hasOpen(call.expression.expression)) continue;
        const node = inFile ? inFile.get(this.text.nameOf(call)) : call;
        const callee = node ? search.calleeOf(node, !isLast) : "none";
        if (callee === "unknown") continue;
        this.open.delete(call);
        if (callee === "none") continue;
        this.callees.set(call, callee);
        found.push(call);
      }
      if (found.length > 0) {
        this.addStarts(program, file, found);
        this.text = new CallText(this.base, this.callees, this.starts);
        return { original: this.base.text, ...this.text.written() };
      }
    }
    if (!this.text.isAsFound) {
      const qualifiers = [...this.callees.values()].flatMap((c) => (c.member ? [c.root] : []));
      recordWrittenCalls(file, { qualifiers: new Set(qualifiers), chains: this.text.chains });
    }
    return undefined;
  }

  private hasOpen(receiver: ts.Expression): boolean {
    for (const call of this.open) {
      if (call.pos >= receiver.pos && call.end <= receiver.end) return true;
    }
    return false;
  }

  /** The chains that calls of `found` are in, by the types of `file`. */
  private addStarts(program: ts.Program, file: ts.SourceFile, found: readonly MethodCall[]): void {
    const checker = program.getTypeChecker();
    const typeOf = (e: ts.Expression): ts.Type | undefined => {
      const node = this.text.isAsFound ? e : this.text.expressionIn(file, e);
      const type = node && checker.getTypeAtLocation(node);
      return type && !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) ? type : undefined;
    };
    const types = new ChainTypes(program, checker, ts.factory, typeOf, {
      has: (call) => this.callees.has(call as MethodCall),
    });
    for (const call of found) {
      const question = questionBefore(call, this.callees);
      if (!question || this.starts.has(question)) continue;
      this.starts.set(question, { start: types.checkedStart(call, question.expression, typeOf) });
    }
  }
}

/**
 * The link with the `?.` that decides whether `call` is reached. Not one that is before the `(` of
 * a call in `written`: its function is there.
 */
function questionBefore(
  call: MethodCall,
  written: ReadonlyMap<ts.Node, unknown>
): ChainLink | undefined {
  for (
    let link: ts.Expression = call.expression;
    isOptionalLink(link);
    link = skipNonNull(link.expression)
  ) {
    if (link.questionDotToken && !written.has(link)) return link;
  }
  return undefined;
}

const namedCalls = new WeakMap<ts.SourceFile, ReadonlyMap<string, readonly MethodCall[]>>();

/** The method calls of `file`, by the method's name. */
function methodCallsOf(file: ts.SourceFile): ReadonlyMap<string, readonly MethodCall[]> {
  let named = namedCalls.get(file);
  if (!named) {
    const found = new Map<string, MethodCall[]>();
    forEachDescendant(file, (node) => {
      if (!isMethodCall(node) || !ts.isIdentifier(node.expression.name)) return;
      const name = node.expression.name.text;
      const calls = found.get(name);
      if (calls) calls.push(node);
      else found.set(name, [node]);
    });
    namedCalls.set(file, (named = found));
  }
  return named;
}

function callsByName(file: ts.SourceFile): ReadonlyMap<number, MethodCall> {
  const calls = [...methodCallsOf(file).values()].flat();
  return new Map(calls.map((call) => [call.expression.name.getStart(file), call]));
}

/**
 * The names of methods that `file` may have an extension for, by its imports, its own
 * declarations and the `@opaque` types of the program, and those of them with an
 * `= implicit()` parameter. More than there are: what a call is decided by is `CallSearch`.
 */
function extensionNames(
  program: ts.Program,
  file: ts.SourceFile,
  named: ReadonlyMap<string, unknown>
): { readonly all: ReadonlySet<string>; readonly implicit: ReadonlySet<string> } {
  const checker = program.getTypeChecker();
  const all = new Set<string>();
  const implicit = new Set<string>();
  const add = (name: string, type: ts.Type): void => {
    const signatures = type.getCallSignatures();
    if (signatures.length === 0) return;
    all.add(name);
    if (signatures.some((signature) => implicitLeft(checker, signature, 1))) implicit.add(name);
  };
  const addValue = (name: ts.Identifier): void => {
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol) return;
    const type = checker.getTypeOfSymbolAtLocation(symbol, name);
    if (named.has(name.text)) add(name.text, type);
    for (const method of named.keys()) {
      const member = type.getProperty(method);
      if (member) add(method, checker.getTypeOfSymbolAtLocation(member, name));
    }
  };
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const { importClause } = statement;
    if (!importClause || importClause.isTypeOnly) continue;
    importClauseBindings(importClause).forEach(addValue);
  }
  for (const { name } of localExtensionDeclarations(file)) addValue(name);
  for (const entry of programTypeRewrites({ program })) {
    for (const [method, companion] of entry.methods ?? []) {
      if (!named.has(method)) continue;
      const type = companionType(program, entry, companion);
      if (type) add(method, type);
    }
  }
  return { all, implicit };
}

/** What the method calls of a file are, by the types of a program. */
class CallSearch {
  private readonly checker: ts.TypeChecker;
  private readonly calls: ExtensionCalls;
  private readonly macros = new Map<string, MacroDefinition | null>();
  /** The signatures of what a call was found to be one of. */
  private readonly signatures = new Map<MethodCall, readonly ts.Signature[]>();

  constructor(
    private readonly program: ts.Program,
    private readonly file: ts.SourceFile
  ) {
    this.checker = program.getTypeChecker();
    // The transformer asks the same again, and says what failed.
    const warn = (): void => {};
    this.calls = extensionCallsOf({ checker: this.checker, program, sourceFile: file, warn });
  }

  /** `isWaiting`: may another call, which isn't written yet, say more of the type? */
  calleeOf(call: MethodCall, isWaiting = false): Answer {
    try {
      return this.decide(call, isWaiting);
    } catch {
      // The checker failed on it: the transformer's rewrite reports that.
      return "none";
    }
  }

  /** Does `call`, of an extension, leave an `= implicit()` parameter? */
  leavesImplicit(call: MethodCall): boolean {
    const signatures = this.signatures.get(call) ?? [];
    return signatures.some((signature) => implicitLeft(this.checker, signature, 1, call));
  }

  private decide(call: MethodCall, isWaiting: boolean): Answer {
    const { checker, program, file } = this;
    const { expression: access } = call;
    const receiver = access.expression;
    if (receiver.kind === ts.SyntaxKind.SuperKeyword) return "none";
    const { tracker } = operatorActivation(program, file);
    if (isInOptedOutScope(file, call, tracker, "extensions")) return "none";
    if (this.isMacroCall(receiver)) return "none";
    // JavaScript has no `it!` to write.
    if (/\.[cm]?jsx?$/.test(file.fileName) && questionBefore(call, new Map())) return "none";
    const type = linkedType(checker, access, checker.getTypeAtLocation(receiver));
    // Also of a parameter: `xs.kept().map((x) => x.same(y))`.
    if (type.flags & ts.TypeFlags.Any) return "unknown";
    if (type.flags & ts.TypeFlags.Never) return "none";
    if (isWaiting && hasAny(checker, type)) return "unknown";
    const name = access.name.text;
    return this.companionOf(call, type) ?? this.extensionOf(call, type, name) ?? "none";
  }

  private isMacroCall(e: ts.Expression): boolean {
    if (!ts.isCallExpression(e) || !ts.isIdentifier(e.expression)) return false;
    const { checker, file, macros, program } = this;
    const { expression: name } = e;
    return (
      resolveMacroFromSymbol(
        checker,
        file,
        macros,
        name,
        name.text,
        "expression",
        undefined,
        program
      ) !== undefined
    );
  }

  private extensionOf(call: MethodCall, type: ts.Type, name: string): Callee | undefined {
    const own = chooseExtensionMatch(this.calls.localFor(call, type));
    // Several fit: an error, which the transformer reports.
    if (own.ambiguous) return undefined;
    const imported = own.match
      ? undefined
      : chooseExtensionMatch(this.calls.importedFor(call, type));
    if (imported?.ambiguous) return undefined;
    if (imported?.match && !this.calls.inScope(call, imported.match)) return undefined;
    const ext = (own.match ?? imported?.match)?.ext;
    const provider = own.match?.declaration.name ?? imported?.match?.ident;
    if (!ext || !provider) return undefined;
    const { checker } = this;
    const receiver = call.expression.expression;
    // An import's member called on that import itself.
    if (!own.match && ts.isIdentifier(receiver) && receiver.text === ext.qualifier)
      return undefined;
    const provided = checker.getTypeOfSymbolAtLocation(
      checker.getSymbolAtLocation(provider)!,
      provider
    );
    this.signatures.set(call, extensionCallSignatures(checker, call, ext, provided, type));
    return ext.qualifier === undefined ? { root: name } : { root: ext.qualifier, member: name };
  }

  /** "none" for a method of an `@opaque` type that the transformer makes the call of itself. */
  private companionOf(call: MethodCall, type: ts.Type): Callee | "none" | undefined {
    const { program, checker, file } = this;
    const method = call.expression.name.text;
    if (!programTypeRewrites({ program }).some((e) => e.methods?.has(method))) return undefined;
    const scope = { program, typeChecker: checker, sourceFile: file };
    const companion = companionFor(scope, type, method);
    if (!companion) return undefined;
    const { entry, name } = companion;
    this.signatures.set(call, companionType(program, entry, name)?.getCallSignatures() ?? []);
    if (entry.methodInlines?.has(method) || !this.leavesImplicit(call)) return "none";
    const any = ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace;
    const bound = checker.getSymbolsInScope(call, any).find((s) => s.getName() === name);
    const module = companionModuleSpecifier(scope, entry, name);
    if (module) return { root: bound ? `__${name}` : name, from: { name, module } };
    const isOwn = bound?.declarations?.some(
      (d) => d.getSourceFile() === file && d.getSourceFile().fileName === entry.declarationFile
    );
    return isOwn ? { root: name } : "none";
  }
}

/** Is a part of `type` not known, as of `[p.kept(), q]` before that call is written? */
function hasAny(checker: ts.TypeChecker, type: ts.Type, depth = 0): boolean {
  if (type.flags & ts.TypeFlags.Any) return true;
  if (depth === 3) return false;
  const has = (part: ts.Type): boolean => hasAny(checker, part, depth + 1);
  if (type.isUnionOrIntersection()) return type.types.some(has);
  if (!(type.flags & ts.TypeFlags.Object)) return false;
  const { objectFlags } = type as ts.ObjectType;
  if (objectFlags & ts.ObjectFlags.Reference) {
    return checker.getTypeArguments(type as ts.TypeReference).some(has);
  }
  if (!(objectFlags & ts.ObjectFlags.ObjectLiteral)) return false;
  return type.getProperties().some((property) => has(checker.getTypeOfSymbol(property)));
}

/** Something of the source that is written in another way. */
interface Change {
  readonly start: number;
  readonly end: number;
  readonly write: () => void;
}

/** The text of a file with some of its calls written as calls of functions. */
class CallText {
  readonly chains: WrittenChain[] = [];
  readonly isAsFound: boolean;
  private readonly pieces: Piece[] = [];
  private length = 0;
  /** By where they start, the longest first. */
  private readonly changes: Change[];
  private readonly calls = new Map<MethodCall, { readonly start: number; readonly end: number }>();
  /** The ends of the values that a `?.` tests, by the link with it. */
  private readonly values = new Map<ChainLink, number>();

  constructor(
    private readonly base: ts.SourceFile,
    private readonly callees: ReadonlyMap<MethodCall, Callee>,
    private readonly starts: ReadonlyMap<ChainLink, { readonly start: CheckedStart | undefined }>
  ) {
    this.isAsFound = callees.size === 0;
    /** The last call after each `?.`, which has the start of the chain. */
    const last = new Map<ChainLink, MethodCall>();
    for (const call of callees.keys()) {
      const question = questionBefore(call, callees);
      const other = question && last.get(question);
      if (question && (!other || other.end < call.end)) last.set(question, call);
    }
    this.changes = [
      ...this.imports(),
      ...[...callees].map(([call, callee]) => {
        const question = questionBefore(call, callees);
        const chain = question && last.get(question) === call ? question : undefined;
        const write = (): void => this.writeCall(call, callee, chain);
        return { start: call.getStart(base), end: call.end, write };
      }),
      ...[...last.keys()]
        // Of a call that is written, it goes with the method's name.
        .filter((link) => !callees.has(link.parent as MethodCall) || ts.isCallExpression(link))
        .map((link) => this.valueBefore(link)),
    ].sort((a, b) => a.start - b.start || b.end - a.end);
    if (!this.isAsFound) this.writeRange(0, base.text.length);
  }

  written(): { readonly source: string; readonly sourceMap: RawSourceMap } {
    const { base, pieces } = this;
    const source = pieces.map(({ text }) => text).join("");
    const names = new Map<string, number>();
    const lines: SourceSegment[][] = [[]];
    let column = 0;
    for (const { text, from, kind } of pieces) {
      const isMade = kind === "made";
      // Without a name, a map that this one is composed with has a single segment for what is
      // made and for a copy after it from the same place, and what is in the copy is misplaced.
      const name = isMade ? nameAt(base.text, from) : undefined;
      if (name !== undefined && !names.has(name)) names.set(name, names.size);
      const nameIndex = name === undefined ? undefined : names.get(name);
      for (let i = 0; i < text.length; i++) {
        if (isMade || i === 0 || isBoundary(text, i)) {
          const at = base.getLineAndCharacterOfPosition(isMade ? from : from + i);
          const { line: sourceLine, character: sourceColumn } = at;
          const segment = { generatedColumn: column, sourceLine, sourceColumn, nameIndex };
          lines[lines.length - 1].push(segment);
        }
        column++;
        if (text[i] === "\n") {
          lines.push([]);
          column = 0;
        }
      }
    }
    const sourceMap: RawSourceMap = {
      version: 3,
      sources: [base.fileName],
      sourcesContent: [base.text],
      names: [...names.keys()],
      mappings: encodeMappings(lines),
    };
    return { source, sourceMap };
  }

  /** Where the text has the name of the method of `call`, which isn't written yet. */
  nameOf(call: MethodCall): number {
    return this.startOf(call.expression.name.getStart(this.base));
  }

  /** `e` in `file`, the program's file with this text. */
  expressionIn(file: ts.SourceFile, e: ts.Expression): ts.Expression | undefined {
    const from = e.getStart(this.base);
    const calls = [...this.calls].filter(([call]) => call.pos >= e.pos && call.end <= e.end);
    const start = Math.min(
      this.startOf(from),
      ...calls.filter(([call]) => call.getStart(this.base) === from).map(([, at]) => at.start)
    );
    const end = Math.max(
      this.endOf(e.end),
      ...calls.filter(([call]) => call.end === e.end).map(([, at]) => at.end)
    );
    let found: ts.Expression | undefined;
    const visit = (node: ts.Node): void => {
      if (node.end < end || node.getStart(file) > start) return;
      if (node.end === end && node.getStart(file) === start && ts.isExpression(node)) found = node;
      ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
  }

  private startOf(position: number): number {
    const piece = this.copyBefore(position);
    return piece.at + (position - piece.from);
  }

  private endOf(position: number): number {
    const piece = this.copyBefore(position - 1);
    return piece.at + (position - piece.from);
  }

  /** The copy with the character at `position`, or the nearest one before it. */
  private copyBefore(position: number): Piece {
    const { copies } = this;
    let low = 0;
    let high = copies.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (copies[middle].from <= position) low = middle;
      else high = middle - 1;
    }
    return copies[low];
  }

  private readonly copies: Piece[] = [];

  // -------------------------------------------------------------------------
  // Writing
  // -------------------------------------------------------------------------

  private add(kind: Piece["kind"], text: string, from: number): void {
    if (text === "") return;
    const piece = { kind, text, from, at: this.length };
    this.pieces.push(piece);
    if (kind === "copy") this.copies.push(piece);
    this.length += text.length;
  }

  private copy(from: number, to: number): void {
    this.add("copy", this.base.text.slice(from, to), from);
  }

  private move(node: ts.Node): void {
    const from = node.getStart(this.base);
    this.add("moved", this.base.text.slice(from, node.end), from);
  }

  private make(text: string, from: number): void {
    this.add("made", text, from);
  }

  /** The source from `from` to `to`, with the changes in it. */
  private writeRange(from: number, to: number): void {
    const { changes } = this;
    let at = from;
    let low = 0;
    let high = changes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (changes[middle].start < from) low = middle + 1;
      else high = middle;
    }
    for (let i = low; i < changes.length && changes[i].start <= to; i++) {
      const { start, end, write } = changes[i];
      // In one that is written already, or around this range.
      if (start < at || end > to) continue;
      this.copy(at, start);
      write();
      at = end;
    }
    this.copy(at, to);
  }

  /** `it?.` as `it!.`, where a call after it is written. */
  private valueBefore(link: ChainLink): Change {
    const { expression: value } = link;
    const question = link.questionDotToken!;
    // `a?.b!.c` is one chain, and can be missing where `a` is.
    const isChain = isOptionalLink(skipNonNull(value));
    const start = isChain ? value.getStart(this.base) : value.end;
    const write = (): void => {
      if (isChain) {
        this.make("(", start);
        this.writeRange(start, value.end);
        this.make(")", value.end);
      }
      this.writeValueEnd(link);
      this.copy(value.end, question.getStart(this.base));
      if (ts.isPropertyAccessExpression(link)) this.make(".", question.end);
    };
    return { start, end: question.end, write };
  }

  /** `it!`, for the value before the `?.` of `link`. */
  private writeValueEnd(link: ChainLink): void {
    this.make("!", link.expression.end);
    this.values.set(link, this.length);
  }

  /** `p.same<T>(q)` as `same<T>(p, q)`. `chain` is the `?.` before it, for the last call after that. */
  private writeCall(call: MethodCall, callee: Callee, chain: ChainLink | undefined): void {
    const { base } = this;
    const start = this.length;
    const { expression: access } = call;
    const receiver = access.expression;
    const from = access.name.getStart(base);
    const { root, member } = callee;
    const checked = chain && this.starts.get(chain)?.start;
    const last = member ?? root;
    if (checked) {
      const f = ts.factory;
      const name = f.createIdentifier(root);
      const link = member === undefined ? name : f.createPropertyAccessExpression(name, member);
      const text = chainLinkText(link, checked, base);
      this.make(text.slice(0, -last.length), chain.expression.getStart(base));
    } else if (member !== undefined) {
      this.make(`${root}.`, from);
    }
    const name = this.length;
    if (last === access.name.text) this.move(access.name);
    else this.make(last, from);

    const tokens = call.getChildren(base);
    const open = tokens.findIndex((token) => token.kind === ts.SyntaxKind.OpenParenToken);
    const less = tokens.findIndex((token) => token.kind === ts.SyntaxKind.LessThanToken);
    if (less >= 0) {
      const [first, end] = [tokens[less].getStart(base), tokens[open - 1].end];
      this.add("moved", base.text.slice(first, end), first);
    }
    this.move(tokens[open]);
    this.writeRange(receiver.getStart(base), receiver.end);
    const question = access.questionDotToken && this.starts.has(access) ? access : undefined;
    if (question) this.writeValueEnd(question);
    // The comments and line breaks between them.
    let at = receiver.end;
    const between = [...access.getChildren(base).slice(1), ...tokens.slice(1, open + 1)];
    for (const token of between) {
      const space = base.text.slice(at, token.getStart(base));
      if (/[\n\S]/.test(space)) this.copy(at, token.getStart(base));
      at = token.end;
    }
    if (call.arguments.length > 0) this.make(", ", at);
    this.writeRange(at, call.end);
    this.calls.set(call, { start, end: this.length });
    if (chain) {
      this.chains.push({ name, value: this.values.get(chain)!, hasStart: checked !== undefined });
    }
  }

  /** The functions of `@opaque` types, imported where the file's imports end. */
  private imports(): Change[] {
    const needed = new Map<string, { readonly name: string; readonly module: string }>();
    for (const { root, from } of this.callees.values()) if (from) needed.set(root, from);
    if (needed.size === 0) return [];
    const { statements } = this.base;
    const last = statements.filter((s) => ts.isImportDeclaration(s)).at(-1);
    const at = last?.end ?? statements[0].getStart(this.base);
    const write = (): void => {
      for (const [as, { name, module }] of needed) {
        const binding = as === name ? name : `${name} as ${as}`;
        this.make(` import { ${binding} } from ${JSON.stringify(module)};`, at);
      }
      if (!last) this.make(" ", at);
    };
    return [{ start: at, end: at, write }];
  }
}

/** The name in the source at `position`, or the character there. */
function nameAt(source: string, position: number): string {
  return /^[\w$]+/.exec(source.slice(position, position + 80))?.[0] ?? source[position] ?? "";
}

/** Can something start at `i`: not within a word or white space? */
function isBoundary(text: string, i: number): boolean {
  return ![/[\w$]/, /\s/].some((run) => run.test(text[i]) && run.test(text[i - 1]));
}
