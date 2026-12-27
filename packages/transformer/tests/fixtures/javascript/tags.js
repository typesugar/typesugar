/** @import { Person, Choose } from "./options.js" */
/** @author Ann @param {import("./options.js").Options} options @returns {Person} */
export function configure(options) {
  return { name: options.show?.(options.server.port) ?? options.title };
}
/** @type {Choose<Person>} */
export const first = (from) => from.find(Boolean);
export const cast = /** @type {Person} */ (JSON.parse("{}")).name;
/** @satisfies {Record<string, number>} */
export const sizes = { small: 1 };
/**
 * @overload
 * @param {string} x
 * @returns {string}
 */
/**
 * @overload
 * @param {number} x
 * @returns {number}
 */
/** @param {any} x */
export function same(x) {
  return x;
}
export const both = [same("a"), same(1).toFixed()];
/** @template T */
export class Cell {
  /** @param {T} value */
  constructor(value) {
    this.value = value;
  }
}
/** @extends {Cell<string>} */
export class Text extends Cell {
  size = this.value.length;
}
/** @this {Person} */
export function greet() {
  return this.name;
}
/** @param {function(string): number} old */
export const closure = (old) => 1;
