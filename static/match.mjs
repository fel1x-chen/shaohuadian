import {needsReview, spending} from './ledger.mjs'

const wallets = ['微信', '支付宝']
const credits = ['花呗', '京东白条', '抖音月付']
const incoming = t => ['refund', 'collection'].includes(t?.kind)
const primary = t => wallets.includes(t.source) || credits.includes(t.source) ||
  (t.source === '手记' && incoming(t) && t.targetId)
const day = t => Date.parse(t.date) / 86400000
const norm = s => (s || '').normalize('NFKC').toLowerCase().replace(/\s/g, '')

export function ownTransfer(t, ownerName) {
  if (!ownerName || !t.counterparty || t.refunded || t.reviewed) return
  if (norm(t.counterparty) !== norm(ownerName)) return
  if (t.kind === 'income') return 'in'
  if (t.kind === 'expense') return 'out'
}

// Keep the original import identity even if the user subsequently edits the transaction.
function identity(t) {
  const account = primary(t) && t.ref ? '' : t.account
  const key = [t.source, account, t.currency]
  if (t.ref) key.push('ref', t.ref, incoming(t) || t.kind === 'fee' ? t.kind : 'payment')
  else key.push(t.date, t.time, t.name, t.amount, t.kind, t.originalRef, t.note)
  return JSON.stringify(key)
}

function addTo(index, key, item) {
  if (!index.has(key)) index.set(key, [])
  index.get(key).push(item)
}

function updateStatus(old, row) {
  if (old.kind === 'pending' && row.kind !== 'pending') {
    for (const k of ['kind', 'amount', 'date', 'time', 'note']) old[k] = row[k]
    if (row.transferDirection) old.transferDirection = row.transferDirection
    if (!old.reviewed) old.category = row.category
  }
  if (row.refunded > (old.refunded || 0)) old.refunded = row.refunded
}

function bankName(name) {
  if (/中行新加坡|新加坡中行|boc.*sg|bankofchina.*singapore/.test(name)) return '中行新加坡'
  if (/建行|建设银行|ccb/.test(name)) return '建设银行'
  if (/中国银行|中行|boc/.test(name)) return '中国银行'
  if (/dbs|星展/.test(name)) return 'DBS'
}

function evidence(payment, statement) {
  if (statement.kind === 'transfer' && payment.transferDirection !== statement.transferDirection) return 0
  if (payment.kind === 'transfer' && payment.transferDirection === 'in' && statement.kind === 'expense') return 0
  if (payment.kind !== statement.kind &&
      !(statement.kind === 'income' && incoming(payment)) &&
      !(statement.kind === 'expense' && ['repayment','transfer'].includes(payment.kind))) return 0
  const shared = payment.ref && payment.ref === statement.ref
  if (payment.date !== statement.date && (!shared || Math.abs(day(payment)-day(statement)) > 3)) return 0
  const account = norm(payment.account)
  const bank = norm(statement.account)
  if (credits.includes(statement.source)) {
    if (!wallets.includes(payment.source) || !account.includes(statement.source)) return 0
  } else if (payment.kind !== 'repayment' &&
    (credits.some(c => account.includes(c)) || /零钱|余额宝|支付宝余额/.test(account))) return 0
  const a = bankName(account), b = bankName(bank) || bankName(norm(statement.source))
  const tail = account.match(/\d{4}(?!\d)/)?.[0], other = bank.match(/\d{4}(?!\d)/)?.[0]
  if ((a && b && a !== b) || (tail && other && tail !== other)) return 0
  if (shared) return 10
  const desc = norm(statement.name + ' ' + statement.note)
  const channel = /微信|财付通|wechat|weixin/.test(desc) ? '微信' : /支付宝|alipay/.test(desc) ? '支付宝' : ''
  if (channel && channel !== payment.source && payment.source !== '手记') return 0
  const name = norm(payment.name).replace(/^(?:退款|aa)·/, '')
  const merchant = name.length >= 2 && !/商户|消费|交易|还款|退款|微信|支付宝|未知/.test(name) && desc.includes(name)
  const sameTime = payment.time && payment.time !== '00:00:00' && payment.time === statement.time
  const funded = (a && a === b) || (account && account === bank) || (tail && tail === other)
  return [funded, channel === payment.source, merchant, sameTime].filter(Boolean).length
}

function best(edges, id, other, score) {
  const prev = edges.get(id)
  if (!prev || prev.score < score) edges.set(id, {other, score})
  else if (prev.score === score) prev.tie = true
}

