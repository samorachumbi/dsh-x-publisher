/**
 * The contract test: the plugin's export shape, and whether the real harness accepts the definitions we build.
 *
 * Both halves exist because both failed for real:
 *   • a stray `export default` collapses the module through the Loader's unwrapExports, drops `inject`, and
 *     aborts the boot — so the shape is asserted at the source level;
 *   • `parameters` written as `{ type: 'object', properties }` compiles to nothing usable — `defineTool` expects
 *     a flat per-property map. Rather than trust the docs, this test resolves the harness's OWN dsh-tools from
 *     the installed profile and runs every definition through `defineTool`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

import { buildTools } from '../lib/tools.js'
import { normalizeConfig } from '../lib/config.js'

const entry = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')

test('the entry exports a name and inject, and has NO default export', () => {
  assert.match(entry, /export const name = 'dsh-x-publisher'/)
  assert.match(entry, /export const inject = \['tools'\]/)
  assert.doesNotMatch(
    entry,
    /^\s*export default /m,
    'a default export collapses the module through unwrapExports and aborts the boot',
  )
})

test('the entry defines apply() and imports defineTool from the harness', () => {
  assert.match(entry, /export function apply\(ctx, config = \{\}\)/)
  assert.match(entry, /import \{ defineTool \} from '@deepseek-ai\/dsh-tools'/)
})

/** Locate the harness's own dsh-tools: from the installed profile first, then the dsh package's tree. */
function resolveDshTools() {
  const roots = [
    join(homedir(), '.dsh', 'profiles', 'node_modules'),
    join(homedir(), '.dsh', 'profiles', 'web', 'node_modules'),
  ]
  const candidates = [...roots]
  try {
    const dshRoot = createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')
    candidates.push(join(dshRoot, '..', 'node_modules'))
  } catch {
    // Not installed globally on this machine; the profile roots above are the normal case.
  }
  for (const root of candidates) {
    try {
      return createRequire(join(root, 'noop.js')).resolve('@deepseek-ai/dsh-tools')
    } catch {
      continue
    }
  }
  return null
}

test('the real harness defineTool accepts every definition we build', async (t) => {
  const resolved = resolveDshTools()
  if (!resolved) {
    // A skip is only honest if it names a command that would close it.
    t.skip('no installed @deepseek-ai/dsh-tools found; run `node scripts/verify-contract.mjs` inside a profile')
    return
  }
  const { defineTool } = await import(pathToFileURL(resolved).href)
  const settings = normalizeConfig({})
  for (const definition of buildTools(settings)) {
    const tool = defineTool({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      output: { schema: { type: 'json' }, render: (_a, value) => [{ type: 'text', text: String(value) }] },
      execute: definition.execute,
    })
    assert.equal(tool.name, definition.name)
    assert.equal(typeof tool.execute, 'function')
  }
})

test('the credential-refresh trigger is not 401-only', () => {
  // A guard that lives only in a well-tested pure function is not a guard if xCall never calls it. The failure
  // this prevents shipped once: the file's own header promised the plugin would not die mid-evening, while the
  // trigger could not fire for the response X actually sends.
  const source = readFileSync(join(import.meta.dirname, '..', 'lib', 'x-api.js'), 'utf8')
  assert.match(source, /authRefused\(\s*res\.status/, 'xCall must decide the refresh with authRefused(...)')
  assert.doesNotMatch(source, /res\.status\s*===\s*401/, 'a 401-only trigger cannot see a 403 Unsupported Authentication')
})
