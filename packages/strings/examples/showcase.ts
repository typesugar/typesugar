/**
 * @typesugar/strings showcase: each macro on a small real job, with its output asserted.
 *
 * Run: typesugar run examples/showcase.ts
 */

import { assert, typeAssert, type Equal } from "@typesugar/testing";
import { fmt, html, raw, regex } from "@typesugar/strings";

// ============================================================================
// html: an order email, with every value escaped for where it lands
// ============================================================================

interface Order {
  id: string;
  customer: string;
  items: { name: string; qty: number }[];
}

function orderEmail(order: Order): string {
  // `html` returns a string, so join parts outside the template; inside, they would be escaped again.
  const rows = order.items.map((i) => html`<li>${i.qty} x ${i.name}</li>`);
  const greeting = html`<p title="Order ${order.id}">Thanks, ${order.customer}!</p>`;
  return greeting + "<ul>" + rows.join("") + "</ul>";
}

const email = orderEmail({
  id: "A-1",
  customer: "Tom & <b>Jerry</b>",
  items: [
    { name: '12" pan', qty: 2 },
    { name: "Lid", qty: 1 },
  ],
});
assert(
  email ===
    '<p title="Order A-1">Thanks, Tom &amp; &lt;b&gt;Jerry&lt;/b&gt;!</p>' +
      "<ul><li>2 x 12&quot; pan</li><li>1 x Lid</li></ul>",
  "names can't add markup"
);

const link = (url: string) => html`<a href="${url}">Track it</a>`;
assert(link("https://shop.example/a?b&c") === '<a href="https://shop.example/a?b&amp;c">Track it</a>');
assert(link("javascript:alert(1)") === '<a href="about:invalid#blocked">Track it</a>');
// html`<a title=${name}>` is a compile error: the unquoted attribute can't be made safe

// ============================================================================
// regex: a pattern checked when the file compiles
// ============================================================================

const isoDate = regex`^(\d{4})-(\d{2})-(\d{2})$`;
typeAssert<Equal<typeof isoDate, RegExp>>();
assert(isoDate.test("2026-12-23"), "an ISO date matches");
assert(!isoDate.test("23/12/2026"), "another format doesn't");
// regex`^(\d{4}-` is a compile error: Unterminated group

// ============================================================================
// fmt: a specifier directly before a value formats it
// ============================================================================

const line = { name: "Widget", price: 9.5, count: 3 };
assert(
  fmt`%s${line.name}: $%.2f${line.price} (${line.count} left, 100%% new)` ===
    "Widget: $9.50 (3 left, 100% new)",
  "prices keep two decimals"
);
assert(fmt`0x%x${255}` === "0xff", "hexadecimal");

// ============================================================================
// raw: backslashes stay as written
// ============================================================================

assert(raw`C:\Users\new\table` === "C:\\Users\\new\\table", "\\n and \\t are not escapes here");
