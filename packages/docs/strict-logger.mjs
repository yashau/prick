/**
 * Astro's own Node log destination, with one addition: a warning fails the run.
 *
 * Astro has no "warnings are errors" switch. A warning is printed, the build
 * carries on, and `astro build` exits 0 -- so a site that renders with a
 * missing collection or an unresolved entry ships, and the line saying so
 * scrolls past in a log nobody reads. This destination prints every message
 * exactly as the default does and, once anything at `warn` or above has been
 * written, makes the process exit 1. The run is not cut short: every warning
 * still reaches the log, so one failed build names all of them.
 *
 * Wired in through `logger.entrypoint` in `astro.config.ts`, Astro's supported
 * hook for replacing the log destination. Astro instantiates it more than once --
 * in Node, and again from a copy bundled into the build for prerendering -- and
 * every copy runs in one process, which is why the count lives on `process`
 * rather than in this module.
 *
 * It must stay a `.mjs` file: Astro imports a logger entrypoint without
 * compiling it, and falls back to its default logger if the import fails.
 */
import nodeLogDestination from "astro/logger/node";

const LEVELS = { debug: 20, info: 30, warn: 40, error: 50 };

const STATE = Symbol.for("prick.docs.strictLogger");

function state() {
  if (!process[STATE]) {
    const counts = { warnings: 0 };
    process[STATE] = counts;
    // `process.exit(code)` sets `exitCode` and then emits `exit`, and Node
    // exits with whatever `exitCode` holds once the listeners return. Setting
    // it here therefore holds whether the run ends on its own or through an
    // explicit `process.exit(0)`.
    process.once("exit", () => {
      if (counts.warnings === 0) return;
      process.stderr.write(
        `\n[docs] ${counts.warnings} warning(s) above. A warning fails this site's build: fix its cause.\n`,
      );
      process.exitCode = 1;
    });
  }
  return process[STATE];
}

export default function strictLogDestination(config) {
  const inner = nodeLogDestination(config);
  return {
    write(event) {
      if ((LEVELS[event.level] ?? 0) >= LEVELS.warn) state().warnings += 1;
      inner.write(event);
    },
  };
}
