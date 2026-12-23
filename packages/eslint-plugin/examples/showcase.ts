/**
 * @typesugar/eslint-plugin showcase: what ESLint does to a file with macros,
 * without the plugin and with it.
 *
 * Run: npx tsx packages/eslint-plugin/examples/showcase.ts
 */

import assert from "node:assert/strict";
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import typesugar from "@typesugar/eslint-plugin";

const withoutPlugin = [
  ...tseslint.configs.recommended,
  { rules: { "no-unused-labels": "error" } }, // on in eslint:recommended
] as Linter.Config[];
const withPlugin = [...withoutPlugin, typesugar.configs!.recommended] as Linter.Config[];

const lint = (source: string, config: Linter.Config[]) =>
  new Linter().verify(source, config, { filename: "account.ts" }).map((m) => m.message);
const fix = (source: string, config: Linter.Config[]) =>
  new Linter().verifyAndFix(source, config, { filename: "account.ts" }).output;

// 1. A decorator on an interface: ESLint can't read the file at all.

const point = `import { derive } from "typesugar";
import { Eq } from "@typesugar/std";

@derive(Eq)
export interface Point { x: number; y: number }
`;

assert.deepEqual(lint(point, withoutPlugin), ["Parsing error: Decorators are not valid here."]);
assert.deepEqual(lint(point, withPlugin), []);

// 2. A contract: `eslint --fix` deletes the label, and with it the check.

const account = `import "@typesugar/contracts/syntax";

export function withdraw(balance: number, amount: number): number {
  requires: {
    amount <= balance;
  }
  return balance - amount;
}
`;

assert.ok(!fix(account, withoutPlugin).includes("requires:"));
assert.equal(fix(account, withPlugin), account);

console.log("without the plugin:\n" + fix(account, withoutPlugin));
console.log("with the plugin:\n" + fix(account, withPlugin));
