// 把人工整理的纯文本块解析成金句草稿。
// 格式：正文 / —— 出处 / #场景 #主题 / [来源分组] / 备注：...；块之间用空行或 --- 分隔。
import { QUOTE_MOODS } from './quote-contract.js'

export const QUOTE_IMPORT_MAX = 200

function splitTags(line) {
  return line.split(/[，,、\s]+/).map((tag) => tag.replace(/^[#＃]+/, '').trim()).filter(Boolean)
}

function isSeparator(line) {
  return /^-{3,}$/.test(line.trim())
}

/**
 * @returns {{ quotes: object[], errors: { block: number, message: string }[] }}
 */
export function parseQuoteImport(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n').trim()
  if (source === '') return { quotes: [], errors: [{ block: 0, message: '没有可导入的内容' }] }

  const blocks = []
  let current = []
  for (const line of source.split('\n')) {
    if (line.trim() === '' || isSeparator(line)) {
      if (current.length > 0) { blocks.push(current); current = [] }
      continue
    }
    current.push(line)
  }
  if (current.length > 0) blocks.push(current)

  if (blocks.length > QUOTE_IMPORT_MAX) {
    return { quotes: [], errors: [{ block: 0, message: '一次最多导入 ' + QUOTE_IMPORT_MAX + ' 条' }] }
  }

  const quotes = []
  const errors = []
  blocks.forEach((lines, index) => {
    const block = index + 1
    const textLines = []
    const moods = []
    const topics = []
    let collection = ''
    let attribution = ''
    let note = ''
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (line === '') continue
      if (/^[—–-]{1,2}\s*/.test(line) && !/^[-–—]{1,2}\s*$/.test(line)) {
        attribution = line.replace(/^[—–-]+\s*/, '').trim()
        continue
      }
      if (/^[#＃]/.test(line)) {
        for (const tag of splitTags(line)) {
          if (QUOTE_MOODS.includes(tag)) {
            if (!moods.includes(tag)) moods.push(tag)
          } else if (!topics.includes(tag)) {
            topics.push(tag)
          }
        }
        continue
      }
      const collectionMatch = /^\[([^\]]+)\]$/.exec(line)
      if (collectionMatch) { collection = collectionMatch[1].trim(); continue }
      const collectionLabel = /^(?:合集|来源分组)[：:]\s*(.+)$/.exec(line)
      if (collectionLabel) { collection = collectionLabel[1].trim(); continue }
      const noteLabel = /^备注[：:]\s*(.*)$/.exec(line)
      if (noteLabel) { note = noteLabel[1].trim(); continue }
      if (/^\/\//.test(line)) continue
      textLines.push(line)
    }
    const quoteText = textLines.join(' ').replace(/\s+/g, ' ').trim()
    if (quoteText === '') {
      errors.push({ block, message: '第 ' + block + ' 块没有正文' })
      return
    }
    quotes.push({ text: quoteText, collection, attribution, moods, topics, note, active: true })
  })

  if (quotes.length === 0 && errors.length === 0) {
    errors.push({ block: 0, message: '没有解析到金句' })
  }
  return { quotes, errors }
}
