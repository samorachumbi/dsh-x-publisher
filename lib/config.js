/**
 * Deployment-varying settings. Every default is a path or a provider name — never a credential, and never a
 * chat handle. A profile's `cordis.patch.yml` can retune any of it without a rebuild.
 *
 * @module dsh-x-publisher/config
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

export const DEFAULT_CONFIG = {
  /** Where the OAuth 2.0 user token lives. Mode 600, read inside the process, never logged. */
  envFile: join(homedir(), '.config', 'x', 'publish.env'),
  /** Append-only JSONL record of every public write this plugin performs. */
  auditFile: join(homedir(), '.dsh', 'x-publisher-audit.jsonl'),
  /** Project → posts ledger, so each post about a project can point back at that project's previous post. */
  chainFile: join(homedir(), '.dsh', 'x-publisher-chains.json'),
  /** Engagement cursors: which replies and mentions have already been reported. Mode 600, never a credential. */
  engagementFile: join(homedir(), '.dsh', 'x-publisher-engagement.json'),
  /** Which media provider `x_media_generate` uses unless the call overrides it. */
  defaultProvider: 'kie',
  /** Contact line to append when a deployment wants replies routed somewhere. Never invented by the plugin. */
  contact: '',
  /** Bring-your-own provider adapters, keyed by name. A config entry beats a builtin of the same name. */
  providers: {},
}

/** Merge a deployment's config over the defaults, expanding a leading `~` so YAML can carry a short path. */
export function normalizeConfig(config) {
  const merged = { ...DEFAULT_CONFIG, providers: {} }
  for (const [key, value] of Object.entries(config ?? {})) {
    if (value !== undefined && value !== null) merged[key] = value
  }
  for (const field of ['envFile', 'auditFile', 'chainFile', 'engagementFile']) {
    const value = merged[field]
    if (typeof value === 'string' && value.startsWith('~/')) merged[field] = join(homedir(), value.slice(2))
  }
  return merged
}
