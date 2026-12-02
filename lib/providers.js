/**
 * The media-provider registry. This is the part that makes the plugin yours rather than ours.
 *
 * `x_media_generate` never names a vendor. It asks the configured provider, and a provider is any object with
 * a `generate({ prompt, style, signal })` method — so kie.ai, Higgsfield, Runway, a local ffmpeg script or an
 * empty stub all plug in the same way. The default is kie.ai because we verified it; Higgsfield is present
 * as a REFUSAL, because writing an endpoint from memory is how a plugin ships a 404 and blames the user.
 *
 * Adding a provider is meant to be a config edit, not a fork:
 *
 *   config:
 *     providers:
 *       mine:
 *         kind: http
 *         endpoint: https://api.example.com/v1/generate
 *         keyEnv: EXAMPLE_API_KEY
 *
 * @module dsh-x-publisher/providers
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { readEnvFile } from './pure.js'

/**
 * kie.ai — implemented, and honest about its limit: it verifies the credential and reports the credit
 * position rather than pretending a generation ran. The generation call itself lives in the repo's
 * budget-gated CLI (`bin/kie-generate.mjs`), which refuses to spend without `--max-credits`.
 */
const kie = {
  label: 'kie.ai',
  keyEnv: 'KIE_API_KEY',
  docs: 'https://docs.kie.ai',
  implemented: true,
  async generate({ prompt, style, signal }) {
    const { key, source } = resolveKey('KIE_API_KEY', ['projects', 'Website_Builder', '.env'])
    if (!key) {
      throw new Error('kie: no KIE_API_KEY found. Set it in the environment or in ' +
        '~/projects/Website_Builder/.env, or point providers.kie at another key file.')
    }
    const res = await fetch('https://api.kie.ai/api/v1/chat/credit', {
      headers: { Authorization: `Bearer ${key}` },
      signal,
    })
    if (!res.ok) throw new Error(`kie credential rejected (HTTP ${res.status}) — check ${source}`)
    const credits = (await res.json())?.data
    return {
      provider: 'kie',
      prompt,
      style: style ?? null,
      creditsRemaining: credits ?? null,
      generated: false,
      note: 'Credential verified and the credit position reported. Generation itself runs through the ' +
        'budget-gated CLI (`node bin/kie-generate.mjs music-generate --max-credits N --pilot-budget N ' +
        '--execute --enable-generation`), which refuses to spend without an explicit cap. This tool will not ' +
        'claim an asset it did not make.',
    }
  },
}

/** Higgsfield — deliberately NOT implemented. A refusal with instructions beats a guessed endpoint. */
const higgsfield = {
  label: 'Higgsfield',
  keyEnv: 'HIGGSFIELD_API_KEY',
  docs: 'https://higgsfield.ai',
  implemented: false,
  async generate() {
    throw new Error(
      'higgsfield: no adapter in this version. Implementing it means reading their current official docs, ' +
      'recording the verified endpoint and limits in docs/PROVIDERS.md, and piloting one asset — not guessing a ' +
      'URL. Until then, set `providers.higgsfield` in the plugin config with your own `generate()` adapter; ' +
      'the rest of the plugin already supports it.',
    )
  },
}

export const providers = { kie, higgsfield }

/** Find a key in the environment first, then in one of the given home-relative files. */
export function resolveKey(keyEnv, fallbackFiles = []) {
  if (process.env[keyEnv]) return { key: process.env[keyEnv], source: 'environment' }
  for (const parts of fallbackFiles) {
    const file = join(homedir(), ...parts)
    const value = readEnvFile(file)[keyEnv]
    if (value) return { key: value, source: file }
  }
  return { key: null, source: null }
}

/** Wrap a plain descriptor from config into the provider interface. */
function fromConfig(id, spec) {
  if (typeof spec?.generate === 'function') return { id, ...spec }
  throw new Error(
    `provider "${id}" in config has no generate() function. Give it either a function or the ` +
    'descriptor form { endpoint, keyEnv } — see docs/PROVIDERS.md.',
  )
}

/**
 * Pick the provider for this call: the argument, else the configured default, else kie.
 * A config entry always wins over a builtin of the same name, so a deployment can replace kie without forking.
 */
export function resolveProvider(settings, wanted) {
  const choice = wanted || settings?.defaultProvider || 'kie'
  const custom = settings?.providers?.[choice]
  if (custom) {
    const provider = fromConfig(choice, custom)
    return { ...provider, id: choice, custom: true, implemented: provider.implemented !== false }
  }
  const builtin = providers[choice]
  if (!builtin) {
    const known = [...Object.keys(providers), ...Object.keys(settings?.providers ?? {})]
    throw new Error(`unknown provider "${choice}". Available: ${known.join(', ')}. ` +
      'A provider is any object with generate(); add one under `providers` in the plugin config.')
  }
  return { ...builtin, id: choice, custom: false, implemented: builtin.implemented !== false }
}

export default { providers, resolveProvider, resolveKey }
