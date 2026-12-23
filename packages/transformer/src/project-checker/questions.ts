/**
 * Asks 7's checker, and remembers every answer: nothing changes under a program.
 * Each question is a message to another process, so asking twice is what costs.
 */

import { messageOf } from "./api.js";
import type { Failures } from "./failure.js";

export class Questions {
  /** By method, then by each thing it was asked about: 7's objects and nodes, by identity. */
  private readonly answers = new Map<unknown, unknown>();

  constructor(private readonly failures: Failures) {}

  /** A method is always asked about the same number of things. */
  ask<T>(method: string, about: readonly unknown[], question: () => T): T {
    const [level, key] = this.placeOf(method, about);
    const known = level.get(key);
    if (known !== undefined || level.has(key)) return known as T;
    const answer = this.send(method, question);
    level.set(key, answer);
    return answer;
  }

  has(method: string, about: readonly unknown[]): boolean {
    const [level, key] = this.placeOf(method, about);
    return level.has(key);
  }

  /** An answer that came with others. */
  give(method: string, about: readonly unknown[], answer: unknown): void {
    const [level, key] = this.placeOf(method, about);
    level.set(key, answer);
  }

  /** Not remembered: for a message that asks many questions, whose answers are then `give`n. */
  send<T>(what: string, question: () => T): T {
    try {
      return question();
    } catch (error) {
      throw this.failures.record(`${what} failed (${messageOf(error)})`);
    }
  }

  private placeOf(method: string, about: readonly unknown[]): [Map<unknown, unknown>, unknown] {
    let level = this.answers;
    let key: unknown = method;
    for (const part of about) {
      let next = level.get(key) as Map<unknown, unknown> | undefined;
      if (!next) level.set(key, (next = new Map()));
      level = next;
      key = part;
    }
    return [level, key];
  }
}
