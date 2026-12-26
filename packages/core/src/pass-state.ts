/**
 * What an expansion registers for the code after it (an instance that `@derive` made), undone where
 * that expansion is for the type check only.
 *
 * The code that `cfg()` leaves out is expanded too, so that it can be checked. A class that it
 * declares isn't in the JavaScript, so nothing else may find the instances that a macro made for it.
 */

import { sharedAcrossBuilds } from "./shared-state.js";

const journal = sharedAcrossBuilds("passState@1", () => ({
  undo: undefined as (() => void)[] | undefined,
}));

/**
 * To be called by a registry of live, same-pass state when it is written to: `undo` takes back what
 * was just written, if the code being expanded isn't in the JavaScript.
 */
export function recordUndo(undo: () => void): void {
  journal.undo?.push(undo);
}

/** What `expand` gives, with all that it registered undone. */
export function undoAfter<T>(expand: () => T): T {
  const outer = journal.undo;
  const own: (() => void)[] = (journal.undo = []);
  try {
    return expand();
  } finally {
    journal.undo = outer;
    for (const undo of own.reverse()) undo();
  }
}
