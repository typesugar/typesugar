import { contract } from "@typesugar/contracts";

export class Account {
  balance = 10;

  @contract
  withdraw(amount: number): number {
    requires: {
      amount <= this.balance;
    }
    this.balance -= amount;
    return this.balance;
  }
}

/** @contract */
export function root(x: number): number {
  requires: {
    x >= 0;
  }
  return Math.sqrt(x);
}