function matchStatements(rows, changed) {
  const used = new Set(rows.map(t => t.mirrorId).filter(Boolean))
  const eligible = rows.filter(t => !t.mirrorId && !used.has(t.id) &&
    !['ignore','pending','payable'].includes(t.kind))
  const payments = new Map(), byRef = new Map(), statements = new Map(), reverse = new Map()
  const key = t => [t.currency,t.amount,t.date].join('|')
  for (const p of eligible.filter(primary)) {
    addTo(payments, key(p), p)
    if (p.ref) addTo(byRef, p.ref, p)
  }
  for (const s of eligible) {
    if (s.reviewed || wallets.includes(s.source) || s.source === '手记') continue
    const options = new Set([...(payments.get(key(s)) || []), ...(byRef.get(s.ref) || [])])
    for (const p of options) {
      if (p.source === s.source || p.currency !== s.currency || p.amount !== s.amount) continue
      const score = evidence(p,s)
      if (!score) continue
      best(statements,s,p,score)
      best(reverse,p,s,score)
    }
  }
  for (const [s, {other:p, score, tie}] of statements) {
    if (!changed.has(s.id) && !changed.has(p.id)) continue
    const back = reverse.get(p)
    if (score >= 2 && !tie && !back.tie && back.other === s) {
      s.mirrorId = p.id
      delete s.candidateId
      if (s.targetId && !p.targetId && incoming(p) && !p.reviewed) p.targetId = s.targetId
      if (s.date !== p.date && !p.paidDate) p.paidDate = s.date
    } else s.candidateId = p.id
  }
}

function suggestion(receipt, purchase, days) {
  if (receipt.kind === 'collection') {
    if (purchase.share != null && purchase.amount-purchase.share >= receipt.amount) return 3
    return days <= 3 && receipt.amount < purchase.amount && purchase.amount % receipt.amount === 0 ? 1 : 0
  }
  const name = norm(purchase.name)
  const merchant = name.length >= 2 && norm(receipt.name + ' ' + receipt.note).includes(name)
  return Number(merchant)*2 + Number(receipt.amount === purchase.amount && receipt.source === purchase.source)
}

function matchReceipts(rows, changed) {
  const lookup = new Map(rows.map(t => [t.id,t]))
  const originals = new Map(), purchases = [], refunded = new Map()
  for (const t of rows) {
    if (spending(t) && t.ref) addTo(originals,t.ref,t)
    if (spending(t) && !t.mirrorId) purchases.push(t)
    if (t.mirrorId) continue
    const parent = lookup.get(t.targetId)
    if (parent?.mirrorId) t.targetId = parent.mirrorId
    if (t.kind === 'refund' && t.targetId) refunded.set(t.targetId,(refunded.get(t.targetId)||0)+t.amount)
  }
  purchases.sort((a,b) => b.date.localeCompare(a.date))
  const dates = new Map()
  for (const t of rows) if (!dates.has(t.date)) dates.set(t.date,day(t))
  for (const r of rows) {
    if (!incoming(r) || r.mirrorId || r.targetId || r.reviewed || incoming(lookup.get(r.candidateId))) continue
    const valid = p => p.currency === r.currency && p.date <= r.date && p.amount >= r.amount
    const refs = (originals.get(r.originalRef) || []).filter(valid)
    const local = refs.filter(p => r.source === p.source)
    const ids = new Set((local.length ? local : refs).map(p => p.mirrorId || p.id))
    if (ids.size === 1) {
      const id = [...ids][0]
      const total = (refunded.get(id) || 0) + r.amount
      if (r.kind === 'refund' && total > lookup.get(id).amount) r.candidateId = id
      else {
        r.targetId = id
        delete r.candidateId
        if (r.kind === 'refund') refunded.set(id,total)
      }
      continue
    }
    let score = 0
    for (const p of purchases) {
      const days = dates.get(r.date)-dates.get(p.date)
      if (days > 120) break
      if (!valid(p) || (!changed.has(p.id) && !changed.has(r.id))) continue
      const value = suggestion(r,p,days)
      if (value > score) {
        r.candidateId = p.id
        score = value
      }
    }
  }
}

