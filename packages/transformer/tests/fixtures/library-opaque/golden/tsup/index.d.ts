import { Option } from '@typesugar/fp';

/**
 * A length in metres; a plain number at run time.
 *
 * @opaque number
 */
interface Meters {
    readonly value: number;
    add(other: Meters): Meters;
    scale(by: number): Meters;
}
declare function Meters(n: number): Meters;
declare function add(a: Meters, b: Meters): Meters;
declare function scale(m: Meters, by: number): Meters;

declare const zero: Meters;
declare const marathon: Meters;
declare const halfMarathon: Meters;
declare function parse(text: string): Option<Meters>;
declare function total(xs: readonly Meters[]): Meters;
declare const inKm: (m: Meters) => number;
declare const firstLeg: Option<Meters>;
declare const legs: Option<Meters>[];

export { Meters, add, firstLeg, halfMarathon, inKm, legs, marathon, parse, scale, total, zero };
