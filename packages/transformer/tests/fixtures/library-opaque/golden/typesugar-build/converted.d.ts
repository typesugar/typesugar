import "typesugar";
/**
 * A distance in kilometres; a plain number at run time.
 *
 * @opaque number
 */
export interface Km {
    readonly value: number;
    plus(other: Km): Km;
}
/** Converts its argument, so its calls stay calls, here and in a consumer. */
export declare function Km(text: string): Km;
export declare function plus(a: Km, b: Km): Km;
