import { createJsonCodec, defineSchema } from "@typesugar/codec";

@codec(2)
export class Settings {
  @defaultValue("light") theme!: string;
  @since(2) @defaultValue(12) fontSize!: number;
  /** What the window is called. */
  @renamed(2, "caption")
  title!: string;
}

export const load = (json: string) => createJsonCodec<Settings>(SettingsSchema).decodeAny(json);
