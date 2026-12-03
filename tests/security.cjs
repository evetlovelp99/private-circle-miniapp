const fs = require('fs'), vm = require('vm'), assert = require('assert');
const root = require('path').resolve(__dirname, '..');
let actor = 'owner', rows, mediaCalls, deleteCalls, queryCalls;
const cmp=(op,v)=>({op,v});
const command={in:v=>cmp('in',v),lt:v=>cmp('lt',v),lte:v=>cmp('lte',v),gt:v=>cmp('gt',v),gte:v=>cmp('gte',v),or:v=>cmp('or',v),and:v=>cmp('and',v)};
function matches(row,c) {
 if(c.op==='or')return c.v.some(x=>matches(row,x));
 if(c.op==='and')return c.v.every(x=>matches(row,x));
 return Object.entries(c).every(([k,v])=>v && v.op ? ({in:()=>v.v.includes(row[k]),lt:()=>row[k]<v.v,lte:()=>row[k]<=v.v,gt:()=>row[k]>v.v,gte:()=>row[k]>=v.v}[v.op])() : row[k]===v);
}
class Query {
 constructor(name,c={}){this.name=name;this.c=c;this.orders=[];this.offset=0;this.size=20;}
 where(c){this.c=c;return this;} orderBy(k,d){this.orders.push([k,d]);return this;} skip(n){this.offset=n;return this;}limit(n){this.size=n;return this;}
 async get(){queryCalls.push({name:this.name,condition:this.c});let data=rows[this.name].filter(x=>matches(x,this.c)); data.sort((a,b)=>{for(const [k,d] of this.orders){if(a[k]!==b[k])return (a[k]<b[k]?-1:1)*(d==='desc'?-1:1);}return 0;});return {data:data.slice(this.offset,this.offset+this.size).map(x=>({...x}))};}
 async update({data}){const found=rows[this.name].filter(x=>matches(x,this.c));found.forEach(x=>Object.assign(x,data));return {stats:{updated:found.length}};}
 async add({data}){const id=data._id||`${this.name}-${rows[this.name].length}-${Math.random()}`;if(rows[this.name].some(x=>x._id===id))throw Error('duplicate');rows[this.name].push({...data,_id:id});return {_id:id};}
 doc(id){return {get:async()=>{const data=rows[this.name].find(x=>x._id===id);if(!data)throw Error('missing');return {data:{...data}};},remove:async()=>{rows[this.name]=rows[this.name].filter(x=>x._id!==id);return {stats:{removed:1}};}};}
}
const db={command,collection:n=>new Query(n)};
const cloud={init(){},database:()=>db,getWXContext:()=>({OPENID:actor}),getTempFileURL:async({fileList})=>{mediaCalls.push(fileList);return {fileList:fileList.map(fileID=>({fileID,tempFileURL:`https://media/${fileID}`,status:0}))};},deleteFile:async({fileList})=>{deleteCalls.push(fileList);return {fileList:fileList.map(fileID=>({fileID,status:0}))};}};
const env={OWNER_OPENID:'owner'};
function load(name, Clock=Date){const sandbox={require:n=>n==='wx-server-sdk'?cloud:require(n),exports:{},process:{env},console:{error(){}},Date:Clock,Set};vm.runInNewContext(fs.readFileSync(`${root}/cloudfunctions/${name}/index.js`,'utf8'),sandbox);return sandbox.exports.main;}
const auth=load('auth'),admin=load('admin'),post=load('post');
function reset(){rows={users:[],relations:[],inviteCodes:[],posts:[],likes:[],comments:[]};mediaCalls=[];deleteCalls=[];queryCalls=[];actor='owner';env.OWNER_OPENID='owner';}

async function previewTests() {
 reset();
 rows.users.push({_id:'owner',openid:'owner',nickname:'创建者'}, {_id:'member',openid:'member',nickname:'圈友'});
 rows.relations.push({_id:'r',ownerUserId:'owner',viewerUserId:'member',canViewUntil:'2026-10-08T00:00:00.000Z'});
 for (const id of ['p1','p2','empty']) rows.posts.push({_id:id,authorId:'owner',text:id,images:[],createdAt:'2026-10-07T00:00:00.000Z'});
 rows.posts.push({_id:'hidden',authorId:'owner',text:'hidden',images:[],createdAt:'2026-10-09T00:00:00.000Z'});
 for (let i=0;i<125;i++) rows.comments.push({_id:`old${i}`,postId:'p1',userId:'member',content:'older',createdAt:'2026-10-06T00:00:00.000Z'});
 rows.comments.push(
  {_id:'a',postId:'p1',userId:'member',content:'tie older',createdAt:'2026-10-07T12:00:00.000Z'},
  {_id:'z',postId:'p1',userId:'owner',content:'tie newer',createdAt:'2026-10-07T12:00:00.000Z'},
  {_id:'single',postId:'p2',userId:'missing-user',content:'single comment',createdAt:'2026-10-07T00:00:00.000Z'},
  {_id:'secret',postId:'hidden',userId:'owner',content:'secret comment',createdAt:'2026-10-09T00:00:00.000Z'}
 );
 actor='member';
 let result=await post({action:'listPosts'});
 const find=id=>result.data.find(p=>p._id===id);
 assert.equal(find('p1').commentCount,127);
 assert.deepEqual(Array.from(find('p1').previewComments,c=>c.content),['tie newer','tie older']);
 assert.equal(find('p1').previewComments[0].nickname,'创建者');
 assert.deepEqual(Object.keys(find('p1').previewComments[0]).sort(),['content','nickname']);
 assert.equal(find('p2').previewComments.length,1); assert.equal(find('p2').previewComments[0].nickname,'匿名');
 assert.equal(find('empty').previewComments.length,0);assert.ok(!find('hidden'));
 assert.ok(!JSON.stringify(result).includes('secret comment'));
 const commentQueries=queryCalls.filter(q=>q.name==='comments');
 assert.equal(commentQueries.length,2); // 128 comments, fetched in page-wide batches of 100.
 assert.ok(commentQueries.every(q=>q.condition.postId.op==='in' && q.condition.postId.v.length===3));
 await post({action:'addComment',postId:'p1',content:'newly added'});
 result=await post({action:'listPosts'});assert.equal(find('p1').previewComments[0].content,'newly added');
 const latest=rows.comments.find(c=>c.content==='newly added');
 await db.collection('comments').doc(latest._id).remove(); // Current model uses physical deletion.
 result=await post({action:'listPosts'});assert.equal(find('p1').previewComments[0].content,'tie newer');
 // Membership and post visibility are both required, including legacy own-post records.
 actor='stranger';rows.posts.push({_id:'own',authorId:'stranger',text:'own',images:[],createdAt:'2026-10-07T00:00:00.000Z'});
 rows.comments.push({_id:'own-comment',postId:'own',userId:'owner',content:'private content',createdAt:'2026-10-07T00:00:00.000Z'});
 result=await post({action:'listPosts'});assert.equal(find('own').previewComments.length,0);assert.ok(!JSON.stringify(result).includes('private content'));
 actor='owner';result=await post({action:'listPosts'});assert.equal(find('p1').previewComments.length,2);
 // Feed onShow already reloads the list after returning from detail.
 let page, refreshes=0;
 vm.runInNewContext(fs.readFileSync(`${root}/pages/feed/index.js`,'utf8'),{Page:x=>page=x,require:()=>({ensureAuthed:async()=>({nickname:'圈友'})}),console});
 page.setData=patch=>Object.assign(page.data,patch); page.refreshSessionFlags=async()=>({openid:'member'});
 page.loadStats=async()=>{};page.loadPosts=async()=>{refreshes++;};await page.onShow();await page.onShow();assert.equal(refreshes,2);
 console.log('PASS: comment previews (0/1/2+, newest/tied ordering, 100+ batching, nickname-only payload, membership/visibility, addition/removal, return refresh)');
}

