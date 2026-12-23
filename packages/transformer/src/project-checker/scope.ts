/**
 * The names in scope at a node. 7 would send every global each time (thousands,
 * with the DOM's), so the names come from TypeScript 6's binder, their symbols
 * from 7 in one message, and the globals once for each kind of name.
 */

import * as ts from "typescript";
import type { Api, Symbol7, Sync } from "./api.js";
import type { Nodes } from "./nodes.js";
import type { Objects } from "./objects.js";
import type { Questions } from "./questions.js";

const { SymbolFlags } = ts;

/** What the binder puts on a node. */
interface Bound {
  locals?: ts.SymbolTable;
  symbol?: ts.Symbol;
}

const { isStatic: isStaticMember } = ts as unknown as { isStatic(node: ts.Node): boolean };

export class Scope {
  /** By what is asked for: types, values, … */
  private readonly globals = new Map<ts.SymbolFlags, readonly ts.Symbol[]>();
  private script: ts.SourceFile | undefined;

  constructor(
    private readonly program: ts.Program,
    private readonly api: Api,
    private readonly checker7: Sync.Checker,
    private readonly nodes: Nodes,
    private readonly objects: Objects,
    private readonly questions: Questions
  ) {}

  at(location: ts.Node, meaning: ts.SymbolFlags): ts.Symbol[] {
    const node = ts.getParseTreeNode(location);
    const node7 = this.nodes.of(node);
    if (!node || !node7) return [];
    const names = [...this.namesAt(node, meaning)];
    const about = (name: ts.__String) =>
      [ts.unescapeLeadingUnderscores(name), meaning as number, node7, false] as const;
    const missing = names.filter((name) => !this.questions.has("resolveName", about(name)));
    if (missing.length > 0) {
      const found = this.questions.send("getSymbolsInScope", () =>
        this.api.process.batch(
          ...missing.map((name) => this.checker7.resolveName.gen(...about(name)))
        )
      ) as readonly (Symbol7 | undefined)[];
      missing.forEach((name, i) => this.questions.give("resolveName", about(name), found[i]));
    }
    const local = names.flatMap((name) => {
      const [text, , , excludeGlobals] = about(name);
      const symbol = this.questions.ask("resolveName", about(name), () =>
        this.checker7.resolveName(text, meaning as number, node7, excludeGlobals)
      );
      return symbol ? [this.objects.symbol(symbol)] : [];
    });
    const seen = new Set(names);
    return [...local, ...this.globalsOf(meaning).filter((s) => !seen.has(s.escapedName))];
  }

  /**
   * Any script of the program, which has nothing but globals in scope: a file that
   * is a module has its own names too.
   */
  scriptFile(): ts.SourceFile | undefined {
    this.script ??= this.program
      .getSourceFiles()
      .find((f) => this.program.isSourceFileDefaultLibrary(f) && !ts.isExternalModule(f));
    return this.script;
  }

  private globalsOf(meaning: ts.SymbolFlags): readonly ts.Symbol[] {
    let globals = this.globals.get(meaning);
    if (!globals) {
      const node7 = this.nodes.of(this.scriptFile());
      globals = node7
        ? this.objects.symbols(
            this.questions.send("getSymbolsInScope", () =>
              this.checker7.getSymbolsInScope(node7, meaning as number)
            )
          )
        : [];
      this.globals.set(meaning, globals);
    }
    return globals;
  }

  /** The names a file declares that are visible at `node`, as `getSymbolsInScope` of TypeScript 6 finds them. */
  private namesAt(node: ts.Node, meaning: ts.SymbolFlags): Set<ts.__String> {
    const names = new Set<ts.__String>();
    const take = (symbol: ts.Symbol, wanted: ts.SymbolFlags) => {
      // A declaration that is exported has a local symbol that says so.
      const { exportSymbol } = symbol as { exportSymbol?: ts.Symbol };
      if ((symbol.flags | (exportSymbol?.flags ?? 0)) & wanted) names.add(symbol.escapedName);
    };
    let isStatic = false;
    let hasArguments = false;
    for (let at: ts.Node | undefined = node; at; at = at.parent) {
      const { locals, symbol } = at as Bound;
      if (!(ts.isSourceFile(at) && !ts.isExternalModule(at))) {
        locals?.forEach((s) => take(s, meaning));
      }
      if (ts.isSourceFile(at) ? ts.isExternalModule(at) : ts.isModuleDeclaration(at)) {
        symbol?.exports?.forEach((s) => {
          const isReExport = s.declarations?.some(
            (d) => ts.isExportSpecifier(d) || ts.isNamespaceExport(d)
          );
          if (!isReExport && s.escapedName !== ts.InternalSymbolName.Default) {
            take(s, meaning & SymbolFlags.ModuleMember);
          }
        });
      } else if (ts.isEnumDeclaration(at)) {
        symbol?.exports?.forEach((s) => take(s, meaning & SymbolFlags.EnumMember));
      } else if (ts.isClassLike(at) || ts.isInterfaceDeclaration(at)) {
        if (ts.isClassExpression(at) && at.name && symbol) take(symbol, meaning);
        if (!isStatic) symbol?.members?.forEach((s) => take(s, meaning & SymbolFlags.Type));
      } else if (ts.isFunctionExpression(at) && at.name && symbol) {
        take(symbol, meaning);
      }
      if (ts.isFunctionLike(at) && !ts.isArrowFunction(at) && "body" in at && at.body) {
        hasArguments = true;
      }
      isStatic = isStaticMember(at);
    }
    names.delete(ts.InternalSymbolName.This);
    if (hasArguments && meaning & SymbolFlags.Value) names.add("arguments" as ts.__String);
    return names;
  }
}
