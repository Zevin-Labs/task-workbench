// QuoteService：金句库的唯一读写网关（UI 走 /tw/api/quotes*；无 AI 工具）。
// 写入走 SQLite 同步短事务：版本校验 → 数据变更 → write_log 审计 → 版本递增。
// 权限：金句是人工策展内容，只允许 user actor 写；AI 没有金句工具。
import { TaskError, todayStr } from '../core/contract.js'
import {
  QUOTE_COLLECTION_SUGGESTIONS, QUOTE_MOODS, QUOTE_TONES, QUOTE_ID_RE,
  normalizeQuoteCreateInput, normalizeQuoteUpdateChanges, publicQuote,
} from '../core/quote-contract.js'
import { parseQuoteImport } from '../core/quote-import.js'
import { pickQuoteForDay, quoteCoverage } from '../core/quote-rotate.js'
import { WriteGateway, normalizeError } from './gateway.js'

const INSERT_SQL = 'INSERT INTO quotes (text, collection, attribution, source_url, moods, topics, tone, note, active, created, updated) ' +
  'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'

function rowToQuote(row) {
  return publicQuote(row)
}

function loadQuotes(db) {
  return db.prepare('SELECT * FROM quotes ORDER BY id').all().map(rowToQuote)
}

function quoteIdOf(quoteId) {
  if (typeof quoteId !== 'string' || !QUOTE_ID_RE.test(quoteId)) {
    throw new TaskError('validation-error', '金句 ID 必须是 Q-1 这样的格式', 400)
  }
  return Number(quoteId.slice(2))
}

function quoteAudit(quote) {
  return {
    id: quote.id,
    text: quote.text,
    collection: quote.collection,
    attribution: quote.attribution,
    moods: quote.moods,
    active: quote.active,
  }
}

function emptyCounts() {
  return { total: 0, active: 0 }
}

function zeroCoverage() {
  const coverage = {}
  for (const mood of QUOTE_MOODS) coverage[mood] = 0
  return coverage
}

function countsOf(quotes) {
  return {
    total: quotes.length,
    active: quotes.filter((quote) => quote.active).length,
  }
}

function assertHuman(actor) {
  if (actor?.kind !== 'user') {
    throw new TaskError('permission-denied', '金句只能由人管理，AI 不能执行', 403)
  }
}

function duplicateKey(text, attribution) {
  return String(text ?? '').replace(/\s+/g, ' ').trim() + '\u0000' + String(attribution ?? '').trim()
}

export class QuoteService extends WriteGateway {
  constructor({ db, now = () => new Date(), logger = null }) {
    super({ db, now, logger })
  }

  // ── 读取 ────────────────────────────────────────────────────────────────
  emptyBootstrap() {
    return {
      initialized: false,
      version: 0,
      counts: emptyCounts(),
      coverage: zeroCoverage(),
      lastUpdated: null,
      moods: QUOTE_MOODS,
      tones: QUOTE_TONES,
      collections: QUOTE_COLLECTION_SUGGESTIONS,
    }
  }

  async bootstrap() {
    try {
      if (!this.db.isInitialized()) return this.emptyBootstrap()
      const db = this.db.ensureInitialized()
      const quotes = loadQuotes(db)
      const last = db.prepare('SELECT MAX(updated) AS last FROM quotes').get()
      return {
        initialized: true,
        version: this.db.readVersion('quotes', db),
        counts: countsOf(quotes),
        coverage: quoteCoverage(quotes),
        lastUpdated: last?.last ?? null,
        moods: QUOTE_MOODS,
        tones: QUOTE_TONES,
        collections: QUOTE_COLLECTION_SUGGESTIONS,
      }
    } catch (error) {
      throw normalizeError(error)
    }
  }

  async list({ includeInactive = true, scene = '', collection = '', q = '' } = {}) {
    try {
      if (!this.db.isInitialized()) {
        return { quotes: [], counts: emptyCounts(), coverage: zeroCoverage(), version: 0 }
      }
      const db = this.db.ensureInitialized()
      const keyword = String(q ?? '').trim().toLowerCase()
      const allQuotes = loadQuotes(db)
      let quotes = allQuotes
      if (!includeInactive) quotes = quotes.filter((quote) => quote.active)
      if (scene) quotes = quotes.filter((quote) => quote.moods.includes(scene))
      if (collection) quotes = quotes.filter((quote) => quote.collection === collection)
      if (keyword) {
        quotes = quotes.filter((quote) => (
          quote.text.toLowerCase().includes(keyword)
          || quote.attribution.toLowerCase().includes(keyword)
          || quote.collection.toLowerCase().includes(keyword)
        ))
      }
      return {
        quotes,
        counts: countsOf(allQuotes),
        filtered: quotes.length,
        coverage: quoteCoverage(allQuotes),
        version: this.db.readVersion('quotes', db),
      }
    } catch (error) {
      throw normalizeError(error)
    }
  }

