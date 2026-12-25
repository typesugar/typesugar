// MacroCallChain and MatchSwitch: a value made from names that a `match` arm
// binds is `any` as written, and so is all that is made from it. Where nothing
// declares its type, the uses of what holds it are checked in the expansion too,
// and only those (untyped-as-written.test.ts).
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

function returned(b: Block) {
  const url = match(b).case({ kind: "link", url }).then(url).else("");
  return url;
}
export const fromReturned = (b: Block): string =>
  returned(b).trim() + returned(b)./*!TS2551*/toUpperCas();

export function inACallback(blocks: Block[]): number {
  const urls = blocks.map((b) => {
    return match(b).case({ kind: "link", url }).then(url).else("");
  });
  return urls[0]./*!TS2339*/size + urls[0].length;
}

export function assignedLater(b: Block): string {
  let out;
  out = match(b).case({ kind: "link", url }).then(url).else("");
  return out.trim() + out./*!TS2551*/toUpperCas();
}

function* yielded(b: Block) {
  yield match(b).case({ kind: "link", url }).then(url).else("");
}
export const fromYielded = (b: Block): string[] =>
  [...yielded(b)].map((url) => url.trim() + url./*!TS2551*/toUpperCas());

export function calledItself(b: Block): string {
  const url = match(b).case({ kind: "link", url }).then(url).else("");
  const text = match(b).case({ kind: "link", url: u }).then(u).else("");
  return /*!TS2349*/url() + /*!TS2349*/text() + text.trim();
}

export function switchedOn(b: Block): number {
  switch (returned(b)) {
    case "":
      return 0;
    case /*!TS2678*/5:
      return 1;
    default:
      return 2;
  }
}

export function passedOn(b: Block): number {
  const link = match(b).case({ kind: "link", url }).then({ url }).else({ url: "" });
  const count: number = link.url.length;
  const /*!TS2322*/wrong: number = link.url;
  return Math.max(count, wrong, /*!TS2345*/link.url);
}
