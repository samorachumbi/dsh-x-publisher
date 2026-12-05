---
name: x-post-continuity
description: "Use whenever writing or publishing a post about a project that has been posted about before — in any project, on any account. It forces the post to point back at that project's previous post, so a reader who arrives mid-story has a thread to walk along instead of a stranger's one-off, and so the author stops re-explaining the same context in every post. Also use before posting a launch, a demo, a measurement or a follow-up, and whenever a timeline carries more than one project."
---

# Post continuity — a new post continues its project, or it confuses somebody

**The rule:** a post about a project either **replies to that project's previous post**, or **carries a one-line
reference to it**. There is no third option where the post stands alone by accident.

A reader who meets post 4 of a project has not read posts 1–3. Without a link they cannot tell what "it" refers to, and
they will not go looking. With one, the whole project is one tap away — and the author stops spending a 280-character
budget re-explaining what the last post already said.

## Before writing: ask what already exists

With `dsh-x-publisher` installed:

```
x_projects()
```

It returns every project the plugin has posted about, each project's **newest post**, and how many posts the chain
holds. If the project is not there, this is the head of a new chain. If it is, the newest post is what the new post
continues from — read it, because repeating it is wasted characters and contradicting it is worse.

Without the plugin (another account, another platform, a client's tool): scroll the account's timeline first, find the
last post about the same subject, copy its URL, and reply to it — the same rule, done by hand. If the platform has no
reply primitive, prepend one line: `Earlier on this project: <url>`.

## Publish: two shapes, pick by intent

| intent | shape | how |
|---|---|---|
| the default — demo, measurement, follow-up, "here is what happened next" | **reply chain** | `x_publish({ project, text, ..., confirm: true })` — `continueFrom` defaults to `reply` when the project has history |
| a launch or announcement that must not be buried in a thread | **context line** | `continueFrom: "context-line"` — prepends `Earlier on this project: <url>` |
| the first post ever about this project | **head of the chain** | `continueFrom: "none"`, then it is recorded as the chain's head |

A multi-post thread is recorded as **one** chain entry pointing at its **last** post, so the next post continues from the
end of the thread rather than orphaning everything after post 1.

## The four things that go wrong

1. **Chaining to the wrong post.** Two projects share a topic; the chain must be keyed on the project, not the theme. One
   chain per project, always.
2. **Chaining to an old post inside a thread.** Continue from the thread's last post. A reply to post 1 of a 7-post
   thread starts a branch nobody will read.
3. **Repeating the previous post.** The link is the context. Use the freed characters for the new fact, not a re-run of
   the old one.
4. **A context line that eats the budget.** It costs 23 characters in X's counting, before the body. Write the body
   first, then measure with the line in it — `x_publish` refuses rather than truncating, and it is right to.

## Label the picture too

`x_publish` takes `altText` with `mediaPath`, applied before finalize. A post whose image half the audience cannot read
is a post that reached half the audience. The plugin writes `media-without-alt` to its audit when it is skipped, so the
omission is on the record rather than invisible.

## Why this exists

The trigger was real: on 2026-12-05 a demo post was drafted with no reference to the comparison thread that produced it.
A stranger reading it had no idea what the pack was, what it measured, or why it existed — the post was the last line of
a conversation nobody could see. The fix was a three-post thread: problem → what it looks like → the measurements behind
it → where the artefact lives. That shape, generalised, is this convention.

Full implementation and the ledger format: `docs/CONTINUITY.md` in `dsh-x-publisher`.
