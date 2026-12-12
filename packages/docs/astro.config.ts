import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import nimbus, { defineConfig as defineNimbusConfig } from "@cloudflare/nimbus-docs";
import { tableScroll } from "@cloudflare/nimbus-docs/markdown";

import {
  SITE_TAGLINE,
  SITE_TITLE,
  lastmodForUrl,
  pageDatesUnavailable,
  sidebarItems,
  warnIfDocsMissing,
} from "./docs-source";

warnIfDocsMissing();

// The pages' dates come from git (page-dates.mjs). A shallow clone has too
// little history to date them, so the site builds without dates and says so
// here; this is an expected state for a pull request's checkout, not a
// warning. The release checks out the full history, and docs-release.yml
// fails if the built sitemap carries no dates.
if (pageDatesUnavailable()) {
  console.log(
    '[docs] Shallow clone: pages carry no "Last updated" date and the sitemap no ' +
      "<lastmod>. Fetch the full history (git fetch --unshallow, or fetch-depth: 0 " +
      "in CI) to include them.",
  );
}

const nimbusConfig = defineNimbusConfig({
  // The public docs hostname. Used for canonical URLs, the sitemap, robots.txt
  // and the absolute links in llms.txt and every page's Markdown version.
  //
  // This MUST be the hostname that actually serves the site: `domains`
  // in `cloudflare.config.ts` puts the Worker on `docs.getprick.dev` as a custom
  // domain, and with workers.dev and preview URLs switched off there, that is
  // the only hostname which answers. Advertising a canonical URL on a hostname
  // that answers nothing tells every crawler the real page is a duplicate of one
  // that does not exist, and keeps the site out of the index entirely -- so this
  // is a correctness setting, not a cosmetic one.
  //
  // Change it and `domains` in `cloudflare.config.ts` in the same commit,
  // never one without the other. scripts/docs.test.mjs asserts they agree.
  site: "https://docs.getprick.dev",

  // `title` is the text beside the mark in the header and the second half of
  // every `<title>`; see SITE_TITLE in docs-source.ts.
  title: SITE_TITLE,
  description: `${SITE_TAGLINE} -- a self-hosted secrets manager that runs on one Cloudflare Worker and a D1 database.`,
  locale: "en",
  github: "https://github.com/yashau/prick",

  // The overview page first, then one group per top-level directory of
  // `docs/` in a fixed order. See docs-source.ts.
  sidebar: { items: sidebarItems() },
});

export default defineConfig({
  // ---------------------------------------------------------------------------
  // Fully static. There is no server.
  //
  // This site has no database, no authentication and no secrets, so there is
  // nothing for a Worker to do that the assets runtime cannot do faster. That
  // is also why `@astrojs/cloudflare` is NOT a dependency: an SSR adapter would
  // buy nothing here and would add a runtime to keep patched.
  // ---------------------------------------------------------------------------
  output: "static",

  // Trailing-slash-free URLs, matching `html_handling: auto-trailing-slash` on
  // the assets runtime.
  build: { format: "directory" },

  // A warning fails the build. See `strict-logger.mjs` for why this is a log
  // destination: Astro offers no other hook that sees every warning.
  logger: { entrypoint: "./strict-logger.mjs" },

  vite: {
    // Tailwind 4, which the layouts and components are written in.
    plugins: [tailwindcss()],
    // Every asset is a file of its own, never a `data:` URL inlined into the
    // CSS. Vite inlines anything under 4 KiB by default, which turned one subset
    // of the code font into a `data:font/woff2` that the `font-src 'self'` in
    // public/_headers refuses.
    build: { assetsInlineLimit: 0 },
  },

  // Hover-prefetch link targets so full-page navigations feel instant without a
  // client-side router.
  prefetch: { prefetchAll: true, defaultStrategy: "hover" },

  // ---------------------------------------------------------------------------
  // `security.csp` is deliberately LEFT OFF.
  //
  // Astro's CSP support hashes the inline <script> and <style> ELEMENTS it
  // emits and ships the policy as a <meta> tag. A built page here also carries
  // about fifty inline `style="..."` ATTRIBUTES (syntax highlighting, the TOC's
  // indentation, the logo's colours). Hashes do not authorise style attributes;
  // only `'unsafe-inline'` or `'unsafe-hashes'` does, and both are ignored once a
  // hash-source is present in the same directive, so a generated policy would
  // block every one of them.
  //
  // The policy therefore lives entirely in `public/_headers`, where it is a
  // real header rather than a <meta> tag -- which it has to be anyway, because
  // `frame-ancestors` is specified to be ignored in meta CSP.
  // ---------------------------------------------------------------------------

  integrations: [
    nimbus(nimbusConfig, {
      // Authoring rules, enforced by the build and by `nimbus-docs lint`:
      // frontmatter must match the content schema, and an internal link must
      // reach a page the site publishes.
      rules: {
        "nimbus/frontmatter-shape": "error",
        "nimbus/internal-link": "error",
      },
      // Each page's `<lastmod>` is the date its file under docs/ last changed.
      // Nimbus dates only pages under src/content/ from git on its own.
      sitemap: {
        serialize: (item) => ({ ...item, lastmod: lastmodForUrl(item.url) ?? item.lastmod }),
      },
      markdown: {
        // Wrap wide tables so they scroll instead of overflowing the page
        // (styled by `.nb-table-scroll` in src/styles/prose.css).
        hastPlugins: [tableScroll()],
      },
    }),
  ],
});