export function preview(book, files) {
  const copy = structuredClone(book)
  const batch = {id:crypto.randomUUID(), createdAt:new Date().toISOString(), files:[], covered:[], undo:[]}
  const hashes = new Set(copy.batches.flatMap(b => b.files.map(f => f.hash)).filter(Boolean))
  const existing = new Map(), changed = new Set(), covered = new Set()
  for (const t of copy.transactions) addTo(existing, t.importKey || identity(t), t)
  const result = {book:copy, added:0, skipped:0, updated:0, matched:0, review:0, transfers:0, batchId:''}
  for (const {filename,hash,source,account='',rows,errors=[]} of files) {
    if (hashes.has(hash) || !rows.length) {
      result.skipped += rows.length
      continue
    }
    if (hash) hashes.add(hash)
    const dates = rows.map(r => r.date).sort()
    batch.files.push({filename,hash,source,account,from:dates[0],to:dates.at(-1),count:rows.length,errors:errors.length})
    // Two identical purchases in one file stay distinct even without bank reference numbers.
    const counts = new Map()
    for (const raw of rows) {
      const fixed = wallets.includes(source) || credits.includes(source) ||
        (raw.kind === 'repayment' && [...credits,'信用卡'].includes(raw.account))
      const t = {...raw,source,account:(fixed && raw.account) || account || raw.account || source}
      const key = identity(t)
      // Keep the bank's original direction in the import key, even after reclassification.
      const direction = ownTransfer(t, book.settings.ownerName)
      if (direction) Object.assign(t, {kind:'transfer', transferDirection:direction})
      const occurrence = t.ref ? 0 : (counts.get(key) || 0)
      counts.set(key,occurrence+1)
      const old = existing.get(key)?.[occurrence]
      if (old) {
        if (old.batchId !== batch.id) covered.add(old.id)
        const prev = [old.kind,old.refunded]
        updateStatus(old,t)
        if (prev[0] !== old.kind || prev[1] !== old.refunded) {
          result.updated++
          changed.add(old.id)
        } else result.skipped++
      } else {
        Object.assign(t, {id:crypto.randomUUID(), batchId:batch.id, importKey:key})
        copy.transactions.push(t)
        addTo(existing,key,t)
        changed.add(t.id)
        result.added++
      }
    }
  }
  if (!changed.size) return result
  matchStatements(copy.transactions,changed)
  matchReceipts(copy.transactions,changed)
  const fields = ['kind','transferDirection','amount','date','time','note','category','refunded','paidDate','mirrorId','targetId','candidateId']
  copy.transactions.forEach((t,i) => {
    const before = book.transactions[i]
    if (before) {
      for (const field of fields) {
        if (before[field] === t[field]) continue
        batch.undo.push([t.id,field,before[field] ?? null,t[field] ?? null])
        changed.add(t.id)
      }
    }
    if (changed.has(t.id) && needsReview(t)) result.review++
    if (changed.has(t.id) && !t.mirrorId && t.kind === 'transfer' && t.transferDirection) result.transfers++
    if ((t.mirrorId && !before?.mirrorId) || (t.targetId && !before?.targetId)) result.matched++
  })
  Object.assign(batch, {covered:[...covered],added:result.added,updated:result.updated,skipped:result.skipped})
  copy.batches.push(batch)
  result.batchId = batch.id
  return result
}

export function rollback(book, batchId) {
  const copy = structuredClone(book)
  const batch = copy.batches.find(b => b.id === batchId)
  if (!batch) throw new Error('找不到该导入批次')
  // An older status change may be the starting point of a later change to the same field.
  const later = new Map()
  for (const b of copy.batches.slice(copy.batches.indexOf(batch)+1).reverse()) {
    for (const edit of b.undo) later.set(edit[0]+'|'+edit[1], edit)
  }
  copy.batches = copy.batches.filter(b => b.id !== batchId)
  const retained = new Map()
  for (const b of copy.batches) {
    for (const id of b.covered || []) if (!retained.has(id)) retained.set(id,b.id)
  }
  copy.transactions = copy.transactions.filter(t => {
    if (t.batchId !== batchId) return true
    if (!retained.has(t.id)) return false
    t.batchId = retained.get(t.id)
    return true
  })
  const lookup = new Map(copy.transactions.map(t => [t.id,t]))
  for (const [id,field,old,current] of batch.undo) {
    const next = later.get(id+'|'+field)
    if (next) {
      if (next[2] === current) next[2] = old
      continue
    }
    const t = lookup.get(id)
    if (!t || (t[field] ?? null) !== current) continue
    if (old === null) delete t[field]
    else t[field] = old
  }
  for (const t of copy.transactions) {
    for (const field of ['mirrorId','targetId','candidateId']) {
      if (t[field] && !lookup.has(t[field])) {
        delete t[field]
        if (field !== 'candidateId') delete t.reviewed
      }
    }
  }
  return copy
}