async function nicknameTests() {
 reset();
 rows.users.push({_id:'owner',openid:'owner',nickname:'创建者'}, {_id:'member',openid:'member',nickname:'旧昵称',avatar:'unchanged'}, {_id:'legacy-member',openid:'member',nickname:'旧昵称'});
 rows.relations.push({_id:'r',ownerUserId:'owner',viewerUserId:'member',canViewUntil:'2026-01-01T00:00:00.000Z'});
 actor='member';
 const before=JSON.stringify(rows.users);
 for (const nickname of [undefined,null,123,'','   ','字'.repeat(13),'😀'.repeat(13)]) {
  const result=await auth({action:'updateNickname',nickname});assert.equal(result.ok,false);assert.ok(result.msg);
 }
 assert.equal(JSON.stringify(rows.users),before);
 for (const nickname of ['字','字'.repeat(12),'😀'.repeat(12)]) assert.equal((await auth({action:'updateNickname',nickname})).ok,true);
 const changed=await auth({action:'updateNickname',nickname:'  新昵称  ',openid:'owner'});
 assert.equal(changed.ok,true);assert.equal(changed.openid,'member');assert.equal(changed.user.nickname,'新昵称');
 assert.equal(rows.users.find(u=>u.openid==='owner').nickname,'创建者');
 assert.ok(rows.users.filter(u=>u.openid==='member').every(u=>u.nickname==='新昵称'));
 assert.equal(changed.user.avatar,'unchanged');
 assert.equal((await auth({action:'getSession'})).user.nickname,'新昵称');
 // Historical posts and comments resolve current names, without record migrations.
 rows.posts.push({_id:'p',authorId:'member',text:'old post',images:[],createdAt:'2025-01-01T00:00:00.000Z'});
 rows.comments.push({_id:'c',postId:'p',userId:'member',content:'old comment',createdAt:'2025-01-01T00:00:00.000Z'});
 const feed=await post({action:'listPosts'});assert.equal(feed.data[0].author.nickname,'新昵称');assert.equal(feed.data[0].previewComments[0].nickname,'新昵称');
 const detail=await post({action:'getPostDetail',postId:'p'});assert.equal(detail.post.author.nickname,'新昵称');assert.equal(detail.comments[0].user.nickname,'新昵称');
 actor='owner';assert.equal((await auth({action:'updateNickname',nickname:'新创建者'})).ok,true);
 actor='stranger';assert.equal((await auth({action:'updateNickname',nickname:'no'})).ok,false);
 rows.users.push({_id:'stranger',openid:'stranger',nickname:'no relation'});
 assert.equal((await auth({action:'updateNickname',nickname:'no'})).ok,false);
 actor='member';delete env.OWNER_OPENID;assert.equal((await auth({action:'updateNickname',nickname:'no'})).ok,false);
 env.OWNER_OPENID='owner';rows.users=rows.users.filter(u=>u.openid!=='member');assert.equal((await auth({action:'updateNickname',nickname:'no'})).ok,false);
 actor='owner';rows.users=rows.users.filter(u=>u.openid!=='owner');assert.equal((await auth({action:'updateNickname',nickname:'no'})).ok,false);

 // Exercise the real auth cache helper: it uses globalData, not wx storage.
 const app={globalData:{user:{openid:'member',nickname:'旧昵称'},openid:'123456789012345678901234'}};
 let response={ok:false,msg:'昵称须为1至12个字符'}, calls=0, release, networkFailure=false;
 const toasts=[], requests=[], navigation=[];
 const wx={cloud:{callFunction:async args=>{calls++;requests.push(args);if(networkFailure)throw Error('网络异常');return release?await new Promise(resolve=>{release=()=>resolve({result:response});}):{result:response};}},showToast:x=>toasts.push(x.title),switchTab:x=>navigation.push(x.url)};
 const helper={module:{exports:{}},getApp:()=>app,wx,Promise,Error};
 vm.runInNewContext(fs.readFileSync(`${root}/utils/auth.js`,'utf8'),helper);
 function client(name) {
  let page;
  vm.runInNewContext(fs.readFileSync(`${root}/pages/${name}/index.js`,'utf8'),{Page:x=>page=x,require:()=>helper.module.exports,getApp:()=>app,wx,console});
  page.data={...page.data};page.setData=patch=>Object.assign(page.data,patch);return page;
 }
 const me=client('me');await me.onShow();assert.equal(me.data.displayOpenid,'12345678…901234');
 me.openNicknameSheet();assert.equal(me.data.nicknameDraft,'旧昵称');
 me.onNicknameInput({detail:{value:'输入名字'}});me.onNicknameBlur({detail:{value:'微信昵称'}});assert.equal(me.data.nicknameDraft,'微信昵称');
 await me.saveNickname();assert.equal(toasts.at(-1),response.msg);assert.equal(me.data.nicknameSheetOpen,true);assert.equal(app.globalData.user.nickname,'旧昵称');
 networkFailure=true;await me.saveNickname();assert.equal(toasts.at(-1),'网络异常');assert.equal(me.data.nicknameSheetOpen,true);assert.equal(me.data.savingNickname,false);networkFailure=false;
 response={ok:true,user:{openid:'member',nickname:'新昵称'}};
 release=true;const pending=me.saveNickname({detail:{value:{nickname:'表单最终值'}}});
 await me.saveNickname();assert.equal(calls,3);me.closeNicknameSheet();assert.equal(me.data.nicknameSheetOpen,true);
 release();await pending;release=null;
 assert.equal(requests.at(-1).data.nickname,'表单最终值');assert.deepEqual(Object.keys(requests.at(-1).data).sort(),['action','nickname']);
 assert.equal(app.globalData.user.nickname,'新昵称');assert.equal(me.data.user.nickname,'新昵称');assert.equal(me.data.nicknameSheetOpen,false);assert.equal(toasts.at(-1),'已改名');
 const home=client('feed');home.refreshSessionFlags=async()=>({openid:'member'});home.loadPosts=async()=>{};home.loadStats=async()=>{};
 home.data.currentUser={nickname:'stale'};await home.onShow();assert.equal(home.data.currentUser.nickname,'新昵称');
 const publish=client('create');await publish.onShow();assert.equal(publish.data.currentUser,null);assert.equal(navigation.at(-1),'/pages/feed/index');assert.equal(toasts.at(-1),'仅圈主可以发布动态');
 me.openNicknameSheet();me.onNicknameInput({detail:{value:'取消草稿'}});me.closeNicknameSheet();assert.equal(me.data.nicknameSheetOpen,false);assert.equal(me.data.user.nickname,'新昵称');
 console.log('PASS: nickname membership/ownership, Unicode boundaries/trim, legacy duplicates, historical names, blur/form values, cloud/network errors, duplicate submit, cache and feed/publish refresh');
}

async function nicknameSheetTests() {
 function fixture(support=true) {
  const app={globalData:{user:{openid:'member',nickname:'旧昵称'},openid:'member'}};
  const timers=new Map(),toasts=[],requests=[];let nextTimer=0,page;
  const tab={data:{hidden:false,selected:''},setData(p){Object.assign(this.data,p);},syncSelection(){this.data.selected='/pages/me/index';}};
  let result={ok:true,user:{openid:'member',nickname:'新昵称'}};
  const wx={showToast:x=>toasts.push(x.title),cloud:{callFunction:async args=>{requests.push(args);return {result};}}};
  if(support!==undefined && support!==null)wx.canIUse=key=>{assert.equal(key,'input.bindnicknamereview');return support;};
  vm.runInNewContext(fs.readFileSync(`${root}/pages/me/index.js`,'utf8'),{
   Page:x=>page=x,require:()=>({ensureAuthed:async()=>app.globalData.user}),getApp:()=>app,wx,console,
   setTimeout:(fn,delay)=>{assert.equal(delay,3000);const id=++nextTimer;timers.set(id,fn);return id;},clearTimeout:id=>timers.delete(id)
  });
  page.data={...page.data,user:app.globalData.user};page.setData=p=>Object.assign(page.data,p);page.getTabBar=()=>tab;
  return {page,tab,toasts,requests,timers,app,setResult:r=>result=r,expire(){for(const fn of [...timers.values()])fn();}};
 }
 // Unchanged prefill closes without a request, toast or review wait.
 let f=fixture();await f.page.onShow();assert.equal(f.tab.data.hidden,false);assert.equal(f.tab.data.selected,'/pages/me/index');
 f.page.openNicknameSheet();assert.equal(f.tab.data.hidden,true);await f.page.saveNickname();assert.equal(f.requests.length,0);assert.equal(f.toasts.length,0);assert.equal(f.tab.data.hidden,false);
 // Missing canIUse and unsupported events both save normally.
 for(const support of [false,null]) {
  f=fixture(support);f.page.openNicknameSheet();f.page.onNicknameBlur({detail:{value:'新昵称'}});await f.page.saveNickname();
  assert.equal(f.requests.length,1);assert.equal(f.timers.size,0);assert.equal(f.tab.data.hidden,false);
 }
 // Simulator/no callback fallback waits exactly 3 seconds; waiting is not saving.
 f=fixture();f.page.openNicknameSheet();f.page.onNicknameInput({detail:{value:'新昵称'}});
 let pending=f.page.saveNickname();assert.equal(f.requests.length,0);assert.equal(f.page.data.savingNickname,false);assert.equal(f.timers.size,1);
 await f.page.saveNickname();assert.equal(f.timers.size,1);f.expire();await pending;assert.equal(f.requests.length,1);assert.equal(f.tab.data.hidden,false);assert.equal(f.timers.size,0);
 // A passing callback releases the wait immediately, including form final-value changes.
 f=fixture();f.page.openNicknameSheet();pending=f.page.saveNickname({detail:{value:{nickname:'新昵称'}}});assert.equal(f.requests.length,0);
 f.page.onNicknameReview({detail:{pass:true}});await pending;assert.equal(f.requests.length,1);assert.equal(f.timers.size,0);
 // Explicit failure blocks retries and later pass callbacks until the value changes.
 f=fixture();f.page.openNicknameSheet();f.page.onNicknameInput({detail:{value:'不通过'}});pending=f.page.saveNickname();
 f.page.onNicknameReview({detail:{pass:false}});await pending;assert.equal(f.requests.length,0);assert.equal(f.tab.data.hidden,true);assert.equal(f.page.data.nicknameSheetOpen,true);
 assert.equal(f.toasts.at(-1),'这个名字没通过微信检测，换一个吧');f.page.onNicknameReview({detail:{pass:true}});await f.page.saveNickname();assert.equal(f.requests.length,0);
 f.page.onNicknameBlur({detail:{value:'新昵称'}});pending=f.page.saveNickname();f.expire();await pending;assert.equal(f.requests.length,1);
 // Already-reviewed values must not be invalidated by blur carrying the same value.
 f=fixture();f.page.openNicknameSheet();f.page.onNicknameInput({detail:{value:'新昵称'}});f.page.onNicknameReview({detail:{pass:true}});
 f.page.onNicknameBlur({detail:{value:'新昵称'}});await f.page.saveNickname();assert.equal(f.requests.length,1);assert.equal(f.timers.size,0);
 // Closing, leaving the page, or editing during a wait cancels the queued save.
 for(const action of ['close','hide','edit']) {
  f=fixture();f.page.openNicknameSheet();f.page.onNicknameInput({detail:{value:'新昵称'}});pending=f.page.saveNickname();
  if(action==='close')f.page.closeNicknameSheet();else if(action==='hide')f.page.onHide();else f.page.onNicknameInput({detail:{value:'另一个'}});
  await pending;f.expire();assert.equal(f.requests.length,0);assert.equal(f.timers.size,0);
  if(action!=='edit') {assert.equal(f.tab.data.hidden,false);assert.equal(f.page.data.nicknameSheetOpen,false);}
 }
 // Cloud rejection leaves the sheet open and tabBar hidden, with no stuck saving state.
 f=fixture(false);f.setResult({ok:false,msg:'云端拒绝'});f.page.openNicknameSheet();f.page.onNicknameInput({detail:{value:'新昵称'}});await f.page.saveNickname();
 assert.equal(f.page.data.savingNickname,false);assert.equal(f.page.data.nicknameSheetOpen,true);assert.equal(f.tab.data.hidden,true);assert.equal(f.toasts.at(-1),'云端拒绝');
 f.page.closeNicknameSheet();assert.equal(f.tab.data.hidden,false);f.page.openNicknameSheet();f.page.onHide();await f.page.onShow();assert.equal(f.tab.data.hidden,false);assert.equal(f.tab.data.selected,'/pages/me/index');
 // Both absent and temporarily unmounted custom tabBar handles are safe.
 f=fixture();delete f.page.getTabBar;await f.page.onShow();f.page.openNicknameSheet();f.page.closeNicknameSheet();f.page.onHide();
 f.page.getTabBar=()=>undefined;await f.page.onShow();f.page.openNicknameSheet();f.page.onHide();
 console.log('PASS: sheet/tabBar lifecycle, unchanged prefill, unsupported API, 3s fallback, explicit fail/change, blur/form review, wait cancellation, retry state');
}

