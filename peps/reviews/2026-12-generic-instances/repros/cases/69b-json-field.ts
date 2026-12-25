import "typesugar/required";
import { eqNumber, debugArray, debugNumber, type Json, type Debug } from "@typesugar/std";
export interface Money { cents: number }
/** @impl */ export const jsonMoney: Json<Money> = { toJson: (m) => `USD${m.cents}`, fromJson: (j) => ({ cents: Number(String(j).slice(3)) }) } as Json<Money>;
/** @impl */ export const debugMoney: Debug<Money> = { debug: (m) => `USD${m.cents}` };
/** @derive(Json, Debug) */ export interface Bill { m: Money }
/** @derive(Json, Debug) */ export interface Numbers { ns: number[]; n: number }
console.log(Bill.Json.toJson({ m: { cents: 5 } }), Bill.Debug.debug({ m: { cents: 5 } }));
console.log(Numbers.Debug.debug({ ns: [NaN, 1, Infinity], n: NaN }), JSON.stringify(Numbers.Json.toJson({ ns: [NaN, 1, Infinity], n: NaN })));
console.log(debugArray(debugNumber).debug([NaN, 1, Infinity]), eqNumber.equals(1, 1));
