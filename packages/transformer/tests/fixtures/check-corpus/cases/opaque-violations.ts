// Opacity: an @opaque type exposes only its declared members, so calling a
// member of its underlying type is an error as written. Until PEP-060 item 3
// W2 the expanded check reads @opaque types as their underlying type and
// misses it (Q1 (a)'s gap), so the expanded model lists this case as failing.
import "typesugar";

/** @opaque string */
export interface Email {
  domain(): string;
}
declare const email: Email;
export const upper = email./*!TS2339*/toUpperCase();