async function statsTests() {
 reset();
 const hour=3600000, start=Date.parse('2026-10-08T07:00:00.000Z');
 let now=start+12*hour;
 class Clock extends Date { constructor(...args){super(...(args.length?args:[now]));} static now(){return now;} }
 const stats=load('auth',Clock);
 const payload={action:'getStats',dayStart:start,dayEnd:start+24*hour};
 const iso=t=>new Date(t).toISOString();
 rows.users.push({_id:'m',openid:'member'},{_id:'dup',openid:'member'},{_id:'orphan',openid:'orphan'});
 rows.relations.push({_id:'r',ownerUserId:'owner',viewerUserId:'member',canViewUntil:iso(start+hour)},
  {_id:'r2',ownerUserId:'owner',viewerUserId:'member',canViewUntil:iso(start+hour)},
  {_id:'missing',ownerUserId:'owner',viewerUserId:'no-profile'});
 // Owner counts even before bootstrap; duplicates and incomplete memberships do not.
 let result=await stats(payload);assert.equal(result.ok,true);assert.equal(result.memberCount,2);assert.equal(result.todayPostCount,0);
 for(const [id,authorId,time] of [
  ['before','owner',start-1],['start','owner',start],['cutoff','owner',start+hour],
  ['after-cutoff','owner',start+hour+1],['end','owner',start+24*hour],
  ['own','member',start+2*hour],['secret','stranger',start+hour]
 ])rows.posts.push({_id:id,authorId,createdAt:iso(time),text:id,images:[]});
 actor='member';result=await stats({...payload,openid:'owner'});assert.equal(result.todayPostCount,3);
 const feed=await post({action:'listPosts'});
 assert.equal(result.todayPostCount,feed.data.filter(p=>p.createdAt>=iso(start)&&p.createdAt<iso(payload.dayEnd)).length);
 for(const id of ['stranger','orphan','no-profile']){actor=id;assert.equal((await stats({...payload,openid:'owner'})).ok,false);}
 actor='member';delete env.OWNER_OPENID;assert.equal((await stats(payload)).ok,false);env.OWNER_OPENID='owner';
 actor='owner';
 for(const patch of [
  {dayStart:undefined},{dayEnd:undefined},{dayStart:String(start)},{dayEnd:null},
  {dayStart:NaN},{dayEnd:Infinity},{dayStart:-Infinity},
  {dayEnd:start+23*hour-1},{dayEnd:start+25*hour+1},
  {dayStart:start-7*24*hour,dayEnd:start-6*24*hour}
 ]){const rejected=await stats({...payload,...patch});assert.equal(rejected.ok,false);assert.ok(rejected.msg);}
 for(const t of [start-hour,start+25*hour]){now=t;assert.equal((await stats(payload)).ok,true);}
 for(const t of [start-hour-1,start+25*hour+1]){now=t;assert.equal((await stats(payload)).ok,false);}
 // Actual local-midnight DST dates, independent of the machine running the suite.
 const oldTZ=process.env.TZ;
 try {
  process.env.TZ='America/Los_Angeles';
  for(const [month,day,hours] of [[2,8,23],[10,1,25]]){
   const dayStart=new Date(2026,month,day).getTime(),dayEnd=new Date(2026,month,day+1).getTime();
   assert.equal(dayEnd-dayStart,hours*hour);now=dayStart+12*hour;
   assert.equal((await stats({action:'getStats',dayStart,dayEnd})).ok,true);
  }
 } finally {if(oldTZ===undefined)delete process.env.TZ;else process.env.TZ=oldTZ;}
 reset();now=start+12*hour;
 for(let i=0;i<125;i++){
  rows.users.push({_id:`u${i}`,openid:`u${i}`});
  rows.relations.push({_id:`r${i}`,ownerUserId:'owner',viewerUserId:`u${i}`});
  rows.posts.push({_id:`p${i}`,authorId:'owner',createdAt:iso(start+i),text:'',images:[]});
 }
 for(let i=0;i<110;i++)rows.users.push({_id:`legacy${i}`,openid:'u0'});
 result=await stats(payload);assert.equal(result.memberCount,126);assert.equal(result.todayPostCount,125);
 actor='u0';assert.equal((await stats(payload)).todayPostCount,125);
 // Viewer relationships must also span batches, with the same visibility as feed.
 for(let i=0;i<125;i++){
  rows.relations.push({_id:`v${i}`,ownerUserId:`other${i}`,viewerUserId:'u0'});
  rows.posts.push({_id:`other${i}`,authorId:`other${i}`,createdAt:iso(start+hour)});
 }
 assert.equal((await stats(payload)).todayPostCount,250);
 let page, calls=[], response={ok:true,memberCount:2,todayPostCount:0}, fail=false, release;
 const wx={cloud:{callFunction:async args=>{calls.push(args);if(fail)throw Error('offline');return release?await new Promise(resolve=>{release=resolve;}):{result:response};}},stopPullDownRefresh(){},showToast(){},showModal:async options=>options.success({confirm:true})};
 vm.runInNewContext(fs.readFileSync(`${root}/pages/feed/index.js`,'utf8'),{Page:x=>page=x,require:()=>({ensureAuthed:async()=>({})}),wx,Date:Clock,console});
 page.setData=patch=>Object.assign(page.data,patch);
 release=true;const pending=page.loadStats();assert.equal(page.data.todayPostCount,'–');
 release({result:response});release=null;await pending;assert.equal(page.data.todayPostCount,0);
 const local=new Clock();assert.equal(calls.at(-1).data.dayStart,new Date(local.getFullYear(),local.getMonth(),local.getDate()).getTime());
 assert.equal(calls.at(-1).data.dayEnd,new Date(local.getFullYear(),local.getMonth(),local.getDate()+1).getTime());
 const previousTZ=process.env.TZ;
 try {
  process.env.TZ='America/Los_Angeles';
  for(const [month,day,hours] of [[2,8,23],[10,1,25]]){
   now=new Date(2026,month,day,12).getTime();await page.loadStats();
   const sent=calls.at(-1).data;assert.equal(sent.dayStart,new Date(2026,month,day).getTime());
   assert.equal(sent.dayEnd-sent.dayStart,hours*hour);
   assert.equal((await stats(sent)).ok,true);
  }
 } finally {if(previousTZ===undefined)delete process.env.TZ;else process.env.TZ=previousTZ;}
 response={ok:false,msg:'rejected'};await page.loadStats();assert.equal(page.data.memberCount,'--');assert.equal(page.data.todayPostCount,'--');
 fail=true;await page.loadStats();assert.equal(page.data.todayPostCount,'--');fail=false;
 response={ok:true,memberCount:2,todayPostCount:4};await page.loadStats();assert.equal(page.data.todayPostCount,4);
 release=true;const stale=page.loadStats();const finishStale=release;release=null;await page.loadStats();finishStale({result:{ok:true,memberCount:9,todayPostCount:99}});await stale;assert.equal(page.data.todayPostCount,4);
 let refreshes=0,lists=0;page.loadStats=async()=>{refreshes++;};page.loadPosts=async()=>{lists++;};page.refreshSessionFlags=async()=>({});
 await page.onShow();await page.onPullDownRefresh();await page.onDeletePost({currentTarget:{dataset:{id:'p'}}});
 assert.equal(refreshes,3);assert.equal(lists,3);
 response={ok:false,msg:'delete rejected'};await page.onDeletePost({currentTarget:{dataset:{id:'p'}}});
 assert.equal(refreshes,3);assert.equal(lists,3);
 console.log('PASS: stats membership/deduplication, 100+ batching, feed visibility/cutoff, local midnight/DST, validation/grace boundaries, start-inclusive/end-exclusive, loading/failure/races and refresh lifecycle');
}

async function ownerRoleTests() {
 reset();
 await auth({action:'bootstrapOwner',isOwner:false,openid:'member'});
 assert.ok(rows.users.every(u=>!Object.hasOwn(u,'isOwner')));
 assert.equal((await auth({action:'getSession',isOwner:false})).user.isOwner,true);
 assert.equal((await auth({action:'getSession'})).isAdmin,true);
 // A stored role must never control a response, even on legacy/canonical/race paths.
 rows.users[0].isOwner=false;
 assert.equal((await auth({action:'bootstrapOwner'})).user.isOwner,true);
 assert.equal((await auth({action:'updateNickname',nickname:'圈主'})).user.isOwner,true);
 const invite=await admin({action:'createInviteCode'});
 actor='member';
 rows.users.push({_id:'legacy',openid:'member',nickname:'旧资料',isOwner:true});
 const joined=await auth({action:'verifyInvite',code:invite.code,isOwner:true,openid:'owner'});
 assert.equal(joined.user.isOwner,false);
 assert.equal(Object.hasOwn(rows.users.find(u=>u._id==='member'),'isOwner'),false);
 assert.equal((await auth({action:'getSession',isOwner:true,openid:'owner'})).user.isOwner,false);
 assert.equal((await auth({action:'getSession'})).isAdmin,false);
 assert.equal((await auth({action:'updateNickname',nickname:'成员',isOwner:true})).user.isOwner,false);
 const before=JSON.stringify(rows);
 const rejected=await post({action:'createPost',text:'forged',images:[],openid:'owner',authorId:'owner',isOwner:true,isAdmin:true,user:{isOwner:true}});
 assert.equal(rejected.ok,false);assert.equal(rejected.msg,'仅圈主可以发布动态');assert.equal(JSON.stringify(rows),before);
 // Existing users and new-user races both return the computed role without persisting it.
 actor='owner';const allowed=await post({action:'createPost',text:'allowed',images:[],openid:'member',isOwner:false});
 assert.equal(allowed.ok,true);assert.equal(rows.posts.find(p=>p._id===allowed.id).authorId,'owner');
 for(const ownerValue of [undefined,'']) {
  if(ownerValue===undefined)delete env.OWNER_OPENID;else env.OWNER_OPENID=ownerValue;
  for(const caller of ['owner','member']) {
   actor=caller;
   const session=await auth({action:'getSession',isOwner:true});
   assert.equal(session.user.isOwner,false);assert.equal(session.isAdmin,false);
   const snapshot=JSON.stringify(rows);
   const denied=await post({action:'createPost',text:'no owner',images:[],isOwner:true,openid:'owner'});
   assert.equal(denied.ok,false);assert.equal(denied.msg,'仅圈主可以发布动态');assert.equal(JSON.stringify(rows),snapshot);
  }
 }
 reset();
 const concurrent=await Promise.all([auth({action:'bootstrapOwner'}),auth({action:'bootstrapOwner'})]);
 assert.ok(concurrent.every(r=>r.user.isOwner===true));assert.equal(rows.users.length,1);assert.equal(Object.hasOwn(rows.users[0],'isOwner'),false);
 actor='member';for(const action of ['createInviteCode','listMembers','silentCutoff'])assert.equal((await admin({action,isOwner:true,openid:'owner'})).ok,false);
 console.log('PASS: owner-only publish/no writes, cloud-context identity/forged roles, owner/member/unconfigured roles, legacy/race paths, rename role and response-only storage');
}

