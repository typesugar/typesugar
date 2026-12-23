import { type Option, Some, None } from "@typesugar/fp";
import { Meters } from "./meters.js";

export const zero = Meters(0);
export const marathon = Meters(42195);
export const halfMarathon = marathon.scale(0.5);

export function parse(text: string) {
  const n = Number(text);
  return Number.isFinite(n) ? Some(Meters(n)) : None;
}

export function total(xs: readonly Meters[]) {
  return xs.reduce((sum, x) => sum.add(x), zero);
}

export const inKm = (m: Meters) => m.value / 1000;
export const firstLeg = parse("5000");
export const legs = [Some(marathon), None];
