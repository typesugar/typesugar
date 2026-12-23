// Opacity: an @opaque type exposes only its declared members, so calling a
// member of its underlying type is an error as written. The expanded check
// reads @opaque types as declared (PEP-060 item 3 Q1 (b)) and reports it.
import "typesugar";

/** @opaque string */
export interface Email {
  domain(): string;
}
declare const email: Email;
export const upper = email./*!TS2339*/toUpperCase();
