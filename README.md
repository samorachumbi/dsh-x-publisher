# dsh-x-publisher

Post to X from [DeepSeek Harness](https://github.com/deepseek-ai/dsh) — text, threads, media, mentions, replies —
with the two things a first launch teaches the hard way already built in:

1. **An approval gate.** Nothing is published without `confirm: true`, and every public write is appended to an
   audit file. A post is the one action you cannot take back, so the plugin will not publish on an implied yes.
2. **A provider-neutral media path.** `x_media_generate` asks **whichever** provider you configure — kie.ai,
   Higgsfield, Runway, your own script — using **your** key. The plugin is not tied to one vendor, and a provider
   that is not implemented **refuses with instructions** instead of inventing an endpoint.

It exists because we built it to acquire customers for a plugin of our own, hit every trap below, and saw no
reason for the next developer to hit them again. Free, MIT.

```text
x_publisher_status   credential present? which provider? where is the audit log?
x_publish            one post, optionally with media (and alt text) — needs confirm:true
x_thread             a chain, every post length-checked BEFORE the first is sent
x_projects           what you have already posted about, per project, with the newest post in each chain
x_mentions           the reply feed a launch produces
x_reply              one reply — refuses money/contract/legal wording outright
x_engagement         did anyone react to what we posted? replies, mentions, like/view changes
x_media_generate     ask the configured provider for one asset
x_whoami             which account is this credential, before you post from it
```

### Engagement: did anyone react to what we published?

`x_mentions` answers a narrow question — did anyone **@ us**. That is not the same thing as *did anyone react*: a
reply sitting under one of your posts needs no @, and on a quiet account it is the only signal that ever arrives.
`x_engagement` watches the other direction — your timeline → your posts → the conversations under them:

```js
x_engagement()                  // what changed since the last call
x_engagement({ days: 7 })       // narrow the window for our own posts
x_engagement({ refresh: true }) // ignore the cursors: first look, or after deleting the state file
```

It reports **replies verbatim and classified** (`money | legal | defect | interested | objection | question |
comment | spam`), **mentions**, and **changes** — likes, replies, reposts, impressions, bookmarks — since the previous
call. Three things it deliberately does not do:

- **It never posts.** Money, legal, defect and interested replies come back in `needsOperator`; answering them is a
  human's job, and `x_reply` refuses that wording anyway.
- **It never counts your own posts as engagement.** Every thread replies to itself, so an author filter that misses
  this turns a dead account into ten "replies".
- **It never reports totals as news.** The first call establishes a baseline and says so, because an empty first
  report cannot be told apart from a broken monitor.

A post that ages out of the window is **still watched while its reply count is still moving**, so "we stopped
looking" cannot read as "nobody replied". Where a lookup was impossible — conversation search is not on every X
plan — the report says `unavailable` with the reason instead of reporting silence. State lives in
`~/.dsh/x-publisher-engagement.json` (mode 600): which replies and mentions have already been reported, so a second
call is short and a scheduled one is quiet.

Real first reading on our own account, 2026-12-07: `12 posts, 0 likes, 0 reposts, 73 views, 10 replies — and all ten
were our own thread continuations`. That is the honest state of a channel nobody has reacted to yet, and it is worth
more than a guess.

### Continuity: a post continues its project

Post about four projects for three weeks and a reader who arrives at post 4 of one of them has no idea what it is
about. This plugin keeps a **project chain**, so every post either replies to that project's previous post (X renders
one thread a newcomer can walk back along) or carries a one-line reference to it:

```js
x_projects()                                             // what exists, and the newest post in each chain
x_publish({ project: 'my-plugin', text, confirm: true })  // replies to the chain's newest post, records the new one
x_publish({ project: 'my-plugin', text, continueFrom: 'context-line', confirm: true })  // standalone, with a pointer
```

The ledger is `~/.dsh/x-publisher-chains.json` — plain, schema-tagged JSON you can read and hand-edit. Newest is decided
by id order (snowflakes are monotonic), a retried publish cannot fork a chain, and a corrupt ledger never blocks a
publish. Details and the four failure modes: [`docs/CONTINUITY.md`](docs/CONTINUITY.md). The convention is also shipped
as a skill, `skills/x-post-continuity-SKILL.md`, so an agent follows it without being told.

## What it looks like

![dsh-x-publisher refusing a post without confirm:true](docs/media/refusal-card.png)

Real output from the installed plugin, 2026-12-04 — and the line that matters is the refusal, not the post. Every
claim on that card is traceable to a command in
[`docs/media/refusal-card-SOURCE.md`](docs/media/refusal-card-SOURCE.md), including what was left out.

## Install — copy-restore, never `dsh plugin add`

`dsh plugin add` duplicates `@deepseek-ai/dsh-*` packages and crashes the harness with

```
Cannot read properties of undefined (reading 'prepare')
```

