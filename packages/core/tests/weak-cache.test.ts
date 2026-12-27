import { expect, it } from "vitest";
import { getOrCreateWeak } from "../src/weak-cache.js";

it.each([[false], [0], [""], [null], [{}]])("finds %j once for a key", (found) => {
  const cache = new WeakMap<object, unknown>();
  let times = 0;
  const find = () => {
    times++;
    return found;
  };
  const key = {};
  expect([getOrCreateWeak(cache, key, find), getOrCreateWeak(cache, key, find)]).toEqual([
    found,
    found,
  ]);
  expect(times).toBe(1);
  getOrCreateWeak(cache, {}, find);
  expect(times).toBe(2);
});