async function ownerUiTests() {
 function fixture(user, depth=1) {
  const app={globalData:{user,openid:user?.openid||''}},toasts=[],navigation=[],requests=[];
  const stack=Array.from({length:depth},()=>({route:'pages/me/index'}));
  const wx={showToast:x=>toasts.push(x.title),switchTab:x=>navigation.push(x.url),navigateBack:x=>navigation.push('back'),navigateTo:x=>navigation.push(x.url),
   getRecorderManager(){throw Error('non-owner initialized recorder');},
   cloud:{callFunction:async args=>{requests.push(args);return {result:{ok:true,members:[]}};}}};
  const context={getApp:()=>app,getCurrentPages:()=>stack,wx,console,Promise,Error,setTimeout,clearTimeout,setInterval,clearInterval};
  const helper={...context,module:{exports:{}}};vm.runInNewContext(fs.readFileSync(`${root}/utils/auth.js`,'utf8'),helper);
  function page(name) {
   let p;vm.runInNewContext(fs.readFileSync(`${root}/pages/${name}/index.js`,'utf8'),{...context,require:id=>id.endsWith('voice-playback')?{stop(){}}:helper.module.exports,Page:x=>p=x});
   p.setData=patch=>Object.assign(p.data,patch);return p;
  }
  let definition;vm.runInNewContext(fs.readFileSync(`${root}/custom-tab-bar/index.js`,'utf8'),{...context,Component:x=>definition=x});
  const tab={data:{...definition.data},...definition.methods,setData(p){Object.assign(this.data,p);}};
  stack[stack.length-1].getTabBar=()=>tab;
  return {app,wx,toasts,navigation,requests,stack,page,tab,definition,helper};
 }
 // Missing and non-boolean roles fail closed, including a not-yet-returned session.
 for(const user of [null,{openid:'member'},{openid:'member',isOwner:false},{openid:'member',isOwner:'true'},{openid:'member',isOwner:1}]) {
  const f=fixture(user);f.definition.lifetimes.attached.call(f.tab);assert.equal(f.tab.data.isOwner,false);
  f.tab.switchTab({currentTarget:{dataset:{url:'/pages/create/index'}}});assert.equal(f.navigation.length,0);
  const create=f.page('create');create.onLoad();await create.onShow();
  create.uploadImages=()=>{throw Error('non-owner uploaded media');};create.uploadVideoBundle=create.uploadImages;create.uploadAudio=create.uploadImages;
  create.data.text='draft';create.data.images=['local.jpg'];await create.submitPost();
  assert.equal(f.requests.length,0);assert.equal(f.navigation.at(-1),'/pages/feed/index');assert.equal(f.toasts.at(-1),'仅圈主可以发布动态');
  assert.equal(f.toasts.filter(t=>t==='仅圈主可以发布动态').length,2); // One tab attempt and one guarded page entry.
  create.onHide();const beforeReentry=f.navigation.length;await create.onShow();assert.equal(f.navigation.length,beforeReentry+1);assert.equal(f.navigation.at(-1),'/pages/feed/index');
  const me=f.page('me');me.goAdmin();assert.equal(f.navigation.at(-1),'/pages/feed/index');
  for(const name of ['admin','members']) {
   const p=f.page(name);p.onLoad();await p.onShow();if(name==='members')await p.loadMembers();
   assert.equal(f.requests.length,0);assert.equal(f.toasts.at(-1),'仅圈主可以管理圈子');assert.equal(f.navigation.at(-1),'/pages/feed/index');
   p.onHide();const before=f.navigation.length;await p.onShow();assert.equal(f.navigation.length,before+1);assert.equal(f.requests.length,0);
  }
 }
 for(const name of ['admin','members']) {
  const f=fixture({openid:'member',isOwner:false},2),p=f.page(name);p.onLoad();await p.onShow();
  assert.equal(f.navigation[0],'back');assert.equal(f.navigation.length,1);assert.equal(f.requests.length,0);
  const failed=fixture({openid:'member',isOwner:false},2);failed.wx.navigateBack=options=>options.fail();failed.page(name).onLoad();assert.equal(failed.navigation[0],'/pages/feed/index');
 }
 const f=fixture({openid:'owner',nickname:'圈主',isOwner:true});
 f.wx.getRecorderManager=()=>({onStart(){},onStop(){},onError(){},onInterruptionBegin(){}});
 const create=f.page('create');create.onLoad();await create.onShow();assert.equal(create.data.currentUser.isOwner,true);assert.ok(create._rm);
 let uploads=0;create.data.text='owner draft';create.uploadImages=async()=>{uploads++;return [];};create.uploadVideoBundle=async()=>({});create.uploadAudio=async()=>'';
 f.wx.showLoading=()=>{};f.wx.hideLoading=()=>{};f.wx.cloud.callFunction=async args=>{f.requests.push(args);return {result:{ok:true,members:[]}};};
 await create.submitPost();assert.equal(uploads,1);assert.equal(f.requests.at(-1).data.action,'createPost');
 // Recheck onShow and submit, even when the page was originally opened by an owner.
 f.app.globalData.user={openid:'member',isOwner:false};await create.onShow();await create.submitPost();assert.equal(uploads,1);
 f.app.globalData.user={openid:'owner',isOwner:true};
 const me=f.page('me');me.getTabBar=()=>f.tab;await me.onShow();me.goAdmin();assert.equal(f.navigation.at(-1),'/pages/admin/index');
 for(const name of ['admin','members']) {
  const p=f.page(name),before=f.requests.length;p.onLoad();await p.onShow();
  assert.equal(f.requests.length-before,name==='members'?1:0);
  f.app.globalData.user={openid:'member',isOwner:false};await p.onShow();assert.equal(f.requests.length-before,name==='members'?1:0);
  f.app.globalData.user={openid:'owner',isOwner:true};
 }
 // Role sync must preserve hidden through both layouts, including a role change while hidden.
 for(const role of [true,false,undefined]) {
  f.app.globalData.user={openid:role===true?'owner':'member',nickname:'名字',isOwner:role};
  await me.onShow();assert.equal(f.tab.data.isOwner,role===true);assert.equal(f.tab.data.hidden,false);
  me.openNicknameSheet();assert.equal(f.tab.data.hidden,true);f.tab.syncSelection();assert.equal(f.tab.data.hidden,true);
  f.definition.pageLifetimes.show.call(f.tab);assert.equal(f.tab.data.hidden,true);
  me.closeNicknameSheet();assert.equal(f.tab.data.hidden,false);
  me.openNicknameSheet();me.onHide();assert.equal(f.tab.data.hidden,false);
 }
 me.openNicknameSheet();f.app.globalData.user={openid:'owner',isOwner:true};f.helper.module.exports.syncTabBar();assert.equal(f.tab.data.isOwner,true);assert.equal(f.tab.data.hidden,true);me.onHide();
 // Successful nickname saves replace the cache with the cloud-computed role for both accounts.
 for(const role of [true,false]) {
  reset();actor=role?'owner':'member';
  rows.users.push({_id:actor,openid:actor,nickname:'旧昵称'});
  if(!role)rows.relations.push({_id:'relation',ownerUserId:'owner',viewerUserId:'member'});
  f.app.globalData.user=(await auth({action:'getSession'})).user;
  f.wx.cloud.callFunction=async args=>({result:await auth(args.data)});
  await me.onShow();me.openNicknameSheet();await me.saveNickname({detail:{value:{nickname:'新昵称'}}});
  assert.equal(f.app.globalData.user.isOwner,role);assert.equal(me.data.user.isOwner,role);assert.equal(f.tab.data.isOwner,role);assert.equal(f.tab.data.hidden,false);
  assert.ok(rows.users.every(u=>!Object.hasOwn(u,'isOwner')));
 }
 // The real app session updates the role only after receiving the cloud user.
 let appDefinition,resolveSession;
 f.wx.cloud.init=()=>{};f.wx.cloud.callFunction=()=>new Promise(resolve=>{resolveSession=resolve;});
 vm.runInNewContext(fs.readFileSync(`${root}/app.js`,'utf8'),{App:x=>appDefinition=x,require:()=>f.helper.module.exports,wx:f.wx,console});
 f.app.globalData=appDefinition.globalData;
 const pending=appDefinition.onLaunch.call(f.app);f.tab.syncSelection();assert.equal(f.tab.data.isOwner,false);
 resolveSession({result:{ok:true,openid:'owner',user:{openid:'owner',isOwner:true}}});await pending;assert.equal(f.app.globalData.user.isOwner,true);assert.equal(f.tab.data.isOwner,true);
 // Feed session refresh must also replace the cached user and sync the tab without touching hidden.
 f.tab.setData({hidden:true});f.wx.cloud.callFunction=async()=>({result:{ok:true,openid:'member',user:{openid:'member',isOwner:false}}});
 const feed=f.page('feed');await feed.refreshSessionFlags();assert.equal(f.app.globalData.user.isOwner,false);assert.equal(feed.data.currentUser.isOwner,false);assert.equal(f.tab.data.isOwner,false);assert.equal(f.tab.data.hidden,true);
 f.wx.cloud.callFunction=async()=>({result:{ok:true,openid:'owner',user:{openid:'owner'}}});await feed.refreshSessionFlags();assert.equal(f.tab.data.isOwner,false);
 // All invite-page cache entry paths keep the cloud role exactly as returned.
 for(const action of ['onShow','submitCode','bootstrapOwner']) {
  const joined=f.page('invite');joined.data.code='CODE';
  f.wx.cloud.callFunction=async()=>({result:{ok:true,openid:'member',user:{openid:'member',isOwner:false}}});await joined[action]();assert.equal(f.app.globalData.user.isOwner,false);
 }
 const tabMarkup=fs.readFileSync(`${root}/custom-tab-bar/index.wxml`,'utf8');assert.ok(tabMarkup.includes('wx:if="{{isOwner === true}}"'));
 assert.ok(fs.readFileSync(`${root}/custom-tab-bar/index.wxss`,'utf8').includes('justify-content: space-around'));
 assert.ok(fs.readFileSync(`${root}/pages/me/index.wxml`,'utf8').includes('wx:if="{{user.isOwner === true}}"'));
 assert.ok(fs.readFileSync(`${root}/pages/feed/index.wxml`,'utf8').includes('暂无新动态，等圈主分享一点日常吧。'));
 console.log('PASS: fail-closed UI/session/cache, page load/show/submit guards before uploads, navigation fallback, owner flows, member data-load blocking and both tabBar sheet layouts');
}

