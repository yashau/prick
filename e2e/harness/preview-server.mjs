/**
 * Serve one Worker directory with `vite preview`, the way the e2e harness needs.
 *
 *   node preview-server.mjs <root> <port> <inspector-port> <persist-dir>
 *
 * `@cloudflare/vite-plugin` runs a Build Output in workerd during `vite
 * preview`. It reads everything from the Vite root: the Build Output under
 * `.cloudflare/output` and `.dev.vars` from the same directory. Pointing the
 * root at a Worker directory the harness staged therefore runs that Worker's
 * derived configuration with that Worker's secrets, and nothing from
 * `packages/app` beyond the build itself.
 *
 * The plugin is configured here rather than through `packages/app`'s Vite
 * config because preview reads no project configuration at all -- only the
 * Build Output -- and the SvelteKit plugin has no part in serving a build. So
 * this is the same preview server the adapter runs, minus the parts that do
 * nothing in preview.
 *
 * Every port is chosen by the caller. The HTTP port is `strictPort`, so a lost
 * race for it fails loudly instead of moving. The inspector port is explicit
 * because the plugin otherwise starts at 9229 and walks upwards, and two
 * servers booting at once can both see the same port free.
 *
 * Plain JavaScript, with no import from the rest of the harness, because Node
 * runs it directly as a child process; `vite` and `@cloudflare/vite-plugin`
 * resolve from `e2e/node_modules`, at the versions the lockfile pins.
 */

import { cloudflare } from "@cloudflare/vite-plugin";
import { preview } from "vite";

const [root, port, inspectorPort, persist] = process.argv.slice(2);

if (!root || !port || !inspectorPort || !persist) {
  process.stderr.write(
    "usage: node preview-server.mjs <root> <port> <inspector-port> <persist-dir>\n",
  );
  process.exit(2);
}

const server = await preview({
  root,
  configFile: false,
  envDir: root,
  logLevel: "info",
  // `vite preview` refuses to start without an output directory. The plugin
  // answers every request itself, so this only has to exist.
  build: { outDir: ".cloudflare/output" },
  // `cors: false`: Vite's own CORS middleware would otherwise answer before the
  // Worker and add headers production never sends, so a spec could pass on a
  // header the deployed Worker does not set.
  preview: { host: "127.0.0.1", port: Number(port), strictPort: true, cors: false },
  plugins: [
    cloudflare({
      persistState: { path: persist },
      inspectorPort: Number(inspectorPort),
      // Local bindings only: nothing in a test run reaches a Cloudflare account.
      remoteBindings: false,
    }),
  ],
});

server.printUrls();

// Shutdown is Vite's own: `preview()` installs a SIGTERM handler that closes the
// server -- disposing miniflare, which stops workerd and closes the SQLite
// files -- and exits with 143, the 128 + SIGTERM a terminated process reports.
// So the harness's teardown records `code=143` here, and that is a clean stop.
