import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {rank,plan,rebid,available,threshold,evaluate} from './engine.mjs'
// Never use the native network transport, including between mocked tests.
globalThis.fetch=async()=>{throw Error('Unexpected network request')}
const src=readFileSync('worker.mjs','utf8').replace("from './engine.mjs'","from '"+new URL('./engine.mjs',import.meta.url).href+"'").replace("import page from './page.html'","const page=''").replace("await transport(url,", "await globalThis.fetch(url,")
const {Pearl,byNetHourly,rejection,reconcileMissing,profitHistory,pages,commitPage,pace,signalEvent,observePrices,movement,advance,ratesFor,updateYield}=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'))
test('bid profit distinguishes estimates, missing costs and delayed credits',()=>{
 const b={cost:.24,roi:.15}
 const s={price:2,jobs:[{id:2,charge:.08}],ledger:{a:{id:1,coins:.01,charge:.03},b:{id:2,coins:.06},c:{id:3,coins:.02}},
  bidLog:[{...b,id:1,hours:8,planned:2},{...b,id:2},{...b,id:3},b]}
 const rows=profitHistory(s)
 assert.equal(rows[0].projected,.0375)
 assert.equal(rows[1].projected,.036)
 assert.ok(Math.abs(rows[0].pnl+.01)<1e-9)
 assert.ok(Math.abs(rows[1].pnl-.04)<1e-9)
 assert.equal(rows[2].pnl,null)
 assert.equal(rows[3].pnl,null)
 s.ledger.a.coins=.05
 assert.equal(profitHistory(s)[0].pnl,.07)
})
const s0=()=>({credit:4.000,spent:.005,history:{},price:1.63,jobs:[],attempts:[],samples:[]})
const o={id:55,machine_id:1,host_id:2,gpu_name:'RTX 4090',rentable:true,rented:false,verification:'verified',disk_space:10,cuda_max_good:13,num_gpus:1,min_bid:.07,dph_total:.082,storage_total_cost:.005,inet_down_cost:.004,inet_up_cost:.006,duration:100000}
const rates={'RTX 4090':2.79}
for(const tier of [.1,.075,.05])test('maximum bid '+tier,()=>{
 const s=s0(),c=rank(o,'bid',rates,s,100)
 c.minimum=tier
 const j=plan(s,c,100).candidate
 assert.ok(j.roi>=tier)
 assert.ok((j.daily*s.price*(j.hours-.167)/24)/(j.planned+.0001*j.hours)-1<tier)
})
test('tier precedence and expiry',()=>{
 const h={m:10,h:[[1,1],[2,2]]}
 assert.equal(threshold(h,'h','m',20),.075)
 assert.equal(threshold(h,'x','m',20),.075)
 assert.equal(threshold(h,'x','m',90000),.1)
})
test('fixed price and hard limits',()=>{
 const s=s0(),c=rank(o,'on-demand',rates,s,100)
 assert.equal(plan(s,c,100).candidate.cost,.082)
 s.credit=.56
 assert.equal(plan(s,c,100),undefined)
 s.credit=4;s.spent=3.1;assert.equal(available(s),0)
 s.spent=0;s.attempts=Array(10);assert.equal(plan(s,c,100),undefined)
})
test('idle scans survive long zero-spend windows, active zero spend still fails closed',()=>{
 const s=s0()
 s.total=1;s.samples=[{t:0,b:s.credit,total:1,jobs:{}}]
 for(let t=1800;t<=86400;t+=60)evaluate(s,t)
 assert.deepEqual(s.samples,[])
 s.jobs=[{label:'x',work:0,charge:0,bad:0}]
 evaluate(s,86401)
 assert.throws(()=>evaluate(s,88201),/Unreliable accounting/)
})
test('two rolling loss readings',()=>{
 const s=s0(),j={label:'x',work:0,charge:0,bad:0,model:'m'}
 s.total=1;s.jobs=[j];evaluate(s,1)
 j.charge=.2;s.credit-=.2;evaluate(s,1801)
 assert.equal(j.bad,1);assert.ok(!j.drop)
 evaluate(s,1861);assert.equal(j.drop,'Loss protection')
})
test('pending earnings prevent false loss',()=>{
 const s=s0(),j={label:'x',work:0,charge:0,bad:0,model:'m',start:1,valid:5}
 s.total=1;s.jobs=[j];evaluate(s,1)
 j.charge=.2;j.work=1;s.total+=.3;s.credit-=.2;evaluate(s,1801)
 assert.equal(j.bad,0);assert.equal(s.history.m,1801)
})
test('dashboard JavaScript parses',()=>{new Function(readFileSync('page.html','utf8').split('<script>')[1].split('</script>')[0])})
test('refresh screen stays private and renders both controller versions',()=>{
 const html=readFileSync('page.html','utf8')
 assert.ok(html.includes('id="login" hidden'))
 const nodes=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>['#'+m[1],{}]))
 const show=new Function('document',html.split('<script>')[1].split('let refreshId')[0]+';return show')({querySelector:k=>nodes[k]})
 const state={...s0(),events:[],hourly:[],mode:'live',total:1}
 show(state)
 assert.match(nodes['#active'].innerHTML,/LIVE RENTALS \/ 0/);assert.ok(!html.includes('BID FORECASTS'))
 show({...state,th:1,bidLog:[{t:10,gpu:'4090',id:1,result:'Released',cost:.12,roi:.15}],jobs:[{n:1,gpu:'5090',id:2,coins:0,end:100}]})
 assert.ok(nodes['#settled'].innerHTML.includes('4090'));assert.ok(!nodes['#active'].innerHTML.includes('4090'))
 assert.ok(nodes['#active'].innerHTML.includes('5090'))
})
for(const first of [0,410,404,429,400,"lost","spent","late400","both"])test('safe create, queue and retry handling after '+first,async()=>{
 const saved=global.fetch
 let state,alarm,inv=[],calls=[],writes=0
 const storage={async get(){return structuredClone(state)},async put(k,s){state=structuredClone(s)},async setAlarm(t){alarm=t},async getAlarm(){return alarm},async deleteAlarm(){alarm=null}}
 const ctx={storage,blockConcurrencyWhile:f=>f()}
 const env={CONFIG:JSON.stringify({credit:4.000,rates,groups:[Object.keys(rates)],args:'-u wallet/worker'}),VAST_ID:'5',VAST_KEY:'mock'}
 const bot=new Pearl(ctx,env)
 const req=path=>bot.fetch(new Request('https://unit/'+path))
 const jso=x=>Response.json(x)
 global.fetch=async(url,opt)=>{
  if(url.includes('v1/instances'))return jso({success:true,total_instances:inv.length,instances:inv})
  if(url.includes('current'))return jso({credit:4.000,billing_creditonly:true,id:5})
  if(url.includes('kraken'))return jso({result:{PEARLUSD:{b:['1.63']}}})
  if(url.includes('pool/stats'))return jso({ticker:'prl',height:42,estimated_profit_day:9.32e-15})
  if(url.includes('balance'))return jso({total:0,confirmed:0,unconfirmed:0})
  if(url.includes('payouts'))return jso({paid:0})
  if(url.includes('workers'))return jso({results:[]})
  if(url.includes('bundles'))return jso({offers:JSON.parse(opt.body).type==='bid'&&!inv.length?[1,2,3].map(n=>({...o,id:54+n,machine_id:JSON.parse(opt.body).machine_id.gt+n})):[]})
  if(url.includes('asks')){
   const b=JSON.parse(opt.body);writes++;assert.ok(b.cancel_unavail)
   assert.equal(b.env,undefined);assert.equal(b.client_id,undefined)
   assert.equal(b.runtype,'args');assert.ok(Array.isArray(b.args))
   assert.equal(b.price,state.intent.candidate.bid)
   assert.ok(b.price>=state.intent.candidate.floor)
   if(first==='lost'||first==='spent')throw Error('lost reply')
   if(first==='late400'){inv=[{id:123,label:b.label,actual_status:'running',cur_state:'running',intended_status:'running'}];return new Response('',{status:400})}
   if(first==='both')return new Response('',{status:410})
   if(first===400)return Response.json({error:'invalid_args',msg:'error 400/3467: Invalid args: valid offer ID required'},{status:400})
   if(first&&writes===1)return new Response('',{status:first})
   if(first)assert.ok(url.includes('/asks/56/'))
   inv=[{id:123,label:b.label,actual_status:'exited',cur_state:'stopped',intended_status:'running'}]
   throw Error('network loss')
  }
  if(url.includes('/instances/123/')){
   if(opt.method==='DELETE'){calls.push(123);inv=[];return jso({success:true})}
   return jso({instances:inv[0]})
  }
  throw Error('unexpected path')
 }
 try{
  await req('observe');await bot.alarm();assert.equal(writes,0)
  assert.equal((await req('start')).status,200)
  await bot.alarm()
  if(first==='both'){assert.equal(writes,2);assert.equal(state.intent,null);return}
  if(first==='lost'||first==='spent'){
   assert.ok(state.intent);state.retryAfter=0;state.nextScan=Date.now()/1000+600
   state.intent.candidate.start-=130
   if(first==='spent')state.intent.credit+=.02
   for(let k=0;k<3;k++){
    state.poolAt=0
    if(state.intent)state.intent.lastEmpty=Date.now()/1000-20
    await bot.alarm()
    if(first==='spent'){assert.equal(state.mode,'stopping');assert.equal(writes,1);return}
    if(k<2)assert.ok(state.intent)
   }
   assert.equal(state.mode,'live');assert.equal(state.intent,null);assert.equal(writes,1)
   assert.equal(state.bidLog[0].result,'No rental');assert.ok(state.used[55]>Date.now()/1000)
   return
  }
  if(first===400||first==='late400'){
   assert.equal(state.intent.http400,true)
   state.nextScan=Date.now()/1000+300
   await bot.alarm()
   assert.equal(writes,1)
   if(first==='late400'){assert.equal(state.jobs[0].id,123);assert.equal(state.intent,null);return}
   assert.ok(state.intent)
   state.intent.candidate.start-=61
   await bot.alarm()
   assert.equal(state.intent,null);assert.equal(state.mode,'live')
   assert.equal(state.bidLog[0].result,'Rejected 400');assert.equal(state.bidLog[0].rejection.ref,'3467')
   assert.ok(state.used[55]>Date.now()/1000+590)
   assert.equal(writes,1);assert.equal(state.jobs.length,0)
   return
  }
  if(first===429){assert.equal(writes,1);assert.equal(state.bidLog[0].result,'Throttled');return}
  if(first)assert.equal(state.bidLog[1].result,'Unavailable')
  assert.ok(state.intent);assert.equal(writes,first?2:1)
  assert.ok(state.retryAfter>Date.now()/1000)
  await bot.alarm();assert.ok(state.intent);assert.equal(writes,first?2:1)
  state.retryAfter=Date.now()/1000-1
  await bot.alarm();assert.equal(state.jobs[0].id,123);assert.equal(writes,first?2:1)
  assert.equal(calls.length,0);state.jobs[0].paused-=31
  await bot.alarm();assert.deepEqual(calls,[123])
  inv=[{id:999,label:'unrelated'}];await bot.alarm()
  assert.equal(state.mode,'idle');assert.equal(alarm,null);assert.equal(writes,first?2:1);assert.equal(state.bidLog[0].result,'Queue expired')
 }finally{global.fetch=saved}
})

