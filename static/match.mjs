import {needsReview, receiptOffset, spending} from './ledger.mjs'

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

const time = t => Date.parse(t.date+'T'+(t.time||'00:00:00')+'Z') / 3600000
const refundType = t => /红包/.test(t.note)?'红包':/转账/.test(t.note)?'转账':'商户'

// 同一组只能命中一个原单，同一原单也不能被多组同时认领。
function linkUnique(groups, candidates, link, reason) {
  const claims = new Map()
  for (const group of groups) {
    const options = candidates(group)
    if (options.length === 1) addTo(claims,options[0],group)
  }
  for (const [purchase, claimsForPurchase] of claims) {
    if (claimsForPurchase.length !== 1) continue
    for (const r of claimsForPurchase[0]) link(r,purchase,reason)
  }
}

function receiptGroups(receipts, key, hours) {
  const buckets = new Map(), groups = []
  for (const r of receipts.sort((a,b)=>time(a)-time(b))) {
    const k = JSON.stringify([r.source,r.currency,key(r)])
    let group = buckets.get(k)
    if (!group || time(r)-time(group.at(-1))>hours) {
      group = []
      buckets.set(k,group)
      groups.push(group)
    }
    group.push(r)
  }
  return groups
}

export function matchReceipts(rows) {
  const lookup = new Map(rows.map(t=>[t.id,t]))
  const purchases = rows.filter(t=>spending(t)&&!t.mirrorId)
  const originals = new Map(), refunds = new Map(), collected = new Map()
  const pending = []
  const closed = t => t.kind==='ignore' && /交易关闭/.test(t.note)
  function track(r) {
    const totals = r.kind==='refund'?refunds:collected
    totals.set(r.targetId,(totals.get(r.targetId)||0)+r.amount)
  }
  function link(r,p,reason) {
    r.targetId=p.id
    r.matchReason=reason
    track(r)
  }
  for (const t of rows) {
    if (t.ref && (spending(t)||closed(t))) addTo(originals,t.ref,t)
    if (t.mirrorId || !incoming(t)) continue
    if (t.matchReason && !t.reviewed) {
      delete t.targetId
      delete t.matchReason
    }
    const parent=lookup.get(t.targetId)
    if (parent?.mirrorId) t.targetId=parent.mirrorId
    if (t.targetId) {track(t);continue}
    if (t.reviewed||incoming(lookup.get(t.candidateId))) continue
    delete t.candidateId
    pending.push(t)
  }
  const remaining = p => p.amount-Math.max(p.refunded||0,refunds.get(p.id)||0)-(collected.get(p.id)||0)
  const loose = []
  for (const r of pending) {
    const prefix = !r.originalRef && r.source==='支付宝' && r.kind==='refund' && r.ref?.match(/^(\d{28})_/)
    const ref = r.originalRef || prefix?.[1]
    if (!ref) {loose.push(r);continue}
    const refs = (originals.get(ref)||[]).filter(p=>p.currency===r.currency && p.date<=r.date &&
      (!closed(p)||(r.kind==='refund' && p.source===r.source && p.amount===r.amount && norm(p.name)===norm(r.name))))
    const local=refs.filter(p=>p.source===r.source)
    const ids=new Set((local.length?local:prefix?[]:refs).map(p=>p.mirrorId||p.id))
    if (ids.size!==1) continue
    const p=lookup.get([...ids][0])
    const room=r.kind==='refund'?p.amount-(refunds.get(p.id)||0):remaining(p)
    if (r.amount>room) {r.candidateId=p.id;continue}
    link(r,p,closed(p)?'原单已关闭':'原单号')
  }

  const returns=loose.filter(t=>t.kind==='refund')
  const sameChannel=(p,r)=>p.source===r.source && p.currency===r.currency && p.account===r.account &&
    time(p)<=time(r) && day(r)-day(p)<=30 && refundType(p)===refundType(r)
  const marked=purchases.filter(p=>!refunds.has(p.id)&&(p.refunded||/对方已退还/.test(p.note)))
  linkUnique(returns.map(r=>[r]), ([r])=>marked.filter(p=>sameChannel(p,r)&&
    (p.refunded===r.amount || (p.amount===r.amount && /对方已退还/.test(p.note) && /转账-退款/.test(r.note)))),
    link,'原单退款状态')
  const splits=receiptGroups(returns.filter(r=>!r.targetId),r=>[r.account,r.name],1)
  linkUnique(splits.filter(g=>g.length>1), group=>{
    const total=group.reduce((n,r)=>n+r.amount,0)
    return marked.filter(p=>!refunds.has(p.id) && p.refunded===total && norm(p.name).length>=2 &&
      group.every(r=>sameChannel(p,r)&&norm(r.name+' '+r.note).includes(norm(p.name))))
  },link,'多笔退款合计')

  const groups=receiptGroups(loose.filter(r=>r.kind==='collection'),r=>r.amount,12)
  linkUnique(groups, group=>{
    const first=group[0], total=first.amount*group.length
    const distinct=new Set(group.map(t=>norm(t.name))).size===group.length
    if (!distinct || time(group.at(-1))-time(first)>36) return []
    return purchases.filter(p=>{
      if (p.currency!==first.currency || p.kind==='fee' || time(p)>time(first)) return false
      const balance=remaining(p)
      if (p.share!=null) return balance-p.share===total && day(first)-day(p)<=120
      return group.length>1 && !collected.has(p.id) && time(first)-time(p)<=72 && balance>=total &&
        Math.abs(balance-total-first.amount)<=group.length
    })
  },link,'AA 分摊金额')
}

export function preview(book, files) {
  const copy = structuredClone(book)
  const batch = {id:crypto.randomUUID(), createdAt:new Date().toISOString(), files:[], covered:[], undo:[]}
  const hashes = new Set(copy.batches.flatMap(b => b.files.map(f => f.hash)).filter(Boolean))
  const existing = new Map(), changed = new Set(), covered = new Set()
  for (const t of copy.transactions) addTo(existing, t.importKey || identity(t), t)
  const result = {book:copy, added:0, skipped:0, updated:0, matched:0, review:0, transfers:0, offsets:0, batchId:''}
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
  matchReceipts(copy.transactions)
  const fields = ['kind','transferDirection','amount','date','time','note','category','refunded','paidDate','mirrorId','targetId','candidateId','matchReason']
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
    if (changed.has(t.id) && receiptOffset(t)) result.offsets++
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
        if (field === 'targetId') delete t.matchReason
        if (field !== 'candidateId') delete t.reviewed
      }
    }
  }
  return copy
}
