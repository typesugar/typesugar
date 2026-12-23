// @opaque types over types of their module, for opaque-arguments.ts, which
// doesn't import those.
import "typesugar";

export interface Settings {
  port: number;
}
/** @opaque Settings */
export interface Conf {
  readonly value: Settings;
}
export function Conf(settings: Settings): Conf {
  return settings as unknown as Conf;
}

interface Request {
  url: string;
}
type Respond = (request: Request) => string;
/** @opaque Respond */
export interface Handler {
  readonly value: Respond;
}
export function Handler(respond: Respond): Handler {
  return respond as unknown as Handler;
}

interface Point {
  x: number;
  y: number;
}
/** @opaque Readonly<Point> */
export interface Vec {
  readonly x: number;
  readonly norm: number;
}
export function Vec(point: Point): Vec {
  return point as unknown as Vec;
}

/** @opaque Record<"low" | "high", number> */
export interface Range {
  readonly low: number;
  readonly middle: number;
}
export function Range(bounds: Record<"low" | "high", number>): Range {
  return bounds as unknown as Range;
}
