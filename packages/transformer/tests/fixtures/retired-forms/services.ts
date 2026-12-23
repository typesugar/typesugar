import { layer, resolveLayer, service } from "@typesugar/effect";
import { Effect } from "effect";

@service
export interface Clock {
  now(): Effect.Effect<number>;
}

@service
export interface Log {
  line(text: string): Effect.Effect<string>;
}

@layer(Clock)
export const fixedClock = { now: () => Effect.succeed(5) };

/** An Effect can need more than the decorator lists, so `fix` leaves it to a person. */
@layer(Log, { requires: [Clock] })
export const clockLog = Effect.map(ClockTag, (clock) => ({
  line: (text: string) => Effect.map(clock.now(), (n) => `${n} ${text}`),
}));

export const logged = (): string =>
  Effect.runSync(
    Effect.provide(
      Effect.flatMap(LogTag, (log) => log.line("started")),
      resolveLayer<Log>()
    )
  );
