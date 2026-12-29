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
export const needsReview = t=>!t.mirrorId&&!t.reviewed&&!!t.candidateId
export const receiptOffset = t=>!t.mirrorId&&!t.targetId&&!t.candidateId&&['refund','collection'].includes(t.kind)
const aliases={
  餐饮美食:'餐饮',美食:'餐饮',美食餐饮:'餐饮',交通出行:'交通',医疗健康:'医疗',教育培训:'教育',
  文化休闲:'娱乐',休闲娱乐:'娱乐',日用百货:'购物',服饰装扮:'购物',数码电器:'购物',住房物业:'居住'
}
const rules=[
  ['通讯',/话费|通讯|通信|电信|联通|宽带|流量套餐|手机套餐|singtel/i],
  ['交通',/停车|泊车|打车|租车|出行|地铁|公交|加油站|滴滴|铁路|车票|共享单车|骑行|交通(?!银行)|\b(mrt|transit|taxi|grabcar|gojek|simplygo)\b/i],
  ['生活服务',/充电宝|洗衣|快递|顺丰速运|打印|文印/],
  ['酒店旅游',/酒店|住宿|民宿|宾馆|机票|航空公司|\bhotel\b/i],
  ['居住',/住房|居住|房租|水电|水费|电费|物业|燃气|\brent\b/i],
  ['医疗',/医院|医疗|诊所|药房|药店|门诊|挂号|\b(clinic|hospital|pharmacy)\b/i],
  ['教育',/教育|学费|书店|课程|图书|tuition/i],
  ['娱乐',/娱乐|电影|影城|游戏|音乐|桌游|剧本杀|酒吧|酒馆|netflix|spotify/i],
  ['餐饮',/餐[饮厅馆费]|[聚用点快早午晚西中]餐|美食|外卖|食堂|饭馆|饭店|小吃|咖啡|火锅|烧烤|烤肉|烤鸭|烤翅|炒饭|小炒|菜馆|面馆|拌面|拉面|牛肉面|米线|米粉|螺蛳粉|麻辣烫|饺子|水饺|包子|炸鸡|汉堡|披萨|寿司|蛋糕|面包店/],
  ['餐饮',/奶茶|茶饮|茶馆|茶楼|茶百道|霸王茶姬|喜茶|蜜雪冰城|茉莉奶白|星巴克|麦当劳|肯德基/],
  ['餐饮',/grabfood|foodpanda|mcdonald|\b(food|coffee|restaurant|cafe|starbucks|kfc|noodles?|bakery|burger|pizza|sushi|kopitiam)\b/i],
  ['购物',/购物|超市|淘宝|京东|拼多多|服饰|百货|便利店|便利商店|便利连锁|商城|小卖部|零食|生鲜|罗森|售货机|贩卖机|shopee|fairprice|supermarket|7-eleven/i],
  ['转账红包',/微信转账|转账备注|微信红包|微信群红包|普通红包|拼手气红包/]
]
function categoryOf(t){
  const c=t.category
  if(t.reviewed||t.source==='手记')return c||'其他'
  if(t.kind==='fee')return '费用'
  if(Object.hasOwn(aliases,c))return aliases[c]
  if(c&&c!=='/'&&c!=='其他')return c
  const text=t.name+' '+(t.note||'')
  if(t.kind==='income'&&/工资|薪资|salary|payroll/i.test(text))return '工资'
  if(spending(t)||t.kind==='pending'){
    for(const [category,pattern] of rules)if(pattern.test(text))return category
  }
  return '其他'
}
export function ledger(book){
  // 只在账本视图归类，保留导入时的原始分类。
  const transactions=book.transactions.map(t=>({...t,category:categoryOf(t),refunds:0,collected:0}))
  const active=transactions.filter(t=>!t.mirrorId&&t.kind!=='ignore')
  const entries=new Map(active.map(t=>[t.id,t]))
  for(const row of transactions){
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
    t.bookDate=t.date
    if(receiptOffset(t)){
      t.category=t.kind==='refund'?'退款抵减':'AA 回款抵减'
      t.bookDate=t.cashDate
      t.cost=-t.amount
    }
    t.key=accountKey(t.account,book.accounts)
    t.credit=isCredit(t.account,book.accounts)
    t.income=t.kind==='income'?t.amount:0
    const move=t.kind==='transfer'&&t.transferDirection
    t.inflow=!t.credit&&(move==='in'||['income','collection','refund'].includes(t.kind))?t.amount:0
    t.outflow=t.kind==='repayment'||(!t.credit&&(move==='out'||['expense','fee'].includes(t.kind)))?t.amount:0
    t.debt=t.credit?(['expense','fee'].includes(t.kind)?t.amount:['refund','repayment'].includes(t.kind)?-t.amount:0):0
  }
  return {entries,shares,transactions}
}
export function rateFor(t,settings,quotes,day){
  const {unit}=settings
  if(t.currency===unit)return {factor:1}
  const pair=t.currency==='CNY'||t.currency==='SGD'
  const fixed=rate=>({factor:unit==='CNY'?rate:1/rate})
  if(pair&&t.rate)return fixed(t.rate)
  const q=quotes[day]
  if(q?.[unit]&&q[t.currency])return {factor:q[unit]/q[t.currency],asOf:q.asOf}
  if(pair&&settings.rate)return fixed(settings.rate)
}
export function summary(data,period,settings,quotes={}){
  const [start,end]=period,inside=d=>d>=start&&d<=end
  const s={cost:0,income:0,inflow:0,outflow:0,missing:0,converted:0,groups:Object.create(null),daily:{},rows:[],flowRows:[]}
  for(const t of data.entries.values()){
    const inBook=inside(t.bookDate),inFlow=inside(t.cashDate)
    if(!inBook&&!inFlow)continue
    if(inBook&&t.kind!=='transfer')s.rows.push(t)
    if(inFlow&&(t.inflow||t.outflow))s.flowRows.push(t)
    const accrual=inBook&&(t.cost||t.income)
    const cash=inFlow&&(t.inflow||t.outflow)
    const tradeRate=accrual&&rateFor(t,settings,quotes,t.bookDate)
    const cashRate=cash&&rateFor(t,settings,quotes,t.cashDate)
    if((accrual&&!tradeRate)||(cash&&!cashRate))s.missing++
    else if((accrual||cash)&&t.currency!==settings.unit)s.converted++
    if(tradeRate){
      const cost=Math.sign(t.cost)*Math.round(Math.abs(t.cost)*tradeRate.factor)
      s.cost+=cost;s.income+=Math.round(t.income*tradeRate.factor)
      if(cost){
        s.groups[t.category]=(s.groups[t.category]||0)+cost
        s.daily[t.bookDate]=(s.daily[t.bookDate]||0)+cost
      }
    }
    if(cashRate){
      s.inflow+=Math.round(t.inflow*cashRate.factor)
      s.outflow+=Math.round(t.outflow*cashRate.factor)
    }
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
