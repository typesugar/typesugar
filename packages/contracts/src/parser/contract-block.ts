/**
 * Contract Block Parser
 *
 * Parses `requires:` and `ensures:` labeled blocks from a function body
 * when decorated with @contract.
 *
 * ```typescript
 * @contract
 * function withdraw(account: Account, amount: Positive): Balance {
 *   requires: {
 *     account.balance >= amount;
 *     !account.frozen;
 *   }
 *   ensures: (result) => {
 *     result === old(account.balance) - amount;
 *   }
 *   // ... body ...
 * }
 * ```
 */

import * as ts from "typescript";
import { labeledStatementsIn } from "@typesugar/core";
import {
  type ContractCondition,
  type ContractBlockDiagnostic,
  extractConditionsFromBlock,
} from "./predicate.js";

/**
 * Parsed contract blocks from a function body.
 */
export interface ParsedContractBlocks {
  /** Preconditions from requires: blocks */
  requires: ContractCondition[];
  /** Postconditions from ensures: blocks */
  ensures: EnsuresBlock[];
  /** The remaining function body (with contract blocks removed) */
  body: ts.Statement[];
}

/**
 * A parsed ensures block, which may have a result parameter.
 */
export interface EnsuresBlock {
  /** The conditions to check */
  conditions: ContractCondition[];
  /**
   * The name the conditions use for the return value: the arrow parameter of
   * `ensures: (r) => { ... }`, or `"result"` for the block / expression forms
   * (`ensures: { result > 0; }`), which the docs use with an implicit
   * `result`. Undefined only when the arrow form declares no parameter.
   */
  resultParam?: string;
  /** True when `resultParam` is the implicit `result` of the block form. */
  implicitResult?: boolean;
}

/** The contract blocks, by the names `@typesugar/contracts/syntax` exports them under. */
const CONTRACT_LABELS = ["requires", "ensures", "assert"] as const;
type ContractLabel = (typeof CONTRACT_LABELS)[number];

const asContractLabel = (name: string): ContractLabel | undefined =>
  CONTRACT_LABELS.find((label) => label === name);

/**
 * Which contract block a label is in the file being expanded: `"requires"`,
 * `"ensures"`, `"assert"`, or undefined for an ordinary label. A file may import the
 * labels under other names (PEP-066 §6), so a macro passes one built from
 * `MacroContext.labelBinding` ({@link contractLabelKindIn}).
 */
export type ContractLabelKind = (label: string) => ContractLabel | undefined;

/** The labels under their own names (a file that imports them unrenamed). */
export const contractLabelsByOwnName: ContractLabelKind = asContractLabel;

/**
 * The contract label kinds as `ctx`'s file imports them: a label is a
 * contract block when the file's imports bind it to the `contract` macro;
 * its kind is the name `@typesugar/contracts/syntax` exports it under.
 *
 * A file that imports none of the contract labels uses them under their own
 * names: an explicit `@contract` needs no label import (importing `contract`
 * is the opt-in), and inside it `requires:`/`ensures:`/`assert:` are its
 * blocks. `body` is the function's body, whose labels may be renamed ones.
 */
export function contractLabelKindIn(
  ctx: {
    labelBinding(label: string): { macro: { name: string }; exportName: string } | undefined;
  },
  body: ts.Block | undefined
): ContractLabelKind {
  const bound: ContractLabelKind = (label) => {
    const binding = ctx.labelBinding(label);
    return binding?.macro.name === "contract" ? asContractLabel(binding.exportName) : undefined;
  };
  for (const label of CONTRACT_LABELS) if (bound(label)) return bound;
  for (const { label } of body ? labeledStatementsIn(body) : []) {
    if (bound(label.text)) return bound;
  }
  return (label) => (ctx.labelBinding(label) ? undefined : contractLabelsByOwnName(label));
}

/**
 * Parse a function body to extract requires:/ensures: labeled blocks.
 * Returns the contract conditions and the remaining body statements.
 * `kindOf` says which labels are contract blocks in this file.
 * An `assert:` is part of the body and stays in it (`macros/assert.ts`).
 */
export function parseContractBlocks(
  body: ts.Block | undefined,
  onDiagnostic?: ContractBlockDiagnostic,
  kindOf: ContractLabelKind = contractLabelsByOwnName
): ParsedContractBlocks {
  if (!body) {
    return { requires: [], ensures: [], body: [] };
  }

  const requires: ContractCondition[] = [];
  const ensures: EnsuresBlock[] = [];
  const remainingBody: ts.Statement[] = [];

  for (const stmt of body.statements) {
    if (ts.isLabeledStatement(stmt)) {
      const label = kindOf(stmt.label.text);

      if (label === "requires") {
        const conditions = parseLabeledConditions(stmt.statement, onDiagnostic);
        requires.push(...conditions);
        continue;
      }

      if (label === "ensures") {
        const ensuresBlock = parseEnsuresBlock(stmt.statement, onDiagnostic);
        ensures.push(ensuresBlock);
        continue;
      }
    }

    remainingBody.push(stmt);
  }

  return { requires, ensures, body: remainingBody };
}

/**
 * Parse conditions from a labeled statement body.
 * Handles both block form `requires: { ... }` and single expression
 * `requires: condition;`
 */
function parseLabeledConditions(
  statement: ts.Statement,
  onDiagnostic?: ContractBlockDiagnostic
): ContractCondition[] {
  return extractConditionsFromBlock(statement, onDiagnostic);
}

/**
 * Parse an ensures block, which may be:
 * - `ensures: { conditions }` (implicit `result`)
 * - `ensures: condition;` (implicit `result`)
 * - `ensures: (result) => { conditions }` / `ensures: (r) => expr`
 * - `ensures: { result => expr }` — a lone arrow inside the braces, treated
 *   like the arrow form (it used to become the condition itself: a function
 *   value, always truthy, so the postcondition was never checked)
 */
function parseEnsuresBlock(
  statement: ts.Statement,
  onDiagnostic?: ContractBlockDiagnostic
): EnsuresBlock {
  if (ts.isBlock(statement)) {
    const stmts = statement.statements.filter((s) => !ts.isEmptyStatement(s));
    const only = stmts.length === 1 ? stmts[0] : undefined;
    if (only && ts.isExpressionStatement(only) && ts.isArrowFunction(only.expression)) {
      statement = only;
    }
  }
  if (ts.isExpressionStatement(statement)) {
    const expr = statement.expression;
    if (ts.isArrowFunction(expr)) {
      if (expr.parameters.length > 1) {
        onDiagnostic?.(
          expr,
          "An `ensures: (result) => ...` block takes a single parameter (the return value).",
          "error"
        );
      }
      const p = expr.parameters[0];
      if (p && !ts.isIdentifier(p.name)) {
        onDiagnostic?.(p, "The `ensures` result parameter must be a plain identifier.", "error");
      }
      const resultParam = p && ts.isIdentifier(p.name) ? p.name.text : undefined;
      const conditions = ts.isBlock(expr.body)
        ? extractConditionsFromBlock(expr.body, onDiagnostic)
        : extractConditionsFromBlock(ts.factory.createExpressionStatement(expr.body), onDiagnostic);
      return { conditions, resultParam };
    }
  }

  return {
    conditions: extractConditionsFromBlock(statement, onDiagnostic),
    resultParam: "result",
    implicitResult: true,
  };
}
