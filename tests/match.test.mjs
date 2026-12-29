import {test} from 'node:test'
import assert from 'node:assert/strict'
import {preview, rollback} from '../static/match.mjs'
import {ledger, needsReview, summary} from '../static/ledger.mjs'

const empty = {transactions:[],batches:[],accounts:[],settings:{}}
const coffee = {date:'2026-11-05',time:'',name:'小屋咖啡',amount:1900,currency:'CNY',
  kind:'expense',category:'餐饮',account:'建设银行储蓄卡(1234)',ref:'wx-1',originalRef:'',note:'',line:1}
const file = (source,hash,...rows) => ({source,hash,rows,filename:hash+'.csv',errors:[]})
const wx = file('微信','wx',coffee)
const bank = file('建设银行','ccb',{...coffee,account:'',name:'财付通-微信支付',ref:'ccb-3'})

test('own transfers match a full counterparty, keep both legs and survive overlapping exports',()=>{
  const owner={...empty,settings:{ownerName:'Lee Ming'}}
  const debit={...coffee,ref:'',counterparty:'LEE  MING',name:'FAST',currency:'SGD',account:'DBS'}
  const credit={...debit,kind:'income',counterparty:'lee ming',account:'中行新加坡'}
  const first=preview(owner,[file('DBS','a',debit),file('中行新加坡','b',credit)])
  assert.equal(first.transfers,2)
  assert.deepEqual(first.book.transactions.map(t=>[t.kind,t.transferDirection]),[['transfer','out'],['transfer','in']])
  assert.equal(debit.kind,'expense')
  assert.equal(preview(first.book,[file('DBS','later',debit)]).skipped,1)
  assert.deepEqual(rollback(first.book,first.batchId),owner)
  const others=file('DBS','other',{...debit,counterparty:'Lee Ming Trading'},
    {...debit,counterparty:'',note:'Lee Ming'}, {...debit,kind:'refund'}, {...debit,refunded:100})
  assert.equal(preview(owner,[others]).transfers,0)
  assert.equal(preview(empty,[file('DBS','a',debit)]).transfers,0)
})

test('wallet and bank entries on opposite sides of a transfer do not merge',()=>{
  const out={...coffee,kind:'transfer',transferDirection:'out'}
  const into={...out,transferDirection:'in'}
  const result=preview(empty,[file('微信','out',out),file('建设银行','in',into)])
  assert.equal(result.matched,0)
  assert.equal(ledger(result.book).entries.size,2)
})

test('preview is isolated; file hashes and overlapping exports do not inflate spend', () => {
  const first = preview(empty,[wx,wx])
  assert.equal(first.added,1)
  assert.equal(first.skipped,1)
  assert.equal(empty.transactions.length,0)
  assert.equal(preview(first.book,[wx]).batchId,'')
  first.book.transactions[0].category = '社交'
  const next = preview(first.book,[file('微信','later',coffee,{...coffee,ref:'wx-2'})])
  assert.equal(next.added,1)
  assert.equal(next.skipped,1)
  assert.equal(next.book.transactions[0].category,'社交')
  assert.deepEqual(rollback(next.book,next.batchId),first.book)
  const remaining = rollback(next.book,first.batchId)
  assert.equal(remaining.transactions.length,2)
  assert.deepEqual(rollback(remaining,next.batchId),empty)
})

test('no reference preserves multiplicity and distinguishes two accounts', () => {
  const t = {...coffee,ref:'',account:''}
  const a = {...file('DBS','a',t,{...t,line:2}),account:'DBS-A'}
  const b = {...file('DBS','b',t),account:'DBS-B'}
  const {book} = preview(empty,[a,b,{...a,hash:'a2'}])
  assert.deepEqual(book.transactions.map(t=>t.account),['DBS-A','DBS-A','DBS-B'])
})

test('bank debits and wallet purchases count once in either order; rollback leaves original evidence', () => {
  for (const files of [[wx,bank],[bank,wx]]) {
    const a = preview(empty,[files[0]])
    const b = preview(a.book,[files[1]])
    assert.equal(b.matched,1)
    const entries = [...ledger(b.book).entries.values()]
    assert.equal(entries.length,1)
    assert.equal(entries[0].source,'微信')
    assert.equal(entries[0].cost,1900)
    assert.deepEqual(rollback(b.book,b.batchId),a.book)
    assert.equal(ledger(rollback(b.book,a.batchId)).entries.size,1)
  }
})

