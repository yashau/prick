import { withBase } from "@cloudflare/nimbus-docs/runtime";
import { config } from "virtual:nimbus/config";

import { contentSignalLine } from "../../docs-source";

export const prerender = true;

export function GET() {
  const body = [
    "User-agent: *",
    // Content Signals (https://contentsignals.org): the policy is
    // CONTENT_SIGNALS in docs-source.ts. If a signal is ever "no", paste the
    // policy text from that site above this block so the restriction is an
    // express reservation.
    `Content-Signal: ${contentSignalLine()}`,
    "Allow: /",
    "",
    `Sitemap: ${new URL(withBase("/sitemap-index.xml", import.meta.env.BASE_URL), config.site).href}`,
    "",
  ].join("\n");

  return new Response(body, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