Use the copy path instead. This is what we run:

```bash
git clone https://github.com/samorachumbi/dsh-x-publisher ~/projects/dsh-x-publisher
cp -a ~/projects/dsh-x-publisher ~/.dsh/profiles/web/node_modules/dsh-x-publisher
rm -rf ~/.dsh/profiles/web/node_modules/dsh-x-publisher/{.git,node_modules,tests}
```

Then add the entry to `~/.dsh/profiles/web/cordis.patch.yml`:

```yaml
- insert:
    - id: x-publisher
      name: 'dsh-x-publisher'
      config:
        # Optional. Every value has a working default.
        defaultProvider: kie
```

Restart the server and verify — **from inside the installed copy**, so the harness's own `dsh-tools` resolves:

```bash
node ~/.dsh/profiles/web/node_modules/dsh-x-publisher/scripts/verify-install.mjs
# plugin:  dsh-x-publisher
# inject:  tools
# tools:   7
# PASS: every expected tool registered through the real defineTool contract.
```

Run from the git checkout it exits **2** with instructions, because there is no harness there to resolve
`@deepseek-ai/dsh-tools` against — a MODULE_NOT_FOUND trace would read like a broken plugin rather than a check
in the wrong place.

Before you restart the real server, test-boot a scratch instance (a second `DSH_HOME`, a free port) and confirm
the log line `dsh web: http://127.0.0.1:<port>`. A registration error is fail-loud at boot — but only at boot, so a
scratch boot is what catches it before your working session does.

## Credentials

One mode-600 file, read inside the process, never in `argv`, never logged, never returned by a tool:

```bash
mkdir -p ~/.config/x && install -m 600 /dev/null ~/.config/x/publish.env
```

```ini
X_BEARER_TOKEN=...        # OAuth 2.0 USER token — not an app-only bearer token
X_REFRESH_TOKEN=...       # get this: user tokens expire in 2 hours
X_CLIENT_ID=...
X_CLIENT_SECRET=...       # optional, for confidential clients
```

Required scopes: `tweet.read tweet.write users.read media.write offline.access`. Full walkthrough, including the
PKCE flow and the Cloudflare-relay trick for the callback, is in [`docs/SETUP.md`](docs/SETUP.md).

The plugin refreshes the token itself: an authentication refusal triggers exactly one refresh-and-retry, and the rotated token is
written back to the same 600 file. Without that, an evening of work fails at the worst moment.

## Providers — bring your own vendor

`x_media_generate` never names a vendor. A provider is any object with a `generate({ prompt, style })` method:

```yaml
config:
  defaultProvider: mine
  providers:
    mine:
      generate: !!js (args) => ({ ok: true, args })   # any function, yours
```

| provider | state | key |
|---|---|---|
| `kie` | implemented — verifies the credential and reports the credit balance | `KIE_API_KEY` |
| `higgsfield` | **not** implemented — refuses with instructions rather than guess a URL | `HIGGSFIELD_API_KEY` |
| your own | config `providers.<name>` — wins over a builtin of the same name | your key |

Read [`docs/PROVIDERS.md`](docs/PROVIDERS.md) before writing an adapter. The rule there is the whole reason this
plugin exists: **verify the endpoint against current official docs, pilot one asset, record the limits — never
write an endpoint from memory.**

And the free path first: DOM screenshots plus ffmpeg animate a real capture at zero cost. A paid provider is for
what free animation genuinely cannot show.

## Deliberate limits

- `x_media_generate`'s `kie` adapter verifies the key and reports the balance. It does **not** claim to have
  generated an asset it did not make.
- `x_reply` refuses money, pricing, licensing and contract wording. That answer is a human's.
- Nothing is truncated. A post over 280 characters *as X counts them* (a URL counts 23) is refused with the real
  count, because a silently shortened post is a changed claim.
- No client-side UI and no web page: this plugin adds tools only.
- The audit file is append-only JSONL. Deleting it is on you; the plugin never rewrites history.

## Development

```bash
npm test        # 51 tests: the guards, continuity, engagement, the export shape, and the real defineTool contract
node scripts/verify-install.mjs   # run from an installed copy
```

The test that matters most is the one that reproduces a defect we shipped: the first money/contract guard was

```js
/\b(price|pricing|cost|…|usd|\$)\b/i
```

and `\b` cannot sit beside `$`, so `"it costs $79"` went straight through to the network while
`"what is the price?"` was blocked. A guard that only ever passes is decoration — so it is exported, tested
against that exact input, and the failure is written down.

## Licence

MIT. No warranty. Your credential, your account, your responsibility — which is why the approval gate is not
optional.

---

**Need a plugin built?** We build DSH plugins to order — this one came out of our own customer acquisition.
Open an issue here, or see [DSH Plugin Services](https://store.itikia.co.ke/plugin-services).
