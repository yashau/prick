import adapter from "@sveltejs/adapter-cloudflare";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import tailwindcss from "@tailwindcss/vite";
import { defineConfig, transformWithOxc, type Plugin } from "vite";

import { APP_VERSION } from "./src/lib/version.js";

/**
 * NOTE ON THE VITE SETUP.
 *
 * This app uses SvelteKit's own Vite plugin plus `@sveltejs/adapter-cloudflare`.
 * The adapter owns the Cloudflare side: it reads `cloudflare.config.ts` through
 * `@cloudflare/vite-plugin`, gives `vite dev` the real bindings (D1, the text
 * bindings) from a local miniflare, writes the deployable Build Output to
 * `.cloudflare/output` on `vite build`, and runs that output in workerd on
 * `vite preview`. Nothing here adds `@cloudflare/vite-plugin` a second time:
 * the adapter applies the parts of it SvelteKit can share the server
 * environment with.
 *
 * The whole SvelteKit configuration is the argument to `sveltekit()` below.
 *
 * Tailwind v4 has no `tailwind.config.js`: the theme is declared in CSS via
 * `@theme` in `src/app.css`, which is where the shadcn-svelte design tokens
 * live. The Vite plugin is the whole of the build-side configuration.
 */

/** Where the adapter writes the Worker's modules: the Build Output's bundle. */
const WORKER_BUNDLE = resolve(import.meta.dirname, ".cloudflare/output/v1/workers/default/bundle");

/**
 * Wraps the adapter's generated Worker entry so every request carries the
 * runtime's `ExecutionContext` to `hooks.server.ts`.
 *
 * The adapter writes `bundle/index.js` -- the Build Output's main module --
 * with a `fetch(req, env)` that drops `ctx`. This runs after the adapter (both
 * are `buildApp` hooks ordered `post`, and this plugin is listed after
 * `sveltekit()`), renames that entry to `sveltekit-worker.js`, writes
 * `src/lib/server/execution-context.ts` beside it as JavaScript, and writes an
 * `index.js` in its place that hands the entry to `withExecutionContext`. See
 * `src/lib/server/execution-context.ts`.
 *
 * The Build Output's manifest names `index.js` as the main module and finds the
 * bundle's other JavaScript modules itself, so the two new files deploy with
 * it. Nothing bundles the output after this point, which is why the module is
 * written as JavaScript rather than imported as TypeScript.
 */
function wrapWorkerEntry(): Plugin {
  return {
    name: "wrap-worker-entry",
    apply: "build",
    buildApp: {
      order: "post",
      async handler() {
        const entry = resolve(WORKER_BUNDLE, "index.js");
        if (!existsSync(entry)) {
          throw new Error(
            `wrap-worker-entry: the adapter did not write ${entry}. The Worker would deploy without its ExecutionContext.`,
          );
        }

        const source = resolve(import.meta.dirname, "src/lib/server/execution-context.ts");
        const { code } = await transformWithOxc(await readFile(source, "utf8"), source, {
          lang: "ts",
        });

        await rename(entry, resolve(WORKER_BUNDLE, "sveltekit-worker.js"));
        await writeFile(resolve(WORKER_BUNDLE, "execution-context.js"), code);
        await writeFile(
          entry,
          [
            'import sveltekit from "./sveltekit-worker.js";',
            'import { withExecutionContext } from "./execution-context.js";',
            "export default withExecutionContext(sveltekit);",
            "",
          ].join("\n"),
        );
      },
    },
  };
}

/**
 * Hands `packages/app/.dev.vars` to `vite dev`.
 *
 * In `vite dev` the adapter serves bindings through a platform proxy that it
 * configures from a file it writes to `.svelte-kit/cloudflare/wrangler.json`,
 * and that proxy reads `.dev.vars` only from the directory holding that file.
 * The documented place for local secrets is beside `cloudflare.config.ts`,
 * which is also where `vite preview` reads them, so this copies the file there
 * before the dev server starts -- and removes the copy when the source is gone,
 * so deleting `.dev.vars` takes effect on the next start. Without it `vite dev`
 * has no `MASTER_KEY`, and every request is a 500 rather than the 401 a server
 * with no Access in front of it should answer.
 *
 * The copy stays under the gitignored `.svelte-kit/`, written owner-only.
 */
