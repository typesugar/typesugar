import type * as ts from "typescript";
import { type Api, messageOf, stopApi, stopIfEnded } from "./api.js";

/**
 * What the project's checker could not answer. It never becomes `undefined` or
 * `any`, from which a macro would generate wrong code: it is thrown where the
 * macro asked, and kept, so that the command fails with this message even when
 * the macro (or the code that expands it) catches the exception.
 */
export class ProjectCheckerError extends Error {
  override readonly name = "ProjectCheckerError";
}

/** For a macro's questions. */
const MACROS = {
  couldNot: "'s type checker couldn't answer a macro",
  advice: `Remove \`checker: "project"\` from typesugar's configuration to use TypeScript 6's.`,
};

/** For the check of the expanded code. */
export const CHECK: typeof MACROS = {
  couldNot: " couldn't check the expanded code",
  advice: "This is a fault in typesugar or in that version: please report it.",
};

export class Failures {
  private kept: ProjectCheckerError | undefined;
  /**
   * The message being answered. Still set after it when the stack ran out in the middle, also
   * if that left no room to `record` it. The answer is then unread, and the next message would get it.
   */
  private asking: string | undefined;

  /** `api` is stopped when it can't be asked anything more: the next program gets another. */
  constructor(
    private readonly api: Api,
    private readonly wording = MACROS
  ) {}

  /** The first one: later ones often follow from it. */
  get first(): ProjectCheckerError | undefined {
    if (!this.kept && this.asking !== undefined) this.interrupted();
    return this.kept;
  }

  /** Every message to 7's process goes through here: it can have ended. `question` can't ask another. */
  ask<T>(what: string, question: () => T): T {
    if (this.asking !== undefined) throw this.interrupted();
    this.asking = what;
    try {
      const answer = question();
      this.asking = undefined;
      return answer;
    } catch (error) {
      if (error instanceof RangeError) throw this.interrupted();
      this.asking = undefined;
      const failed = stopIfEnded(this.api) ? "ended its process" : "failed";
      throw this.record(`${what} ${failed} (${messageOf(error)})`);
    }
  }

  private interrupted(): ProjectCheckerError {
    stopApi(this.api);
    return this.record(`the stack ran out during ${this.asking}`);
  }

  /** Throw what this returns. */
  record(what: string): ProjectCheckerError {
    const { couldNot, advice } = this.wording;
    const error = new ProjectCheckerError(
      `TypeScript ${this.api.version}${couldNot}: ${what}. ${advice}`
    );
    this.kept ??= error;
    return error;
  }
}

const failuresOf = new WeakMap<ts.Program, Failures>();

/** What couldn't be answered about `program` is in `failures`: {@link unansweredByProject}. */
export function registerFailures(program: ts.Program, failures: Failures): void {
  failuresOf.set(program, failures);
}

/**
 * The error (TS9706) for what the project's checker couldn't answer about `program`.
 * The command has to report it, as the macro that asked may have caught the exception,
 * and no cache may keep what was made.
 */
export const unansweredByProject = (
  program: ts.Program | null | undefined
): ProjectCheckerError | undefined => (program ? failuresOf.get(program)?.first : undefined);
