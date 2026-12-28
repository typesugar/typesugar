import "typesugar/required";
import type { Person, Team } from "./types.js";
import { leadOf, tally, describe } from "./people.js";
const ann: Person = { name: "Ann", age: 40 };
export const team: Team = { title: "one", people: [ann] };
export const lead: string = leadOf(team).map((p) => p.name).getOrElse(() => "nobody");
export const wrong: string = tally(team).adults;
export const text = describe({ kind: "one", person: ann });
