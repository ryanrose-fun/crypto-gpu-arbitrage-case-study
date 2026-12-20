import {MAX,capacity,horizon,idlePolicy,time,available,rank,plan,rebid,evaluate,sum} from './engine.mjs'
import page from './page.html'
const now=time
const fresh=()=>({mode:'idle',jobs:[],history:{},events:[],attempts:[],samples:[],blocked:{},used:{},waiting:{},counts:{},ledger:{},spent:0,turn:0,scans:0,bids:0,hourly:[]})
function event(s,text){s.events.unshift({t:now(),text});s.events.length=Math.min(s.events.length,40)}

export function pace(quotas,count=6){
 if(quotas.length<2||!quotas.every(q=>q?.limit>0&&q.remaining>=0&&q.remaining<=q.limit))return 7
 const left=Math.min(...quotas.map(q=>q.remaining))
 const reserve=Math.max(4,...quotas.map(q=>Math.ceil(q.limit*.2)))
 const reset=Math.max(...quotas.map(q=>q.reset||0))
 if(left<=reserve)return Math.max(30,reset+1)
 return Math.max(left<reserve*2?10:4,Math.ceil(count*reset/(left-reserve)))
}
export function signalEvent(s,key,failed){
 s.outages??={}
 if(!!s.outages[key]===failed)return
 s.outages[key]=failed
 const text=key+(failed?' delayed':' recovered')
 event(s,text)
 s.events[0].health=true
}
// Persist only allowlisted categories. Vast can echo the launch arguments.
export function rejection(d){
 const code=String(d?.error||'').toLowerCase()
 const msg=String(d?.msg||d?.detail||'').toLowerCase()
 const ref=msg.match(/error 400\/(\d{1,8})\b/)?.[1]
 const reason=code==='no_ssh_key_for_vm'?'VM requires SSH key':
  /insufficient|balance|credit/.test(msg)?'Account credit':
  /no longer available|not available|already rented|unavailable/.test(msg)?'Offer unavailable':
  /below minimum|minimum bid|price too low|bid too low|lower than/.test(msg)?'Bid below floor':
  code==='invalid_price'||/invalid price|bid price/.test(msg)?'Invalid price':
  /offer id|ask id/.test(msg)?'Invalid offer ID':
  /environment|\benv\b/.test(msg)?'Invalid environment':
  /disk|storage/.test(msg)?'Storage requirement':
  /runtype|entrypoint|args_str/.test(msg)?'Launch arguments':
  /image|template/.test(msg)?'Image or template':
  code==='invalid_args'?'Invalid arguments':'Unspecified rejection'
 return {reason,ref:ref||null,code:['invalid_price','invalid_args','no_ssh_key_for_vm'].includes(code)?code:null}
}
// Public archive: provider traffic is disabled. The tests supply in-memory responses.
const transport = async () => { throw Error('Offline archive') }
async function request(url,source,options={},quota){
 let r
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),8500)
 try{r=await transport(url,{...options,redirect:'manual',signal:options.signal||ctrl.signal})}
 catch(e){throw Error(source+' connection failed '+e.name)}
 finally{clearTimeout(timer)}
 const h=name=>r.headers.get(name)
 const reset=Math.max(0,Math.ceil(Number(h('X-RateLimit-Reset'))-now())||0)
 if(quota&&h('X-RateLimit-Remaining')!==null)Object.assign(quota,{limit:+h('X-RateLimit-Limit'),remaining:+h('X-RateLimit-Remaining'),reset})
 if(!r.ok){
  const e=Error(source+' HTTP '+r.status)
  e.code=r.status
  if(source==='Vast asks'&&r.status===400){
   const d=await r.json().catch(()=>null)
   e.rejection=rejection(d)
  }
  const retry=h('Retry-After')
  e.delay=Math.max(0,Number.isFinite(Number(retry))?Number(retry):Date.parse(retry)/1000-now()||0,r.status===429?reset:0)
  throw e
 }
 try{return await r.json()}catch{throw Error(source+' invalid response')}
}
function vast(env,path,method='GET',body,quota){
 return request('https://console.vast.ai/api/'+path,'Vast '+path.split('/')[1],{method,headers:{Authorization:'Bearer '+env.VAST_KEY,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined},quota)
}
async function inventory(env){
 const i=await vast(env,'v1/instances/')
 if(!i.success||!Array.isArray(i.instances)||i.instances.length!==i.total_instances)throw Error('Incomplete inventory')
 return i.instances
}
async function account(env){
 const a=await vast(env,'v0/users/current/')
 if(a.autobill_amount||!a.billing_creditonly||String(a.id)!==String(env.VAST_ID)||!Number.isFinite(+a.credit))throw Error('Account or billing mismatch')
 return +a.credit
}
async function pool(env){
 const wallet=JSON.parse(env.CONFIG).args.split(' ').at(-1).split('/')[0]
 const [b,p,w]=await Promise.all(['v1/miner/balance/'+wallet,'v1/miner/payouts/'+wallet+'/stats','v3/miner/workers/'+wallet].map(path=>request('https://pool.kryptex.com/prl/api/'+path,'Kryptex')))
 const total=+b.total + +p.paid
 if(w.next||!Array.isArray(w.results)||!(total>=0&&isFinite(total))||Math.abs(+b.total-b.confirmed-b.unconfirmed)>1e-7)throw Error('Incomplete pool data')
 return {total,paid:+p.paid,confirmed:+b.confirmed,pending:+b.unconfirmed,workers:w.results}
}
async function quote(){
 const price=Number((await request('https://api.kraken.com/0/public/Ticker?pair=PEARLUSD','Kraken')).result.PEARLUSD.b[0])
 if(!(price>0&&price<10))throw Error('Invalid price')
 return price
}
// Wallet credits have no worker ID. Match oldest observed work first.
function reconcile(s,t,delta,change){
 const rate=s.shareRate>0&&t-s.yieldAt<600?s.shareRate:0
 if(!s.rewardLots)s.rewardLots=Object.keys(s.waiting).length?[{t,rate,shares:{...s.waiting}}]:[]
 if(Object.keys(delta).length)s.rewardLots.push({t,rate,shares:delta})
 s.rewardLots=s.rewardLots.filter(x=>t-x.t<7200).slice(-512)
 for(const lot of s.rewardLots){
  if(!(change>1e-12))break
  const weight=sum(Object.values(lot.shares),v=>v),unit=lot.rate||rate
  if(!unit)break
  const due=weight*unit
  const paid=Math.min(change,lot===s.rewardLots.at(-1)?due+Math.min(.10*due,.25*unit):due)
  const fraction=paid>=due-Math.min(.10*due,.25*unit)?1:paid/due
  for(const [k,n] of Object.entries(lot.shares)){
   if(Object.hasOwn(s.ledger,k))s.ledger[k].coins+=paid*n/weight
   lot.shares[k]=n*(1-fraction)
  }
  change-=paid
  if(fraction===1)lot.done=true
 }
 s.rewardLots=s.rewardLots.filter(x=>!x.done)
 s.waiting={}
 for(const lot of s.rewardLots)for(const [k,n] of Object.entries(lot.shares))s.waiting[k]=(s.waiting[k]||0)+n
 if(change>1e-12)s.unallocated=(s.unallocated||0)+change
}
// Compare accepted fixed-difficulty work with the unadjusted benchmark.
// Only cross-host estimates are confidence weighted.
export function learn(s,rates,t){
 const models={},hosts={},zeroWork={}
 if(!(s.shareRate>0))return s.adaptive??{models,hosts}
 const bids=new Map((s.bidLog||[]).map(b=>[b.id,b]))
 for(const [k,l] of Object.entries(s.ledger||{})){
  if(!(l.end<=t&&t-l.end<604800&&l.charge>0))continue
  const b=bids.get(l.id),m=b?.gpu?.match(/^(\d+).*?(RTX .+)$/)
  if(!l.gpu&&m)Object.assign(l,{gpu:m[2],n:+m[1],start:b.t,host:b.host,cost:b.cost})
  const {gpu,host,n}=l,shares=s.counts?.[k]
  if(!host||!rates[gpu]||!(n>0&&l.cost>0)||!Number.isSafeInteger(shares)||shares<0)continue
  const seconds=Math.min(l.end-l.start,l.charge/l.cost*3600)
  if(!(seconds>=120))continue
  const expected=(l.rawShareHz||rates[gpu]*.90*.93/86400/s.shareRate)*n*seconds
  if(!(expected>0&&Number.isFinite(expected)))continue
  // Paid, observed zeroes are different from absent pool counters.
  // Allow late work to arrive. Queue failures belong to this host only.
  if(shares===0){
   if(l.shared||t-l.end<1800||!(s.poolAt>=l.end+1800))continue
   const z=zeroWork[gpu+'@'+host]??={seconds:0,expected:0,runs:0}
   z.seconds+=seconds*n;z.expected+=expected;z.runs++
   continue
  }
  for(const bucket of [models[gpu]??={},hosts[gpu+'@'+host]??={}]){
   bucket.expected=(bucket.expected||0)+expected
   bucket.shares=(bucket.shares||0)+shares
   bucket.seconds=(bucket.seconds||0)+seconds*n
   bucket.runs=(bucket.runs||0)+1
  }
 }
 // Do not turn a queue-only history into a zero bid or a host ban.
 for(const [key,x] of Object.entries(hosts)){
  const z=zeroWork[key]
  if(z){
   x.expected+=z.expected;x.seconds+=z.seconds;x.runs+=z.runs
   x.paidZeroRuns=z.runs
  }
  x.factor=Math.min(1,x.shares/x.expected)
 }
 for(const x of Object.values(models)){
  const confidence=Math.min(.9,x.seconds/(x.seconds+10800),x.expected/(x.expected+12))
  x.factor=1-confidence*Math.max(0,1-x.shares/x.expected)
 }
 return s.adaptive={models,hosts}
}
export function adjustment(a,g,h){
 const pair=a?.hosts[g+'@'+h]
 // Also enforce the full shortfall on cached data from before the upgrade.
 return Math.min(a?.models[g]?.factor??1,pair?.expected>0?pair.shares/pair.expected:pair?.factor??1,1)
}
export function applyPool(s,p,t){
 const workers=p.workers,incoming={}
 s.valid=sum(workers,w=>+w.valid||0);s.invalid=sum(workers,w=>(+w.invalid||0)+(+w.stale||0))
 s.th=sum(workers,w=>+w.avg_hashrate_30m||0)/1e12
 for(const w of workers){
  const k=w.worker
  if(Object.hasOwn(Object.prototype,k)||!/^[a-zA-Z0-9_-]+$/.test(k))throw Error('Unknown worker')
  if(w.status==='online'&&!s.ledger[k]&&+w.last_share/1000>s.started)throw Error('Unrelated wallet activity')
  const n=+w.valid,delta=n-(s.counts[k]??(s.ledger[k]?0:n))
  if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid accepted shares')
  if(delta>0)incoming[k]=delta
  s.counts[k]=Math.max(n,s.counts[k]||0)
 }
 const change=p.total-(s.total??p.total)
 if(change< -1e-9)throw Error('Pool total decreased')
 reconcile(s,t,incoming,change)
 s.total=p.total;s.paid=p.paid;s.confirmed=p.confirmed;s.pending=p.pending;s.poolAt=t
 for(const j of s.jobs){
  const w=workers.find(x=>x.worker===j.label)
  j.valid=+w?.valid||0;j.coins=s.ledger[j.label].coins
  j.hash=+w?.avg_hashrate_30m||0
  j.online=!!(j.valid&&w?.status==='online')
  if(t-j.start>900&&(!j.valid||t-(+w?.last_share||0)/1000>900))j.drop='No recent shares'
 }
}
// TH/s per GPU. Use the lower of the benchmark and the old model
// normalised at 0.00932 PRL/TH/day. No bids for unbenchmarked GPUs.
const th={'RTX 4090':308.2,'RTX 5090':417.9,'RTX 5080':207.1,'RTX 5070 Ti':170.6,'RTX 5070':117.8,'RTX 5060 Ti':89.02,'RTX 5060':73.96,'RTX 4080':159.3,'RTX 4080S':159.3,'RTX 4070 TiS':159.5,'RTX 4070 Ti':144.8,'RTX 4070S':135.1,'RTX 4070':124.6,'RTX 4060 Ti':92.46,'RTX 4060':65.22,'RTX 3090 Ti':141.5,'RTX 3090':125.1,'RTX 3080 Ti':128.1,'RTX 3080':106.9,'RTX 3070 Ti':75.42,'RTX 3070':71.96,'RTX 3060 Ti':59.59}
// PeakMiner PearlHash balanced profiles. Keep the lower measured rate for
// grouped memory variants. These are estimates only, never change GPU clocks.
// Each slug resolves under https://oc.peakminer.org/cards/pearlhash/
const profiles={
 // Conservative measured PearlHash samples where below balanced.
 'H100 SXM':[552.9,'h100-sxm5-80gb'],
 'H200':[631,'h200'],
 'A10':[68.2,'a10'],
 'RTX 2060':[38.9,'rtx-2060'],
 'RTX 2070':[34.7,'rtx-2070'],
 'RTX 2070S':[60.3,'rtx-2070-super'],
 'RTX 2060S':[40.2,'rtx-2060-super'],
 'RTX 2080':[66.2,'rtx-2080'],
 'RTX 3090 Ti':[141.5,'rtx-3090-ti'],
 'RTX A4000':[61.6,'rtx-a4000'],
 'RTX A5000':[90.8,'rtx-a5000'],
 'RTX PRO 4000':[124.5,'rtx-pro-4000-blackwell'],
 'RTX PRO 5000':[234.1,'rtx-pro-5000-blackwell'],
 'RTX PRO 6000 WS':[433.8,'rtx-pro-6000-blackwell-workstation-edition'],
 'RTX PRO 6000 S':[464.8,'rtx-pro-6000-blackwell-server-edition'],
 'RTX PRO 6000 Max-Q':[293.1,'rtx-pro-6000-blackwell-max-q-workstation-edition'],
 'A100 PCIE':[153.8,'a100-pcie-80gb','a100-pcie-40gb'],
 'A100 SXM4':[252.9,'a100-sxm4-80gb','a100-sxm4-40gb'],
 'H100 PCIE':[475.5,'h100-pcie'],
 'H200 NVL':[586,'h200-nvl'],
 'RTX PRO 4500':[175.8,'rtx-pro-4500-blackwell'],
 'RTX 6000Ada':[225.5,'rtx-6000-ada-generation'],
 'RTX A6000':[133.8,'rtx-a6000'],
 'RTX A4500':[78.6,'rtx-a4500'],
 'A40':[136.1,'a40'],
 'L4':[82,'l4'],
 'Titan RTX':[11.4,'titan-rtx']
}
export function expandModels(base){
 const rates={...base}
 for(const [model,[speed]] of Object.entries(profiles)){
  const bound=speed*.00932
  rates[model]=Object.hasOwn(base,model)?Math.min(base[model],bound):bound
 }
 return rates
}
export function updateYield(s,r,t){
 const y=Number(r.estimated_profit_day)*1e12
 if(r.ticker!=='prl'||!(y>0&&y<.1)||!(r.height>0)||r.height<(s.height||0))throw Error('Invalid PRL yield')
 if(r.height!==s.height){s.height=r.height;s.heightAt=t}
 if(t-s.heightAt>3600)throw Error('Stalled PRL feed')
 s.yieldTH=y;s.yieldAt=t
 const diff=r.difficulty,fee=Number(r.commission?.['PPS+']??r.fee)
 const unit=diff?.default*diff?.hashes_per_diff*y/1e12/86400*(1-fee)
 s.shareRate=diff?.vardiff===false&&r.fee_type==='PPS+'&&fee>=0&&fee<1&&Number.isFinite(unit)&&unit>0?unit:null
}
// Early exits and live cards share this estimate. The rolling check uses pool allocations only.
function oldestDue(s,label){
 return s.rewardLots?.find(lot=>lot.shares[label]>0)?.t??null
}
export function liveRental(s,j,t){
 const waitingShares=Math.max(0,Math.min(j.valid||0,s.waiting?.[j.label]||0))
 const fresh=t>=s.poolAt&&t-s.poolAt<=30&&t>=s.yieldAt&&t-s.yieldAt<600
 const estimatedCoins=waitingShares===0?0:fresh&&s.shareRate>0?waitingShares*s.shareRate:null
 return {...j,waitingShares,estimatedCoins,waitingSince:waitingShares?oldestDue(s,j.label):null}
}
export function earlyLoss(s,j,t){
 const age=t-j.start
 if(s.mode!=='live'||j.drop||s.poolAt!==t||s.checked!==t||!(j.charge>0&&s.price>0&&age>=600&&age<1800))return
 const {estimatedCoins}=liveRental(s,j,t)
 if(!Number.isFinite(estimatedCoins)||!Number.isFinite(j.coins))return
 const value=(j.coins+estimatedCoins)*s.price
 const requested=j.reviewOnce===true&&!j.reviewed
 const floor=requested?0:age>=900?-.15:-.30
 if(requested)j.reviewed=true
 if(value+1e-12<j.charge*(1+floor)){
  j.drop='Loss protection'
  j.exitROI=value/j.charge-1
  event(s,'Early loss #'+j.id+' / '+(100*j.exitROI).toFixed(2)+'% at '+Math.floor(age/60)+'m / limit '+(100*floor)+'%')
 }
}
export function ratesFor(s,base,t){
 if(!(s.yieldAt<=t&&t-s.yieldAt<600&&s.yieldTH>0))return {}
 const rates={}
 for(const [gpu,rate] of Object.entries(base)){
  if(!(rate>0))continue
  rates[gpu]=Math.min(th[gpu]||Infinity,rate/.00932)*s.yieldTH
 }
 return rates
}
function ceilings(s,rates){
 const caps={}
 for(const [gpu,r] of Object.entries(rates)){
  const d=r*.90*.93,h=horizon(s,d)
  if(h<=48)caps[gpu]=Math.floor(Math.min(available(s),d*s.price*(h-.167)/24/(1+(s.roiPolicy?.new??10)/100))/h*1e6)/1e6
  else caps[gpu]=null
 }
 return caps
}

export function movement(old,v){
 const dir=Number.isFinite(old?.v)&&Number.isFinite(v)?Math.sign(v-old.v):0
 return {v,dir:dir||(old?.v===v?old.dir:0)}
}
// Scope invalidations to this response batch. A later scan may relist the ID.
export function discardQuote(s,c,gate){
 c.unavailable=true
 ;(gate.invalid??=new Set()).add(c.market+':'+c.offer)
 const rows=s.books?.[c.market]?.[c.gpu],low=s.low?.[c.market]
 if(rows&&low){
  const next=s.books[c.market][c.gpu]=rows.filter(x=>+x.id!==+c.offer)
  const best=next[0]
  if(best)low[c.gpu]={...movement(low[c.gpu],best.v),at:best.at,n:best.n}
  else delete low[c.gpu]
 }
 if(s.best?.market===c.market&&s.best.offer===c.offer)s.best=null
}
export function observePrices(s,r,quick,models,invalid){
 const m=r.market,prev=r.from??s.sweep[m]?.after??0,end=r.progress.after||r.to||Infinity
 s.books??={};s.low??={}
 const book=s.books[m]??={},low=s.low[m]??={}
 const held=new Set((s.jobs||[]).map(j=>+j.machine))
 const seen=new Set(r.rows.map(o=>o.id))
 for(const g of Object.keys(models)){
  const a=(book[g]||[]).filter(x=>!held.has(+x.machine)&&r.at-x.at<900&&!seen.has(x.id)&&(quick||x.machine<=prev||x.machine>end))
  for(const o of r.rows){
   if(o.gpu_name!==g||invalid?.has(m+':'+o.id)||held.has(+(o.machine_id||o.id))||o.verification!=='verified'||o.rented!==false||o.rentable!==true)continue
   const n=+o.num_gpus,total=+o.dph_total
   if(!Number.isInteger(n)||n<1||!(total>0)||m==='bid'&&!(+o.min_bid>0&&+o.storage_total_cost>=0))continue
   const cost=m==='bid'?Math.max(total,+o.min_bid + +o.storage_total_cost):total
   if(!Number.isFinite(cost))continue
   a.push({id:o.id,machine:+(o.machine_id||o.id),n,at:r.at,v:+(cost/n).toFixed(6)})
  }
  book[g]=a.sort((x,y)=>x.v-y.v||y.at-x.at).slice(0,6)
  const best=book[g][0]
  if(best)low[g]={...movement(low[g],best.v),at:best.at,n:best.n}
  else delete low[g]
 }
}
// Count distinct catalogue offers once per sweep, excluding priority repeats.
export function inventoryCoverage(s,r,base){
 if(r.quick)return
 const pending=s.coverageDraft??={}
 const draft=pending[r.market]??={rows:0,unknown:0,models:{},rated:Object.keys(base).length}
 for(const o of r.rows){
  if(r.progress.after&&o.machine_id>r.progress.after)continue
  draft.rows++
  const g=o.gpu_name
  if(typeof g!=='string'||!g.length||g.length>80||Object.hasOwn(Object.prototype,g)||base[g]>0)continue
  draft.unknown++
  const m=draft.models[g]??={count:0}
  m.count++
  const n=Number(o.num_gpus),price=Number(o.dph_total)
  const total=r.market==='bid'?Math.max(price,Number(o.min_bid)+Number(o.storage_total_cost)):price
  if(!Number.isInteger(n)||n<1||!(total>0&&Number.isFinite(total)))continue
  const hourly=total/n
  if(!m.hourly||hourly<m.hourly)Object.assign(m,{hourly,n,cuda:o.cuda_max_good})
 }
 if(s.sweep[r.market].lanes.every(l=>!l.after&&!l.completed)){
  const reports=s.coverageReport??={}
  if(draft.rows===s.sweep[r.market].last&&draft.rated===Object.keys(base).length)reports[r.market]={...draft,at:r.at}
  delete pending[r.market]
 }
}
export function advance(prev,rows,t){
 const ids=rows.map(o=>+o.machine_id)
 if(ids.some((x,i)=>!Number.isSafeInteger(x)||x<=(prev.after||0)||i&&x<ids[i-1]))throw Error('Invalid Vast page order')
 const full=ids.length>=64
 // Replay the last machine on the next page in case its GPU counts were split.
 const after=full?ids.findLast(x=>x<ids.at(-1)):0
 if(full&&!after)throw Error('Single machine fills page')
 const count=(prev.count||0)+(full?ids.filter(x=>x<=after).length:ids.length)
 return full?{...prev,after,count}:{after:0,count:0,last:count,completed:t,cycles:(prev.cycles||0)+1}
}
const bounds=[0,69000,151000,Infinity]
export function pages(s,market){
 const a=s.sweep[market]??={}
 a.lanes??=[{},{},{}]
 a.start??=now()
 const pending=a.lanes.map((p,i)=>({market,i,prev:{...p,after:p.after||bounds[i]},to:bounds[i+1]})).filter(x=>!x.prev.completed)
 const fast=!s.scanFailures&&s.quotas?.length>=2&&s.quotas.every(q=>q.limit>=20&&q.remaining>=Math.max(15,q.limit*.55)&&q.reset>=0&&q.reset<=15)
 if(fast)return pending
 return [pending.sort((x,y)=>(x.prev.count||0)-(y.prev.count||0))[0]]
}
export function commitPage(a,r){
 a.lanes[r.i]=r.progress
 a.count=sum(a.lanes,p=>p.last??p.count??0)
 if(a.lanes.every(p=>p.completed)){
  a.last=a.count;a.count=0;a.completed=now();a.seconds=+(a.completed-a.start).toFixed(1)
  a.cycles=(a.cycles||0)+1;a.lanes=[{},{},{}];a.start=a.completed
 }
}
async function offers(env,{market,i,prev,to}){
 const order=[['machine_id','asc'],['id','asc']]
 const q={type:market,allocated_storage:8,order,limit:64,rentable:{eq:true},rented:{eq:false},verified:{eq:true},disable_bundling:true}
 q.machine_id={gt:prev.after};if(Number.isFinite(to))q.machine_id.lte=to
 const quota={},start=now(),result=await vast(env,'v0/bundles/','POST',q,quota)
 const rows=result.offers
 if(rows.some(o=>o.machine_id>to))throw Error('Vast range mismatch')
 return {market,i,from:prev.after,to,rows,quota,requested:start,progress:advance(prev,rows,now()),at:now(),slow:now()-start>3}
}
async function remove(env,j){
 const path='v0/instances/'+j.id+'/'
 const t=(await vast(env,path)).instances
 if(!t||t.label!==j.label||+t.id!==j.id||!/^Pearl-watch-[a-f0-9]{12}$/.test(j.label))throw Error('Ownership mismatch')
 await vast(env,path,'DELETE',{})
}
export function profitHistory(s){
 const due=new Map()
 for(const lot of s.rewardLots||[])for(const [label,n] of Object.entries(lot.shares))if(n>0&&!due.has(label))due.set(label,lot.t)
 const ledger=new Map(Object.entries(s.ledger||{}).map(([k,x])=>[x.id,{...x,accepted:s.counts?.[k]??null,waitingShares:s.waiting?.[k]||0,waitingSince:due.get(k)??null}]))
 return (s.bidLog||[]).map(b=>{
  const entry=ledger.get(b.id),live=s.jobs.find(j=>j.id===b.id)
  const spent=live?.charge??entry?.charge
  const coins=entry?.coins??live?.coins
  const pnl=b.id&&Number.isFinite(spent)&&Number.isFinite(coins)&&s.price>0?coins*s.price-spent:null
  const projected=b.hours>0?b.planned*b.roi/b.hours:b.cost*b.roi
  const expired=b.result==='Released'&&b.id&&s.events?.some(e=>e.text.startsWith('Queue expired ')&&e.text.endsWith(' '+b.id))
  const accepted=entry?.accepted??live?.valid??null
  const shared=!!(accepted>0||entry?.shared||live?.shared||(accepted===null&&coins>0))
  const result=entry?.exit||(expired?'Queue expired':b.result)
  return {...b,accepted,waitingShares:entry?.waitingShares??0,waitingSince:entry?.waitingSince??null,result:shared&&result==='Queue expired'?'Mined then interrupted':result,shared,seconds:live?.minedSec??entry?.seconds,projected,pnl,spent,coins}
 })
}
// A lost create response is never retried directly. Require separate inventory
// observations and a fresh accounting cycle before allowing a different bid.
export function reconcileMissing(s,t){
 const pending=s.intent
 if(!pending||pending.http400||s.mode!=='live'||s.other||s.jobs.length||
    s.checked!==t||s.poolAt!==t||!(available(s)>.04)||s.credit!==pending.credit||
    !(s.yieldAt>0&&t>=s.yieldAt&&t-s.yieldAt<600&&s.yieldTH>0))return
 if(!pending.lastEmpty||t-pending.lastEmpty>=15){
  pending.lastEmpty=t
  pending.empty=(pending.empty||0)+1
 }
 const c=pending.candidate
 if(pending.empty<3||t-c.start<120)return
 s.used[c.offer]=t+600
 s.blocked[c.machine]=Math.max(s.blocked[c.machine]||0,t+600)
 if(s.bidLog?.[0]?.offer===c.offer)s.bidLog[0].result='No rental'
 s.intent=null
 event(s,'Recovered after missing bid response - no rental or spend, skipping #'+c.offer)
}
export function updateIdle(s,t){
 if(s.mode!=='live'){s.productive=false;s.idleSince=t}
 if(!Number.isFinite(s.idleSince)){
  const last=Math.max(0,...Object.values(s.ledger||{}).filter(x=>x.continuous&&x.end<=t).map(x=>x.end))
  s.idleSince=last||t
 }
 let longest=0,active=false,qualified=false
 for(const j of s.jobs){
  const mining=s.mode==='live'&&t>=s.poolAt&&t-s.poolAt<=30&&j.online&&j.valid>0&&!j.paused&&!j.drop&&j.state==='running'
  if(!mining){delete j.streak;continue}
  active=true
  if(!j.streak||t-j.streak.at>30||t<j.streak.at||j.valid<j.streak.valid){
   j.streak={start:t,initial:j.valid}
  }
  const run=j.streak
  run.at=t;run.valid=j.valid
  const elapsed=Math.floor(t-run.start)
  longest=Math.max(longest,elapsed)
  if(elapsed>=300&&j.valid>run.initial){
   qualified=true
   if(!j.continuous){
    j.continuous=true
    if(s.monitor&&j.start>=s.monitor.start)s.monitor.held++
   }
  }
 }
 if(qualified||s.stableMining)s.idleSince=t
 s.stableMining=qualified
 s.productive=active
 s.continuousSeconds=longest
 const old=s.roiPolicy?.new
 s.roiPolicy=idlePolicy(s,t)
 if(old&&old!==s.roiPolicy.new)event(s,'New rental minimum '+s.roiPolicy.new+'% / '+Math.floor(s.roiPolicy.idle/60)+' min idle')
}
export function queueLimit(j,s,t){
 const extra=j.storage*90/3600
 return j.valid>0&&!j.bad&&!j.drop&&j.market==='bid'&&j.end>t+60&&
  j.storage>=0&&extra<=.001&&j.coins*s.price>(j.charge+extra)*(1+j.minimum)&&
  t-s.poolAt<=30&&t-s.yieldAt<600&&sum(s.jobs,k=>k.planned)+extra<=available(s)&&
  j.daily*s.price*(j.hours-.167)/24>=j.planned*(1+j.minimum)?90:30
}
export function trackExit(s,j,t){
 const hosts=s.hostStats??={}
 const h=hosts[j.host]??={runs:0,seconds:0,failed:0}
 if(t-h.at>86400)Object.assign(h,{runs:0,seconds:0,failed:0})
 h.runs++;h.seconds+=j.minedSec||0;h.at=t
 const failed=!j.shared&&['Queue expired','Startup timeout','No recent shares'].includes(j.drop)
 h.failed=failed?Math.min(4,h.failed+1):0
 for(const k in hosts)if(t-hosts[k].at>86400)delete hosts[k]
 const l=s.ledger[j.label]
 if(l)Object.assign(l,{cost:j.cost??l.cost,end:t,seconds:j.minedSec||0,shared:!!j.shared,continuous:!!j.continuous,exit:j.drop||'Released'})
}
export function quality(s,c,t){
 const h=s.hostStats?.[c.host]
 if(!h||t-h.at>86400)return 1
 return 1+Math.min(.15,h.seconds/Math.max(1,h.runs)/12000)-.08*h.failed
}
// Unavailability is definitive only after two complete, matching fleet reads.
// Keep the normal slow path for a changed balance or uncertain response.
export function verificationDelay(intent,at){
 const start=intent?.candidate?.start
 if(!Number.isFinite(start)||at<start)return 5
 // First inventory at least 4s after the bid. Second at least 4s after
 // the first and 8s after the bid. Leave a small scheduling margin.
 const next=intent.cleanAt?Math.max(start+8,intent.cleanAt+4):start+4
 return Math.max(4,Math.min(5,next-at+.05))
}
export function fastClear(s,inv,t,balance=s.credit){
 const i=s.intent
 if(!i?.http400)return false
 const clean=i.rejection?.reason==='Offer unavailable'&&s.mode==='live'&&!s.other&&
  Number.isFinite(i.credit)&&s.credit===i.credit&&balance===i.credit&&
  inv.length===s.jobs.length&&s.jobs.every(j=>!j.drop&&j.id>0&&j.label&&
   inv.some(x=>+x.id===j.id&&x.label===j.label&&x.label!==i.candidate.label))&&
  new Set(inv.map(x=>+x.id)).size===inv.length
 if(!clean){delete i.cleanAt;delete i.cleanFleet;return false}
 const fleet=JSON.stringify(s.jobs.map(j=>[j.id,j.label]).sort((a,b)=>a[0]-b[0]))
 if(!i.cleanAt||i.cleanFleet!==fleet||t<i.cleanAt){
  i.cleanAt=t;i.cleanFleet=fleet;return false
 }
 return t-i.cleanAt>=4&&t-i.candidate.start>=8
}
export function priorityReady(s,t){
 return !s.scanFailures&&!(s.priorityAfter>t)&&s.quotas?.length>=2&&
  s.quotas.every(q=>q.limit>=20&&q.remaining>=Math.max(17,q.limit*.6)&&q.reset>=0&&q.reset<=15)
}
export function priorityModels(s,t){
 const near=Object.keys(s.caps).filter(g=>s.caps[g]>0&&s.low?.bid?.[g]?.at>=t-900)
 const ratio=g=>s.low.bid[g].v/s.caps[g]
 near.sort((a,b)=>ratio(a)-ratio(b))
 // Retain models that proved they can sustain mining even after their cheap listing disappears.
 const proven=[...new Set(Object.values(s.ledger||{}).filter(l=>l.continuous&&l.start<=t&&t-l.start<86400&&s.caps[l.gpu]>0)
  .sort((a,b)=>b.start-a.start).map(l=>l.gpu))].slice(0,3)
 return [...new Set([...near.filter(g=>ratio(g)<=1.25).slice(0,5),...proven,'RTX 4090','RTX 5090'])]

}
// The coordinator serialises writes. Search requests are already in flight.
export async function streamPages(requests,visit){
 const results=[],pending=new Map()
 requests.forEach((p,i)=>pending.set(i,Promise.resolve(p).then(value=>({i,status:'fulfilled',value}),reason=>({i,status:'rejected',reason}))))
 let failed=false
 while(pending.size){
  const r=await Promise.race(pending.values())
  pending.delete(r.i);results[r.i]=r
  if(r.status==='rejected')failed=true
  else if(!failed)await visit(r.value)
 }
 return results
}
// Apply observed price/yield variation only to pairs with recent margin exits.
// This changes the initial ceiling, never the value used by active loss checks.
export function retentionRisk(s,t){
 const value=s.price*s.yieldTH
 const window=(s.valueWindow||[]).filter(x=>x.t<=t&&t-x.t<=300)
 if(value>0&&Number.isFinite(value)&&t>=s.yieldAt&&t-s.yieldAt<600&&t>=s.checked&&t-s.checked<=16){
  if(!window.length||window.at(-1).t!==s.checked)window.push({t:s.checked,value})
 }
 s.valueWindow=window.slice(-40)
 const v=window.map(x=>x.value)
 const range=v.length>1?Math.min(.01,1-Math.min(...v)/Math.max(...v)):0
 const pairs=new Set()
 for(const l of Object.values(s.ledger||{})){
  if(l.exit==='Revenue below safety margin'&&l.host&&l.gpu&&l.end<=t&&t-l.end<86400)pairs.add(l.gpu+'@'+l.host)
 }
 s.retention={range,samples:v.length,pairs:pairs.size}
 return c=>c.market==='bid'&&c.minimum===.05&&pairs.has(c.gpu+'@'+c.host)?range:0
}
// A created contract consumes a start even if it never produces work.
// Grade closed runs by accepted work; late worker counters revise the score.
export function startResults(s,t){
 const bids=new Map([...(s.recentOutcomes||[]),...(s.bidLog||[])].filter(b=>b.id).map(b=>[b.id,b]))
 const jobs=new Map((s.jobs||[]).map(j=>[j.id,j]))
 const runs=[]
 for(const [k,l] of Object.entries(s.ledger||{})){
  const b=bids.get(l.id),j=jobs.get(l.id)
  const start=l.start??j?.start??b?.t
  if(!(start<=t&&t-start<86400)||(!j&&!(l.end<=t)))continue
  const seconds=Math.max(0,Math.min((l.end??t)-start,j?.minedSec??l.seconds??0))
  const work=!!(s.counts?.[k]>0||l.shared||j?.shared||j?.valid>0)
  runs.push({id:l.id,machine:l.machine??j?.machine??b?.machine,start,work,
   active:!!j,held:!!(j?.continuous||l.continuous),seconds,n:j?.n||l.n||1,exit:l.exit})
 }
 return runs
}
export function startSummary(s,t){
 const runs=startResults(s,t).filter(x=>t-x.start<3600)
 return {total:runs.length,work:runs.filter(x=>x.work).length,held:runs.filter(x=>x.held).length,
   emptyQueues:runs.filter(x=>!x.work&&x.exit==='Queue expired').length,
   gpuMinutes:sum(runs,x=>x.n*x.seconds)/60}
}
export function reliability(s,c,t){
 const rows=[...(s.recentOutcomes||[]),...(s.bidLog||[])].filter(b=>b.machine===c.machine&&t-b.t<86400&&b.result!=='Throttled')
 const closed=new Map(startResults(s,t).filter(x=>!x.active).map(x=>[x.id,x]))
 const scarce=(s.attempts||[]).length>=MAX-2
 let wins=0,known=0
 for(const b of rows){
  const run=closed.get(b.id)
  if(b.id&&!run)continue
  known++
  if(run?.work)wins+=(scarce&&!run.held ? .5+.5*Math.min(1,run.seconds/300) : 1)
 }
 const conversion=(wins+2)/(known+2)
 const runs=Object.entries(s.ledger||{}).filter(([,l])=>l.host===c.host&&l.end<=t&&t-l.end<86400&&l.start<l.end)
 if(!runs.length)return conversion
 const work=(1+runs.filter(([k,l])=>s.counts?.[k]>0||l.shared).length)/(1+runs.length)
 const uptime=(300+sum(runs,([,l])=>Math.min(l.seconds||0,l.end-l.start)))/(300+sum(runs,([,l])=>l.end-l.start))
 const settled=runs.filter(([,l])=>t-l.end>1800&&l.charge>0)
 const spent=sum(settled,([,l])=>l.charge)
 const margin=spent>0?Math.max(.5,Math.min(1.1,sum(settled,([,l])=>l.coins||0)*s.price/spent)):1
 return conversion*work*uptime*margin
}
export function priorityGroups(models,slots,cycle){
 const large=['RTX 4090','RTX 5090'].filter(g=>models.includes(g))
 const near=models.filter(g=>!large.includes(g))
 if(!near.length)return [large]
 if(slots===1)return cycle%2?[near]:[large]
 if(slots===2)return [large,near]
 return [['RTX 4090'],['RTX 5090'],near]
}
// Keep the normal scans intact. Only use unfilled slots for a second view
// of the market without the host dominating recent interruptible bids.
export function diverseProbe(s,t,slots,groups){
 if(groups.length>=slots||s.probeAfter>t)return
 const rows=[...(s.bidLog||[]),...(s.recentOutcomes||[])].filter(b=>
  b.market==='bid'&&/^host:[1-9]\d*$/.test(b.host)&&t>=b.t&&t-b.t<=3600).slice(0,20)
 if(rows.length<4)return
 const counts=new Map()
 for(const b of rows)counts.set(b.host,(counts.get(b.host)||0)+1)
 const [host,n]=[...counts].sort((a,b)=>b[1]-a[1])[0]
 if(n<4||n*2<rows.length)return
 const id=Number(host.slice(5))
 if(!Number.isSafeInteger(id))return
 const models=[...new Set(rows.filter(b=>b.host===host).map(b=>b.modelName||b.gpu?.match(/(?:RTX|A100|H100|H200|Titan|L4|A40).+$/)?.[0]).filter(g=>g&&s.caps?.[g]>0))]
 if(!models.length)return
 return {id,models:[models[(s.probeCycle||0)%models.length]]}
}
export function hostWeight(s,c,t){
 if(!c.host)return 1
 const active=s.jobs.filter(j=>j.host===c.host).length
 const rows=[...(s.bidLog||[]),...(s.recentOutcomes||[])].filter(b=>b.market==='bid'&&t-b.t<3600&&t>=b.t&&b.host).slice(0,20)
 const same=rows.filter(b=>b.host===c.host)
 const failed=same.filter(b=>['Unavailable','Rejected 400','Queue expired'].includes(b.result)).length
 const share=same.length/Math.max(1,rows.length)
 const penalty=c.market==='bid'&&same.length>=4?share*failed/(same.length+2):0
 return 1/(1+active+penalty)
}
export function splitPriority(groups,slots,cycle,caps){
 // Price-ordered pages truncate at 64. Divide by affordable rate to avoid
 // low-priced models filling every row, preserving the two large-card slots.
 const out=groups.map(g=>[...g])
 while(out.length<slots){
  const group=out.filter(g=>g.length>1&&!g.includes('RTX 4090')).sort((a,b)=>b.length-a.length)[0]
  if(!group)break
  group.sort((a,b)=>(caps[a]||0)-(caps[b]||0))
  out.push(group.splice(Math.ceil(group.length/2)))
 }
 if(slots===1&&cycle%4===3&&out[0]?.length>1&&!out[0].includes('RTX 4090')){
  const g=out[0]
  return [[g[Math.floor(cycle/4)%g.length]]]
 }
 return out
}
export function priorityLayout(s,t,slots){
 const cycle=s.priorityCycle||0
 let groups=priorityGroups(s.priorityModels,slots,cycle)
 const probe=diverseProbe(s,t,slots,[])
 if(!probe)return {groups:splitPriority(groups,slots,cycle,s.caps||{})}
 // Three free slots normally separate the two large models. Combine them
 // occasionally to make room for the alternate-host view of the same model.
 if(groups.length===slots&&slots>=3&&cycle%2===0){
  groups=priorityGroups(s.priorityModels,slots-1,cycle)
 }
 const include=groups.length<slots
 return {groups:splitPriority(groups,slots-Number(include),cycle,s.caps||{}),probe:include?probe:undefined}
}
// Store search filters only. Every recheck must use current inventory.
function triedMachines(s,start){
 return new Set([...(s.bidLog||[]),...(s.recentOutcomes||[])].filter(b=>b.t>=start).map(b=>+b.machine))
}
export function rememberMisses(s,picks,t){
 const submitted=new Set(picks.filter(c=>c.decision==='Bid submitted').map(c=>c.machine))
 const entries=(s.missedMarkets||[]).filter(x=>t>=x.t&&t-x.t<=(x.alternate?120:3600)&&!submitted.has(x.machine))
 for(const c of picks){
  const alternate=['Checking prior bid','Another offer selected','Release pending'].includes(c.decision)
  if((!alternate&&c.decision!=='Hourly start limit')||!(c.roi>=c.minimum)||c.slow)continue
  if(alternate&&(!c.machine||submitted.has(c.machine)||s.intent?.candidate?.machine===c.machine||
    s.jobs?.some(j=>j.machine===c.machine)||s.used?.[c.offer]>t||s.blocked?.[c.machine]>t))continue
  const machine=Number.isSafeInteger(c.machine)&&c.machine>0?c.machine:undefined
  const old=entries.find(x=>x.machine===machine&&x.gpu===c.gpu&&x.market===c.market)
  if(old){
   old.t=t
   if(!alternate)delete old.alternate
  }else entries.push({gpu:c.gpu,market:c.market,t,...(machine?{machine}:{}),...(alternate?{alternate:true}:{})})
 }
 const tried=triedMachines(s,t-3600)
 s.missedMarkets=entries.sort((a,b)=>Number(tried.has(a.machine))-Number(tried.has(b.machine))||b.t-a.t).slice(0,8)
}
export function nextRecheck(s,t){
 if(s.mode!=='live'||s.other||s.intent||s.attempts.length>=MAX||s.jobs.length>=MAX||s.jobs.some(j=>j.drop))return
 return s.missedMarkets?.find(x=>(!x.machine||(!s.jobs.some(j=>j.machine===x.machine)&&!(s.blocked?.[x.machine]>t)))&&x.t<=t&&t-x.t<=(x.alternate?120:3600)&&s.caps[x.gpu]>0&&['bid','on-demand'].includes(x.market))
}
async function priority(env,models,exclude,market='bid',machine){
 const quota={},start=now()
 const q={type:market,allocated_storage:8,order:[['dph_total','asc']],limit:64,rentable:{eq:true},rented:{eq:false},verified:{eq:true},disable_bundling:true,gpu_name:{in:models}}
 if(exclude)q.host_id={neq:exclude}
 if(machine)q.machine_id={gt:machine-1,lte:machine}
 const {offers:rows}=await vast(env,'v0/bundles/','POST',q,quota)
 if(!Array.isArray(rows)||rows.some(r=>!q.gpu_name.in.includes(r.gpu_name)||(machine&&+r.machine_id!==machine)))throw Error('Priority filter unavailable')
 return {market,quick:true,models,exclude,rows,quota,requested:start,progress:{},at:now(),slow:now()-start>3}
}
// Compare account movements to rentals started during this monitor window.
 // Never treat outstanding work as a payment or assign unexplained debits.
export function accountWindow(s,archived=new Map()){
 const m=s.monitor
 if(!m||![m.start,m.credit,m.total,s.credit,s.total,s.price].every(Number.isFinite)||!(s.price>0))return null
 const spend=m.credit-s.credit,credited=s.total-m.total
 if(spend<0||credited<0)return null
 const active=new Map((s.jobs||[]).map(j=>[j.id,j]))
 let allocated=0,coins=0,rentals=0,waiting=0
 for(const [label,l] of Object.entries(s.ledger||{})){
  if(!((l.start??archived.get(l.id))>=m.start))continue
  const j=active.get(l.id),charge=j?.charge??l.charge
  if(!Number.isFinite(charge)||!Number.isFinite(l.coins))return null
  allocated+=charge;coins+=l.coins;rentals++
  waiting+=s.waiting?.[label]||0
 }
 if(rentals!==m.rented)return null
 const value=credited*s.price,net=value-spend
 return {start:m.start,spend,allocated,difference:spend-allocated,value,net,roi:spend>0?net/spend:null,
  matched:coins*s.price,matchedNet:coins*s.price-spend,waiting,rentals}
}
export function metrics(s,t){
 const m=s.monitor
 if(!m)return null
 const hours=m.sec/3600
 const net=(s.total-m.total)*s.price-(m.credit-s.credit)
 const late=Object.entries(s.ledger||{}).filter(([k,l])=>l.start>=m.start&&l.end&&!l.shared&&s.counts?.[k]>0).length
 return {starts60:startSummary(s,t),start:m.start,hours,bids:m.bids,rented:m.rented,mined:Math.min(m.rented,m.mined+late),held:m.held,
  netHour:hours>0&&Number.isFinite(net)?net/hours:null,priorityAt:s.priorityAt,priorityRows:s.priorityRows,
  history:Math.min(1000,(s.archiveCount||0)+(s.bidLog?.length||0))}
}
export function volumeStats(s,t,study,picks){
 // Pre-v2 bins include rented machines and cannot be compared directly.
 if(s.volumeVersion!==2){s.volumeVersion=2;s.volumeBins=[];s.volumeBook={};s.volumeTrim=null}
 const minute=Math.floor(t/60)
 const bins=s.volumeBins=(s.volumeBins||[]).filter(b=>b.minute>minute-60)
 if(bins.at(-1)?.minute!==minute)bins.push({minute,t,price:0,duration:0,funding:0,qualified:0,reasons:{}})
 const b=bins.at(-1)
 b.owned=(b.owned||0)+(study.owned||0)
 for(const k of ['price','duration','funding'])b[k]+=study[k]
 const book=s.volumeBook??={}
 for(const c of picks)if(c.roi>=c.minimum){
  b.qualified++
  const key=c.decision||'Other'
  b.reasons[key]=(b.reasons[key]||0)+1
  book[c.machine]=minute
 }
 for(const id in book)if(book[id]<=minute-60)delete book[id]
 const ids=Object.keys(book)
 if(ids.length>500){
  for(const id of ids.sort((a,b)=>book[a]-book[b]).slice(0,-500))delete book[id]
  s.volumeTrim=minute
 }
 const tried=triedMachines(s,bins[0].t)
 const unbid=s.recentOutcomes?.length>=120&&s.recentOutcomes.at(-1).t>bins[0].t?null:Object.keys(book).filter(id=>!tried.has(+id)).length
 const v=s.volume={unbid,start:bins[0].t,machines:Object.keys(book).length,truncated:s.volumeTrim>minute-60,reasons:{}}
 for(const k of ['price','duration','funding','qualified','owned'])v[k]=sum(bins,x=>x[k])
 for(const x of bins)for(const [k,n] of Object.entries(x.reasons))v.reasons[k]=(v.reasons[k]||0)+n
}
export function bidReason(s,c,t,at,gate){
 if(c.roi<c.minimum)return 'Below ROI'
 if(s.jobs.some(j=>j.machine===c.machine))return 'Already rented machine'
 if(s.mode!=='live'||s.other)return 'Monitoring only'
 if(s.attempts.length>=MAX)return 'Hourly start limit'
 if(s.jobs.length>=MAX)return 'Fleet full'
 if(gate?.done||gate?.missed===c.machine)return 'Another offer selected'
 if(s.intent)return 'Checking prior bid'
 if(s.blocked[c.machine]||s.used[c.offer])return 'Safety check'
 if(s.jobs.some(j=>j.drop||j.paused&&at-j.paused>(j.queueLimit||30)-2))return 'Release pending'
 if(c.slow||at-c.at>1.5||at-t>10||at-s.checked>16)return 'Stale quote or account'
 if(!plan(s,c,t))return 'Fleet budget or ROI'
 return 'Eligible'
}
export function preferOtherHost(order,host){
 return order.sort((a,b)=>Number(a.host===host)-Number(b.host===host))
}
export function byNetHourly(s,picks,t){
 const ranked=[]
 for(const c of picks){
  if(c.roi<c.minimum||c.slow||s.blocked[c.machine]||s.used[c.offer])continue
  const p=plan(s,c,t)?.candidate
  if(p)ranked.push({c,net:p.roi*p.planned/p.hours*quality(s,c,t)*reliability(s,c,t)*hostWeight(s,c,t)})
 }
 return ranked.sort((a,b)=>b.net-a.net||b.c.roi-a.c.roi).map(x=>x.c)
}
// Fit one extra quota-paced search between 12s rental checks.
// Never postpone a health check for the sake of another market page.
export function extraSearch(s,t){
 return s.mode==='live'&&!s.intent&&!s.failures&&s.jobs.length>0&&s.jobs.length<10&&
  s.jobs.every(j=>!j.paused&&!j.drop&&j.end>t+12)&&s.checked===t&&s.lastScan===t&&
  s.scanDelay>0&&s.scanDelay<=6&&!(s.nextScan>t)&&priorityReady(s,t)
}
// A rental check may land just before the market quota reopens. Schedule
// a market-only wake-up rather than missing the whole next check interval.
export function catchupDelay(s,t,finished){
 if(s.mode!=='live'||s.intent||s.failures||s.scanFailures||s.other||s.checked!==t||s.healthy!==t||
    !s.jobs.length||s.jobs.length>=10||s.jobs.some(j=>j.paused||j.drop||!(j.end>t+12))||
    !(s.lastScan<t&&s.nextScan>t&&s.nextScan<=t+6&&s.scanDelay>0&&s.scanDelay<=7)||
    !priorityReady(s,t)||!(s.poolAt<=t&&t-s.poolAt<=6))return 0
 const delay=Math.max(1,s.nextScan-finished+.05)
 return finished+delay<=t+7?delay:0
}
export function midScan(s,t){
 return !!s.midCheck&&t<s.midCheck&&s.mode==='live'&&!s.failures&&!s.intent&&
  s.jobs.length>0&&s.jobs.every(j=>!j.paused&&!j.drop&&j.end>t+6)&&
  t>=s.checked&&t-s.checked<10&&t-s.poolAt<=15&&s.healthy===s.checked
}
export class Pearl {
 constructor(ctx,env){this.ctx=ctx;this.env=env;this.db=ctx.storage}
 async save(s){
  if(s.bidLog?.length>20){
   const archive=s.bidLog.at(-1),index=s.archiveCount||0
   const recentOutcomes=[{host:archive.host,market:archive.market,modelName:archive.modelName,machine:archive.machine,t:archive.t,id:archive.id,result:archive.result},...(s.recentOutcomes||[])].slice(0,120)
   const fleet={...s,recentOutcomes,bidLog:s.bidLog.slice(0,20),archiveCount:index+1}
   await this.db.put({fleet,['bid:'+index%980]:archive})
   Object.assign(s,fleet)
  }else await this.db.put('fleet',s)
 }
 async fetch(req){
  const action=new URL(req.url).pathname.slice(1)
  if(action==='consume'){
   return this.ctx.blockConcurrencyWhile(async()=>{
    if(await this.db.get('used'))return new Response('Used',{status:401})
    await this.db.put('used',true)
    return new Response('OK')
   })
  }
  if(action==='bids'){
   const s=await this.db.get('fleet')||fresh()
   const archive=await this.db.list({prefix:'bid:',limit:980})
   const bidLog=[...(s.bidLog||[]),...archive.values()].sort((a,b)=>b.t-a.t)
   return Response.json(profitHistory({...s,bidLog}))
  }
  if(action==='status'){
   const s=await this.db.get('fleet')||fresh()
   const {history,samples,counts,blocked,used,waiting,valueWindow,coverageDraft,recentOutcomes,rewardLots,ledger,books,hostStats,monitor,missedMarkets,volumeBins,volumeBook,volumeTrim,...view}=s
   view.accountWindow=accountWindow(s)
   if(!view.accountWindow&&s.monitor&&s.archiveCount){
    // Older ledger entries predate start timestamps. Only consult archived
    // bid dates for display. Never change charge, yield or risk history.
    if(!this.legacyStarts){
     const records=await this.db.list({prefix:'bid:',limit:980})
     this.legacyStarts=new Map([...records.values()].filter(b=>b.id).map(b=>[b.id,b.t]))
    }
    const starts=new Map(this.legacyStarts)
    for(const b of s.bidLog||[])if(b.id)starts.set(b.id,b.t)
    view.accountWindow=accountWindow(s,starts)
   }
   view.capacity=capacity(s,now())
   view.jobs=s.jobs.map(j=>liveRental(s,j,now()))
   view.bidLog=profitHistory(s);view.performance=metrics(s,now())
   return Response.json({...view,idleWindowGuard:true,autoRecovery:true,rentalLossScope:"instance",recoveryVersion:2,bidRequestVersion:3,marketWakeVersion:1,lifetimeSpend:Math.max(0,(s.opening??s.credit)-s.credit),alarm:await this.db.getAlarm()})
  }
  return this.ctx.blockConcurrencyWhile(async()=>{
   let s=await this.db.get('fleet')||fresh()
   if(action==='start'||action==='observe'){
    if(!this.env.CONFIG||!this.env.VAST_KEY||!this.env.VAST_ID)return new Response('Missing bindings',{status:409})
    if(s.mode==='stopping'||s.jobs.length||s.intent)return new Response('Reconciliation pending',{status:409})
    if(s.mode==='live')return new Response('Already running',{status:409})
    const cfg=JSON.parse(this.env.CONFIG)
    if(!s.started){
     s.started=now();s.history=cfg.history||{};s.credit=cfg.credit;s.opening=cfg.credit;s.spent=cfg.spent||0
     s.attempts=cfg.attempts||[]
    }
    if(action==='start'&&(s.mode!=='observe'||s.other||!s.ready||now()-s.ready>90||s.error||available(s)<=.04))return new Response('Run observe and wait for healthy checks',{status:409})
    if(action==='start'){
     const inv=await inventory(this.env)
     if(inv.length)return new Response('Existing Vast rental found',{status:409})
     if(cfg.hash){
      const data=await vast(this.env,'v0/users/current/templates/')
      const template=data.templates.find(x=>x.hash_id===cfg.hash)
      if(!template?.private||template.name!=='Pearl'||template.image!=='peakminer/peakminer'||template.tag!=='latest'||template.runtype!=='args'||template.args_str!==cfg.args)return new Response('Template mismatch',{status:409})
     }
     s.checked=0;s.poolAt=0;s.samples=[]
    }
    s.tickOpen=0;s.retryAfter=0;s.needsRecovery=false;s.lastTick=now()
    s.mode=action==='start'?'live':'observe'
    s.idleSince=now();s.productive=false;s.stableMining=false;s.continuousSeconds=0
    event(s,s.mode==='live'?'Automatic bidding enabled':'Read-only monitoring')
   }else if(action==='stop'){
    s.mode='stopping';event(s,'Stop and release requested')
   }else if(action==='watchdog'){
    // Only restore a scheduled tick. Never issue start or clear a safety stop.
    if(!['observe','live','stopping'].includes(s.mode))return new Response('Idle')
    const t=now(),alarm=await this.db.getAlarm()
    if(s.mode!=='stopping'&&s.jobs.length&&t-(s.healthy||s.started)>=180){
     s.mode='stopping';event(s,'Watchdog safety cutoff')
    }else if(s.mode==='live'&&!(available(s)>.04)){
     s.mode='stopping';event(s,'Watchdog budget cutoff')
    }else if(s.mode!=='stopping'&&s.retryAfter>t){
     if(!alarm||alarm<t*1000||alarm>s.retryAfter*1000+1000)await this.db.setAlarm(Math.ceil(s.retryAfter*1000))
     return new Response('Backing off')
    }else if(alarm>t*1000&&alarm<=(t+65)*1000&&!s.tickOpen){
     return new Response('Scheduled')
    }else if(s.mode!=='stopping'){
     s.needsRecovery=true
    }
   }else return new Response('Unknown command',{status:404})
   await this.save(s);await this.db.setAlarm(Date.now()+100)
   return new Response('OK')
  })
 }
 async alarm(){
  return this.ctx.blockConcurrencyWhile(async()=>{
   const s=await this.db.get('fleet')
   if(!s||!['observe','live','stopping'].includes(s.mode))return
   const env=this.env,t=now()
   let delay=7
   if(s.mode!=='stopping'&&s.retryAfter>t&&!(s.jobs.length&&t-(s.healthy||s.started)>=180)){
    await this.db.setAlarm(Math.ceil(s.retryAfter*1000));return
   }
   await this.db.setAlarm(Date.now()+30000)
   if(s.mode!=='stopping'&&s.jobs.length&&t-(s.healthy||s.started)>=180)s.mode='stopping'
   if(s.mode==='live'&&!(available(s)>.04))s.mode='stopping'
   if(s.mode!=='stopping'&&(s.tickOpen||s.needsRecovery||(s.lastTick&&t-s.lastTick>90&&!s.retryAfter))){
    s.recoveries=(s.recoveries||0)+1
    s.lastRecovery=t
    s.checked=0;s.poolAt=0;s.ready=0
    event(s,'Recovered interrupted loop - rechecking account and pool')
   }
   s.needsRecovery=false;s.retryAfter=0;s.tickOpen=t
   await this.save(s)
   try{
    for(const j of s.jobs)if(j.bad>=2)j.drop='Loss protection'
    if(s.jobs.some(j=>t>=j.end))for(const j of s.jobs)if(t>=j.end)j.drop='Rental deadline'
    if(s.jobs.length&&t-(s.healthy||s.started)>=180)s.mode='stopping'
    if(s.failures&&s.mode!=='stopping'){s.checked=0;s.poolAt=0;s.ready=0}
    const interim=midScan(s,t),due=s.midCheck
    delete s.midCheck
    await this.tick(s,env,t,interim)
    if(s.failures&&s.mode==='live'&&s.checked===t&&s.poolAt===t&&!s.intent&&!s.jobs.some(j=>j.drop))event(s,'Recovered after error - account and pool verified')
    s.error=null;s.failures=0
    const verifying=s.intent?.http400&&s.intent.rejection?.reason==='Offer unavailable'&&
      s.credit===s.intent.credit&&!s.intent.checkedTwice
    if(s.mode==='stopping'||s.jobs.some(j=>j.drop))delay=4
    else if(verifying)delay=verificationDelay(s.intent,now())
    else if(s.jobs.length)delay=12
    else if(s.intent)delay=5
    else delay=Math.max(s.scanDelay||7,Math.min(30,Math.ceil((s.nextScan||0)-now())))
    if(s.jobs.length&&!s.intent&&s.mode==='live'&&!s.jobs.some(j=>j.drop)){
     const catchup=catchupDelay(s,t,now())
     if(interim)delay=Math.max(1,due-now())
     else if(catchup){s.midCheck=t+12;delay=catchup;s.catchups=(s.catchups||0)+1}
     else if(extraSearch(s,t)&&now()-t<3){s.midCheck=t+12;delay=6}
    }
   }catch(e){
    s.error=String(e?.message||'Unexpected worker error').slice(0,100);s.failures=(s.failures||0)+1
    event(s,s.error)
    if(/^Kryptex/.test(s.error))signalEvent(s,'Kryptex',true)
    if(/^Kraken/.test(s.error))signalEvent(s,'Kraken',true)
    if(/^Vast (instances|users) /.test(s.error))signalEvent(s,'Vast account',true)
    if(e?.code===429&&/^Vast/.test(s.error))s.nextScan=now()+Math.max(60,e.delay||0)
    delay=Math.max(e?.delay||0,Math.min(60,15*2**Math.min(2,s.failures-1)))
    if(/mismatch|Unrelated|decreased|Unreliable/.test(s.error))s.mode='stopping'
    if(s.jobs.length&&t+delay>=(s.healthy||t)+180){s.mode='stopping';delay=Math.min(delay,15)}
   }
   s.tickOpen=0;s.lastTick=now()
   if(s.error&&s.mode!=='stopping'&&s.mode!=='idle')s.retryAfter=s.lastTick+delay
   await this.save(s)
   if(s.mode!=='idle'){
    const deadlines=s.jobs.flatMap(j=>[j.end,...(j.paused?[j.paused+(j.queueLimit||30)]:[])]).filter(x=>x>now())
    await this.db.setAlarm(Math.ceil(Math.max(now()+1,Math.min(now()+delay,...deadlines))*1000))
   }else await this.db.deleteAlarm()
  })
 }
 async tick(s,env,t,interim=false){
  const cfg=JSON.parse(env.CONFIG)
  cfg.rates=expandModels(cfg.rates)
  if(s.mode==='live'&&Number.isFinite(s.total)&&Number.isFinite(s.credit)){
   const m=s.monitor??={start:t,credit:s.credit,total:s.total,sec:0,bids:0,rented:0,mined:0,held:0}
   if(m.last&&t-m.last<180)m.sec+=Math.max(0,t-m.last)
   m.last=t
  }
  const check=!interim&&(s.mode==='stopping'||s.jobs.length||s.intent||!s.checked||t-s.checked>=15)
  if(check){
   const inv=await inventory(env)
   let verifyMiss=false
   if(s.intent){
    const matches=inv.filter(i=>i.label===s.intent.candidate.label)
    if(matches.length===1)this.adopt(s,+matches[0].id)
    else if(!matches.length&&s.intent.http400){
     // Keep checking inventory without delaying active rental protections.
     verifyMiss=true
     if(s.intent.cleanAt)s.intent.checkedTwice=true
     if(t-s.intent.candidate.start>=60){
      const c=s.intent.candidate
      // A moving floor can become affordable again. Retain the normal
      // quarantine for validation errors and unknown responses.
      const moved=['Bid below floor','Offer unavailable'].includes(s.intent.rejection?.reason)
      if(moved)delete s.used[c.offer];else s.used[c.offer]=t+600
      if(s.bidLog?.[0]?.offer===c.offer)s.bidLog[0].result='Rejected 400'
      s.intent=null
      event(s,'No rental after HTTP 400 #'+c.offer+' - inventory checked')
     }
    }
    else if(matches.length>1){s.mode='stopping';event(s,'Multiple matching rentals - review required')}
    else if(s.mode!=='stopping'&&!s.intent.checking){
     s.intent.checking=true
     event(s,'Missing bid response - checking rentals before bidding again')
    }
   }
   const last=s.bidLog?.[0]
   if(!inv.length&&!s.intent&&last?.result==='Submitted'&&!last.id&&t-last.t>=60){
    last.result=s.events.some(e=>e.text==='Vast asks HTTP 400'&&e.t>=last.t&&e.t-last.t<15)?'Rejected 400':'Unconfirmed'
   }
   const foreign=inv.some(i=>!s.jobs.some(j=>j.id===+i.id&&j.label===i.label))
   if(foreign&&s.mode==='live'){s.mode='stopping';event(s,'Other account activity')}
   s.other=foreign
   for(const j of [...s.jobs]){
    const item=inv.find(i=>+i.id===j.id&&i.label===j.label)
    if(!item){
     if(!j.drop&&t-j.start<45)throw Error('Waiting for rental visibility')
     trackExit(s,j,t)
     if(s.ledger[j.label])s.ledger[j.label].charge=j.charge
     const record=s.bidLog?.find(b=>b.id===j.id);if(record)record.result=j.drop||'Released'
     event(s,'Released '+j.id);s.jobs.splice(s.jobs.indexOf(j),1);if(!s.jobs.length)s.samples=[];s.poolAt=0
     if(s.mode==='live'&&['Loss protection','No recent shares','Revenue below safety margin','Price exceeded'].includes(j.drop)){
      s.blocked[j.machine]=t+600
      delete s.history[j.model]
      event(s,'Searching for replacement after releasing #'+j.id)
     }
     continue
    }
    j.load=item.gpu_util
    j.state=item.actual_status||'loading'
    if(j.state==='running'&&item.cur_state!=='stopped')delete j.paused
    else if(['exited','stopped'].includes(j.state)||item.cur_state==='stopped'||j.paused){
     delete j.streak
     j.paused??=t
     j.queueLimit=queueLimit(j,s,t)
     if(t-j.paused>=j.queueLimit||(!j.valid&&t-j.start>=180)){
      j.drop='Queue expired'
      s.history[j.host]=[...(s.history[j.host]||[]).filter(([at])=>t-at<86400),[t,j.id]]
     }
    }else if(t-j.start>=180)j.drop='Startup timeout'
    if(+item.dph_total>j.cost+.001)j.drop='Price exceeded'
    if(s.mode==='stopping')j.drop='Stopped'
   }
   if(s.jobs.some(j=>j.paused&&!j.drop)&&!s.replacing)event(s,'Searching for replacement')
   s.replacing=s.jobs.some(j=>j.paused&&!j.drop)
   const closing=s.jobs.filter(j=>j.drop)
   if(closing.length){
    await this.save(s)
    for(const j of closing.slice(0,2)){await remove(env,j);event(s,j.drop+' · '+j.id)}
    return
   }
   if(s.mode==='stopping'&&s.intent){
    if(t-s.intent.candidate.start<120||inv.some(i=>i.label===s.intent.candidate.label))return
    s.intent=null
   }
   if(s.mode==='stopping'){s.mode='idle';s.ready=0;event(s,'Stopped · no managed rentals');return}
   const [balance,price]=await Promise.all([account(env),quote()])
   if(balance>s.credit+.00001&&s.mode==='live')throw Error('Credit mismatch')
   signalEvent(s,'Kraken',false);signalEvent(s,'Vast account',false)
   if(verifyMiss&&fastClear(s,inv,t,balance)){
    const c=s.intent.candidate
    const recovery=s.bidRecovery??={cleared:0,withFleet:0}
    recovery.cleared++
    if(s.jobs.length)recovery.withFleet++
    recovery.lastSeconds=+(t-c.start).toFixed(2)
    delete s.used[c.offer]
    if(s.bidLog?.[0]?.offer===c.offer)s.bidLog[0].result='Rejected 400'
    s.intent=null
    event(s,'Unavailable #'+c.offer+' / two clear inventories and credit verified in '+Math.ceil(t-c.start)+'s')
   }
   const delta=Math.max(0,s.credit-balance)
   s.spent=Math.max(s.spent+delta,(s.opening??balance)-balance);s.credit=balance;s.price=price;s.checked=t
   if(t>=(s.nextYield||0)){
    s.nextYield=t+120
    try{updateYield(s,await request('https://pool.kryptex.com/prl/api/v1/pool/stats','Kryptex yield',{signal:AbortSignal.timeout(3000)}),t);signalEvent(s,'Yield feed',false)}
    catch{signalEvent(s,'Yield feed',true);event(s,'Yield refresh failed - bids pause after 10m')}
   }
   const current=ratesFor(s,cfg.rates,t)
   const hourly=sum(s.jobs,j=>j.cost)
   for(const j of s.jobs){
    if(current[j.gpu])j.daily=current[j.gpu]*j.n*.90*.93*Math.min(j.factor??1,adjustment(s.adaptive,j.gpu,j.host))
    j.charge+=delta*j.cost/hourly
    if(j.daily*price*(j.hours-.167)/24<j.planned*1.05)j.drop='Revenue below safety margin'
   }
   if(available(s)<=.04&&s.mode==='live'){s.mode='stopping';event(s,'Budget reached');return}
   if(!s.poolAt||t-s.poolAt>=(s.jobs.length?12:60)){
    applyPool(s,await pool(env),t)
    for(const j of s.jobs)earlyLoss(s,j,t)
    if(!s.outages?.Kryptex&&/^Kryptex connection failed/.test(s.events[0]?.text||''))s.outages={...s.outages,Kryptex:true}
    signalEvent(s,'Kryptex',false)
    if(!s.samples.length||t-s.samples.at(-1).t>=60){
     for(const j of s.jobs)j.work+=j.hash||0
     evaluate(s,t)
    }
   }
   if(s.intent&&!s.intent.http400){
    if(s.jobs.length||inv.length){s.intent.empty=0;s.intent.credit=null}
    else if(s.intent.credit===null){s.intent.credit=s.credit;s.intent.empty=0}
    if(!s.jobs.length&&!inv.length&&s.intent.credit!==s.credit){
     s.mode='stopping';event(s,'Unexpected spend during bid recovery - bidding stopped');return
    }
    if(!inv.length)reconcileMissing(s,t)
   }
   if(s.jobs.some(j=>j.drop)){
    for(const j of s.jobs)if(j.drop)event(s,'Releasing #'+j.id+' - '+j.drop)
    return
   }
   for(const j of s.jobs){
    if(s.intent||!j.paused||j.retry>t||!current[j.gpu])continue
    const item=inv.find(i=>+i.id===j.id)
    j.retry=t+12
    const floor=Number(item.min_bid??0)
    const raise=rebid(s,j,floor,now())
    if(raise){
     const previousEnd=j.end
     if(raise.trimmedRebid){
      // A lost response must never leave the higher price with a longer deadline.
      j.end=raise.end
      await this.save(s)
      if(now()-j.paused>=Math.min(30,j.queueLimit||30)||now()-s.checked>16){
       j.end=previousEnd;continue
      }
     }
     const r=await vast(env,'v0/instances/bid_price/'+j.id+'/','PUT',{client_id:'me',price:raise.bid})
     if(!r.success){j.end=previousEnd;continue}
     Object.assign(j,raise)
     if(raise.trimmedRebid)event(s,'Rebid within existing budget / #'+j.id+' cutoff shortened by 1h')
     event(s,'Competitive rebid #'+j.id+' $'+j.bid.toFixed(4)+'/h at '+(100*j.roi).toFixed(2)+'% ROI')
     await this.save(s)
    }
    if(item.intended_status!=='running'&&floor<=j.bid&&now()-j.paused<(j.queueLimit||30)){
     await vast(env,'v0/instances/'+j.id+'/','PUT',{state:'running'})
    }
   }
   for(const j of s.jobs){
    if(j.valid>0&&!j.shared){
     j.shared=true
     if(s.monitor&&j.start>=s.monitor.start)s.monitor.mined++
    }
    if(j.online&&!j.paused&&j.state==='running'&&t-s.poolAt<=30){
     if(j.miningAt&&t-j.miningAt<=30)j.minedSec=(j.minedSec||0)+Math.max(0,t-j.miningAt)
     j.miningAt=t
    }else j.miningAt=0
    const b=s.bidLog?.find(b=>b.id===j.id)
    if(b)b.result=j.paused?'Queued':j.online&&j.state==='running'?'Mining':j.state
   }
   s.healthy=t
  }

  updateIdle(s,t)
  if(s.nextScan>t||s.jobs.some(j=>j.paused&&now()-j.paused>(j.queueLimit||30)-3))return
  if(!s.parallel){s.sweep={};s.parallel=true}
  s.sweep??={}
  s.pooled=true
  const rates=ratesFor(s,cfg.rates,t)
  const adaptive=learn(s,rates,t),risk=retentionRisk(s,t)
  s.caps=ceilings(s,Object.fromEntries(Object.entries(rates).map(([g,r])=>[g,r*adjustment(adaptive,g)])))
  s.trend??={}
  for(const [g,v] of Object.entries(s.caps))s.trend[g]=movement(s.trend[g],v)
  const requests=['bid','on-demand'].flatMap(m=>pages(s,m)).map(p=>offers(env,p))
  const quick=priorityReady(s,t)
  s.attempts=s.attempts.filter(x=>x>t-3600)
  for(const map of [s.used,s.blocked])for(const k in map)if(map[k]<=t)delete map[k]
  s.priorityModels=priorityModels(s,t)
  const normal=requests.length,beforeBids=s.bids||0
  let probeIndex=-1
  if(quick){
   const check=nextRecheck(s,t)
   const slots=7-normal-Number(!!check)
   const {groups,probe}=slots?priorityLayout(s,t,slots):{groups:[]}
   if(check){
    requests.push(priority(env,[check.gpu],undefined,check.market,check.machine))
    s.missedMarkets=s.missedMarkets.filter(x=>x!==check)
    event(s,(check.alternate?'Refreshing alternate / ':'Start available / refreshing ')+check.gpu+' '+check.market)
   }
   s.priorityCycle=(s.priorityCycle||0)+1
   for(const group of groups)requests.push(priority(env,group))
   if(probe){
    probeIndex=requests.length
    s.probeCycle=(s.probeCycle||0)+1
    requests.push(priority(env,probe.models,probe.id))
   }
  }
  const heldAtStart=new Set(s.jobs.map(j=>+j.machine))
  const study={price:0,duration:0,funding:0,owned:0},picks=[],observed=new Set(),gate={missed:null,done:false}
  const results=await streamPages(requests,async r=>{
   const batch=[]
   for(const o of r.rows){
    const key=r.market+o.id;if(observed.has(key))continue;observed.add(key)
    if(heldAtStart.has(+(o.machine_id||o.id))){study.owned++;continue}
    const factor=adjustment(adaptive,o.gpu_name,o.host_id?'host:'+o.host_id:'machine:'+(o.machine_id||o.id))
    const c=rank(o,r.market,rates,s,t,factor,study)
    if(c)batch.push({...c,probe:!!r.exclude,downside:risk(c),priority:!!r.quick,storage:+o.storage_total_cost,floor:c.bid,at:r.at,requested:r.requested,slow:r.slow})
   }

   for(const c of batch)if(c.roi>=c.minimum)c.decision=bidReason(s,c,t,now(),gate)
   picks.push(...batch)
   if(batch.length&&!gate.done)await this.submitPage(s,env,cfg,t,batch,gate)
  })
  if(quick){
   const detail=[]
   for(let i=results.length-1;i>=normal;i--){
    const r=results[i]
    if(r.status==='fulfilled'){
     const {rows,models,exclude}=r.value
     if(exclude){
      const d=s.diversity??={checks:0,offers:0}
      const respected=rows.every(o=>+o.host_id>0&&+o.host_id!==exclude)
      d.checks++;d.offers+=rows.length
      d.last={at:r.value.at,models,exclude,respected,rows:rows.length,hosts:new Set(rows.map(o=>o.host_id)).size}
      if(!respected)s.probeAfter=t+3600
     }
     detail.push({models,rows:rows.length,seen:[...new Set(rows.map(o=>o.gpu_name))]})
    }else{
     if(i===probeIndex&&r.reason.code!==429){
      s.probeAfter=t+3600;results.splice(i,1)
      event(s,'Alternative host query unavailable / normal searches continue')
      continue
     }
     s.priorityAfter=Math.max(s.priorityAfter||0,t+Math.max(120,r.reason.delay||0))
     if(r.reason.code!==429)results.splice(i,1)
     event(s,'Priority search delayed / '+(r.reason.code||'feed error'))
    }
   }
   if(detail.length){
    s.priorityAt=now();s.priorityRows=sum(detail,x=>x.rows);s.priorityDetail=detail
   }
  }
  if(results.some(r=>r.status==='rejected')){
   const errors=results.filter(r=>r.status==='rejected').map(r=>r.reason)
   s.scanFailures=(s.scanFailures||0)+1
   const wait=Math.ceil(Math.max(...errors.map(e=>e.delay||0),Math.min(300,30*2**Math.min(4,s.scanFailures-1))))
   s.nextScan=now()+wait
   signalEvent(s,'Vast search',true)
   event(s,errors.map(e=>e.message).join(' / ')+' - retry in '+wait+'s');return
  }
  signalEvent(s,'Vast search',false)
  s.scanFailures=0;s.nextScan=0
  s.quotas=results.map(r=>r.value.quota)
  s.scanDelay=pace(s.quotas,Math.max(6,results.length))
  if(s.scanDelay>7||interim||s.intent?.http400)s.nextScan=now()+s.scanDelay
  const seen=new Set();s.markets={};s.unrated=0
  for(const {value:r} of results)observePrices(s,r,!!r.quick,cfg.rates,gate.invalid)
  results.sort((a,b)=>b.value.at-a.value.at)
  for(const {value:r} of results){
   if(!r.quick){commitPage(s.sweep[r.market],r);inventoryCoverage(s,r,cfg.rates)}
   r.rows=r.rows.filter(o=>{const key=r.market+o.id;if(seen.has(key))return false;seen.add(key);return true})
   s.markets[r.market]=(s.markets[r.market]||0)+r.rows.length
   s.unrated+=r.rows.filter(o=>!rates[o.gpu_name]).length
  }
  s.scans++;s.lastScan=t;s.ready=t
  s.trafficLog=[...(s.trafficLog||[]).filter(x=>t-x.t<60),{t,p:results.length,n:s.markets.bid+s.markets['on-demand']}]
  s.throughput={pages:sum(s.trafficLog,x=>x.p),rows:sum(s.trafficLog,x=>x.n),at:t}
  picks.sort((a,b)=>b.roi-a.roi)
  s.best=picks.find(c=>!c.unavailable&&c.roi>=c.minimum)||picks.find(c=>!c.unavailable)||null
  s.qualified=picks.filter(c=>c.roi>=c.minimum).length
  const reasons={}
  if(s.bids>beforeBids)for(const c of picks)if(c.decision==='Eligible')c.decision='Another offer selected'
  for(const c of picks)if(c.decision)reasons[c.decision]=(reasons[c.decision]||0)+1
  s.decisions={reasons,starts:s.attempts.length,limit:MAX,next:s.attempts.length>=MAX?Math.min(...s.attempts)+3600:null}
  rememberMisses(s,picks,t)
  volumeStats(s,t,study,picks)
  const f=s.funnel??={start:t,scans:0,seen:0,unrated:0,filtered:0,below:0,qualified:0,priority:0,bids:0}
  f.scans++;f.seen+=seen.size;f.unrated+=s.unrated
  f.filtered+=seen.size-s.unrated-picks.length;f.below+=picks.length-s.qualified
  f.qualified+=s.qualified;f.priority+=picks.filter(c=>c.priority&&c.roi>=c.minimum).length
  f.bids+=(s.bids||0)-beforeBids
  s.recentScans=[{t:now(),text:'Scan #'+s.scans+' / '+results.length+' pages'+' / '+s.markets.bid+' bid + '+s.markets['on-demand']+' on-demand / '+s.qualified+' meet ROI'+(s.qualified?' / '+(reasons['Bid submitted']?'Bid submitted':s.best?.decision||''):'')},...(s.recentScans||[])].slice(0,3)
  const hour=Math.floor(t/3600)
  if(s.hourly.at(-1)?.hour!==hour)s.hourly.push({hour,scans:0,qualified:0})
  s.hourly=s.hourly.slice(-168)
  const stats=s.hourly.at(-1);stats.scans++;stats.qualified+=s.qualified
  for(const c of picks)if(['RTX 5090','RTX 4090'].includes(c.gpu)){
   const k=c.gpu+' '+c.market;stats[k]=Math.min(stats[k]??Infinity,c.cost/c.n)
  }
 }
 async submitPage(s,env,cfg,t,picks,gate){
  if(gate.done||s.mode!=='live'||s.other||s.intent||now()-s.checked>16||now()-t>10||s.jobs.some(j=>j.drop))return
  let missed=gate.missed
  const order=byNetHourly(s,picks,t)
  if(gate.missedHost)preferOtherHost(order,gate.missedHost)
  while(order.length){
   const c=order.shift()
   if(missed!==null&&(c.machine===missed||now()-s.checked>16||now()-t>10))continue
   if(s.jobs.some(j=>j.paused&&now()-j.paused>(j.queueLimit||30)-2)||c.slow||now()-c.at>1.5||c.roi<c.minimum||s.blocked[c.machine]||s.used[c.offer])continue
   const planNow=plan(s,c,t)
   if(!planNow)continue
   const label='Pearl-watch-'+crypto.randomUUID().replaceAll('-','').slice(0,12)
   if(missed!==null)event(s,'Trying alternate offer #'+c.offer)
   const args=cfg.args.split(' ');args[args.length-1]=args.at(-1).split('/')[0]+'/'+label
   const body={image:'peakminer/peakminer:latest',runtype:'args',args,disk:8,label,force:false,cancel_unavail:true}
   if(c.market==='bid')body.price=planNow.candidate.bid
   gate.done=true;c.decision='Bid submitted'
   s.intent={...planNow,credit:s.credit,candidate:{...planNow.candidate,label,start:now()}}
   s.bidLog=[{modelName:c.gpu,probe:c.probe,downside:c.downside,factor:c.factor,minimum:c.minimum,idleSeconds:s.roiPolicy.idle,host:c.host,machine:c.machine,priority:!!c.priority,floor:c.floor,market:c.market,offer:c.offer,bid:planNow.candidate.bid,ageMs:Math.round((now()-c.at)*1000),gpu:c.n+'x '+c.gpu,cost:planNow.candidate.cost,roi:planNow.candidate.roi,hours:planNow.candidate.hours,planned:planNow.candidate.planned,t:now(),result:'Submitted'},...(s.bidLog||[])]
   if(s.monitor)s.monitor.bids++
   s.bids++
   event(s,c.market+' · '+c.gpu+' $'+planNow.candidate.cost.toFixed(4)+'/h · '+(planNow.candidate.roi*100).toFixed(1)+'%')
   await this.save(s)
   const sent=now(),record=s.bidLog[0]
   record.dispatchMs=Math.round(1000*(sent-c.at))
   record.searchMs=Number.isFinite(c.requested)?Math.round(1000*(c.at-c.requested)):null
   let response
   try{response=await vast(env,'v0/asks/'+c.offer+'/','PUT',body)}
   catch(e){
    record.responseMs=Math.round(1000*(now()-sent))
    if(e.code===400){
     s.intent.http400=true
     const detail=e.rejection||rejection(null)
     if(['Offer unavailable','Bid below floor'].includes(detail.reason))discardQuote(s,c,gate)
     s.bidLog[0].rejection=detail
     s.intent.rejection=detail
     const submitted=planNow.candidate.bid.toFixed(4)
     event(s,'#'+c.offer+' '+detail.reason+(detail.ref?' (400/'+detail.ref+')':' (400)')+' / floor '+c.floor.toFixed(4)+' / submitted '+submitted)
     s.bidLog[0].result='Checking 400'
     s.used[c.offer]=now()+600
     event(s,'Vast rejected #'+c.offer+' (HTTP 400) - verifying inventory')
     await this.save(s)
     return
    }
    if([404,410,429].includes(e.code)){s.intent=null;s.bidLog[0].result=e.code===429?'Throttled':'Unavailable'}
    if([404,410].includes(e.code)){discardQuote(s,c,gate);event(s,'Offer unavailable #'+c.offer);if(missed!==null)return;gate.done=false;gate.missed=missed=c.machine;gate.missedHost=c.host;preferOtherHost(order,c.host);continue}
    throw e
   }
   record.responseMs=Math.round(1000*(now()-sent))
   if(response.success===false&&!response.new_contract){s.intent=null;s.bidLog[0].result='Declined';event(s,'Offer declined');return}
   if(!Number.isSafeInteger(+response.new_contract)||+response.new_contract<1)throw Error('Uncertain rental')
   this.adopt(s,+response.new_contract)
   await this.save(s)
   return
  }
 }
 adopt(s,id){
  const {candidate:j,existing}=s.intent
  if(s.bidLog?.length)Object.assign(s.bidLog[0],{id,result:'Starting'})
  s.jobs.forEach((x,i)=>{
   const entry=existing.find(e=>e.id===x.id)??(existing[i]?.id==null?existing[i]:null)
   if(!entry)return
   x.hours=entry.hours;x.planned=entry.planned
   x.end=Math.min(x.end,x.start+x.hours*3600)
  })
  s.jobs.push({...j,id,end:j.start+3600*j.hours,valid:0,charge:0,coins:0,bad:0,work:0,state:'starting'})
  if(s.monitor&&j.start>=s.monitor.start)s.monitor.rented++
  s.ledger[j.label]={coins:0,id,machine:j.machine,gpu:j.gpu,n:j.n,start:j.start,host:j.host,cost:j.cost,rawShareHz:s.shareRate>0?j.daily/(j.factor||1)/j.n/86400/s.shareRate:null};s.attempts.push(now());s.intent=null
  if(s.jobs.length===1)s.samples=[{t:j.start,b:s.credit,total:s.total,jobs:{}}]
  s.poolAt=0;event(s,'Rented '+j.gpu+' · '+id)
 }
}
function supervisor(env){return env.BOT.get(env.BOT.idFromName('example-coordinator'))}
async function sign(env,value){
 const enc=new TextEncoder()
 const key=await crypto.subtle.importKey('raw',enc.encode(env.ACCESS),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(value))),x=>x.toString(16).padStart(2,'0')).join('')
}
function same(a,b){
 const enc=new TextEncoder()
 return /^[0-9a-f]+$/.test(a)&&a.length===b.length&&crypto.subtle.timingSafeEqual(enc.encode(a),enc.encode(b))
}
export default {async fetch(){return new Response('Offline archive',{status:410})}}

