import * as _typesugar_fp from '@typesugar/fp';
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
/**
 * A number is one already.
 *
 * @opaque-identity
 */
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

/**
 * A distance in kilometres; a plain number at run time.
 *
 * @opaque number
 */
interface Km {
    readonly value: number;
    plus(other: Km): Km;
}
/** Converts its argument, so its calls stay calls, here and in a consumer. */
declare function Km(text: string): Km;
declare function plus(a: Km, b: Km): Km;

declare const _default: _typesugar_fp.Option<{
    new (): {
        width: number;
    };
    count: number;
}>;

declare const Split: _typesugar_fp.Option<{
    new (seconds: number): {
        readonly seconds: number;
        label(): string;
    };
}>;

export { Km, _default as Lane, Meters, Split, add, firstLeg, halfMarathon, inKm, legs, marathon, parse, plus, scale, total, zero };
