import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

/**
 * `vite preview` for the built site, as the deployed Worker serves it.
 *
 * The package's `preview` script first runs its `build` script, checks
 * included, then `cf deploy dist --dry-run`, which writes the assets-only
 * Build Output -- the files plus the Worker settings from
 * `cloudflare.config.ts` -- to `.cloudflare/output` and uploads nothing.
 * `@cloudflare/vite-plugin` serves that output through the Workers assets
 * runtime, so `public/_headers`, the 404 page and the trailing-slash handling
 * behave as they do on `docs.getprick.dev`.
 *
 * Astro reads none of this: it is named so that Astro does not pick it up as
 * the project's Vite configuration, and only `mise run docs:preview` passes
 * it.
 */
export default defineConfig({
  // `vite preview` refuses to start without an output directory. The plugin
  // answers every request itself, so this only has to exist.
  build: { outDir: ".cloudflare/output" },
  // `cors: false`: Vite's own CORS middleware would otherwise add headers the
  // deployed site never sends.
  preview: { host: "127.0.0.1", cors: false },
  plugins: [cloudflare({ persistState: false, remoteBindings: false })],
});
