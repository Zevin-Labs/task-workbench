// 金句轮换：日期种子 + 周期洗牌，保证一轮内不重复，且不写库。
import { TaskError, parseDate } from './contract.js'
import { QUOTE_MOODS } from './quote-contract.js'

const EPOCH_UTC = Date.UTC(2020, 0, 1)

/** 本地日期 → 从 2020-01-01 起的天数；用 UTC 计算避免夏令时。 */
export function quoteDayIndex(dateString) {
  const date = parseDate(dateString)
  if (!date) throw new TaskError('validation-error', '金句轮换日期不合法', 400)
  const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  return Math.floor((utc - EPOCH_UTC) / 86400000)
}

function fnv1a(text) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function mulberry32(seed) {
  let value = seed >>> 0
  return function random() {
    value += 0x6D2B79F5
    let t = value
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 稳定的 Fisher-Yates；同一 cycle 的洗牌顺序可复现。 */
export function seededShuffle(items, seed) {
  const result = items.slice()
  const random = mulberry32(seed)
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    const tmp = result[i]
    result[i] = result[j]
    result[j] = tmp
  }
  return result
}

function normalizePool(quotes, scene) {
  return (Array.isArray(quotes) ? quotes : [])
    .filter((quote) => quote && quote.active !== false)
    .filter((quote) => !scene || (Array.isArray(quote.moods) && quote.moods.includes(scene)))
    .slice()
    .sort((a, b) => (Number(a.order ?? a.id ?? 0) - Number(b.order ?? b.id ?? 0)))
}

/**
 * 每日/手动取句。
 * - 不传 scene：全池；传 scene：只在该场景池里取。
 * - offset：手动换一句的偏移，跨过一轮自动进入下一轮洗牌。
 * - 返回 reason=empty/no-scene 时 quote 为 null，调用方明确展示“没有”。
 */
export function pickQuoteForDay(quotes, dateString, { scene = '', offset = 0 } = {}) {
  const pool = normalizePool(quotes, scene)
  const total = pool.length
  const safeOffset = Number.isInteger(offset) && offset > 0 ? offset : 0
  if (total === 0) {
    return { quote: null, total: 0, scene: scene || '', offset: safeOffset, reason: scene ? 'no-scene' : 'empty' }
  }
  const day = quoteDayIndex(dateString)
  const slot = (day + safeOffset) % total
  // 以池签名做一次稳定洗牌：同一池子的顺序固定，跨周期不会在边界重复。
  const order = seededShuffle(pool, fnv1a(pool.map((quote) => String(quote.id ?? quote.order)).join('|')))
  return { quote: order[slot], total, scene: scene || '', offset: safeOffset, reason: 'ok' }
}

/** 管理页的场景覆盖：只统计启用中的金句。 */
export function quoteCoverage(quotes) {
  const coverage = {}
  for (const mood of QUOTE_MOODS) coverage[mood] = 0
  for (const quote of Array.isArray(quotes) ? quotes : []) {
    if (!quote || quote.active === false) continue
    for (const mood of Array.isArray(quote.moods) ? quote.moods : []) {
      if (Object.prototype.hasOwnProperty.call(coverage, mood)) coverage[mood] += 1
    }
  }
  return coverage
}
