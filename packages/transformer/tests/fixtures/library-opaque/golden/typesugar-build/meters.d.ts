import "typesugar";
/**
 * A length in metres; a plain number at run time.
 *
 * @opaque number
 */
export interface Meters {
    readonly value: number;
    add(other: Meters): Meters;
    scale(by: number): Meters;
}
/**
 * A number is one already.
 *
 * @opaque-identity
 */
export declare function Meters(n: number): Meters;
export declare function add(a: Meters, b: Meters): Meters;
export declare function scale(m: Meters, by: number): Meters;
