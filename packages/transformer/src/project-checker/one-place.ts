/**
 * One place in a file for each name, where the type checker is asked what the name stands for.
 */

import * as ts from "typescript";
import { type Binding, bindingOf, getOrCreateWeak } from "@typesugar/core";

/** Per import: where it was first asked about as a value and as a type, and each `ns.member` of it. */
const firstPlaces = new WeakMap<Binding, Map<string, ts.Node>>();

function firstPlace(binding: Binding, use: string, node: ts.Node): ts.Node {
  const places = getOrCreateWeak(firstPlaces, binding, () => new Map<string, ts.Node>());
  const first = places.get(use);
  if (!first) places.set(use, node);
  return first ?? node;
}

/**
 * Where to ask for the symbol at `node`, which is one as written: a name stands for the same symbol wherever its
 * declaration's scope has it, and so does `ns.member` for an import `* as ns`. A file uses most of
 * its names many times, and each place that is asked about is a question to another process.
 *
 * The file doesn't say whether an import is a value, a type or both. Where it isn't what the name
 * is used as, the name stands for a global, or for nothing. So the import itself is no place to ask.
 */
export function placeOfSymbol(node: ts.Node): ts.Node {
  if (ts.isIdentifier(node)) {
    const binding = bindingOf(node);
    // At `constructor(readonly x)` the name is the property's.
    if (binding && !ts.isParameterPropertyDeclaration(binding, binding.parent)) {
      if (!isImport(binding)) return binding.name;
      // A class extends a value, and its type with it.
      if (ts.isHeritageClause(node.parent.parent)) return node;
      return firstPlace(binding, ts.isTypeReferenceNode(node.parent) ? "type" : "value", node);
    }
  }
  const access = ts.isIdentifier(node) && isMemberName(node) ? node.parent : node;
  if (!ts.isPropertyAccessExpression(access) || !ts.isIdentifier(access.expression)) return node;
  const from = bindingOf(access.expression);
  if (!from || !ts.isNamespaceImport(from)) return node;
  return firstPlace(from, `.${access.name.text}`, access);
}

const isImport = (binding: Binding): boolean =>
  ts.isImportSpecifier(binding) || ts.isImportClause(binding) || ts.isNamespaceImport(binding);

const isMemberName = (name: ts.Identifier): boolean =>
  ts.isPropertyAccessExpression(name.parent) && name.parent.name === name;
