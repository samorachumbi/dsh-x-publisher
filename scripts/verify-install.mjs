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
 * Exit 0 = every tool registered. Exit 1 = nothing, or the wrong number, registered.
 */
import { apply, name, inject } from '../lib/index.js'

const registered = []
const ctx = { tools: { register: (tool) => registered.push(tool) } }

apply(ctx, { defaultProvider: 'kie' })

const EXPECTED = [
  'x_publisher_status', 'x_publish', 'x_thread', 'x_mentions', 'x_reply', 'x_media_generate', 'x_whoami',
]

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