function watchdogCase(extra={},alarm=null){
 const state={...s0(),mode:'live',events:[],healthy:Date.now()/1000,checked:1,poolAt:1,...extra}
 const db={async get(){return state},async put(){},async getAlarm(){return alarm},async setAlarm(t){alarm=t},async deleteAlarm(){alarm=null}}
 const bot=new Pearl({storage:db,blockConcurrencyWhile:f=>f()},{})
 return {bot,state,watch:()=>bot.fetch(new Request('https://local/watchdog')),alarm:()=>alarm}
}
test('lost schedule and interrupted ticks preserve spend, samples, attempts and pending intent',async()=>{
 for(const [open,alarm] of [[0,null],[1,Date.now()+30000],[0,Date.now()+3600000]]){
  const x=watchdogCase({tickOpen:open,spent:2.9,attempts:[123],intent:{pending:true},samples:[{t:10}],jobs:[{bad:1,end:Date.now()/1000+100}]},alarm)
  await x.watch()
  assert.ok(x.alarm()<=Date.now()+1000)
  let calls=0
  x.bot.tick=async s=>{calls++;assert.equal(s.checked,0);assert.equal(s.poolAt,0);assert.equal(s.jobs[0].bad,1)}
  await x.bot.alarm()
  assert.equal(calls,1);assert.equal(x.state.recoveries,1);assert.equal(x.state.spent,2.9)
  assert.equal(x.state.samples.length,1);assert.equal(x.state.attempts.length,1);assert.ok(x.state.intent)
 }
})
test('manual and safety stops cannot be resurrected',async()=>{
 for(const fields of [{mode:'idle'},{mode:'stopping'},{spent:3.1},{credit:.55},{jobs:[{}],healthy:1}]){
  const x=watchdogCase({...fields,tickOpen:1})
  await x.watch()
  assert.equal(x.state.mode,fields.mode==='idle'?'idle':'stopping')
  if(x.state.mode==='idle')assert.equal(x.alarm(),null)
  assert.ok(!x.state.needsRecovery)
 }
})
test('watchdog respects retry-after, healthy schedules and observe-only mode',async()=>{
 const retryAfter=Math.ceil(Date.now()/1000)+40
 const x=watchdogCase({retryAfter});await x.watch();assert.equal(x.alarm(),retryAfter*1000)
 const next=Date.now()+5000,y=watchdogCase({},next);await y.watch();assert.equal(y.alarm(),next)
 const z=watchdogCase({mode:'observe'});await z.watch();assert.equal(z.state.mode,'observe')
})
test('market traversal replays split machine, completes and resets',()=>{
 const rows=Array.from({length:64},(_,i)=>({machine_id:1+Math.floor(i/3)}))
 const a=advance({},rows,10)
 assert.equal(a.after,21)
 assert.equal(a.count,63)
 assert.throws(()=>advance(a,rows,20))
 const b=advance(a,[{machine_id:22},{machine_id:22}],30)
 assert.equal(b.last,65)
 assert.equal(b.after,0)
 assert.equal(advance(b,[],40).cycles,2)
})
test('yield changes price and stale or invalid data cannot enable bids',()=>{
 const s=s0(),r={ticker:'prl',height:10,estimated_profit_day:9.32e-15}
 updateYield(s,r,100)
 const bid=t=>plan(s,rank(o,'bid',ratesFor(s,rates,t),s,t),t).candidate.bid
 const old=bid(101)
 updateYield(s,{...r,estimated_profit_day:8e-15},230)
 assert.ok(bid(231)<old)
 assert.deepEqual(ratesFor(s,rates,831),{})
 assert.throws(()=>updateYield(s,{...r,height:9},840))
 assert.throws(()=>updateYield(s,{...r,estimated_profit_day:1},840))
 assert.throws(()=>updateYield(s,r,3800))
})
test('market lows include storage, split bundles, remove expired prices and track changes',()=>{
 const s={sweep:{}},r={market:'bid',progress:{after:4},at:10,rows:[o,{...o,id:60,num_gpus:2,dph_total:.11}]}
 observePrices(s,r,false,rates)
 assert.equal(s.low.bid['RTX 4090'].v,.055)
 r.rows=[o];observePrices(s,r,false,rates)
 assert.equal(s.low.bid['RTX 4090'].dir,1)
 r.market='on-demand';observePrices(s,r,false,rates)
 assert.equal(s.low['on-demand']['RTX 4090'].v,.082)
 r.rows=[];r.at=911;observePrices(s,r,true,rates)
 assert.deepEqual(s.low['on-demand'],{})
 assert.equal(movement({v:.123456},.123455).dir,-1)
})
test('scan pacing reserves capacity and honours a long reset',()=>{
 const q=remaining=>({limit:30,remaining,reset:2})
 assert.equal(pace([q(29),q(28)]),4)
 assert.equal(pace([{},q(29)]),7)
 assert.equal(pace([q(10),q(28)]),10)
 assert.ok(pace([q(5),q(28)])>=30)
 assert.ok(pace([{...q(2),reset:90},q(29)])>=90)
})
test('only one recovery per outage and only for its own feed',()=>{
 const s={events:[]}
 signalEvent(s,'Kryptex',true)
 signalEvent(s,'Kryptex',true)
 signalEvent(s,'Kraken',false)
 assert.equal(s.events.length,1)
 signalEvent(s,'Kryptex',false)
 signalEvent(s,'Kryptex',false)
 assert.deepEqual(s.events.map(x=>x.text),['Kryptex recovered','Kryptex delayed'])
})
test('parallel ranges cover every boundary and wait for the slowest range',()=>{
 const s={sweep:{},quotas:Array(2).fill({limit:30,remaining:28,reset:3})}
 const p=pages(s,'bid'),a=s.sweep.bid
 assert.equal(p.length,3)
 for(const id of [1,69000,69001,151000,151001,900000])assert.equal(p.filter(x=>id>x.prev.after&&id<=x.to).length,1)
 for(const x of p)commitPage(a,{...x,progress:x.i===1?{after:92000,count:63}:{last:10,completed:1}})
 assert.equal(a.count,83)
 assert.equal(pages(s,'bid').length,1)
 assert.equal(pages(s,'bid')[0].prev.after,92000)
 commitPage(a,{i:1,progress:{last:70,completed:1}})
 assert.equal(a.last,90)
 assert.equal(pages(s,'bid').length,3)
 s.scanFailures=1
 assert.equal(pages(s,'bid').length,1)
 s.scanFailures=0;s.quotas=[{},{}]
 assert.equal(pages(s,'bid').length,1)
})
test('finishing a range preserves cheaper quotes in other ranges',()=>{
 const s={sweep:{}},r={market:'bid',progress:{after:0},from:0,to:69000,at:10,rows:[o]}
 observePrices(s,r,false,rates)
 observePrices(s,{...r,from:69000,to:151000,rows:[]},false,rates)
 assert.ok(s.low.bid['RTX 4090'])
})
test('competitive rebid needs actual shares and uses the whole machine',()=>{
 for(const n of [1,4]){
  const s={...s0(),yieldAt:95,poolAt:98}
  const c=rank({...o,num_gpus:n,dph_total:.08*n,min_bid:.07*n},'bid',rates,s,100)
  const j={...plan(s,c,100).candidate,paused:100,end:999,valid:3}
  s.jobs=[j]
  const a=rebid(s,j,0,101)
  assert.ok(a.bid>j.bid&&a.roi>=.05&&a.roi<.051)
  assert.equal(a.minimum,.05)
  assert.equal(rebid(s,j,a.bid+.0001,101),undefined)
  for(const change of [{valid:0},{paused:0},{bad:1},{drop:'Loss protection'},{market:'on-demand'}])
   assert.equal(rebid(s,{...j,...change},0,101),undefined)
  assert.equal(rebid(s,j,0,130),undefined)
  assert.equal(rebid({...s,poolAt:1},j,0,101),undefined)
  assert.equal(rebid({...s,credit:.55+j.planned},j,0,101),undefined)
  assert.equal(rebid({...s,spent:3.10-j.planned},j,0,101),undefined)
  s.jobs.push({planned:available(s)-j.planned})
  assert.equal(rebid(s,j,0,101),undefined)
 }
})
test('unconfirmed create recovery requires clean inventory, budget and fresh feeds',()=>{
 for(const field of [{mode:'idle'},{mode:'stopping'},{mode:'observe'},{other:true},{jobs:[{bad:2}]},{spent:3.10},{credit:.55},{checked:0},{poolAt:0},{yieldAt:1},{yieldTH:0},{credit:3.5}]){
  const s={...s0(),mode:'live',intent:{candidate:{start:1},empty:2,credit:4.000},poolAt:900,checked:900,yieldAt:899,yieldTH:.009,...field}
  reconcileMissing(s,900)
  assert.ok(s.intent)
 }
})
test('unexpected failure keeps spend and schedules verified recovery without a start command',async()=>{
 const x=watchdogCase({spent:2.9,attempts:[1],samples:[{t:20}]})
 x.bot.tick=async()=>{throw Error('unexpected timeout')}
 await x.bot.alarm()
 assert.ok(x.state.retryAfter>Date.now()/1000)
 x.state.retryAfter=0
 x.bot.tick=async(s,env,t)=>{assert.equal(s.checked,0);assert.equal(s.poolAt,0);s.checked=t;s.poolAt=t}
 await x.bot.alarm()
 assert.equal(x.state.mode,'live');assert.equal(x.state.spent,2.9);assert.equal(x.state.samples.length,1)
 assert.equal(x.state.failures,0);assert.match(x.state.events[0].text,/Recovered after error/)
})
const uiSource=readFileSync('page.html','utf8').split('<script>')[1].split('</script>')[0]
new Function(uiSource)
const ui=new Function(uiSource.slice(uiSource.indexOf('function poolDelayed'),uiSource.indexOf('function show(s)'))+';return {totals,poolDelayed,money,percent}')()
test('mining totals use lifetime spend and exclude forecasts',()=>{
 const v=ui.totals({total:0.05,price:2.16,lifetimeSpend:0.1,spent:.03,bidLog:[{projected:.468}]})
 assert.equal(ui.money(v.value),'$0.108000')
 assert.equal(ui.money(v.net,true),'+$0.008000')
 assert.equal(ui.percent(v.roi),'+8.00%')
 assert.ok(!Number.isFinite(ui.totals({total:1,price:1,lifetimeSpend:0}).roi))
 assert.ok(!Number.isFinite(ui.totals({lifetimeSpend:.1}).net))
})
test('idle Kryptex polling has grace and active rentals retain 30s timeout',()=>{
 const s={jobs:[],poolAt:100}
 assert.equal(ui.poolDelayed(s,165),false)
 assert.equal(ui.poolDelayed(s,191),true)
 s.jobs.push({})
 assert.equal(ui.poolDelayed(s,130),false)
 assert.equal(ui.poolDelayed(s,131),true)
})
test('Vast rejection details are safe and retain useful categories',()=>{
 assert.deepEqual(rejection({error:'invalid_price',msg:'minimum bid now 0.9 secret'}),{code:'invalid_price',reason:'Bid below floor',ref:null})
 assert.equal(rejection({error:'no_ssh_key_for_vm'}).reason,'VM requires SSH key')
 assert.equal(rejection({error:'invalid_args',msg:'env needs a string'}).reason,'Invalid environment')
 assert.ok(!JSON.stringify(rejection({error:'private',msg:'unexpected private values'})).includes('private'))
 assert.equal(rejection(null).reason,'Unspecified rejection')
})
test('do not bid on VM-only or invalid offers',()=>{
 for(const patch of [{vm_only:true},{id:0},{id:-1}])assert.equal(rank({...o,...patch},'bid',rates,s0(),100),undefined)
})
test('a departing rental does not donate its rewards to the losing survivor',()=>{
 const s={...s0(),total:0,price:1}
 const job=label=>({label,model:label,start:1,valid:1,coins:0,work:0,charge:0,bad:0})
 const a=job('a'),b=job('b')
 s.jobs=[a,b];evaluate(s,1)
 a.coins=1;b.coins=.01;s.total=1.01;s.credit-=.2
 a.work=b.work=10;a.charge=b.charge=.1
 evaluate(s,1801)
 assert.equal(a.bad,0);assert.equal(b.bad,1)
 s.jobs=[b];evaluate(s,1861)
 assert.equal(b.drop,'Loss protection')
})
for(const solo of [false,true])for(const reason of ['Loss protection','Revenue below safety margin','No recent shares','Price exceeded']){
 test((solo?'last rental':'one of two')+' releases and scans both markets after '+reason,async()=>{
  const t=Date.now()/1000,saved=global.fetch
  const make=id=>({id,machine:id,label:'Pearl-watch-'+String(id).padStart(12,'0'),model:'m'+id,start:t-120,end:t+3600,charge:.01,work:0,bad:0,cost:.08,planned:1,hours:12,daily:3,gpu:'RTX 4090',n:1})
  const a=make(11),b=make(12)
  if(reason==='Loss protection')a.bad=2
  else a.drop=reason
  const x=watchdogCase({jobs:solo?[a]:[a,b],ledger:{[a.label]:{coins:0},[b.label]:{coins:.1}},blocked:{},used:{},counts:{},waiting:{},total:.1,scans:0,hourly:[],samples:[{t:t-10,jobs:{}}]})
  x.bot.env={CONFIG:JSON.stringify({args:'-u wallet/worker',rates}),VAST_ID:'5',VAST_KEY:'mock'}
  const inv=x.state.jobs.map(j=>({id:j.id,label:j.label,actual_status:'running',cur_state:'running'}))
  const deleted=[],markets=[]
  global.fetch=async(url,opt)=>{
   const json=x=>Response.json(x)
   if(url.includes('v1/instances'))return json({success:true,total_instances:inv.length,instances:inv})
   if(url.includes('instances/11/')){
    if(opt.method==='DELETE'){deleted.push(inv.shift().id);return json({success:true})}
    return json({instances:inv[0]})
   }
   if(url.includes('current'))return json({credit:3.999,billing_creditonly:true,id:5})
   if(url.includes('kraken'))return json({result:{PEARLUSD:{b:['1.63']}}})
   if(url.includes('pool/stats'))return json({ticker:'prl',height:42,estimated_profit_day:9.32e-15})
   if(url.includes('balance'))return json({total:.1,confirmed:.1,unconfirmed:0})
   if(url.includes('payouts'))return json({paid:0})
   if(url.includes('workers'))return json({results:[]})
   if(url.includes('bundles')){markets.push(JSON.parse(opt.body).type);return json({offers:[]})}
   throw Error('unexpected request')
  }
  try{
   await x.watch();assert.equal(x.state.mode,'live')
   await x.bot.alarm();assert.deepEqual(deleted,[11]);assert.deepEqual(markets,[])
   await x.bot.alarm();assert.equal(x.state.error,null)
   assert.equal(x.state.mode,'live');assert.deepEqual(x.state.jobs.map(j=>j.id),solo?[]:[12])
   assert.deepEqual(markets.sort(),['bid','on-demand'])
   assert.equal(x.state.samples.length,solo?0:1);assert.ok(x.state.blocked[11]>t)
   assert.ok(x.state.spent>=.005);assert.ok(x.alarm())
  }finally{global.fetch=saved}
 })
}
test('Vast selection compares net per hour after maximum bid and honours exclusions',()=>{
 const state={price:1,credit:3.7,spent:0,jobs:[],attempts:[],blocked:{3:200},used:{4:200}}
 const a={machine:1,offer:1,market:'bid',cost:.02,bid:.02,hours:14,daily:2,traffic:0,minimum:.10,roi:3}
 const b={...a,machine:2,offer:2,market:'on-demand',cost:.13,daily:4,hours:8,roi:.26}
 assert.deepEqual(byNetHourly(state,[a,b,{...b,machine:3},{...b,offer:4},{...b,roi:.02},{...b,slow:true}],100),[b,a])
 assert.deepEqual(byNetHourly({...state,credit:.55},[a,b],100),[])
 assert.deepEqual(byNetHourly({...state,spent:3.10},[a,b],100),[])
})
test('Only the Vast watchdog runs on schedule',async()=>{
 const worker=await import('data:text/javascript;base64,'+Buffer.from(src+'\nexport {archivedRoutes}').toString('base64'))
 const calls=[]
 assert.equal(worker.default.scheduled,undefined)
 assert.equal((await worker.default.fetch()).status,410)
 await worker.archivedRoutes.scheduled({}, {BOT:{idFromName:x=>x,get:()=>({fetch:url=>calls.push(url)})}})
 assert.deepEqual(calls,['https://local/watchdog'])
 assert.doesNotMatch(src+readFileSync('page.html','utf8'),/clore/i)
})

