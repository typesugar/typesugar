"use extension";
import { registerExtension, registerExtensions } from "typesugar";

// Half of a number.
const half = (n: number): number => n / 2;
const Text = {
  shout: (s: string): string => `${s.toUpperCase()}!`,
};

registerExtension("number", half);
registerExtensions("string", Text);

export const halved = (10).half();
export const shouted = "hi".shout();