// Historical route handlers, disconnected from the default export.
const archivedRoutes={
 async scheduled(_,env){await supervisor(env).fetch('https://local/watchdog')},
 async fetch(req,env){
  const url=new URL(req.url)
  const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"}
  if(url.pathname==='/'&&req.method==='GET')return new Response(page,{headers:{...headers,'Content-Type':'text/html;charset=utf-8'}})
  if(!env.ACCESS||env.ACCESS.length<24)return new Response('Unavailable',{status:503})
  const cookie=req.headers.get('Cookie')?.match(/(?:^|; )__Host-pearl=([a-zA-Z0-9_-]+)/)?.[1]
  const token=req.headers.get('Authorization')?.replace(/^Bearer /,'')||cookie
  if(req.method==='POST'&&req.headers.get('Origin')&&req.headers.get('Origin')!==url.origin)return new Response('Denied',{status:403})
  if(url.pathname==='/redeem'&&req.method==='POST'&&req.headers.get('Origin')===url.origin&&req.headers.get('X-Pearl')==='1'){
   const ticket=req.headers.get('X-Ticket')||''
   const [exp,id,mac]=ticket.split('_')
   if(!/^\d{10}_[a-f0-9]{32}_[a-f0-9]{64}$/.test(ticket)||+exp<=now()||+exp>now()+660||
      !same(mac,await sign(env,'qr:'+url.origin+':'+exp+':'+id)))return new Response('Invalid',{status:401,headers})
   const used=await env.BOT.get(env.BOT.idFromName('login-'+id)).fetch('https://local/consume')
   if(!used.ok)return new Response('Used',{status:401,headers})
   const end=Math.floor(now())+2592000
   const session=end+'_'+id+'_'+await sign(env,'session:'+end+':'+id)
   return new Response('OK',{headers:{...headers,'Set-Cookie':'__Host-pearl='+session+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000'}})
  }
  let valid=!!token&&same(token,env.ACCESS)
  if(!valid&&cookie&&/^\d{10}_[a-f0-9]{32}_[a-f0-9]{64}$/.test(cookie)){
   const [exp,id,mac]=cookie.split('_')
   valid=+exp>now()&&same(mac,await sign(env,'session:'+exp+':'+id))
  }
  if(!valid)return new Response('Sign in',{status:401,headers})
  if(req.method==='POST'&&req.headers.get('X-Pearl')==='1'){
   if(['/login','/logout'].includes(url.pathname)){
    const login=url.pathname==='/login'
    return new Response('OK',{headers:{...headers,'Set-Cookie':'__Host-pearl='+(login?token:'')+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+(login?2592000:0)}})
   }
   if(!['/start','/stop','/observe'].includes(url.pathname))return new Response('Unknown',{status:404})
  }else if(req.method!=='GET'||!['/status','/bids'].includes(url.pathname))return new Response('Denied',{status:403})
  const result=await supervisor(env).fetch('https://local'+url.pathname)
  return new Response(result.body,{status:result.status,headers:{...headers,'Content-Type':result.headers.get('Content-Type')||'text/plain'}})
 }
}
