/**
 * The two file operations `vite.config.ts` performs on generated output, kept
 * here so `scripts/app-worker-files.test.mjs` can exercise them without a build.
 *
 * Neither checks for a file and then acts on it. Each acts, and reads the
 * outcome from the operation itself: a check followed by a use is a window in
 * which the file can be replaced -- by a symlink, say -- and the use then lands
 * somewhere the check never looked.
 */

import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** @param {unknown} error */
const isMissing = (error) => error instanceof Error && "code" in error && error.code === "ENOENT";

/**
 * Make `target` an owner-only copy of `source`, or remove it when `source` does
 * not exist.
 *
 * The bytes go to a fresh file beside `target`, created exclusively (`wx`, so
 * an existing file or symlink of that name is refused, never followed) with
 * mode 0600 from the moment it exists, and are then renamed over `target`. A
 * rename replaces whatever `target` was -- a symlink included -- rather than
 * writing through it, so the copy is never readable by anyone else, not even
 * for an instant, and lands nowhere but `target`.
 *
 * @param {string} source
 * @param {string} target
 * @returns {Promise<"copied" | "removed">}
 */
export async function syncOwnerOnlyCopy(source, target) {
  let contents;
  try {
    contents = await readFile(source);
  } catch (error) {
    if (!isMissing(error)) throw error;
    await rm(target, { force: true });
    return "removed";
  }

  const directory = dirname(target);
  await mkdir(directory, { recursive: true });

  const temporary = join(directory, `.${randomBytes(8).toString("hex")}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(contents);
  } catch (error) {
    await handle.close();
    await rm(temporary, { force: true });
    throw error;
  }
  await handle.close();

  try {
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return "copied";
}

/**
 * Wrap the Worker entry the adapter wrote in `bundle`, so every request
 * carries the runtime's `ExecutionContext`.
 *
 * `index.js` is renamed to `sveltekit-worker.js` -- the rename is what reports
 * a missing entry, so there is no separate check to race -- and the two new
 * modules are created exclusively (`wx`): the adapter cleared the directory
 * before writing it, so a file already there is a stale or planted one, and is
 * refused rather than overwritten or followed.
 *
 * @param {string} bundle the Build Output's `bundle` directory
 * @param {string} executionContextJs `execution-context.ts` as JavaScript
 */
export async function wrapWorkerEntryFiles(bundle, executionContextJs) {
  const entry = join(bundle, "index.js");

  try {
    await rename(entry, join(bundle, "sveltekit-worker.js"));
  } catch (error) {
    if (!isMissing(error)) throw error;
    throw new Error(
      `wrap-worker-entry: the adapter did not write ${entry}. The Worker would deploy without its ExecutionContext.`,
      { cause: error },
    );
  }

  await writeFile(join(bundle, "execution-context.js"), executionContextJs, { flag: "wx" });
  await writeFile(
    entry,
    [
      'import sveltekit from "./sveltekit-worker.js";',
      'import { withExecutionContext } from "./execution-context.js";',
      "export default withExecutionContext(sveltekit);",
      "",
    ].join("\n"),
    { flag: "wx" },
  );
}