  async get(quoteId) {
    try {
      const id = quoteIdOf(quoteId)
      if (!this.db.isInitialized()) throw new TaskError('not-found', '金句 ' + quoteId + ' 不存在', 404)
      const db = this.db.ensureInitialized()
      const row = db.prepare('SELECT * FROM quotes WHERE id = ?').get(id)
      if (!row) throw new TaskError('not-found', '金句 ' + quoteId + ' 不存在', 404)
      return { quote: rowToQuote(row), version: this.db.readVersion('quotes', db) }
    } catch (error) {
      throw normalizeError(error)
    }
  }

  /** 今日一句：只读，不写 lastShown；scene/offset 由 UI 传入。 */
  async today({ scene = '', offset = 0 } = {}) {
    try {
      if (!this.db.isInitialized()) {
        return { quote: null, total: 0, coverage: zeroCoverage(), scene: '', offset: 0, reason: 'uninitialized' }
      }
      if (scene && !QUOTE_MOODS.includes(scene)) {
        throw new TaskError('validation-error', '场景不在支持范围内', 400)
      }
      const numericOffset = Number(offset)
      if (!Number.isInteger(numericOffset) || numericOffset < 0 || numericOffset > 10000) {
        throw new TaskError('validation-error', 'offset 必须是非负整数', 400)
      }
      const db = this.db.ensureInitialized()
      const quotes = loadQuotes(db).filter((quote) => quote.active)
      const result = pickQuoteForDay(quotes, todayStr(this.now()), { scene, offset: numericOffset })
      return { ...result, coverage: quoteCoverage(quotes) }
    } catch (error) {
      throw normalizeError(error)
    }
  }

  // ── 写入 ────────────────────────────────────────────────────────────────
  async create(input, actor, { requestId } = {}) {
    assertHuman(actor)
    return this.writeOp(requestId, () => {
      try {
        const clean = normalizeQuoteCreateInput(input)
        const today = todayStr(this.now())
        return this.db.transaction((db) => {
          this.db.checkVersion(db, 'quotes', input?.baseVersion)
          const inserted = db.prepare(INSERT_SQL).run(
            clean.text,
            clean.collection,
            clean.attribution,
            clean.sourceUrl,
            JSON.stringify(clean.moods),
            JSON.stringify(clean.topics),
            clean.tone,
            clean.note,
            clean.active ? 1 : 0,
            today,
            today,
          )
          const quote = rowToQuote(db.prepare('SELECT * FROM quotes WHERE id = ?').get(Number(inserted.lastInsertRowid)))
          this.db.audit(db, { actor, op: 'quote-create', domain: 'quote', target: quote.id, detail: { after: quoteAudit(quote) } })
          const version = this.db.bumpVersion(db, 'quotes')
          return { quote, version }
        })
      } catch (error) {
        throw normalizeError(error)
      }
    })
  }

  async update(quoteId, input, actor, { requestId } = {}) {
    assertHuman(actor)
    return this.writeOp(requestId, () => {
      try {
        const id = quoteIdOf(quoteId)
        const changes = normalizeQuoteUpdateChanges(input?.changes ?? input ?? {})
        if (Object.keys(changes).length === 0) {
          throw new TaskError('validation-error', '没有需要修改的字段', 400)
        }
        const today = todayStr(this.now())
        return this.db.transaction((db) => {
          this.db.checkVersion(db, 'quotes', input?.baseVersion)
          const row = db.prepare('SELECT * FROM quotes WHERE id = ?').get(id)
          if (!row) throw new TaskError('not-found', '金句 ' + quoteId + ' 不存在', 404)
          const existing = rowToQuote(row)
          const next = { ...existing, ...changes }
          db.prepare('UPDATE quotes SET text = ?, collection = ?, attribution = ?, source_url = ?, moods = ?, topics = ?, tone = ?, note = ?, active = ?, updated = ? WHERE id = ?')
            .run(
              next.text,
              next.collection,
              next.attribution,
              next.sourceUrl,
              JSON.stringify(next.moods),
              JSON.stringify(next.topics),
              next.tone,
              next.note,
              next.active ? 1 : 0,
              today,
              id,
            )
          const quote = rowToQuote(db.prepare('SELECT * FROM quotes WHERE id = ?').get(id))
          this.db.audit(db, {
            actor,
            op: 'quote-update',
            domain: 'quote',
            target: quote.id,
            detail: { before: quoteAudit(existing), after: quoteAudit(quote) },
          })
          const version = this.db.bumpVersion(db, 'quotes')
          return { quote, version }
        })
      } catch (error) {
        throw normalizeError(error)
      }
    })
  }

