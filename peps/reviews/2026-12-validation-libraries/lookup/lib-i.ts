import type * as z from "zod";
import type { Schema1 } from "./common.js";
/** @impl */ export const i: Schema1<z.ZodString> = { run: (s, d) => s.parse(d) };
