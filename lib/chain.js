/**
 * Post continuity — the ledger that stops a project's posts from reading as a stranger's one-offs.
 *
 * THE PROBLEM THIS SOLVES, in the operator's words: "when a user has many project posts, each post reflects the
 * previous one of the same project, to avoid confusion. That adds context, and a new individual can follow the
 * project they want."
 *
 * A timeline is not a conversation. Post 4 of a project arrives into a feed where post 3 was three days ago and
 * post 9 belongs to a different project, so a reader who joins at post 4 has no idea what "it" refers to. Linking
 * each post to the previous post of the SAME project fixes both halves: the newcomer gets a thread to walk back
 * along, and the author stops re-explaining the context in every post.
 *
 * Two mechanisms, both recorded here:
 *   1. REPLY CHAINING — a new post about a project replies to that project's previous post, so X itself renders the
 *      thread ("Show this thread") and the reader can scroll back through one project without leaving the app.
 *   2. A CONTEXT LINE — an optional one-line reference ("Earlier on this project: <url>") for a post that starts a
 *      fresh thread, for platforms where a reply chain is the wrong shape (e.g. a launch announcement).
 *
 * The ledger is a plain JSON file, project → its posts, newest last. Append-only in practice: `record` never
 * rewrites history, and a post that fails to publish is never recorded. It lives beside the audit log, not in it,
 * because a chain lookup should stay fast and the audit file is evidence, not state.
 *
 * @module dsh-x-publisher/chain
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const SCHEMA = 'dsh-x-publisher/chains@1'

/**
 * Compare post ids the way X issues them: snowflakes are decimal and monotonically increasing, so length then
 * lexicographic is the correct order across differing lengths. A non-numeric id sorts below every numeric one.
 */
function idKey(value) {
  const text = String(value ?? '')
  return text && /^\d+$/.test(text) ? [text.length, text] : [0, text]
}

function compareIds(a, b) {
  const [lenA, textA] = idKey(a)
  const [lenB, textB] = idKey(b)
  if (lenA !== lenB) return lenA - lenB
  return textA < textB ? -1 : textA > textB ? 1 : 0
}

/** Read the ledger. A corrupt or missing file reads as empty — losing a chain must not block a publish. */
export function readLedger(file) {
  try {
    if (!existsSync(file)) return { schema: SCHEMA, projects: {} }
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || !parsed.projects) return { schema: SCHEMA, projects: {} }
    return parsed
  } catch {
    return { schema: SCHEMA, projects: {} }
  }
}

/**
 * The newest post recorded for a project, or null.
 * Newest is decided by id order, not by array position, so an out-of-order record cannot make the chain point
 * backwards at a post the reader has already passed.
 */
export function lastFor(file, project) {
  if (!project) return null
  const posts = readLedger(file).projects[String(project)]?.posts ?? []
  if (!posts.length) return null
  return posts.reduce((newest, post) => (compareIds(post.id, newest.id) > 0 ? post : newest), posts[0])
}

/** Record a published post against its project. Returns the entry written. */
export function record(file, project, entry) {
  if (!project) return null
  const ledger = readLedger(file)
  const key = String(project)
  const record_ = {
    id: String(entry.id),
    url: entry.url ?? `https://x.com/i/web/status/${entry.id}`,
    at: entry.at ?? new Date().toISOString(),
    ...(entry.thread ? { thread: String(entry.thread) } : {}),
    ...(entry.replyTo ? { replyTo: String(entry.replyTo) } : {}),
    ...(entry.subject ? { subject: String(entry.subject).slice(0, 120) } : {}),
  }
  const existing = ledger.projects[key]?.posts ?? []
  if (!existing.some((post) => post.id === record_.id)) existing.push(record_)
  ledger.schema = SCHEMA
  ledger.projects[key] = { posts: existing }
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(ledger, null, 2) + '\n')
  } catch {
    // A ledger that cannot be written must not turn a published post into a failed call.
  }
  return record_
}

/** Every project with at least one recorded post, newest activity first. */
export function projects(file) {
  const ledger = readLedger(file)
  return Object.entries(ledger.projects)
    .map(([project, value]) => ({
      project,
      count: (value.posts ?? []).length,
      last: lastFor(file, project),
    }))
    .filter((row) => row.count > 0)
    .sort((a, b) => compareIds(b.last.id, a.last.id) < 0 ? -1 : 1)
}

/**
 * The one-line context reference a post can carry when it starts a fresh thread instead of replying.
 * Deliberately terse: it costs characters in a 280-character budget, and it is a signpost, not a summary.
 */
export function contextLine(previous, { label = 'Earlier on this project' } = {}) {
  if (!previous?.url) return ''
  return `${label}: ${previous.url}`
}

export default { readLedger, lastFor, record, projects, contextLine }
