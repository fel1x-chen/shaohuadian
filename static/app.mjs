import {preview,rollback,ownTransfer,matchReceipts} from './match.mjs'
import {iso,shift,range,credits,cents,types,ledger,summary,accountsFor,spending,needsReview,rateFor} from './ledger.mjs'
const $=s=>document.querySelector(s),app=$('#app'),modal=$('#modal')
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const icons={
 home:'M3 4h7v7H3zM14 4h7v4h-7zM3 15h7v5H3zM14 12h7v8h-7z',
 list:'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21ZM9 8h6M9 12h6',
 wallet:'M20 8H5a2 2 0 0 1 0-4h13v4M3 6v12a2 2 0 0 0 2 2h15V8m0 4h-5v4h5',
 upload:'M12 16V3M7 8l5-5 5 5M4 15v5h16v-5',
 settings:'M4 6h5m4 0h7M4 12h10m4 0h2M4 18h3m4 0h9M9 4h4v4H9Zm5 6h4v4h-4zm-7 6h4v4H7Z',
 plus:'M12 5v14M5 12h14',left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',close:'M6 6l12 12M18 6 6 18',
 meal:'M4 4v5a3 3 0 0 0 6 0V4M7 4v16m12 0V4c-3 1-5 5-5 10h5',
 bag:'M4.5 7.5h15L21 20H3ZM9 10V6a3 3 0 0 1 6 0v4',
 travel:'M4 17V6q0-3 3-3h10q3 0 3 3v11ZM4 11h16M7 17l-2 4M17 17l2 4M8 14h.5M15 14h.5',
 home2:'M3 10l9-7 9 7M5 9v12h14V9M10 21v-7h4v7',
 book:'M6 17V5a2 2 0 0 1 2-2h11v14H8a2 2 0 0 0 0 4h11m-1-4v4M10 7h5',
 arrow:'M5 8h15l-4-4M19 16H4l4 4',circle:'M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9M12 7v5l3 2',
 coins:'M12 3a9 9 0 1 0 .01 0M9 8l3 4 3-4m-6 4h6m-6 3h6m-3-3v5',
 down:'M12 3v12M7 10l5 5 5-5M4 16v4h16v-4',
 edit:'M4 16 17 3l4 4-13 13H4ZM14 6l4 4',tick:'M4 12l5 5L20 6',
 shield:'M12 3 4 6v6q0 6 8 10 8-4 8-10V6ZM9 12l2 2 4-5'
}
const icon=k=>`<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[k]}"/></svg>`
const badge=(k,style='')=>`<span class="badge ${style}">${icon(k)}</span>`
const btn=(action,name,style='',k='',val='')=>`<button type="button" class="${style}" data-act="${action}" data-val="${esc(val)}">${k?icon(k):''}${name}</button>`
const head=(name,right='')=>`<div class="between head"><h2>${name}</h2>${right}</div>`
const pages={home:'概览',list:'明细',wallet:'账户',upload:'导入',settings:'设置'}
const fmt=n=>(n/100).toLocaleString('zh-CN',{maximumFractionDigits:2,minimumFractionDigits:n%100?2:0})
const money=(n,unit=book.settings.unit)=>n==null?'待核对':(n<0?'−':'')+({SGD:'S$',CNY:'¥',USD:'US$'}[unit]||esc(unit)+' ')+fmt(Math.abs(n))
const today=()=>iso(new Date())
const blank=()=>({accounts:[],transactions:[],batches:[],settings:{unit:'CNY',rate:null,budget:null}})
let book=blank(),version,authenticated,demo=false,page='home',mode='month',anchor=today(),custom=[today().slice(0,8)+'01',today()]
let data,accounts,summaryNow,period,queue=[],plan,flow=false,timer,saving=false
let fx={quotes:{}}
let filter={q:'',kind:'',category:'',account:'',limit:50}
const uid=()=>crypto.randomUUID()
const unique=xs=>[...new Set(xs.filter(Boolean))]
const sortByDate=(a,b)=>((b.bookDate||b.date)+(b.time||'')).localeCompare((a.bookDate||a.date)+(a.time||''))
const pendingReview=()=>data.transactions.filter(needsReview)
const accountNames=()=>unique([...accounts.map(a=>a.name),...credits,'微信余额','支付宝余额','现金','中国银行','建设银行','DBS','中行新加坡'])
const cats=()=>unique(['餐饮','购物','交通','居住','娱乐','医疗','教育','通讯','工资','费用','其他',...data.transactions.map(t=>t.category)])
const currencyOptions=()=>unique(['CNY','SGD','USD',...book.transactions.map(t=>t.currency),...book.accounts.map(t=>t.currency)])
const empty=(text,k='list')=>`<div class="empty">${badge(k)}${text}</div>`
const segments=(action,choices,key)=>`<div class="segments">${Object.entries(choices).map(([v,t])=>btn(action,t,key===v?'on':'','',v)).join('')}</div>`
function toast(text){
  clearTimeout(timer);const el=$('#toast')
  el.hidden=false; el.textContent=text
  timer=setTimeout(()=>el.hidden=true,4000)
}
function fail(e){
  const el=modal.open&&modal.querySelector('.errors')
  if(el)el.textContent=e.message
  else toast(e.message)
}
async function api(route,body,method='POST'){
  const json=!(body instanceof FormData)
  const res=await fetch('/api/'+route,{method:body?method:'GET',headers:{'X-SHD':'1',...(json&&body?{'Content-Type':'application/json'}:{})},body:body&&json?JSON.stringify(body):body})
  if(res.status===401&&route!=='login'){login();throw Error('请登录账本')}
  if(!res.ok)throw Error(res.headers.get('Content-Type')?.includes('json')?(await res.json()).error:'处理失败，请检查账本服务和文件大小')
  return route==='backup'?res.blob():res.json()
}
async function refreshRates(){
  if(demo||!book.transactions.some(t=>t.currency!==book.settings.unit&&!t.mirrorId&&t.kind!=='ignore'))return
  const owner=book
  fx.loading=true
  try{
    const result=await api('rates')
    if(book===owner)fx=result
  }catch{
    if(book===owner)fx={quotes:fx.quotes,offline:true}
  }
  if(book===owner&&!$('#login')&&['home','list'].includes(page))render()
}
async function openBook(){
  const state=await api('book')
  version=state.version;book=state.book||blank();authenticated=state.authenticated
  demo=false;queue=[];reset();refreshRates();go('home')
}
function login(){
  modal.close();app.innerHTML=`<main class="full"><form id="login" class="panel stack" style="max-width:390px;margin:10vh auto">
  <div class="brand"><img src="/logo.svg" alt="">少花点</div><label>账本密码<input type="password" name="password" autocomplete="current-password" required></label><button class="primary">打开账本</button></form></main>`
}
async function save(next,message='已保存',dest=page){
  if(saving)return
  saving=true
  try{
    if(!demo)version=(await api('book',{version,book:next},'PUT')).version
    book=next;queue=[];plan=null;modal.close();page=dest
    refreshRates();render();toast(message)
  }finally{saving=false}
}
function reset(){
  anchor=today();mode='month';flow=false;filter={q:'',kind:'',account:'',category:'',limit:50}
}
function go(dest){
  page=dest;filter={q:'',kind:'',account:'',category:'',limit:50};render();window.scrollTo(0,0)
}
function render(){
  data=ledger(book);accounts=accountsFor(book,data);period=range(anchor,mode,custom)
  summaryNow=summary(data,period,book.settings,fx.quotes)
  const brand=`<img src="/logo.svg" alt="">少花点`
  app.innerHTML=`<aside><div class="brand">${brand}</div><nav class="nav">${Object.entries(pages).map(([k,v])=>btn('go',v,page===k?'active':'',k,k)).join('')}</nav>
  <div class="sidefoot muted"><div class="row">${icon('shield')}${demo?'示例模式':authenticated?'私人账本':'本机账本'}</div><small>${demo?'修改仅在本次预览生效':'手动导入 · 自主管理'}</small></div></aside>
  <main><header class="between"><h1 class="desktop">${page==='home'?'账本概览':pages[page]+({list:'流水',wallet:'与待付',upload:'账单',settings:''}[page]||'')}</h1><div class="mobile brand">${page==='home'?brand:pages[page]}</div>
  <div class="actions">${page!=='upload'?btn('go','导入账单','secondary','upload','upload'):''}${btn('new','记一笔','primary','plus')}</div></header>
  ${demo?`<div class="banner between"><b>示例账本 · 不保存修改</b>${btn('exit','返回我的账本','minor','right')}</div>`:''}
  ${['home','list'].includes(page)?periodBar():''}
  ${({home,list,wallet,upload,settings})[page]()}</main>`
  if(page==='upload')wireDrop()
}
function periodBar(){
  const [s,e]=period
  const title=mode==='month'?s.slice(0,4)+' 年 '+Number(s.slice(5,7))+' 月':mode==='year'?s.slice(0,4)+' 年':mode==='day'?s: (s.slice(0,4)===e.slice(0,4)?s.slice(5):s)+' 至 '+e.slice(5)
  return `<div class="period between"><div class="row">${mode!=='custom'?btn('prev','<span hidden>上一期</span>','square','left'):''}${btn('date',title,'range square')}${mode!=='custom'?btn('next','<span hidden>下一期</span>','square','right'):''}</div>
    ${segments('mode',{day:'日',week:'周',month:'月',year:'年',custom:'自选'},mode)}</div>
    ${summaryNow.missing?`<div class="notice warn head">${fx.loading?'正在获取历史汇率，暂有':fx.offline?'汇率更新失败，有':'有'} ${summaryNow.missing} 笔外币未计入合计。${fx.loading?'':btn('rates','重试','minor')+btn('prefs','汇率设置','minor')}</div>`:''}`
}

