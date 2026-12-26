// DerivedCompanionAccess: a derived companion is named directly (`Q.Eq`), of a class too. A typeclass
// that the type doesn't derive is still an error, and so is a wrong argument. From
// packages/transformer/tests/cli-companion-access.test.ts.
import { derive, Eq } from "typesugar";
import { Debug } from "@typesugar/std";

/** @derive(Eq) */
class P {
  constructor(public x: number) {}
}
export const s = P.Eq.equals(new P(1), new P(1));

/** @derive(Eq, Debug) */
export interface Q {
  x: number;
}
export const t: boolean = Q.Eq.equals({ x: 1 }, { x: 1 });
export const d: string = Q.Debug.debug({ x: 1 });
export const a = Q./*!TS2339*/Ord.compare({ x: 1 }, { x: 1 });
export const wrong = Q.Eq.equals({ x: 1 }, { /*!TS2353*/y: 1 });

/** @derive(Eq) */
export type R = { x: number };
export const u = R.Eq.equals({ x: 1 }, { x: 1 });
