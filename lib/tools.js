/**
 * The nine tools. Each one is a plain definition — `name`, `description`, per-property `parameters`, and an
 * `execute` — so it can be unit-tested directly; the entry module wraps each in the harness's `defineTool`
 * and registers it. Nothing here registers itself, which is what keeps the guards testable.
 *
 * The guards are the product:
 *   • every public write needs `confirm: true` — an implied yes is how an unapproved launch happens;
 *   • a post is refused, never truncated, when X would reject it;
 *   • a reply that smells of money or a contract is refused outright, because that answer is a human's;
 *   • the provider asked for media is config, and an unimplemented one refuses with instructions.
 *
 * @module dsh-x-publisher/tools
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { countedLength, readEnvFile, splitThread, touchesMoney } from './pure.js'
import { contextLine, lastFor, projects, record } from './chain.js'
import { createPost, mentions as fetchMentions, whoami } from './x-api.js'
import { collectEngagement } from './engagement.js'
import { resolveProvider } from './providers.js'

const LIMIT = 280

/** Append-only record of every public write. Auditing must never block a confirmed action. */
export function audit(settings, entry) {
  try {
    mkdirSync(dirname(settings.auditFile), { recursive: true })
    appendFileSync(settings.auditFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
  } catch {
    // Deliberately swallowed: a full disk must not turn an approved post into a mystery.
  }
}

function requireConfirm(args, action) {
  if (args?.confirm !== true) {
    throw new Error(
      `${action} refused: pass confirm: true. A public post is a write you cannot take back, so this plugin ` +
      'will not publish on an implied yes.',
    )
  }
}

function checkLength(text, action, index) {
  const len = countedLength(text)
  if (len > LIMIT) {
    const where = index === undefined ? '' : ` (post #${index + 1})`
    throw new Error(`${action}: ${len} characters as X counts them${where}, limit ${LIMIT}. ` +
      'Edit it down — this plugin does not silently truncate.')
  }
  return len
}

/**
 * Build the tool definitions for one deployment.
 * @param settings resolved settings: { envFile, auditFile, defaultProvider, providers, contact }
 */
export function buildTools(settings) {
  const ctxOf = (exec) => ({ signal: exec?.signal })

  return [
    {
      name: 'x_publisher_status',
      description:
        'Report whether an X user credential is present (never the value), which media provider is configured, ' +
        'and where the audit log lives. Call this first in any posting session: it separates "no credential" ' +
        'from "bad credential" before anything is attempted.',
      parameters: {},
      isConcurrencySafe: () => true,
      async execute() {
        const env = readEnvFile(settings.envFile)
        const provider = resolveProvider(settings)
        return {
          ok: true,
          credentialPresent: Boolean(env.X_BEARER_TOKEN),
          refreshPresent: Boolean(env.X_REFRESH_TOKEN),
          envFile: settings.envFile,
          auditFile: settings.auditFile,
          provider: { id: provider.id, implemented: provider.implemented !== false, custom: Boolean(provider.custom) },
        }
      },
    },

    {
      name: 'x_publish',
      description:
        'Publish ONE post to X. Requires confirm:true, which is the operator approval for these exact bytes. ' +
        'Optionally attach one media file (video and images over 5 MB go through the chunked upload path) and/or ' +
        'reply to an existing post id. Refuses rather than truncates a post over 280 characters as X counts them ' +
        '(a URL counts 23). Use a link for CONTACT — demonstrating a product with a link is a weaker claim than ' +
        'showing it.',
      parameters: {
        text: { type: 'string', required: true, description: 'The post text, exactly as it will appear.' },
        mediaPath: { type: 'string', description: 'Optional absolute path to one image or video to attach.' },
        altText: { type: 'string', description: 'Optional alt text for attached media (max 1000 chars). An image without alt text is a post half the readers cannot use — pass it whenever there is media.' },
        replyTo: { type: 'string', description: 'Optional post id to reply to instead of posting standalone.' },
        project: { type: 'string', description: 'Optional project key (e.g. "dsh-media-reader"). Enables continuity: the post is recorded in the project chain, and with continueFrom the previous post of that project becomes this post\'s parent.' },
        continueFrom: { type: 'string', enum: ['reply', 'context-line', 'none'], description: 'How to connect to the project\'s previous post. "reply" (default when project has history) replies to it, so X renders one thread a newcomer can walk back along. "context-line" instead prepends "Earlier on this project: <url>" for a post that must start its own thread. "none" records the post without linking it.' },
        confirm: { type: 'boolean', required: true, description: 'Must be true. The operator approval for this exact text.' },
      },
      async execute(args, exec) {
        requireConfirm(args, 'x_publish')
        const project = args.project ? String(args.project) : ''
        const previous = project ? lastFor(settings.chainFile, project) : null
        const mode = args.continueFrom || (previous ? 'reply' : 'none')

        if (mode === 'reply' && !previous && !args.replyTo) {
          throw new Error(`x_publish: continueFrom "reply" needs a previous post for project "${project}" — none is ` +
            'recorded yet. Publish the first post with continueFrom "none", or pass replyTo explicitly.')
        }

        let text = String(args.text ?? '').trim()
        if (!text) throw new Error('x_publish: empty text')

        // A context line is prepended BEFORE the length check, because it spends the same 280 characters as the body.
        const line = mode === 'context-line' && previous ? contextLine(previous) : ''
        if (line) text = `${line}\n\n${text}`

        const len = checkLength(text, 'x_publish')
        const replyTo = args.replyTo || (mode === 'reply' && previous ? previous.id : undefined)

        if (args.altText && !args.mediaPath) throw new Error('x_publish: altText was given without mediaPath')
        if (args.mediaPath && !args.altText) {
          // Not an error: some media genuinely cannot be described usefully. But it is said out loud, not silent.
          audit(settings, { action: 'media-without-alt', media: args.mediaPath })
        }

        const created = await createPost(settings, {
          text, replyTo, mediaPath: args.mediaPath, altText: args.altText, ...ctxOf(exec),
        })
        const id = created.id
        audit(settings, {
          action: replyTo ? 'reply-publish' : 'publish',
          id, chars: len, media: args.mediaPath ?? null, replyTo: replyTo ?? null,
          project: project || null, continued: mode, altApplied: created.media?.altApplied ?? null,
        })
        if (project) record(settings.chainFile, project, { id, continueFrom: mode, replyTo, subject: text })

        return {
          ok: true, id, url: `https://x.com/i/web/status/${id}`, chars: len,
          ...(project ? { project, chainedTo: replyTo ?? null, mode } : {}),
          ...(project && !previous ? { chainNote: 'first post recorded for this project' } : {}),
          ...(created.media ? { media: created.media } : {}),
        }
      },
    },

    {
      name: 'x_projects',
      description:
        'List the projects this plugin has published about, with each one\'s newest post and how many posts the chain ' +
        'holds. Call it BEFORE writing a post about existing work: the newest post is what a new post should continue ' +
        'from, and a project missing from this list is one where there is nothing to continue.',
      parameters: {},
      isConcurrencySafe: () => true,
      async execute() {
        const rows = projects(settings.chainFile)
        return {
          ok: true,
          chainFile: settings.chainFile,
          projects: rows.map((row) => ({
            project: row.project,
            posts: row.count,
            newest: row.last?.url ?? null,
            newestSubject: row.last?.subject ?? null,
          })),
          note: rows.length
            ? 'Pass project + continueFrom:"reply" to continue a chain, or "context-line" when the post must start its own thread.'
            : 'No chains recorded yet. The first post about a project is published with continueFrom:"none" and becomes its head.',
        }
      },
    },

    {
      name: 'x_thread',
      description:
        'Publish a chain of posts, each replying to the previous one. Accepts an array of posts or markdown ' +
        'containing **1/N** markers (a leading "# Title" line is dropped). Requires confirm:true. EVERY post is ' +
        'length-checked BEFORE the first one is sent, so a bad post cannot leave half a thread on the timeline.',
      parameters: {
        posts: { type: 'array', items: { type: 'string' }, description: 'Posts in order. Omit if using markdown.' },
        project: { type: 'string', description: 'Optional project key. Records the thread in that project\'s chain so later posts can continue from it.' },
        markdown: { type: 'string', description: 'Thread authored with **1/N** markers.' },
        confirm: { type: 'boolean', required: true, description: 'Must be true.' },
      },
      async execute(args, exec) {
        requireConfirm(args, 'x_thread')
        const posts = Array.isArray(args.posts) && args.posts.length
          ? args.posts.map((p) => String(p).trim()).filter(Boolean)
          : splitThread(args.markdown)
        if (!posts.length) throw new Error('x_thread: no posts (pass posts[] or markdown with **1/N** markers)')
        // Check all, send none, until every post is known to fit.
        posts.forEach((p, i) => checkLength(p, 'x_thread', i))
        const ids = []
        let previous
        for (const text of posts) {
          const created = await createPost(settings, { text, replyTo: previous, ...ctxOf(exec) })
          const id = created.id
          previous = id
          ids.push(id)
        }
        audit(settings, { action: 'thread', ids, count: ids.length, project: args.project || null })
        if (args.project) {
          // Record the thread's LAST id: a later post continues from the end of the thread, not from its opening.
          record(settings.chainFile, String(args.project), {
            id: ids[ids.length - 1], thread: ids[0], continueFrom: 'thread', subject: posts[posts.length - 1],
          })
        }
        return {
          ok: true, ids, urls: ids.map((id) => `https://x.com/i/web/status/${id}`),
          ...(args.project ? { project: String(args.project) } : {}),
        }
      },
    },

    {
      name: 'x_mentions',
      description:
        'Read recent mentions of the authenticated account — the reply feed that a launch produces and that ' +
        'nothing else in the workflow reads. Needs users.read and tweet.read.',
      parameters: {
        limit: { type: 'number', description: 'How many mentions to fetch (5–100, default 10).' },
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        const out = await fetchMentions(settings, args.limit ?? 10)
        return { ok: true, ...out }
      },
    },

    {
      name: 'x_reply',
      description:
        'Reply to ONE post. Requires confirm:true. Refuses any reply that touches money, pricing, licensing or a ' +
        'contract — those answers belong to a human, and an unapproved price on the record is a liability. ' +
        'Refuses rather than truncates over 280 characters.',
      parameters: {
        tweetId: { type: 'string', required: true, description: 'The post id being replied to.' },
        text: { type: 'string', required: true, description: 'The reply text.' },
        confirm: { type: 'boolean', required: true, description: 'Must be true.' },
      },
      async execute(args, exec) {
        requireConfirm(args, 'x_reply')
        if (touchesMoney(args.text)) {
          throw new Error('x_reply refused: this reply touches money, pricing, licensing or a contract. ' +
            'Answer it yourself or ask the operator — a pricing claim nobody approved is how a launch becomes a ' +
            'liability. Nothing was sent.')
        }
        const text = String(args.text ?? '').trim()
        if (!text) throw new Error('x_reply: empty text')
        const len = checkLength(text, 'x_reply')
        const id = await createPost(settings, { text, replyTo: args.tweetId, ...ctxOf(exec) })
        audit(settings, { action: 'reply', id, to: args.tweetId, chars: len })
        return { ok: true, id, url: `https://x.com/i/web/status/${id}`, chars: len }
      },
    },

    {
      name: 'x_engagement',
      description:
        'Watch OUR OWN posts for the reaction publishing actually produces: replies under a post (verbatim and ' +
        'classified), mentions, and like/reply/repost/impression CHANGES since the last call. x_mentions answers a ' +
        'narrower question — did anyone @ us — and a reply under one of our posts needs no @, so on a quiet account ' +
        'this is the only signal that arrives. READ-ONLY: it never posts, and anything money/legal/defect/interested ' +
        'comes back in needsOperator instead of being answered. Its cursors mean a second call reports only what is ' +
        'new; the first call reports a baseline, because an empty first report cannot be told apart from a broken ' +
        'monitor. Conversation replies need recent-search access on your X plan — if a deployment lacks it, the ' +
        'report says "unavailable" rather than reporting silence.',
      parameters: {
        days: { type: 'number', description: 'How far back the window reaches for our own posts (default 14). Posts that aged out of the window are still watched while their reply count is still moving.' },
        refresh: { type: 'boolean', description: 'Ignore the stored cursors and report everything currently in the window — for a first look, or after deleting the state file.' },
      },
      async execute(args, exec) {
        const out = await collectEngagement(settings, {
          days: args?.days ?? 14,
          refresh: args?.refresh === true,
          ...ctxOf(exec),
        })
        // Deliberately NOT audited: the audit file records public WRITES. A read that polluted the write log would
        // make "what did this plugin publish" unanswerable.
        return { ok: true, ...out }
      },
    },

    {
      name: 'x_media_generate',
      description:
        'Ask the CONFIGURED media provider for one asset. Which vendor runs is a config value — kie.ai by default, ' +
        'Higgsfield or your own adapter through `providers` — so a plugin built once is not tied to one vendor\'s ' +
        'key. An unimplemented provider refuses with instructions instead of inventing an endpoint. The free path ' +
        'comes first: DOM screenshots and ffmpeg animate a real capture at zero cost, and a paid provider is for ' +
        'what free animation genuinely cannot show.',
      parameters: {
        prompt: { type: 'string', required: true, description: 'What to generate.' },
        style: { type: 'string', description: 'Optional style or aspect hint passed to the provider.' },
        provider: { type: 'string', description: 'Override the configured provider for this call.' },
      },
      async execute(args, exec) {
        const provider = resolveProvider(settings, args.provider)
        if (provider.implemented === false) {
          throw new Error(`provider "${provider.id}" is configured but not implemented — nothing was generated.`)
        }
        const out = await provider.generate({ prompt: args.prompt, style: args.style, ...ctxOf(exec) })
        audit(settings, { action: 'media-generate', provider: provider.id, prompt: args.prompt })
        return { ok: true, provider: provider.id, ...out }
      },
    },

    {
      name: 'x_whoami',
      description: 'Identify the account the stored X credential belongs to. Cheapest proof that the credential ' +
        'works and is the account you think it is, before posting from it.',
      parameters: {},
      isConcurrencySafe: () => true,
      async execute() {
        const me = await whoami(settings)
        return { ok: true, id: me.id ?? null, username: me.username ?? null, name: me.name ?? null }
      },
    },
  ]
}
