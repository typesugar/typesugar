import "@typesugar/std/syntax/do";
import { type Option, Some, None } from "@typesugar/fp";
const user = (id: number) => Promise.resolve({ id, name: "ü" + id });
const age = (n: string) => Promise.resolve(n.length);
export const describe = (id: number) =>
  let: { u << user(id); a << age(u.name); }
  yield: `${u.name} 🎸 is ${a}`;
export function both(n: number) {
  return let: { x << Promise.resolve(n); y << Promise.resolve("é"); } yield: ({ x, y });
}
export const sum: Option<number> = let: { x << Some(10); y << Some(x * 2); } yield: { x + y; };
export const pages = async () => [await let: { x << user(1); y << age(x.name); } yield: y, 2];
export const none = (o: Option<string>) =>
  let: { s << o; t << (s === "" ? None : Some(s)); }
  yield: t.lenght;