function upcoming(){
  return accounts.filter(a=>a.type==='credit'&&a.bill>0).sort((a,b)=>(a.dueDate||'9999').localeCompare(b.dueDate||'9999'))
}
function grouped(rows,key){
  const map=new Map()
  for(const r of rows)map.set(r.currency,(map.get(r.currency)||0)+r[key])
  return [...map].map(([c,n])=>money(n,c)).join(' / ')||'—'
}
const track=(p,color)=>`<div class="track"><i style="width:${Math.min(100,Math.max(0,p))}%;background:${color}"></i></div>`
function home(){
  const s=summaryNow, budget=mode==='month'&&book.settings.budget,review=pendingReview().length,bills=upcoming()
  const recent=[...(flow?s.flowRows:s.rows)].sort(flow?(a,b)=>b.cashDate.localeCompare(a.cashDate):sortByDate).slice(0,6)
  const isEmpty=!book.transactions.length
  return `<div class="stack">
  <div class="cols"><section class="hero panel"><div class="between"><span class="muted">${flow?'资金流出':'实际开销'} · ${book.settings.unit}${s.converted?` <small>· 已折算 ${s.converted} 笔</small>`:''}</span>${btn('flow',flow?'实际收支':'资金流水','hero-action','arrow')}</div>
  <div class="big">${money(flow?s.outflow:s.cost)}</div><div class="under"><div><small>${flow?'资金流入':'收入'}</small><strong>${money(flow?s.inflow:s.income)}</strong></div><div><small>${flow?'净现金流':'结余'}</small><strong>${money(flow?s.inflow-s.outflow:s.income-s.cost)}</strong></div></div></section>
  <section class="panel summarybox"><div><div class="between"><h3>${budget?'本月预算':'支出概况'}</h3>${btn('prefs',budget?'调整预算':'设置预算','minor','edit')}</div>
  ${budget?`<div class="stat">${money(budget-s.cost)}</div>${track(100*s.cost/budget,s.cost>budget?'#bd7156':'#699963')}<small>${s.cost>budget?'已超支':'剩余'} · 总预算 ${money(budget)}</small>`:`<div class="stat">${s.rows.filter(t=>t.cost>0).length} <small>笔消费</small></div><small>按个人实际承担金额统计</small>`}</div>
  <div class="recents"><div><small>尚待收回</small><strong>${grouped(data.shares,'due')}</strong></div><div><small>${bills.length?'最近应还 '+esc(bills[0].dueDate?.slice(5)||''):'最近应还'}</small><strong>${bills.length?money(bills[0].bill,bills[0].currency):'—'}</strong></div></div></section></div>
  ${review?`<div class="notice warn between">${review} 笔流水需要你确认${btn('review','去核对','minor','right')}</div>`:''}
  ${isEmpty?`<section class="panel"><div class="between wrap">${badge('upload')}<div class="grow"><h2>从一份账单开始</h2><p class="muted">微信、支付宝或银行卡都可以。下次只补新账单，重复记录会先核对。</p></div><div class="actions">${btn('demo','看示例','secondary')}${btn('go','选择文件','primary','upload','upload')}</div></div></section>`:''}
  <div class="cols"><div class="stack">
  ${!isEmpty&&!flow&&mode!=='day'?chart(s):''}
  <section class="panel">${head(flow?'近期资金流水':'最近记录',btn('go','查看全部','minor','right','list'))}${recent.map(t=>item(t,flow)).join('')||empty('这段时间没有记录')}</section></div>
  <div class="stack"><section class="panel">${head('消费分类')}${groups(s)}</section>${coverage(false)}</div></div></div>`
}
function groups(s){
  const colors=['#337960','#d89952','#769ad0','#ad8bc8','#9fb85b','#73ada4']
  const rows=Object.entries(s.groups).filter(([,n])=>n).sort((a,b)=>b[1]-a[1])
  const gross=rows.reduce((sum,[,n])=>sum+Math.max(0,n),0)
  return rows.map(([c,n],i)=>{
    if(n<0)return `<div class="legend between offset">${btn('category',esc(c),'minor','',c)}<b>${money(n)}</b></div>`
    const pct=n/gross*100,color=colors[i%colors.length]
    return `<div class="legend"><div class="between"><span class="row grow"><i style="background:${color}"></i>${btn('category',esc(c),'minor','',''+c)}<small>${Math.round(pct)}%</small></span><b>${money(n)}</b></div>${track(pct,color)}</div>`
  }).join('')||empty('有消费后显示分类占比','bag')
}
function chart(s){
  const group=mode==='year'||(new Date(period[1])-new Date(period[0]))/86400000>40
  const points=new Map()
  for(let d=period[0];d<=period[1];d=shift(d,1)){
    const k=group?d.slice(0,7):d
    points.set(k,(points.get(k)||0)+(s.daily[d]||0))
  }
  const max=Math.max(0,...points.values()),min=Math.min(0,...points.values())
  const span=max-min||1,interval=Math.ceil(points.size/7)
  const caption=min<0?'最低 '+money(min):'峰值 '+money(max)
  return `<section class="panel">${head(group?'每月开销':'每日开销',`<small>${caption}</small>`)}
    <div class="chart${min<0?' signed':''}" style="--zero:${-min/span*100}%">${[...points].map(([date,n],i)=>`
      <div class="bar" title="${date} · ${money(n)}"><div><i class="${n<0?'offset':''}" style="height:${Math.abs(n)/span*100}%;opacity:${n?1:0.16}"></i></div>
      <small>${i%interval===0?group?Number(date.slice(-2))+'月':date.slice(-2):''}</small></div>`).join('')}</div></section>`
}


