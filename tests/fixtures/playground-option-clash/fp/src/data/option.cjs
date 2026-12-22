"use strict";
function wrap(value) {
  return { value, map: (f) => wrap(f(value)) };
}
exports.wrap = wrap;
