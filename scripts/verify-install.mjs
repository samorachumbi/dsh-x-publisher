#!/usr/bin/env node
/**
 * Install verification — run this from INSIDE an installed copy of the plugin, where the harness's own
 * @deepseek-ai/dsh-tools resolves:
 *
 *   node ~/.dsh/profiles/web/node_modules/dsh-x-publisher/scripts/verify-install.mjs
 *
 * It imports the real entry module, calls the real `apply()` against a recording tool registry, and prints what
 * was registered. That is a different claim from "the unit tests pass": this proves the module loads through the
 * harness's resolution path, that `defineTool` accepts every definition, and that `apply` registers them.
 *
 * Run from the git checkout it will refuse, because there is no harness there to resolve against — and a
 * MODULE_NOT_FOUND stack trace reads like the plugin is broken rather than like the check is in the wrong place.
 *
 * Exit 0 = every tool registered. 1 = nothing, or the wrong number, registered. 2 = run from the wrong place.
 */

const EXPECTED = [
  'x_publisher_status', 'x_publish', 'x_projects', 'x_thread', 'x_mentions', 'x_reply', 'x_engagement',
  'x_media_generate', 'x_whoami',
]

let entry
try {
  entry = await import('../lib/index.js')
} catch (error) {
  console.error('FAIL: the plugin entry could not be loaded from here.')
  console.error(`  ${error?.code ?? ''} ${error?.message ?? error}`.trim())
  console.error('')
  console.error('This check must run from an installed copy, where @deepseek-ai/dsh-tools resolves:')
  console.error('  node ~/.dsh/profiles/web/node_modules/dsh-x-publisher/scripts/verify-install.mjs')
  process.exit(2)
}

const { apply, name, inject } = entry
const registered = []
const ctx = { tools: { register: (tool) => registered.push(tool) } }

apply(ctx, { defaultProvider: 'kie' })

console.log(`plugin:  ${name}`)
console.log(`inject:  ${inject.join(', ')}`)
console.log(`tools:   ${registered.length}`)
for (const tool of registered) {
  const params = Object.keys(tool.parameters?.properties ?? {})
  console.log(`  - ${tool.name}(${params.join(', ')})`)
}

const missing = EXPECTED.filter((wanted) => !registered.some((tool) => tool.name === wanted))
const extra = registered.filter((tool) => !EXPECTED.includes(tool.name)).map((tool) => tool.name)

if (registered.length !== EXPECTED.length || missing.length || extra.length) {
  console.error(`\nFAIL: ${registered.length} tools registered; missing [${missing.join(', ')}] extra [${extra.join(', ')}]`)
  process.exit(1)
}
console.log('\nPASS: every expected tool registered through the real defineTool contract.')
