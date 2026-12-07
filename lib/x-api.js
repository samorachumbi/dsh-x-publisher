/**
 * The X API v2 client. Three things here are not obvious and cost a day each the first time:
 *
 * 1. **The user token dies in 2 hours.** With `offline.access` you get a refresh token; without an automatic
 *    refresh the plugin works all evening and then fails at the worst moment. An authentication refusal triggers
 *    exactly one refresh-and-retry, and the rotated token is written back to the mode-600 file it came from. The
 *    refusal is NOT always a 401 — a token X cannot accept as a user token answers 403 "Unsupported
 *    Authentication" — so the trigger is `authRefused` in lib/pure.js, which is tested.
 * 2. **A single media POST is images only (≤5 MB).** Video and anything larger needs
 *    INIT → APPEND (≤4 MB segments) → FINALIZE → STATUS. `uploadMedia` does that.
 * 3. **Never send Content-Type for multipart.** Let fetch set the boundary.
 *
 * Credentials are read inside this module and are never returned, logged or put in an error message.
 *
 * @module dsh-x-publisher/x-api
 */

import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { authRefused, readEnvFile } from './pure.js'

const API = 'https://api.x.com'
const OAUTH = 'https://api.x.com/2/oauth2/token'

const MIME = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

/** Rewrite a credentials file with rotated values, preserving every other line, and keep it mode 600. */
export function saveEnvValues(path, updates) {
  const existing = existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/) : []
  const pending = new Map(Object.entries(updates))
  const lines = existing.map((line) => {
    const trimmed = line.trim()
    const body = trimmed.startsWith('export ') ? trimmed.slice(7) : trimmed
    const eq = body.indexOf('=')
    if (eq < 1 || trimmed.startsWith('#')) return line
    const key = body.slice(0, eq).trim()
    if (!pending.has(key)) return line
    const value = pending.get(key)
    pending.delete(key)
    return `${key}=${value}`
  })
  for (const [key, value] of pending) lines.push(`${key}=${value}`)
  writeFileSync(path, lines.filter((l, i, all) => l !== '' || i < all.length - 1).join('\n').replace(/\n*$/, '\n'))
  try {
    chmodSync(path, 0o600)
  } catch {
    // A filesystem without POSIX modes is not a reason to lose the refreshed token.
  }
}

/**
 * The access token, refreshed once if the stored one looks stale.
 * Returns `{ token }` or throws an error naming the file — never the value.
 */
async function accessToken(settings, { force = false } = {}) {
  const env = readEnvFile(settings.envFile)
  const token = env.X_BEARER_TOKEN
  const refresh = env.X_REFRESH_TOKEN
  const clientId = env.X_CLIENT_ID
  if (token && !force) return { token, env }
  if (!refresh || !clientId) {
    if (token) return { token, env }
    throw new Error(
      `no X user token in ${settings.envFile}. Authorise once with an OAuth 2.0 user token carrying ` +
      'tweet.read tweet.write users.read media.write offline.access (see docs/SETUP.md), then store it there.',
    )
  }
  const form = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId })
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' }
  if (env.X_CLIENT_SECRET) {
    headers.Authorization = 'Basic ' + Buffer.from(`${clientId}:${env.X_CLIENT_SECRET}`).toString('base64')
  }
  const res = await fetch(OAUTH, { method: 'POST', headers, body: form })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`X token refresh failed (HTTP ${res.status}). Re-authorise and update ${settings.envFile}.`)
  }
  let json = {}
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('X token refresh returned a non-JSON body')
  }
  if (!json.access_token) throw new Error('X token refresh returned no access_token')
  const updates = { X_BEARER_TOKEN: json.access_token }
  if (json.refresh_token) updates.X_REFRESH_TOKEN = json.refresh_token
  saveEnvValues(settings.envFile, updates)
  return { token: json.access_token, env: { ...env, ...updates } }
}

