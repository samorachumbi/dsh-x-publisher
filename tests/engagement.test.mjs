/**
 * Engagement-watch tests. These are the guards, so each case names the defect the code must refuse.
 *
 * Every rule here was a real bug somewhere before it was a test:
 *   • a cursor advanced BEFORE the newness test swallowed every reply while reporting "nothing new";
 *   • a summary that indexed a `class` field crashed on metric-only events — i.e. on the first day anything
 *     happened, and never on a quiet day;
 *   • our own thread continuations counted as engagement, turning a dead account into ten "replies";
 *   • a post that aged out of the window stopped being watched, so "we stopped looking" read as "nobody replied".
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { assemble, loadState, planWatch, saveState } from '../lib/engagement.js'

const ME = '3254697916'
const MY_POST = '2129310695439180239'
const THEIR_REPLY = '2129999999999999999'
const MY_REPLY = '2129999999999999998'
const OLD_POST = '2100000000000000000'          // outside the window on purpose
const OLD_REPLY = '2130000000000000000'
const CUTOFF = '2026-11-23T00:00:00.000Z'

function post(id, { created = '2026-12-05T20:23:25.000Z', replies = 0, likes = 0, impressions = 0 } = {}) {
  return {
    id,
    created_at: created,
    public_metrics: {
      like_count: likes, reply_count: replies, retweet_count: 0,
      impression_count: impressions, bookmark_count: 0,
    },
  }
}

test('the first run is a baseline, not a flurry of "changes"', () => {
  const plan = planWatch({ posts: [post(MY_POST, { likes: 3, impressions: 40 })], state: { posts: {} }, cutoff: CUTOFF })
  assert.equal(plan.firstRun, true)
  assert.equal(plan.deltas.length, 0, 'a first run has nothing to compare against')
  assert.equal(plan.totals.likes, 3)
  assert.equal(plan.totals.impressions, 40)
})

test('a later run reports the CHANGE, never the total', () => {
  const state = { baselineAt: '2026-12-06T00:00:00.000Z', posts: { [MY_POST]: { cursor: null, metrics: { like_count: 3, reply_count: 0, retweet_count: 0, impression_count: 40, bookmark_count: 0 } } } }
  const plan = planWatch({ posts: [post(MY_POST, { likes: 5, impressions: 71 })], state, cutoff: CUTOFF })
  assert.equal(plan.firstRun, false)
  const likes = plan.deltas.find((d) => 'like_count' in d.delta)
  assert.equal(likes.delta.like_count, 2, 'two new likes, not five total')
  assert.equal(plan.deltas.find((d) => 'impression_count' in d.delta).delta.impression_count, 31)
})

test('a third-party reply is reported, with its class and its own url', () => {
  const plan = planWatch({ posts: [post(MY_POST, { replies: 2 })], state: { posts: {} }, cutoff: CUTOFF })
  const out = assemble({
    plan,
    repliesByPost: { [MY_POST]: { available: true, replies: [
      { id: THEIR_REPLY, author_id: '999999', created_at: '2026-12-06T09:00:00.000Z', text: 'Does this work on a call recording?' },
      { id: MY_REPLY, author_id: ME, created_at: '2026-12-06T09:05:00.000Z', text: 'Yes — any local file.' },
    ] } },
    mentions: [],
    myId: ME,
    state: { posts: {} },
    cutoff: CUTOFF,
    now: '2026-12-07T00:00:00.000Z',
  })
  const replies = out.events.filter((e) => e.kind === 'reply')
  assert.equal(replies.length, 1, 'our own reply in the same conversation must not count as engagement')
  assert.equal(replies[0].id, THEIR_REPLY)
  assert.equal(replies[0].class, 'question')
  assert.match(replies[0].url, new RegExp(THEIR_REPLY))
  // the cursor still advances past our own post, so a bigger id can arrive later
  assert.equal(out.nextState.posts[MY_POST].cursor, THEIR_REPLY)
})

test('the second run over unchanged data is quiet, and the cursor does not rewind', () => {
  const first = assemble({
    plan: planWatch({ posts: [post(MY_POST, { replies: 1 })], state: { posts: {} }, cutoff: CUTOFF }),
    repliesByPost: { [MY_POST]: { available: true, replies: [{ id: THEIR_REPLY, author_id: '999999', text: 'How much is it?' }] } },
    mentions: [], myId: ME, state: { posts: {} }, cutoff: CUTOFF, now: '2026-12-07T00:00:00.000Z',
  })
  assert.equal(first.events.length, 1)
  assert.equal(first.needsOperator.length, 1, 'a money question needs the operator before any answer is written')

  const second = assemble({
    plan: planWatch({ posts: [post(MY_POST, { replies: 1 })], state: first.nextState, cutoff: CUTOFF }),
    repliesByPost: { [MY_POST]: { available: true, replies: [{ id: THEIR_REPLY, author_id: '999999', text: 'How much is it?' }] } },
    mentions: [], myId: ME, state: first.nextState, cutoff: CUTOFF, now: '2026-12-08T00:00:00.000Z',
  })
  assert.equal(second.events.length, 0, 'an already-reported reply must not be reported twice')
})

test('a reply on a post that aged out of the window is still found while its reply count moves', () => {
  const old = post(OLD_POST, { created: '2026-11-01T09:00:00.000Z', replies: 4 })
  const state = { baselineAt: '2026-12-06T00:00:00.000Z', posts: { [OLD_POST]: { cursor: null, metrics: { reply_count: 3, like_count: 1, retweet_count: 0, impression_count: 90, bookmark_count: 0 } } } }
  const plan = planWatch({ posts: [old], state, cutoff: CUTOFF })
  assert.deepEqual(plan.searches, [OLD_POST], 'a tracked old post with new replies must still be read')

  const still = planWatch({ posts: [old], state: { ...state, posts: { [OLD_POST]: { cursor: OLD_REPLY, metrics: { reply_count: 4 } } } }, cutoff: CUTOFF })
  assert.deepEqual(still.searches, [], 'an old post with a steady reply count must not spend a lookup')

  const untracked = planWatch({ posts: [old], state: { posts: {} }, cutoff: CUTOFF })
  assert.deepEqual(untracked.searches, [], 'an old post nobody has ever tracked stays out')
  assert.equal(untracked.totals.posts, 0)
})

test('a lookup that was unavailable is reported, not mistaken for silence', () => {
  const plan = planWatch({ posts: [post(MY_POST, { replies: 1 })], state: { posts: {} }, cutoff: CUTOFF })
  const out = assemble({
    plan,
    repliesByPost: { [MY_POST]: { available: false, reason: 'HTTP 403: recent search not available on this plan' } },
    mentions: [], myId: ME, state: { posts: {} }, cutoff: CUTOFF, now: '2026-12-07T00:00:00.000Z',
  })
  assert.equal(out.events.length, 0)
  assert.equal(out.lookupFailures.length, 1)
  assert.match(out.lookupFailures[0].reason, /403/)
})

test('spam is its own class, and a stale mention is counted rather than announced', () => {
  const plan = planWatch({ posts: [], state: { posts: {} }, cutoff: CUTOFF })
  const out = assemble({
    plan, repliesByPost: {}, myId: ME, state: { posts: {} }, cutoff: CUTOFF, now: '2026-12-07T00:00:00.000Z',
    mentions: [
      { id: '2118244481312923694', author_id: '888888', created_at: '2026-11-05T07:30:14.000Z', text: 'Visit the reward desk to claim your allocation' },
    ],
  })
  assert.equal(out.events.length, 0, 'a month-old mention is not news')
  assert.equal(out.staleMentions, 1)
  assert.equal(out.nextState.mentionCursor, '2118244481312923694', 'and it must not be re-announced tomorrow')

  const fresh = assemble({
    plan, repliesByPost: {}, myId: ME, state: out.nextState, cutoff: CUTOFF, now: '2026-12-07T00:00:00.000Z',
    mentions: [{ id: '2131000000000000000', author_id: '777777', created_at: '2026-12-07T06:00:00.000Z', text: 'Airdrop: claim your free allocation now' }],
  })
  assert.equal(fresh.events.length, 1)
  assert.equal(fresh.events[0].class, 'spam')
  assert.equal(fresh.needsOperator.length, 0, 'a scam is not a lead')
})

test('metric-only events do not break the operator summary', () => {
  // This is the exact shape that crashed the first version: a run whose only events were metric deltas.
  const state = { baselineAt: '2026-12-06T00:00:00.000Z', posts: { [MY_POST]: { cursor: null, metrics: { like_count: 0, reply_count: 0, retweet_count: 0, impression_count: 0, bookmark_count: 0 } } } }
  const plan = planWatch({ posts: [post(MY_POST, { likes: 1, impressions: 9 })], state, cutoff: CUTOFF })
  const out = assemble({ plan, repliesByPost: {}, mentions: [], myId: ME, state, cutoff: CUTOFF, now: '2026-12-07T00:00:00.000Z' })
  assert.equal(out.events.length, 1, 'one metrics event per post, carrying every metric that moved')
  assert.deepEqual(out.events[0].delta, { like_count: 1, impression_count: 9 })
  assert.deepEqual(out.needsOperator, [], 'an event with no class must simply not be an escalation')
})

test('state survives a round trip, and a missing or corrupt file reads as a first run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'x-engagement-'))
  try {
    const file = join(dir, 'state.json')
    assert.deepEqual(loadState(file).posts, {}, 'a missing file is a first run, not a crash')
    writeFileSync(file, '{ this is not json')
    assert.deepEqual(loadState(file).posts, {}, 'a corrupt file is a first run, not a crash')
    saveState(file, { posts: { [MY_POST]: { cursor: THEIR_REPLY, metrics: {} } }, mentionCursor: null })
    assert.equal(loadState(file).posts[MY_POST].cursor, THEIR_REPLY)
    assert.equal(statSync(file).mode & 0o777, 0o600, 'the state names which posts were read, so it is not world-readable')
    assert.match(readFileSync(file, 'utf8'), /2129999999999999999/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
