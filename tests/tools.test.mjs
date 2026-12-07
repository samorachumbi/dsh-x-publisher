/**
 * Tool-level tests. Every public write is attempted with the network OUT OF REACH (a bogus credentials file),
 * so a test can only pass by refusing before the socket — if a guard is missing, the call reaches `fetch` and
 * fails with a resolution error, which fails the test loudly.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { buildTools } from '../lib/tools.js'
import { resolveProvider } from '../lib/providers.js'

function settings(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-x-publisher-'))
  return {
    dir,
    value: {
      envFile: join(dir, 'missing.env'),
      auditFile: join(dir, 'audit.jsonl'),
      defaultProvider: 'kie',
      providers: {},
      contact: '',
      ...extra,
    },
  }
}

const tool = (s, name) => buildTools(s.value).find((t) => t.name === name)

test('every tool declares a name, a real description, a parameter map and execute', () => {
  const { value } = settings()
  const tools = buildTools(value)
  assert.ok(tools.length >= 6, `expected at least six tools, got ${tools.length}`)
  for (const t of tools) {
    assert.equal(typeof t.name, 'string')
    assert.ok(t.description.length > 40, `${t.name}: description must explain itself to a model`)
    assert.equal(typeof t.parameters, 'object')
    assert.equal(typeof t.execute, 'function')
    // The harness contract is a FLAT per-property map, not { type: 'object', properties } — the shape this
    // plugin used before it was rewritten against the real defineTool signature.
    assert.equal(t.parameters.type, undefined, `${t.name}: parameters must be a per-property map`)
  }
})

test('x_publish refuses without confirm:true', async () => {
  const s = settings()
  await assert.rejects(() => tool(s, 'x_publish').execute({ text: 'hi' }), /confirm: true/)
})

test('x_publish refuses empty and over-long text before touching the network', async () => {
  const s = settings()
  await assert.rejects(() => tool(s, 'x_publish').execute({ text: '   ', confirm: true }), /empty text/)
  await assert.rejects(() => tool(s, 'x_publish').execute({ text: 'y'.repeat(400), confirm: true }), /limit 280/)
})

test('x_publish with confirm:true and no credential fails on the credential, never on the text', async () => {
  const s = settings()
  await assert.rejects(() => tool(s, 'x_publish').execute({ text: 'hello', confirm: true }), /no X user token/)
  rmSync(s.dir, { recursive: true, force: true })
})

test('x_thread length-checks EVERY post before sending any', async () => {
  const s = settings()
  await assert.rejects(
    () => tool(s, 'x_thread').execute({ posts: ['fine', 'y'.repeat(400)], confirm: true }),
    /post #2/,
  )
  await assert.rejects(() => tool(s, 'x_thread').execute({ posts: [], confirm: true }), /no posts/)
  rmSync(s.dir, { recursive: true, force: true })
})

test('x_thread refuses without confirm:true', async () => {
  const s = settings()
  await assert.rejects(() => tool(s, 'x_thread').execute({ posts: ['a'] }), /confirm: true/)
})

test('x_reply refuses money/contract wording and says it sent nothing', async () => {
  const s = settings()
  await assert.rejects(
    () => tool(s, 'x_reply').execute({ tweetId: '1', text: 'it costs $79', confirm: true }),
    /money, pricing, licensing or a contract[\s\S]*Nothing was sent/,
  )
  await assert.rejects(
    () => tool(s, 'x_reply').execute({ tweetId: '1', text: 'what is the price?', confirm: true }),
    /refused/,
  )
})

test('x_reply refuses an allowed reply only at the credential, proving the money guard is not over-broad', async () => {
  const s = settings()
  await assert.rejects(
    () => tool(s, 'x_reply').execute({ tweetId: '1', text: 'the transcript is real', confirm: true }),
    /no X user token/,
  )
  rmSync(s.dir, { recursive: true, force: true })
})

test('status reports credential presence but never the value', async () => {
  const s = settings()
  writeFileSync(s.value.envFile, 'X_BEARER_TOKEN=super-secret-value\nX_REFRESH_TOKEN=another-secret\n')
  const out = await tool(s, 'x_publisher_status').execute({})
  assert.equal(out.credentialPresent, true)
  assert.equal(out.refreshPresent, true)
  assert.equal(typeof out.provider.id, 'string')
  assert.ok(!JSON.stringify(out).includes('super-secret-value'), 'the token value must never appear in output')
  assert.ok(!JSON.stringify(out).includes('another-secret'))
  rmSync(s.dir, { recursive: true, force: true })
})

test('status reports absent credentials when the file is missing', async () => {
  const s = settings()
  const out = await tool(s, 'x_publisher_status').execute({})
  assert.equal(out.credentialPresent, false)
  assert.equal(out.refreshPresent, false)
  assert.equal(existsSync(s.value.auditFile), false, 'a read-only status call must not create the audit log')
})

test('an unknown provider is named with the choices, and nothing is generated', async () => {
  assert.throws(() => resolveProvider({}, 'nope'), /unknown provider "nope".*kie, higgsfield/s)
  const s = settings({ defaultProvider: 'higgsfield' })
  await assert.rejects(() => tool(s, 'x_media_generate').execute({ prompt: 'a card' }), /not implemented/)
  rmSync(s.dir, { recursive: true, force: true })
})

test('a config adapter replaces a builtin of the same name (bring your own vendor)', async () => {
  const s = settings({ providers: { kie: { generate: async ({ prompt }) => ({ generated: true, prompt }) } } })
  const out = await tool(s, 'x_media_generate').execute({ prompt: 'a card' })
  assert.equal(out.provider, 'kie')
  assert.equal(out.generated, true)
  assert.equal(readFileSync(s.value.auditFile, 'utf8').includes('media-generate'), true, 'every generation is audited')
  rmSync(s.dir, { recursive: true, force: true })
})

test('higgsfield is a refusal, not an invented endpoint', async () => {
  const provider = resolveProvider({}, 'higgsfield')
  assert.equal(provider.implemented, false)
  await assert.rejects(() => provider.generate({ prompt: 'x' }), /no adapter in this version/)
})

test('x_engagement fails on the credential, writes no state, and is never gated behind confirm', async () => {
  const s = settings()
  const engagementFile = join(s.dir, 'engagement.json')
  const t = tool({ ...s, value: { ...s.value, engagementFile } }, 'x_engagement')
  await assert.rejects(() => t.execute({}), /no X user token/)
  assert.equal(existsSync(engagementFile), false, 'a failed read must not leave a state file behind')
  // Read-only, so it needs no confirm — and it must not pretend to be a writer by demanding one.
  await assert.rejects(() => t.execute({ days: 1 }), /no X user token/)
  rmSync(s.dir, { recursive: true, force: true })
})