async function audioDurationTests() {
 reset();
 rows.users.push({_id:'owner',openid:'owner',nickname:'圈主'},{_id:'member',openid:'member',nickname:'圈友'});
 rows.relations.push({_id:'r',ownerUserId:'owner',viewerUserId:'member'});
 const created=[];
 for(const duration of [1,12,60]) {
  const result=await post({action:'createPost',text:'voice',images:[],audioFileId:'cloud://env/voice.aac',audioDuration:duration,openid:'member',authorId:'member'});
  assert.equal(result.ok,true);const saved=rows.posts.find(p=>p._id===result.id);
  assert.equal(saved.audioDuration,duration);assert.equal(saved.audio,'cloud://env/voice.aac');assert.equal(saved.authorId,'owner');
  assert.deepEqual(Object.keys(saved).sort(),['_id','authorId','text','images','audio','audioDuration','video','videoThumb','liveMotion','createdAt'].sort());
  created.push({id:result.id,duration});
 }
 rows.posts.push({_id:'legacy-voice',authorId:'owner',text:'legacy',images:[],audio:'cloud://env/legacy.aac',createdAt:'2026-01-01T00:00:00.000Z'});
 const beforeReads=JSON.stringify(rows);actor='member';
 const listed=await post({action:'listPosts'});assert.equal(listed.ok,true);
 for(const item of created) {
  assert.equal(listed.data.find(p=>p._id===item.id).audioDuration,item.duration);
  const detail=await post({action:'getPostDetail',postId:item.id});assert.equal(detail.post.audioDuration,item.duration);
 }
 assert.ok(!Object.hasOwn(listed.data.find(p=>p._id==='legacy-voice'),'audioDuration'));
 const oldDetail=await post({action:'getPostDetail',postId:'legacy-voice'});assert.ok(!Object.hasOwn(oldDetail.post,'audioDuration'));assert.equal(JSON.stringify(rows),beforeReads);
 actor='owner';
 const invalidDurations=[{},... [undefined,null,NaN,Infinity,-Infinity,0,-1,61,1.5,'12','',true,{},[]].map(audioDuration=>({audioDuration}))];
 for(const durationPayload of invalidDurations) {
  const before=JSON.stringify(rows);
  const rejected=await post({action:'createPost',text:'voice',images:[],audioFileId:'cloud://env/voice.aac',...durationPayload});
  assert.equal(rejected.ok,false);assert.equal(typeof rejected.msg,'string');assert.ok(rejected.msg);assert.equal(JSON.stringify(rows),before);
 }
 for(const audioPayload of [{},{audioFileId:''}]) {
  for(const audioDuration of [undefined,12,0,61,1.5,'12',NaN,Infinity]) {
   const result=await post({action:'createPost',text:'no voice',images:[],...audioPayload,audioDuration});assert.equal(result.ok,true);
   const saved=rows.posts.find(p=>p._id===result.id);assert.equal(saved.audio,'');assert.ok(!Object.hasOwn(saved,'audioDuration'));
  }
 }
 // Duration and other input getters must not be touched before the existing owner rejection.
 for(const owner of ['owner',undefined,'']) {
  env.OWNER_OPENID=owner;actor='member';let reads=0;
  const payload={action:'createPost',openid:'owner',isOwner:true};
  for(const key of ['text','images','audioFileId','audioDuration'])Object.defineProperty(payload,key,{get(){reads++;throw Error('input read before owner check');}});
  const before=JSON.stringify(rows),queries=queryCalls.length;
  const rejected=await post(payload);assert.equal(rejected.ok,false);assert.equal(rejected.msg,'仅圈主可以发布动态');assert.equal(reads,0);assert.equal(queryCalls.length,queries);assert.equal(JSON.stringify(rows),before);
 }
 reset();
 console.log('PASS: audioDuration integer/range validation before writes, conditional storage, cloud-context author, owner check before input access, unchanged list/detail passthrough and no legacy migration');
}

async function legacyLiveDisplayTests() {
 reset();
 rows.users.push({_id:'owner',openid:'owner',nickname:'圈主'},{_id:'member',openid:'member',nickname:'圈友'});
 rows.relations.push({_id:'r',ownerUserId:'owner',viewerUserId:'member'});
 rows.posts.push({_id:'legacy-live',authorId:'owner',text:'old live post',images:['cloud://env/poster.jpg'],liveMotion:'cloud://env/motion.mp4',createdAt:'2026-01-01T00:00:00.000Z'});
 actor='member';
 const before=JSON.stringify(rows),toasts=[];
 let missingMedia=false;
 function client(name) {
  let page;
  const wx={showLoading(){},hideLoading(){},showNavigationBarLoading(){},hideNavigationBarLoading(){},showToast:x=>toasts.push(x.title),
   cloud:{callFunction:async({name,data})=>{
    const result=await (name==='post'?post:auth)(data);
    return {result:missingMedia && name==='post'?{...result,mediaUrls:{}}:result};
   }}};
  vm.runInNewContext(fs.readFileSync(`${root}/pages/${name}/index.js`,'utf8'),{
   Page:x=>page=x,require:id=>id.endsWith('/time')?require(`${root}/utils/time`):{},wx,console
  });
  page.setData=patch=>Object.assign(page.data,patch);return page;
 }
 const feed=client('feed'),detail=client('post');detail.data.postId='legacy-live';
 for(const missing of [false,true]) {
  missingMedia=missing;
  await feed.loadPosts();await detail.loadDetail();
  assert.equal(feed.data.posts.length,1);assert.equal(detail.data.post._id,'legacy-live');
  for(const rendered of [feed.data.posts[0],detail.data]) {
   assert.equal(rendered.hasLive,true);
   assert.equal(rendered.livePosterUrl,missing?'':'https://media/cloud://env/poster.jpg');
   assert.equal(rendered.liveMotionUrl,missing?'':'https://media/cloud://env/motion.mp4');
   assert.equal(rendered.showVideoOnly,false);
  }
 }
 assert.equal(toasts.length,0);assert.equal(JSON.stringify(rows),before);
 assert.ok(fs.readFileSync(`${root}/pages/feed/index.wxml`,'utf8').includes('wx:if="{{item.hasLive && item.liveMotionUrl}}"'));
 assert.ok(fs.readFileSync(`${root}/pages/post/index.wxml`,'utf8').includes('wx:if="{{hasLive && liveMotionUrl}}"'));
 console.log('PASS: legacy live feed/detail poster and motion URL mapping, missing media safety, read-only compatibility');
}

