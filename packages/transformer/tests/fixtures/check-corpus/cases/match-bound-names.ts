// MacroCallChain and MatchSwitch: names a `match` arm binds that TypeScript has
// more to say about than "Cannot find name". A name that resembles a global is
// TS2552 (`url`: "Did you mean 'URL'?") or asks for types (`module`, `test`); the
// wildcard `_` is TS2304; a callback on a bound name, or on the value of such a
// match, has an implicitly `any` parameter (TS7006); a variable that has the
// bound name is "referenced in its own initializer" (TS7022). None is an error
// in the code that runs, and the errors marked here are. (`pixelsWide` resembles
// no global: only the first ten names in a program get a suggestion.)
import { match } from "@typesugar/std";
import "@typesugar/std/syntax/match";

type Block =
  | { kind: "table"; rows: string[][] }
  | { kind: "link"; url: string; progress: number; pixelsWide: number }
  | { kind: "code"; module: string; test: string };

declare function untyped(callback: unknown): string[];

export const resembling = (b: Block): string =>
  match(b)
    .case({ kind: "link", url, progress, pixelsWide })
    .then(url + progress.toFixed(1) + pixelsWide)
    .case({ kind: "code", module, test })
    .then(module + test)
    .case({ kind: "table" })
    .then(`${/*!TS2304*/pixelsWide}`);

export function inSwitch(b: Block): string {
  match: switch (b) {
    case { kind: "link", url, progress, pixelsWide }:
      return url + progress.toFixed(1) + pixelsWide;
    case { kind: "code", module, test }:
      return module + test;
    case { kind: "table", rows }:
      return rows.map((row) => row.join("|")).join("\n") + /*!TS2304*/pixelsWide;
  }
}

export const second = (pair: [string, number]): number => match(pair).case([_, n]).then(n).else(0);
export const size = (n: number): string => match(n).case(0).then("none").case(_).then("some");
export const wild = /*!TS2304*/_;

export const callbacks = (b: Block): string[] =>
  match(b)
    .case({ kind: "table", rows })
    .then(rows.map((row) => row.join("|")))
    .case({ kind: "link" })
    .as(link)
    .then([...link.url].map((char, at) => char.repeat(at)))
    .case({ kind: "code", module })
    .then(untyped((/*!TS7006*/given) => given + module));

export const wrongMember = (b: Block): string[] =>
  match(b)
    .case({ kind: "table", rows })
    .then(rows.map((row) => row./*!TS2339*/jion("|")))
    .else([]);

export function ofTheValue(b: Block): string[] {
  const rows = match(b).case({ kind: "table", rows }).then(rows).else([]);
  const wrong: number[] = rows.map((row) => row./*!TS2339*/size);
  return rows.map((row) => row.join("|")).concat(wrong.map((n) => n.toFixed()));
}
