//! Check a webhook
//! One TypeScript type gives you the guard, the validator and the error report

import "typesugar/required";
import { type List, isValid } from "@typesugar/fp";
import { type ValidationError, formatPath, is, validate } from "@typesugar/validate";

type Event =
  | { type: "payment.succeeded"; amount: number; currency: "aud" | "usd" }
  | { type: "payment.failed"; reason: string };

interface Webhook {
  id: string;
  sentAt: string;
  events: Event[];
  retry?: { attempt: number };
}

// 👀 Check JS Output — plain typeof and === checks: no schema object, no library
const check = validate<Webhook>();
const isFailure = is<Extract<Event, { type: "payment.failed" }>>();

function receive(body: string): void {
  const result = check(JSON.parse(body));
  if (isValid(result)) {
    const reasons = result.value.events.filter(isFailure).map((e) => e.reason);
    console.log(`${result.value.id}: ${reasons.length} failed (${reasons.join(", ")})`);
  } else {
    // Every problem is reported, with the path to it
    for (let e: List<ValidationError> = result.error; e !== null; e = e.tail) {
      console.log(`rejected ${formatPath(e.head.path)}: ${e.head.message}`);
    }
  }
}

receive(`{ "id": "wh_1", "sentAt": "2026-12-22", "events": [
  { "type": "payment.succeeded", "amount": 1200, "currency": "aud" },
  { "type": "payment.failed", "reason": "card expired" }
] }`);
receive(`{ "id": 7, "events": [
  { "type": "payment.succeeded", "amount": "1200", "currency": "aud" }
], "retry": {} }`);

// Try: add "eur" to the currency union — the check changes with the type
