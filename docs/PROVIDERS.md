# Providers — how to plug your own media vendor in, and the one rule

`x_media_generate` does not know any vendor's name. It asks the provider you configure. That is the whole design,
and it exists because of what happened to us.

## The rule this file exists for

We wrote an adapter for a video vendor from memory. The endpoint looked right, the key was valid, and the plugin
returned a `404` that we then blamed on the vendor for an hour. The vendor was fine.

**Never write an endpoint from memory.** Adding a provider means:

1. Open the vendor's **current official docs**. Not a blog post, not a wrapper library's source, not an LLM's
   memory of the API in 2024.
2. Record in this file: the endpoint, the auth header shape, the request body, the response shape, the concurrency
   or credit limits, and the date you checked it.
3. Pilot **one** asset end to end with a hard cap on spend.
4. Record what you actually spent, not what the pricing page said it would cost. (Ours charged 12 credits against a
   stated cap of 5, which is why every generation call takes an explicit `--max-credits`.)

A provider that is not implemented should **refuse**. `higgsfield` in this plugin is a worked example of the
refusal: it names the missing adapter, says what implementing it requires, and points at the config escape hatch.
An invented endpoint is worse than a missing one, because a missing one does not look like progress.

## The interface

One method. Everything else is yours:

```ts
generate(args: { prompt: string, style?: string, signal?: AbortSignal }): Promise<object>
```

Return any JSON-serialisable object. Two fields are worth honouring:

- `generated: boolean` — did this call actually produce an asset? `false` with a reason is honest; a fake `true` is
  how a plugin claims work it did not do.
- `creditsRemaining` (or your vendor's equivalent) — a spend call that reports the balance saves the next surprise.

## Three ways to add a provider

### 1. Config function (no fork, no publish)

```yaml
- insert:
    - id: x-publisher
      name: 'dsh-x-publisher'
      config:
        defaultProvider: myvendor
        providers:
          myvendor:
            generate: !!js |
              async ({ prompt, style }) => {
                const key = process.env.MYVENDOR_API_KEY
                if (!key) throw new Error('myvendor: no MYVENDOR_API_KEY')
                const res = await fetch('https://api.myvendor.example/v1/generate', {
                  method: 'POST',
                  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
                  body: JSON.stringify({ prompt, style })
                })
                if (!res.ok) throw new Error(`myvendor HTTP ${res.status}`)
                return await res.json()
              }
```

A config entry **wins over a builtin of the same name**, so a deployment can replace `kie` without forking.

### 2. A file in this repo

Add `lib/providers/<name>.js` exporting the same shape, and register it in `lib/providers.js`. Add a test that
proves it refuses without a key — a provider that silently succeeds is a provider that will lie in production.

### 3. A separate plugin

Export your provider on the cordis context and let a deployment wire it. Overkill for one vendor; right when three
plugins share a media backend.

## Free before paid

Do not reach for a paid provider first. The order we use, and why:

| path | cost | shows |
|---|---|---|
| DOM screenshot of the real UI (Chrome DevTools Protocol) | 0 | the actual product, actual text, no illustration licence |
| ffmpeg `zoompan` + crossfades over those screenshots | 0 | motion and sequence, 1080×1920, under 20 s |
| CSS/DOM animation recorded as frames | 0 | a workflow that screenshots cannot express |
| generative video / music | credits | only what the three above genuinely cannot show |

A generated asset must be labelled as generated. A real capture must be labelled as real. Mixing them without
saying so is the failure mode this whole repo is trying not to repeat.

## Verified providers

| id | state | checked | notes |
|---|---|---|---|
| `kie` | implemented (credential + balance only) | 2026-12-03 | `KIE_API_KEY`; balance read from `GET /api/v1/chat/credit`; generation through a budget-gated CLI |
| `higgsfield` | **refusal by design** | — | no adapter; see the rule above |

Nothing else is claimed. If you add one, add a row and a date.
