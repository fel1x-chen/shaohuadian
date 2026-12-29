import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ledger,summary,accountsFor,range} from '../static/ledger.mjs'

const jan=['2026-01-01','2026-01-31'], feb=['2026-02-01','2026-02-28']
const cny={unit:'CNY'}
const paid={id:'p',date:jan[1],name:'聚餐',kind:'expense',currency:'CNY',category:'餐饮',amount:48000,account:'建设银行'}
function book(...entries){return {transactions:entries,accounts:[]}}

test('late AA payments settle the receivable without changing spend or creating income',()=>{
  const shared={...paid,share:12000}
  const returned={...paid,id:'r',targetId:'p',kind:'collection',amount:24000}
  const first=ledger(book(shared,returned))
  assert.equal(first.shares[0].due,12000)
  const done=ledger(book(shared,returned,{...returned,id:'r2',date:feb[0],amount:12000}))
  assert.equal(done.shares.length,0)
  for(const d of [first,done]){
    const s=summary(d,jan,cny)
    assert.deepEqual([s.cost,s.income,s.outflow,s.inflow],[12000,0,48000,24000])
  }
  assert.equal(summary(done,feb,cny).inflow,12000)
  assert.equal(summary(done,feb,cny).income,0)
})
test('cross-month refunds do not count twice or masquerade as salary',()=>{
  const d=ledger(book({...paid,refunded:15000},{...paid,kind:'refund',amount:15000,id:'r',targetId:'p',date:feb[0]}))
  assert.equal(summary(d,jan,cny).cost,33000)
  const next=summary(d,feb,cny)
  assert.deepEqual([next.cost,next.income,next.inflow],[0,0,15000])
})
test('credit purchase and its later repayment affect both balances only once',()=>{
  const b=book({...paid,account:'花呗',share:12000},{...paid,id:'r',account:'花呗',kind:'repayment',date:feb[0],funding:'建设银行'})
  b.accounts=[{name:'建设银行',currency:'CNY',balance:100000,asOf:jan[0],type:'cash'},{name:'花呗',currency:'CNY',balance:0,limit:1000000,asOf:jan[0],type:'credit'}]
  const d=ledger(b)
  assert.deepEqual(accountsFor(b,d).map(a=>a.value),[52000,0])
  const s=summary(d,jan,cny),t=summary(d,feb,cny)
  assert.deepEqual([s.cost,s.outflow,t.cost,t.outflow],[12000,0,0,48000])
})
test('postpaid item changes cash on debit date and pending orders stay outside totals',()=>{
  const d=ledger(book({...paid,kind:'pending',id:'u'},{...paid,paidDate:feb[0]}))
  const a=summary(d,jan,cny),b=summary(d,feb,cny)
  assert.deepEqual([a.cost,a.outflow,b.cost,b.outflow],[48000,0,0,48000])
})
test('unsupported currency stays out of totals, recorded SGD rate survives changes',()=>{
  const d=ledger(book({...paid,amount:1000,currency:'SGD',rate:5.3},{...paid,id:'q',currency:'USD'}))
  const s=summary(d,jan,{unit:'CNY',rate:5.1})
  assert.equal(s.missing,1)
  assert.equal(s.cost,5300)
})
test('week starts on Monday and periods can span leap days and year boundaries',()=>{
  assert.deepEqual(range('2026-01-01','week'),['2025-12-29','2026-01-04'])
  assert.deepEqual(range('2024-02-02','month'),['2024-02-01','2024-02-29'])
})
