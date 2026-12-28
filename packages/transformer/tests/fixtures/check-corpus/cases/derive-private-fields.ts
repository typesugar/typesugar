// What a derive makes reads the private and protected fields of a class.
import "typesugar";
import type { Clone, Debug, Eq, Hash, Ord, Show } from "@typesugar/std";

/** @derive(Eq, Ord, Hash, Show, Clone, Debug) */
export class Money {
  constructor(
    private readonly cents: number,
    protected readonly currency: string,
    readonly note?: string
  ) {}
  get text(): string {
    return `${this.currency} ${this.cents / 100}`;
  }
}

export const same = (a: Money, b: Money): boolean => Money.Eq.equals(a, b);
export const cents = (m: Money): number => m./*!TS2341*/cents;