test('ties, different cards and amount alone never overrule distinct purchases', () => {
  const both = file('微信','both',coffee,{...coffee,ref:'wx-2'})
  const tie = preview(empty,[both,bank])
  assert.equal(tie.review,1)
  assert.equal(tie.matched,0)
  const other = {...bank,account:'建行(5678)'}
  assert.equal(preview(empty,[wx,other]).matched,0)
  const plain = file('建设银行','plain',{...coffee,ref:'x2',name:'便利店'})
  assert.equal(preview(empty,[wx,plain]).matched,0)
})

test('reviewed wallet categories survive later matching; reviewed secondary remains independent', () => {
  const first = preview(empty,[wx]).book
  Object.assign(first.transactions[0],{category:'社交',reviewed:true})
  const next = preview(first,[bank])
  assert.equal(next.matched,1)
  assert.equal(next.book.transactions[0].category,'社交')
  const independent = preview(empty,[bank]).book
  independent.transactions[0].reviewed=true
  assert.equal(preview(independent,[wx]).matched,0)
})

test('linked receipts and later bank credits never add a second inflow', () => {
  const refund = {...coffee,kind:'refund',ref:'return',originalRef:coffee.ref}
  const credit = {...coffee,kind:'income',ref:'bank-return',name:'微信-小屋咖啡',account:''}
  const wallet = file('微信','receipts',coffee,refund)
  const statement = file('建设银行','credits',credit)
  for (const [first,second] of [[wallet,statement],[statement,wallet]]) {
    const combined = preview(preview(empty,[first]).book,[second])
    const rows = [...ledger(combined.book).entries.values()]
    assert.equal(rows.length,2)
    assert.equal(rows.find(t=>t.ref===coffee.ref).cost,0)
    assert.equal(rows.reduce((s,t)=>s+t.income,0),0)
  }
  const original = preview(empty,[wx]).book
  original.transactions.push({...refund,name:'退款 · 小屋咖啡',id:'manual',source:'手记',reviewed:true,targetId:original.transactions[0].id})
  const next = preview(original,[statement])
  assert.equal(next.book.transactions.at(-1).mirrorId,'manual')
  assert.deepEqual(rollback(next.book,next.batchId),original)
})

test('an account override does not flatten payment channels or a credit repayment', () => {
  const wallet = {...file('微信','mix',coffee,{...coffee,ref:'wx-2',account:'零钱'}),account:'默认'}
  const due = {...file('建设银行','repaid',{...coffee,account:'花呗',kind:'repayment'}),account:'建行卡'}
  const {book} = preview(empty,[wallet,due])
  assert.deepEqual(book.transactions.map(t=>t.account),[coffee.account,'零钱','花呗'])
})

test('partial refunds can arrive before the purchase; cumulative status and detail never stack', () => {
  const r = {...coffee,kind:'refund',date:'2026-12-03',amount:300,ref:'r1',originalRef:coffee.ref}
  const two = file('微信','returns',r,{...r,ref:'r2',amount:500})
  const first = preview(empty,[two])
  assert.equal(first.review,0)
  const dec=['2026-12-01','2026-12-31']
  const early=summary(ledger(first.book),dec,{unit:'CNY'})
  assert.deepEqual([early.income,early.cost,early.inflow],[0,-800,800])
  const purchase = file('微信','order',{...coffee,refunded:800})
  const both = preview(first.book,[purchase])
  assert.equal(both.matched,2)
  const active = [...ledger(both.book).entries.values()]
  assert.equal(active.find(t=>t.ref===coffee.ref).cost,1100)
  assert.equal(summary(ledger(both.book),dec,{unit:'CNY'}).cost,0)
  assert.deepEqual(rollback(both.book,both.batchId),first.book)
  const excessive = preview(both.book,[file('微信','excess',{...r,ref:'r3',amount:1200})])
  assert.equal(excessive.review,1)
})

test('a later refund status does not overwrite classification or regress on stale exports', () => {
  const first = preview(empty,[wx])
  first.book.transactions[0].category = '人情'
  const second = preview(first.book,[file('微信','new',{...coffee,refunded:500})])
  assert.equal(second.updated,1)
  assert.equal(second.book.transactions[0].category,'人情')
  assert.equal(preview(second.book,[file('微信','old',coffee)]).book.transactions[0].refunded,500)
  second.book.transactions[0].category='学习'
  const reverted = rollback(second.book,second.batchId)
  assert.equal(reverted.transactions[0].refunded,undefined)
  assert.equal(reverted.transactions[0].category,'学习')
})

