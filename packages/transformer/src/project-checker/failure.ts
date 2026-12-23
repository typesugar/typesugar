import { messageOf } from "./api.js";

/**
 * What the project's checker could not answer. It never becomes `undefined` or
 * `any`, from which a macro would generate wrong code: it is thrown where the
 * macro asked, and kept, so that the command fails with this message even when
 * the macro (or the code that expands it) catches the exception.
 */
export class ProjectCheckerError extends Error {
  override readonly name = "ProjectCheckerError";
}

export class Failures {
  /** The first one: later ones often follow from it. */
  first: ProjectCheckerError | undefined;

  constructor(private readonly version: string) {}

  /** Every message to 7's process goes through here: it can have ended. */
  ask<T>(what: string, question: () => T): T {
    try {
      return question();
    } catch (error) {
      throw this.record(`${what} failed (${messageOf(error)})`);
    }
  }

  /** Throw what this returns. */
  record(what: string): ProjectCheckerError {
    const error = new ProjectCheckerError(
      `TypeScript ${this.version}'s type checker couldn't answer a macro: ${what}. ` +
        `Remove \`checker: "project"\` from typesugar's configuration to use TypeScript 6's.`
    );
    this.first ??= error;
    return error;
  }
}
