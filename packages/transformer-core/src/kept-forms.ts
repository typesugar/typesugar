/**
 * Erase-late prototype (PEP-060 item 3, option 1 of the round 23 stop note).
 *
 * An erased constructor (`Some(x)` → `x`, `None` → `null`) is erased only in
 * the tree that becomes JavaScript. The expanded TEXT the check and the
 * `.d.ts` are made from prints the call instead, so TypeScript infers,
 * narrows and contextually types it itself.
 *
 * Shape: a live, same-pass side table keyed by the erased output node, written
 * by the erasure (rewriting.ts) and read by the printer of the same pass
 * (`withKeptForms`, called by captureExpandedSource). Never read across files.
 */
import * as ts from "typescript";

const kept = new WeakMap<ts.Node, ts.Expression>();

/** Off with `TYPESUGAR_ERASE_LATE=0` (to compare against the asserted text). */
export function eraseLateEnabled(): boolean {
  return process.env.TYPESUGAR_ERASE_LATE !== "0";
}

/** Record that `erased` replaced `call`, which the checked text keeps. */
export function recordKeptForm(erased: ts.Node, call: ts.Expression): void {
  if (eraseLateEnabled()) kept.set(erased, call);
}

/** The call an erased node replaced, if it was recorded. */
export function keptFormOf(node: ts.Node): ts.Expression | undefined {
  return kept.get(node);
}

/**
 * `tree` with every erased constructor put back as the call it replaced
 * (recursively: `Some(Some(x))` comes back whole). Returns `tree` itself when
 * nothing in it was erased.
 */
export function withKeptForms<T extends ts.Node>(tree: T, context: ts.TransformationContext): T {
  if (!eraseLateEnabled()) return tree;
  const hot = nodesAboveKept(tree);
  if (hot.size === 0) return tree;
  // Only the paths down to an erased node are rebuilt, so the recursion is
  // as deep as the deepest erasure, not the deepest expression (a generated
  // `a + a + ...` chain can be thousands of levels). Where an erasure had no
  // type to assert, the erased node IS the argument (`Box(x)` → `x`), so the
  // kept call holds its own key: its direct children are visited without
  // substituting that node again.
  const visit = (node: ts.Node, self?: ts.Node): ts.Node => {
    const call = node === self ? undefined : kept.get(node);
    if (call) return ts.visitEachChild(call, (child) => visit(child, node), context);
    if (!hot.has(node)) return node;
    return ts.visitEachChild(node, (child) => visit(child), context);
  };
  return visit(tree) as T;
}

/**
 * Every node with an erased node below it (iterative: the tree can be too
 * deep for recursion). A kept call's own children are walked too, for an
 * erasure nested in its argument.
 */
function nodesAboveKept(tree: ts.Node): Set<ts.Node> {
  const parents = new Map<ts.Node, ts.Node[]>();
  const found: ts.Node[] = [];
  const seen = new Set<ts.Node>();
  const stack: ts.Node[] = [tree];
  const push = (child: ts.Node, parent: ts.Node) => {
    const list = parents.get(child);
    if (list) list.push(parent);
    else parents.set(child, [parent]);
    if (!seen.has(child)) {
      seen.add(child);
      stack.push(child);
    }
  };
  seen.add(tree);
  while (stack.length > 0) {
    const node = stack.pop()!;
    const call = kept.get(node);
    if (call) {
      found.push(node);
      ts.forEachChild(call, (child) => {
        push(child, node);
      });
    }
    ts.forEachChild(node, (child) => {
      push(child, node);
    });
  }
  const hot = new Set<ts.Node>();
  const up = [...found];
  while (up.length > 0) {
    for (const parent of parents.get(up.pop()!) ?? []) {
      if (hot.has(parent)) continue;
      hot.add(parent);
      up.push(parent);
    }
  }
  return hot;
}