const added=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'))
test('priority needs search quota, backs off on failures',()=>{
 const t=100,s={quotas:[{limit:30,remaining:19,reset:12},{limit:30,remaining:20,reset:10}]}
 assert.ok(added.priorityReady(s,t))
 assert.ok(!added.priorityReady({...s,priorityAfter:101},t))
 assert.ok(!added.priorityReady({...s,scanFailures:1},t))
 s.quotas[0].remaining=10
 assert.ok(!added.priorityReady(s,t))
})
test('fast clearance only for explicit unavailability with two clean snapshots',()=>{
 const s={mode:'live',jobs:[],credit:3,intent:{candidate:{start:0},http400:true,credit:3,rejection:{reason:'Offer unavailable'}}}
 assert.equal(added.fastClear(s,[],5),false)
 assert.equal(added.fastClear(s,[],7),false)
 assert.equal(added.fastClear(s,[{}],10),false)
 assert.equal(added.fastClear({...s,credit:2},[],10),false)
 assert.equal(added.fastClear(s,[],10),false)
 assert.equal(added.fastClear(s,[],14),true)
 s.intent.rejection.reason='Invalid arguments'
 assert.equal(added.fastClear(s,[],11),false)
})
test('profitable miner grace requires fresh evidence, affordable storage and margin',()=>{
 const j={storage:.01,valid:1,market:'bid',end:800,coins:.02,charge:.01,daily:4,hours:10,planned:1,minimum:.1}
 const s={credit:3,spent:0,price:1,poolAt:95,yieldAt:90,jobs:[j]}
 assert.equal(added.queueLimit(j,s,100),90)
 for(const d of [{storage:1},{valid:0},{bad:1},{coins:0},{daily:2},{drop:'Loss protection'}])assert.equal(added.queueLimit({...j,...d},s,100),30)
 assert.equal(added.queueLimit(j,{...s,credit:1.55},100),30)
 assert.equal(added.queueLimit(j,s,160),30)
})
test('host failures lower rank without cooldown, productive runs recover, late credits remain visible',()=>{
 const s={ledger:{a:{id:1,coins:.02}},bidLog:[{id:1}],jobs:[],blocked:{},used:{}},j={host:'h',machine:3,label:'a',drop:'Queue expired'}
 added.trackExit(s,j,100)
 assert.equal(s.blocked[3],undefined)
 added.trackExit(s,j,800)
 assert.equal(s.blocked[3],undefined)
 assert.ok(added.quality(s,j,801)<1)
 added.trackExit(s,{...j,shared:true,minedSec:600},2001)
 assert.ok(added.quality(s,j,2002)>1)
 assert.equal(profitHistory(s)[0].result,'Mined then interrupted')
})
test('archive survives restart, retains 1000 newest bids and joins delayed reward',async()=>{
 const map=new Map(),db={put:async(k,v)=>typeof k==='string'?map.set(k,v):Object.entries(k).forEach(([a,b])=>map.set(a,b)),get:async k=>map.get(k),list:async()=>new Map([...map].filter(([k])=>k.startsWith('bid:')))}
 const bot=new Pearl({storage:db},{}),s={bidLog:[],jobs:[],ledger:{test:{id:6,coins:1}}}
 for(let i=1;i<=1005;i++){s.bidLog.unshift({t:i,id:i});await bot.save(s)}
 const r=await (await new Pearl({storage:db},{}).fetch(new Request('https://local/bids'))).json()
 assert.equal(r.length,1000);assert.equal(r[0].id,1005);assert.equal(r.at(-1).coins,1)
})
test('net per hour includes idle time and pending rewards',()=>{
 const p=added.metrics({total:2,price:1.5,credit:2,monitor:{total:1,credit:3,sec:7200}},100)
 assert.equal(p.netHour,.25)
})

