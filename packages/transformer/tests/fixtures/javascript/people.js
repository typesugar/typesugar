import "typesugar/required";
import { comptime, pipe, staticAssert } from "typesugar";
import { Some, None } from "@typesugar/fp";
import "@typesugar/std/syntax/match";
/** @import { Person, Team, Chooser, Tally } from "./types.js" */
/** @typedef {import("./types.js").MaybePerson} MaybePerson */
/** @typedef {{ kind: "one", person: Person } | { kind: "none" }} Found */

const ADULT = comptime(() => 9 * 2);
staticAssert(18 > 1, "an age");

/** @type {Chooser<Person>} */
const oldest = (from) => [...from].sort((a, b) => b.age - a.age)[0];

/** @param {Team} team @returns {MaybePerson} */
export function leadOf(team) {
  const lead = team.lead ?? oldest(team.people);
  return lead === undefined ? None : Some(lead);
}
/** @param {Team} team */
export const leadName = (team) => leadOf(team).map((p) => p.name).getOrElse(() => "nobody");
/** @param {Team} team @returns {Tally<"adults" | "minors">} */
export function tally(team) {
  const adults = pipe(team.people, (all) => all.filter((p) => p.age >= ADULT), (some) => some.length);
  return { adults, minors: team.people.length - adults };
}
/** @param {Found} found */
export function describe(found) {
  match: switch (found) {
    case { kind: "one", person: { name } }:
      return name;
    case { kind: "none" }:
      return "none";
  }
}
/** @type {number} */
export const wrong = leadName({ title: "x", people: [] });
