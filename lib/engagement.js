/**
 * Engagement on OUR OWN posts: did anyone reply, ask, like or quote the thing we published?
 *
 * `x_mentions` answers a narrower question — did anyone @ us — which is not the same thing. A reply sitting under a
 * post of ours needs no @, and on a quiet account it is the only signal that arrives at all. A launch can produce
 * zero mentions and still produce a question; before this module nothing in the plugin could see it.
 *
 * Split deliberately:
 *   • `planWatch` and `assemble` are PURE — plain data in, plain data out. Every rule that decides what counts as
 *     news is testable offline, which matters because on an account nobody has ever replied to, the healthy path
 *     and the broken path produce identical output.
 *   • `collectEngagement` is the only part that touches the network.
 *
 * The rules, each of which was a defect somewhere first:
 *   • never count our own posts as engagement — every thread replies to itself;
 *   • advance a cursor only for ids that are actually newer, using `newerId`;
 *   • report metric CHANGES, never totals dressed as news;
 *   • keep watching a post that has aged out of the window while its reply count is still moving, because "we
 *     stopped looking" must not read as "nobody replied";
 *   • say so when a lookup was unavailable: an unread conversation is not a quiet one.
 *
 * @module dsh-x-publisher/engagement
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { NEEDS_OPERATOR, classifyReply, newerId } from './pure.js'
import { conversationReplies, myTimeline } from './x-api.js'

const METRICS = ['like_count', 'reply_count', 'retweet_count', 'impression_count', 'bookmark_count']

/** Read the state file, or start a fresh one. A corrupt file is not a reason to stop watching. */
export function loadState(file) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') throw new Error('not an object')
    return { posts: {}, mentionCursor: null, ...raw, ...(raw.posts ? {} : { posts: {} }) }
  } catch {
    return { posts: {}, mentionCursor: null }
  }
}

export function saveState(file, state) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
    // `mode` above applies only when the file is CREATED. An existing 0644 file would stay world-readable while the
    // code claimed 0600, and this file names which of our posts were read.
    chmodSync(file, 0o600)
  } catch {
    // A read-only home must not turn a monitor into a crash: the report is still worth printing.
  }
}

function statusUrl(id) {
  return `https://x.com/i/web/status/${id}`
}

/**
 * Decide what to watch, and what changed since last time.
 *
 * @param {object} input
 * @param {Array} input.posts            our timeline, newest first, each with id/created_at/public_metrics
 * @param {object} input.state           previous state ({ posts: { id: { cursor, metrics } } })
 * @param {string} input.cutoff          ISO instant; posts newer than this are "in the window"
 * @param {number} [input.maxPosts]      newest posts watched per call
 * @param {number} [input.maxSearches]   conversations looked up per call, so one call cannot exhaust a rate limit
 * @param {boolean} [input.refresh]      ignore cursors and report everything in the window
 */
export function planWatch({ posts = [], state = { posts: {} }, cutoff, maxPosts = 12, maxSearches = 8, refresh = false }) {
  const recent = []
  const aged = []
  for (const post of posts) {
    const created = String(post?.created_at ?? '')
    if (!created) continue
    if (!cutoff || created >= cutoff) recent.push(post)
    else if (state.posts && state.posts[String(post.id)]) aged.push(post)
  }
  recent.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
  aged.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))

  const watched = [...recent.slice(0, maxPosts), ...aged.slice(0, maxPosts)]
  const recentIds = new Set(recent.slice(0, maxPosts).map((p) => String(p.id)))

  const firstRun = !state.baselineAt
  const deltas = []
  const searches = []
  const totals = { posts: watched.length, likes: 0, replies: 0, reposts: 0, impressions: 0 }

  for (const post of watched) {
    const id = String(post.id)
    const metrics = post.public_metrics ?? {}
    totals.likes += Number(metrics.like_count ?? 0)
    totals.replies += Number(metrics.reply_count ?? 0)
    totals.reposts += Number(metrics.retweet_count ?? 0)
    totals.impressions += Number(metrics.impression_count ?? 0)

    const previous = state.posts?.[id]?.metrics ?? {}
    const delta = {}
    for (const key of METRICS) {
      const now = metrics[key]
      const was = previous[key]
      if (Number.isInteger(now) && Number.isInteger(was) && now !== was) delta[key] = now - was
    }
    if (Object.keys(delta).length && !firstRun) {
      deltas.push({ kind: 'metrics', post: id, url: statusUrl(id), delta, totals: { ...metrics } })
    }

    const replyTotal = Number(metrics.reply_count ?? 0)
    if (replyTotal <= 0) continue
    if (!recentIds.has(id) && !(replyTotal > Number(previous.reply_count ?? 0))) continue
    if (searches.length >= maxSearches) continue
    searches.push(id)
  }

  return { watched, deltas, searches, totals, firstRun, refresh: Boolean(refresh) }
}

/**
 * Turn what the API returned into events, and into the next state.
 *
 * @param {object} input
 * @param {object} input.plan             the result of planWatch
 * @param {object} input.repliesByPost    { postId: { available, reason?, replies: [...] } }
 * @param {Array}  input.mentions         recent mentions of the account
 * @param {string} input.myId             our own user id, so our own posts are excluded by AUTHOR not by text
 * @param {object} input.state            previous state; returned as `nextState`
 * @param {string} [input.cutoff]         ISO instant; older mentions are counted, not announced
 * @param {string} [input.now]            ISO instant recorded as the run time
 */