async function voiceDraftTests() {
 function fixture() {
  let page, now=100000, bytes=16, unreadable=false, uploadResult='cloud://env/voice.aac', uploadError;
  const events={},toasts=[],errors=[],requests=[],timers=new Map();let timerId=0,starts=0,stops=0,playbackStops=0,permission='granted',settingCallback,authorization;
  const recorder={onStart:fn=>events.start=fn,onStop:fn=>events.stop=fn,onError:fn=>events.error=fn,onInterruptionBegin:fn=>events.interrupt=fn,
   start:()=>starts++,stop:()=>stops++};
  const playback={stop:()=>playbackStops++,readDuration:()=>({promise:Promise.resolve(2),cancel(){}})};
  const wx={getRecorderManager:()=>recorder,showToast:x=>toasts.push(x.title),showModal:x=>events.modal=x,openSetting:()=>events.opened=true,
   getSetting:options=>{if(permission==='deferred')settingCallback=options.success;else options.success({authSetting:permission==='new'?{}:{'scope.record':permission==='granted'}});},
   authorize:options=>authorization=options,
   getFileSystemManager:()=>({stat:options=>{assert.ok(options.path);assert.equal(options.recursive,false);options.success({stats:{size:bytes}});},readFile:options=>{assert.ok(options.filePath);if(unreadable)options.fail({errMsg:'read failed',errCode:9});else options.success({data:new ArrayBuffer(bytes)});}}),
   showLoading(){},hideLoading(){},switchTab(){},chooseMedia:options=>events.choose=options,
   cloud:{uploadFile:async()=>{if(uploadError)throw uploadError;return {fileID:uploadResult};},callFunction:async args=>{requests.push(args);return {result:{ok:true}};}}};
  class Clock extends Date { static now(){return now;} }
  vm.runInNewContext(fs.readFileSync(`${root}/pages/create/index.js`,'utf8'),{Page:x=>page=x,require:id=>id.endsWith('voice-playback')?playback:{ensureOwner:()=>true,ensureAuthed:async()=>({isOwner:true})},wx,
   console:{error:(...args)=>errors.push(args)},Date:Clock,Promise,Error,ArrayBuffer,
   setInterval:fn=>{timers.set(++timerId,fn);return timerId;},clearInterval:id=>timers.delete(id)});
  page.setData=patch=>Object.assign(page.data,patch);page.onLoad();
  return {page,events,toasts,errors,requests,timers,wx,playback,
   get starts(){return starts;},get stops(){return stops;},get playbackStops(){return playbackStops;},get settingCallback(){return settingCallback;},get authorization(){return authorization;},
   permission:value=>permission=value,bytes:value=>bytes=value,unreadable:()=>unreadable=true,upload:value=>{uploadResult=value;uploadError=undefined;},uploadError:()=>uploadError={errMsg:'network down',errCode:12},advance:value=>now+=value};
 }
 // Device pickers validate recording limits; the simulator stub alone cannot catch invalid options.
 const videoChoice=fixture();videoChoice.page.data.images=['old.jpg'];videoChoice.page.chooseVideo();
 const videoOptions=videoChoice.events.choose;
 assert.equal(videoOptions.count,1);assert.deepEqual(Array.from(videoOptions.mediaType),['video']);
 assert.deepEqual(Array.from(videoOptions.sourceType),['album','camera']);assert.equal(videoOptions.camera,'back');
 assert.ok(Number.isFinite(videoOptions.maxDuration) && videoOptions.maxDuration>=3 && videoOptions.maxDuration<=60);assert.equal(videoOptions.maxDuration,60);
 videoOptions.success({tempFiles:[{tempFilePath:'selected.mp4',thumbTempFilePath:'selected.jpg',duration:5000}]});
 assert.equal(videoChoice.page.data.videoTempPath,'selected.mp4');assert.equal(videoChoice.page.data.videoThumbTempPath,'selected.jpg');
 assert.equal(videoChoice.page.data.images.length,0);assert.equal(videoChoice.toasts.length,0);assert.equal(videoChoice.errors.length,0);
 const cancelVideo=fixture();cancelVideo.page.data.text='keep draft';cancelVideo.page.data.images=['keep.jpg'];
 const cancelDraft=JSON.stringify(cancelVideo.page.data);cancelVideo.page.chooseVideo();cancelVideo.events.choose.fail({errMsg:'chooseMedia:fail cancel'});
 assert.equal(cancelVideo.toasts.length,0);assert.equal(cancelVideo.errors.length,0);assert.equal(JSON.stringify(cancelVideo.page.data),cancelDraft);
 const failedVideo=fixture();failedVideo.page.data.text='keep draft';failedVideo.page.data.images=['keep.jpg'];
 const failedDraft=JSON.stringify(failedVideo.page.data);failedVideo.page.chooseVideo();failedVideo.events.choose.fail({errMsg:'chooseMedia:fail permission denied',errCode:42});
 assert.deepEqual(failedVideo.toasts,['视频选择失败，请重试']);assert.equal(failedVideo.errors.length,1);
 assert.equal(failedVideo.errors[0][0],'[video:choose]');assert.equal(failedVideo.errors[0][1].errMsg,'chooseMedia:fail permission denied');assert.equal(failedVideo.errors[0][1].errCode,42);
 assert.equal(JSON.stringify(failedVideo.page.data),failedDraft);
 const thrownVideo=fixture();const thrownDraft=JSON.stringify(thrownVideo.page.data);
 thrownVideo.wx.chooseMedia=()=>{const error=new Error('native picker unavailable');error.errCode=43;throw error;};
 assert.doesNotThrow(()=>thrownVideo.page.chooseVideo());assert.deepEqual(thrownVideo.toasts,['视频选择失败，请重试']);assert.equal(thrownVideo.errors.length,1);
 assert.equal(thrownVideo.errors[0][0],'[video:choose]');assert.equal(thrownVideo.errors[0][1].errMsg,'native picker unavailable');assert.equal(thrownVideo.errors[0][1].errCode,43);
 assert.equal(JSON.stringify(thrownVideo.page.data),thrownDraft);
 console.log('PASS: video picker options (3–60s, album/camera, back camera), success, silent cancel, failure toast/log and synchronous exception');
 // Exercise each supported publishing path through the real selection/recording and upload methods.
 for(const kind of ['text','image','video','voice']) {
  const f=fixture(),uploads=[];
  f.wx.cloud.uploadFile=async options=>{uploads.push(options.filePath);return {fileID:`cloud://env/${options.filePath}`};};
  if(kind==='text')f.page.onTextInput({detail:{value:' text only '}});
  if(kind==='image') {
   f.page.setData({videoTempPath:'old.mp4',videoThumbTempPath:'old.jpg',videoDurationSec:5});
   f.page.chooseImages();f.events.choose.success({tempFiles:[{tempFilePath:'photo.jpg'}]});
   assert.equal(f.page.data.videoTempPath,'');assert.equal(f.page.data.videoThumbTempPath,'');assert.equal(f.page.data.videoDurationSec,0);
  }
  if(kind==='video') {
   f.page.setData({images:['old.jpg']});f.page.chooseVideo();
   f.events.choose.success({tempFiles:[{tempFilePath:'video.mp4',thumbTempFilePath:'thumb.jpg',duration:5000}]});
   assert.equal(f.page.data.images.length,0);
  }
  if(kind==='voice') {
   f.page.startRecord();f.events.start();f.page.stopRecord();await f.events.stop({duration:12000,tempFilePath:'voice.aac'});
  }
  await f.page.submitPost();assert.equal(f.requests.length,1,kind);
  const request=f.requests[0];assert.equal(request.name,'post');assert.equal(request.data.action,'createPost');
  assert.ok(Object.keys(request.data).every(key=>!/live/i.test(key)),kind);
  assert.deepEqual(Object.keys(request.data).sort(),['action','text','images','audioFileId','videoFileId','videoThumbFileId',...(kind==='voice'?['audioDuration']:[])].sort());
  assert.equal(request.data.text,kind==='text'?'text only':'');
  assert.deepEqual(Array.from(request.data.images),kind==='image'?['cloud://env/photo.jpg']:[]);
  assert.equal(request.data.videoFileId,kind==='video'?'cloud://env/video.mp4':'');
  assert.equal(request.data.videoThumbFileId,kind==='video'?'cloud://env/thumb.jpg':'');
  assert.equal(request.data.audioFileId,kind==='voice'?'cloud://env/voice.aac':'');
  if(kind==='voice')assert.equal(request.data.audioDuration,12);
  assert.deepEqual(uploads,({text:[],image:['photo.jpg'],video:['video.mp4','thumb.jpg'],voice:['voice.aac']})[kind]);
  assert.equal(f.page.data.text,'');assert.equal(f.page.data.images.length,0);assert.equal(f.page.data.videoTempPath,'');assert.equal(f.page.data.audioTempPath,'');
 }
 const markup=fs.readFileSync(`${root}/pages/create/index.wxml`,'utf8');
 assert.ok(!/实况|live/i.test(markup));assert.ok(markup.includes('图片（可多张，与下方视频互斥）'));assert.ok(markup.includes('catchtap="removeImage"'));
 console.log('PASS: text/image/video/voice create requests omit all live fields, normal uploads/reset, image/video mutual exclusion, no live publishing UI');
 const gallery=fixture();gallery.page.data.images=['same.jpg','middle.jpg','same.jpg'];
 gallery.page.removeImage({currentTarget:{dataset:{index:1}}});assert.deepEqual(Array.from(gallery.page.data.images),['same.jpg','same.jpg']);
 gallery.page.removeImage({currentTarget:{dataset:{index:0}}});assert.deepEqual(Array.from(gallery.page.data.images),['same.jpg']);
 gallery.page.chooseImages();assert.equal(gallery.events.choose.count,8);gallery.events.choose.success({tempFiles:[{tempFilePath:'again.jpg'}]});assert.deepEqual(Array.from(gallery.page.data.images),['same.jpg','again.jpg']);
 const released=fixture();released.permission('deferred');released.page.startRecord();released.page.stopRecord();released.settingCallback({authSetting:{'scope.record':true}});assert.equal(released.starts,0);assert.equal(released.page.data.voiceState,'idle');
 const first=fixture();first.permission('new');first.page.startRecord();first.page.stopRecord();first.authorization.success();assert.equal(first.starts,0);assert.ok(first.toasts.includes('已授权，请重新按住说话'));
 const denied=fixture();denied.permission('denied');denied.page.startRecord();assert.equal(denied.starts,0);denied.events.modal.success({confirm:true});assert.equal(denied.events.opened,true);assert.equal(denied.page.data.voiceState,'failed');
 const late=fixture();late.page.startRecord();assert.equal(late.page.data.recording,false);late.page.stopRecord();late.events.start();assert.equal(late.stops,1);assert.equal(late.page.data.recording,false);await late.events.stop({duration:100,tempFilePath:'short.aac'});assert.equal(late.page.data.audioTempPath,'');
 const short=fixture();short.page.data.audioTempPath='stale.aac';short.page.startRecord();assert.equal(short.page.data.audioTempPath,'');short.events.start();short.page.stopRecord();await short.events.stop({duration:999,tempFilePath:'short.aac'});assert.equal(short.page.data.voiceState,'failed');assert.equal(short.toasts.at(-1),'说话时间太短');
 short.page.data.text='other content';await short.page.submitPost();assert.equal(short.requests.length,0);short.page.discardAudio();await short.page.submitPost();assert.equal(short.requests.length,1);assert.ok(!Object.hasOwn(short.requests[0].data,'audioDuration'));
 const failed=fixture();failed.page.data.audioTempPath='stale.aac';failed.page.startRecord();failed.events.error({errMsg:'mic denied',errCode:42});assert.equal(failed.page.data.audioTempPath,'');assert.equal(failed.page.data.voiceState,'failed');assert.equal(failed.errors[0][1].errCode,42);failed.page.data.text='text';await failed.page.submitPost();assert.equal(failed.requests.length,0);
 // A release/cancel of a retry must not clear the previous failure gate.
 failed.permission('deferred');failed.page.startRecord();failed.page.stopRecord();failed.settingCallback({authSetting:{'scope.record':true}});await failed.page.submitPost();assert.equal(failed.requests.length,0);
 for(const invalid of ['empty','unreadable','missing']) {
  const f=fixture();if(invalid==='empty')f.bytes(0);if(invalid==='unreadable')f.unreadable();
  f.page.startRecord();f.events.start();f.page.stopRecord();await f.events.stop({duration:1200,tempFilePath:invalid==='missing'?'':'voice.aac'});
  assert.equal(f.page.data.audioTempPath,'');assert.equal(f.page.data.voiceState,'failed');f.page.data.text='text';await f.page.submitPost();assert.equal(f.requests.length,0);
 }
 const success=fixture();success.page.startRecord();success.events.start();assert.equal(success.page.data.recording,true);assert.equal(success.playbackStops,2);success.advance(8000);[...success.timers.values()][0]();assert.equal(success.page.data.recordingElapsed,'08');
 success.page.stopRecord();assert.equal(success.timers.size,0);await success.events.stop({duration:12000,tempFilePath:'voice.aac'});assert.equal(success.page.data.voiceState,'ready');assert.equal(success.page.data.audioDurationSec,12);
 await success.page.submitPost();assert.equal(success.requests.length,1);assert.equal(success.requests[0].data.audioFileId,'cloud://env/voice.aac');assert.equal(success.requests[0].data.audioDuration,12);assert.ok(!('audioDurationSec' in success.requests[0].data));assert.equal(success.page.data.voiceState,'idle');
 for(const [milliseconds,seconds] of [[1000,1],[1499,1],[1500,2],[12499,12],[12500,13],[59999,60],[65000,60]]) {
  const f=fixture();f.page.startRecord();f.events.start();f.page.stopRecord();await f.events.stop({duration:milliseconds,tempFilePath:'voice.aac'});
  assert.equal(f.page.data.audioDurationSec,seconds);await f.page.submitPost();assert.equal(f.requests[0].data.audioDuration,seconds);
 }
 const withoutVoice=fixture();withoutVoice.page.data.text='no voice';withoutVoice.page.data.audioDurationSec=12;await withoutVoice.page.submitPost();assert.ok(!Object.hasOwn(withoutVoice.requests[0].data,'audioDuration'));
 for(const invalidDuration of [undefined,NaN,Infinity,0,61,1.5,'12']) {
  const f=fixture();f.page.data.audioTempPath='voice.aac';f.page.data.voiceState='ready';f.page.data.audioDurationSec=invalidDuration;await f.page.submitPost();assert.equal(f.requests.length,0);
 }
 const limit=fixture();limit.page.startRecord();limit.events.start();limit.advance(60000);[...limit.timers.values()][0]();assert.equal(limit.stops,1);assert.equal(limit.timers.size,0);
 for(const reason of ['hide','interrupt']) {
  const f=fixture();f.page.startRecord();f.events.start();if(reason==='hide')f.page.onHide();else f.events.interrupt();await f.events.stop({duration:5000,tempFilePath:'interrupted.aac'});assert.equal(f.stops,1);assert.equal(f.page.data.audioTempPath,'');assert.equal(f.timers.size,0);assert.equal(f.page.data.voiceState,'failed');
 }
 const hidden=fixture();hidden.permission('deferred');hidden.page.startRecord();hidden.page.onHide();hidden.settingCallback({authSetting:{'scope.record':true}});assert.equal(hidden.starts,0);
 // Validation and decoder callbacks cannot resurrect an explicitly cleared or failed recording.
 const processing=fixture();let resolveMetadata;processing.playback.readDuration=()=>({promise:new Promise(resolve=>resolveMetadata=resolve),cancel(){}});
 processing.page.startRecord();processing.events.start();processing.page.stopRecord();const pending=processing.events.stop({duration:3000,tempFilePath:'voice.aac'});
 while(!resolveMetadata)await Promise.resolve();processing.page.data.text='text';await processing.page.submitPost();assert.equal(processing.requests.length,0);processing.events.error({errMsg:'late failure',errCode:1});resolveMetadata(3);await pending;assert.equal(processing.page.data.audioTempPath,'');assert.equal(processing.page.data.voiceState,'failed');
 for(const result of ['throws','',undefined,'https://invalid','cloud://no-path']) {
  const f=fixture();f.page.startRecord();f.events.start();f.page.stopRecord();await f.events.stop({duration:2000,tempFilePath:'voice.aac'});f.page.data.text='keep draft';
  if(result==='throws')f.uploadError();else f.upload(result);
  await f.page.submitPost();assert.equal(f.requests.length,0);assert.equal(f.page.data.text,'keep draft');assert.equal(f.page.data.audioTempPath,'voice.aac');assert.equal(f.page.data.submitting,false);assert.ok(f.toasts.at(-1).includes('语音上传失败'));
  f.upload('cloud://env/retry.aac');await f.page.submitPost();assert.equal(f.requests.length,1);
 }
 const lostFile=fixture();lostFile.page.startRecord();lostFile.events.start();lostFile.page.stopRecord();await lostFile.events.stop({duration:2000,tempFilePath:'voice.aac'});lostFile.unreadable();await lostFile.page.submitPost();assert.equal(lostFile.requests.length,0);assert.equal(lostFile.page.data.voiceState,'failed');
 console.log('PASS: image index removal/re-add, permission/release/onStart races, short/stale/invalid voice, failure recovery gate, elapsed/60s, hide/interruption, async validation, upload rejection and retry drafts');
}