test('undoing a middle batch does not resurrect its refund when the latest batch is withdrawn', () => {
  const a = preview(empty,[wx])
  const b = preview(a.book,[file('微信','b',{...coffee,refunded:300})])
  const c = preview(b.book,[file('微信','c',{...coffee,refunded:800})])
  const withoutB = rollback(c.book,b.batchId)
  assert.equal(withoutB.transactions[0].refunded,800)
  assert.deepEqual(rollback(withoutB,c.batchId),a.book)
})

test('settled card charge replaces preauthorization and can be undone', () => {
  const hold = {...coffee,kind:'pending',currency:'SGD',account:'DBS',amount:12000}
  const a = preview(empty,[file('DBS','hold',hold)])
  const b = preview(a.book,[file('DBS','settled',{...hold,kind:'expense',amount:10600})])
  assert.equal(b.updated,1)
  assert.equal(b.book.transactions.length,1)
  assert.equal(b.book.transactions[0].amount,10600)
  assert.deepEqual(rollback(b.book,b.batchId),a.book)
})

test('unmatched AA offsets on cash date, then moves to a unique original when it arrives', () => {
  const bill = {...coffee,name:'聚餐',amount:48000}
  const r = {...coffee,kind:'collection',name:'甲',ref:'p1',amount:12000,time:'23:55:00',paidDate:'2026-11-06'}
  const receiptFile=file('微信','aa',r,{...r,date:'2026-11-06',time:'00:12:00',name:'乙',ref:'p2'},
    {...r,date:'2026-11-06',time:'01:00:00',name:'丙',ref:'p3'})
  const early=preview(empty,[receiptFile])
  const daily=b=>summary(ledger(b),[r.paidDate,r.paidDate],{unit:'CNY'})
  assert.equal(early.review,0)
  assert.deepEqual([daily(early.book).cost,daily(early.book).income,daily(early.book).inflow],[-36000,0,36000])
  const late=preview(early.book,[file('支付宝','bill',bill)])
  assert.equal(late.matched,3)
  assert.equal(daily(late.book).cost,0)
  assert.equal(ledger(late.book).entries.get(late.book.transactions.at(-1).id).cost,12000)
  assert.deepEqual(rollback(late.book,late.batchId),early.book)
  const tie=preview(empty,[receiptFile,file('微信','two',bill,{...bill,ref:'bill2'})])
  assert.equal(tie.matched,0)
  assert.equal(daily(tie.book).cost,-36000)
})

test('a closed order and split refunds already in the purchase status do not reduce spending twice',()=>{
  const ref='1234567890123456789012345678'
  const closed={...coffee,kind:'ignore',ref,note:'交易关闭'}
  const r={...coffee,kind:'refund',ref:ref+'_refund'}
  const split={...coffee,refunded:700}
  const p=preview(empty,[file('支付宝','alipay',closed,r),
    file('微信','wx',split,{...r,ref:'p1',amount:500},{...r,ref:'p2',amount:200})])
  assert.equal(p.matched,3)
  assert.equal(p.book.transactions[1].targetId,p.book.transactions[0].id)
  const report=summary(ledger(p.book),[coffee.date,coffee.date],{unit:'CNY'})
  assert.deepEqual([report.cost,report.income,report.inflow],[1200,0,2600])
})

test('reviewed links survive and only an unambiguous refund status is matched',()=>{
  const refund={...coffee,kind:'refund',ref:'r'}
  const credited={...coffee,refunded:coffee.amount}
  const first=preview(empty,[file('微信','wx',credited,refund)])
  assert.equal(first.matched,1)
  assert.ok(!needsReview(first.book.transactions[1]))
  const extra=file('微信','next',{...credited,ref:'other'})
  const tie=preview(first.book,[extra])
  assert.equal(tie.book.transactions[1].targetId,undefined)
  first.book.transactions[1].reviewed=true
  const manual=preview(first.book,[extra])
  assert.equal(manual.book.transactions[1].targetId,first.book.transactions[0].id)
})
