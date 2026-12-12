import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";
import { withNimbusMarkdown } from "@cloudflare/nimbus-docs/content";
import { defineDocSchema } from "@cloudflare/nimbus-docs/schemas";

/**
 * The `docs` collection is loaded from the repository-root `docs/` directory.
 *
 * Nimbus's `docsCollection()` reads a folder under `src/content/`, and the pages
 * here live outside this package, so the collection is assembled from the same
 * two parts that factory uses: Astro's `glob()` loader over `../../docs`,
 * wrapped in `withNimbusMarkdown()` so every page gets its Markdown and MDX
 * versions, its `llms.txt` entry and its search record, and `defineDocSchema()`,
 * which validates every page's frontmatter and fails the build on a key it
 * does not know.
 *
 * Nimbus reads this file without running it to find where each collection's
 * files are, so `base` and `pattern` stay literal strings: a constant imported
 * from `docs-source.ts` would hide the folder from it. `scripts/docs.test.mjs`
 * asserts they match `DOCS_BASE` and `DOCS_PATTERN` there.
 *
 * `base` is resolved by Astro against the project root, so the loader reads
 * the files where they already are. Nothing is copied and nothing is
 * symlinked.
 */
export const collections = {
  docs: defineCollection({
    loader: withNimbusMarkdown(glob({ base: "../../docs", pattern: "**/[^_]*.mdx" })),
    schema: defineDocSchema({
      fields: {
        // `audience: human` marks a page written primarily for people; the
        // layout shows a "For humans" badge under its title.
        audience: z.literal("human").optional(),
      },
    }),
  }),
};
