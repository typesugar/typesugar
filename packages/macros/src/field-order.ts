/**
 * The order a type's fields are written in. The checker has the fields of a mapped type
 * (`Omit<User, "id">`, `Record<Key, number>`) in an order that depends on where in the
 * program it first met their names, which a derived `Ord` must not.
 *
 * Read from the types and their declarations, never from where a declaration is: that
 * changes with an import somewhere else.
 */

import * as ts from "typescript";
import { isSyntheticNode, mappedTypeConstraint, mappedTypeSource } from "@typesugar/core";
import { unionMembers, unwrittenMembers } from "./union-members.js";

export interface FieldOrder {
  /** What `type.getProperties()` has. */
  readonly fields: readonly ts.Symbol[];
  /** Those of them that no declaration puts in an order, in the checker's. */
  readonly unwritten: readonly ts.Symbol[];
}

export function fieldsAsWritten(checker: ts.TypeChecker, type: ts.Type): FieldOrder {
  const groups = groupsOf(checker, type);
  return { fields: groups.flat(), unwritten: groups.filter((g) => g.length > 1).flat() };
}

/** Fields in order. Those of one group have no order among themselves. */
type Groups = readonly (readonly ts.Symbol[])[];

/** By type, which belongs to one checker. */
const known = new WeakMap<ts.Type, Groups>();

function groupsOf(checker: ts.TypeChecker, type: ts.Type): Groups {
  let groups = known.get(type);
  if (!groups) {
    const fields = type.getProperties();
    const asGiven = fields.map((f) => [f]);
    known.set(type, asGiven); // For a type that is made of itself.
    groups = fields.length < 2 ? asGiven : (placeFields(checker, type, fields) ?? asGiven);
    known.set(type, groups);
  }
  return groups;
}

/** Undefined where the checker has them as they are written. */
function placeFields(
  checker: ts.TypeChecker,
  type: ts.Type,
  fields: readonly ts.Symbol[]
): Groups | undefined {
  const byName = new Map(fields.map((f) => [f.escapedName, f]));
  const named = (field: ts.Symbol): readonly ts.Symbol[] => {
    const own = byName.get(field.escapedName);
    return own ? [own] : [];
  };
  const placed = new Set<ts.Symbol>();
  const groups: ts.Symbol[][] = [];
  const put = (group: readonly ts.Symbol[]) => {
    const next = [...new Set(group)].filter((f) => !placed.has(f));
    next.forEach((f) => placed.add(f));
    if (next.length > 0) groups.push(next);
  };
  const rest = () => fields.filter((f) => !placed.has(f));

  /** The fields of `of` as `type` has them. For a union, in an order if the members agree on it. */
  const putAll = (of: ts.Type) => {
    const members = (of.isUnion() ? of.types : [of]).map((t) =>
      groupsOf(checker, t)
        .map((g) => g.flatMap(named))
        .filter((g) => g.length > 0)
    );
    const all = new Set(members.flat(2));
    // Some may have more fields than others: `...(isNew ? { created: 1 } : {})`.
    const [first, ...others] = members.filter((m) => m.flat().length === all.size);
    const text = (order: Groups) => JSON.stringify(order.map((g) => g.map((f) => f.escapedName)));
    if (first && others.every((o) => text(o) === text(first))) first.forEach(put);
    else put([...all]);
  };

  if (type.isUnion()) {
    putAll(type);
    return groups;
  }
  if (type.isIntersection()) {
    for (const part of type.types) groupsOf(checker, part).forEach((g) => put(g.flatMap(named)));
    rest().forEach((f) => put([f]));
    return groups;
  }

  const keys = mappedTypeConstraint(type);
  if (keys) {
    const source = mappedTypeSource(type);
    if (source) {
      const renames = type.symbol?.declarations?.some((d) => ts.isMappedTypeNode(d) && d.nameType);
      const made = renames ? madeFrom(checker, fields) : named;
      for (const group of groupsOf(checker, source)) put(group.flatMap(made));
    } else if (source !== null && keys.isUnion()) {
      const unwritten = new Set(unwrittenMembers(checker, keys));
      for (const key of unionMembers(checker, keys)) {
        if (unwritten.has(key) || !(key.isStringLiteral() || key.isNumberLiteral())) continue;
        put(fields.filter((f) => f.name === String(key.value)));
      }
    }
    put(rest());
    return groups;
  }

  // TypeScript 6 has what is spread last first, and 7 has it where it is written. Both can
  // add an optional field that another member of a union has.
  const literal = type.symbol?.declarations?.find(ts.isObjectLiteralExpression);
  if (literal && !isSyntheticNode(literal)) {
    const { properties } = literal;
    if (properties.length === fields.length && !properties.some(ts.isSpreadAssignment)) {
      return undefined;
    }
    for (const property of properties) {
      if (ts.isSpreadAssignment(property)) {
        putAll(checker.getTypeAtLocation(property.expression));
      } else {
        const field = checker.getSymbolAtLocation(property.name);
        if (field) put(named(field));
      }
    }
    rest().forEach((f) => put([f]));
    return groups;
  }
  // The rest of an object, `{ id, ...rest }`.
  const binding = type.symbol?.declarations?.find(ts.isBindingElement);
  if (binding?.dotDotDotToken && !isSyntheticNode(binding)) {
    putAll(checker.getTypeAtLocation(binding.parent));
    rest().forEach((f) => put([f]));
    return groups;
  }

  // An interface or class has its own fields, then those of each base.
  const declared = (type as ts.TypeReference).target ?? type;
  const bases = declared.isClassOrInterface() ? checker.getBaseTypes(declared) : [];
  if (bases.length === 0) return undefined;
  const inherited = bases.map((base) =>
    groupsOf(checker, base).map((group) =>
      group.flatMap((f) => named(f).filter((own) => own.declarations?.[0] === f.declarations?.[0]))
    )
  );
  const all = new Set(inherited.flat(2));
  for (const field of fields) if (!all.has(field)) put([field]);
  inherited.flat().forEach(put);
  return groups;
}

/** For a mapped type with an `as` clause: the fields that a field of its source became. */
function madeFrom(
  checker: ts.TypeChecker,
  fields: readonly ts.Symbol[]
): (source: ts.Symbol) => readonly ts.Symbol[] {
  const byRoot = new Map<ts.Symbol, ts.Symbol[]>();
  for (const field of fields) {
    for (const root of checker.getRootSymbols(field)) {
      byRoot.set(root, [...(byRoot.get(root) ?? []), field]);
    }
  }
  return (source) => checker.getRootSymbols(source).flatMap((root) => byRoot.get(root) ?? []);
}
