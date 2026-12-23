/**
 * Set `obj[key]` as an own property. Plain assignment to "__proto__", which
 * JSON.parse can produce as a key, would replace the object's prototype.
 */
export function setOwn<T extends object, K extends keyof T>(obj: T, key: K, value: T[K]): void {
  if (key === "__proto__") {
    Object.defineProperty(obj, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    obj[key] = value;
  }
}

/** `obj[key]` if it is an own property. Undefined for what the prototype supplies, such as `toString`. */
export function getOwn<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}