async function voicePlaybackTests() {
 const contexts=[],options=[],errors=[],timers=new Map();let timerId=0;
 const wx={setInnerAudioOption:option=>{options.push(option);option.success();},createInnerAudioContext(){
  const handlers={};const context={duration:0,destroyed:false,playing:false,handlers,
   onPlay:fn=>handlers.play=fn,onPause:fn=>handlers.pause=fn,onEnded:fn=>handlers.ended=fn,onError:fn=>handlers.error=fn,onCanplay:fn=>handlers.canplay=fn,onTimeUpdate:fn=>handlers.time=fn,
   play(){this.playing=true;handlers.play();},pause(){this.playing=false;handlers.pause();},stop(){this.playing=false;},destroy(){this.destroyed=true;}};
  contexts.push(context);return context;
 }};
 const sandbox={module:{exports:{}},wx,console:{error:(...args)=>errors.push(args)},Promise,Error,Set,Map,
  setInterval:fn=>{timers.set(++timerId,fn);return timerId;},clearInterval:id=>timers.delete(id),setTimeout:fn=>{timers.set(++timerId,fn);return timerId;},clearTimeout:id=>timers.delete(id)};
 vm.runInNewContext(fs.readFileSync(`${root}/utils/voice-playback.js`,'utf8'),sandbox);const playback=sandbox.module.exports,states=[];const unsubscribe=playback.subscribe(state=>states.push(state));
 const pendingPlay=playback.toggle('one','https://one');const switchedPlay=playback.toggle('two','https://two');await Promise.all([pendingPlay,switchedPlay]);assert.equal(contexts.length,1);assert.equal(contexts[0].src,'https://two');assert.equal(states.at(-1).key,'two');assert.equal(states.at(-1).status,'playing');assert.equal(options[0].obeyMuteSwitch,false);
 await playback.toggle('two','https://two');assert.equal(states.at(-1).status,'paused');await playback.toggle('two','https://two');assert.equal(states.at(-1).status,'playing');playback.stop();assert.equal(contexts[0].playing,false);assert.equal(states.at(-1).key,'');
 const canceledPlay=playback.toggle('cancel-before-play','https://canceled');playback.stop();await canceledPlay;assert.equal(contexts[0].playing,false);
 const one=playback.readDuration('https://duration-one'),two=playback.readDuration('https://duration-two');assert.equal(contexts.length,2);contexts[1].duration=12;contexts[1].handlers.canplay();assert.equal(await one.promise,12);assert.equal(contexts[1].destroyed,true);assert.equal(contexts.length,3);contexts[2].duration=3;contexts[2].handlers.time();assert.equal(await two.promise,3);assert.equal(contexts[2].destroyed,true);assert.equal(timers.size,0);
 const cached=playback.readDuration('https://duration-one');assert.equal(await cached.promise,12);assert.equal(contexts.length,3);
 const bad=playback.readDuration('https://bad');const rejected=assert.rejects(bad.promise,/语音时长暂不可用/);contexts[3].handlers.error({errMsg:'decoder',errCode:4});await rejected;assert.equal(contexts[3].destroyed,true);assert.equal(timers.size,0);
 const canceled=playback.readDuration('https://cancel'),queued=playback.readDuration('https://queued');const canceledCheck=assert.rejects(canceled.promise,/取消/),queuedCheck=assert.rejects(queued.promise,/取消/);queued.cancel();canceled.cancel();await Promise.all([canceledCheck,queuedCheck]);assert.equal(contexts[4].destroyed,true);assert.equal(contexts.length,5);assert.equal(timers.size,0);
 const timeout=playback.readDuration('https://timeout');const timeoutCheck=assert.rejects(timeout.promise,/语音时长暂不可用/);[...timers.values()].at(-1)();await timeoutCheck;assert.equal(contexts[5].destroyed,true);assert.equal(timers.size,0);
 // Exercise reusable component behavior, including old posts with no duration or failed URL resolution.
 let definition;vm.runInNewContext(fs.readFileSync(`${root}/components/voice-bar/index.js`,'utf8'),{Component:x=>definition=x,require:()=>playback,console});
 function component(src,duration=0) {
  const events=[];const c={data:{...definition.data,src,duration,removable:false,disabled:false},...definition.methods,setData(patch){Object.assign(this.data,patch);},triggerEvent:name=>events.push(name),events};
  definition.lifetimes.attached.call(c);return c;
 }
 const contextCountBeforeBars=contexts.length;
 const old=component('https://old');assert.equal(old.data.status,'ready');assert.equal(old.data.label,'');assert.equal(contexts.length,contextCountBeforeBars);assert.ok(!('width' in old.data));
 await old.toggleVoice();contexts[0].duration=12;contexts[0].handlers.canplay();assert.equal(old.data.label,'12″');assert.equal(old.data.playing,true);
 const missing=component('');assert.equal(missing.data.label,'语音暂不可播放');assert.ok(!missing.data.label.includes('0″'));
 const preview=component('local.aac',60);assert.equal(preview.data.label,'60″');assert.ok(!('width' in preview.data));await preview.toggleVoice();assert.equal(contexts[0].src,'local.aac');assert.equal(old.data.playing,false);assert.equal(preview.data.playing,true);preview.removeVoice();assert.equal(contexts[0].playing,false);assert.ok(preview.events.includes('remove'));
 const stored=[];
 for(const duration of [1,12,60]) {
  const count=contexts.length;const bar=component(`https://stored-${duration}`,duration);stored.push(bar);
  assert.equal(bar.data.label,`${duration}″`);assert.equal(bar.data.status,'ready');assert.equal(contexts.length,count);
 }
 const invalid=[];
 for(const duration of [0,61,-1,1.5,'12',NaN,Infinity,null]) {
  const count=contexts.length;const bar=component(`https://invalid-${invalid.length}`,duration);invalid.push(bar);
  assert.equal(bar.data.label,'');assert.equal(bar.data.status,'ready');assert.equal(contexts.length,count);
 }
 // A stored duration wins over both an existing cache entry and later real playback readings.
 const priority=component('https://old',7);assert.equal(priority.data.label,'7″');await priority.toggleVoice();contexts[0].duration=18.7;contexts[0].handlers.canplay();contexts[0].handlers.time();assert.equal(priority.data.label,'7″');assert.equal(old.data.label,'19″');
 definition.pageLifetimes.hide.call(priority);definition.pageLifetimes.show.call(priority);assert.equal(priority.data.label,'7″');
 const pending=component('https://hidden');definition.pageLifetimes.hide.call(pending);definition.pageLifetimes.show.call(pending);assert.equal(pending.data.label,'');await pending.toggleVoice();contexts[0].duration=5;contexts[0].handlers.time();assert.equal(pending.data.label,'5″');
 // Old posts stay playable without a stored duration or a pre-playback metadata request.
 const unknown=component('https://unknown'),twin=component('https://unknown');assert.equal(unknown.data.label,'');assert.equal(twin.data.label,'');assert.ok(!unknown.events.includes('error'));
 contexts[0].duration=0;await unknown.toggleVoice();assert.equal(contexts[0].src,'https://unknown');assert.equal(unknown.data.playing,true);assert.equal(unknown.data.label,'');
 contexts[0].duration=12.4;contexts[0].handlers.canplay();assert.equal(unknown.data.label,'13″');assert.equal(twin.data.label,'13″');assert.ok(!('width' in unknown.data));
 contexts[0].duration=26;contexts[0].handlers.time();assert.equal(unknown.data.label,'26″');assert.equal(twin.data.label,'26″');assert.equal(playback.getDuration('https://unknown'),26);
 const contextCount=contexts.length;const cachedTwin=component('https://unknown');assert.equal(cachedTwin.data.label,'26″');assert.equal(contexts.length,contextCount);
 await unknown.toggleVoice();assert.equal(unknown.data.playing,false);assert.equal(unknown.data.label,'26″');await unknown.toggleVoice();assert.equal(unknown.data.playing,true);
 contexts[0].handlers.error({errMsg:'actual playback failed',errCode:10003});assert.equal(unknown.data.status,'error');assert.equal(unknown.data.label,'语音暂不可播放');assert.equal(unknown.data.playing,false);assert.ok(unknown.events.includes('error'));assert.equal(twin.data.label,'26″');
 // A late metadata success cannot hide a real playback error; tapping retries playback directly.
 const lateMetadata=playback.readDuration('https://unknown');const lateReader=contexts.at(-1);lateReader.duration=26;lateReader.handlers.canplay();await lateMetadata.promise;assert.equal(unknown.data.label,'语音暂不可播放');
 await unknown.toggleVoice();assert.equal(unknown.data.playing,true);assert.equal(unknown.data.label,'26″');
 const eager=component('https://eager');await eager.toggleVoice();assert.equal(eager.data.playing,true);assert.equal(eager.data.label,'');
 const markup=fs.readFileSync(`${root}/components/voice-bar/index.wxml`,'utf8');assert.ok(!/[\p{Extended_Pictographic}\uFE0F▶Ⅱ]/u.test(markup));assert.ok(!markup.includes('play-icon'));assert.ok(!markup.includes('style="width:'));assert.ok(markup.includes('暂停语音'));assert.ok(!markup.includes("disabled || status === 'loading'"));
 assert.ok(fs.readFileSync(`${root}/pages/feed/index.wxml`,'utf8').includes('duration="{{item.audioDuration}}"'));
 assert.ok(fs.readFileSync(`${root}/pages/post/index.wxml`,'utf8').includes('duration="{{post.audioDuration}}"'));
 for(const c of [old,missing,preview,priority,pending,unknown,twin,cachedTwin,eager,...stored,...invalid])definition.lifetimes.detached.call(c);unsubscribe();assert.equal(timers.size,0);
 console.log('PASS: one shared player/mute option, metadata reader cleanup, stored duration shown immediately without metadata and takes priority, invalid/legacy duration playback/cache fallback, errors, full-width waveform and lifecycle');
}

