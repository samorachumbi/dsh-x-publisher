/**
 * Pure-function tests. These are the guards, so they are tested as guards: each case names the input the code
 * must refuse, and `touchesMoney` reproduces the exact defect the first version shipped.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { authRefused, classifyReply, countedLength, newerId, readEnvFile, splitThread, touchesMoney } from '../lib/pure.js'

test('a URL counts as 23 characters, as X charges it', () => {
  const text = 'text https://example.com/a/very/long/path/that/would/otherwise/be/long'
  assert.equal(countedLength(text), 'text '.length + 23)
})

test('counted length crosses 280 only when X would refuse it', () => {
  assert.ok(countedLength('x'.repeat(281)) > 280)
  assert.ok(countedLength('x'.repeat(280)) <= 280)
  // A 220-character link only costs 23, so 250 characters of text plus that link still fits.
  const longLink = 'https://example.com/' + 'a'.repeat(200)
  assert.ok(countedLength('x'.repeat(250) + ' ' + longLink) <= 280)
  assert.ok(countedLength('x'.repeat(260) + ' ' + longLink) > 280)
})

test('**n/N** markers split a markdown thread and drop the title line', () => {
  const md = '# Title\n\n**1/3**\nfirst\n\n**2/3**\nsecond\n\n**3/3**\nthird'
  assert.deepEqual(splitThread(md), ['first', 'second', 'third'])
})

test('a thread with no markers is one post, not zero', () => {
  assert.deepEqual(splitThread('just one post'), ['just one post'])
  assert.deepEqual(splitThread(''), [])
})

test('env parsing accepts export and bare KEY=VALUE, strips quotes, ignores junk', () => {
  const dir = join(tmpdir(), `dsh-x-publisher-env-${process.pid}-${Date.now()}`)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'publish.env')
  writeFileSync(file, 'export X_BEARER_TOKEN="abc"\n# comment\nKIE_API_KEY=def\n\nbroken\n=\nKEEP=a=b\n')
  assert.deepEqual(readEnvFile(file), { X_BEARER_TOKEN: 'abc', KIE_API_KEY: 'def', KEEP: 'a=b' })
  rmSync(dir, { recursive: true, force: true })
})

test('a missing env file reads as empty, not as a crash', () => {
  assert.deepEqual(readEnvFile('/nonexistent/publish.env'), {})
  assert.deepEqual(readEnvFile(undefined), {})
})

/**
 * THE DEFECT THIS GUARD WAS BORN FROM. The first money regex was
 *   /\b(price|pricing|cost|discount|refund|invoice|licen[cs]e fee|contract|sla|kes|ksh|usd|\$)\b/i
 * and `\b` cannot sit next to `$`, so a dollar amount never matched:
 *   "it costs $79"  → LET THROUGH
 *   "what is the price?" → BLOCKED
 * That asymmetry is why `touchesMoney` exists as an exported, separately tested function.
 */
test('touchesMoney catches every money/contract input, including the ones the first version let through', () => {
  const mustRefuse = [
    'it costs $79', '$79', 'a $ 5 fee', 'KSh 10,000', 'Kshs. 5000', 'USD 20', 'KES 500',
    'our licence is annual', 'sign the contract', 'what is the price?', 'the fee', 'refund?',
    'per-month retainer', 'our subscription', 'quote me',
  ]
  for (const text of mustRefuse) {
    assert.equal(touchesMoney(text), true, `must be refused: ${JSON.stringify(text)}`)
  }
})

test('touchesMoney does not block ordinary technical replies', () => {
  const mustAllow = [
    'the plugin reads images on a text-only model',
    'free to install, no signup',
    'see the docs at https://example.com/dsh-x-publisher/docs',
    'nice work on the transcript',
    'it feeds the text back to the model',
    'works offline on this machine',
    'the harness is at 127.0.0.1:3080',
  ]
  for (const text of mustAllow) {
    assert.equal(touchesMoney(text), false, `must be allowed: ${JSON.stringify(text)}`)
  }
})

test('an auth refusal is recognised in the status X actually sends', () => {
  // The exact defect: an unusable access token answers 403 "Unsupported Authentication ... Application-Only",
  // so a refresh trigger written as `status === 401` never fires for the failure it exists to fix.
  const staleBearer = JSON.stringify({
    title: 'Unsupported Authentication',
    detail: 'Authenticating with OAuth 2.0 Application-Only is forbidden for this endpoint.',
    status: 403,
  })
  assert.equal(authRefused(403, staleBearer), true, 'a dead bearer must trigger a refresh')
  assert.equal(authRefused(401, '{"title":"Unauthorized"}'), true, 'a plain 401 must still trigger one')
})

test('a 403 that is not an auth refusal must not burn a token rotation', () => {
  // Rotating the pair cannot grant a missing scope, and burning a rotation on it is how a working credential dies.
  assert.equal(authRefused(403, '{"title":"Forbidden","detail":"Your app is not permitted"}'), false)
  assert.equal(authRefused(403, ''), false)
  assert.equal(authRefused(500, '{"title":"Internal Server Error"}'), false)
  assert.equal(authRefused(429, '{"title":"Too Many Requests"}'), false)
})

test('a price question is money however the buyer phrases it', () => {
  // "How much is it?" is the most common way a price is asked, and it was NOT in touchesMoney while the Python
  // campaign engine already had it — so x_reply would have answered a price question without the operator.
  for (const text of ['How much is it?', 'how much for a licence?', '$20 seems fine', '€15 works', 'KES 1000 ok',
    'what is the per seat price', 'budget?', 'any discount?']) {
    assert.equal(touchesMoney(text), true, `${JSON.stringify(text)} must read as money`)
    assert.equal(classifyReply(text), 'money')
  }
})

test('classifyReply puts the classes in the order that decides who answers', () => {
  assert.equal(classifyReply('Does this work on a call recording?'), 'question')
  assert.equal(classifyReply('It crashed twice on upload'), 'defect')
  assert.equal(classifyReply('Interested — how do I get it?'), 'interested')
  assert.equal(classifyReply('We already have something for this'), 'objection')
  assert.equal(classifyReply('Nice work, this is useful'), 'comment', 'praise is not a question')
  assert.equal(classifyReply(''), 'comment')
  // spam outranks everything: a phishing mention must not arrive looking like a lead
  assert.equal(classifyReply('Visit the reward desk to claim your allocation'), 'spam')
  assert.equal(classifyReply('Airdrop: claim your price allocation'), 'spam')
})

test('newerId orders snowflake ids without losing precision, and never rewinds', () => {
  assert.equal(newerId('2129310741014388801', '2129310695439180239'), true)
  assert.equal(newerId('2129310695439180239', '2129310695439180239'), false, 'equal is not newer')
  assert.equal(newerId('2128853522946953558', '2129310695439180239'), false)
  assert.equal(newerId('2130000000000000000', '2129999999999999999'), true, 'length growth is newer')
  assert.equal(newerId('1', null), true, 'no cursor means everything is new')
  assert.equal(newerId('', '2129310695439180239'), false)
  assert.equal(newerId(null, null), false)
  // 2129310695439180239 exceeds Number.MAX_SAFE_INTEGER: comparing as numbers would call these equal
  assert.equal(newerId('2129310695439180240', '2129310695439180239'), true)
})
