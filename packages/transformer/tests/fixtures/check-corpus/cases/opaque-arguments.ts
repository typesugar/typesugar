// What an erased constructor's argument is checked against, and the type the
// erased value has (PEP-060 item 3 W2).
import "typesugar";
import { Box } from "./boxes";
import { Conf, Handler, Range, Vec } from "./opaque-records";

// The tag's type isn't imported here, or isn't exported at all.
export const port: number = Conf({ port: 80 }).value.port;
export const wrongPort = Conf({ /*!TS2322*/port: "80" });
export const respond = Handler((request) => request.url);
export const wrongRequest = Handler((request) => request./*!TS2339*/uri);

// A representation written with Readonly or Record has its argument's members.
export const x: number = Vec({ x: 1, y: 2 }).x;
export const norm: number = Vec({ x: 1, y: 2 })./*!TS9227@expanded*/norm;
export const low: number = Range({ low: 1, high: 2 }).low;
export const middle: number = Range({ low: 1, high: 2 })./*!TS9227@expanded*/middle;

// An `any` beside it, or arithmetic no typeclass gives, costs a value nothing.
type Cents = number & { readonly __unit: "cents" };
export const adults = (body: Record<string, any>, users: Box<{ name: string; age: number }[]>) =>
  Box({ id: body.id, adults: users.value.filter((u) => u.age > 17) });
export const wrongAdults: string = adults({}, Box([])).value./*!TS2551*/adult;
export const /*!TS2322*/count: number = adults({}, Box([])).value.adults;
export const priced = (price: Cents, notes: Box<string[]>) =>
  Box({ total: price * 2, notes: notes.value.map((n) => n.trim()) });
export const /*!TS2322*/notes: string[] = priced(1 as Cents, Box([""])).value.total;
export function twice<T extends number>(n: T): Box<number> {
  return Box(n * 2);
}
export const opposite = <T extends number>(n: T): Box<number> => Box(-n);
