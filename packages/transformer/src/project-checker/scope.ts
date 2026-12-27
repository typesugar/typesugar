/**
 * The names in scope at a node. 7 would send every global each time (thousands,
 * with the DOM's), so the names come from TypeScript 6's binder, their symbols
 * from 7 in one message, and the globals once for each kind of name.
 */

import * as ts from "typescript";
import type { Api, Symbol7, Sync } from "./api.js";
import type { Failures } from "./failure.js";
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
    private readonly questions: Questions,
    private readonly failures: Failures
  ) {}

  at(location: ts.Node, meaning: ts.SymbolFlags): ts.Symbol[] {
    const node = ts.getParseTreeNode(location);
    const node7 = this.nodes.of(node);
    if (!node || !node7) return [];
    const visible = this.namesAt(node, meaning);
    const names = [...visible.keys()];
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
      const bound = visible.get(name);
      const found = this.declaredAs(bound, symbol && this.objects.symbol(symbol));
      const isLocal = found && bound && "exportSymbol" in bound && bound.exportSymbol;
      return (isLocal ? this.objects.localSymbol(found, bound) : found) ?? [];
    });
    const seen = new Set(names);
    return [...local, ...this.globalsOf(meaning).filter((s) => !seen.has(s.escapedName))];
  }

  /**
   * Any script of the program, which has nothing but globals in scope: a file that
   * is a module has its own names too.
   */
  scriptFile(): ts.SourceFile | undefined {
    if (this.script) return this.script;
    // The smallest: 7 sends its syntax.
    const scripts = this.program
      .getSourceFiles()
      .filter((f) => !ts.isExternalModule(f))
      .sort((a, b) => a.text.length - b.text.length);
    // A JavaScript file can be a CommonJS module, which is one only for the checker.
    this.script =
      scripts.find((f) => this.program.isSourceFileDefaultLibrary(f)) ??
      scripts.find((f) => !(f.flags & (ts.NodeFlags.JavaScriptFile | ts.NodeFlags.JsonFile)));
    return this.script;
  }

  private globalsOf(meaning: ts.SymbolFlags): readonly ts.Symbol[] {
    let globals = this.globals.get(meaning);
    if (!globals) {
      const node7 = this.nodes.of(this.scriptFile());
      if (!node7) throw this.failures.record("it can't list the globals without a library file");
      globals = this.objects.symbols(
        this.questions.send("getSymbolsInScope", () =>
          this.checker7.getSymbolsInScope(node7, meaning as number)
        )
      );
      this.globals.set(meaning, globals);
    }
    return globals;
  }

  /** The symbol with the declarations of other files too: the binder's has only its own file's. */
  private merged(declaration: ts.Node, bound: ts.Symbol | undefined): ts.Symbol | undefined {
    const at = ts.isSourceFile(declaration)
      ? declaration
      : ts.getNameOfDeclaration(declaration as ts.Declaration);
    const node7 = bound && at && this.nodes.of(at);
    if (!node7) return bound;
    const found = this.questions.ask("getSymbolAtLocation", [node7], () =>
      this.checker7.getSymbolAtLocation(node7)
    );
    const isMerged = found && found.declarations.length !== bound.declarations?.length;
    return isMerged ? this.objects.symbol(found) : bound;
  }

  /**
   * What `name` in scope stands for. At a declaration's own name, or a modifier of it, 7
   * doesn't see what is declared inside, and finds nothing, or another one further out.
   */
  private declaredAs(
    bound: ts.Symbol | undefined,
    found: ts.Symbol | undefined
  ): ts.Symbol | undefined {
    const [declaration] = bound?.declarations ?? [];
    if (!declaration || found?.declarations?.includes(declaration)) return found;
    const name7 = this.nodes.of(ts.getNameOfDeclaration(declaration));
    if (!name7) return found;
    const declared = this.questions.ask("getSymbolAtLocation", [name7], () =>
      this.checker7.getSymbolAtLocation(name7)
    );
    return this.objects.symbol(declared);
  }

  /** The names a file declares that are visible at `node`, as `getSymbolsInScope` of TypeScript 6 finds them. */
  private namesAt(node: ts.Node, meaning: ts.SymbolFlags): Map<ts.__String, ts.Symbol | undefined> {
    const names = new Map<ts.__String, ts.Symbol | undefined>();
    const take = (symbol: ts.Symbol, wanted: ts.SymbolFlags) => {
      // A declaration that is exported has a local symbol that says so.
      const exported = "exportSymbol" in symbol && (symbol.exportSymbol as ts.Symbol | undefined);
      if (!((symbol.flags | (exported ? exported.flags : 0)) & wanted)) return;
      if (!names.has(symbol.escapedName)) names.set(symbol.escapedName, symbol);
    };
    let isStatic = false;
    let hasArguments = false;
    for (let at: ts.Node | undefined = node; at; at = at.parent) {
      const { locals, symbol } = at as Bound;
      if (!(ts.isSourceFile(at) && !ts.isExternalModule(at))) {
        locals?.forEach((s) => take(s, meaning));
      }
      if (ts.isSourceFile(at) ? ts.isExternalModule(at) : ts.isModuleDeclaration(at)) {
        this.merged(at, symbol)?.exports?.forEach((s) => {
          const isReExport = s.declarations?.some(
            (d) => ts.isExportSpecifier(d) || ts.isNamespaceExport(d)
          );
          if (!isReExport && s.escapedName !== ts.InternalSymbolName.Default) {
            take(s, meaning & SymbolFlags.ModuleMember);
          }
        });
      } else if (ts.isEnumDeclaration(at)) {
        this.merged(at, symbol)?.exports?.forEach((s) => take(s, meaning & SymbolFlags.EnumMember));
      } else if (ts.isClassLike(at) || ts.isInterfaceDeclaration(at)) {
        if (ts.isClassExpression(at) && at.name && symbol) take(symbol, meaning);
        if (!isStatic) {
          const wanted = meaning & SymbolFlags.Type;
          if (wanted) this.merged(at, symbol)?.members?.forEach((s) => take(s, wanted));
        }
      } else if (ts.isFunctionExpression(at) && at.name && symbol) {
        take(symbol, meaning);
      }
      if (ts.isFunctionLike(at) && !ts.isArrowFunction(at) && "body" in at && at.body) {
        hasArguments = true;
      }
      isStatic = isStaticMember(at);
    }
    names.delete(ts.InternalSymbolName.This);
    if (hasArguments && meaning & SymbolFlags.Value)
      names.set("arguments" as ts.__String, undefined);
    return names;
  }
}
