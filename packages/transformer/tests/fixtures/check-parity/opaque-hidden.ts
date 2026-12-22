// Errors on `@opaque` types. The default check hides an error when the value
// could be the type's underlying value.
import { type Option } from "@typesugar/fp";
import { someUser } from "./opaque-user.js";

declare const nullable: number | null;
declare function take(a: Option<number>, b: string): void;
interface User { id: number }

// It hides "must return a value" for any body.
export function noReturn(): /*!TS2355@expanded*/Option<number> { console.log(nullable); }
// Hiding the first argument's error hides the second's, which tsc never
// reports alone. It rejects `null`, a valid Option (opaque-valid.ts).
take(nullable, /*!TS2345@expanded*/5);
take(/*!TS2345@source*/null, "ok");
// It judges a nested function's `return` by the outer function's type.
export function outer(): Option<number> {
  const inner = function (): string { /*!TS2322@expanded*/return nullable; };
  inner();
  return nullable;
}
// It compares the types' names: the other file's `User` has no `id`.
export const /*!TS2322@expanded*/user: Option<User> = someUser;
// Both report the wrong `string`s.
export const /*!TS2322*/plain: string = nullable;
export const pair: { a: Option<number>; b: string } = { /*!TS2322@source*/a: null, /*!TS2322*/b: 5 };
