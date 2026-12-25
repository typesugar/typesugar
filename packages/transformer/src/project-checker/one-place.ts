/**
 * One place in a file for each name, where the type checker is asked what the name stands for.
 */

import * as ts from "typescript";
import { bindingOf } from "@typesugar/core";

/** Per import `* as ns`: where each of its members was first asked about. */
const members = new WeakMap<ts.NamespaceImport, Map<string, ts.Node>>();

/**
 * Where to ask for the symbol at `node`, which is one as written: a name stands for the same symbol wherever its
 * declaration's scope has it, and so does `ns.member` for an import `* as ns`. A file uses most of
 * its names many times, and each place that is asked about is a question to another process.
 */
export function placeOfSymbol(node: ts.Node): ts.Node {
  if (ts.isIdentifier(node)) {
    const binding = bindingOf(node);
    // At `constructor(readonly x)` the name is the property's.
    if (binding && !ts.isParameterPropertyDeclaration(binding, binding.parent)) {
      return binding.name;
    }
  }
  const access = ts.isIdentifier(node) && isMemberName(node) ? node.parent : node;
  if (!ts.isPropertyAccessExpression(access) || !ts.isIdentifier(access.expression)) return node;
  const from = bindingOf(access.expression);
  if (!from || !ts.isNamespaceImport(from)) return node;
  let places = members.get(from);
  if (!places) members.set(from, (places = new Map()));
  const first = places.get(access.name.text);
  if (first) return first;
  places.set(access.name.text, access);
  return access;
}

const isMemberName = (name: ts.Identifier): boolean =>
  ts.isPropertyAccessExpression(name.parent) && name.parent.name === name;
