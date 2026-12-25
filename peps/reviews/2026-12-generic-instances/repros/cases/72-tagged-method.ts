import "typesugar/required";
import { eqLink, eqPage, showLink, showPage, type Link, type Page } from "./x70/dates.js";
import { eqDate, eqNumber } from "@typesugar/std";
// Method calls with an instance imported by name. The first of each pair is tagged.
export const a = (u: Link) => u.show();
export const b = (u: Page) => u.show();
export const c = (u: Link, v: Link) => u.equals(v);
export const d = (u: Page, v: Page) => u.equals(v);
export const e = (u: Date, v: Date) => u.equals(v);
export const f = (u: number) => u.equals(1);
export const used = [eqLink, eqPage, showLink, showPage, eqDate, eqNumber];
