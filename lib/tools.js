/**
 * The six tools. Each one is a plain definition — `name`, `description`, per-property `parameters`, and an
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
import { createPost, mentions as fetchMentions, whoami } from './x-api.js'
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
        replyTo: { type: 'string', description: 'Optional post id to reply to instead of posting standalone.' },
        confirm: { type: 'boolean', required: true, description: 'Must be true. The operator approval for this exact text.' },
      },
      async execute(args, exec) {
        requireConfirm(args, 'x_publish')
        const text = String(args.text ?? '').trim()
        if (!text) throw new Error('x_publish: empty text')
        const len = checkLength(text, 'x_publish')
        const id = await createPost(settings, { text, replyTo: args.replyTo, mediaPath: args.mediaPath, ...ctxOf(exec) })
        audit(settings, {
          action: args.replyTo ? 'reply-publish' : 'publish',
          id,
          chars: len,
          media: args.mediaPath ?? null,
          replyTo: args.replyTo ?? null,
        })
        return { ok: true, id, url: `https://x.com/i/web/status/${id}`, chars: len }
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
          const id = await createPost(settings, { text, replyTo: previous, ...ctxOf(exec) })
          previous = id
          ids.push(id)
        }
        audit(settings, { action: 'thread', ids, count: ids.length })
        return { ok: true, ids, urls: ids.map((id) => `https://x.com/i/web/status/${id}`) }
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