test('phone and private dashboards distinguish retention and operating net',()=>{
 const html=readFileSync('page.html','utf8')
 const panel=new Function('document',html.split('<script>')[1].split('let refreshId')[0]+';return performancePanel')({querySelector:()=>({})})
 const performance={hours:1,bids:4,rented:2,mined:1,held:1,history:20,netHour:.002,start:1}
 const privatePanel=panel({performance})
 assert.match(privatePanel,/50.0%/);assert.match(privatePanel,/0.002000/);assert.match(privatePanel,/href="\/bids"/)
 assert.doesNotMatch(panel({publicView:true,performance}),/0.002000|href="\/bids"/)
})

test('idle entry and actual maximum bids change at exactly 15 and 30 minutes',()=>{
 const s={...s0(),mode:'live',idleSince:100,events:[]}
 let last=0
 for(const [idle,floor] of [[899,.1],[900,.075],[1799,.075],[1800,.05],[7200,.05]]){
  const t=100+idle
  added.updateIdle(s,t)
  const c=rank(o,'bid',rates,s,t)
  assert.equal(c.minimum,floor)
  assert.equal(rank(o,'on-demand',rates,s,t).minimum,floor)
  const j=plan(s,c,t).candidate
  assert.ok(j.bid>=last&&j.roi>=floor&&j.planned<=available(s))
  last=j.bid
  s.history[c.model]=t
  assert.equal(rank(o,'bid',rates,s,t).minimum,Math.min(floor,.075))
  delete s.history[c.model]
 }
 s.credit=.55
 assert.equal(rank(o,'bid',rates,s,7300),undefined)
})
test('brief mining, failed bids and queues preserve idle time',()=>{
 const s={...s0(),mode:'live',events:[],ledger:{a:{end:100,shared:true,continuous:true},b:{end:1800,shared:false}},jobs:[{state:'stopped',paused:1850}],poolAt:1900}
 added.updateIdle(s,1900)
 assert.equal(s.roiPolicy.new,5)
 const copy=structuredClone(s)
 added.updateIdle(copy,1910)
 assert.equal(copy.roiPolicy.idle,1810)
 copy.jobs=[{state:'running',online:true,valid:1}]
 added.updateIdle(copy,1911)
 assert.equal(copy.roiPolicy.new,5)
 copy.jobs=[]
 added.updateIdle(copy,1915)
 assert.equal(copy.roiPolicy.idle,1815)
 added.updateIdle(copy,2815)
 assert.equal(copy.roiPolicy.new,5)
})
test('a marginal fixed price offer becomes eligible only at the idle floor',()=>{
 const s={...s0(),mode:'live',idleSince:100}
 const c=rank(o,'on-demand',rates,s,100)
 const floorOffer={...o,dph_total:(c.daily*s.price*(c.hours-.167)/24/1.051-2*c.traffic)/c.hours}
 for(const t of [100,1000,1899,1900]){
  const x=rank(floorOffer,'on-demand',rates,s,t)
  assert.equal(!!plan(s,x,t),t===1900)
 }
})

const streakState=()=>({...s0(),mode:'live',events:[],idleSince:100,monitor:{held:0,start:100},jobs:[{start:1900,state:'running',online:true,valid:1}]})
function observeRun(s,t){s.poolAt=t;added.updateIdle(s,t)}
test('five minute reset requires continuous observations and share progress, persists across ticks',()=>{
 let s=streakState()
 for(let i=0;i<300;i+=15){observeRun(s,2000+i);s.jobs[0].valid++;s=structuredClone(s)}
 observeRun(s,2299)
 assert.equal(s.roiPolicy.new,5);assert.equal(s.roiPolicy.continuous,299)
 observeRun(s,2300)
 assert.equal(s.roiPolicy.new,10);assert.equal(s.roiPolicy.stable,true)
 observeRun(s,2315);assert.equal(s.monitor.held,1)
 s.jobs=[];observeRun(s,2320);assert.equal(s.roiPolicy.idle,0)
 observeRun(s,3220);assert.equal(s.roiPolicy.new,7.5)
})
for(const reason of ['paused','stale','offline','different rental','gap'])test('short runs cannot be combined after '+reason,()=>{
 const s=streakState()
 for(let t=2000;t<=2200;t+=10){s.jobs[0].valid++;observeRun(s,t)}
 const j=s.jobs[0]
 if(reason==='paused')j.paused=2210
 if(reason==='offline')j.online=false
 if(reason==='stale')s.poolAt=2100
 if(reason==='different rental')s.jobs=streakState().jobs
 if(reason!=='gap')added.updateIdle(s,2210)
 j.online=true;delete j.paused
 const resume=reason==="gap"?2250:2220
 for(let t=resume;t<=2390;t+=10){s.jobs[0].valid++;observeRun(s,t)}
 assert.equal(s.roiPolicy.new,5);assert.equal(s.roiPolicy.continuous,reason==="different rental"?180:2390-resume)
})
test('one historical share cannot reset the timer',()=>{
 const s=streakState()
 for(let t=2000;t<=2320;t+=10)observeRun(s,t)
 assert.equal(s.roiPolicy.new,5)
 assert.equal(s.monitor.held,0)
})

test('accepted share estimates are display-only, split by worker and replaced by pool credits',()=>{
 const s={jobs:[{label:'a',start:90,charge:.001},{label:'b',start:90}],ledger:{a:{coins:0},b:{coins:0}},waiting:{},counts:{},total:0}
 const p={total:0,confirmed:0,pending:0,paid:0,workers:[{worker:'a',valid:1,invalid:4},{worker:'b',valid:2}]}
 updateYield(s,{height:1,ticker:'prl',estimated_profit_day:9.305e-15,difficulty:{default:2097152,hashes_per_diff:4294967296,vardiff:false},fee_type:'PPS+',fee:.03},100)
 added.applyPool(s,p,100)
 added.applyPool(s,p,110)
 const a=added.liveRental(s,s.jobs[0],110),b=added.liveRental(s,s.jobs[1],110)
 assert.ok(a.estimatedCoins>.00094&&a.estimatedCoins<.00095)
 assert.equal(b.estimatedCoins,2*a.estimatedCoins)
 assert.equal(s.total,0);assert.equal(s.jobs[0].coins,0)
 const calc=new Function(uiSource.slice(uiSource.indexOf('function liveValues'),uiSource.indexOf('function show(s)'))+';return liveValues')()
 assert.ok(calc(a,1.59,true).net>0)
 assert.equal(calc(a,1.59,true).base,-.001)
 assert.ok(Number.isNaN(calc(a,1.59,false).net))
 assert.equal(added.liveRental(s,s.jobs[0],141).estimatedCoins,null)
 added.applyPool(s,{...p,total:.0027,pending:.0027},150)
 const paid=added.liveRental(s,s.jobs[0],150)
 assert.equal(paid.waitingShares,0);assert.equal(paid.estimatedCoins,0)
 assert.ok(Math.abs(calc(paid,1.59,true).net-(.0009*1.59-.001))<1e-12)
})

test('rental verdict shows a single signed result and ROI or suppresses stale figures',()=>{
 const verdict=new Function('document',uiSource.split('function show(s)')[0]+';return rentalVerdict')({querySelector:()=>null})
 const j={coins:0,charge:.003119},v={net:-.000124,value:.002995,waiting:2,extra:.002995,credited:0}
 const loss=verdict(j,v)
 assert.match(loss,/ESTIMATED LOSS.*-\$0.000124/)
 assert.match(loss,/ROI -3.98%/)
 assert.match(loss,/2 due/)
 assert.match(verdict(j,{...v,net:.001}),/ESTIMATED PROFIT/)
 assert.match(verdict(j,{...v,net:0}),/BREAK-EVEN/)
 assert.match(verdict(j,{...v,net:NaN}),/UNAVAILABLE/)
})
test('guard reports first assessment and consecutive loss count separately from P&L',()=>{
 const guard=new Function('document',uiSource.split('function show(s)')[0]+';return guardLine')({querySelector:()=>null})
 assert.match(guard({start:100},612,true),/1m 28s/)
 assert.match(guard({start:100,bad:1},1901,true),/1 of 2/)
 assert.match(guard({start:100,bad:2},1962,true),/Release triggered/)
 assert.match(guard({start:100},1901,false),/Waiting for fresh/)
})

