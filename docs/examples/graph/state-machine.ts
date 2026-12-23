//! State Machines
//! A checkout whose dead ends and unreachable states fail the build

import "typesugar/required";
import { stateMachine, toMermaid } from "@typesugar/graph";

// The type arguments let the editor check states and events, and the macro
// checks that they match the machine.
// 👀 Check JS Output: the template is parsed and verified at build time
const order = stateMachine<
  "Cart" | "Payment" | "Paid" | "Shipped" | "Cancelled",
  "checkout" | "pay" | "decline" | "ship" | "cancel"
>`
  @initial Cart
  @terminal Shipped, Cancelled

  Cart    --checkout--> Payment
  Payment --pay-->      Paid
  Payment --decline-->  Cart
  Payment --cancel-->   Cancelled
  Paid    --ship-->     Shipped
`;

const paid = order.create().transition("checkout").transition("pay");
console.log(paid.current, "can:", paid.availableEvents());
// Paid can: [ 'ship' ]
console.log("Cancel now?", paid.canTransition("cancel"));
// Cancel now? false

console.log(toMermaid(order));

// Try: delete the "Paid --ship--> Shipped" line. Paid becomes a dead end, and
// the build fails. Or call paid.transition("refund"), which isn't an event.
