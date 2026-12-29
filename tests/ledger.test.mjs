import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ledger,summary,accountsFor,range} from '../static/ledger.mjs'

const jan=['2026-01-01','2026-01-31'], feb=['2026-02-01','2026-02-28']
const cny={unit:'CNY'}
const paid={id:'p',date:jan[1],name:'聚餐',kind:'expense',currency:'CNY',category:'餐饮',amount:48000,account:'建设银行'}
function book(...entries){return {transactions:entries,accounts:[]}}

test('own transfers move account balances and cash flows only, including one-sided imports',()=>{
  const inbound={...paid,kind:'transfer',transferDirection:'in',account:'DBS',currency:'SGD'}
  const outbound={...inbound,id:'o',transferDirection:'out',account:'中行新加坡'}
  const b=book(inbound,outbound)
  const data=ledger(b)
  const s=summary(data,jan,{unit:'SGD'})
  assert.deepEqual([s.cost,s.income,s.inflow,s.outflow,s.rows.length,s.flowRows.length],[0,0,48000,48000,0,2])
  assert.deepEqual(accountsFor(b,data).map(a=>a.change),[48000,-48000])
  const one=summary(ledger(book(inbound)),jan,cny,{[jan[1]]:{SGD:1.5,CNY:7.5}})
  assert.deepEqual([one.cost,one.income,one.inflow,one.outflow],[0,0,240000,0])
})

test('equivalent category names share one total, keeping raw records and manual choices',()=>{
  const b=book({...paid,category:'餐饮美食',source:'支付宝',refunded:3000},
    {...paid,id:'q',category:'美食'}, {...paid,id:'r',category:'其他',source:'微信'},
    {...paid,id:'s',category:'其他',reviewed:true}, {...paid,id:'t',category:'聚会',source:'手记'})
  const original=structuredClone(b)
  const data=ledger(b)
  assert.deepEqual(data.transactions.map(t=>t.category),['餐饮','餐饮','餐饮','其他','聚会'])
  assert.deepEqual({...summary(data,jan,cny).groups},{餐饮:141000,其他:48000,聚会:48000})
  assert.deepEqual(b,original)
})
test('a platform alone does not identify a purchase',()=>{
  for(const [name,note,category] of [
    ['美团','订单','其他'],['美团','酒店预订','酒店旅游'],['美团','烧烤','餐饮'],
    ['美团','充电宝','生活服务'],['商场','停车费','交通'],['手机套餐','','通讯'],
    ['Grab','','其他'],['GRABFOOD','','餐饮'],['BUS/MRT','','交通'],['7-ELEVEN','','购物']
  ]){
    const data=ledger(book({...paid,name,note,category:''}))
    assert.equal(data.entries.get('p').category,category)
  }
})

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
test('foreign spending uses purchase date, cash uses settlement date, with independent missing rates',()=>{
  const data=ledger(book({...paid,currency:'SGD',paidDate:feb[0],refunded:8000}))
  const rates={[jan[1]]:{CNY:7.5,SGD:1.5},[feb[0]]:{CNY:7.8,SGD:1.5}}
  const a=summary(data,jan,cny,rates),b=summary(data,feb,cny,rates)
  assert.deepEqual([a.cost,a.groups.餐饮,a.daily[jan[1]],a.outflow,a.missing],[200000,200000,200000,0,0])
  assert.deepEqual([b.outflow,b.cost,b.missing],[249600,0,0])
  delete rates[feb[0]]
  const both=summary(data,[jan[0],feb[1]],cny,rates)
  assert.deepEqual([both.cost,both.outflow,both.missing],[200000,0,1])
  assert.equal(summary(data,jan,cny,rates).missing,0)
})
test('automatic cross rates support either base currency and respect existing fixed rates',()=>{
  const rates={[jan[1]]:{CNY:7.5,SGD:1.5,USD:1.25}}
  const data=ledger(book({...paid,amount:1000},{...paid,id:'u',amount:1000,currency:'USD',kind:'income'},
    {...paid,id:'s',amount:1000,currency:'SGD',rate:5.3}))
  const rmb=summary(data,jan,{unit:'CNY',rate:5.2},rates)
  const sgd=summary(data,jan,{unit:'SGD',rate:5.2},rates)
  assert.deepEqual([rmb.cost,rmb.income,rmb.missing],[6300,6000,0])
  assert.deepEqual([sgd.cost,sgd.income,sgd.converted],[1200,1200,2])
})
test('week starts on Monday and periods can span leap days and year boundaries',()=>{
  assert.deepEqual(range('2026-01-01','week'),['2025-12-29','2026-01-04'])
  assert.deepEqual(range('2024-02-02','month'),['2024-02-01','2024-02-29'])
})
