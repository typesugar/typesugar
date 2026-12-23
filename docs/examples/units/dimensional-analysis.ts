//! Dimensional Analysis
//! Energy ÷ power is time, and TypeScript checks it

import "typesugar/required";
import { units, kilojoules, minutes } from "@typesugar/units";
import type { Unit, Energy, Power, Time } from "@typesugar/units";

// 👀 Check JS Output: units`11 kW` → kilowatts(11)
const charger: Unit<Power> = units`11 kW`;
const battery: Unit<Energy> = units`216000 kJ`; // a 60 kWh car battery
const stop: Unit<Time> = units`45 min`;

function chargeTime(energy: Unit<Energy>, power: Unit<Power>): Unit<Time> {
  return energy.div(power);
}

console.log("Full charge:", Math.round(chargeTime(battery, charger).in(minutes)), "min");
console.log("Added in 45 min:", charger.mul(stop).to(kilojoules).toString());
console.log("Enough for a full charge?", stop >= chargeTime(battery, charger));

// Try: swap the arguments, and TypeScript stops you
// chargeTime(charger, battery); // ✗ Unit<Power> is not Unit<Energy>
