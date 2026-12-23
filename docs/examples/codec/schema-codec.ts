//! Schema & Codecs
//! Read data that older versions of an app saved

import "typesugar/required";
import { schema } from "@typesugar/codec";

interface Settings {
  theme: string;
  fontSize: number;
  lastOpened?: Date;
}

// One line per field says what changed and when
const settings = schema<Settings>("Settings", 3)
  .field("theme", "string", { renamed: { version: 2, oldName: "colour" } })
  .field("fontSize", "number", { since: 2, defaultValue: 14 })
  .field("lastOpened", "date", { since: 3, optional: true })
  .buildCodec();

// Saved by version 1: "colour" becomes "theme", and fontSize gets its default
console.log(settings.decodeAny('{"colour":"dark"}'));

// Saved by version 2
console.log(settings.decodeAny('{"__v":2,"theme":"light","fontSize":18}'));

// Version 3 writes a Date as an ISO string and reads it back as a Date
const saved = settings.encode({ theme: "dark", fontSize: 16, lastOpened: new Date(0) });
console.log(saved);
console.log(settings.decode(saved).lastOpened?.getUTCFullYear());

// @codec writes the schema from the type
// 👀 Check JS Output: a PointSchema constant lists each field with its type
/** @codec */
interface Point {
  x: number;
  y: number;
}

// Try: rename fontSize to textSize in version 4