function devVarsForDevServer(): Plugin {
  return {
    name: "dev-vars-for-dev-server",
    apply: (_config, env) => env.command === "serve" && env.isPreview !== true,
    async configResolved(config) {
      const source = resolve(config.root, ".dev.vars");
      const target = resolve(config.root, ".svelte-kit/cloudflare/.dev.vars");

      if (!existsSync(source)) {
        await rm(target, { force: true });
        return;
      }

      await mkdir(resolve(target, ".."), { recursive: true });
      await copyFile(source, target);
      await chmod(target, 0o600);
    },
  };
}

export default defineConfig({
  plugins: [
    devVarsForDevServer(),
    tailwindcss(),
    sveltekit({
      preprocess: vitePreprocess(),

      adapter: adapter({
        // Keep local D1 state on disk (`.cloudflare/state`) between `vite dev`
        // restarts. Without this every restart is an empty database and no
        // migration you are testing ever runs twice. `cf d1 migrations apply
        // --local` writes to the same directory.
        persistState: true,
        // Local only. A binding marked `dev.remote` in `cloudflare.config.ts`
        // would otherwise reach the real resource on your Cloudflare account
        // from `vite dev`; none is marked, and this keeps it that way.
        remoteBindings: false,
      }),

      // -----------------------------------------------------------------------
      // Content Security Policy.
      //
      // `mode: 'auto'` makes SvelteKit emit nonces for server-rendered pages and
      // hashes for prerendered ones. Combined with 'strict-dynamic' that means
      // no host allowlist is trusted for scripts at all -- only the loader
      // SvelteKit itself nonces, and whatever that loader pulls in.
      //
      // TWO GAPS THIS DOES NOT CLOSE, both handled in `_headers`:
      //
      //  1. On PRERENDERED pages SvelteKit has no response to attach a header to,
      //     so it emits the policy as a <meta> tag -- and `frame-ancestors` is
      //     specified to be IGNORED in meta CSP. Clickjacking protection must
      //     therefore also arrive as a real header.
      //  2. Static assets are served by the Workers assets runtime WITHOUT
      //     invoking the Worker, so no Hono middleware can add headers to them.
      // -----------------------------------------------------------------------
      csp: {
        mode: "auto",
        directives: {
          "default-src": ["none"],
          "script-src": ["self", "strict-dynamic"],
          "style-src": ["self", "unsafe-inline"],
          "img-src": ["self", "data:"],
          "font-src": ["self"],
          // Same-origin only. The UI talks to /api/v1 on this very Worker; there
          // is no third-party telemetry endpoint and there must never be one.
          "connect-src": ["self"],
          "manifest-src": ["self"],
          "form-action": ["self"],
          "base-uri": ["none"],
          "frame-ancestors": ["none"],
          "object-src": ["none"],
          // No service worker is registered anywhere in this app. A SW cache is
          // a plaintext secret store on disk; blocking the directive means an
          // accidental registration fails loudly instead of shipping.
          "worker-src": ["none"],
          "upgrade-insecure-requests": true,
        },
      },

      // SvelteKit's own origin check is OFF here and ON in `hooks.server.ts`,
      // with the same rule, for every path outside `/api`: the framework runs
      // its check before any hook, where it refuses the CLI's bodiless DELETEs
      // before the Hono app and its own guard ever see them. See
      // `src/lib/server/csrf.ts`. NO cross-origin form submission to the admin
      // UI is trusted, and widening that has to be argued with against that
      // file, not this list.
      csrf: {
        trustedOrigins: ["*"],
      },

      version: {
        // The same value `/health` reports, from the one stamped module. In-repo
        // it is `0.0.0-dev`; `mise run app:set` stamps an `app-v*` release.
        name: APP_VERSION,
      },
    }),
    wrapWorkerEntry(),
  ],
});
