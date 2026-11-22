import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchDatabase } from '../lib/host/db.js'
import { TaskService } from '../lib/host/service.js'
import { QuoteService } from '../lib/host/quote-service.js'
import { createRoutes } from '../lib/host/routes.js'

async function makeServer() {
  const root = await mkdtemp(join(tmpdir(), 'twb-quote-route-'))
  const now = () => new Date('2026-11-22T10:00:00')
  const settings = { dataRoot: join(root, 'data'), backupRetentionDays: 7 }
  const db = new WorkbenchDatabase({ settings, now })
  const service = new TaskService({ db, now })
  const quoteService = new QuoteService({ db, now })
  const server = http.createServer(createRoutes({ service, quoteService, version: '0.2.0-test' }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return {
    base: 'http://127.0.0.1:' + port + '/tw/api',
    async close() {
      await new Promise((resolve) => server.close(resolve))
      db.close()
      await rm(root, { recursive: true, force: true })
    },
  }
}

async function call(base, method, path, body, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const payload = await response.json()
  return { status: response.status, payload }
}

test('quote-routes: bootstrap 带 quotes，初始化后 CRUD/today/import 全链路', async (t) => {
  const env = await makeServer()
  t.after(() => env.close())
  const before = await call(env.base, 'GET', '/bootstrap')
  assert.equal(before.payload.data.initialized, false)
  assert.equal(before.payload.data.quotes.initialized, false)

  await call(env.base, 'POST', '/init', {})
  const created = await call(env.base, 'POST', '/quotes', {
    text: '允许一切发生，凡事发生必有利于我。',
    collection: '我的原则',
    attribution: '我的原则 · 第 9 条',
    moods: ['内耗', '迷茫'],
    tone: '接纳',
    requestId: 'quote-route-1',
  })
  assert.equal(created.status, 200)
  const quote = created.payload.data.quote
  assert.match(quote.id, /^Q-\d+$/)
  assert.equal(quote.text, '允许一切发生，凡事发生必有利于我。')
  assert.equal(created.payload.data.version, 1)

  const today = await call(env.base, 'GET', '/quotes/today')
  assert.equal(today.payload.data.quote.id, quote.id)

  const list = await call(env.base, 'GET', '/quotes?includeInactive=true')
  assert.equal(list.payload.data.quotes.length, 1)
  assert.equal(list.payload.data.coverage['内耗'], 1)

  const patched = await call(env.base, 'PATCH', '/quotes/' + quote.id, {
    changes: { active: false, text: '改后的句子' },
    baseVersion: created.payload.data.version,
  })
  assert.equal(patched.payload.data.quote.text, '改后的句子')
  assert.equal(patched.payload.data.quote.active, false)

  const imported = await call(env.base, 'POST', '/quotes/import', {
    text: '先做五分钟，再决定要不要继续。\n#拖延',
  })
  assert.equal(imported.payload.data.created, 1)
  assert.equal(imported.payload.data.version, 3)

  const removed = await call(env.base, 'DELETE', '/quotes/' + quote.id, { baseVersion: imported.payload.data.version })
  assert.equal(removed.payload.data.deleted.id, quote.id)
  assert.ok(removed.payload.data.backupPath.endsWith('.sqlite'))

  const after = await call(env.base, 'GET', '/bootstrap')
  assert.equal(after.payload.data.quotes.initialized, true)
  assert.equal(after.payload.data.quotes.counts.total, 1)
})

test('quote-routes: 结构化错误、未知方法、同源校验', async (t) => {
  const env = await makeServer()
  t.after(() => env.close())
  await call(env.base, 'POST', '/init', {})

  const invalid = await call(env.base, 'POST', '/quotes', { text: '' })
  assert.equal(invalid.status, 400)
  assert.equal(invalid.payload.error.code, 'validation-error')

  const missing = await call(env.base, 'GET', '/quotes/Q-999')
  assert.equal(missing.status, 404)

  const badMethod = await call(env.base, 'PUT', '/quotes')
  assert.equal(badMethod.status, 405)

  const unknown = await call(env.base, 'GET', '/quotes/nope')
  assert.equal(unknown.status, 404)

  const cross = await call(env.base, 'GET', '/quotes/today', undefined, { origin: 'https://evil.example' })
  assert.equal(cross.status, 403)
})