async function raw(settings, { method, path, body, form, token, signal }) {
  const headers = { Authorization: `Bearer ${token}` }
  let payload
  if (form) {
    payload = form // let fetch set the multipart boundary
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const res = await fetch(`${API}${path}`, { method, headers, body: payload, signal })
  const text = await res.text()
  let json = {}
  try {
    json = text ? JSON.parse(text) : {}
  } catch {
    json = { raw: text.slice(0, 300) }
  }
  return { res, json }
}

/**
 * One authenticated call. An authentication refusal refreshes the token once and retries the SAME request.
 *
 * The test is `authRefused`, not `status === 401`: X answers a token it cannot accept as a user token with
 * 403 "Unsupported Authentication ... Application-Only", so the 401-only version never refreshed for the very
 * failure the header of this file promises to survive.
 */
export async function xCall(settings, options) {
  const first = await accessToken(settings)
  let { res, json } = await raw(settings, { ...options, token: first.token })
  if (authRefused(res.status, JSON.stringify(json))) {
    const second = await accessToken(settings, { force: true })
    ;({ res, json } = await raw(settings, { ...options, token: second.token }))
  }
  if (!res.ok) {
    // Detail text can echo a request body but never a credential; keep it short and actionable.
    throw new Error(`X ${options.method} ${options.path} → HTTP ${res.status}: ${JSON.stringify(json).slice(0, 300)}`)
  }
  return json
}

/** Chunked media upload: INIT → APPEND* → FINALIZE → STATUS. Works for video and for images > 5 MB. */
export async function uploadMedia(settings, filePath, { signal, altText } = {}) {
  if (!existsSync(filePath)) throw new Error(`no such file: ${filePath}`)
  const mime = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream'
  const bytes = readFileSync(filePath)
  const init = await xCall(settings, {
    method: 'POST',
    path: '/2/media/upload/initialize',
    body: {
      media_type: mime,
      total_bytes: bytes.length,
      media_category: mime.startsWith('video/') ? 'tweet_video' : 'tweet_image',
    },
    signal,
  })
  const mediaId = init?.data?.id || init?.media_id_string
  if (!mediaId) throw new Error('media INIT returned no media id')
  const CHUNK = 4 * 1024 * 1024
  for (let offset = 0, segment = 0; offset < bytes.length; offset += CHUNK, segment += 1) {
    const form = new FormData()
    form.set('segment_index', String(segment))
    form.set('media', new Blob([bytes.subarray(offset, offset + CHUNK)], { type: mime }), basename(filePath))
    await xCall(settings, { method: 'POST', path: `/2/media/upload/${mediaId}/append`, form, signal })
  }
  let altApplied = null
  if (altText && String(altText).trim()) {
    // Alt text is a separate call and must happen BEFORE finalize: after processing it is too late, and X answers
    // 400 in a way that reads like the media itself failed.
    const trimmed = String(altText).trim().slice(0, 1000)
    try {
      await xCall(settings, {
        method: 'POST',
        path: `/2/media/metadata/create`,
        body: { media_id: String(mediaId), alt_text: { text: trimmed } },
        signal,
      })
      altApplied = trimmed.length
    } catch (error) {
      // A post with a picture beats no post: report the miss, do not fail the publish.
      altApplied = `failed: ${error.message.slice(0, 120)}`
    }
  }
  const fin = await xCall(settings, { method: 'POST', path: `/2/media/upload/${mediaId}/finalize`, signal })
  const info = fin?.data?.processing_info ?? fin?.processing_info
  if (info?.state === 'failed') {
    throw new Error('media processing failed: ' + JSON.stringify(info.error ?? info).slice(0, 300))
  }
  return { mediaId: String(mediaId), processing: info?.state ?? 'succeeded', altApplied }
}

/** POST /2/tweets. `replyTo` makes it a reply; `mediaPath` attaches one asset. */
export async function createPost(settings, { text, replyTo, mediaPath, altText, signal }) {
  const body = { text }
  if (replyTo) body.reply = { in_reply_to_tweet_id: String(replyTo) }
  let uploaded = null
  if (mediaPath) {
    uploaded = await uploadMedia(settings, mediaPath, { signal, altText })
    body.media = { media_ids: [uploaded.mediaId] }
  }
  const out = await xCall(settings, { method: 'POST', path: '/2/tweets', body, signal })
  const id = out?.data?.id
  if (!id) throw new Error('X accepted the post but returned no id — check the timeline before retrying')
  return { id, media: uploaded }
}

/** The authenticated account. */
export async function whoami(settings) {
  const out = await xCall(settings, { method: 'GET', path: '/2/users/me?user.fields=username,name' })
  return out?.data ?? {}
}

/** Recent mentions of the authenticated account. */
export async function mentions(settings, limit = 10) {
  const max = Math.max(5, Math.min(Number(limit) || 10, 100))
  const me = await whoami(settings)
  if (!me.id) throw new Error('could not resolve the authenticated account id')
  const out = await xCall(settings, {
    method: 'GET',
    path: `/2/users/${me.id}/mentions?max_results=${max}&tweet.fields=created_at,author_id,conversation_id`,
  })
  return { account: me.username, mentions: out?.data ?? [] }
}

/** Our own posts, newest first, with the metrics that make engagement visible. */
export async function myTimeline(settings, { max = 50, signal } = {}) {
  const me = await whoami(settings)
  if (!me.id) throw new Error('could not resolve the authenticated account id')
  const count = Math.max(5, Math.min(Number(max) || 50, 100))
  const out = await xCall(settings, {
    method: 'GET',
    path: `/2/users/${me.id}/tweets?max_results=${count}` +
      '&tweet.fields=created_at,public_metrics,conversation_id',
    signal,
  })
  return { account: me, posts: out?.data ?? [] }
}

/**
 * The replies under ONE of our posts, excluding our own.
 *
 * Recent search is not available on every X plan, so a refusal is reported as `available: false` with the reason
 * instead of being swallowed: a deployment that cannot read conversations must still get mentions and metrics, and
 * must be TOLD that the conversations went unread. An unread thread is not a quiet one.
 */
export async function conversationReplies(settings, { postId, myId, max = 100, signal } = {}) {
  const query = `conversation_id:${postId} -from:${myId}`
  try {
    const out = await xCall(settings, {
      method: 'GET',
      path: `/2/tweets/search/recent?max_results=${Math.max(10, Math.min(Number(max) || 100, 100))}` +
        `&query=${encodeURIComponent(query)}&tweet.fields=created_at,author_id,text`,
      signal,
    })
    return { available: true, replies: out?.data ?? [] }
  } catch (error) {
    return { available: false, reason: String(error?.message ?? error).slice(0, 240), replies: [] }
  }
}
