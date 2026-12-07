/**
 * Pure helpers — no network, no harness imports, no writes. Each one exists because a first version of it
 * was wrong in a way that mattered:
 *
 *   countedLength  — X charges any URL 23 characters, so a post that looks 260 characters can be refused.
 *   touchesMoney   — the money/contract tripwire. The first version wrapped `\$` inside `\b…\b`, which can
 *                    never match (two non-word characters make no word boundary), so "it costs $79" got
 *                    straight through to the network. It is exported so the test can hold that defect.
 *   splitThread    — a thread is authored with `**1/N**` markers, not an array.
 *   readEnvFile    — credentials live in a mode-600 file and are read INSIDE this process, never from argv.
 *
 * @module dsh-x-publisher/pure
 */

import { existsSync, readFileSync } from 'node:fs'

/** Read KEY=VALUE lines (bare or `export `-prefixed) from a credentials file. */
export function readEnvFile(path) {
  if (!path || !existsSync(path)) return {}
  let raw
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    // An unreadable credentials file is an absent credential, not a crash on the way to one.
    return {}
  }
  const out = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const body = trimmed.startsWith('export ') ? trimmed.slice(7) : trimmed
    const eq = body.indexOf('=')
    if (eq < 1) continue
    out[body.slice(0, eq).trim()] = body.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
  }
  return out
}

/** X counts any URL as 23 characters. Used to refuse a post that would be rejected mid-thread. */
export function countedLength(text) {
  return String(text ?? '').replace(/https?:\/\/\S+/g, 'x'.repeat(23)).length
}

/**
 * Money, pricing, licensing or contract wording. A reply that could commit the seller to a number is a
 * human's answer, never an agent's — so `x_reply` refuses instead of guessing.
 */
export function touchesMoney(text) {
  const s = String(text ?? '')
  return (
    // "how much" is the single most common way a buyer asks for a price, and it was missing here while the
    // Python campaign engine already had it — so this plugin would have answered a price question unasked.
    /(?:^|[^\w])(?:price|pricing|cost|costs|how much|charge|fee|fees|discount|refund|invoice|quote|retainer|contract|sla|licen[cs]e|subscription|budget|per seat)(?=$|[^\w])/i.test(s)
    || /[$€£¥]/.test(s)
    || /(?:^|[^\w])(?:kes|ksh|usd|eur|gbp|ngn|zar)s?\.?(?=$|[^\w])/i.test(s)
    || /\b\d[\d,.]*\s*(?:kshs?|kes|usd|eur|gbp)\b/i.test(s)
  )
}

/** Split an authored markdown thread on its `**1/N**` markers. A leading `# Title` line is not a post. */
export function splitThread(markdown) {
  return String(markdown ?? '')
    .split(/\n\s*\*\*\d+\/\d+\*\*\s*\n/)
    .map((t) => t.trim())
    .filter((t) => t && !t.startsWith('# '))
}

/**
 * Did the API refuse the CREDENTIAL, as opposed to refusing the request?
 *
 * X does not answer `401` for an access token it cannot accept as a user token: it answers
 * **`403 "Unsupported Authentication ... Application-Only"`**, which is exactly what a stale or malformed bearer
 * produces. A refresh trigger written as `status === 401` therefore never fires for the failure it exists to fix,
 * and the plugin reports a credential error at the worst moment instead of renewing itself. Proven 2026-12-07 by
 * calling the API with a dead bearer while a valid refresh token sat beside it.
 *
 * A genuine scope refusal also answers 403 but says `"Forbidden"`; it is NOT an auth refusal and must not burn a
 * token rotation, because rotating cannot grant a scope.
 */
export function authRefused(status, body = '') {
  if (status === 401) return true
  if (status !== 403) return false
  const text = String(body ?? '').toLowerCase()
  return text.includes('unsupported authentication') || text.includes('unauthorized')
}

/** A mention promising free money is not a customer. Reported as its own class so the feed stays readable. */
const SPAM_RE = /(?:^|[^\w])(?:airdrop|whitelist|giveaway|presale|free mint|reward desk|claim your|eligible user|double your|dm to claim)(?=$|[^\w])/i

/**
 * Classify a reply or mention, in the order that decides who must answer it.
 *
 * `money` comes from `touchesMoney`, so this and `x_reply`'s refusal can never disagree about whether a text is
 * commercial. `spam` comes first: a phishing mention reported as a customer teaches the reader to skim the feed,
 * which is how a real reply gets missed. `comment` last, because the useful default for "Nice work" is not
 * "question" — that word is reserved for text that actually asks something.
 */
export function classifyReply(text) {
  const s = String(text ?? '')
  if (SPAM_RE.test(s)) return 'spam'
  if (touchesMoney(s)) return 'money'
  if (/(?:^|[^\w])(?:legal|law|gdpr|odpc|liabilit\w*|indemn\w*|terms|contract|sla|compliance|warrant\w*)(?=$|[^\w])/i.test(s)) return 'legal'
  if (/(?:^|[^\w])(?:bug|broken|crash\w*|fails?|failing|error|regression|doesn.t work|not working)(?=$|[^\w])/i.test(s)) return 'defect'
  if (/(?:^|[^\w])(?:interested|sign me up|how do i (?:get|buy)|where can i|send me|try it|dm me|would like|yes please|sounds good|go ahead|keen)(?=$|[^\w])/i.test(s)) return 'interested'
  if (/(?:^|[^\w])(?:too expensive|no thanks|not for us|already have|don.t need|do it manually|prefer|instead|why would)(?=$|[^\w])/i.test(s)) return 'objection'
  if (s.includes('?')) return 'question'
  return 'comment'
}

/** Which classes a machine must never answer on its own. */
export const NEEDS_OPERATOR = ['money', 'legal', 'defect', 'interested']

/**
 * Is `candidate` a newer post id than `cursor`?
 *
 * X ids are decimal snowflake strings. Comparing them as numbers loses precision above 2^53, and in practice the
 * length changes over time, so compare (length, lexicographic) — the same order X itself uses. A cursor never
 * rewinds: this only ever moves forward.
 */
export function newerId(candidate, cursor) {
  if (candidate === undefined || candidate === null || candidate === '') return false
  if (!cursor) return true
  const a = String(candidate)
  const b = String(cursor)
  if (a.length !== b.length) return a.length > b.length
  return a > b
}
