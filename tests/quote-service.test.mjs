import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchDatabase } from '../lib/host/db.js'
import { QuoteService } from '../lib/host/quote-service.js'
import { userActor } from '../lib/host/service.js'

async function makeEnv({ now = '2026-11-22T10:00:00', initialized = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'twb-quote-'))
  let current = new Date(now)
  const settings = { dataRoot: join(root, 'data'), backupRetentionDays: 7 }
  const nowFn = () => current
  const db = new WorkbenchDatabase({ settings, now: nowFn })
  if (initialized) db.init()
  const service = new QuoteService({ db, now: nowFn })
  const env = {
    root, db, service,
    setNow: (value) => { current = new Date(value) },
    query(sql, ...params) { return db.ensureInitialized().prepare(sql).all(...params) },
    one(sql, ...params) { return db.ensureInitialized().prepare(sql).get(...params) },
    async cleanup() {
      db.close()
      await rm(root, { recursive: true, force: true })
    },
  }
  return env
}

const agent = { kind: 'agent', id: 'agent:quote-test' }

test('quote-service: 空库 bootstrap、创建、今日一句与覆盖', async (t) => {
  const env = await makeEnv()
  t.after(env.cleanup)
  const before = await env.service.bootstrap()
  assert.equal(before.initialized, true)
  assert.deepEqual(before.counts, { total: 0, active: 0 })
  assert.equal(before.coverage['内耗'], 0)

  const created = await env.service.create({
    text: '  允许一切发生，\n凡事发生必有利于我。 ',
    collection: '我的原则',
    attribution: '我的原则 · 第 9 条',
    moods: ['内耗', '迷茫'],
    topics: ['接纳'],
    tone: '接纳',
  }, userActor())
  assert.match(created.quote.id, /^Q-\d+$/)
  assert.equal(created.quote.text, '允许一切发生， 凡事发生必有利于我。')
  assert.equal(created.version, 1)

  const today = await env.service.today({})
  assert.equal(today.quote.id, created.quote.id)
  assert.equal(today.reason, 'ok')
  assert.equal(today.coverage['内耗'], 1)

  const none = await env.service.today({ scene: '拖延' })
  assert.equal(none.quote, null)
  assert.equal(none.reason, 'no-scene')

  const after = await env.service.bootstrap()
  assert.deepEqual(after.counts, { total: 1, active: 1 })
  assert.equal(after.version, 1)
})

test('quote-service: 编辑、版本冲突、停用与筛选', async (t) => {
  const env = await makeEnv()
  t.after(env.cleanup)
  const created = await env.service.create({ text: '第一句', moods: ['内耗'] }, userActor())
  const updated = await env.service.update(created.quote.id, {
    changes: { text: '第一句改', active: false, moods: ['疲惫'] },
    baseVersion: created.version,
  }, userActor())
  assert.equal(updated.quote.text, '第一句改')
  assert.equal(updated.quote.active, false)
  assert.equal(updated.version, 2)

  await assert.rejects(
    env.service.update(created.quote.id, { changes: { text: '旧版本' }, baseVersion: created.version }, userActor()),
    (error) => error.code === 'external-change',
  )
  const inactive = await env.service.list({ includeInactive: false })
  assert.equal(inactive.quotes.length, 0)
  const all = await env.service.list({ includeInactive: true, scene: '疲惫' })
  assert.equal(all.quotes.length, 1)
  assert.equal(all.counts.total, 1)
})

test('quote-service: 只允许人写，AI 被拒绝', async (t) => {
  const env = await makeEnv()
  t.after(env.cleanup)
  await assert.rejects(
    env.service.create({ text: 'AI 写的' }, agent),
    (error) => error.code === 'permission-denied',
  )
  await assert.rejects(
    env.service.import({ quotes: [{ text: 'AI 批量' }] }, agent),
    (error) => error.code === 'permission-denied',
  )
})

test('quote-service: 批量导入解析、去重、错误条目与版本', async (t) => {
  const env = await makeEnv()
  t.after(env.cleanup)
  const first = await env.service.import({
    text: '允许一切发生。\n—— 我的原则\n#内耗 #接纳\n\n先做五分钟。\n#拖延',
  }, userActor())
  assert.equal(first.created, 2)
  assert.equal(first.skipped, 0)
  assert.equal(first.errors.length, 0)
  assert.equal(first.version, 1)

  const second = await env.service.import({
    quotes: [
      { text: '允许一切发生。', attribution: '我的原则' },
      { text: '新的一句。', moods: ['空'] },
      { text: '', moods: ['空'] },
    ],
  }, { kind: 'user', id: 'user' })
  assert.equal(second.created, 1)
  assert.equal(second.skipped, 1)
  assert.equal(second.errors.length, 1)
  assert.equal(second.version, 2)

  const list = await env.service.list({ includeInactive: true })
  assert.equal(list.quotes.length, 3)
  assert.equal(list.quotes.find((quote) => quote.text === '新的一句。').moods[0], '空')
})

test('quote-service: 硬删除前备份，删除后版本递增', async (t) => {
  const env = await makeEnv()
  t.after(env.cleanup)
  const created = await env.service.create({ text: '要删除的句子', moods: ['低落'] }, userActor())
  const removed = await env.service.remove(created.quote.id, { baseVersion: created.version }, userActor())
  assert.equal(removed.deleted.id, created.quote.id)
  assert.ok(removed.backupPath.endsWith('.sqlite'))
  assert.equal(removed.version, 2)
  const list = await env.service.list({ includeInactive: true })
  assert.equal(list.quotes.length, 0)
  assert.ok(env.one('SELECT COUNT(*) AS n FROM write_log').n >= 2)
})
