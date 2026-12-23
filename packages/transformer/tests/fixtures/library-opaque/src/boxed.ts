import { Some } from "@typesugar/fp";

// A class expression has no name a declaration could use, so the type is
// written out in full.
export default Some(
  class Lane {
    width = 3;
    static count = 8;
  }
);
export const Split = Some(
  class {
    constructor(readonly seconds: number) {}
    label(): string {
      return `${this.seconds} s`;
    }
  }
);