async function run(){
 reset();delete env.OWNER_OPENID;assert.equal((await admin({action:'createInviteCode'})).ok,false);assert.equal((await auth({action:'bootstrapOwner'})).ok,false);
 env.OWNER_OPENID='owner';actor='stranger';assert.equal((await auth({action:'bootstrapOwner'})).ok,false);assert.equal((await post({action:'createPost',text:'x',images:[]})).ok,false);
 actor='owner';await Promise.all([auth({action:'bootstrapOwner'}),auth({action:'bootstrapOwner'})]);assert.equal(rows.users.length,1);assert.equal(rows.users[0]._id,'owner');
 assert.equal((await auth({action:'verifyInvite',code:123})).ok,false);
 for(const payload of [{text:12,images:[]},{text:'x'.repeat(1001),images:[]},{text:'',images:[]},{text:'ok',images:['https://evil']},{text:'ok',images:[],audioFileId:null},{text:'ok',images:[],liveMotionFileId:'cloud://env/a'}])assert.equal((await post({action:'createPost',...payload})).ok,false);
 const generated=await admin({action:'createInviteCode'});assert.match(generated.code,/^[A-HJ-NP-Z2-9]{12}$/);assert.ok(Date.parse(generated.expiresAt)>Date.now());
 actor='member';const redeemed=await Promise.all([auth({action:'verifyInvite',code:generated.code}),auth({action:'verifyInvite',code:generated.code})]);assert.equal(redeemed.filter(x=>x.ok).length,1);assert.equal(rows.relations.length,1);assert.ok(rows.users.some(x=>x._id==='member'));
 rows.inviteCodes.push({_id:'expired',code:'EXPIRED',used:false,createdBy:'owner',expiresAt:'2020-01-01T00:00:00.000Z'});assert.equal((await auth({action:'verifyInvite',code:'EXPIRED'})).ok,false);
 rows.posts.push({_id:'p',authorId:'owner',text:'x',images:[],createdAt:'2026-01-01T00:00:00.000Z'});
 for(const content of ['', ' '.repeat(4),'x'.repeat(501),123])assert.equal((await post({action:'addComment',postId:'p',content})).ok,false);
 assert.equal((await post({action:'addComment',postId:'p',content:' hi '})).ok,true);assert.equal(rows.comments[0].content,'hi');
 await Promise.all([post({action:'toggleLike',postId:'p'}),post({action:'toggleLike',postId:'p'})]);assert.equal(rows.likes.length,1);assert.equal(rows.likes[0]._id,'p_member');
 assert.equal((await post({action:'toggleLike',postId:'p'})).liked,false);assert.equal(rows.likes.length,0);
 reset();actor='member';rows.relations.push({_id:'r',ownerUserId:'owner',viewerUserId:'member',canViewUntil:'2026-01-01T00:00:00.000Z'});
 for(let i=0;i<55;i++)rows.posts.push({_id:`hidden${i}`,authorId:'owner',text:'hidden',images:['cloud://env/secret'],createdAt:'2026-02-01T00:00:00.000Z'});
 for(let i=0;i<45;i++)rows.posts.push({_id:`p${String(i).padStart(2,'0')}`,authorId:'owner',text:'visible',images:Array.from({length:9},(_,j)=>`cloud://env/${i}-${j}`),createdAt:'2026-01-01T00:00:00.000Z'});
 for(let i=0;i<125;i++){rows.likes.push({_id:`l${i}`,postId:'p44',userId:`u${i}`});rows.comments.push({_id:`c${i}`,postId:'p44',userId:`u${i}`,content:'c',createdAt:'2026-01-01T00:00:00.000Z'});rows.users.push({_id:`u${i}`,openid:`u${i}`,nickname:'N'});}
 let page=await post({action:'listPosts'});assert.equal(page.data.length,20);assert.equal(page.data[0].likeCount,125);assert.equal(page.data[0].commentCount,125);assert.ok(mediaCalls.every(x=>x.length<=50));assert.ok(!Object.keys(page.mediaUrls).includes('cloud://env/secret'));
 const ids=page.data.map(x=>x._id);while(page.hasMore){page=await post({action:'listPosts',...page.nextCursor});ids.push(...page.data.map(x=>x._id));}assert.equal(ids.length,45);assert.equal(new Set(ids).size,45);
 const detail=await post({action:'getPostDetail',postId:'p44'});assert.equal(detail.comments.length,125);assert.ok(detail.comments.every(x=>x.user.nickname==='N'));
 actor='stranger';const calls=mediaCalls.length;assert.equal((await post({action:'getPostDetail',postId:'p44'})).ok,false);assert.equal(mediaCalls.length,calls);
 actor='owner';rows.posts.find(x=>x._id==='p44').audio='cloud://env/audio';assert.equal((await post({action:'deletePost',postId:'p44'})).ok,true);assert.equal(rows.likes.length,0);assert.equal(rows.comments.length,0);assert.ok(deleteCalls.flat().includes('cloud://env/audio'));assert.ok(!rows.posts.some(x=>x._id==='p44'));
 // Client business failures must preserve the comment/cutoff drafts and avoid reloading.
 const toasts=[];
 function client(name) {
   let definition;
   const wx={cloud:{callFunction:async()=>({result:{ok:false,msg:'server rejected'}})},showToast:x=>toasts.push(x.title)};
   vm.runInNewContext(fs.readFileSync(`${root}/pages/${name}/index.js`,'utf8'),{
     require:()=>({ensureAuthed:async()=>({})}),Page:x=>definition=x,wx,console
   });
   definition.data={...definition.data};
   definition.setData=function(patch){Object.assign(this.data,patch);};
   return definition;
 }
 const adminPage=client('admin');adminPage.data.viewerOpenid='member';await adminPage.silentCutoff();assert.equal(adminPage.data.viewerOpenid,'member');
 const detailPage=client('post');detailPage.data.content='draft';detailPage.loadDetail=()=>{throw Error('unexpected reload');};await detailPage.submitComment();assert.equal(detailPage.data.content,'draft');
 const feedPage=client('feed');feedPage.loadPosts=()=>{throw Error('unexpected reload');};await feedPage.onLikeTap({currentTarget:{dataset:{id:'p'}}});
 assert.ok(toasts.every(x=>x==='server rejected'));
 await previewTests();
 await nicknameTests();
 await nicknameSheetTests();
 await statsTests();
 await ownerRoleTests();
 await ownerUiTests();
 await audioDurationTests();
 await legacyLiveDisplayTests();
 await voiceDraftTests();
 await voicePlaybackTests();
 console.log('PASS: owner fail-closed, input validation, atomic invite redemption, idempotent user creation, deterministic concurrent likes, cutoff query, tied timestamp pagination (45 posts), enrichment/detail (125 records), media permission/batching, cascading deletion');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
