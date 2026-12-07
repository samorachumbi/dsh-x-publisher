# Engagement watch — `x_engagement`

Why it exists, what it guarantees, and the five defects that shaped it.

## The gap it closes

`x_mentions` returns posts that **mention** the account. That misses the case that matters most on a small account:

> Someone replies to your post without @-mentioning you.

No mention is created, so nothing in the plugin could see it. The same is true of a like arriving three days later, a
quiet view-count move, or a question typed under a thread you published last week. Publishing without this is
publishing into a room you never look at.

## What it returns

```
ok, account, watched, firstRun, totals {posts, likes, replies, reposts, impressions},
conversationSearch, staleMentions, events[], needsOperator[], lookupFailures[], stateFile
```

Each `events[]` entry is one of:

| kind | shape |
|---|---|
| `reply` | `{kind, post, id, url, at, author, text, class}` |
| `mention` | `{kind, id, url, at, author, text, class}` |
| `metrics` | `{kind, post, url, delta:{like_count…}, totals}` — **changes**, never totals |

`class` is one of `money · legal · defect · interested · objection · question · comment · spam`, decided by
`classifyReply` in `lib/pure.js`. `money` delegates to `touchesMoney`, so this tool and `x_reply`'s refusal can never
disagree about whether a text is commercial.

## Guarantees

1. **Read-only.** No `confirm` flag, no write path. `needsOperator` names what a human must answer; `x_reply` refuses
   money/legal/contract wording regardless.
2. **Your own posts are never engagement.** Filtered by author id, not by text. Threads reply to themselves; without
   this, a dead account reports ten replies per thread.
3. **Cursors never rewind.** Every id comparison goes through `newerId` (length, then lexicographic — the snowflake
   order, without losing precision above 2^53).
4. **Order of operations.** `wasNew` is computed *before* the cursor advances. Moving the cursor first and then asking
   whether the event beats it is how a monitor silently swallows everything while reporting "nothing new".
5. **Ages are handled in both directions.** Posts inside the window are watched every call; a post that aged out is
   still looked at while its reply count moved.
6. **Unread is not quiet.** A failed lookup lands in `lookupFailures` with its reason, and `conversationSearch`
   reports `unavailable` when recent search is not on your plan.
7. **The first call is a baseline** and says `firstRun: true`, so "no events" cannot be mistaken for a working
   monitor on the day it is not one.

## The five defects behind those rules

| defect | what it did |
|---|---|
| cursor advanced before the newness test | reported "nothing new" forever, including the day a buyer replied |
| `$`/`€` inside `\b(...)\b` in the Python engine | every "$20 for it?" classified as a plain question, not a money escalation |
| `how much` missing from `touchesMoney` here | `x_reply` would have answered "How much is it?" — a price question — unasked |
| summary indexed `class` on metric-only events | `KeyError` on the first run that had *any* news, on a path no quiet run exercises |
| `writeFileSync({mode: 0o600})` on an existing file | mode applies only on creation, so the state file stayed world-readable while the code claimed otherwise |

Each is now a test in `tests/engagement.test.mjs` or `tests/pure.test.mjs`.

## Scheduled use

It is cheap enough to run on a schedule, and that is the point — a reply that arrives while nobody is looking is the
normal case:

```bash
# cron / launchd / a session-start hook
dsh --profile web --dump-config   # sanity: x_engagement is registered
```

Call `x_engagement()` once per session start, read `needsOperator` first, and only then decide what to answer. The
tool is idempotent: a second call in the same minute reports nothing new.

## What it does not do

- No impressions history or time series — only the change since the last call.
- No DM reading, no follower analysis, no competitor watching. Those need scopes this plugin does not ask for.
- No auto-reply. That is a `confirm: true` decision by a human, every time.
