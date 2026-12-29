export const credits = ['花呗', '京东白条', '抖音月付', '信用卡']
export const types = {expense:'消费',income:'收入',refund:'退款',collection:'AA 回款',repayment:'还款',fee:'手续费',transfer:'本人互转',pending:'预计待扣',payable:'确认待付',ignore:'不统计'}
export const spending = t=>['expense','fee','payable'].includes(t.kind)
export const cents = n=>Math.round(Number(n)*100)
export const iso = date=>[date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-')
export const shift = (day,n)=>{const d=new Date(day+'T12:00:00');d.setDate(d.getDate()+n);return iso(d)}
export function range(day,mode,custom){
  const d=new Date(day+'T12:00:00'), y=d.getFullYear(), m=d.getMonth()
  if(mode==='custom')return custom
  if(mode==='year')return [y+'-01-01',y+'-12-31']
  if(mode==='month')return [iso(new Date(y,m,1)),iso(new Date(y,m+1,0))]
  if(mode==='week'){const start=shift(day,-((d.getDay()+6)%7));return [start,shift(start,6)]}
  return [day,day]
}
export function accountKey(name='',accounts=[]){
  if(accounts.some(a=>a.name===name))return name
  return credits.slice(0,3).find(x=>name.includes(x))||name
}
export function isCredit(name,accounts){
  const key=accountKey(name,accounts)
  return (accounts.find(a=>a.name===key)?.type??(credits.some(x=>key.includes(x))?'credit':'cash'))==='credit'
}
export const needsReview = t=>!t.mirrorId&&!t.reviewed&&!!(t.candidateId||(['refund','collection'].includes(t.kind)&&!t.targetId))
export function ledger(book){
  const active=book.transactions.filter(t=>!t.mirrorId&&t.kind!=='ignore')
  const entries=new Map(active.map(t=>[t.id,{...t,refunds:0,collected:0}]))
  for(const row of book.transactions){
    const e=entries.get(row.mirrorId)
    if(e?.kind==='repayment'&&!e.funding&&!isCredit(row.account,book.accounts))e.funding=row.account
  }
  const shares=[]
  for(const t of entries.values()){
    const e=entries.get(t.targetId)
    if(!e||!spending(e)||t.currency!==e.currency)continue
    if(t.kind==='refund')e.refunds+=t.amount
    if(t.kind==='collection')e.collected+=t.amount
  }
  for(const t of entries.values()){
    t.returned=Math.max(t.refunds,t.refunded||0)
    const net=Math.max(0,t.amount-t.returned)
    t.cost=spending(t)?Math.min(t.share??Math.max(0,net-t.collected),net):0
    t.due=spending(t)?Math.max(0,net-t.cost-t.collected):0
    if(t.due)shares.push(t)
    t.cashDate=t.paidDate||t.date
    t.key=accountKey(t.account,book.accounts)
    t.credit=isCredit(t.account,book.accounts)
    t.income=t.kind==='income'?t.amount:0
    t.inflow=['income','collection','refund'].includes(t.kind)&&!t.credit?t.amount:0
    t.outflow=t.kind==='repayment'||(!t.credit&&['expense','fee'].includes(t.kind))?t.amount:0
    t.debt=t.credit?(['expense','fee'].includes(t.kind)?t.amount:['refund','repayment'].includes(t.kind)?-t.amount:0):0
  }
  return {entries,shares}
}
export function exchange(amount,entry,unit,rate){
  if(unit===entry.currency||!amount)return amount
  if(!rate||!['SGD','CNY'].includes(entry.currency))return null
  return Math.round(unit==='CNY'?amount*rate:amount/rate)
}
export function summary(data,period,settings){
  const [start,end]=period,inside=d=>d>=start&&d<=end
  const s={cost:0,income:0,inflow:0,outflow:0,missing:0,groups:Object.create(null),daily:{},rows:[],flowRows:[]}
  for(const t of data.entries.values()){
    const inBook=inside(t.date),inFlow=inside(t.cashDate)
    if(!inBook&&!inFlow)continue
    if(inBook)s.rows.push(t)
    if(inFlow&&(t.inflow||t.outflow))s.flowRows.push(t)
    const convert=n=>exchange(n,t,settings.unit,t.rate||settings.rate)
    const cost=convert(t.cost)
    if(cost===null || [t.income,t.inflow,t.outflow].some(x=>convert(x)===null)){s.missing++;continue}
    if(inBook){
      s.cost+=cost;s.income+=convert(t.income)
      if(cost){
        const c=t.category||'其他'
        s.groups[c]=(s.groups[c]||0)+cost
        s.daily[t.date]=(s.daily[t.date]||0)+cost
      }
    }
    if(inFlow){s.inflow+=convert(t.inflow);s.outflow+=convert(t.outflow)}
  }
  return s
}
export function accountsFor(book,data){
  const acc=book.accounts.map(a=>({...a,change:0}))
  const index=new Map(acc.map(a=>[a.name+'|'+a.currency,a]))
  for(const t of data.entries.values()){
    if(!t.key||t.kind==='pending'||t.kind==='payable')continue
    const key=t.key+'|'+t.currency
    let a=index.get(key)
    if(!a){
      a={name:t.key,currency:t.currency,type:t.credit?'credit':'cash',change:0}
      acc.push(a);index.set(key,a)
    }
    if(!a.asOf||t.cashDate>a.asOf)a.change+=t.credit?t.debt:t.inflow-t.outflow
    if(t.kind==='repayment'&&t.credit&&t.funding){
      const from=index.get(t.funding+'|'+t.currency)
      if(from?.type==='cash'&&t.cashDate>from.asOf)from.change-=t.amount
    }
  }
  return acc.map(a=>({...a,value:a.balance==null?null:a.balance+a.change}))
}
