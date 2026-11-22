// 金句 HTTP 路由：/tw/api/quotes*。
// 只转给 QuoteService；权限、事务、备份、审计都在 service 内完成。
import { TaskError } from '../core/contract.js'
import { ok, readJson, requestIdOf } from './http.js'

const QUOTE_PATH_RE = /^\/api\/quotes\/(Q-[1-9]\d*)$/

export function createQuoteHandler({ service }) {
  return async function handleQuote(req, res, rest, method, actor) {
    if (rest === '/api/quotes/today') {
      if (method !== 'GET') throw new TaskError('validation-error', '不支持的方法 ' + method, 405)
      const url = new URL(req.url ?? '/', 'http://dsh.internal')
      const scene = url.searchParams.get('scene') ?? ''
      const offset = url.searchParams.get('offset') ?? '0'
      ok(res, await service.today({ scene, offset }))
      return
    }

    if (rest === '/api/quotes') {
      if (method === 'GET') {
        const url = new URL(req.url ?? '/', 'http://dsh.internal')
        ok(res, await service.list({
          includeInactive: url.searchParams.get('includeInactive') !== 'false',
          scene: url.searchParams.get('scene') ?? '',
          collection: url.searchParams.get('collection') ?? '',
          q: url.searchParams.get('q') ?? '',
        }))
        return
      }
      if (method === 'POST') {
        const body = await readJson(req)
        ok(res, await service.create(body, actor, { requestId: requestIdOf(req, body) }))
        return
      }
      throw new TaskError('validation-error', '不支持的方法 ' + method, 405)
    }

    if (rest === '/api/quotes/import') {
      if (method !== 'POST') throw new TaskError('validation-error', '不支持的方法 ' + method, 405)
      const body = await readJson(req)
      ok(res, await service.import(body, actor, { requestId: requestIdOf(req, body) }))
      return
    }

    const match = QUOTE_PATH_RE.exec(rest)
    if (!match) throw new TaskError('not-found', '未知接口：' + method + ' ' + rest, 404)
    const quoteId = match[1]

    if (method === 'GET') {
      ok(res, await service.get(quoteId))
      return
    }
    if (method === 'PATCH' || method === 'PUT') {
      const body = await readJson(req)
      ok(res, await service.update(quoteId, body, actor, { requestId: requestIdOf(req, body) }))
      return
    }
    if (method === 'DELETE') {
      let body = {}
      if ((req.headers['content-type'] ?? '').startsWith('application/json')) {
        body = await readJson(req).catch(() => ({}))
      }
      ok(res, await service.remove(quoteId, body, actor, { requestId: requestIdOf(req, body) }))
      return
    }
    throw new TaskError('validation-error', '不支持的方法 ' + method, 405)
  }
}
