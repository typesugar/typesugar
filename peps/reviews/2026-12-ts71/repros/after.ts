// The code a `using` binding in a comprehension, a derived Disposable, and an erasable companion would expand to. Runs on Node 26 as it stands.
const log: string[] = [];
const connect = async (n: string) => ({ n, q: async (s: string) => [s, n], async [Symbol.asyncDispose]() { log.push("close " + n); } });
// let: { using conn = connect("db"); r << conn.q("select 1"); if (r.length > 5) {} } yield: r.length
export const rows = () => connect("db").then(async (conn) => { await using _conn = conn; return await conn.q("select 1").then((r) => (log.push("use"), r.length)); });
const failing = () => connect("db2").then(async (conn) => { await using _conn = conn; return await Promise.reject(new Error("query failed")); });
// /** @derive(Disposable) */ class Session { socket; file }: fields that are Disposable, last first
class Handle { n: string; constructor(n: string) { this.n = n; } [Symbol.dispose]() { log.push("dispose " + this.n); if (this.n === "file!") throw new Error(this.n); } }
class Session { socket = new Handle("socket"); file = new Handle("file"); id = 7; [Symbol.dispose](): void { using _0 = this.socket; using _1 = this.file; } }
// /** @derive(Eq) */ interface Point {...}: a const instead of a namespace merges with the interface and can be erased
interface Point { x: number; y: number }
const Point = { Eq: { equals: (a: Point, b: Point): boolean => a.x === b.x && a.y === b.y } } as const;
// on a class: a static member
class Money { static readonly Eq = { equals: (a: Money, b: Money): boolean => a.cents === b.cents }; cents: number; constructor(c: number) { this.cents = c; } }
const two = await connect("a").then(async (a) => { await using _a = a; return await connect("b").then(async (b) => { await using _b = b; throw new Error("step failed"); }); }).catch((e) => e.message);
const par = await Promise.all([connect("c"), Promise.reject(new Error("open failed"))]).then(async ([c]) => { await using _c = c; }).catch((e) => e.message + ", c closed: " + log.includes("close c"));
console.log(two, "|", log.splice(0).join(", "), "|", par);
console.log(await rows(), await failing().catch((e) => e.message)); { using s = new Session(); log.push("id " + s.id); }
console.log(log.join(" | ")); console.log(Point.Eq.equals({ x: 1, y: 2 }, { x: 1, y: 2 }), Money.Eq.equals(new Money(1), new Money(2)));
