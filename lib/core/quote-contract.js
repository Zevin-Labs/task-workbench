// 金句域共享契约：场景、语气、字段校验与公开形状。
// UI / HTTP / 本地导入共用；不依赖数据库与 React。
import { TaskError } from './contract.js'

export const QUOTE_MOODS = ['疲惫', '内耗', '迷茫', '拖延', '忙乱', '低落', '烦躁', '空', '孤独']
export const QUOTE_TONES = ['安抚', '校准', '推动', '接纳', '庆祝']
export const QUOTE_COLLECTION_SUGGESTIONS = ['我的原则', '毛选', '一堂', '其他']

export const QUOTE_TEXT_MAX = 200
export const QUOTE_COLLECTION_MAX = 40
export const QUOTE_ATTRIBUTION_MAX = 200
export const QUOTE_SOURCE_URL_MAX = 500
export const QUOTE_TOPICS_MAX = 12
export const QUOTE_TOPIC_MAX = 20
export const QUOTE_NOTE_MAX = 500
export const QUOTE_ID_RE = /^Q-[1-9]\d*$/

export function isQuoteMood(value) {
  return typeof value === 'string' && QUOTE_MOODS.includes(value)
}

export function isQuoteTone(value) {
  return typeof value === 'string' && QUOTE_TONES.includes(value)
}

export function assertQuoteId(value) {
  if (typeof value !== 'string' || !QUOTE_ID_RE.test(value)) {
    throw new TaskError('validation-error', '金句 ID 必须是 Q-1 这样的格式', 400)
  }
  return value
}

/** 金句条永远单行：换行/连续空白压成一个空格。 */
export function normalizeQuoteText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function textField(value, { name, max, required = false }) {
  const text = String(value ?? '').trim()
  if (required && text === '') throw new TaskError('validation-error', name + '不能为空', 400)
  if (text.length > max) throw new TaskError('validation-error', name + '最多 ' + max + ' 个字符', 400)
  return text
}

function listField(value, { name, maxItems, itemMax = 0, allowed = null }) {
  const raw = typeof value === 'string'
    ? value.split(/[，,、\s]+/)
    : Array.isArray(value) ? value : []
  const result = []
  for (const item of raw) {
    const text = String(item ?? '').trim()
    if (text === '') continue
    if (allowed && !allowed.includes(text)) {
      throw new TaskError('validation-error', name + '包含不支持的取值：' + text, 400)
    }
    if (itemMax && text.length > itemMax) {
      throw new TaskError('validation-error', name + '单项最多 ' + itemMax + ' 个字符', 400)
    }
    if (!result.includes(text)) result.push(text)
  }
  if (result.length > maxItems) throw new TaskError('validation-error', name + '最多 ' + maxItems + ' 项', 400)
  return result
}

function sourceUrlField(value) {
  const text = textField(value, { name: '来源链接', max: QUOTE_SOURCE_URL_MAX })
  if (text === '') return ''
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    throw new TaskError('validation-error', '来源链接不是合法 URL', 400)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TaskError('validation-error', '来源链接只支持 http/https', 400)
  }
  return text
}

/** 新建：返回可直接写库的完整字段。moods 允许为空，但空场景不会进入今日轮换。 */
export function normalizeQuoteCreateInput(input = {}) {
  return {
    text: textField(normalizeQuoteText(input.text), { name: '金句正文', max: QUOTE_TEXT_MAX, required: true }),
    collection: textField(input.collection, { name: '来源分组', max: QUOTE_COLLECTION_MAX }),
    attribution: textField(input.attribution, { name: '出处', max: QUOTE_ATTRIBUTION_MAX }),
    sourceUrl: sourceUrlField(input.sourceUrl ?? input.source_url),
    moods: listField(input.moods, { name: '场景', maxItems: QUOTE_MOODS.length, allowed: QUOTE_MOODS }),
    topics: listField(input.topics, { name: '主题', maxItems: QUOTE_TOPICS_MAX, itemMax: QUOTE_TOPIC_MAX }),
    tone: (() => {
      const text = textField(input.tone, { name: '语气', max: 20 })
      if (text !== '' && !isQuoteTone(text)) throw new TaskError('validation-error', '语气不在支持范围内', 400)
      return text
    })(),
    note: textField(input.note, { name: '备注', max: QUOTE_NOTE_MAX }),
    active: input.active !== false,
  }
}

/** 编辑：只返回显式传入的字段；不做“补默认值”。 */
export function normalizeQuoteUpdateChanges(input = {}) {
  const changes = {}
  if (input.text !== undefined) {
    changes.text = textField(normalizeQuoteText(input.text), { name: '金句正文', max: QUOTE_TEXT_MAX, required: true })
  }
  if (input.collection !== undefined) changes.collection = textField(input.collection, { name: '来源分组', max: QUOTE_COLLECTION_MAX })
  if (input.attribution !== undefined) changes.attribution = textField(input.attribution, { name: '出处', max: QUOTE_ATTRIBUTION_MAX })
  if (input.sourceUrl !== undefined || input.source_url !== undefined) {
    changes.sourceUrl = sourceUrlField(input.sourceUrl ?? input.source_url)
  }
  if (input.moods !== undefined) changes.moods = listField(input.moods, { name: '场景', maxItems: QUOTE_MOODS.length, allowed: QUOTE_MOODS })
  if (input.topics !== undefined) changes.topics = listField(input.topics, { name: '主题', maxItems: QUOTE_TOPICS_MAX, itemMax: QUOTE_TOPIC_MAX })
  if (input.tone !== undefined) {
    const text = textField(input.tone, { name: '语气', max: 20 })
    if (text !== '' && !isQuoteTone(text)) throw new TaskError('validation-error', '语气不在支持范围内', 400)
    changes.tone = text
  }
  if (input.note !== undefined) changes.note = textField(input.note, { name: '备注', max: QUOTE_NOTE_MAX })
  if (input.active !== undefined) changes.active = input.active !== false
  return changes
}

export function parseJsonArray(value) {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || value.trim() === '') return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function publicQuote(row) {
  return {
    id: 'Q-' + Number(row.id),
    text: row.text,
    collection: row.collection ?? '',
    attribution: row.attribution ?? '',
    sourceUrl: row.source_url ?? '',
    moods: parseJsonArray(row.moods),
    topics: parseJsonArray(row.topics),
    tone: row.tone ?? '',
    note: row.note ?? '',
    active: Number(row.active) === 1,
    created: row.created,
    updated: row.updated,
    order: Number(row.id),
  }
}
