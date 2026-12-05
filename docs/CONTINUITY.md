# Continuity — every post about a project points back at that project

A timeline is not a conversation. If you post about four projects over three weeks, post 4 of a project lands in a feed
where post 3 was days ago and post 9 belongs to something else. A reader who arrives at post 4 has no idea what "it"
refers to, and you end up re-explaining the context in every post — spending a 280-character budget on repetition.

This plugin carries a **project chain** so that never happens again: each post about a project either **replies to that
project's previous post** (so X renders one thread a newcomer can walk back along) or **carries a one-line reference**
to it, and the plugin remembers the chain for you.

## The two mechanisms

| mechanism | what it looks like | when to use it |
|---|---|---|
| **reply chain** (`continueFrom: "reply"`) | the new post replies to the project's previous post; X shows "Show this thread" | the default. A demo, a measurement, a follow-up note |
| **context line** (`continueFrom: "context-line"`) | the post starts its own thread with `Earlier on this project: <url>` prepended | a launch or an announcement that must stand alone, where a reply would bury it |

`continueFrom: "none"` records the post without linking it — use it for the very first post of a project, which becomes
the head of the chain.

## Use it

```js
// 1. Before writing anything, ask what already exists:
x_projects()
// → { projects: [ { project: 'dsh-media-reader', posts: 3,
//                  newest: 'https://x.com/i/web/status/2129310741014388801', newestSubject: '…' } ] }

// 2. Then publish against the project. The plugin finds the previous post for you:
x_publish({
  project: 'dsh-media-reader',
  text: '…',
  mediaPath: '/abs/path/card.png',
  altText: 'a labelled evidence pack: MEASURED, INFERRED and UNVERIFIED rows',
  confirm: true,          // the operator approval, unchanged
})
// → { id, url, project: 'dsh-media-reader',
//     chainedTo: '2129310741014388801', mode: 'reply' }
```

A thread is recorded as one chain entry pointing at its **last** post, so the next post continues from the end of the
thread rather than from its opening — otherwise a later post would branch off post 1 and orphan posts 2…N.

## What the ledger is, and where it lives

`~/.dsh/x-publisher-chains.json` — plain JSON, project → its posts, schema-tagged, safe to read and hand-edit:

```json
{
  "schema": "dsh-x-publisher/chains@1",
  "projects": {
    "dsh-media-reader": {
      "posts": [
        { "id": "2129310695439180239", "url": "https://x.com/i/web/status/2129310695439180239", "at": "2026-12-05T20:23:25.000Z" },
        { "id": "2129310741014388801", "at": "2026-12-05T20:23:41.000Z", "replyTo": "2129310720663728214" }
      ]
    }
  }
}
```

Three rules it follows, each of which is a test in `tests/chain.test.mjs`:

1. **Newest is decided by id order, not insert order.** X ids are snowflakes — decimal and increasing — so a record
   written late for an old post cannot move the chain backwards.
2. **A retried publish cannot fork the chain.** The same id is stored once.
3. **A broken ledger never blocks a publish.** Corrupt or missing reads as empty; the post still goes out, and the next
   one simply starts a new chain.

## Why this is a plugin feature and not a habit

A habit depends on the author remembering, on every platform, forever. The chain is state: the tool answers "what did I
last say about this project" from a file instead of from memory, and it spends the 23 characters a URL costs only when
you ask it to.

## Alt text travels with the media

`x_publish` takes `altText` alongside `mediaPath`, applied before finalize (afterwards it is too late and X answers a
400 that reads like the media failed). A post whose picture half the audience cannot use is a post that reached half
the audience — the plugin records `media-without-alt` in its audit when you skip it, rather than staying silent.
