// MacroCallChain and MatchSwitch: a value made from names that a `match` arm
// binds is `any` as written, and so is all that is made from it. Where nothing
// declares its type, the uses of the variable or function that holds it are
// checked in the expansion too.
import { match } from "@typesugar/std";
import "@typesugar/std/syntax/match";

type Block = { kind: "table"; rows: string[][] } | { kind: "link"; url: string };

export function sameName(b: Block): string {
  const url = match(b).case({ kind: "link", url }).then(url).else("");
  return url./*!TS2551*/toUpperCas() + url.toUpperCase();
}

export function throughACallback(b: Block): number {
  const rows = match(b).case({ kind: "table", rows }).then(rows).else([]);
  const lines = rows.map((row) => row.join("|"));
  return lines./*!TS2339*/size + lines.length;
}

export function otherName(b: Block): number {
  const { cells } = match(b).case({ kind: "table", rows: r }).then({ cells: r }).else({ cells: [] });
  return cells./*!TS2339*/size + cells.length;
}

export function inALoop(b: Block): number {
  let cells = 0;
  for (const rows of match(b).case({ kind: "table", rows }).then(rows).else([])) {
    cells += rows.length + rows./*!TS2339*/size;
  }
  return cells;
}

const rowsOf = (b: Block) => match(b).case({ kind: "table", rows }).then(rows).else([]);
export const chained = (b: Block): number => rowsOf(b).length + rowsOf(b)./*!TS2339*/size;

function inASwitch(b: Block) {
  match: switch (b) {
    case { kind: "table", rows }:
      return rows;
    case { kind: "link" }:
      return [];
  }
}
export const switched = (b: Block): number => inASwitch(b).length + inASwitch(b)./*!TS2339*/size;

export function calledFirst(b: Block): string {
  const describe = (block: Block) => match(block).case({ kind: "link", url }).then(url).else("");
  const url = describe(b);
  return url.trim() + url./*!TS2339*/size;
}
