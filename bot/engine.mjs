export const LIMIT=3.10, RESERVE=.55, MAX=10
export const sum=(a,f)=>a.reduce((n,x)=>n+f(x),0)
export const time=()=>Date.now()/1000
export function idlePolicy(s,t){
 const idle=s.mode==='live'&&Number.isFinite(s.idleSince)?Math.max(0,Math.floor(t-s.idleSince)):0
 const target=idle>=1800?5:idle>=900?7.5:10
 return {new:target,proven:Math.min(7.5,target),rebid:5,idle,active:!!s.productive,continuous:s.continuousSeconds||0,stable:!!s.stableMining,resetAfter:300}
}
export function threshold(history,host,model,t){
 return history[model] && t>=history[model] && t-history[model]<86400?.075:.10
}
// Limit rental exposure independently of any single worker reaching payout.
export function horizon(s,daily){
 if(!s.pooled)return Math.ceil(24/daily+1.25)
 const fleet=sum((s.jobs||[]).filter(j=>!j.drop&&!j.paused&&j.online),j=>j.daily)
 const remaining=Math.max(0,1-(s.confirmed||0))
 return Math.max(2,Math.min(48,Math.ceil(24*remaining/(daily+fleet)+1.25)))
}
// Only credit costs already debited, limited to elapsed compute at the
// contracted rate. Keep the traffic allowance and all unbilled time reserved.
export function outstanding(j,t,planned=j.planned){
 if(!(Number.isFinite(j.charge)&&j.charge>0&&Number.isFinite(j.start)&&t>j.start&&j.cost>0))return planned
 return Math.max(0,planned-Math.min(j.charge,(t-j.start)*j.cost/3600))
}
export function capacity(s,t){
 const budget=available(s),held=sum(s.jobs,j=>outstanding(j,t))+(s.intent?.candidate?.planned||0)
 return {budget,held,free:Math.max(0,budget-held)}
}
export function rank(o,market,rates,s,t,factor=1,study){
 const n=+o.num_gpus, gpu=o.gpu_name, fixed=market==='on-demand'
 if(o.vm_only===true||o.vm_only===1||+o.id<=0||o.verification!=='verified'||o.rented!==false||o.rentable!==true||!Number.isInteger(n)||n<1||n>16||!(o.cuda_max_good>=12.8&&o.disk_space>=8)||!Number.isSafeInteger(+o.id)) return
 const daily=rates[gpu]*n*.90*.93*Math.min(1,factor), floor=+(fixed?o.dph_total:o.min_bid),storage=+o.storage_total_cost,traffic=Math.max(+o.inet_down_cost,+o.inet_up_cost)
 if(!(daily>0&&floor>0&&floor<1&&storage>=0&&storage<.05&&traffic>=0&&traffic<=.06&&+o.dph_total>0))return
 const bid=fixed?floor:Math.ceil(floor*1e4)/1e4,cost=fixed?floor:Math.max(+o.dph_total+bid-floor,bid+storage)
 const target=horizon(s,daily)
 // Use a shorter funded window if host duration or shared funds are tighter.
 const limit=s.pooled?Math.min(48,Math.floor(o.duration/3600),Math.floor((available(s)-2*traffic)/cost)):target
 let hours=Math.min(target,limit)
 const machine=+(o.machine_id||o.id),host=o.host_id?'host:'+o.host_id:'machine:'+machine,model='gpu:'+machine+':'+gpu+':'+n
 const minimum=Math.min(threshold(s.history,host,model,t),idlePolicy(s,t).new/100)
 // When the pooled target is too short to recover startup/traffic costs,
 // find the shortest longer window that clears the original floor.
 const hourly=daily*s.price/24,margin=hourly-cost*(1+minimum)
 const needed=margin>0?Math.ceil((hourly*.167+2*traffic*(1+minimum))/margin):Infinity
 // Observe minimum funded time at the market floor, independent of fleet reservations.
 if(study&&Number.isFinite(hourly)&&Number.isFinite(cost)){
  const h=Math.max(2,needed)
  if(h>48)study.price++
  else if(o.duration<h*3600)study.duration++
  else if(h*cost+2*traffic>available(s))study.funding++
 }
 if(!(hours>=2))return
 if(!(hours<=48&&o.duration>=3600*hours))return
 if(needed>hours&&needed<=limit)hours=needed
 const planned=cost*hours+2*traffic,roi=hourly*(hours-.167)/planned-1
 if(!(planned<=available(s)))return
 if(!Number.isFinite(roi))return
 return {gpu,n,daily,factor,market,bid,cost,hours,planned,minimum,roi,traffic,host,model,machine,offer:+o.id}
}
export function available(s){return Math.min(LIMIT-s.spent,s.credit-RESERVE)}
export function plan(s,c,t){
 const result=fit(s,c,t,0)
 if(result||!s.pooled||!s.jobs.length||s.intent||s.jobs.length>=MAX||s.attempts.length>=MAX||
    c.roi<c.minimum||!(c.planned>capacity(s,t).free)||s.jobs.some(j=>j.drop||j.machine===c.machine||j.end<=t))return result
 // Only revisit rejected plans. Keep as much of the original rental as
 // possible while funding the new offer and protecting both ROI floors.
 for(let trim=1;trim<48;trim++){
  const retry=fit(s,c,t,trim)
  if(retry)return retry
 }
}
function fit(s,c,t,trim){
 const jobs=s.jobs
 if(s.intent||jobs.length>=MAX||jobs.some(j=>j.machine===c.machine)||s.attempts.length>=MAX)return
 const h=s.pooled?horizon(s,c.daily):Math.max(2,Math.ceil(24/(sum(jobs,j=>j.daily)+c.daily)+1.25))
 let free=available(s),existing=[]
 const preserve=s.pooled&&capacity(s,t).free>=c.planned
 for(const j of jobs){
  if(j.drop||j.end<=t)return
  // Independently funded bids do not re-enter or resize a running rental.
  // Preserve the exact reservation, with the same 5% guard as the live worker.
  if(preserve&&j.state==='running'&&!j.paused&&!j.bad&&j.hours>0&&j.start+j.hours*3600>t&&
     j.planned===j.cost*j.hours+2*j.traffic&&j.planned>0&&
     j.daily*s.price*(j.hours-.167)/24>=j.planned*1.05){
   existing.push({id:j.id,hours:j.hours,planned:j.planned})
   free-=outstanding(j,t)
   continue
  }
  const elapsed=s.pooled?Math.max(0,t-j.start)/3600:0
  let hours=preserve?j.hours:Math.min(Math.ceil(elapsed+h),j.hours)
  if(j.daily*s.price*(hours-.167)/24<(j.cost*hours+2*j.traffic)*(1+j.minimum)){
   const lower=Math.max(hours,j.hours-trim)
   hours=j.hours
   if(trim){
    const hourly=j.daily*s.price/24,margin=hourly-j.cost*(1+j.minimum)
    const needed=margin>0?Math.ceil((hourly*.167+2*j.traffic*(1+j.minimum))/margin):Infinity
    hours=Math.min(j.hours,Math.max(lower,needed))
   }
  }
  const planned=j.cost*hours+2*j.traffic
  if(j.daily*s.price*(hours-.167)/24<planned*(1+j.minimum)||j.start+hours*3600<=t)return
  existing.push({id:j.id,hours,planned})
  free-=s.pooled?outstanding(j,t,planned):planned
 }
 const hours=Math.min(s.pooled?c.hours:h,c.hours,s.pooled?Math.floor((free-2*c.traffic)/c.cost):Infinity)
 if(!(hours>=2))return
 const revenue=c.daily*s.price*(hours-.167)/24
 let {bid,cost}=c
 if(c.market==='bid'){
  const overhead=cost-bid
  bid=Math.floor(((Math.min(revenue/(1+c.minimum),free)-2*c.traffic)/hours-overhead)*10000)/10000
  if(bid<c.bid)return
  // Do not lose a qualifying floor offer solely because of the range estimate.
  if(c.downside>0&&c.downside<=.01&&c.minimum===.05){
   const stressed=revenue*(1-c.downside)/(1+c.minimum)
   bid=Math.min(bid,Math.max(c.bid,Math.floor(((stressed-2*c.traffic)/hours-overhead)*10000)/10000))
  }
  cost=bid+overhead
 }
 const planned=cost*hours+2*c.traffic,roi=revenue/planned-1
 if(!(roi>=c.minimum&&planned<=free&&planned>0))return
 return {candidate:{...c,bid,cost,hours,planned,roi},existing}
}
export function rebid(s,j,floor,t){
 if(j.market!=='bid'||!j.paused||t-j.paused>=30||j.drop||j.bad||!(j.valid>0)||!(t>=s.poolAt&&t-s.poolAt<=30)||!(t>=s.yieldAt&&t-s.yieldAt<600))return
 if(!(floor>=0&&j.hours>0&&j.end>t&&j.bid>0&&j.cost>=j.bid))return
 const minimum=.05, revenue=j.daily*s.price*(j.hours-.167)/24
 const free=available(s)-sum(s.jobs,k=>s.pooled?outstanding(k,t):k.planned)
 const room=Math.min(free,revenue/(1+minimum)-j.planned)
 const bid=Math.floor((j.bid+room/j.hours)*1e4)/1e4
 const cost=j.cost+(bid-j.bid),planned=cost*j.hours+2*j.traffic
 const normal=bid>j.bid&&bid>=floor&&planned<=j.planned+free&&revenue>=planned*(1+minimum)
  ?{bid,cost,planned,minimum,roi:revenue/planned-1}:undefined
 // When the reservation constrains a paused miner, one hour less may
 // fund a more competitive bid. Never borrow from the other rentals.
 if(!s.pooled||s.mode!=='live'||s.intent||s.other||j.trimmedRebid||!(free>=0)||
    !Number.isInteger(j.hours)||j.hours<3||j.hours>48||!s.jobs.includes(j)||
    !(t>=s.checked&&t-s.checked<=16&&t>=j.paused&&t-j.paused<(j.queueLimit||30)))return normal
 const hours=j.hours-1,end=j.start+hours*3600
 if(!(j.start<=t&&end>=t+3600&&end<j.end&&j.traffic>=0&&j.daily>0))return normal
 const earned=j.daily*s.price*(hours-.167)/24
 const cap=Math.min(j.planned,earned/(1+minimum))
 const higher=Math.floor(((cap-2*j.traffic)/hours-(j.cost-j.bid))*10000)/10000
 const revised=j.cost+(higher-j.bid),reserve=revised*hours+2*j.traffic
 if(!(higher>(normal?.bid??j.bid)&&higher>=floor&&reserve>0&&reserve<=j.planned&&
   earned>=reserve*(1+minimum)&&outstanding(j,t,reserve)<=outstanding(j,t)))return normal
 return {hours,end,bid:higher,cost:revised,planned:reserve,minimum,roi:earned/reserve-1,trimmedRebid:true}
}
export function evaluate(s,t){
 // No rental means no billable window. Never carry idle samples into a new job.
 if(!s.jobs.length){s.samples=[];return}
 const x={t,b:s.credit,total:s.total,jobs:Object.fromEntries(s.jobs.map(j=>[j.label,[j.work,j.charge,j.coins]]))}
 const a=s.samples
 a.push(x)
 while(a.length>1&&t-a[1].t>=1800)a.shift()
 const old=a[0]
 if(!old||t-old.t<1800)return
 const spent=old.b-x.b,earned=(x.total-old.total)*s.price
 if(!(spent>0&&earned>=0))throw Error('Unreliable accounting')
 const weights=s.jobs.map(j=>j.work-(old.jobs[j.label]?.[0]||0)),charges=s.jobs.map(j=>j.charge-(old.jobs[j.label]?.[1]||0))
 const work=sum(weights,x=>x),cost=sum(charges,x=>x)
 if(!cost)return
 s.jobs.forEach((j,i)=>{
  // Preserve each surviving rental's window across changes to the fleet.
  // Use the same accepted-share credits and allocated charges as the dashboard.
  if(t-j.start<1800)return
  const prior=old.jobs[j.label]
  if(Number.isFinite(j.coins)&&(!prior||Number.isFinite(prior[2]))){
   const coins=j.coins-(prior?.[2]??0)
   if(coins<0||charges[i]<0)throw Error('Unreliable accounting')
   if(!charges[i])return
   j.net=coins*s.price-charges[i]
  }else j.net=(work?earned*weights[i]/work:0)-spent*charges[i]/cost
  j.bad=j.net<=0?j.bad+1:0
  if(j.bad)delete s.history[j.model]
  else if(s.jobs.length===1&&t-j.start>=1800&&j.valid&&weights[i]>0)s.history[j.model]=t
  if(j.bad>=2)j.drop='Loss protection'
 })
}
