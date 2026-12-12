---
title: Cloudflare Workers
description: Using prk run with cf dev, including the secret declaration your Worker needs for a value from the environment to reach it.
sidebar:
  order: 4
---

:::note[Before you begin]
Every command here needs an authenticated machine. Start with
[Authentication](/guides/authentication).
:::

Two entirely separate things share a word here. Keep them apart:

- **Your own Worker's** secrets in production are Cloudflare Worker secrets,
  installed with `cf workers secrets update`. prick does not manage those.
- **Local development** of that Worker needs the same values on your machine, and
  that is what `prk run` is for.

This page is about a Worker project that `cf dev` runs through Vite and
`@cloudflare/vite-plugin` — the shape `cf init` creates, configured in
`cloudflare.config.ts`.

## Declare each secret

The local runtime fills a binding from a local value only when
`cloudflare.config.ts` declares that binding as a secret. A variable that is set
in the environment but not declared never reaches your Worker: `env.MY_VAR` is
`undefined`, with no error.

```ts title="cloudflare.config.ts"
import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "api",
    compatibilityDate: "2026-12-01",
    entrypoint: "./src/index.ts",
    env: {
      DATABASE_URL: bindings.secret(),
      STRIPE_SECRET_KEY: bindings.secret(),
    },
  },
});
```

A declared secret also governs deploys: `cf deploy` refuses to deploy while one
is not installed on the Worker, and a Worker's first deploy supplies them with
`--secrets-file`. See [Deploying your Worker](#deploying-your-worker).

## Local development

```bash
prk run --project api --env development -- cf dev
```

`cf dev` starts your project's Vite dev server, which inherits the environment
`prk run` built. Every declared secret is filled from it.

:::danger[A `.dev.vars` file replaces the environment entirely]
If the project has a `.dev.vars` file (or a `.dev.vars.<mode>` for the current
mode), the declared secrets are read from that file **and nothing else**. A
value `prk run` put in the environment is ignored, even for a secret the file
does not mention, and the dev server warns
`Missing required secrets for Worker "api"`. Delete or rename `.dev.vars` to use
`prk run`.
:::

Without a `.dev.vars`, local values come from the environment and from `.env`
files (`.env`, `.env.local`, and their `.<mode>` variants). Where both name the
same secret, the environment wins, so a value from `prk run` takes precedence
over a stale one in `.env`.

## The alternative: `.dev.vars`

If you prefer a file to the environment, generate `.dev.vars` beside your
`cloudflare.config.ts`, in `KEY=value` form:

```bash
prk secrets download --format env --output .dev.vars --project api --env development
```

Written with mode `0600`. Make sure `.dev.vars` is in `.gitignore` — it is
plaintext on disk, and it does not expire. The secrets still have to be declared,
and while the file exists `cf dev` reads secrets from it alone.

Prefer `prk run` where you can. Nothing is written, and there is no stale file to
forget about after a rotation.

## Deploying your Worker

`cf deploy` reads secrets from Cloudflare, not from the environment, so
`prk run` does not help at deploy time. To push a value from prick into a
Worker secret:

```bash
prk secrets get STRIPE_SECRET_KEY --project api --env production | cf workers secrets update STRIPE_SECRET_KEY --worker api --type secret_text
```

`cf workers secrets update` reads a piped value and drops its trailing newline.
The Worker has to exist first; for its first deploy, pass the declared secrets
in a file instead:

```bash
prk secrets download --format env --output secrets.env --project api --env production
cf deploy --secrets-file secrets.env
rm secrets.env
```

`--secrets-file` uploads only the keys `cloudflare.config.ts` declares.

Either way the value now exists in two places and will drift on the next
rotation. Decide deliberately which system is authoritative.

## prick's own Worker

prick's Worker reads `MASTER_KEY` as an ordinary Worker secret, and it must not
be stored in prick. Bootstrapping a secrets manager out of itself does not work,
and `MASTER_KEY` is the key that everything else depends on. See
[Configuration](/reference/configuration) and
[Backup and recovery](/guides/backup-and-recovery).

## Next steps

- [GitHub Actions](/guides/using-secrets/github-actions)
- [Configuration](/reference/configuration)
