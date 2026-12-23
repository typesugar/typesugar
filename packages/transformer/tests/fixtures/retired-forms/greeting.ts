import { includeText } from "typesugar";

export const greeting = includeText("./greeting.txt").trim();
