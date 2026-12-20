// @corpus host-dependent: comptime is unexpanded in the editor unless
// comptimeInEditor is on (PEP-060 item 3 W0), so the editor's view of
// `n` differs from the CLI's.
import { comptime } from "typesugar";

export const n: number = comptime(() => 6 * 7);
