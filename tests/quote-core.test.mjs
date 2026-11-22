import test from 'node:test'
import assert from 'node:assert/strict'
import {
  QUOTE_MOODS, normalizeQuoteCreateInput, normalizeQuoteUpdateChanges, publicQuote,
} from '../lib/core/quote-contract.js'
import { parseQuoteImport } from '../lib/core/quote-import.js'
import { pickQuoteForDay, quoteCoverage, quoteDayIndex } from '../lib/core/quote-rotate.js'

test('quote-contract: 新建校验、空白压缩、场景与语气', () => {
  const clean = normalizeQuoteCreateInput({
    text: '  允许一切发生，\n凡事发生必有利于我。  ',
    collection: ' 我的原则 ',
    attribution: ' 我的原则 · 第 9 条 ',
    moods: ['内耗', '内耗', '迷茫'],
    topics: ['接纳', '接纳'],
    tone: '接纳',
  })
  assert.equal(clean.text, '允许一切发生， 凡事发生必有利于我。')
  assert.deepEqual(clean.moods, ['内耗', '迷茫'])
  assert.deepEqual(clean.topics, ['接纳'])
  assert.equal(clean.active, true)
  assert.equal(clean.collection, '我的原则')
  assert.throws(() => normalizeQuoteCreateInput({ text: '' }), (error) => error.code === 'validation-error')
  assert.throws(() => normalizeQuoteCreateInput({ text: 'x', moods: ['不存在'] }), (error) => error.code === 'validation-error')
  assert.throws(() => normalizeQuoteCreateInput({ text: 'x', tone: '鸡血' }), (error) => error.code === 'validation-error')
  assert.throws(() => normalizeQuoteCreateInput({ text: 'x', sourceUrl: 'javascript:alert(1)' }), (error) => error.code === 'validation-error')
})

test('quote-contract: 编辑只处理显式字段', () => {
  assert.deepEqual(normalizeQuoteUpdateChanges({}), {})
  assert.deepEqual(normalizeQuoteUpdateChanges({ active: false }), { active: false })
  assert.deepEqual(normalizeQuoteUpdateChanges({ moods: ['疲惫'] }), { moods: ['疲惫'] })
  assert.equal(Object.prototype.hasOwnProperty.call(normalizeQuoteUpdateChanges({}), 'text'), false)
})

test('quote-rotate: 同一日期稳定，周期内不重复，offset 可跨轮', () => {
  const quotes = Array.from({ length: 7 }, (_, index) => ({
    id: 'Q-' + (index + 1), order: index + 1, active: true, text: 'q' + index, moods: ['内耗'],
  }))
  const first = pickQuoteForDay(quotes, '2026-11-22')
  const again = pickQuoteForDay(quotes, '2026-11-22')
  assert.equal(first.quote.id, again.quote.id)
  const seen = new Set()
  for (let i = 0; i < 7; i += 1) {
    const day = '2026-11-' + String(10 + i).padStart(2, '0')
    seen.add(pickQuoteForDay(quotes, day).quote.id)
  }
  assert.equal(seen.size, 7)
  const next = pickQuoteForDay(quotes, '2026-11-22', { offset: 1 })
  assert.notEqual(next.quote.id, first.quote.id)
  const crossed = pickQuoteForDay(quotes, '2026-11-22', { offset: 7 })
  assert.equal(crossed.quote.id, first.quote.id)
  assert.ok(quoteDayIndex('2026-11-22') > 0)
})

test('quote-rotate: 场景过滤、空池与覆盖统计', () => {
  const quotes = [
    { id: 'Q-1', order: 1, active: true, moods: ['内耗'] },
    { id: 'Q-2', order: 2, active: true, moods: ['拖延'] },
    { id: 'Q-3', order: 3, active: false, moods: ['内耗'] },
  ]
  const result = pickQuoteForDay(quotes, '2026-11-22', { scene: '拖延' })
  assert.equal(result.total, 1)
  assert.equal(result.quote.id, 'Q-2')
  assert.equal(pickQuoteForDay(quotes, '2026-11-22', { scene: '空' }).reason, 'no-scene')
  assert.equal(pickQuoteForDay([], '2026-11-22').reason, 'empty')
  const coverage = quoteCoverage(quotes)
  assert.equal(coverage['内耗'], 1)
  assert.equal(coverage['拖延'], 1)
  assert.equal(coverage['空'], 0)
  assert.deepEqual(Object.keys(coverage).sort(), QUOTE_MOODS.slice().sort())
})

test('quote-import: 正文、出处、场景、主题、分组、备注', () => {
  const parsed = parseQuoteImport([
    '允许一切发生，凡事发生必有利于我。',
    '—— 我的原则 · 第 9 条',
    '#内耗 #迷茫 #接纳',
    '[我的原则]',
    '备注：作为视角，不作事实保证。',
    '',
    '先做五分钟，再决定要不要继续。',
    '#拖延',
  ].join('\n'))
  assert.equal(parsed.errors.length, 0)
  assert.equal(parsed.quotes.length, 2)
  assert.equal(parsed.quotes[0].text, '允许一切发生，凡事发生必有利于我。')
  assert.deepEqual(parsed.quotes[0].moods, ['内耗', '迷茫'])
  assert.deepEqual(parsed.quotes[0].topics, ['接纳'])
  assert.equal(parsed.quotes[0].collection, '我的原则')
  assert.equal(parsed.quotes[0].attribution, '我的原则 · 第 9 条')
  assert.equal(parsed.quotes[0].note, '作为视角，不作事实保证。')
  assert.deepEqual(parsed.quotes[1].moods, ['拖延'])
})

test('quote-import: 空块被忽略，没有正文的块报错', () => {
  const parsed = parseQuoteImport('---\n\n#内耗\n\n正常一句\n#迷茫')
  assert.equal(parsed.quotes.length, 1)
  assert.equal(parsed.errors.length, 1)
  assert.match(parsed.errors[0].message, /没有正文/)
})