const labelMap={'餐饮':['meal','alt'],'购物':['bag','purple'],'工资':['coins',''],'交通':['travel','blue'],'居住':['home2','alt'],'教育':['book','blue']}
const transferLabels={in:'本人互转 · 转入',out:'本人互转 · 转出'}
const typeLabel=t=>t.cost<0?'按到账日抵减':t.targetId?types[t.kind]+' · 已关联':transferLabels[t.transferDirection]||types[t.kind]
function reviewReason(t){
  const receipt=kind=>kind==='collection'||kind==='refund'
  return receipt(t.kind)&&!receipt(data.entries.get(t.candidateId)?.kind)?types[t.kind]+'待关联':'疑似重复'
}
function item(t,showCash=false){
  const cashView=showCash&&(t.inflow||t.outflow), gross=t.amount
  const amount=cashView?t.inflow||t.outflow:spending(t)||t.cost<0?t.cost:gross
  const positive=cashView?t.inflow:t.income
  const prefix=positive?'+':cashView||spending(t)&&amount?'−':''
  const note=t.mirrorId?'已合并':needsReview(t)?reviewReason(t):t.kind==='pending'?'预计待扣':t.kind==='payable'?'待付':t.due?'待收 '+money(t.due,t.currency):t.share!=null?'AA 已结清':t.returned?'已退 '+money(t.returned,t.currency):t.kind!=='expense'?typeLabel(t):''
  return `<button class="item" data-act="edit" data-val="${esc(t.id)}">${badge(...(Object.hasOwn(labelMap,t.category)?labelMap[t.category]:[t.kind==='expense'?'bag':'arrow','']))}
  <span class="grow"><b class="clip">${esc(t.name)}</b><small class="clip">${esc((cashView?t.cashDate:flow==='raw'?t.date:t.bookDate||t.date)?.slice(5))} · ${esc(t.category)} · ${esc(t.account||t.source)}</small></span>
  <span class="right"><span class="money ${positive?'positive':''}">${prefix}${money(amount,t.currency)}</span>${note?`<small class="${needsReview(t)?'danger':''}">${note}</small>`:''}</span></button>`
}
function options(items,val){
  return Object.entries(Array.isArray(items)?Object.fromEntries(items.map(x=>[x,x])):items).map(([key,name])=>`<option value="${esc(key)}" ${String(val)===key?'selected':''}>${esc(name)}</option>`).join('')
}
function select(key,label,items,val,extra=''){
  return `<label>${label}<select name="${key}" ${extra}>${options(items,val)}</select></label>`
}
function field(key,label,value='',extra='',type='text'){
  return `<label>${label}<input name="${key}" type="${type}" value="${esc(value)}" ${extra}></label>`
}
function amountField(key,label,n,extra=''){
  return field(key,label,n==null?'':n/100,'step="0.01" min="0" inputmode="decimal" placeholder="未填写" '+extra,'number')
}
const hints=(id,values)=>`<datalist id="${id}">${values.map(x=>`<option value="${esc(x)}"></option>`).join('')}</datalist>`
function list(){
  const drop=(key,choices)=>`<select aria-label="${Object.values(choices)[0]}" data-filter="${key}">${options(choices,filter[key])}</select>`
  const map=xs=>Object.fromEntries(xs.map(x=>[x,x]))
  const kinds={...types}
  if(!flow)delete kinds.transfer
  return `<section class="panel"><div class="between wrap head">${segments('view',{book:'实际收支',cash:'资金流水',raw:'原始记录'},flow==='raw'?'raw':flow?'cash':'book')}${btn('review','待确认 '+pendingReview().length,'minor','circle')}</div><div class="search">
    <input id="query" placeholder="搜索商户、备注或单号" value="${esc(filter.q)}">
    ${drop('kind',{'':'全部类型',...kinds,review:'待确认（全部日期）',due:'未收齐（全部日期）'})}
    ${drop('account',{'':'全部账户',...map(accountNames())})}${drop('category',{'':'全部分类',...map(cats())})}</div>
    <div class="gap" id="results">${results()}</div></section>`
}
function results(){
  const all=filter.kind==='review'||filter.kind==='due'
  let rows=all?filter.kind==='review'?pendingReview():data.shares:flow==='raw'?data.transactions.filter(t=>t.date>=period[0]&&t.date<=period[1]):flow?summaryNow.flowRows:summaryNow.rows
  rows=rows.filter(t=>(all||!filter.kind||t.kind===filter.kind)&&(!filter.account||filter.account===t.account||filter.account===t.key)&&(!filter.category||t.category===filter.category)&&[t.name,t.ref,t.note,t.source,t.date,t.amount/100].join(' ').toLowerCase().includes(filter.q.toLowerCase())).sort(flow===true&&!all?(a,b)=>b.cashDate.localeCompare(a.cashDate):sortByDate)
  const spend=rows.filter(t=>t.cost)
  const reasons=new Map()
  if(filter.kind==='review')for(const t of rows){
    const label=reviewReason(t)
    reasons.set(label,(reasons.get(label)||0)+1)
  }
  return `<div class="muted between wrap"><small>${all?'跨账期 · ':''}共 ${rows.length} 笔</small><small>${!flow&&spend.length?'开销 '+grouped(spend,'cost'):''}</small></div>
  ${reasons.size?`<small>${[...reasons].map(([label,n])=>label+' '+n+' 笔').join(' · ')}</small>`:''}
  ${rows.slice(0,filter.limit).map(t=>item(t,flow===true&&!all)).join('')||empty('找不到符合条件的记录')}${rows.length>filter.limit?btn('more','查看更多','fill'):''}`
}
function wallet(){
  const cash=accounts.filter(a=>a.type==='cash'),credit=accounts.filter(a=>a.type==='credit')
  const all=[...data.entries.values()],waiting=all.filter(t=>t.kind==='pending'||t.kind==='payable')
  const bills=upcoming()
  const box=(title,rows,key)=>`<section class="panel tile"><small>${title}</small><div class="stat">${grouped(rows,key)}</div></section>`
  const col=(title,rows,creditMode)=>`<section class="panel">${head(title,btn('account','添加','minor','plus',creditMode?'credit':'cash'))}
    ${rows.map(a=>{
      const i=accounts.indexOf(a)
      return `<button class="item" data-act="account" data-val="${i}">${badge(creditMode?'wallet':'coins',creditMode?'blue':'')}<span class="grow"><b class="clip">${esc(a.name)}</b>
      <small>${creditMode?`可用 ${money(a.available,a.currency)} · 总额 ${money(a.limit,a.currency)}`:a.asOf?'核对于 '+esc(a.asOf):'未设置期初余额'}</small>
      ${creditMode&&a.asOf?`<small>${esc(a.asOf)} 核对${a.temp?' · 临额 '+money(a.temp,a.currency):''}${a.frozen?' · 冻结 '+money(a.frozen,a.currency):''}</small>`:''}</span>
      <span class="right"><b>${money(a.value??a.change,a.currency)}</b><small>${a.value==null?'记录变动':creditMode?'估算待还':'估算余额'}</small></span>${icon('right')}</button>`
    }).join('')||empty(creditMode?'添加花呗、月付、白条或信用卡':'可添加人民币或新元账户','wallet')}</section>`
  const verified=accounts.filter(a=>a.value!=null)
  const netRows=[...verified.map(a=>({...a,net:a.type==='credit'?-a.value:a.value})),...data.shares.map(t=>({...t,net:t.due})),...waiting.filter(t=>t.kind==='payable').map(t=>({...t,net:-t.amount}))]
  return `<div class="stack"><div class="tiles">${box('已核对账户估算净资产',netRows,'net')}${box('本期应还 · 最近核对值',bills,'bill')}${box('AA 待收',data.shares,'due')}</div>
  <small>净资产含已设余额的账户、应收和已确认待付。账户余额从核对日结束后开始推算，转账或换汇后请重新核对。</small>
  <div class="split ministack start">${col('信用与待还',credit,true)}${col('现金与存款',cash,false)}</div>
  ${bills.length?`<section class="panel">${head('还款日历','<small>按还款日排序</small>')}${bills.map(a=>`<button class="item" data-act="account" data-val="${accounts.indexOf(a)}">${badge('circle','alt')}<span class="grow"><b>${esc(a.name)}</b><small>${esc(a.dueDate||'日期待核对')} · ${esc(a.asOf)} 核对</small></span><b>${money(a.bill,a.currency)}</b>${icon('right')}</button>`).join('')}</section>`:''}
  <div class="split ministack start"><section class="panel">${head('先用后付',btn('pending','添加订单','minor','plus'))}${waiting.map(t=>item(t)).join('')||empty('暂无待付订单','circle')}</section><section class="panel">${head('AA 待收',btn('goDue','查看明细','minor','right'))}${data.shares.map(t=>item(t)).join('')||empty('暂无待收款','coins')}</section></div></div>`
}
function coverage(full){
  const last=new Map()
  for(const b of book.batches)for(const f of b.files){
    if(!f.count||!f.to)continue
    const key=f.account||f.source
    if((last.get(key)||'')<f.to)last.set(key,f.to)
  }
  return `<section class="panel">${head('各来源最新记录',full?'':btn('go','补账','minor','right','upload'))}
    ${[...last].map(([name,day])=>`<div class="between item"><b class="grow clip">${esc(name)}</b><span class="muted">${esc(day)}</span></div>`).join('')||'<p class="muted">还没有导入过文件</p>'}
    ${last.size?'<small>最后一笔交易日期，仅供下次选择时间范围参考。</small>':''}</section>`
}
function upload(){
  return `<div class="cols"><div class="stack"><section class="panel">${head('选择要补的账单',btn('template','下载模板','minor','down'))}
  <input hidden type="file" id="picker" accept=".csv,.xls,.xlsx,.pdf,.zip" multiple>
  <button type="button" class="drop fill ${queue.length?'compact':''}" data-act="pick" id="drop">${queue.length?icon('plus')+'继续添加文件':badge('upload')+'<strong>选择文件或拖到这里</strong><span>支持多选 · CSV / Excel / PDF / ZIP</span>'}</button>
  <p id="status" class="muted gap">${queue.length?'确认预览后才会保存。':'不用凑齐所有账户，时间重叠也可以。加密 ZIP 可直接输入解压码。'}</p>
  <div id="preview">${queue.length?showPlan():''}</div></section>
  <section class="panel">${head('导入记录')}${[...book.batches].reverse().map(b=>`<div class="item"><div class="grow"><b>${esc(b.createdAt.slice(0,10))} · ${b.files.length} 份文件</b><small class="clip">${b.files.map(f=>esc(f.filename)).join('、')}</small>
  <small>新增 ${b.added} · 更新 ${b.updated} · 跳过 ${b.skipped}</small></div>${btn('undo','撤回','minor danger','',b.id)}</div>`).join('')||empty('导入后可以整批撤回','list')}</section></div>
  <div class="stack">${coverage(true)}
  <section class="panel stack">${head('每次要传哪些？')}<div><b>日常开销</b><p class="muted">只选这段时间用过的微信、支付宝账单。已列明的花呗消费不用再传。</p></div>
  <div><b>银行卡和 PayNow</b><p class="muted">有直接刷卡、收工资或转账，再补对应账户流水。核对余额时再补其他卡。</p></div>
  <div><b>月付和先用后付</b><p class="muted">只看到还款时，补平台订单或手动记一笔。额度和到期日在账户页核对。</p></div>
  <details><summary>文件说明</summary><p>表格优先。银行 PDF 仅支持能识别的文字版式，扫描件请改用表格。格式未识别时可使用通用模板。上传总量不超过 64 MiB。</p></details></section></div></div>`
}
function showPlan(){
  plan=preview(book,queue.filter(f=>f.rows.length))
  const errors=queue.reduce((n,f)=>n+f.errors.length,0)
  return `<div class="gap stack tight">${queue.map((f,i)=>`<div class="faint stack tight">
    <div class="row"><b class="grow clip">${esc(f.filename)}</b>${btn('omit','移除','minor','',i)}</div>
    <details ${f.errors.length||f.source==='通用'||f.expanded?'open':''}><summary>${esc(f.source||'待处理')} · ${f.rows.length} 笔${f.account?' · '+esc(f.account):''}</summary>
    ${f.rows.length?`<div class="split">${select('source','来源',unique([f.source,'通用','微信','支付宝','中国银行','建设银行','DBS','中行新加坡','花呗','抖音月付','京东白条']),f.source,`data-file="${i}"`)}
    ${field('account','账户（可选）',f.account,`placeholder="沿用每笔付款方式" data-file="${i}" list="acctlist"`)}</div>
    <details><summary>预览 ${f.rows.length} 笔</summary>${f.rows.slice(0,12).map(t=>`<p>${esc(t.date)} · ${esc(t.name)} · ${esc(transferLabels[ownTransfer(t,book.settings.ownerName)]||typeLabel(t))} · ${money(t.amount,t.currency)} · ${esc(t.account)}</p>`).join('')}${f.rows.length>12?'<small>仅预览前 12 笔</small>':''}</details>`:''}
    </details>    ${f.errors.length?`<div class="errors">${f.errors.slice(0,6).map(esc).join('<br>')}${f.errors.length>6?' …':''}</div>`:''}
    ${f.locked?`<div class="row"><input id="zip${i}" name="zipPassword" aria-label="账单解压码" type="password" autocomplete="off" placeholder="输入文件解压码">${btn('unlock','解压','secondary','',i)}</div><small>只用于打开本次文件，解压码不写入账本。</small>`:''}</div>`).join('')}${hints('acctlist',accountNames())}
    <div><b>新增 ${plan.added} · 重复 ${plan.skipped} · 更新 ${plan.updated}</b><p class="muted">已关联 ${plan.matched} 笔${plan.offsets?' · 按到账日抵减 '+plan.offsets+' 笔':''} · 待确认 ${plan.review} 笔${plan.transfers?' · 本人互转 '+plan.transfers+' 笔':''}</p></div>
    ${errors?`<div class="notice warn">有 ${errors} 项解析提示或错误，未识别内容不会入账，请核对原文件。</div>`:''}
    <div class="actions">${btn('discard','取消','secondary')}${plan.batchId?btn('commit',errors?'仅导入已识别记录':'确认导入','primary','tick'):'<small>没有可新增或更新的记录</small>'}</div></div>`
}
function wireDrop(){
  const el=$('#drop')
  el.ondragover=e=>{e.preventDefault();el.classList.add('over')}
  el.ondragleave=()=>el.classList.remove('over')
  el.ondrop=e=>{e.preventDefault();el.classList.remove('over');parseFiles(e.dataTransfer.files).catch(fail)}
}
async function parseFiles(files){
  if(!files.length)return
  const payload=new FormData()
  for(const f of files)payload.append('files',f)
  const status=$('#status'),drop=$('#drop')
  drop.disabled=true;status.textContent='正在读取 '+files.length+' 份文件…'
  try{
    const result=await api('parse',payload)
    if(drop.isConnected){
      queue.push(...result.files)
      result.files.forEach((f,i)=>{if(f.errors.some(x=>x.includes('解压密码')))f.locked=files[i]})
      render()
    }
  }catch(e){status.textContent=e.message}finally{drop.disabled=false}
}
function settings(){
  return `<div class="stack"><div class="split ministack start"><section class="panel stack">
  ${head('账本设置')}<button class="item" data-act="prefs">${badge('coins')}<span class="grow"><b>预算与币种</b><small>${book.settings.unit} · ${book.settings.budget?'月预算 '+money(book.settings.budget):'未设置预算'}</small></span>${icon('right')}</button>
  <button class="item" data-act="owner">${badge('arrow')}<span class="grow"><b>本人互转</b><small>${book.settings.ownerName?'已开启自动识别':'设置账单上的本人姓名'}</small></span>${icon('right')}</button>
  ${btn(demo?'exit':'demo',demo?'退出示例':'试用示例账本','secondary','book')}
  ${authenticated?btn('logout','退出登录','secondary'):''}</section>
  <section class="panel stack">${head('数据管理')}<p class="muted">${demo?'示例修改只在此页生效。':'共 '+book.transactions.length+' 条原始记录 · '+book.batches.length+' 次导入'}</p>
  ${btn('csv','导出全部明细 CSV','secondary','down')}${demo?'':btn('backup','加密备份','primary','shield')+btn('restore','从备份恢复','secondary','upload')}
  <small>CSV 适合查看，恢复账本请使用加密备份。请自行保管备份密码。</small></section></div>
  <section class="panel stack tight">${head('统计说明')}<p>实际开销按消费日统计，扣除已确认的退款和其他人承担的部分。还款本金、本人转账及 AA 回款不计收入或开销。</p>
  <p>退款和 AA 回款自动匹配原消费。没有原单时按到账日抵减开销，之后关联会撤销这笔抵减。已关闭的订单不重复冲减。</p>
  <p>消费分类优先使用你手动设置的分类。导入时合并账单里的同义分类，缺少分类时按商户和商品描述识别，无法判断的保留在「其他」。</p>
  <p>资金流水只汇总已知现金、银行卡存款和钱包的实际进出。仅有原订单退款状态时，不会猜测退款到账日期。</p>
  <p>本人互转按账户分别记录转入和转出。只导入一方账单时，流水只显示这一方。</p>
  <p>信用额度与余额以手动核对为准。估算余额只使用核对日之后已记录的变动。建议定期用对账单确认。</p>
  <small>${authenticated?'账本由当前私人服务器保存。':'账本保存在这台电脑上。'}导入原文件不长期保留。</small></section></div>`
}