test('early loss floors, one-time review, and stale estimates',()=>{
 const check=(age,value,patch={},data={})=>{
  const s={mode:'live',poolAt:age,checked:age,price:1,events:[],waiting:{},...data}
  const j={label:'a',charge:1,coins:value,start:0,...patch}
  added.earlyLoss(s,j,age)
  return j.drop
 }
 for(const [age,value,stop] of [[599,0,false],[600,.7,false],[600,.699,true],[899,.8,false],[900,.85,false],[900,.849,true],[1799,.6,true],[1800,0,false]])
  assert.equal(!!check(age,value),stop)
 const target={reviewOnce:true,id:101,gpu:'RTX 3070'}
 assert.equal(check(710,.99,target),'Loss protection')
 assert.equal(check(710,1,target),undefined)
 assert.equal(check(710,.99,{...target,reviewed:true}),undefined)
 assert.equal(check(710,.1,{},{poolAt:0}),undefined)
 assert.equal(check(710,.1,{valid:1},{waiting:{a:1}}),undefined)
 assert.equal(check(710,.1,{valid:1},{waiting:{a:1},yieldAt:700,shareRate:.7}),undefined)
 assert.equal(check(710,.1,{valid:1},{waiting:{a:1},yieldAt:700,shareRate:.3}),'Loss protection')
})
test('partial wallet credits retire only funded work, including released workers',()=>{
 const s={jobs:[],ledger:{a:{coins:0},b:{coins:0}},counts:{},waiting:{},total:0,shareRate:.001,yieldAt:1}
 const tick=(t,a,b,total)=>added.applyPool(s,{workers:[{worker:'a',valid:a},{worker:'b',valid:b}],total},t)
 tick(1,4,0,0);tick(2,4,3,.002)
 assert.equal(s.ledger.a.coins,.002);assert.equal(s.ledger.b.coins,0)
 assert.deepEqual(s.waiting,{a:2,b:3})
 tick(3,0,3,.002);tick(4,4,3,.004)
 assert.deepEqual(s.waiting,{b:3})
 tick(5,4,3,.007)
 assert.deepEqual(s.waiting,{})
 assert.ok(Math.abs(s.ledger.a.coins+s.ledger.b.coins-.007)<1e-12)
})
test('3070 history learns from billed work independent of pool payment and without compounding',()=>{
 const s={shareRate:.0009417,counts:{a:4},ledger:{a:{id:101,charge:.0062,end:736,coins:.0005}},
 bidLog:[{id:101,t:0,host:'host:42',gpu:'1x RTX 3070',cost:.031}]}
 const run=()=>added.learn(s,{'RTX 3070':.66},800)
 const a=run(),f=h=>added.adjustment(a,'RTX 3070',h)
 const pair=a.hosts['RTX 3070@host:42']
 assert.equal(pair.factor,4/pair.expected)
 assert.equal(f('host:42'),pair.factor)
 assert.ok(f('host:42')<f('host:other')&&f('host:other')<1)
 assert.equal(added.adjustment(a,'RTX 4090','host:42'),1)
 s.ledger.a.coins=.0038;assert.deepEqual(run(),a)
 s.counts.a=9;assert.equal(added.adjustment(run(),'RTX 3070','host:42'),1)
 assert.deepEqual(added.learn(s,{'RTX 3070':.66},700000).models,{})
})
test('host adjustment lowers maximum bid and fixed offer ROI with identical floors',()=>{
 const o={id:1,gpu_name:'RTX 4090',num_gpus:1,verification:'verified',rented:false,rentable:true,cuda_max_good:13,disk_space:10,dph_total:.05,min_bid:.04,storage_total_cost:.001,inet_down_cost:0,inet_up_cost:0,duration:200000}
 const s={jobs:[],attempts:[],credit:3.7,spent:0,price:1.6,history:{}}
 const r=(factor,m='bid')=>rank(o,m,{'RTX 4090':2.8},s,10,factor)
 assert.ok(plan(s,r(.8),10).candidate.bid<plan(s,r(1),10).candidate.bid)
 assert.equal(r(.8).minimum,.1)
 assert.ok(r(.8,'on-demand').roi<r(1,'on-demand').roi)
})
test('cached 3070 pair gets full shortfall without stacking the GPU discount',()=>{
 const a={models:{'RTX 3070':{factor:.987831}},hosts:{'RTX 3070@host:42':{expected:5.0,shares:4,factor:.96755}}}
 const factor=added.adjustment(a,'RTX 3070','host:42')
 assert.equal(((1-factor)*100).toFixed(2),'20.00')
 assert.equal(added.adjustment(a,'RTX 3070','host:1'),.987831)
})
test('fast page starts immediately and serialises submission even with slower requests',async()=>{
 let finish
 const slow=new Promise(resolve=>{finish=resolve}),seen=[]
 const results=await added.streamPages([slow,Promise.resolve('fast')],async x=>{
  seen.push(x)
  if(x==='fast'){finish('slow');await Promise.resolve();seen.push('submitted')}
 })
 assert.deepEqual(seen,['fast','submitted','slow'])
 assert.equal(results[0].value,'slow')
})
test('failed search blocks subsequent submissions and preserves rate limit response',async()=>{
 const r=await added.streamPages([Promise.reject({code:429}),Promise.resolve('late')],()=>assert.fail())
 assert.equal(r[0].reason.code,429)
})
test('small GPU contributes towards common payout, with ROI and spend checks',()=>{
 const s={...s0(),pooled:true,confirmed:0}
 const cheap={...o,gpu_name:'RTX 3060',min_bid:.01,dph_total:.012,storage_total_cost:.002,duration:190000}
 const small={'RTX 3060':.41}
 const c=rank(cheap,'bid',small,s,100)
 assert.equal(c.hours,48)
 assert.ok(plan(s,c,100).candidate.roi>=.10)
 assert.equal(rank(cheap,'bid',small,{...s,credit:.55},100),undefined)
 assert.equal(rank(cheap,'bid',small,{...s,spent:3.10},100),undefined)
 s.confirmed=.6
 assert.ok(rank(cheap,'bid',small,s,100).hours<48)
 s.jobs=[{daily:2,online:true}]
 assert.ok(rank(cheap,'bid',small,s,100).hours<10)
})
test('priority search follows fresh near-cap offers across models',()=>{
 const s={caps:{A:.1,B:.1,C:.1},low:{bid:{A:{v:.11,at:999},B:{v:.09,at:1},C:{v:.13,at:999}}}}
 assert.deepEqual(added.priorityModels(s,1000),['A','RTX 4090','RTX 5090'])
})
test('unavailable machines remain eligible, reliable machines win ties',()=>{
 const s={...s0(),used:{},blocked:{},bidLog:[{machine:1,t:95,result:'Unavailable'}]}
 const a=rank(o,'bid',rates,s,100),b={...a,machine:2,offer:56}
 assert.deepEqual(byNetHourly(s,[a,b],100),[b,a])
 assert.deepEqual(byNetHourly(s,[a],100),[a])
})
test('priority groups never exceed spare quota slots and isolate expensive cards',()=>{
 const models=['RTX 3070','RTX 4090','RTX 5090']
 for(let slots=1;slots<=5;slots++){
  const calls=[0,1].map(c=>added.priorityGroups(models,slots,c))
  assert.ok(calls.every(groups=>groups.length<=slots))
  assert.deepEqual(new Set(calls.flat(2)),new Set(models))
  assert.ok(calls.flat().every(group=>!group.includes('RTX 3070')||group.length===1))
 }
})
test('shorter rental fits host duration and wallet without relaxing ROI or fees',()=>{
 const s={...s0(),pooled:true,credit:1}
 const c=rank({...o,duration:4*3600},'bid',rates,s,100)
 assert.equal(c.hours,4)
 const p=plan(s,c,100).candidate
 assert.ok(p.planned<=available(s)&&p.roi>=.10)
 assert.equal(rank({...o,duration:7199},'bid',rates,s,100),undefined)
 assert.equal(plan({...s,credit:.65},c,100),undefined)
})
test('catalogue reports exclude priority repeats, split page tails and rated cards',()=>{
 const s={sweep:{bid:{lanes:[{after:2}]}}}
 const row={...o,gpu_name:'new',machine_id:2,num_gpus:2}
 const r={market:'bid',rows:[o,row,{...row,machine_id:3}],at:100,progress:{after:2}}
 added.inventoryCoverage(s,{...r,quick:true},rates)
 assert.equal(s.coverageDraft,undefined)
 added.inventoryCoverage(s,r,rates)
 assert.equal(s.coverageReport,undefined)
 s.sweep.bid.last=3;s.sweep.bid.lanes=[{},{},{}]
 added.inventoryCoverage(s,{...r,rows:[{...row,machine_id:3}],progress:{after:0}},rates)
 const report=s.coverageReport.bid
 assert.equal(report.rows,3);assert.equal(report.unknown,2)
 assert.equal(report.models.new.hourly,.041)
})
test('expanded benchmarks use current yield, exact models and conservative memory variants',()=>{
 const base={'RTX 4090':2.79,'RTX 2070':.05,'RTX 2080':0}
 const merged=added.expandModels(base)
 const r=ratesFor({yieldTH:.009,yieldAt:100},merged,101)
 assert.ok(Math.abs(r['A100 PCIE']-153.8*.009)<1e-8)
 assert.ok(Math.abs(r['RTX PRO 5000']-234.1*.009)<1e-8)
 assert.ok(r['RTX 2070']<.05)
 for(const g of ['RTX 2080','RTX 2060 laptop','RTX 3060 laptop','H100 NVL','H100'])assert.equal(r[g],undefined)
 assert.deepEqual(ratesFor({yieldTH:.009,yieldAt:100},merged,701),{})
 assert.equal(Object.keys(base).length,3)
})
test('expansion refuses unprofitable PRO 5000 while admitting lower cost with same ROI floor',()=>{
 const rates=ratesFor({yieldTH:.009332,yieldAt:100},added.expandModels({}),100)
 const s={...s0(),pooled:true,mode:'live',idleSince:-3000,price:1.5904}
 const offer={...o,gpu_name:'RTX PRO 5000',dph_total:.13622,min_bid:.13}
 const bad=rank(offer,'bid',rates,s,100)
 assert.equal(bad.minimum,.05);assert.ok(bad.roi<0);assert.equal(plan(s,bad,100),undefined)
 const good=rank({...offer,dph_total:.09,min_bid:.085},'bid',rates,s,100)
 const j=plan(s,good,100).candidate
 assert.ok(j.roi>=.05&&j.planned<=available(s))
})
test('NVL and Ada profiles never apply to unverified variants',()=>{
 const r=ratesFor({yieldTH:.009,yieldAt:100},added.expandModels({}),101)
 assert.ok(Math.abs(r['H200 NVL']-586*.009)<1e-8)
 assert.ok(Math.abs(r['RTX 6000Ada']-225.5*.009)<1e-8)
 assert.ok(Math.abs(r.H200-631*.009)<1e-8)
 assert.ok(Math.abs(r['H100 SXM']-552.9*.009)<1e-8)
 assert.equal(r['H200 SXM'],undefined)
 assert.equal(r['RTX 6000D'],undefined)
})
test('only a recent margin exit on the same pair reduces an idle bid',()=>{
 const s={...s0(),mode:'live',idleSince:-2000,ledger:{x:{exit:'Revenue below safety margin',gpu:'RTX 4090',host:'host:2',end:80}},yieldTH:.009,checked:90,yieldAt:90}
 const c=rank(o,'bid',rates,s,90)
 assert.equal(added.retentionRisk(s,90)(c),0)
 s.price*=.994;s.checked=100
 const risk=added.retentionRisk(s,100),downside=risk(c)
 assert.ok(Math.abs(downside-.006)<1e-8)
 for(const change of [{market:'on-demand'},{minimum:.075},{host:'host:3'},{gpu:'RTX 5090'}])assert.equal(risk({...c,...change}),0)
 const max=plan(s,c,100).candidate
 const adjusted=plan(s,{...c,downside},100).candidate
 assert.ok(adjusted.bid<max.bid&&adjusted.roi>=.05&&adjusted.bid>=c.bid)
 assert.ok((1+adjusted.roi)*.994>=1.05)
 const close={...c,bid:max.bid,cost:max.cost,downside}
 assert.equal(plan(s,close,100).candidate.bid,max.bid)
 s.checked=500;s.price*=.98
 assert.equal(added.retentionRisk(s,500)(c),0)
})
test('one extra sweep is allowed between healthy fleet checks only with quota headroom',()=>{
 const s={mode:'live',jobs:[{end:200}],checked:100,healthy:100,poolAt:100,lastScan:100,scanDelay:6,quotas:[1,2].map(()=>({limit:30,remaining:21,reset:8}))}
 assert.ok(added.extraSearch(s,100))
 for(const change of [{mode:'observe'},{intent:{}},{jobs:[{paused:90,end:200}]},{scanDelay:7},{nextScan:110},{quotas:[]},{jobs:[]}])assert.ok(!added.extraSearch({...s,...change},100))
 assert.ok(!added.midScan(s,106))
 s.midCheck=112
 assert.ok(added.midScan(s,106))
 for(const change of [{poolAt:80},{healthy:90},{intent:{}},{jobs:[{drop:'Loss protection',end:200}]},{checked:95},{failures:1}])assert.ok(!added.midScan({...s,...change},106))
 assert.ok(!added.midScan(s,112))
})
test('capacity counts debited elapsed hours once and protects traffic, future costs and pending contracts',async()=>{
 const {capacity,outstanding}=await import('./engine.mjs')
 const j={start:100,cost:.1,planned:1.02,charge:.35}
 assert.equal(outstanding(j,100),1.02)
 assert.equal(outstanding(j,3700),.92)
 assert.ok(Math.abs(outstanding(j,18100)-.67)<1e-10)
 assert.equal(outstanding({...j,charge:0},18100),1.02)
 const state={...s0(),jobs:[j],intent:{candidate:{planned:.3}}}
 assert.ok(Math.abs(capacity(state,3700).held-1.22)<1e-9)
 assert.equal(plan(state,{},3700),undefined)
})
test('a mature rental keeps its cutoff when there is room for another profitable machine',async()=>{
 const {outstanding}=await import('./engine.mjs')
 const t=36000
 const j={id:1,machine:9,online:true,daily:3,start:0,end:43200,hours:12,minimum:.1,cost:.1,planned:1.22,charge:1,traffic:.01}
 const s={...s0(),pooled:true,credit:1.15,spent:1,confirmed:.95,jobs:[j]}
 const c=rank(o,'bid',rates,s,t)
 assert.equal(c.hours,2)
 const p=plan(s,c,t)
 assert.equal(p.existing[0].id,1)
 assert.equal(p.existing[0].hours,12)
 assert.ok(p.candidate.planned+outstanding(j,t)<=available(s))
 assert.ok(p.candidate.roi>=.10)
 assert.equal(plan({...s,jobs:[{...j,charge:0}]},c,t),undefined)
})
test('startup cost can be recovered over longer funded window without crossing duration or ROI limits',()=>{
 const s={...s0(),pooled:true,confirmed:.99}
 const x={...o,dph_total:.136,duration:86400}
 const c=rank(x,'on-demand',rates,s,100)
 assert.ok(c.hours>2&&c.hours<=24&&c.roi>=.1)
 assert.equal(plan(s,c,100).candidate.hours,c.hours)
 const short=rank({...x,duration:7200},'on-demand',rates,s,100)
 assert.ok(short.roi<.1)
 assert.equal(plan(s,short,100),undefined)
})
test('delayed adoption never assigns another rental window by position',()=>{
 const a={id:4,hours:10,start:0,end:36000}
 const s={jobs:[a],intent:{existing:[{id:3,hours:2,planned:.4},{id:4,hours:7,planned:.8}],candidate:{offer:5,label:'x',hours:3,start:50}},attempts:[],ledger:{},events:[],used:{}}
 Pearl.prototype.adopt(s,8)
 assert.equal(a.id,4);assert.equal(a.hours,7);assert.equal(a.end,25200)
})
test('unavailable bid reconciles against an unchanged active fleet without blocking for 60 seconds',()=>{
 const j={id:91,label:'Pearl-watch-active'}
 const s={mode:'live',jobs:[j],credit:3,intent:{candidate:{start:100,label:'Pearl-watch-bid'},http400:true,credit:3,rejection:{reason:'Offer unavailable'}}}
 const inv=[{id:'91',label:j.label}]
 assert.equal(added.fastClear(s,inv,105,3),false)
 assert.equal(added.fastClear(s,inv,110,3),true)
 for(const [inventory,balance] of [[[],3],[[{...j,label:'other'}],3],[[j,{id:13,label:s.intent.candidate.label}],3],[inv,2.999]]){
  assert.equal(added.fastClear(s,inventory,111,balance),false)
  assert.equal(added.fastClear(s,inv,115,3),false)
 }
 s.jobs=[]
 assert.equal(added.fastClear(s,[],120,3),false)
 assert.equal(added.fastClear(s,[],125,3),true)
 s.intent.rejection.reason='Unspecified rejection'
 assert.equal(added.fastClear(s,[],130,3),false)
})
test('additional host search is quota bounded, targets repeated bids and respects API backoff',()=>{
 const s={caps:{'RTX 5090':.17},bidLog:Array.from({length:7},(_,i)=>({t:100-i,market:'bid',host:i<5?'host:81':'host:82',gpu:'4x RTX 5090',result:'Unavailable'}))}
 assert.deepEqual(added.diverseProbe(s,110,2,[1]),{id:81,models:['RTX 5090']})
 assert.equal(added.diverseProbe(s,110,1,[1]),undefined)
 assert.equal(added.diverseProbe(s,3800,2,[1]),undefined)
 assert.equal(added.diverseProbe({...s,probeAfter:200},110,2,[1]),undefined)
 assert.equal(added.diverseProbe({...s,bidLog:s.bidLog.slice(0,3)},110,2,[1]),undefined)
})
test('equal offers prefer less concentrated host and still accept sole profitable incumbent',()=>{
 const s={...s0(),blocked:{},used:{},bidLog:Array.from({length:6},()=>({market:'bid',t:10,host:'host:2',result:'Unavailable'}))}
 const a=rank(o,'bid',rates,s,100),b={...a,host:'host:3',machine:2,offer:56}
 assert.deepEqual(byNetHourly(s,[a,b],100),[b,a])
 assert.deepEqual(byNetHourly(s,[a],100),[a])
 assert.deepEqual(added.preferOtherHost([a,b,a],a.host),[b,a,a])
 assert.deepEqual(added.preferOtherHost([a],a.host),[a])
 assert.deepEqual(byNetHourly(s,[a,{...b,roi:-1}],100),[a])
})
test('alternate host view shares priority slots without increasing request count or dropping model groups',()=>{
 const priorityModels=['RTX 3070','RTX 4090','RTX 5090']
 const s={priorityModels,caps:{'RTX 5090':.17},bidLog:Array.from({length:6},()=>({t:100,market:'bid',host:'host:81',modelName:'RTX 5090'}))}
 for(let i=1;i<=5;i++){
  for(let n=0;n<4;n++){
   const {groups,probe}=added.priorityLayout({...s,priorityCycle:n},101,i)
   assert.ok(groups.length+Number(!!probe)<=i)
   if(i>1)assert.deepEqual(new Set(groups.flat()),new Set(priorityModels))
   if(i===3&&n%2===0)assert.equal(probe.id,81)
  }
 }
})
test('reopen market after quota wait without moving a rental check or ignoring throttle',()=>{
 const s={mode:'live',checked:100,healthy:100,poolAt:100,lastScan:94,scanDelay:7,nextScan:101,jobs:[{end:200}],quotas:[1,2].map(()=>({limit:30,remaining:22,reset:8}))}
 const wait=added.catchupDelay(s,100,100.2)
 assert.ok(100.2+wait>=101&&100.2+wait<=102)
 assert.ok(added.midScan({...s,midCheck:112},100.2+wait))
 for(const change of [{scanFailures:1},{intent:{}},{jobs:[{end:200,paused:99}]},{nextScan:112},{lastScan:100},{poolAt:80},{mode:'observe'},{quotas:[]},{jobs:[{end:104}]}])
  assert.equal(added.catchupDelay({...s,...change},100,100.2),0)
})
test('ROI matches explain duplicate machine, rolling cap, stale quotes and reservations',()=>{
 const s={...s0(),mode:'live',checked:99,used:{},blocked:{}}
 const c={...rank(o,'bid',rates,s,100),at:100}
 const why=patch=>added.bidReason({...s,...patch},c,100,100,{})
 assert.equal(why({}),'Eligible')
 assert.equal(why({jobs:[{machine:c.machine}]}),'Already rented machine')
 assert.equal(why({attempts:Array(10)}),'Hourly start limit')
 assert.equal(why({intent:{}}),'Checking prior bid')
 assert.equal(why({checked:70}),'Stale quote or account')
 assert.equal(why({credit:.55}),'Fleet budget or ROI')
})
test('scarce slots prefer sustained work, no-share queues stay eligible and late counters reconcile',()=>{
 const s={...s0(),blocked:{},used:{},bidLog:[{machine:1,id:10,t:100},{machine:2,id:20,t:100}],counts:{},ledger:{
 a:{id:10,start:100,end:140,exit:'Queue expired',n:4,host:'host:2',charge:0,seconds:0},
 b:{id:20,start:100,end:500,n:2,host:'host:2',charge:0,seconds:360,shared:true,continuous:true}
 }}
 const a=rank(o,'bid',rates,s,600),b={...a,machine:2,offer:56}
 assert.deepEqual(added.startSummary(s,600),{total:2,work:1,held:1,emptyQueues:1,gpuMinutes:12})
 assert.deepEqual(byNetHourly(s,[a,b],600),[b,a])
 assert.deepEqual(byNetHourly(s,[a],600),[a])
 s.counts.a=1
 assert.equal(added.startSummary(s,600).emptyQueues,0)
 assert.equal(added.reliability(s,a,600),added.reliability(s,b,600))
 s.attempts=Array(9).fill(550)
 assert.ok(added.reliability(s,a,600)<added.reliability(s,b,600))
 assert.deepEqual(byNetHourly(s,[a,b],600),[b,a])
 s.attempts.push(560)
 assert.deepEqual(byNetHourly(s,[a,b],600),[])
 assert.equal(added.startSummary(s,3700).total,0)
})
test('late shares count consistently in bid history, hourly and session totals without adding credits',()=>{
 const s={jobs:[],counts:{worker:2},ledger:{worker:{id:5,start:100,end:175,shared:false,exit:'Queue expired',coins:0}},bidLog:[{id:5,t:100}],monitor:{start:50,sec:130,rented:1,mined:0}}
 const [b]=profitHistory(s)
 assert.equal(b.accepted,2);assert.equal(b.shared,true);assert.equal(b.coins,0)
 assert.equal(added.startSummary(s,200).work,1)
 assert.equal(added.metrics(s,200).mined,1)
 s.ledger.worker.shared=true;s.monitor.mined=1;s.monitor.rented=2
 assert.equal(added.metrics(s,200).mined,1)
})
test('volume study observes funding without changing bids',()=>{
 const study={price:0,duration:0,funding:0}
 for(const [credit,cost,duration] of [[3,.082,100000],[.60,.082,100000],[3,.5,100000],[3,.082,3600]]){
  const state={...s0(),pooled:true,credit},row={...o,dph_total:cost,duration}
  assert.deepEqual(rank(row,'on-demand',rates,state,100,1,study),rank(row,'on-demand',rates,state,100))
 }
 assert.deepEqual(study,{price:1,duration:1,funding:1})
})
test('volume deduplicates machines and expires reasons',()=>{
 const state=s0(),study={price:5,duration:1,funding:2},c={machine:3,minimum:.1,roi:.11,decision:'Hourly start limit'}
 for(const t of [60,120])added.volumeStats(state,t,study,[c,{...c,roi:.02}])
 assert.equal(state.volume.machines,1)
 assert.equal(state.volume.reasons[c.decision],2)
 added.volumeStats(state,3720,study,[])
 assert.equal(state.volume.machines,0)
 assert.equal(state.volume.qualified,0)
 assert.equal(state.volume.price,5)
})
test('sustained cards remain searchable after cheap listings vanish',()=>{
 const state={caps:{'RTX 3070':.03,'RTX 3080':.04},ledger:{a:{continuous:true,gpu:'RTX 3070',start:200},b:{gpu:'RTX 3080',start:200}}}
 assert.ok(added.priorityModels(state,300).includes('RTX 3070'))
 assert.ok(!added.priorityModels(state,300).includes('RTX 3080'))
 assert.ok(!added.priorityModels(state,87000).includes('RTX 3070'))
})
test('split by affordable rate with spare quota and rotate isolated model searches',()=>{
 const groups=[['A','C','B','D']],caps={A:1,B:2,C:3,D:4}
 assert.deepEqual(added.splitPriority(groups,2,0,caps),[['A','B'],['C','D']])
 assert.deepEqual(added.splitPriority(groups,1,1,caps),groups)
 assert.deepEqual([3,7,11,15].map(c=>added.splitPriority(groups,1,c,caps)).flat(2),groups[0])
})
test('only recover intermediate hours when a second profitable GPU cannot otherwise fit',()=>{
 const j={id:3,machine:22,start:0,end:41*3600,hours:41,cost:.033,traffic:.052,minimum:.05,daily:.562,online:true,charge:0,planned:1.457}
 const s={...s0(),credit:2.13,pooled:true,confirmed:.95,jobs:[j]}
 const c=rank(o,'bid',rates,s,100)
 assert.equal(c.hours,2)
 const p=plan(s,c,100)
 assert.equal(p.existing[0].hours,39)
 assert.ok(p.existing[0].planned+p.candidate.planned<=available(s))
 assert.ok(j.daily*s.price*(39-.167)/24>=p.existing[0].planned*1.05)
 assert.ok(p.candidate.roi>=c.minimum)
 assert.equal(plan({...s,credit:3},c,100).existing[0].hours,41)
 assert.equal(plan({...s,credit:1.35},c,100),undefined)
 assert.equal(j.hours,41)
})
test('new measured models reject observed prices and require fresh yield',()=>{
 const s={...s0(),price:1.616,pooled:true,yieldAt:100,yieldTH:.00934092949}
 const base=added.expandModels({}),r=ratesFor(s,base,101)
 for(const [gpu,speed,dph] of [['H100 SXM',552.9,.4564],['H200',631,.6518],['RTX 2060',38.9,.0406],['A10',68.2,.1489]]){
  assert.ok(Math.abs(r[gpu]-speed*s.yieldTH)<1e-8)
  for(const market of ['bid','on-demand']){
   const c=rank({...o,gpu_name:gpu,dph_total:dph,min_bid:dph-.005},market,r,s,101)
   assert.ok(!c||c.roi<c.minimum)
  }
  assert.equal(ratesFor(s,base,701)[gpu],undefined)
  assert.equal(added.expandModels({[gpu]:0})[gpu],0)
 }
})
test('rented machines cannot displace alternative prices even on cached quick pages',()=>{
 for(const market of ['bid','on-demand']){
  const s={sweep:{},jobs:[]},alt={...o,id:789,machine_id:4,dph_total:.12}
  const r={market,rows:[o,alt],at:200,progress:{after:0}}
  observePrices(s,r,false,rates)
  assert.equal(s.low[market][o.gpu_name].v,.082)
  s.jobs=[{machine:o.machine_id}]
  observePrices(s,{...r,rows:[],at:201},true,rates)
  assert.equal(s.low[market][o.gpu_name].v,.12)
  observePrices(s,{...r,at:202},false,rates)
  assert.equal(s.low[market][o.gpu_name].v,.12)
  s.jobs=[]
  observePrices(s,{...r,at:203},true,rates)
  assert.equal(s.low[market][o.gpu_name].v,.082)
 }
})
test('new rolling window keeps duplicate sightings out of qualifying machines',()=>{
 const state={volumeBins:[{minute:1}],volumeBook:{42:1}}
 added.volumeStats(state,70,{owned:3,price:2,duration:0,funding:0},[])
 assert.equal(state.volume.owned,3)
 assert.equal(state.volume.machines,0)
 assert.equal(state.volume.qualified,0)
})
test('delayed allocations stay visible across release without adding estimated income',()=>{
 const j={label:'rig',id:1,valid:3,coins:0,charge:.01}
 const s={price:2,jobs:[j],bidLog:[{id:1}],counts:{rig:3},waiting:{rig:3},ledger:{rig:j},rewardLots:[{t:2,shares:{old:1}},{t:12,shares:{rig:1}},{t:50,shares:{rig:2}}]}
 assert.equal(added.liveRental(s,j,60).waitingSince,12)
 s.jobs=[]
 const row=profitHistory(s)[0]
 assert.equal(row.waitingSince,12)
 assert.equal(row.waitingShares,3)
 assert.equal(row.pnl,-.01)
 s.waiting={};s.rewardLots=[];j.coins=.006
 assert.equal(profitHistory(s)[0].waitingSince,null)
 assert.equal(profitHistory(s)[0].waitingShares,0)
 assert.ok(profitHistory(s)[0].pnl>0)
})
test('unavailable offer verification targets four seconds without skipping either inventory',()=>{
 const i={candidate:{start:100,label:'missing'},credit:3,http400:true,rejection:{reason:'Offer unavailable'}}
 const s={intent:i,mode:'live',jobs:[],credit:3}
 const first=100.4+added.verificationDelay(i,100.4)
 assert.ok(first>=104&&first<105)
 assert.equal(added.fastClear(s,[],first,3),false)
 const second=first+.25+added.verificationDelay(i,first+.25)
 assert.ok(second>=first+4&&second>=108&&second<110)
 assert.equal(added.fastClear(s,[],second,3),true)
 assert.equal(added.fastClear(s,[],second,2.99),false)
 assert.equal(added.verificationDelay({},100),5)
})
test('expired quotes cannot reappear from parallel pages but a fresh relisting can win immediately',()=>{
 const state={sweep:{}},alt={...o,id:77,machine_id:77,dph_total:.12}
 const r={market:'bid',rows:[o,alt],at:1,progress:{after:0}}
 observePrices(state,r,false,rates)
 observePrices(state,{...r,market:'on-demand'},false,rates)
 const gate={},c={gpu:o.gpu_name,market:'bid',offer:o.id}
 added.discardQuote(state,c,gate)
 assert.equal(state.low.bid[c.gpu].v,.12)
 assert.equal(state.low['on-demand'][c.gpu].v,.082)
 observePrices(state,r,true,rates,gate.invalid)
 assert.equal(state.low.bid[c.gpu].v,.12)
 added.discardQuote(state,{...c,offer:77},gate)
 assert.equal(state.low.bid[c.gpu],undefined)
 observePrices(state,{...r,at:2},true,rates)
 assert.equal(state.low.bid[c.gpu].v,.082)
})
test('reopen start slot with fresh search only, no cached bids, active and hourly caps intact',()=>{
 const s={...s0(),mode:'live',attempts:Array(10).fill(100),caps:{'RTX 3070':.04}}
 const c={gpu:'RTX 3070',market:'on-demand',bid:1,offer:77,roi:.15,minimum:.1,decision:'Hourly start limit'}
 added.rememberMisses(s,[c,c,{...c,market:'bid',roi:.01}],100)
 assert.deepEqual(s.missedMarkets,[{gpu:c.gpu,market:c.market,t:100}])
 assert.equal(added.nextRecheck(s,110),undefined)
 s.attempts=[]
 assert.equal(added.nextRecheck(s,3700).market,'on-demand')
 assert.equal(added.nextRecheck(s,3701),undefined)
 for(const change of [{mode:'idle'},{other:true},{intent:{}},{jobs:Array(10).fill({})},{jobs:[{drop:'Loss protection'}]}])
  assert.equal(added.nextRecheck({...s,...change},110),undefined)
})
test('rechecks favour distinct untried machines without spending on stale quotes or held machines',()=>{
 const state={...s0(),mode:'live',caps:{GPU:.2},bidLog:[{machine:4,t:100}],recentOutcomes:[{machine:7,t:105}]}
 const c={gpu:'GPU',market:'bid',decision:'Hourly start limit',roi:.2,minimum:.1}
 const rows=[4,4,7,5].map(machine=>({...c,machine}))
 added.rememberMisses(state,rows,110)
 assert.equal(state.missedMarkets.length,3)
 assert.equal(added.nextRecheck(state,111).machine,5)
 assert.equal(added.nextRecheck({...state,jobs:[{machine:5}],blocked:{4:125}},111).machine,7)
 added.volumeStats(state,90,{price:0,duration:0,funding:0},[])
 added.volumeStats(state,110,{price:0,duration:0,funding:0},rows)
 assert.equal(state.volume.machines,3)
 assert.equal(state.volume.unbid,1)
 assert.equal(state.volume.qualified,4)
})
test('independent 5090 survives drift in unchanged 3070 reservation while all entry and loss gates hold',()=>{
 const j={id:102,machine:22,n:1,hours:41,start:1,end:147601,state:'running',minimum:.075,daily:.5625,cost:.03236,traffic:.052,charge:.0006}
 j.planned=j.hours*j.cost+2*j.traffic
 const s={...s0(),pooled:true,credit:3.60,spent:.109,price:1.6057,jobs:[j]}
 const c={machine:23,hours:9,cost:.1592,planned:1.441,minimum:.075,bid:.157,market:'bid',roi:.17}
 c.daily=c.planned*(1+c.roi)*24/(c.hours-.167)/s.price
 c.traffic=(c.planned-c.cost*c.hours)/2
 const p=plan(s,c,120)
 assert.deepEqual(p.existing,[{id:j.id,hours:41,planned:j.planned}])
 assert.ok(p.candidate.roi>=.075&&p.candidate.planned+j.planned-j.charge<=available(s))
 for(const change of [{drop:'Loss protection'},{bad:1},{paused:100},{daily:.54},{state:'loading'}])
  assert.equal(plan({...s,jobs:[{...j,...change}]},c,120),undefined)
 assert.equal(plan(s,{...c,daily:c.daily*.9},120),undefined)
 assert.equal(plan({...s,credit:1.8},c,120),undefined)
})
test('account window uses full spend, isolates late credits and avoids billing active runs twice',()=>{
 const s={credit:2,total:1.6,price:2,monitor:{start:100,credit:3,total:1,rented:2},
 jobs:[{id:2,charge:.4}],ledger:{old:{start:88,id:0,charge:4,coins:3},a:{id:1,start:110,charge:.5,coins:.3},b:{id:2,start:120,charge:.1,coins:.1}},waiting:{old:5,b:2}}
 const v=added.accountWindow(s)
 assert.equal(v.allocated,.9)
 assert.equal(v.waiting,2)
 assert.ok(Math.abs(v.difference-.1)<1e-9)
 assert.ok(Math.abs(v.net-.2)<1e-9)
 assert.ok(Math.abs(v.matchedNet+.2)<1e-9)
 s.monitor.rented=3
 assert.equal(added.accountWindow(s),null)
})
test('legacy rentals use matching bid timestamps for account display only',()=>{
 const s={credit:2,total:1,price:2,monitor:{start:10,credit:3,total:1,rented:1},ledger:{old:{id:1,charge:.4,coins:0}}}
 assert.equal(added.accountWindow(s),null)
 assert.equal(added.accountWindow(s,new Map([[1,12]])).allocated,.4)
 assert.equal(s.ledger.old.start,undefined)
})
test('recheck fresh alternate machines once verification clears, never the pending or already submitted machine',()=>{
 const s={...s0(),mode:'live',caps:{GPU:.2},intent:{candidate:{machine:7}},used:{13:200},blocked:{14:200}}
 const c={gpu:'GPU',market:'bid',minimum:.1,roi:.2,decision:'Checking prior bid'}
 const rows=[7,8,9,13,14].map(machine=>({...c,machine,offer:machine}))
 added.rememberMisses(s,[...rows,{...c,machine:8,decision:'Bid submitted'}],100)
 assert.deepEqual(s.missedMarkets.map(x=>x.machine),[9])
 assert.equal(added.nextRecheck(s,101),undefined)
 s.intent=null
 assert.equal(added.nextRecheck(s,110).machine,9)
 assert.equal(added.nextRecheck(s,221),undefined)
 added.rememberMisses(s,[{...c,machine:12,decision:'Another offer selected'}],222)
 assert.equal(added.nextRecheck(s,223).machine,12)
 added.rememberMisses(s,[{...c,machine:12,decision:'Bid submitted'}],224)
 assert.equal(added.nextRecheck(s,225),undefined)
})
test('4090 replay increases paused bid within previous reservation and preserves running 3070',()=>{
 const t=1055,price=1.5992,planned=1.5696,cost=.142
 const j={id:2,market:'bid',bid:.1402,cost,planned,start:1000,hours:11,end:40600,valid:1,paused:1050,traffic:(planned-cost*11)/2,daily:planned*1.0755*24/price/10.833}
 const other={id:1,planned:1.42}
 const s={...s0(),pooled:true,mode:'live',credit:.55+planned+other.planned+.0005,price,jobs:[other,j],poolAt:1050,yieldAt:1010,checked:1050}
 const a=rebid(s,j,.142,t)
 assert.equal(a.bid,.1433)
 assert.equal(a.end,37000)
 assert.equal(a.hours,10)
 assert.ok(a.roi>=.05&&a.planned<planned&&a.planned+other.planned<=available(s))
 assert.equal(j.end,40600)
 assert.equal(rebid(s,j,.1434,t),undefined)
 for(const change of [{bad:1},{valid:0},{hours:2},{paused:1025},{trimmedRebid:true},{drop:'Loss protection'}]){
  const k={...j,...change}
  assert.equal(rebid({...s,jobs:[other,k]},k,.142,t),undefined)
 }
 for(const change of [{mode:'observe'},{checked:1000},{credit:2},{intent:{}},{other:true},{yieldAt:200},{poolAt:1000}]){
  assert.equal(rebid({...s,...change},j,.142,t),undefined)
 }
 const roomy=rebid({...s,jobs:[j]},j,.142,t)
 assert.ok(!roomy.trimmedRebid&&roomy.bid>=a.bid)
})
test('paid zero-share runs reduce same-host yield only after a fresh later reading, late shares reconcile',()=>{
 const l={gpu:'RTX 3070',host:'host:10',n:1,start:10,end:210,cost:.1,charge:.006,rawShareHz:.02}
 const s={counts:{a:4,b:0,c:0},ledger:{a:{...l},b:{...l},c:{...l,host:'host:11'},d:{...l}},shareRate:.001,poolAt:210}
 const get=()=>added.learn(s,{'RTX 3070':.65},2100)
 const pair=x=>x.hosts['RTX 3070@host:10']
 assert.equal(pair(get()).factor,1)
 s.poolAt=2100
 const a=get()
 assert.equal(pair(a).paidZeroRuns,1)
 assert.equal(pair(a).factor,.5)
 assert.equal(a.models['RTX 3070'].factor,1)
 assert.equal(added.adjustment(a,'RTX 3070','host:11'),1)
 s.counts.b=4
 assert.equal(pair(get()).factor,1)
 assert.equal(pair(get()).runs,2)
})