export function assemble({ plan, repliesByPost = {}, mentions = [], myId, state = { posts: {} }, cutoff, now }) {
  const nextPosts = { ...(state.posts ?? {}) }
  const events = [...(plan.deltas ?? [])]
  const lookupFailures = []

  for (const post of plan.watched ?? []) {
    const id = String(post.id)
    const metrics = post.public_metrics ?? {}
    const record = { ...(nextPosts[id] ?? { cursor: null, metrics: {} }) }
    record.metrics = Object.fromEntries(METRICS.map((key) => [key, metrics[key] ?? null]))

    const found = repliesByPost[id]
    if (found && found.available === false) {
      lookupFailures.push({ post: id, url: statusUrl(id), reason: found.reason ?? 'unavailable' })
    }
    for (const reply of found?.replies ?? []) {
      const replyId = String(reply.id)
      const fromUs = String(reply.author_id ?? '') === String(myId ?? '')
      // Decide "new" ONCE, before the cursor moves: advancing first and then asking whether it beats the cursor is
      // how a monitor silently swallows every reply while reporting "nothing new".
      const wasNew = newerId(replyId, record.cursor)
      if (wasNew) record.cursor = replyId          // advance on our own posts too: a bigger id may still arrive
      if (fromUs) continue
      if (!plan.refresh && !wasNew) continue
      events.push({
        kind: 'reply', post: id, id: replyId, url: statusUrl(replyId),
        at: reply.created_at ?? null, author: String(reply.author_id ?? ''),
        text: reply.text ?? '', class: classifyReply(reply.text ?? ''),
      })
    }
    nextPosts[id] = record
  }

  let mentionCursor = state.mentionCursor ?? null
  let staleMentions = 0
  for (const mention of mentions) {
    const mentionId = String(mention.id ?? '')
    if (!mentionId) continue
    if (String(mention.author_id ?? '') === String(myId ?? '')) continue
    // The endpoint returns the newest mentions whatever their age. Announcing a month-old one as news is a lie the
    // reader cannot see, so count it instead.
    if (cutoff && String(mention.created_at ?? '') && String(mention.created_at) < cutoff) {
      staleMentions += 1
      if (newerId(mentionId, mentionCursor)) mentionCursor = mentionId
      continue
    }
    const wasNew = newerId(mentionId, mentionCursor)
    if (wasNew) mentionCursor = mentionId
    if (!plan.refresh && !wasNew) continue
    events.push({
      kind: 'mention', id: mentionId, url: statusUrl(mentionId), at: mention.created_at ?? null,
      author: String(mention.author_id ?? ''), text: mention.text ?? '', class: classifyReply(mention.text ?? ''),
    })
  }

  const needsOperator = events
    .filter((event) => NEEDS_OPERATOR.includes(event.class))
    .map((event) => ({ id: event.id ?? event.post, url: event.url, class: event.class }))

  return {
    events,
    lookupFailures,
    needsOperator,
    staleMentions,
    nextState: {
      ...state,
      posts: nextPosts,
      mentionCursor,
      baselineAt: state.baselineAt ?? now ?? new Date().toISOString(),
      lastRunAt: now ?? new Date().toISOString(),
    },
  }
}

/**
 * The network half: read our timeline, the conversations under the posts worth checking, and our mentions, then
 * hand it all to the pure functions above.
 */
export async function collectEngagement(settings, { days = 14, refresh = false, maxPosts = 12, maxSearches = 8, signal } = {}) {
  const { account, posts } = await myTimeline(settings, { max: 50, signal })
  const myId = String(account?.id ?? '')
  if (!myId) throw new Error('could not resolve the authenticated account id')
  const cutoff = new Date(Date.now() - Math.max(1, Number(days) || 14) * 86400_000).toISOString()

  const state = loadState(settings.engagementFile)
  const plan = planWatch({ posts, state, cutoff, maxPosts, maxSearches, refresh })

  const repliesByPost = {}
  let searchAvailable = true
  let searchReason = null
  for (const postId of plan.searches) {
    const found = await conversationReplies(settings, { postId, myId, signal })
    repliesByPost[postId] = found
    if (found.available === false && searchAvailable) {
      searchAvailable = false
      searchReason = found.reason ?? 'unavailable'
    }
  }

  const mentions = await recentMentions(settings, 20, signal)

  const result = assemble({ plan, repliesByPost, mentions, myId, state, cutoff })
  saveState(settings.engagementFile, result.nextState)

  return {
    account: account?.username ?? null,
    days: Number(days) || 14,
    watched: plan.totals.posts,
    firstRun: plan.firstRun,
    totals: plan.totals,
    conversationSearch: searchAvailable ? 'available' : `unavailable — ${searchReason}`,
    staleMentions: result.staleMentions,
    events: result.events,
    needsOperator: result.needsOperator,
    lookupFailures: result.lookupFailures,
    stateFile: settings.engagementFile,
  }
}

/** Mentions, imported lazily so this module stays importable in a test without the network. */
async function recentMentions(settings, limit, signal) {
  const { mentions } = await import('./x-api.js')
  const out = await mentions(settings, limit)
  return out?.mentions ?? []
}

/** Exported for the tests: a state file that has never been written must read as "first run", not as an error. */
export function stateExists(file) {
  return existsSync(file)
}
