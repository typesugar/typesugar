import { cfgAttr, includeText } from "typesugar";

export const greeting = includeText("./greeting.txt").trim();

@cfgAttr("!tracing")
export function build(): string {
  return "quiet";
}