function show(title,body,id='confirm',submit='保存',other=''){
  modal.innerHTML=`<div class="between head"><h2>${title}</h2>${btn('close','关闭','minor','close')}</div>
  <form class="stack" id="${id}">${body}<div role="alert" class="errors"></div>
  <div class="actions">${other}${btn('close','取消','secondary')}<button class="primary" type="submit">${submit}</button></div></form>`
  if(!modal.open)modal.showModal()
}
let confirmed
function ask(title,message,action,next){
  confirmed=next
  show(title,`<p>${message}</p>`,'confirm',action)
}
function conversion(t,day,amount,label){
  if(!amount||t.currency===book.settings.unit)return ''
  const rate=rateFor(t,book.settings,fx.quotes,day)
  if(!rate)return ''
  const source=rate.asOf?'欧洲央行 '+rate.asOf:'手动汇率'
  return `<div><small>${label}约 ${money(Math.round(amount*rate.factor))} · 1 ${esc(t.currency)} ≈ ${rate.factor.toFixed(5)} ${esc(book.settings.unit)} · ${esc(source)}</small></div>`
}
function edit(id='',kind='expense',parent=null){
  const old=data.transactions.find(t=>t.id===id)
  const t=old||{name:parent?(kind==='refund'?'退款 · ':'AA · ')+parent.name:'',date:today(),currency:parent?.currency||book.settings.unit,account:kind==='refund'?parent.account:kind==='collection'?'微信余额':'',kind,category:parent?.category||'',targetId:parent?.id}
  const e=data.entries.get(id)
  const category=t.cost<0?book.transactions.find(r=>r.id===id).category:t.category
  const children=book.transactions.filter(r=>id&&(r.targetId===id||r.mirrorId===id))
  const info=old?`<div class="faint"><div class="row wrap"><b>${esc(t.source)}</b><small>${esc(t.date)} ${esc(t.time)}</small>
    ${e&&spending(e)?`<span class="tag">开销 ${money(e.cost,e.currency)} · 待收 ${money(e.due,e.currency)}</span>`:''}</div>
    ${t.matchReason?`<small>自动关联依据 · ${esc(t.matchReason)}</small>`:''}
    ${e?conversion(e,e.bookDate,Math.abs(e.cost)||e.income,e.cost<0?'抵减':e.cost?'开销':'收入'):''}
    ${e&&(e.cashDate!==e.date||!(e.cost||e.income))?conversion(e,e.cashDate,e.inflow||e.outflow,e.inflow?'流入':'流出'):''}
    ${t.ref?`<small class="clip">单号 ${esc(t.ref)}</small>`:''}
    ${e?.returned?`<small>累计退款 ${money(e.returned,e.currency)}</small>`:''}
    ${t.kind==='payable'?btn('settle','确认扣款','minor','tick',id):''}
    ${e&&spending(e)?`<div class="row wrap">${btn('refund','添加退款','minor','arrow',id)}${btn('collection','添加 AA 回款','minor','plus',id)}</div>`:''}
    ${children.map(r=>btn('edit',esc(r.name)+' · '+money(r.amount,r.currency),'minor','right',r.id)).join('')}</div>`:''
  show(old?'交易详情':kind==='pending'?'先用后付':'记一笔',`
    ${info}
    <input type="hidden" name="id" value="${esc(id)}">
    ${field('name','商户或名称',t.name,'required maxlength="180" placeholder="例如  朋友聚餐"')}
    <div class="split">${amountField('amount','原始金额',t.amount,'required max="999999999999"')}${select('currency','币种',currencyOptions(),t.currency)}
    ${select('kind','类型',types,t.kind)}${field('date','发生日期',t.date,'required','date')}</div>
    <div id="direction">${select('transferDirection','当前账户的流水方向',{'':'请选择',in:'转入',out:'转出'},t.transferDirection||(old&&t.kind==='income'?'in':old&&t.kind==='expense'?'out':''),'required')}</div>
    <div class="split">${field('account','账户或支付方式',t.account,'list="accounts" placeholder="选择或填写"')}${field('category','分类',category,'list="cats" placeholder="其他"')}</div>
    ${hints('accounts',accountNames())}${hints('cats',cats())}
    <div id="funding">${field('funding','还款扣款账户（可选）',e?.funding,'list="accounts" placeholder="例如 建设银行"')}</div>
    <div id="link"></div>
    <details id="aa" ${t.share!=null||e?.collected?'open':''}><summary>AA 分摊 · 我只承担一部分</summary>
    <div class="split">${field('persons','均摊人数（含自己）','','min="2" max="10000" placeholder="按人数拆分"','number')}${amountField('share','本人份额',t.share)}</div>
    <p>不均摊时直接填本人份额。留空按已关联回款抵减。未收齐的部分计入待收。</p></details>
    <details ${t.note?'open':''}><summary>备注和流水日期</summary>
    <label>备注<textarea name="note" rows="2">${esc(t.note)}</textarea></label>
    ${field('paidDate','实际收付日期（与发生日期不同时填写）',t.paidDate,'','date')}</details>
    `,'entry','保存',old&&!t.batchId?btn('delete','删除','danger','',id):'')
  const form=$('#entry')
  function relations(){
    const kind=form.elements.kind.value,match=data.entries.get(t.mirrorId||t.candidateId)
    const receipt=['collection','refund'].includes(kind)&&!(match&&['collection','refund'].includes(match.kind))
    $('#aa').hidden=!['expense','payable'].includes(kind)
    $('#funding').hidden=kind!=='repayment'
    $('#direction').hidden=form.elements.transferDirection.disabled=kind!=='transfer'
    const target=t.targetId||t.candidateId||t.mirrorId
    const rows=data.transactions.filter(p=>!p.mirrorId&&p.id!==id&&p.currency===form.elements.currency.value&&
      (receipt?spending(p)||(p.kind==='ignore'&&p.id===t.targetId):p.kind!=='ignore'&&p.amount===cents(form.elements.amount.value))).sort(sortByDate)
    const describe=p=>p.date+' · '+p.name.slice(0,22)+' · '+money(p.amount,p.currency)+' · '+p.source
    const opts=rows.map(p=>`<option value="${esc(p.id)}" ${p.id===(receipt?t.targetId:t.mirrorId)?'selected':''}>${esc(describe(p))}</option>`).join('')
    const candidate=rows.find(p=>p.id===target)
    $('#link').innerHTML=(candidate&&t.candidateId?`<div class="notice warn">可能关联 ${esc(describe(candidate))} ${btn('suggest','采用','minor','tick',candidate.id)}</div>`:'')+
    (receipt?`<label>对应哪笔消费<select name="targetId"><option value="">无原单，按到账日抵减开销</option>${opts}</select></label>`:id&&rows.length?`<details ${target?'open':''}><summary>与另一条记录合并</summary><label>本条仅作凭证，保留下列交易<select name="mirrorId"><option value="">独立记账</option>${opts}</select></label></details>`:'')
  }
  form.elements.kind.onchange=relations;form.elements.currency.onchange=relations;form.elements.amount.onchange=relations
  form.elements.persons.oninput=()=>{
    const n=Number(form.elements.persons.value)
    if(n>=2)form.elements.share.value=(Math.round((cents(form.elements.amount.value)-(e?.returned||0))/n)/100).toFixed(2)
  }
  relations()
}
function submitEntry(f){
  const next=structuredClone(book)
  const old=next.transactions.find(t=>t.id===f.id)
  const t=old||{id:uid(),source:'手记'}
  const amount=cents(f.amount),s=['expense','payable'].includes(f.kind)&&f.share!==''?cents(f.share):null
  if(!f.name.trim()||amount<=0)throw Error('填写名称和大于零的金额')
  const children=next.transactions.filter(r=>r.targetId===t.id)
  if(children.length&&((!spending(f)&&!(t.kind==='ignore'&&f.kind==='ignore'))||children.some(r=>r.currency!==f.currency)))throw Error('请先解除相关的退款或 AA 记录')
  const refunded=Math.max(t.refunded||0,children.filter(r=>r.kind==='refund'&&!r.mirrorId).reduce((sum,r)=>sum+r.amount,0))
  if(amount<refunded)throw Error('原始金额小于已退款金额，请先核对退款')
  if(s!=null&&s>amount-refunded)throw Error('本人份额不能超过扣除退款后的消费')
  if(f.mirrorId&&next.transactions.some(r=>r.targetId===t.id||r.mirrorId===t.id))throw Error('此记录已有其他凭证或回款关联，请先解除关联')
  const target=next.transactions.find(r=>r.id===f.targetId)
  if(target){
    const others=next.transactions.filter(r=>r.id!==t.id&&r.targetId===target.id&&r.kind===f.kind&&!r.mirrorId).reduce((n,r)=>n+r.amount,0)
    if(others+amount>target.amount)throw Error('累计金额已超出原消费，请检查关联记录')
  }
  Object.assign(t,{name:f.name.trim(),date:f.date,paidDate:f.paidDate||'',category:f.category.trim()||'其他',account:f.account.trim()||'现金',kind:f.kind,currency:f.currency,amount,share:s,note:f.note.trim(),reviewed:true})
  delete t.targetId;delete t.candidateId;delete t.mirrorId;delete t.matchReason
  if(f.kind==='repayment')t.funding=f.funding.trim()
  else delete t.funding
  if(f.kind==='transfer')t.transferDirection=f.transferDirection
  else delete t.transferDirection
  if(f.targetId)t.targetId=f.targetId
  if(f.mirrorId)t.mirrorId=f.mirrorId
  if(!old)next.transactions.push(t)
  if(spending(t))matchReceipts(next.transactions)
  return save(next)
}
function account(val){
  const a=accounts[Number(val)]||{type:val,currency:book.settings.unit}
  const existing=a.name!==undefined
  const credit=a.type==='credit'
  show(credit?'信用账户':'存款或现金',`
    <input type="hidden" name="type" value="${a.type}">
    ${field('name','账户名称',a.name,existing?'readonly':'required list="names" placeholder="例如 花呗或 DBS"')}
    ${hints('names',credit?credits:['现金','中国银行','建设银行','DBS','中行新加坡','微信余额','支付宝余额'])}
    <div class="split">${select('currency','币种',existing?[a.currency]:currencyOptions(),a.currency)}${field('asOf','核对日期（当天结束）',a.asOf||today(),'required','date')}
    ${credit?amountField('limit','总额度',a.limit)+amountField('available','可用额度',a.available):''}
    ${amountField('balance',credit?'全部待还':'账户余额',a.balance)}
    ${credit?amountField('bill','本期剩余应还',a.bill)+field('dueDate','还款日',a.dueDate,'','date'):''}</div>
    ${credit?`<details><summary>临时额度与冻结金额</summary><div class="split">${amountField('temp','临时额度',a.temp)}${amountField('frozen','冻结金额',a.frozen)}${field('expiry','临额到期',a.expiry,'','date')}</div></details>`:''}
    <small>只填需要跟踪的数字。估算${credit?'欠款':'余额'}从核对日次日开始计算。${credit?'额度、本期应还按平台显示值填写，不随估算值自动调整。':''}</small>`,'acct','保存',book.accounts.some(x=>x.name===a.name&&x.currency===a.currency)?btn('removeAccount','移除核对值','danger','',val):'')
}
function submitAccount(f){
  const next=structuredClone(book)
  f.name=f.name.trim()
  if(!f.name)throw Error('请填写名称')
  for(const k of ['limit','available','balance','bill','temp','frozen'])if(k in f)f[k]=f[k]===''?null:cents(f[k])
  const old=next.accounts.find(a=>a.name===f.name&&a.currency===f.currency)
  if(old&&old.asOf>f.asOf)throw Error('已有更新的核对日期')
  if(old)Object.assign(old,f)
  else next.accounts.push(f)
  return save(next)
}
function prefs(){
  const s=book.settings
  show('预算与汇率',`${select('unit','统计币种',{CNY:'人民币 CNY',SGD:'新加坡元 SGD'},s.unit)}
  ${amountField('budget','每月预算（按统计币种填写）',s.budget)}
  <small>自动使用欧洲央行历史参考汇率。收支按交易日、流水按收付日折算。当天未公布时取此前最近的报价。点开外币明细可查看汇率。</small>
  ${field('rate','缺少报价时，1 新元折合人民币（可选）',s.rate,'step="0.000001" min="0.000001" placeholder="自动查询，无需填写"','number')}
  <small>已单独保存的手动汇率优先。只下载公开汇率表，账单不会发给汇率服务。</small>`,'preferences')
}
function chooseDate(){
  show('选择日期',mode==='custom'?field('start','开始日期',period[0],'required','date')+field('end','结束日期',period[1],'required','date'):field('date','跳转至所在周期',anchor,'required','date'),'dateForm','确定',btn('today','今天','minor'))
}
function saveFile(name,blob){
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}
function csv(template){
  const rows=[['日期','名称','金额','类型','账户','币种','分类','交易单号','原交易单号','备注']]
  if(!template){
    rows[0].push('来源','实际开销','已合并','本人份额','记录编号','关联编号','资金方向')
    for(const t of data.transactions)rows.push([t.date,t.name,t.amount/100,types[t.kind],t.account,t.currency,t.category,t.ref,t.originalRef,t.note,t.source,(t.cost||0)/100,t.mirrorId?'是':'否',t.share==null?'':t.share/100,t.id,t.mirrorId||t.targetId,t.inflow?'转入':t.outflow?'转出':''])
  }
  const quote=x=>'"'+String(x??'').replace(/^\s*[=+@-]/,"'$&").replaceAll('"','""')+'"'
  saveFile(template?'少花点-导入模板.csv':'少花点-'+today()+'.csv',new Blob(['\ufeff'+rows.map(r=>r.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}))
}


function samples(){
  const b=blank(),d=today()
  const day=n=>shift(d,-Math.min(n,Number(d.slice(-2))-1))
  b.settings={unit:'CNY',budget:420000,rate:5.30}
  function tx(name,amount,kind,account,category,n,extra={}){
    const t={id:uid(),source:'示例',name,kind,category,account,amount:cents(amount),date:day(n),currency:'CNY',rate:5.30,...extra}
    b.transactions.push(t);return t.id
  }
  tx('拐角咖啡',23.5,'expense','微信余额','餐饮',0)
  const dinner=tx('四人聚餐',480,'expense','建设银行','餐饮',1,{share:12000})
  tx('群收款 · 两位朋友',240,'collection','微信余额','餐饮',0,{targetId:dinner})
  tx('地铁出行',3.2,'expense','DBS','交通',2,{currency:'SGD'})
  tx('书店',180,'expense','花呗','教育',3)
  const shoes=tx('运动鞋',399,'expense','中国银行','购物',5)
  tx('运动鞋退款',399,'refund','中国银行','购物',3,{targetId:shoes})
  tx('公寓租金',320,'expense','DBS','居住',7,{currency:'SGD'})
  tx('超市',66.5,'expense','支付宝余额','购物',8)
  tx('羽毛球馆',86,'expense','微信余额','娱乐',9)
  tx('新衣试穿',199,'pending','支付宝余额','购物',0)
  tx('工资到账',2000,'income','DBS','工资',13,{currency:'SGD'})
  b.accounts=[{name:'花呗',currency:'CNY',balance:18000,limit:1000000,available:982000,type:'credit',bill:18000,dueDate:shift(d,8),asOf:d},{name:'DBS',type:'cash',currency:'SGD',balance:360000,asOf:d}]
  return b
}
function move(n){
  const d=new Date(anchor+'T12:00:00')
  if(mode==='year'||mode==='month'){d.setDate(1);d.setMonth(d.getMonth()+n*(mode==='year'?12:1));anchor=iso(d)}
  else anchor=shift(anchor,(mode==='week'?7:1)*n)
  render()
}
async function action(key,val){
  const raw=()=>data.transactions.find(t=>t.id===val)
  switch(key){
    case 'go':if(val==='home'&&flow==='raw')flow=false;go(val);break
    case 'new':edit();break
    case 'edit':edit(val);break
    case 'pending':edit('','pending');break
    case 'refund':case 'collection':edit('',key,raw());break
    case 'suggest':$('#link select').value=val;break
    case 'settle':
      show('确认扣款',`<input type="hidden" name="id" value="${esc(val)}">${field('paidDate','扣款日期',today(),'required','date')}${field('account','付款账户',raw().account,'required list="accounts"')}${hints('accounts',accountNames())}<small>保留原消费日期。已导入扣款流水时请关联为同一笔。</small>`,'settleForm','确认扣款')
      break
    case 'delete':{
      const next=structuredClone(book)
      next.transactions=next.transactions.filter(r=>r.id!==val)
      for(const r of next.transactions)for(const k of ['targetId','candidateId','mirrorId'])if(r[k]===val){delete r[k];delete r.reviewed;if(k==='targetId')delete r.matchReason}
      ask('删除记录','删除这条手动记录并解除相关关联？','删除',()=>save(next,'已删除'))
      break
    }
    case 'close':modal.close();break
    case 'account':account(val);break
    case 'removeAccount':{
      const a=accounts[Number(val)],next=structuredClone(book)
      next.accounts=next.accounts.filter(r=>r.name!==a.name||r.currency!==a.currency)
      ask('移除核对值','移除余额、额度等核对值。已有交易会保留。','移除',()=>save(next,'已移除'))
      break
    }
    case 'prefs':prefs();break
    case 'owner':
      show('本人互转',`${field('ownerName','账单上的本人姓名',book.settings.ownerName,'maxlength="120" placeholder="填写收付款人全名"')}
      <small>以后导入时，交易对方的全名与本人姓名一致，就按转入或转出记流水，不计收入和开销。匹配时忽略空格和大小写。清空可关闭，已入账记录保持不变。</small>`,'ownerForm')
      break
    case 'rates':refreshRates();render();break
    case 'prev':move(-1);break
    case 'next':move(1);break
    case 'mode':if(val==='custom'){chooseCustom();break}mode=val;render();break
    case 'date':chooseDate();break
    case 'today':anchor=today();if(mode==='custom')mode='day';modal.close();render();break
    case 'flow':flow=!flow;render();break
    case 'view':flow=val==='raw'?'raw':val==='cash';filter.kind='';render();break
    case 'category':case 'review':case 'goDue':
      flow=false;filter={q:'',kind:key==='category'?'':key==='review'?'review':'due',category:key==='category'?val:'',account:'',limit:50}
      page='list';render();window.scrollTo(0,0);break
    case 'more':filter.limit+=50;$('#results').innerHTML=results();break
    case 'demo':demo=true;book=samples();queue=[];reset();go('home');break
    case 'exit':await openBook();break
    case 'logout':await api('logout',{});location.reload();break
    case 'omit':queue.splice(Number(val),1);render();break
    case 'pick':$('#picker').click();break
    case 'unlock':{
      const el=$('#zip'+val), f=queue[val]
      if(!el.value)throw Error('请输入文件解压码')
      const payload=new FormData()
      payload.append('files',f.locked)
      payload.append('zipPassword',el.value)
      el.value=''
      const [result]=(await api('parse',payload)).files
      if(f===queue[val]&&el.isConnected){
        if(result.errors.some(x=>x.includes('解压密码')))result.locked=f.locked
        queue[val]=result
        $('#preview').innerHTML=showPlan()
      }
      break
    }
    case 'discard':queue=[];plan=null;render();break
    case 'commit':{
      if(!plan?.batchId)break
      const {book:next,added,review}=plan
      reset()
      const latest=next.transactions.map(r=>r.date).sort().at(-1)
      if(latest)anchor=latest
      await save(next,`已导入 ${added} 笔${review?'，'+review+' 笔待确认':''}`,'home')
      break
    }
    case 'undo':{
      const next=rollback(book,val)
      ask('撤回导入',`这次撤回将移除 ${book.transactions.length-next.transactions.length} 条记录并还原相关的状态和关联。其他批次仍保留的交易不会删除。`,'确认撤回',()=>save(next,'已撤回导入'))
      break
    }
    case 'template':case 'csv':csv(key==='template');break
    case 'backup':case 'restore':{
      const b=key==='backup'
      show(b?'加密备份':'恢复备份',(b?'':field('file','选择备份文件','','required accept=".shd"','file'))+field('password','备份密码（至少 8 个字符）','','required minlength="8" autocomplete="off"','password'),key,b?'下载':'读取备份')
      break
    }
  }
}
function chooseCustom(){
  show('自选时间范围',field('start','开始日期',period[0],'required','date')+field('end','结束日期',period[1],'required','date'),'dateForm','确定')
}
async function submit(form){
  const raw=new FormData(form),f=Object.fromEntries(raw)
  switch(form.getAttribute('id')){
    case 'entry':return submitEntry(f)
    case 'acct':return submitAccount(f)
    case 'confirm':return confirmed()
    case 'login':await api('login',f);return openBook()
    case 'settleForm':{
      const next=structuredClone(book)
      Object.assign(next.transactions.find(t=>t.id===f.id),{kind:'expense',paidDate:f.paidDate,account:f.account})
      return save(next,'已结清')
    }
    case 'dateForm':
      if(f.start){
        if(f.start>f.end||Number(f.end.slice(0,4))-Number(f.start.slice(0,4))>20)throw Error('请选择先后正确且不超过 20 年的日期')
        mode='custom';custom=[f.start,f.end];anchor=f.end
      }else anchor=f.date
      modal.close();render();break
    case 'preferences':{
      const next=structuredClone(book)
      next.settings={...next.settings,unit:f.unit,budget:cents(f.budget)||null,rate:Number(f.rate)||null}
      return save(next)
    }
    case 'ownerForm':{
      const next=structuredClone(book)
      next.settings.ownerName=f.ownerName.trim()
      return save(next)
    }
    case 'backup':
      saveFile('少花点-'+today()+'.shd',await api('backup',f));modal.close();break
    case 'restore':{
      const {book:next}=await api('restore',raw)
      ask('确认替换当前账本',`备份中有 ${next.transactions.length} 笔记录。恢复会覆盖当前账本，建议先备份现有数据。`,'恢复',()=>save(next,'已恢复','home'))
      break
    }
  }
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-act]')
  if(b)action(b.dataset.act,b.dataset.val).catch(fail)
})
document.addEventListener('submit',async e=>{
  e.preventDefault()
  const btn=e.submitter
  if(btn)btn.disabled=true
  try{await submit(e.target)}catch(error){fail(error)}finally{if(btn)btn.disabled=false}
})
document.addEventListener('input',e=>{
  if(e.target.id==='query'){filter.q=e.target.value;filter.limit=50;$('#results').innerHTML=results()}
})
document.addEventListener('change',e=>{
  const el=e.target
  if(el.id==='picker')parseFiles(el.files).catch(fail)
  if(el.dataset.file!=null){
    queue[Number(el.dataset.file)][el.name]=el.value.trim()
    queue[Number(el.dataset.file)].expanded=true
    $('#preview').innerHTML=showPlan()
  }
  if(el.dataset.filter){filter[el.dataset.filter]=el.value;filter.limit=50;$('#results').innerHTML=results()}
})
openBook().catch(fail)
