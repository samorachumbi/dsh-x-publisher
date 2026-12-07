# Setup — getting a credential that can actually post

Everything here is the path we walked on 2026-12-02/03, including the two failures that cost the most time.
X's own documentation is not wrong; it is just spread across four pages and none of them mentions the traps.

## What kind of token you need

| token | can post? | use |
|---|---|---|
| App-only bearer (`/2/oauth2/token`, `grant_type=client_credentials`) | **no** — reads only | reading public data |
| OAuth 2.0 **user** token (authorization code + PKCE) | **yes** | this plugin |
| OAuth 1.0a user token (4 keys) | yes, legacy | an older app you already have |

The plugin wants the **OAuth 2.0 user access token** in `X_BEARER_TOKEN` (the header is `Authorization: Bearer …`).
An app-only token in that slot produces `403 Forbidden — You are not permitted to perform this action`, which
reads like a permissions problem and is actually a token-kind problem.

## Scopes

Request all of these in one authorisation; re-consenting later is a second walkthrough:

```
tweet.read tweet.write users.read media.write offline.access
```

- `offline.access` is what gives you a **refresh token**, and you want it: user access tokens expire in **2 hours**.
- `media.write` is required for video, even though uploading media does not look like writing a tweet.

## The two traps

### 1. The redirect URI must be registered and match byte for byte

`http://localhost:PORT/callback` and `http://127.0.0.1:PORT/callback` are different URIs. So is a trailing slash.
A mismatch answers `unauthorized_client` at the token exchange — after the user has already approved, which makes it
look like the approval failed.

If your listener is not on the same machine as the browser (ours was: harness on a headless box, browser in
another room), do not fight it — register a URL you control and let it hold the code:

```
https://<your-worker>/oauth/callback   →  stores ?code=…&state=… in KV
https://<your-worker>/oauth/poll?state=…  →  the CLI collects it
```

That is what `CS_Aquisition/worker/outreach` does, and it turned an impossible step into one `curl`.

### 2. Cloudflare rejects Python's default User-Agent

If you are posting through a Worker or a Python client you may meet:

```
HTTP 403  error code: 1010
```

That is a Cloudflare security rule blocking the client, not X. Send an explicit `User-Agent` on every request:

```python
headers = {'User-Agent': 'your-client/1.0'}
```

We lost an hour to that in the browser-less case and none in the browser case, because a browser always sends one.

## Verify before you post

```bash
node -e 'import("./lib/index.js").then(async m => {
  const t = m.buildTools(m.normalizeConfig({}))
  console.log(await t.find(x => x.name === "x_publisher_status").execute({}))
  console.log(await t.find(x => x.name === "x_whoami").execute({}))
})'
```

`x_whoami` answering with the wrong handle is the cheapest possible catch. Both calls are reads.

## Media

`x_publish` with `mediaPath` uses the **chunked** upload path:

```
POST /2/media/upload/initialize   { media_type, total_bytes, media_category }
POST /2/media/upload/:id/append   multipart, segment_index, ≤ 4 MB per segment
POST /2/media/upload/:id/finalize
      → processing_info.state  ("pending" | "in_progress" | "failed" | "succeeded")
```

- A single `POST /2/media/upload` is **images only**, ≤ 5 MB. Video needs the chunked path, which is why a
  "media upload failed" error usually means "you used the image endpoint".
- `media_category` matters: `tweet_video` for video, `tweet_image` for images.
- Never set `Content-Type` on the multipart append — let `fetch` write the boundary. A hand-written
  `multipart/form-data` header without `boundary=` returns `400`.
- Video processing is asynchronous; a post made immediately after `finalize` can carry an unfinished asset. This
  plugin reports `processing` alongside the id so you can see which happened.

## Troubleshooting

| symptom | cause | fix |
|---|---|---|
| `403 You are not permitted to perform this action` | app-only token | use a user token with `tweet.write` |
| `401 Unauthorized` **or** `403 Unsupported Authentication` after ~2 h | access token expired (`403 ... Application-Only` is what X answers for a token it cannot accept as a user token) | keep `X_REFRESH_TOKEN` + `X_CLIENT_ID`; the plugin refreshes on either and retries once |
| `unauthorized_client` at token exchange | redirect URI mismatch | match the registered URI byte for byte |
| `403 error code: 1010` | Cloudflare blocking the client UA | send a real `User-Agent` |
| `400` on media append | hand-set multipart `Content-Type` | omit it |
| `429 Too Many Requests` | rate limit (posts: 300/3 h per user at the time of writing) | back off; the audit log shows what was sent |
| `453` / "authenticating with OAuth 2.0" notices | an app moved to a paid tier | check the developer portal for that project's tier |

## After it works

Read your own first post **logged out**. The API says a post exists; only the timeline says what a stranger sees.
