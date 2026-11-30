/* Nabeeh — app state, saved on the device and (when an account is signed in) synced to Firebase.
   Children are stored by nickname only; nothing else about them leaves the device except progress numbers. */
(function(){
"use strict";
const C=window.NB_CONFIG, KEY="nabeeh.v1", LOG_MAX=4000, BOOK_MAX=120, MOCK_MAX=40, MOCK_KEEP_Q=3;
const pad=n=>String(n).padStart(2,"0");
const dayKey=(t)=>{const d=t?new Date(t):new Date();return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());};
const uid=()=>Math.random().toString(36).slice(2,10)+Date.now().toString(36).slice(-4);

function blank(){return {v:1,ui:{lang:null,theme:"auto"},acct:null,pro:null,kids:[],active:null,data:{},usage:{day:"",n:0,minis:0},live:null,updated:0};}
function blankKid(){return {log:[],sec:{},book:{},mocks:[],days:{},xp:0,words:{known:{}},badges:{},updated:0};}
function safeGet(){try{return localStorage.getItem(KEY);}catch(e){return null;}}
function safeSet(v){try{localStorage.setItem(KEY,v);return true;}catch(e){return false;}}
/* A WebView's localStorage can be cleared by the phone when storage runs low, so the app keeps a second
   copy in a real file and restores it on the next start when the local copy is gone. The copy is written
   to a file rather than to Preferences because it holds the whole progress, far more than settings storage
   is meant to carry. */
const NATIVE=()=>!!(window.Capacitor&&Capacitor.isNativePlatform&&Capacitor.isNativePlatform());
const FS=()=>window.Capacitor&&Capacitor.Plugins&&Capacitor.Plugins.Filesystem;
const BK={path:"nabeeh-backup.json",directory:"DATA",encoding:"utf8"};
let bkTimer=null,bkBusy=false,bkAgain=false;
async function writeBackup(){
  if(bkBusy){bkAgain=true;return;}
  bkBusy=true;
  try{await FS().writeFile(Object.assign({data:JSON.stringify(S)},BK));}catch(e){console.warn("backup",e&&e.message);}
  finally{bkBusy=false;if(bkAgain){bkAgain=false;writeBackup();}}
}
/* writes are spaced out: the file holds the whole progress, so saving it on every answer would be wasteful */
function backup(now){
  if(!NATIVE()||!FS())return;
  clearTimeout(bkTimer);
  if(now)writeBackup();else bkTimer=setTimeout(writeBackup,5000);
}
/* The purchase and the free allowances already used are also kept in the phone's secure storage. On the iPhone
   that is the Keychain, which outlives deleting the app, so reinstalling neither loses Nabeeh Plus nor hands the
   one-time free items back. Nothing about the children is put there. Every step is optional: without the plugin,
   or if it fails, the app carries on with what it has. */
const VAULT=()=>window.Capacitor&&Capacitor.Plugins&&Capacitor.Plugins.SecureStoragePlugin;
const VKEY="nabeeh.keep";
let vTimer=null,vLast="";
function vaultData(){const u=S.usage;return {v:1,pro:S.pro&&S.pro.code==="IAP"?S.pro:null,u:{full:u.full||0,mn:u.mn||0,repDay:u.repDay||"",maxDay:u.maxDay||"",runs:u.runs||null,wk:u.wk||0,wkDay:u.wkDay||""}};}
function vaultWrite(){
  if(!NATIVE()||!VAULT())return;
  clearTimeout(vTimer);
  vTimer=setTimeout(()=>{const s=JSON.stringify(vaultData());if(s===vLast)return;vLast=s;
    try{Promise.resolve(VAULT().set({key:VKEY,value:s})).catch(e=>console.warn("vault",e&&e.message));}catch(e){}},1200);
}
async function vaultRead(){
  if(!NATIVE()||!VAULT())return false;
  let d=null;
  /* the first screen never waits long for this */
  try{const r=await Promise.race([VAULT().get({key:VKEY}),new Promise((_,no)=>setTimeout(()=>no(new Error("slow")),1500))]);d=JSON.parse(r.value||"null");}
  catch(e){return false;}   /* nothing kept yet, or no answer */
  if(!d||d.v!==1)return false;
  const u=S.usage,k=d.u||{};let ch=false;
  if(!S.pro&&d.pro&&d.pro.code==="IAP"){S.pro=d.pro;ch=true;}
  for(const f of ["full","mn"])if((k[f]||0)>(u[f]||0)){u[f]=k[f];ch=true;}
  if(k.repDay&&!u.repDay){u.repDay=k.repDay;ch=true;}
  if(k.maxDay&&!(u.maxDay>=k.maxDay)){u.maxDay=k.maxDay;ch=true;}
  /* today's counts: whichever copy has used more */
  if(k.runs&&k.runs.day&&(!u.runs||u.runs.day<k.runs.day)){u.runs=k.runs;ch=true;}
  else if(k.runs&&u.runs&&k.runs.day===u.runs.day)for(const [kind,n] of Object.entries(k.runs))if(kind!=="day"&&n>(u.runs[kind]||0)){u.runs[kind]=n;ch=true;}
  if(k.wkDay&&(!u.wkDay||u.wkDay<k.wkDay||(u.wkDay===k.wkDay&&(k.wk||0)>(u.wk||0)))){u.wkDay=k.wkDay;u.wk=k.wk||0;ch=true;}
  if(ch)safeSet(JSON.stringify(S));
  return ch;
}
/* called once before the first screen is drawn */
async function hydrate(){const a=await hydrateFile();let b=false;try{b=await vaultRead();}catch(e){}if(b)listeners.forEach(f=>{try{f();}catch(e){}});return a||b;}
async function hydrateFile(){
  if(!NATIVE()||!FS())return false;
  try{
    const r=JSON.parse((await FS().readFile(BK)).data||"null");
    if(!r||r.v!==1)return false;
    if((r.updated||0)>(S.updated||0)||(!S.kids.length&&r.kids&&r.kids.length)){
      const b=blank();S=Object.assign(b,r,{ui:Object.assign(b.ui,r.ui||{}),usage:Object.assign(b.usage,r.usage||{})});
      safeSet(JSON.stringify(S));listeners.forEach(f=>{try{f();}catch(e){}});return true;
    }
  }catch(e){}
  return false;
}
/* restoring a backup file the parent saved earlier */
function importJSON(text){
  const d=JSON.parse(text);
  if(!d||!Array.isArray(d.kids)||!d.data)throw new Error("badFile");
  const seen=new Set(S.kids.map(k=>k.id));
  /* a backup cannot bring in more children than the plan allows */
  const max=isPro()?C.proKids:C.trial.kids;let added=0;
  for(const k of d.kids)if(!seen.has(k.id)&&S.kids.length<max){S.kids.push(k);added++;}
  const keep=new Set(S.kids.map(k=>k.id));
  for(const [id,rd] of Object.entries(d.data))if(keep.has(id)&&!S.data[id])S.data[id]=Object.assign(blankKid(),rd);
  if(!S.active&&S.kids[0])S.active=S.kids[0].id;
  save();return added;
}

let S=(()=>{try{const s=JSON.parse(safeGet());if(s&&s.v===1){const b=blank();return Object.assign(b,s,{ui:Object.assign(b.ui,s.ui||{}),usage:Object.assign(b.usage,s.usage||{})});}}catch(e){}return blank();})();
const listeners=new Set();
let pushTimer=null,dirtyKids=new Set(),dirtyRoot=false;

function save(kidId){
  S.updated=Date.now();
  if(kidId){kid(kidId).updated=S.updated;dirtyKids.add(kidId);}else dirtyRoot=true;
  if(!safeSet(JSON.stringify(S))){ /* storage full: trim stored mock questions and try again */
    for(const k of Object.values(S.data))for(const m of k.mocks)delete m.q;safeSet(JSON.stringify(S));
  }
  schedulePush();backup();vaultWrite();
  listeners.forEach(f=>{try{f();}catch(e){}});
}
function kid(id){id=id||S.active;if(!id)return null;if(!S.data[id])S.data[id]=blankKid();return S.data[id];}
function activeKid(){return S.kids.find(k=>k.id===S.active)||S.kids[0]||null;}

/* ---------- children ---------- */
function addKid(p){const k={id:uid(),name:String(p.name||"").trim().slice(0,24),avatar:p.avatar||"🦉",grade:+p.grade,lang:p.lang==="en"?"en":"ar",testDate:p.testDate||"",created:Date.now()};
  S.kids.push(k);S.active=k.id;kid(k.id);save();save(k.id);return k;}
function updateKid(id,p){const k=S.kids.find(x=>x.id===id);if(!k)return;Object.assign(k,{name:String(p.name??k.name).trim().slice(0,24),avatar:p.avatar||k.avatar,grade:+(p.grade??k.grade),lang:(p.lang??k.lang)==="en"?"en":"ar",testDate:p.testDate??k.testDate});save();}
function removeKid(id){S.kids=S.kids.filter(k=>k.id!==id);delete S.data[id];if(S.active===id)S.active=S.kids[0]?S.kids[0].id:null;save();if(window.NBCloud)NBCloud.deleteKid(id);}
function setActive(id){if(S.kids.some(k=>k.id===id)){S.active=id;save();}}

/* ---------- recording answers ---------- */
function rec1(q,ok,ms,mode,kidId){
  const k=kid(kidId);if(!k)return;
  const t=Date.now(),dk=dayKey(t);
  k.log.push({t,g:q.gen,s:q.sec,d:q.d,ok:ok?1:0,ms:Math.round(ms||0),m:mode||"p"});
  if(k.log.length>LOG_MAX)k.log.splice(0,k.log.length-LOG_MAX);
  const day=k.days[dk]||(k.days[dk]={n:0,ok:0,ms:0});day.n++;day.ok+=ok?1:0;day.ms+=Math.round(ms||0);
  k.xp+=ok?10:2;
  /* mistakes notebook: wrong → box 0, due tomorrow; right on a notebook item → next box */
  const b=k.book[q.key];
  if(!ok){k.book[q.key]={key:q.key,g:q.gen,s:q.sec,d:q.d,lang:q.lang,box:0,miss:(b?b.miss:0)+1,due:t+20*3600e3,t,q:slimQ(q)};trimBook(k);}
  else if(b){b.box++;b.due=t+[1,3,7,14,30][Math.min(b.box,4)]*86400e3;if(b.box>=4)b.done=1;}
  /* nothing waits past the test: an item due after the eve of the test comes back on the eve (or tomorrow) */
  {const e=k.book[q.key],meta=S.kids.find(x=>x.id===(kidId||S.active));
   if(e&&!e.done&&meta&&meta.testDate){const eve=new Date(meta.testDate+"T08:00:00").getTime()-86400e3;if(eve>t&&e.due>eve)e.due=Math.max(t+20*3600e3,eve);}}
  if(mode!=="x"&&!isPro()){ if(S.usage.day!==dk){S.usage.day=dk;S.usage.n=0;} S.usage.n++; }
}
function record(q,ok,ms,mode,kidId){rec1(q,ok,ms,mode,kidId);save(kidId||S.active);}
/* a finished mock test records up to 120 answers: writing them in one go keeps older phones responsive */
function recordMany(list,mode,kidId){for(const e of list)rec1(e.q,e.ok,e.ms,mode,kidId);save(kidId||S.active);}
const ANIM_KEYS=["anim","folds","holes","ang","water","n","cw","lab","crossed","start","end","t"];
function animMeta(q){const o={};if(q&&q.anim)for(const k of ANIM_KEYS)if(q[k]!==undefined)o[k]=q[k];return o;}
function slimQ(q){return Object.assign({sec:q.sec,prompt:q.prompt,visual:q.visual,kind:q.kind,options:q.options,answer:q.answer,explain:q.explain,key:q.key,gen:q.gen,d:q.d,lang:q.lang},animMeta(q));}
function trimBook(k){const e=Object.values(k.book);if(e.length<=BOOK_MAX)return;e.sort((a,b)=>(a.done?0:1)-(b.done?0:1)||a.t-b.t);for(const x of e.slice(0,e.length-BOOK_MAX))delete k.book[x.key];}
function dueBook(kidId,all){const k=kid(kidId);if(!k)return [];const t=Date.now();return Object.values(k.book).filter(b=>!b.done&&(all||b.due<=t)).sort((a,b)=>a.due-b.due);}

function addMock(m,kidId){const k=kid(kidId);m.id=uid();m.t=Date.now();k.mocks.unshift(m);if(k.mocks.length>MOCK_MAX)k.mocks.length=MOCK_MAX;
  /* the stored question text and pictures are by far the biggest thing saved, so only the newest few keep theirs */
  k.mocks.forEach((x,i)=>{if(i>=MOCK_KEEP_Q)delete x.q;});
  if(m.kind==="mini"&&!isPro()){S.usage.minis++;S.usage.mn=(S.usage.mn||0)+1;}if(m.kind==="full"&&!isPro())S.usage.full=(S.usage.full||0)+1;save(kidId||S.active);return m.id;}

/* ---------- section difficulty (stage 1–3 inside the child's level) ---------- */
function stage(sec,kidId){const k=kid(kidId);const s=k.sec[sec];return s?s.stage:null;}
function setStage(sec,v,kidId){const k=kid(kidId);(k.sec[sec]||(k.sec[sec]={})).stage=v;}

/* ---------- plan / pro ---------- */
/* the phone apps are free, so everything is unlocked there; the website still sells activation codes */
/* Plus (phone) or the full version (website code). Remove Ads is no longer a separate thing: whoever bought it has Plus. */
function hasPlus(){return !!(S.pro&&S.pro.code);}
/* Only a purchase opens Plus. (Until 1.7.0 the phone apps stayed fully open until the store had offered Plus once,
   which also meant a phone kept offline never locked anything.) */
function isPro(){return hasPlus();}
function adsOff(){return !!(S.pro&&S.pro.code);}
/* daily practice is free and unlimited in the phone apps; the website keeps its daily trial */
function freeLeft(){if(isPro()||NATIVE())return Infinity;const dk=dayKey();const used=S.usage.day===dk?S.usage.n:0;return Math.max(0,C.trial.dailyQuestions-used);}
/* The day the daily allowances are counted on. It never goes back: if the phone's date is set earlier than a day
   the app has already seen, the allowances stay on that later day until the real date catches up, so winding the
   clock back and forth does not hand out fresh rounds. */
function limDay(){const dk=dayKey();if(!(S.usage.maxDay>=dk))S.usage.maxDay=dk;return S.usage.maxDay;}
/* quick mock tests: the website keeps its trial; the phone apps give a few, counted from v1.7 (usage.mn) */
function miniLeft(){if(isPro())return Infinity;return NATIVE()?Math.max(0,(PL().freeMiniMocks||3)-(S.usage.mn||0)):Math.max(0,C.trial.miniMocks-S.usage.minis);}
/* free rounds a day in the phone apps, per kind: "m" daily mission, "pz" puzzle of the day, "sec" one skill of a section,
   "s" speed challenge, "wq" word quiz; and "mix:<section>", the mixed round of one section, once a day each */
function runCap(kind){return /^mix:/.test(kind)?(PL().freeMixedPerSection||1):(PL().freeRunsPerDay||3);}
function runLeft(kind){if(isPro()||!NATIVE())return Infinity;const r=S.usage.runs,today=r&&r.day===limDay();
  return Math.max(0,runCap(kind)+(kind==="m"&&today?r.mx||0:0)-(today?r[kind]||0:0));}
/* extra daily missions earned with a rewarded ad: mx counts the ones granted today */
function bonusLeft(){if(isPro()||!NATIVE())return 0;const r=S.usage.runs;return Math.max(0,(PL().freeBonusMissions??2)-(r&&r.day===limDay()?r.mx||0:0));}
function grantBonus(){if(bonusLeft()<=0)return false;const dk=limDay();if(!S.usage.runs||S.usage.runs.day!==dk)S.usage.runs={day:dk};S.usage.runs.mx=(S.usage.runs.mx||0)+1;save();return true;}
function useRun(kind){if(isPro()||!NATIVE())return;const dk=limDay();if(!S.usage.runs||S.usage.runs.day!==dk)S.usage.runs={day:dk};S.usage.runs[kind]=(S.usage.runs[kind]||0)+1;save();}
/* the full report: free once, for the day it was opened on */
function reportOpen(){return isPro()||S.usage.repDay===limDay();}
function reportFreeLeft(){return !isPro()&&!S.usage.repDay;}
function useReport(){if(isPro()||S.usage.repDay)return;S.usage.repDay=limDay();save();}
/* the free limits of the phone apps */
const PL=()=>C.plus||{};
function fullLeft(){if(isPro())return Infinity;if(!NATIVE())return 0;return Math.max(0,(PL().freeFullMocks||1)-(S.usage.full||0));}
function weakLeft(){if(isPro())return Infinity;const dk=limDay();return Math.max(0,(NATIVE()?(PL().freeWeakPerDay??0):1)-(S.usage.wkDay===dk?S.usage.wk||0:0));}
/* the mistakes notebook is part of Plus in the phone apps */
function bookOpen(){return isPro()||!NATIVE();}
function useWeak(){if(isPro())return;const dk=limDay();if(S.usage.wkDay!==dk){S.usage.wkDay=dk;S.usage.wk=0;}S.usage.wk++;save();}
/* the day-by-day plan: the first days are free, counted from the first day it was shown */
function planOpen(kidId){if(isPro())return true;const k=kid(kidId);if(!k)return true;const dk=dayKey();if(!k.planStart){k.planStart=dk;save(kidId||S.active);}
  const days=Math.floor((new Date(dk)-new Date(k.planStart))/86400e3);return days<(PL().freePlanDays||3);}
function setPro(p){S.pro=p;save();}

/* ---------- stats helpers ---------- */
function streak(kidId){const k=kid(kidId);if(!k)return 0;let n=0;const d=new Date();
  if(!(k.days[dayKey(d)]&&k.days[dayKey(d)].n>=1))d.setDate(d.getDate()-1);
  for(;;){const e=k.days[dayKey(d)];if(e&&e.n>=1){n++;d.setDate(d.getDate()-1);}else break;}return n;}

/* merge data from the cloud (keeps the newest copy of each child, joins answer logs) */
function mergeRemote(root,kids){
  if(root){if(root.pro&&root.pro.code!=="IAP")S.pro=root.pro;if(root.ui&&!S.ui.lang)S.ui.lang=root.ui.lang;
    if(Array.isArray(root.kids))for(const rk of root.kids){const lk=S.kids.find(x=>x.id===rk.id);if(!lk)S.kids.push(rk);else if((root.updated||0)>(S.updated||0))Object.assign(lk,rk);}
    if(root.deleted)for(const id of root.deleted){S.kids=S.kids.filter(k=>k.id!==id);delete S.data[id];}}
  for(const [id,rd] of Object.entries(kids||{})){
    const ld=S.data[id];
    if(!ld){S.data[id]=Object.assign(blankKid(),rd);continue;}
    const seen=new Set(ld.log.map(e=>e.t+":"+e.g));for(const e of rd.log||[])if(!seen.has(e.t+":"+e.g))ld.log.push(e);ld.log.sort((a,b)=>a.t-b.t);
    for(const [dk,v] of Object.entries(rd.days||{}))if(!ld.days[dk]||ld.days[dk].n<v.n)ld.days[dk]=v;
    const mids=new Set(ld.mocks.map(m=>m.id));for(const m of rd.mocks||[])if(!mids.has(m.id))ld.mocks.push(m);ld.mocks.sort((a,b)=>b.t-a.t);
    for(const [kk,b] of Object.entries(rd.book||{}))if(!ld.book[kk]||(ld.book[kk].t||0)<(b.t||0))ld.book[kk]=Object.assign({},b,{q:ld.book[kk]&&ld.book[kk].q});
    for(const [sec,v] of Object.entries(rd.sec||{}))if(!ld.sec[sec])ld.sec[sec]=v;
    ld.xp=Math.max(ld.xp||0,rd.xp||0);ld.perfect=Math.max(ld.perfect||0,rd.perfect||0);if(rd.badges)ld.badges=Object.assign({},rd.badges,ld.badges||{});ld.words=ld.words||{known:{}};Object.assign(ld.words.known,(rd.words||{}).known||{});
  }
  if(!S.active&&S.kids[0])S.active=S.kids[0].id;
  safeSet(JSON.stringify(S));listeners.forEach(f=>{try{f();}catch(e){}});
}
/* what is sent to the cloud for one child: no stored question text (keeps documents small) */
function kidForCloud(id){const k=kid(id);return {log:k.log.slice(-2500),sec:k.sec,days:k.days,xp:k.xp,words:k.words,badges:k.badges||{},perfect:k.perfect||0,updated:k.updated,
  book:Object.fromEntries(Object.entries(k.book).map(([kk,b])=>[kk,Object.assign({},b,{q:null})])),
  mocks:k.mocks.map(m=>Object.assign({},m,{q:null}))};}
function rootForCloud(){return {kids:S.kids,ui:{lang:S.ui.lang},updated:S.updated};}

function schedulePush(){if(!window.NBCloud||!NBCloud.user())return;clearTimeout(pushTimer);pushTimer=setTimeout(flush,2500);}
async function flush(){if(!window.NBCloud||!NBCloud.user())return;const ks=[...dirtyKids],root=dirtyRoot;dirtyKids.clear();dirtyRoot=false;
  try{await NBCloud.push(root||ks.length?rootForCloud():null,Object.fromEntries(ks.filter(id=>S.data[id]).map(id=>[id,kidForCloud(id)])));}
  catch(e){ks.forEach(id=>dirtyKids.add(id));dirtyRoot=dirtyRoot||root;console.warn("sync failed",e);}}

function exportJSON(){return JSON.stringify({exported:new Date().toISOString(),kids:S.kids,data:S.data},null,1);}
/* deleting the data removes the children and their progress; the purchase and what was already used of the free allowances stay */
function resetAll(){const ui=S.ui,pro=S.pro,u=S.usage;S=blank();S.ui=ui;S.pro=pro;S.usage=Object.assign(S.usage,{full:u.full,mn:u.mn,minis:u.minis,repDay:u.repDay,maxDay:u.maxDay,runs:u.runs,wk:u.wk,wkDay:u.wkDay});safeSet(JSON.stringify(S));backup(true);listeners.forEach(f=>f());}

window.NBStore={animMeta,get S(){return S;},save,kid,activeKid,addKid,updateKid,removeKid,setActive,record,recordMany,dueBook,addMock,stage,setStage,
  isPro,hasPlus,adsOff,freeLeft,miniLeft,runLeft,useRun,bonusLeft,grantBonus,reportOpen,reportFreeLeft,useReport,bookOpen,fullLeft,weakLeft,useWeak,planOpen,setPro,streak,dayKey,uid,mergeRemote,kidForCloud,rootForCloud,flush,exportJSON,importJSON,hydrate,backupNow:()=>backup(true),resetAll,
  on:f=>{listeners.add(f);return ()=>listeners.delete(f);}};
})();
