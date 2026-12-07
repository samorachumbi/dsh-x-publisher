/**
 * dsh-x-publisher — post to X from DeepSeek Harness, with the two lessons a first launch teaches the hard way
 * built in instead of learned again:
 *
 *   1. AN APPROVAL GATE. No post, thread or reply is published without `confirm: true`, and every write is
 *      appended to an audit file. A public post is the one action you cannot take back.
 *   2. A PROVIDER-NEUTRAL MEDIA PATH. `x_media_generate` asks whichever provider YOU configure — kie.ai,
 *      Higgsfield, your own adapter — with your key. The plugin is not tied to one vendor, and an unimplemented
 *      provider refuses with instructions rather than inventing an endpoint.
 *
 * Export shape, deliberately: `name`, `inject`, `apply`, and NO `export default`. A stray default export
 * collapses the module through the Loader's unwrapExports, drops `inject`, and aborts the boot — a failure we
 * shipped once already.
 *
 * Install by copy-restore into the profile's node_modules (never `dsh plugin add`, which duplicates
 * @deepseek-ai/dsh-* packages and crashes the harness with "Cannot read properties of undefined (reading
 * 'prepare')"). See docs/SETUP.md.
 *
 * @module dsh-x-publisher
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

import { DEFAULT_CONFIG, normalizeConfig } from './config.js'
import { countedLength, readEnvFile, splitThread, touchesMoney } from './pure.js'
import { resolveProvider, providers, resolveKey } from './providers.js'
import { buildTools, audit } from './tools.js'
import { createPost, mentions, uploadMedia, whoami, saveEnvValues, xCall } from './x-api.js'
import { collectEngagement, planWatch, assemble } from './engagement.js'

export const name = 'dsh-x-publisher'

/** `tools` is the whole host surface: this plugin adds no client half and no web page on purpose. */
export const inject = ['tools']

/**
 * Wrap one plain definition in the harness's tool contract: an explicit output schema plus a renderer, so a
 * value is never handed to the model as an untyped blob.
 */
function toTool(definition) {
  return defineTool({
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters ?? {},
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [
        { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
      ],
    },
    ...(definition.isConcurrencySafe ? { isConcurrencySafe: definition.isConcurrencySafe } : {}),
    execute: definition.execute,
  })
}

/** Register every tool against the real tool contract, and hand back the resolved settings. */
export function register(ctx, config = {}) {
  const settings = normalizeConfig(config)
  for (const definition of buildTools(settings)) {
    ctx.tools.register(toTool(definition))
  }
  return settings
}

export function apply(ctx, config = {}) {
  register(ctx, config)
}

export { DEFAULT_CONFIG, normalizeConfig, countedLength, readEnvFile, splitThread, touchesMoney }
export { resolveProvider, providers, resolveKey }
export { buildTools, audit }
export { createPost, mentions, uploadMedia, whoami, saveEnvValues, xCall }
export { collectEngagement, planWatch, assemble }
