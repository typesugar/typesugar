import "typesugar/required";
/** @typeclass */
interface Eq<A> {
  equals(a: A, b: A): boolean;
}
/** @typeclass */
interface Num<A> {
  zero(): A;
  add(a: A, b: A): A;
  mul(a: A, b: A): A;
}
interface Point {
  x: number;
  y: number;
}
/** @impl Eq<number> */
const eqNum: Eq<number> = { equals: (a, b) => a === b };
/** @impl Eq<Point> */
const eqPoint: Eq<Point> = { equals: (a, b) => a.x === b.x && a.y === b.y };
/** @impl Num<number> */
const num: Num<number> = { zero: () => 0, add: (a, b) => a + b, mul: (a, b) => a * b };
const log: string[] = [];
const tick = <T>(x: T): T => {
  log.push(String(x));
  return x;
};

function find<A>(items: A[], target: A, E: Eq<A>): A | undefined {
  for (const item of items) {
    if (E.equals(item, target)) return item;
  }
  return undefined;
}
function horner<A>(c: readonly A[], x: A, N: Num<A>): A {
  if (c.length === 0) return N.zero();
  let r = c[c.length - 1];
  for (let i = c.length - 2; i >= 0; i--) r = N.add(N.mul(r, x), c[i]);
  return r;
}
function first<A>(items: A[], target: A, E: Eq<A>): number {
  let i = 0;
  while (i < items.length) {
    if (E.equals(items[i++], tick(target))) break;
  }
  return i;
}
function must<A>(items: A[], target: A, E: Eq<A>): A {
  const found = items.find((x) => E.equals(x, target));
  if (found === undefined) throw new Error("none");
  return found;
}
function guarded<A>(get: () => A, target: A, E: Eq<A>): string {
  try {
    return E.equals(get(), target) ? "same" : "other";
  } catch (e) {
    return "threw " + (e as Error).message;
  } finally {
    log.push("finally");
  }
}
function* walk<A>(items: A[], target: A, E: Eq<A>): Generator<A> {
  for (const x of items) if (!E.equals(x, target)) yield x;
}
async function wait<A>(items: Promise<A>[], target: A, E: Eq<A>): Promise<number> {
  let n = 0;
  for await (const x of items) if (E.equals(x, target)) n++;
  return n;
}
function each<A>(items: A[], target: A, E: Eq<A>): void {
  for (const x of items) {
    switch (E.equals(x, target)) {
      case true:
        log.push("hit");
        continue;
      default:
        log.push("miss");
    }
  }
}
function closures<A>(items: A[], E: Eq<A>): boolean[] {
  const fs: (() => boolean)[] = [];
  for (let i = 0; i < items.length; i++) fs.push(() => E.equals(items[i], items[0]));
  return fs.map((f) => f());
}
function outer<A>(rows: A[][], target: A, E: Eq<A>): number {
  let n = 0;
  rows: for (const row of rows)
    for (const x of row) {
      if (E.equals(x, target)) {
        n++;
        continue rows;
      }
    }
  return n;
}
const out: unknown[] = [
  find([1, 2, 3], 2, eqNum),
  find([{ x: 1, y: 2 }], { x: 1, y: 2 }, eqPoint),
  horner([1, 2, 3], 2, num),
  horner([], 2, num),
  first([1, 2, 3], 2, eqNum),
  must([1, 2], 2, eqNum),
  guarded(() => 1, 1, eqNum),
  guarded(
    (): number => {
      throw new Error("no");
    },
    1,
    eqNum
  ),
  [...walk([1, 2, 1], 1, eqNum)],
  await wait([Promise.resolve(1), Promise.resolve(2)], 1, eqNum),
  closures([1, 2, 1], eqNum),
  outer([[1, 2], [2]], 2, eqNum),
];
each([1, 2], 1, eqNum);
try {
  must([1], 2, eqNum);
} catch (e) {
  out.push((e as Error).message);
}
console.log(JSON.stringify({ out, log }));
