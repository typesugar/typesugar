/**
 * The order a type's fields are written in. The checker has the fields of a mapped type
 * (`Omit<User, "id">`, `Record<Key, number>`) in the order it first met their names, anywhere
 * in the program, which a derived `Ord` must not depend on.
 */

import * as ts from "typescript";
import { isMappedProperty, mappedTypeConstraint } from "@typesugar/core";
import { unionMembers, unwrittenMembers } from "./union-members.js";

export interface FieldOrder {
  /** What `type.getProperties()` has. */
  readonly fields: readonly ts.Symbol[];
  /** Those of them that no declaration puts in an order, in the checker's. */
  readonly unwritten: readonly ts.Symbol[];
}

export function fieldsAsWritten(program: ts.Program, type: ts.Type): FieldOrder {
  const fields = type.getProperties();
  const made = fields.filter(isMappedProperty);
  if (made.length < 2) return { fields, unwritten: [] };
  const checker = program.getTypeChecker();

  const place = new Map<ts.Symbol, number>();
  const put = (symbol: ts.Symbol | undefined) => {
    if (symbol && !place.has(symbol)) place.set(symbol, place.size);
  };
  // An intersection has the fields of each part in turn, an interface those of each base.
  const parts = type.isIntersection() ? type.types : basesOf(checker, type);
  let unwritten: readonly ts.Symbol[] = [];
  if (parts.length > 0) {
    const orders = parts.map((part) => fieldsAsWritten(program, part));
    const own = (field: ts.Symbol) => type.getProperty(field.name);
    for (const field of orders.flatMap((o) => o.fields)) put(own(field));
    unwritten = orders
      .flatMap((o) => o.unwritten.flatMap((field) => own(field) ?? []))
      .filter(isMappedProperty); // The type may declare one of them itself.
  } else {
    inDeclaredOrder(
      program,
      made.filter((f) => f.declarations?.length)
    ).forEach(put);
    const undeclared = made.filter((f) => !f.declarations?.length);
    const keys = undeclared.length > 0 ? mappedTypeConstraint(type) : undefined;
    if (keys?.isUnion() && unwrittenMembers(checker, keys).length === 0) {
      for (const key of unionMembers(checker, keys)) {
        if (key.isStringLiteral() || key.isNumberLiteral()) {
          put(undeclared.find((f) => f.name === String(key.value)));
        }
      }
    }
    unwritten = undeclared.filter((f) => !place.has(f));
    if (unwritten.length < 2) unwritten = [];
    undeclared.forEach(put);
  }

  const inOrder = [...made].sort(
    (a, b) => (place.get(a) ?? place.size) - (place.get(b) ?? place.size)
  );
  let next = 0;
  return { fields: fields.map((f) => (isMappedProperty(f) ? inOrder[next++] : f)), unwritten };
}

function basesOf(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  const { target } = type as ts.TypeReference;
  const declared = target ?? type;
  return declared.isClassOrInterface() ? checker.getBaseTypes(declared) : [];
}

/** `fields` as the type that declares them all has them, else by where they are declared. */
function inDeclaredOrder(program: ts.Program, fields: readonly ts.Symbol[]): readonly ts.Symbol[] {
  const checker = program.getTypeChecker();
  const owners = new Set(fields.flatMap((f) => f.declarations!.map((d) => d.parent)));
  for (const owner of owners) {
    if (!ts.isInterfaceDeclaration(owner) && !ts.isClassLike(owner) && !ts.isTypeLiteralNode(owner))
      continue;
    const declared = fieldsAsWritten(program, checker.getTypeAtLocation(owner)).fields;
    const at = new Map(
      fields.map((f) => [
        f,
        declared.findIndex((p) => p.declarations?.some((d) => f.declarations!.includes(d))),
      ])
    );
    if (![...at.values()].includes(-1)) {
      return [...fields].sort((a, b) => at.get(a)! - at.get(b)!);
    }
  }
  const files = new Map(program.getSourceFiles().map((file, i) => [file, i]));
  const placeOf = (field: ts.Symbol): [number, number] => {
    const [declaration] = field.declarations!;
    return [files.get(declaration.getSourceFile()) ?? files.size, declaration.pos];
  };
  return [...fields].sort((a, b) => {
    const [fileA, posA] = placeOf(a);
    const [fileB, posB] = placeOf(b);
    return fileA - fileB || posA - posB;
  });
}
