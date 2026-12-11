import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { docsSchema, i18nSchema } from "@astrojs/starlight/schema";

import { DOCS_BASE, DOCS_PATTERN } from "../docs-source";

/**
 * The `docs` collection is loaded from the repository-root `docs/` directory.
 *
 * WHY NOT `docsLoader()`:
 *
 * Starlight ships `docsLoader()` from `@astrojs/starlight/loaders`, and it is
 * the right thing to use when content lives in `src/content/docs/`. It cannot
 * be used here: it computes its own base from the Astro config
 * (`getCollectionPathFromRoot`) and exposes no option to override it -- the
 * only knob it accepts is `generateId`. Verified by reading
 * `node_modules/@astrojs/starlight/loaders.ts` at 0.41.7, not by inference.
 *
 * So we call Astro's `glob()` loader directly with the same extension list and
 * the same underscore-prefix exclusion that `docsLoader()` applies, and pair it
 * with `docsSchema()` -- which is the part that actually matters, since that is
 * what gives every page `title`, `description`, `sidebar`, `tableOfContents`,
 * `editUrl` and the rest of Starlight's frontmatter contract.
 *
 * `base` is resolved by Astro against the project root, so it reads the files
 * where they already are. Nothing is copied and nothing is symlinked.
 */
export const collections = {
  docs: defineCollection({
    loader: glob({ pattern: DOCS_PATTERN, base: DOCS_BASE }),
    schema: docsSchema(),
  }),

  /**
   * The UI strings: one English entry, carrying no overrides.
   *
   * Starlight reads `getCollection("i18n")` on every page, whether or not the
   * site is translated, and Astro logs a warning for a collection that does
   * not exist or holds nothing. (Starlight mutes `console.warn` around that
   * call; Astro 7 logs through its own logger destination, which the mute does
   * not reach.) A warning fails this build, so the collection exists, with the
   * one locale the site serves.
   *
   * The entry is inline rather than `i18nLoader()` because that loader reads
   * `src/content/i18n/`, and a JSON file there holding `{}` would say nothing
   * a reader could not learn here. To change a UI string, give it a key below:
   * `i18nSchema()` lists them, e.g. `{ id: "en", "search.label": "Search" }`.
   */
  i18n: defineCollection({
    loader: () => [{ id: "en" }],
    schema: i18nSchema(),
  }),
};