  async remove(quoteId, input, actor, { requestId } = {}) {
    assertHuman(actor)
    return this.writeOp(requestId, () => {
      try {
        const id = quoteIdOf(quoteId)
        const db = this.db.ensureInitialized()
        const row = db.prepare('SELECT * FROM quotes WHERE id = ?').get(id)
        if (!row) throw new TaskError('not-found', '金句 ' + quoteId + ' 不存在', 404)
        const existing = rowToQuote(row)
        this.db.checkVersion(db, 'quotes', input?.baseVersion)
        const backupPath = this.db.backup({
          reason: 'quotes',
          verify: (backupDb) => Boolean(backupDb.prepare('SELECT 1 AS present FROM quotes WHERE id = ?').get(id)),
        })
        return this.db.transaction((tx) => {
          this.db.checkVersion(tx, 'quotes', input?.baseVersion)
          const current = tx.prepare('SELECT * FROM quotes WHERE id = ?').get(id)
          if (!current) throw new TaskError('not-found', '金句 ' + quoteId + ' 不存在', 404)
          tx.prepare('DELETE FROM quotes WHERE id = ?').run(id)
          this.db.audit(tx, {
            actor,
            op: 'quote-delete',
            domain: 'quote',
            target: existing.id,
            detail: { before: quoteAudit(existing), backupPath },
          })
          const version = this.db.bumpVersion(tx, 'quotes')
          return { deleted: { id: existing.id, text: existing.text }, version, backupPath }
        })
      } catch (error) {
        throw normalizeError(error)
      }
    })
  }

  /**
   * 批量导入：支持 { text } 纯文本块，或 { quotes: [...] } 结构化数组。
   * 无效条目进 errors，不因一条坏数据放弃整批；重复按 text+attribution 跳过。
   */
  async import(input, actor, { requestId } = {}) {
    assertHuman(actor)
    return this.writeOp(requestId, () => {
      try {
        const raw = input?.text !== undefined
          ? parseQuoteImport(input.text)
          : {
            quotes: Array.isArray(input?.quotes) ? input.quotes : [],
            errors: Array.isArray(input?.quotes) ? [] : [{ block: 0, message: 'quotes 必须是数组' }],
          }
        const valid = []
        const errors = raw.errors.slice()
        raw.quotes.forEach((item, index) => {
          try {
            valid.push(normalizeQuoteCreateInput(item))
          } catch (error) {
            errors.push({ block: index + 1, message: error?.message || String(error) })
          }
        })
        const today = todayStr(this.now())
        return this.db.transaction((db) => {
          this.db.checkVersion(db, 'quotes', input?.baseVersion)
          const existing = new Set(loadQuotes(db).map((quote) => duplicateKey(quote.text, quote.attribution)))
          const created = []
          const skipped = []
          for (const item of valid) {
            const key = duplicateKey(item.text, item.attribution)
            if (existing.has(key)) { skipped.push(item.text); continue }
            existing.add(key)
            const inserted = db.prepare(INSERT_SQL).run(
              item.text,
              item.collection,
              item.attribution,
              item.sourceUrl,
              JSON.stringify(item.moods),
              JSON.stringify(item.topics),
              item.tone,
              item.note,
              item.active ? 1 : 0,
              today,
              today,
            )
            created.push(rowToQuote(db.prepare('SELECT * FROM quotes WHERE id = ?').get(Number(inserted.lastInsertRowid))))
          }
          let version = this.db.readVersion('quotes', db)
          if (created.length > 0) {
            this.db.audit(db, {
              actor,
              op: 'quote-import',
              domain: 'quote',
              target: null,
              detail: { created: created.length, skipped: skipped.length, errors: errors.length },
            })
            version = this.db.bumpVersion(db, 'quotes')
          }
          return { created: created.length, skipped: skipped.length, errors, quotes: created, version }
        })
      } catch (error) {
        throw normalizeError(error)
      }
    })
  }

  async reload() {
    return this.bootstrap()
  }
}
