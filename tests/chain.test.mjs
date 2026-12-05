/**
 * Continuity tests. The ledger decides which post a new post continues from, so its ordering rule is the thing that
 * has to be right: snowflake ids are decimal and monotonically increasing, and an out-of-order record must never make
 * the chain point at a post the reader has already scrolled past.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { readLedger, lastFor, record, projects, contextLine } from '../lib/chain.js'

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-x-chain-'))
  return { dir, file: join(dir, 'chains.json'), done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('a missing ledger reads empty instead of throwing', () => {
  const s = scratch()
  assert.deepEqual(readLedger(s.file).projects, {})
  assert.equal(lastFor(s.file, 'anything'), null)
  s.done()
})

test('a corrupt ledger reads empty — a broken chain must not block a publish', () => {
  const s = scratch()
  writeFileSync(s.file, '{not json')
  assert.deepEqual(readLedger(s.file).projects, {})
  s.done()
})

test('records accumulate per project and never mix projects', () => {
  const s = scratch()
  record(s.file, 'media-reader', { id: '100' })
  record(s.file, 'x-publisher', { id: '200' })
  record(s.file, 'media-reader', { id: '300' })
  assert.equal(readLedger(s.file).projects['media-reader'].posts.length, 2)
  assert.equal(lastFor(s.file, 'media-reader').id, '300')
  assert.equal(lastFor(s.file, 'x-publisher').id, '200')
  s.done()
})

test('the newest post is chosen by id order, not by insert order', () => {
  const s = scratch()
  record(s.file, 'p', { id: '2129310741014388801' })
  record(s.file, 'p', { id: '2129310695439180239' }) // older id recorded later
  assert.equal(lastFor(s.file, 'p').id, '2129310741014388801')
  s.done()
})

test('ids of different lengths compare numerically, not as strings', () => {
  const s = scratch()
  record(s.file, 'p', { id: '999' })
  record(s.file, 'p', { id: '1000' })
  assert.equal(lastFor(s.file, 'p').id, '1000', '1000 is newer than 999, though "1000" < "999" as text')
  s.done()
})

test('the same id twice is stored once — a retried publish cannot fork a chain', () => {
  const s = scratch()
  record(s.file, 'p', { id: '42', url: 'https://x.com/i/web/status/42' })
  record(s.file, 'p', { id: '42', url: 'https://x.com/i/web/status/42' })
  assert.equal(readLedger(s.file).projects['p'].posts.length, 1)
  s.done()
})

test('a url is derived when one is not given, and extras are kept', () => {
  const s = scratch()
  const entry = record(s.file, 'p', { id: '77', thread: '70', replyTo: '75', subject: 'a subject line' })
  assert.equal(entry.url, 'https://x.com/i/web/status/77')
  const stored = readLedger(s.file).projects['p'].posts[0]
  assert.equal(stored.thread, '70')
  assert.equal(stored.replyTo, '75')
  assert.equal(stored.at.length >= 20, true, 'a timestamp is written')
  s.done()
})

test('no project means no record — an untagged post must not pollute a chain', () => {
  const s = scratch()
  assert.equal(record(s.file, '', { id: '1' }), null)
  assert.equal(lastFor(s.file, ''), null)
  s.done()
})

test('projects() reports each chain with its newest post, newest activity first', () => {
  const s = scratch()
  record(s.file, 'a', { id: '100' })
  record(s.file, 'b', { id: '900', subject: 'newer project' })
  const rows = projects(s.file)
  assert.deepEqual(rows.map((r) => r.project), ['b', 'a'])
  assert.equal(rows[0].count, 1)
  assert.equal(rows[0].last.subject, 'newer project')
  s.done()
})

test('a context line is one line, carries the link, and is empty without a previous post', () => {
  assert.equal(contextLine(null), '')
  const line = contextLine({ url: 'https://x.com/i/web/status/9' })
  assert.equal(line, 'Earlier on this project: https://x.com/i/web/status/9')
  assert.equal(line.includes('\n'), false, 'the line must not break the post layout')
})

test('the ledger is human-readable JSON with a schema tag — it is state someone may have to inspect', () => {
  const s = scratch()
  record(s.file, 'p', { id: '5' })
  const raw = JSON.parse(readFileSync(s.file, 'utf8'))
  assert.equal(raw.schema, 'dsh-x-publisher/chains@1')
  assert.equal(Array.isArray(raw.projects.p.posts), true)
  s.done()
})
