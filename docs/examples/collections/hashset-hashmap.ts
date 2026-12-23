//! HashSet & HashMap
//! Look up by what a key holds, not by which object it is

import "typesugar/required";
import { derive, Eq, Hash, summon } from "typesugar";
import { HashMap, HashSet } from "@typesugar/collections";

// 👀 Check JS Output: @derive writes the comparison and the hash from the fields
/** @derive(Eq, Hash) */
class Slot {
  constructor(public room: string, public hour: number) {}
}

const bookings: [Slot, string][] = [
  [new Slot("Blue", 9), "Ana"],
  [new Slot("Red", 9), "Ben"],
  [new Slot("Blue", 9), "Cho"], // the same room and hour as Ana
];

const taken = new HashMap<Slot, string>(summon<Eq<Slot>>(), summon<Hash<Slot>>());
for (const [slot, who] of bookings) {
  const holder = taken.get(slot);
  if (holder) console.log(`${who} can't have ${slot.room} at ${slot.hour}: ${holder} has it`);
  else taken.set(slot, who);
}
// Cho can't have Blue at 9: Ana has it

// A native Map compares objects by reference, so it keeps the double booking.
console.log("HashMap:", taken.size, "native Map:", new Map(bookings).size); // 2 and 3

// HashSet does the same for membership.
const closed = new HashSet<Slot>(summon<Eq<Slot>>(), summon<Hash<Slot>>());
closed.add(new Slot("Red", 10));
console.log("Red closed at 10?", closed.has(new Slot("Red", 10))); // true

// Try: add a `day: string` field to Slot and give Cho another day
