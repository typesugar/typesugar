import { Clone, derive, deriving, Eq, impl, instance, typeclass } from "typesugar";
import "@typesugar/std/syntax/clone";
import "@typesugar/std/syntax/eq";

/** Text for a person to read. */
@typeclass
export interface Show<A> {
  show(a: A): string;
}

@derive(Eq, Clone)
export class Person {
  constructor(
    public name: string,
    public age: number
  ) {}
}

/** @deriving(Eq) */
export interface Point {
  x: number;
  y: number;
}

@impl("Show<Person>")
export const showPerson: Show<Person> = { show: (p) => `${p.name} (${p.age})` };

/** @instance Show<Point> */
export const showPoint: Show<Point> = { show: (p) => `${p.x},${p.y}` };

const ada = new Person("Ada", 36);
const origin: Point = { x: 0, y: 0 };
export const people = [
  ada.clone().equals(ada),
  ada.equals(new Person("Bo", 1)),
  origin.equals({ x: 0, y: 0 }),
  showPerson.show(ada),
  showPoint.show(origin),
];
