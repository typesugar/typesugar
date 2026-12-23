/**
 * Which names the generated code around the node being visited binds.
 *
 * `match(u).case({ price }).then(price.value)` expands to a block with
 * `const price = …` around the user's `price.value`. The source's checker
 * knows nothing of that binding: it reports no type for the name, or that of
 * another `price` in scope there (a parameter, an import, a DOM global such
 * as `name`). The transformer visits a macro's output top-down, so the
 * bindings it passes on the way are exactly those in scope.
 *
 * Live, same-pass state (CLAUDE.md): kept per macro context, pushed and popped
 * by the visit itself.
 */

import * as ts from "typescript";
import { type MacroContextImpl, isDeclaredOnlyInDefaultLib } from "@typesugar/core";

interface Frame {
  /** Names declared here in generated code, each with the nodes that spell it. */
  names?: ReadonlyMap<string, readonly ts.Identifier[]>;
  /** The user's code that starts here, inside generated code. */
  source?: ts.Node;
  /** {@link GeneratedScopes.hidesVariable}'s answer for `names`, once asked. */
  hides?: boolean;
  /** Was the node around this one generated? */
  readonly outerGenerated: boolean;
}

const scopes = new WeakMap<MacroContextImpl, GeneratedScopes>();

export function generatedScopesOf(ctx: MacroContextImpl): GeneratedScopes {
  let s = scopes.get(ctx);
  if (!s) scopes.set(ctx, (s = new GeneratedScopes()));
  return s;
}

export class GeneratedScopes {
  private readonly frames: Frame[] = [];
  private generated = false;

  /** Called before `node` is visited; `leave` must follow when it returns true. */
  enter(node: ts.Node): boolean {
    const generated = node.pos === -1;
    // The user's code, outside any macro or already inside its own frame.
    if (!generated && !this.generated) return false;
    const outerGenerated = this.generated;
    this.generated = generated;
    this.frames.push(
      generated ? { names: namesBoundBy(node), outerGenerated } : { source: node, outerGenerated }
    );
    return true;
  }

  leave(): void {
    this.generated = this.frames.pop()!.outerGenerated;
  }

  /** Is `node` what a macro was given, with the visit now inside it? */
  isGivenToMacro(node: ts.Node): boolean {
    return this.frames.some((f) => f.source === node);
  }

  /** The innermost frame: the same object for as long as the same names are bound. */
  get current(): object | undefined {
    return this.frames[this.frames.length - 1];
  }

  /**
   * `read` with the names bound at `node` instead of those where the visit is:
   * a declaration outside the macro's code, followed from inside it.
   */
  at<T>(node: ts.Node, read: () => T): T {
    let depth = this.frames.length;
    while (depth > 0) {
      const { source } = this.frames[depth - 1];
      if (source && isWithin(node, source)) break;
      depth--;
    }
    const inner = this.frames.splice(depth);
    try {
      return read();
    } finally {
      this.frames.push(...inner);
    }
  }

  /**
   * Is `name`, where it is written, another variable than `symbol`, which the
   * source's checker takes it for? By declaration: a macro also keeps the
   * user's own ones (the statements of a `@contract` function's body, the
   * parameters `@tailrec` makes variables of), and their name is then the same
   * node. A callback's parameter in the user's code inside the macro's is
   * nearer than what is bound around it.
   */
  binds(name: ts.Identifier, symbol: ts.Symbol | undefined): boolean {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const { names, source } = this.frames[i];
      const spelled = names?.get(name.text);
      if (spelled) return !isSpelledBy(symbol?.declarations, spelled);
      if (source && symbol?.declarations?.some((d) => isWithin(d, source))) return false;
    }
    return false;
  }

  /**
   * Does a macro around the code being visited bind a name that means another
   * variable where the macro is written? The source's checker then types that
   * code by the wrong one, and not only where the name is: `z` in `const z = b`,
   * `x` in `b.map((x) => x.value)`. A name of the standard library's (`name`,
   * `event`) doesn't count: none of those has a type of the user's.
   */
  hidesVariable(checker: ts.TypeChecker): boolean {
    return this.frames.some((frame, i) => {
      const { names } = frame;
      if (!names) return false;
      if (frame.hides !== undefined) return frame.hides;
      const given = this.frames.slice(i + 1).find((f) => f.source)?.source;
      const at = given && ts.getOriginalNode(given).parent;
      // Where the macro is written can't be told: say yes, which leaves more as written.
      if (!at) return true;
      return (frame.hides = [...names].some(([name, spelled]) => {
        const symbol = checker.resolveName(name, at, ts.SymbolFlags.Value, false);
        return (
          symbol !== undefined &&
          !isDeclaredOnlyInDefaultLib(symbol) &&
          !isSpelledBy(symbol.declarations, spelled)
        );
      }));
    });
  }
}

/** Is one of `declarations` where the source has one of the names `spelled`? */
function isSpelledBy(
  declarations: readonly ts.Declaration[] | undefined,
  spelled: readonly ts.Identifier[]
): boolean {
  return !!declarations?.some((d) => {
    const declared = ts.getNameOfDeclaration(d);
    return spelled.some((s) => ts.getOriginalNode(s) === declared);
  });
}

function isWithin(d: ts.Node, source: ts.Node): boolean {
  return (
    d.pos >= source.pos &&
    d.end <= source.end &&
    d.getSourceFile() === ts.getOriginalNode(source).getSourceFile()
  );
}

function namesBoundBy(node: ts.Node): Frame["names"] {
  const names = new Map<string, ts.Identifier[]>();
  const add = (name: ts.BindingName | undefined): void => {
    if (!name) return;
    if (ts.isIdentifier(name)) names.set(name.text, [...(names.get(name.text) ?? []), name]);
    else for (const e of name.elements) if (!ts.isOmittedExpression(e)) add(e.name);
  };
  const addList = (list: ts.Node | undefined): void => {
    if (list && ts.isVariableDeclarationList(list)) for (const d of list.declarations) add(d.name);
  };
  if (ts.isFunctionLike(node)) {
    for (const p of node.parameters) if (ts.isParameter(p)) add(p.name);
    if (ts.isFunctionExpression(node)) add(node.name);
  } else if (ts.isBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) {
    for (const s of node.statements) {
      if (ts.isVariableStatement(s)) addList(s.declarationList);
      else if (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) add(s.name);
    }
  } else if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
    addList(node.initializer);
  } else if (ts.isCatchClause(node)) {
    add(node.variableDeclaration?.name);
  }
  return names.size > 0 ? names : undefined;
}
