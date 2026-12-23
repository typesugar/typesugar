// This file activates no operator and imports none of the types that a
// `match` is made of: what these are after expansion is read from priced.ts.
import "typesugar";
import { type Rational } from "@typesugar/math";
import "@typesugar/std/syntax/do";
import { Box } from "./boxes";
import { LIMIT, Line, VAT, price, rates, scale, steps, type Plan } from "./priced";

declare function getUser(): Promise<{ id: number; unit: Rational }>;

export const vat: Rational = Box(VAT).value;
export const scaled: Rational[] = Box([vat].map(scale)).value;
export const spread: { vat: Rational; n: number } = Box({ n: 1, ...rates }).value;
export const costs = (ps: Plan[]): Box<number[]> => Box(ps.map(price));
export const cost = (p: Plan): Promise<Box<{ id: number; price: number }>> => let: { u << getUser(); } yield: Box({ id: u.id, price: price(p) });
export const line = (l: Line): Promise<Box<{ id: number; total: Rational }>> => let: { u << getUser(); } yield: Box({ id: u.id, total: l.total });
export const twice = (l: Line): Box<Rational> => Box(l.twice());
export const part = ({ total }: Line): Promise<Box<Rational>> => let: { u << getUser(); } yield: Box(total);
export const whole = (l: Line): Promise<Box<Line>> => let: { u << getUser(); } yield: Box(l);
export const made = (): Promise<Box<Line>> => let: { u << getUser(); } yield: Box(new Line(u.unit));
export const firstStep = (): Box<Rational | void> => Box(steps().next().value);
export const limit: Promise<Box<10>> = let: { u << getUser(); } yield: Box(LIMIT);
export const /*!TS2322*/wrong: Box<string> = Box(VAT);
