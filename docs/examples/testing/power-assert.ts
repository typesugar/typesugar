//! Power Assert
//! A failing check shows the value of every part of the condition

import "typesugar/required";
import { assert } from "@typesugar/testing";

interface Order {
  id: string;
  paid: number;
  refunded: number;
  total: number;
}

const orders: Order[] = [
  { id: "A-1", paid: 50, refunded: 0, total: 50 },
  { id: "A-2", paid: 80, refunded: 95, total: 80 },
];

// One rule over several values. A plain `if (!rule) throw` says only that it
// failed; assert() says which part, and with what numbers.
function check(order: Order): void {
  assert(order.paid <= order.total && order.refunded <= order.paid, order.id);
}

for (const order of orders) {
  try {
    check(order);
    console.log(order.id, "ok");
  } catch (e) {
    console.log((e as Error).message);
  }
}

// Prints:
//   A-1 ok
//   Power Assert Failed: A-2
//
//     assert(order.paid <= order.total && order.refunded <= order.paid)
//            |     |    |  |     |     |  |     |        |  |     |
//            |     80   |  |     80    |  |     95       |  |     80
//            |          true           false             false
//            {"id":"A-2","paid":80,"refunded":95,"total":80}|
//                          {"id":"A-2","paid":80,"refunded":95,"total":80}
//                                         {"id":"A-2","paid":80,"refunded":95,"total":80}
//                                                           {"id":"A-2","paid":80,"refunded":95,"total":80}

// Try: give A-2 a `paid` of 90. The first half fails, and the second half has
// no values under it, because && never evaluated it.
