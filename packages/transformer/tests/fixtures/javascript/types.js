/** @typedef {{ readonly name: string, readonly age: number }} Person */
/**
 * @typedef {object} Team
 * @property {string} title
 * @property {readonly Person[]} people
 * @property {Person} [lead]
 */
/** @typedef {import("@typesugar/fp").Option<Person>} MaybePerson */
/**
 * @template T
 * @callback Chooser
 * @param {readonly T[]} from
 * @returns {T | undefined}
 */
/** @template {string} K  @typedef {Record<K, number>} Tally */
export {};
