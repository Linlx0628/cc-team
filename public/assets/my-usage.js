Chart.defaults.color='#686863';Chart.defaults.font.family='-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei","Segoe UI",sans-serif';Chart.defaults.font.size=11;
// public/assets/my-usage.js —— 个人用量页（personalUsageHtml，/my-usage?key= 与 /usage/:key
// 共用）的客户端逻辑。页面内联引导脚本先注入以下全局再加载本文件：
//   VK（虚拟 key）/ toast() 及 UI_HELPERS 提供的辅助函数
// 其余数据均由本文件运行时经 /api/my-usage 拉取，文件可长期强缓存（?v= 内容版本号）。
let D=null,C={h:null,t:null},currentProfile='all',PROTO='',SECTION='overview';
// 使用日历的本地缓存:轮询(heatmap=0)返回不带日历,渲染前把缓存补回去。
let HEAT=null;
const fmtT=n=>n.toLocaleString("zh-CN");
// Profile names come from admin-authored config; this page renders them into
// markup, so escape here rather than trusting them.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtTk=n=>{if(n>=1e6)return(n/1e6).toFixed(1)+"M";if(n>=1e3)return(n/1e3).toFixed(1)+"k";return n.toString()};
// ── 点数计费(1 点 = 10,000 计权 token)──
// 预算/已用/派生字段都由服务端算好放在 body.points(lib/personal-usage.mjs),
// 这里只负责显示与「倍率→点数」的换算,绝不自己推余额。points.enabled=false 时
// 整块点数 UI 消失,页面回到原来的 token 配额口径。
const POINT_UNIT=10000;
const PERIOD_LABEL={day:'今日',week:'本周',month:'本月'};
function pointsData(){return D&&D.points&&D.points.enabled?D.points:null}
function pointsUnit(){const p=pointsData();return p&&p.unitTokens>0?p.unitTokens:POINT_UNIT}
function isPointsMode(){return !!(pointsData()||(D&&D.quota&&D.quota.pointsMode))}
function fmtP(n){const v=Math.round((Number(n)||0)*10)/10;return Number.isInteger(v)?fmtT(v):v.toFixed(1)}
function fmtPts(n){const v=Math.round((Number(n)||0)*100)/100;return Number.isInteger(v)?fmtT(v):v.toFixed(2)}
function fmtPeriod(p){
  if(!p)return'';
  const base=PERIOD_LABEL[p.period]||'本周期';
  let s=p.periodStart&&p.periodEnd?base+'（'+p.periodStart+' ~ '+p.periodEnd+'）':base;
  const starts=p.startsAt?String(p.startsAt).slice(0,10):'';
  if(starts&&starts!==p.periodStart)s+=' · 自 '+starts+' 起算';
  return s;
}
const COL=["#2f6e50","#4a6fa5","#c2604f","#c4a23a","#7a6bb0","#d4824a","#4a9ba8","#c47a99","#6ba368","#5a6bc4","#8a6db5","#5a9b8e"];
// ── Daily check-in ──
function fmtWan(n){if(n>=1e8)return(Math.round(n/1e8*10)/10)+'亿';if(n>=1e4)return(Math.round(n/1e4*10)/10)+'万';return String(n)}
// Bonus attribution: when today's check-in reward is part of the bonus, the
// copy must not credit it all to the admin.
function bonusTip(){const c=D&&D.checkin;return (c&&c.checkedInToday)?'今日临时加量（含签到奖励），明日自动失效':'管理员今日临时加量，明日自动失效'}
function renderCheckin(){
  const bar=document.getElementById('checkinBar'),c=D.checkin;
  if(!bar)return;
  // 点数模式下签到加量没有意义(预算由管理员设定),整条隐藏,由点数卡承接提示。
  if(isPointsMode()){bar.classList.remove('show');return}
  if(!c||!c.available||c.enabled===false){bar.classList.remove('show');return}
  bar.classList.add('show');
  const stats='<div class="ci-stats"><div><b>'+c.streak+'</b><span>连续签到</span></div><div><b>'+c.totalCheckIns+'</b><span>累计签到</span></div><div><b>'+fmtTk(c.totalTokens)+'</b><span>累计获得</span></div></div>';
  if(c.checkedInToday){
    const pools=(c.todayPools||[]).length;
    bar.innerHTML='<div><div class="ci-title"><span class="ci-check">✓</span>今日已签到</div><div class="ci-sub">获得 <b>+'+fmtT(c.todayAmount)+'</b> token'+(pools>1?' · 已加入 '+pools+' 个额度池':' · 已加入额度池')+'（今日有效，明日自动失效）</div></div>'+stats+'<button type="button" class="btn-checkin" disabled>已签到</button>';
  }else{
    bar.innerHTML='<div><div class="ci-title">每日签到</div><div class="ci-sub">今日随机 <b>+'+fmtWan(c.minTokens)+' ~ '+fmtWan(c.maxTokens)+'</b> token，加到你可用的每个额度池（今日有效）</div></div>'+stats+'<button type="button" class="btn-checkin" id="ciBtn" onclick="doCheckIn()">签到领 token</button>';
  }
}
async function doCheckIn(){
  const btn=document.getElementById('ciBtn');
  if(!btn||btn.disabled)return;
  btn.disabled=true;btn.textContent='签到中…';
  try{
    const r=await fetch('/api/checkin',{method:'POST',headers:{'Authorization':'Bearer '+VK}});
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||'签到失败');
    toast('签到成功！获得 '+fmtTk(j.amount)+' token，已加入 '+j.pools.length+' 个额度池');
    window.Mascot&&Mascot.say('签到成功，今天领到 '+fmtTk(j.amount)+' token！',{mood:'delighted'});
    await load();
  }catch(e){
    toast(e.message||'签到失败');
    btn.disabled=false;btn.textContent='签到领 token';
  }
}
// ── Quota request ──
function qrBadge(s){
  if(s==='pending')return '<span class="qr-badge pending">待处理</span>';
  if(s==='handled')return '<span class="qr-badge handled">已加量</span>';
  if(s==='rejected')return '<span class="qr-badge rejected">已驳回</span>';
  return '';
}
function fmtQrTime(iso){const d=new Date(new Date(iso).getTime()+8*3600000);const p=n=>String(n).padStart(2,'0');return (d.getUTCMonth()+1)+'-'+p(d.getUTCDate())+' '+p(d.getUTCHours())+':'+p(d.getUTCMinutes())}
function renderQuotaRequest(){
  const btn=document.getElementById('qrBtn'),qr=D.quotaRequest;
  if(!btn)return;
  // 点数模式下「申请加量」不适用:预算由管理员按周期设定,页面显示的是点数卡。
  if(isPointsMode()){btn.style.display='none';return}
  if(!qr||!qr.available||qr.enabled===false){btn.style.display='none';return}
  btn.style.display='';
  btn.textContent=qr.todaySubmitted?'今日已申请':(qr.remaining>0?'申请加量':'申请 · 本周已满');
  if(document.getElementById('qrModal').classList.contains('open'))renderQrBody();
}
function renderQrBody(){
  const qr=D.quotaRequest;
  if(!qr)return;
  document.getElementById('qrQuotaInfo').innerHTML='提交后管理员会收到通知，处理结果会显示在这里。提交不占用次数，管理员<b>处理后</b>才计入每周 '+qr.weeklyLimit+' 次上限（本周已处理 '+qr.handledThisWeek+' 次，周一刷新）；每天限提交 1 次。';
  const rows=qr.myRecent||[];
  document.getElementById('qrHistory').innerHTML='<div class="qr-hd">我的近期申请</div>'
    +(rows.length?rows.map(r=>'<div class="qr-row">'+qrBadge(r.status)+'<span class="qr-reason" title="'+esc(r.reason)+'">'+esc(r.reason)+'</span>'+(r.poolLabel?'<span class="qr-amt">'+esc(r.poolLabel)+'</span>':'')+'<span class="qr-time">'+fmtQrTime(r.createdAt)+'</span>'+(r.adminNote?'<span class="qr-note">管理员备注：'+esc(r.adminNote)+'</span>':'')+'</div>').join(''):'<div class="qr-empty">还没有申请记录</div>');
  const sel=document.getElementById('qrPool');
  sel.innerHTML=(qr.pools||[]).map(p=>'<option value="'+esc(p.name)+'"'+(p.limited?'':' disabled')+'>'+esc(p.label)+(p.limited?'':'（不限量，无需申请）')+'</option>').join('');
  const blocked=qr.todaySubmitted||qr.remaining<=0;
  document.getElementById('qrSubmit').disabled=blocked;
  document.getElementById('qrSubmit').textContent=qr.todaySubmitted?'今天已申请过':(qr.remaining<=0?'本周处理次数已用完':'提交申请');
}
function openQrModal(){renderQrBody();document.getElementById('qrReason').value='';document.getElementById('qrModal').classList.add('open')}
function closeQrModal(){document.getElementById('qrModal').classList.remove('open')}
async function submitQuotaRequest(){
  const pool=document.getElementById('qrPool').value;
  const reason=document.getElementById('qrReason').value.trim();
  const btn=document.getElementById('qrSubmit');
  if(!pool){toast('请选择申请的额度池');return}
  if(!reason){toast('请填写申请理由');return}
  btn.disabled=true;btn.textContent='提交中…';
  try{
    const r=await fetch('/api/quota-request',{method:'POST',headers:{'Authorization':'Bearer '+VK,'Content-Type':'application/json'},body:JSON.stringify({reason:reason,pool:pool})});
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||'提交失败');
    toast('申请已提交，等待管理员处理');
    closeQrModal();
    await load();
  }catch(e){
    toast(e.message||'提交失败');
    btn.disabled=false;btn.textContent='提交申请';
  }
}
// ── Usage calendar (GitHub-style heatmap) ──
const CAL_COLORS=['#e9e9e3','#cfe3d7','#9dc4ab','#5f9a7a','#2f6e50'];
function calWeekday(dateStr){return (new Date(dateStr+'T12:00:00Z').getUTCDay()+6)%7}
function calMonthDay(dateStr){return parseInt(dateStr.slice(5,7),10)+'月'+parseInt(dateStr.slice(8,10),10)+'日'}
function renderCalendar(){
  const box=document.getElementById('calendarBox'),hm=D.heatmap;
  if(!box||!hm||!Array.isArray(hm.days)){box.style.display='none';return}
  box.style.display='';
  const s=hm.summary;
  document.getElementById('calSummary').innerHTML=(s&&s.activeDays>0)
    ?'过去一年共 <b>'+fmtTk(s.totalTokens)+'</b> token（输入+输出） · 活跃 <b>'+s.activeDays+'</b> 天 · 最长连续使用 <b>'+s.longestStreak+'</b> 天'+(s.maxDay?' · 最高单日 <b>'+calMonthDay(s.maxDay.date)+' · '+fmtTk(s.maxDay.total)+'</b>':'')
    :'过去一年暂无使用记录——开始使用后，这里会像 GitHub 一样点亮你的每一天';
  const byDate={};hm.days.forEach(d=>{byDate[d.date]=d});
  const cells=[];
  for(let i=0;i<calWeekday(hm.startDate);i++)cells.push(null);
  const start=new Date(hm.startDate+'T12:00:00Z'),end=new Date(hm.endDate+'T12:00:00Z');
  const todayStr=hm.endDate;
  for(let cur=new Date(start);cur<=end;cur=new Date(cur.getTime()+86400000)){
    const ds=cur.toISOString().slice(0,10),v=byDate[ds];
    cells.push({date:ds,total:v?v.total:0,weighted:v?v.weighted:0,requests:v?v.requests:0});
  }
  // Colour thresholds are relative quartiles of ACTIVE days — GitHub-style: the
  // scale adapts to the user's own range instead of a fixed absolute cutoff.
  const active=cells.filter(c=>c&&c.total>0).map(c=>c.total).sort((a,b)=>a-b);
  const q=p=>active.length?active[Math.min(active.length-1,Math.floor(active.length*p))]:Infinity;
  const t1=q(.25),t2=q(.5),t3=q(.75);
  const lvOf=v=>v<=0?0:v<=t1?1:v<=t2?2:v<=t3?3:4;
  const grid=document.getElementById('calGrid'),days=document.querySelector('#calendarBox .cal-daylabels');
  // Size cells from the card width so the 53-week grid spans the full row:
  // fixed-size cells would float small inside a wide box. Square cells keep a
  // GitHub-like pitch ratio; below 9px the card scrolls instead of shrinking.
  // The grid spans ceil(cells/7) columns — 54 when the 371-day window starts
  // mid-week, 53 when it doesn't. Sizing against a hardcoded 53 left the grid
  // one column wider than the card, clipping "today" on every load.
  const cols=Math.ceil(cells.length/7)||53;
  const avail=Math.max(300,(box.clientWidth||1200)-34-35-6);
  let gap=3,cell=Math.floor((avail-(cols-1)*gap)/cols);
  if(cell>22){cell=22;gap=Math.min(6,Math.max(3,Math.floor((avail-cols*cell)/(cols-1))))}
  if(cell<9)cell=9;
  grid.style.gridTemplateRows='repeat(7,'+cell+'px)';
  grid.style.gridAutoColumns=cell+'px';
  grid.style.gap=gap+'px';
  grid.style.setProperty('--cal-r',Math.max(2,Math.round(cell*0.2))+'px');
  if(days){days.style.gridTemplateRows='repeat(7,'+cell+'px)';days.style.gap=gap+'px'}
  grid.innerHTML=cells.map(c=>{
    if(!c)return '<span class="cal-cell ghost"></span>';
    const lv=lvOf(c.total);
    return '<span class="cal-cell'+(c.date===todayStr?' today':'')+'" style="background:'+CAL_COLORS[lv]+'" data-date="'+c.date+'" data-total="'+c.total+'" data-weighted="'+c.weighted+'" data-req="'+c.requests+'"></span>';
  }).join('');
  const STEP=cell+gap,labs=[];let lastLeft=-999;const seen={};
  cells.forEach((c,i)=>{
    if(!c)return;
    const ym=c.date.slice(0,7);
    if(seen[ym])return;
    seen[ym]=true;
    const left=Math.floor(i/7)*STEP;
    if(lastLeft<0||left-lastLeft>=STEP+18){labs.push('<span style="left:'+left+'px">'+parseInt(c.date.slice(5,7),10)+'月</span>');lastLeft=left}
  });
  document.getElementById('calMonths').innerHTML=labs.join('');
  // Newest weeks live at the right edge — start there so the current month is
  // visible first. Only act when the last (today) cell is actually cut off:
  // the grid box always fits (fixed tracks overflow it) and month labels may
  // overhang a few px, so pixel arithmetic is unreliable — let the browser
  // bring the today cell into view instead.
  const scroller=box.querySelector('.cal-scroll');
  if(scroller&&grid.lastElementChild){
    const lastR=grid.lastElementChild.getBoundingClientRect().right;
    if(lastR>scroller.getBoundingClientRect().right){
      try{grid.lastElementChild.scrollIntoView({inline:'end',block:'nearest'});}
      catch(e){scroller.scrollLeft=scroller.scrollWidth;}
    }else{
      scroller.scrollLeft=0;
    }
  }
  const tip=document.getElementById('calTip');
  grid.onmousemove=e=>{
    const el=e.target.closest('.cal-cell');
    if(!el||!el.dataset.date){tip.style.display='none';return}
    const used=+el.dataset.total>0;
    tip.innerHTML='<b>'+calMonthDay(el.dataset.date)+'</b> · '+(used?fmtTk(+el.dataset.total)+' token'+(+el.dataset.weighted&&+el.dataset.weighted!==+el.dataset.total?' · 计权 '+fmtTk(+el.dataset.weighted):'')+' · '+(+el.dataset.req||0)+' 次请求':'无使用');
    tip.style.display='block';
    const x=Math.min(e.clientX+14,window.innerWidth-tip.offsetWidth-10);
    tip.style.left=Math.max(8,x)+'px';tip.style.top=Math.max(8,e.clientY-36)+'px';
  };
  grid.onmouseleave=()=>{tip.style.display='none'};
}
// ── Mascot speech bubble ──
// 未签到时让吉祥物口头提醒；已签到(或签到功能不可用)则改为时段问候 + 一句话今日
// 用量简报。每次进页/刷新都说一次:用内存标记做「单次」守卫挡住 30s 轮询反复进
// load() 的重弹;切换侧栏菜单不刷新页面,天然不会重新触发。
// 有未解决的代码评审时,提醒优先于问候(更有行动价值),点气泡直达评审分区 ——
// 角标请求(轻)与 /api/my-usage(重)先后不定,两条路都会汇到 mrReviewReminder,
// MR_REMIND_SHOWN 保证只弹一次、且问候不会反过来盖掉提醒。
var mascotSaid = false;
var MR_PENDING=0, MR_REMIND_SHOWN=false;
function mrReviewReminder(n){
  MR_PENDING=n;
  if(!(n>0)||MR_REMIND_SHOWN||SECTION==='review')return;
  MR_REMIND_SHOWN=true;
  window.Mascot&&Mascot.say('你有 '+n+' 条代码评审待处理，点我去看',{mood:'surprised',duration:12000,onClick:function(){setSection('review',true)}});
}
function mascotHello(){
  if(mascotSaid||MR_REMIND_SHOWN)return;
  const c=D&&D.checkin;
  if(c&&c.available&&c.enabled===false)return;
  if(MR_PENDING>0&&SECTION!=='review'){mascotSaid=true;setTimeout(function(){mrReviewReminder(MR_PENDING)},1500);return}
  mascotSaid=true;
  if(c&&c.available&&!c.checkedInToday){
    setTimeout(()=>{if(!MR_REMIND_SHOWN)window.Mascot&&Mascot.say('记得签到哦～，点上面的「签到领 token」领今日加量')},1500);
    return;
  }
  setTimeout(()=>{if(!MR_REMIND_SHOWN)window.Mascot&&Mascot.say(mascotHelloLine())},1500);
}
function mascotHelloLine(){
  const h=Number(new Date(Date.now()+8*3600000).getUTCHours());
  const greet=h<5?'夜深了':h<11?'早上好':h<13?'中午好':h<18?'下午好':'晚上好';
  const c=D&&D.checkin,t=D&&D.today;
  let line=greet+'，'+(D&&D.username?D.username:'')+'！';
  if(t)line+='今日已用 '+fmtTk(ioTokens(t))+' tokens · '+(t.requests||0)+' 次请求';
  if(c&&c.checkedInToday&&c.todayAmount)line+=(t?'，':'')+'签到的 '+fmtTk(c.todayAmount)+' token 已到账';
  return line;
}
async function load(slim){
  try{
    const qs=['profile='+encodeURIComponent(currentProfile)];
    if(currentProfile==='all'&&PROTO)qs.push('protocol='+PROTO);
    // 用量分析的日期窗口(ANA):默认档「今日」也照常传 start/end,口径由服务端回显。
    qs.push('start='+encodeURIComponent(ANA.start||''));
    qs.push('end='+encodeURIComponent(ANA.end||''));
    // 30s 轮询走 slim:不带 370 天使用日历(每次数十 KB 的持续出网),本地沿用上次
    // 全量缓存的日历,今日格由本次返回的 today 数据驱动。首轮与日期/方案变化仍拉全量。
    if(slim)qs.push('heatmap=0');
    const r=await fetch('/api/my-usage?'+qs.join('&'),{headers:{'Authorization':'Bearer '+VK}});
    if(!r.ok){document.getElementById('meta').textContent='认证失败';return}
    D=await r.json();
    if(slim&&HEAT!=null&&!D.heatmap){
      D.heatmap=HEAT;
      // 今日格随本次返回的 today 数据刷新(日历其余格子是历史,30s 内不会变):
      // 签到加量、新请求都实时反映到格子上,视觉行为与拉全量一致。
      const td=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
      const cell=Array.isArray(HEAT.days)&&HEAT.days.find(d=>d.date===td);
      if(cell&&D.today){cell.total=D.today.total||0;cell.requests=D.today.requests||0}
    }
    if(!slim)HEAT=D.heatmap||null;
    // 纯 innerHTML 的部分(头部、KPI 卡、各方案配额、价目表)不依赖面板宽度,隐藏时也照刷。
    renderChrome();
    renderProfileQuotas();
    renderRateCard();
    renderPoints();
    renderPointStats();
    renderPreferred();
    applyPointsDefaultTab();
    // 图表与使用日历按容器宽度绘制:面板隐藏时宽度为 0,建图会得到一张空白图、
    // 日历会落到 9px 下限。所以各自只在所属面板可见时画,切过去时由 paintSection() 补画。
    if(SECTION==='overview')renderCalendar();
    if(SECTION==='analysis')renderAnalysisPane();
    mascotHello();
  }catch(e){document.getElementById('meta').textContent='Error: '+e.message}
}
function switchProfile(v){currentProfile=v||'all';load()}
function renderProtoSeg(){document.querySelectorAll('#protoSeg button').forEach(b=>b.classList.toggle('on',b.dataset.proto===(currentProfile==='all'?PROTO:'')))}
function rebuildProfileOptions(){
  const sel=document.getElementById('profileSel');
  sel.innerHTML='<option value="all">'+(PROTO==='anthropic'?'全部 Anthropic 方案':PROTO==='responses'?'全部 OpenAI 方案':'全部可用方案')+'</option>'
    +(D&&(D.availableProfiles||[]).filter(p=>!PROTO||p.protocol===PROTO)||[]).map(p=>'<option value="'+p.suffix+'">'+p.name+' /'+p.suffix+(p.isDefault?' · 默认入口':'')+(p.protocol==='responses'?' · OpenAI':' · Anthropic')+'</option>').join('');
}
function switchProtocolView(proto){
  PROTO=proto||'';
  if(currentProfile!=='all'){currentProfile='all'}
  rebuildProfileOptions();
  const sel=document.getElementById('profileSel');sel.value='all';
  renderProtoSeg();
  if(D)load();
}
document.querySelectorAll('#protoSeg button').forEach(b=>b.addEventListener('click',()=>switchProtocolView(b.dataset.proto)));
// Quota-rate helpers. rate===null means the aggregate view (rates differ per
// profile), so only the combined discount is shown, never a single multiplier.
// The profile-level rate is explicitly labelled 默认 because per-model overrides
// mean a mixed day has no single "the" rate — the model table carries the detail.
function rateTag(q){
  if(q.rate===null||q.rate===undefined||q.rate===1)return'';
  const col=q.inPeak?'var(--orange)':'var(--green)';
  const t=(q.inPeak?'高峰':'低谷')+'时段默认倍率 ×'+q.rate+'；单独定价的模型见下方价目表';
  return ' <span class="tag" style="background:rgba(0,0,0,.04);color:'+col+'" title="'+t+'">'+(q.inPeak?'高峰':'低谷')+'默认 ×'+q.rate+'</span>';
}
function rateFootnote(q){
  if(q.rawUsed==null||q.rawUsed===q.used)return'';
  const delta=q.rawUsed-q.used;
  let cacheBit='';
  if(q.cacheInInput&&(q.cacheRead||0)>0&&(q.cacheReadQuotaRate??0)<1){
    cacheBit=(q.cacheReadQuotaRate>0)
      ?' · 缓存命中 '+fmtTk(q.cacheRead)+' 仅按 ×'+q.cacheReadQuotaRate+' 计入'
      :' · 缓存命中 '+fmtTk(q.cacheRead)+' 不计入配额';
  }
  return '<div style="margin-top:6px;font-size:10px;color:var(--dim)">实际 '+fmtTk(q.rawUsed)+' · '+(delta>0?'已抵扣 '+fmtTk(delta):'已加收 '+fmtTk(-delta))+cacheBit+'</div>';
}
function renderQNotice(q){
  const el=document.getElementById('qNotice');
  if(!el)return;
  // 点数模式优先:配额口径的加量/折算提示一律让位给点数,只有「团队池护栏」被顶到
  // 临界(≥80%)时才补一条,因为池耗尽同样会挡住请求,不能因为改点数就不提示。
  const p=pointsData();
  if(p){
    let html='';
    if(p.exhausted){
      html+='<div class="qnotice reset show"><span class="qi">点</span><div><b>本期点数已用完</b> — '
        +'本期已用 <b>'+fmtP(p.usedPoints)+'</b> 点，预算 '+fmtP(p.budgetPoints)+' 点'
        +(p.overPoints>0?'，已超出 <span class="hl">'+fmtP(p.overPoints)+'</span> 点':'')
        +'。点数模式下请联系管理员调整预算，或改用倍率更低的模型。</div></div>';
    }
    if(q&&q.limit>0&&q.used/q.limit>=0.8){
      html+='<div class="qnotice bonus show"><span class="qi">池</span><div><b>团队池护栏接近上限</b> — 团队池本期已用 '
        +fmtTk(q.used)+' / '+fmtTk(q.limit)+'，剩余 '+fmtTk(q.remaining)
        +'。个人点数仍按预算扣减，但池耗尽后将无法发起请求。</div></div>';
    }
    el.innerHTML=html;
    return;
  }
  let html='';
  if(q.limit>0&&q.bonus>0){
    const base=q.limit-q.bonus;
    {const c=D.checkin,ciPart=(c&&c.checkedInToday&&q.bonus>=c.todayAmount)?'（含今日签到 <span class="hl">+'+fmtTk(c.todayAmount)+'</span>）':'';html+='<div class="qnotice bonus show"><span class="qi">加</span><div><b>今日临时加量已生效</b> — 为你追加 <span class="hl">+'+fmtTk(q.bonus)+'</span> 临时额度'+ciPart+'（'+fmtT(q.bonus)+' tokens）。今日总额度 <b>'+fmtT(q.limit)+'</b>（基础 '+fmtT(base)+' + 临时 '+fmtTk(q.bonus)+'），将于<b>明日零点自动恢复</b>为基础额度，无需任何操作。</div></div>';}
  }
  if(q.rawUsed!=null&&q.rawUsed!==q.used){
    const slot=q.rate===null?'':(q.inPeak?'高峰':'低谷');
    const delta=q.rawUsed-q.used;
    const nx=q.nextRateChange;
    const k=q.cacheReadQuotaRate??0;
    const cacheFree=q.cacheInInput&&(q.cacheRead||0)>0&&k<1;
    const cachePhrase=cacheFree
      ?'其中缓存命中 <span class="hl">'+fmtTk(q.cacheRead)+'</span> '+(k>0?'按 ×'+k+' 计入配额':'不计入配额')
      :'';
    const ratePhrase=(q.rate!==null&&q.rate!==undefined&&q.rate!==1)
      ?'未命中输入与输出按当前'+slot+'时段默认 ×'+q.rate+' 计权，各模型倍率见下方价目表。'
      :'';
    // Lead with the realised effect, not the nominal rate: with per-model rates
    // the day is a blend and the single default rate would not reconcile with the
    // numbers below it. Cache-hit exclusion (Responses/Codex) is stated as its own
    // clause so it is never misread as a multiplier.
    const explain=[];
    if(cachePhrase)explain.push(cachePhrase);
    if(ratePhrase)explain.push(ratePhrase);
    html+='<div class="qnotice bonus show"><span class="qi">折</span><div><b>计权折算生效</b> — '
      +'今日实际使用 <b>'+fmtT(q.rawUsed)+'</b> tokens（输入+输出）'
      +(q.cacheInInput&&(q.cacheRead||0)>0?'，含缓存命中 <b>'+fmtT(q.cacheRead)+'</b>':'')
      +'，计入配额 <b>'+fmtT(q.used)+'</b>'
      +(delta>0?'，已为你减免 <span class="hl">'+fmtTk(delta)+'</span> 额度':'，额外加收 <span class="hl">'+fmtTk(-delta)+'</span> 额度')
      +(explain.length?'。'+explain.join('；'):'')
      +(nx?'<b>'+nx.at+'</b> 后转入'+(nx.toPeak?'高峰':'低谷')+'。':'')
      +'</div></div>';
  }
  if(q.resetApplied){
    html+='<div class="qnotice reset show"><span class="qi">重</span><div><b>今日用量已被管理员重置</b> — 配额已恢复满额，可立即继续使用。下方「今日用量」等统计数字仍为今日实际消耗（统计报表保留），配额判定已从重置时刻重新计算。</div></div>';
  }
  el.innerHTML=html;
}
// Per-profile quota cards, shown only in the aggregate view. The aggregate bar
// above cannot answer "how much do I have left" — it reads 无配额限制 as soon as
// any one profile is unlimited, and even a summed limit cannot say WHICH profile
// is nearly exhausted. These cards can.
function renderProfileQuotas(){
  const box=document.getElementById('pqSection'),grid=document.getElementById('pqGrid'),hint=document.getElementById('pqHint');
  if(!box||!grid)return;
  const rows=Array.isArray(D.profileQuotas)?D.profileQuotas:[];
  const ptsOn=isPointsMode(),pu=pointsUnit();
  // 点数模式下这张表只回答「团队池护栏还剩多少」,标题随之改名;池级上限全为 0
  // (不限量)时它没有任何信息量,整块隐藏。
  const h3=box.querySelector('h3');
  if(h3&&h3.firstChild&&h3.firstChild.nodeType===3)h3.firstChild.nodeValue=ptsOn?'团队池护栏 ':'各方案配额 ';
  const limited=rows.filter(r=>r.limit>0);
  if(!rows.length||(ptsOn&&!limited.length)){box.style.display='none';return}
  box.style.display='';
  const tight=limited.filter(r=>r.pct>=80);
  if(hint){
    hint.innerHTML='共 '+rows.length+' 个额度池'
      +(limited.length?'，'+limited.length+' 个有配额':'，均无配额限制')
      +(tight.length?' · <b style="color:'+(tight.some(r=>r.pct>=100)?'var(--red)':'var(--orange)')+'">'+tight.length+' 个已超 80%</b>':'')
      +(ptsOn?' · 点数按个人预算扣减，池上限仅作护栏':'');
  }
  grid.innerHTML=rows.map(r=>{
    const free=!(r.limit>0);
    const cls=free?'free':r.pct>=90?'crit':r.pct>=80?'warn':'ok';
    const col=free?'var(--dim)':r.pct>=90?'var(--red)':r.pct>=80?'var(--orange)':'var(--green)';
    const tags=[];
    if(r.isDefault)tags.push('<span class="tag" style="background:rgba(47,110,80,.1);color:var(--green)">默认入口</span>');
    if(r.isPool&&r.poolProfiles&&r.poolProfiles.length>1)tags.push('<span class="tag" style="background:rgba(0,0,0,.04);color:var(--dim)" title="此额度池包含：'+esc((r.poolProfiles||[]).join('、'))+'">'+r.poolProfiles.length+' 个方案</span>');
    else tags.push('<span class="tag" style="background:rgba(0,0,0,.04);color:var(--dim)">'+(r.protocol==='responses'?'OpenAI':'Anthropic')+'</span>');
    if(r.rate!=null&&r.rate!==1)tags.push('<span class="tag" style="background:rgba(0,0,0,.04);color:'+(r.inPeak?'var(--orange)':'var(--green)')+'" title="'+(r.inPeak?'高峰':'低谷')+'时段默认倍率 ×'+r.rate+'">'+(r.inPeak?'高峰':'低谷')+' ×'+r.rate+'</span>');
    if(r.bonus>0)tags.push('<span class="tag" style="background:rgba(46,164,79,.12);color:var(--green)" title="'+bonusTip()+'">临时+'+fmtTk(r.bonus)+'</span>');
    if(r.resetApplied)tags.push('<span class="tag" title="管理员已重置今日用量，统计数据保留">已重置</span>');
    const nums=free
      ? '<div class="pq-nums"><span>今日已用 <b>'+fmtT(r.used)+'</b> tokens'+(ptsOn?'（≈'+(r.used/pu).toFixed(1)+' 点）':'')+'</span> · <span>该方案无每日上限</span></div>'
      : '<div class="pq-nums"><span>已用 <b>'+fmtT(r.used)+'</b>'+(ptsOn?'（≈'+(r.used/pu).toFixed(1)+' 点）':'')+' / '+fmtT(r.limit)+'</span> <span>（'+r.type+'）</span><br><span>剩余 <b>'+fmtT(r.remaining)+'</b></span>'
        +((r.rawUsed!=null&&r.rawUsed!==r.used)?' · <span>实际 '+fmtTk(r.rawUsed)+'</span> <span>'+(r.rawUsed>r.used?'已抵扣 '+fmtTk(r.rawUsed-r.used):'已加收 '+fmtTk(r.used-r.rawUsed))+'</span>':'')
        +(r.nextRateChange?'<br><span>'+r.nextRateChange.at+' 后转入'+(r.nextRateChange.toPeak?'高峰':'低谷')+' ×'+r.nextRateChange.rate+'</span>':'')
        +'</div>';
    const cacheTxt=(r.cacheInInput&&(r.cacheRead||0)>0&&((r.cacheReadQuotaRate??0)<1))
      ?'<div style="margin-top:4px;font-size:10px;color:var(--dim)">缓存命中 '+fmtTk(r.cacheRead)+((r.cacheReadQuotaRate>0)?' 按 ×'+r.cacheReadQuotaRate+' 计入':' 不计入配额')+'</div>'
      :'';
    return '<div class="pq '+cls+'">'
      +'<div class="pq-hd"><div style="min-width:0"><div class="pq-name">'+esc(r.profile)+'</div><div class="pq-sfx">/'+esc(r.suffix)+'</div></div>'
      +'<div class="pq-pct" style="color:'+col+'">'+(free?'不限':r.pct+'%')+'</div></div>'
      +(free?'':hpBar(r.pct,16))
      +nums
      +cacheTxt
      +'<div class="pq-tags">'+tags.join('')+'</div>'
      +'</div>';
  }).join('');
}
// ── 点数卡与首选方案 ──
// 容器由 lib/pages.mjs 提供(#pointsCard/#pointsRemaining/#pointsBar/#pointsMeta/
// #pointsDetail, #prefPlanCard/#prefPlanPicker)。全部取元素后判空,容器没就绪时
// 静默跳过 —— 服务端与前端可以分开上线。
function renderPoints(){
  const card=document.getElementById('pointsCard');
  if(!card)return;
  const p=pointsData();
  if(!p){card.style.display='none';return}
  card.style.display='';
  const pfR=document.getElementById('pfCacheRead');
  if(pfR)pfR.textContent=Number.isFinite(Number(p.cacheReadFactor))?p.cacheReadFactor:0.1;
  const pfW=document.getElementById('pfCacheWrite');
  if(pfW)pfW.textContent=Number.isFinite(Number(p.cacheWriteFactor))?p.cacheWriteFactor:0.01;
  const remaining=document.getElementById('pointsRemaining');
  if(remaining)remaining.textContent=fmtPts(p.remainingPointsExact!=null?p.remainingPointsExact:p.remainingPoints);
  const meta=document.getElementById('pointsMeta');
  if(meta)meta.textContent=fmtPeriod(p);
  const pct=p.pct==null?(p.exhausted?100:0):Math.max(0,Math.min(100,p.pct));
  const bar=document.getElementById('pointsBar');
  if(bar){
    bar.style.width=pct.toFixed(1)+'%';
    bar.style.background=p.exhausted?'var(--red)':pct>=80?'var(--orange)':'var(--accent)';
  }
  const detail=document.getElementById('pointsDetail');
  if(!detail)return;
  let budgetLabel=fmtP(p.baseBudgetPoints!=null?p.baseBudgetPoints:p.budgetPoints);
  if(p.checkinPoints>0)budgetLabel+=' + 签到 '+fmtPts(p.checkinPoints);
  if(p.tempPoints>0)budgetLabel+=' + 临时 '+fmtPts(p.tempPoints);
  let html='已用 <b>'+fmtPts(p.usedPointsExact!=null?p.usedPointsExact:p.usedPoints)+'</b> / '+budgetLabel+' 点'
    +(p.budgetPoints>0?'（'+p.pct+'%）':'')
    +(p.overPoints>0
      ?' · <span style="color:var(--red);font-weight:600">已超出 '+fmtPts(p.overPointsExact!=null?p.overPointsExact:p.overPoints)+' 点</span>'
      :' · 剩余 '+fmtPts(p.remainingPointsExact!=null?p.remainingPointsExact:p.remainingPoints)+' 点');
  const lines=[];
  if(p.exhausted)lines.push('<span style="color:var(--red)">本期点数已用完，请求会被拦截</span>');
  else if(p.projectedExhaustDate)lines.push('按当前速度预计 <b>'+p.projectedExhaustDate+'</b> 用完');
  if(p.avgDailyPoints>0)lines.push('日均 '+fmtPts(p.avgDailyPoints)+' 点');
  if(p.tempPoints>0&&p.tempExpiresAt)lines.push('临时点数有效期至 <b>'+p.tempExpiresAt+'</b>');
  if(lines.length)html+='<br>'+lines.join(' · ');
  if(!p.exhausted)html+='<br><span style="color:var(--dim)">点数模式下请联系管理员调整预算</span>';
  detail.innerHTML=html;
  renderPointCheckin();
}
function renderPointStats(){
  const box=document.getElementById('pointStatsBox');
  if(!box)return;
  const s=D&&D.pointStats;
  if(!s){box.style.display='none';return}
  box.style.display='';
  const cards=document.getElementById('pointStatsCards');
  if(cards){
    const items=[
      ['近 30 天合计',fmtPts(s.totalPoints),'点'],
      ['日均',fmtPts(s.avgDailyPoints),'点'],
      ['今日',fmtPts(s.todayPoints),'点'],
      ['活跃天数',s.activeDays,'天'],
      ['单日最高',s.peakDay?fmtPts(s.peakDay.points):'0','点'],
    ];
    cards.innerHTML=items.map(function(x){return '<div class="pstat"><div class="pstat-l">'+x[0]+'</div><div class="pstat-v">'+esc(x[1])+'<small>'+x[2]+'</small></div></div>'}).join('');
  }
  const bars=document.getElementById('pointDailyBars');
  if(bars){
    const rows=(s.daily||[]);
    const max=Math.max(0,...rows.map(function(r){return Number(r.points)||0}));
    bars.innerHTML=rows.map(function(r){
      const h=max>0?Math.max(2,Math.round((Number(r.points)||0)/max*100)):2;
      const day=String(r.date||'').slice(5);
      return '<span class="pbar-wrap" title="'+esc(r.date)+' · '+fmtPts(r.points)+' 点 · '+esc(r.requests)+' 次请求">'
        +'<i class="pbar'+(Number(r.points)>0?' has':'')+'" style="height:'+h+'%"></i>'
        +'<em>'+esc(day)+'</em></span>';
    }).join('');
  }
  const fill=function(id,rows,labelKey){
    const el=document.getElementById(id);
    if(!el)return;
    el.innerHTML=(rows&&rows.length)?rows.map(function(r){
      const label=labelKey==='model'?((r.model||'未知')+(r.protocol?' · '+r.protocol:'')):(r.profileName||r.profile||'未知');
      return '<tr><td title="'+esc(label)+'">'+esc(label)+'</td><td class="n">'+fmtPts(r.points)+'</td><td class="n">'+esc(r.requests)+'</td></tr>';
    }).join(''):'<tr><td colspan="3" class="empty">暂无记录</td></tr>';
  };
  fill('pointTopProfiles',s.topProfiles,'profile');
  fill('pointTopModels',s.topModels,'model');
}
function applyPointsDefaultTab(){
  if(window.__pointsDefaultTab)return;
  window.__pointsDefaultTab=true;
  const enabled=!!(D&&D.points&&D.points.enabled);
  document.querySelectorAll('[data-points-only]').forEach(function(el){el.style.display=enabled?'':'none'});
  if(enabled&&SECTION==='overview')setSection('points',false);
}
function renderPointCheckin(){
  const wrap=document.getElementById('pointCheckinWrap');
  const btn=document.getElementById('pointCheckinBtn');
  const hint=document.getElementById('pointCheckinHint');
  if(!wrap||!btn||!hint)return;
  const c=D&&D.pointCheckin;
  if(!c||c.available===false||c.enabled===false){wrap.style.display='none';return}
  wrap.style.display='flex';
  if(c.checkedInToday){
    hint.textContent='今日已签到 +'+fmtPts(c.todayPoints)+' 点';
    btn.disabled=true;btn.textContent='已签到';
  }else{
    hint.textContent='';
    btn.disabled=false;btn.textContent='签到';
  }
}
async function doPointCheckIn(){
  const btn=document.getElementById('pointCheckinBtn');
  if(btn)btn.disabled=true;
  try{
    const r=await fetch('/api/checkin',{method:'POST',headers:{'Authorization':'Bearer '+VK}});
    const j=await r.json().catch(function(){return {}});
    if(!r.ok)throw new Error(j.error||('签到失败 ('+r.status+')'));
    toast('签到成功！获得 '+fmtPts(j.amount)+' 点，已计入本期预算');
    await load();
  }catch(e){toast(e.message||'签到失败');if(btn)btn.disabled=false}
}
let prefBound=false,prefSaving=false;
function prefProtocolLabel(proto){return proto==='responses'?'OpenAI（Responses）':'Anthropic（Claude Code）'}
// 概览里的方案选择器：按协议分组，每组一个「默认自动」行 + 紧凑的方案列表。
// 「默认自动」不是写死的组头，而是服务端按方案组调度算出的当前落点。
const PREF_TIERS=[
  {key:'fable',alias:'jx-fable',label:'最强级'},
  {key:'opus',alias:'jx-opus',label:'高级'},
  {key:'sonnet',alias:'jx-sonnet',label:'中级'},
  {key:'haiku',alias:'jx-haiku',label:'普通'},
];
function prefPeriodLabel(p){return p==='day'?'按日':p==='week'?'按周':'按月'}
function prefPointDetailHtml(pp){
  if(!pp)return '';
  const lines=[];
  const pack=(x,label)=>{
    if(!x)return;
    const used=x.usedPointsExact!=null?x.usedPointsExact:x.usedPoints;
    const pct=Math.max(0,Math.min(100,Number(x.pct)||0));
    lines.push('<div class="pref-points-item'+(x.exhausted?' err':'')+'">'
      +'<span class="pref-points-label">'+label+'</span>'
      +'<span class="pref-points-value">'+esc(fmtPts(used))+' / '+esc(fmtPts(x.limitPoints))+' 点</span>'
      +'<span class="pref-points-period">'+esc(prefPeriodLabel(x.period))+'</span>'
      +'<span class="pref-points-track"><i style="width:'+pct+'%"></i></span>'
      +(x.exhausted?'<span class="pref-points-state">已用尽</span>':'')
      +'</div>');
  };
  pack(pp.user,'本方案点数');
  pack(pp.total,'方案合计');
  return lines.join('');
}
function prefLimitHtml(reason,unavailable){
  if(!unavailable)return '正常';
  const txt=String(reason||'').trim();
  const m=txt.match(/^(?:限流中|限额中)[，,]\s*(预计.*?恢复)$/);
  if(m)return '<div>限额中</div><div class="pref-limit-sub">'+esc(m[1])+'</div>';
  return esc(txt||'不可用');
}
function prefModelCell(plan,tier){
  const m=(Array.isArray(plan.modelAliases)?plan.modelAliases:[]).find(x=>x.tier===tier.key);
  if(!m||!m.target)return '<td class="pref-model"><span class="pref-empty">—</span></td>';
  return '<td class="pref-model"><div class="pref-model-name" title="'+esc(m.target)+'">'+esc(m.target)+'</div>'
    +'<div class="pref-model-rate'+(m.rate>1?' hot':m.rate<1?' cool':'')+'">×'+(m.rate==null?'1.00':Number(m.rate).toFixed(2))+'</div></td>';
}
function profileTagChips(tags){
  if(!Array.isArray(tags)||!tags.length)return '';
  return '<div class="pref-tags">'+tags.map(t=>'<span class="ptag" data-tag="'+esc(t)+'">'+esc(t)+'</span>').join('')+'</div>';
}
function renderPreferred(){
  const card=document.getElementById('prefPlanCard');
  const host=document.getElementById('prefPlanPicker');
  if(!card||!host)return;
  const pp=(D&&D.preferredProfiles)||{};
  if(pp.selfSelect===false){card.style.display='none';return}
  card.style.display='';
  if(!prefBound){prefBound=true;host.addEventListener('click',onPrefPick);host.addEventListener('click',onPrefDcCopy)}
  const protocols=['anthropic','responses'];
  const tierHeads=PREF_TIERS.map(t=>'<th class="pref-model"><span class="tier-badge tier-'+t.key+'">'+t.label+'</span> <code>'+t.alias+'</code><span class="pref-dim">（系数）</span></th>').join('');
  host.innerHTML=protocols.map(proto=>{
    const pref=pp[proto]||{suffix:'',name:'',active:false};
    const plans=(pp.plans&&pp.plans[proto])||[];
    const auto=(pp.auto&&pp.auto[proto])||null;
    const autoOn=!pref.suffix;
    const autoMeta=auto&&auto.available
      ? (auto.groupName?('调度组：'+auto.groupName+' · 当前优先 '+auto.headName):('当前优先 '+auto.headName))
      : '当前调度组没有开放点数计费的可用方案';
    const autoPeak=!!(auto&&auto.inPeak);
    const autoBtn=autoOn
      ? '<button type="button" class="pref-pick" disabled>已选</button>'
      : '<button type="button" class="pref-pick" data-proto="'+proto+'" data-suffix="" title="按方案组调度自动选择">选择</button>';
    const rows=[];
    rows.push('<tr class="pref-row pref-auto-row'+(autoOn?' on':'')+'"><td class="pref-name"><b>默认自动</b></td>'
      +'<td colspan="8" class="pref-auto-meta">'+esc(autoMeta)
      +(autoPeak?' <span class="pref-peak-inline">高峰期</span>':'')+'</td>'
      +'<td class="pref-op">'+autoBtn+'</td></tr>');
    plans.forEach(p=>{
      const on=!!(pref.suffix&&pref.suffix===p.suffix);
      const unavailable=p.active===false;
      const reason=String(p.reason||'');
      const state=unavailable?' err':(on?' on':'');
      const why=unavailable
        ? ('当前不可用：'+reason+'。该方案不可选中，请选择其他方案')
        : '选择后新请求优先走该方案';
      const peak=!!p.inPeak;
      const btn=unavailable
        ? '<button type="button" class="pref-pick" disabled title="'+esc(why)+'">不可选</button>'
        : (on?'<button type="button" class="pref-pick" disabled>已选</button>'
          :'<button type="button" class="pref-pick" data-proto="'+proto+'" data-suffix="'+esc(p.suffix)+'" title="'+esc(why)+'">选择</button>');
      // 后缀/直连两列拆出去后，方案名列只剩名字与标签，不再拥挤。
      // 入口地址按协议给形：Anthropic 工具(Claude Code)拿 base 自己拼 v1/messages，
      // 用 …/后缀/；OpenAI 类工具的 base 惯例含 /v1(再拼 /responses)，用 …/后缀/v1。
      const pathTail=(proto==='responses')?'/v1':'/';
      // 直连可用 = 方案勾了「允许成员直连」(组内豁免)，或方案本就不在任何方案组(天然可直连)。
      const dcUsable=!!(p.directConnect||(p.inGroup===false));
      const suffixCell=!p.suffix
        ? '<span class="pref-empty">—</span>'
        : (dcUsable
          ? '<code class="pref-dc-path" data-dc-copy="'+esc(p.suffix)+'" data-dc-proto="'+proto+'" title="点击复制完整直连入口地址（跟随当前访问地址）">/'+esc(p.suffix)+pathTail+'</code>'
          : '<span class="pref-suffix-plain" title="组内方案未开放直连，仅 /v1 入口（走组调度 failover）">/'+esc(p.suffix)+pathTail+'</span>');
      const dcCell=p.directConnect
        ? '<span class="pref-dc-inline" title="管理员已开放该方案的后缀直连（仅点数计费成员生效）：在另一个 Agent 工具里把入口地址配成左列路径即可钉住它，互不挤占首选">可直连</span>'
        : (p.inGroup===false
          ? '<span class="pref-dc-inline" title="方案不在任何方案组，后缀直连本就不受「限制直连」约束">可直连</span>'
          : '<span class="pref-empty" title="组内方案默认仅 /v1 入口（走组调度 failover）；确需直连时让管理员勾选「允许成员直连」">—</span>');
      rows.push('<tr class="pref-row'+state+'">'
        +'<td class="pref-name"><div class="pref-name-main">'+esc(p.name||p.suffix)+'</div>'
        +profileTagChips(p.tags)+'</td>'
        +'<td class="pref-suffix-cell">'+suffixCell+'</td>'
        +'<td class="pref-dc-cell">'+dcCell+'</td>'
        +'<td class="pref-peak-cell">'+(peak?'<span class="pref-peak-inline">高峰期</span>':'<span class="pref-empty">—</span>')+'</td>'
        +PREF_TIERS.map(t=>prefModelCell(p,t)).join('')
        +'<td class="pref-limit'+(unavailable?' err':'')+'" title="'+esc(reason)+'">'+prefLimitHtml(reason,unavailable)+'</td>'
        +'<td class="pref-op">'+btn+'</td></tr>');
      if(p.profilePoints){
        rows.push('<tr class="pref-points-row"><td colspan="10">'+prefPointDetailHtml(p.profilePoints)+'</td></tr>');
      }
    });
    // 已保存首选被管理员关闭/删除时，保留一条红色提示，不能让它静默消失。
    if(pref.suffix&&!plans.some(p=>p.suffix===pref.suffix)){
      rows.push('<tr class="pref-row err"><td class="pref-name"><div class="pref-name-main">'+esc(pref.name||pref.suffix)+'</div>'+profileTagChips(pref.tags)+'</td>'
        +'<td colspan="8" class="pref-limit err">当前不可用：'+esc(pref.reason||'请重新选择')+'</td>'
        +'<td class="pref-op"><button type="button" class="pref-pick" disabled>不可选</button></td></tr>');
    }
    return '<div class="pref-proto" data-proto="'+proto+'"><div class="pref-proto-hd"><b>'+prefProtocolLabel(proto)+'</b><span'+(autoOn?'':(pref.active===false?' style="color:var(--red)"':''))+'>'+(autoOn?'默认自动':(pref.active===false?'已指定 · 当前不可用':'已指定'))+'</span></div>'
      +'<div class="pref-table-wrap"><table class="pref-table"><colgroup><col style="width:11%"><col style="width:13%"><col style="width:7%"><col style="width:6%"><col style="width:9.5%"><col style="width:9.5%"><col style="width:9.5%"><col style="width:9.5%"><col style="width:16%"><col style="width:8%"></colgroup>'
      +'<thead><tr><th>方案名</th><th>后缀</th><th>直连情况</th><th>高峰期</th>'+tierHeads+'<th>限额情况</th><th>操作</th></tr></thead><tbody>'+rows.join('')+'</tbody></table></div></div>';
  }).join('');
  if(prefSaving)host.querySelectorAll('button').forEach(b=>{b.disabled=true});
}
async function onPrefPick(ev){
  const btn=ev.target.closest('button[data-proto][data-suffix]');
  if(!btn||btn.disabled||prefSaving)return;
  const protocol=btn.dataset.proto;
  const suffix=btn.dataset.suffix||'';
  if(protocol!=='anthropic'&&protocol!=='responses')return;
  const picked=((D&&D.preferredProfiles&&D.preferredProfiles.plans&&D.preferredProfiles.plans[protocol])||[]).find(p=>p.suffix===suffix);
  prefSaving=true;renderPreferred();
  try{
    const r=await fetch('/api/my-preferred-profile',{method:'POST',headers:{'Authorization':'Bearer '+VK,'Content-Type':'application/json'},body:JSON.stringify({protocol:protocol,suffix:suffix})});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(j.error||'保存失败');
    const savedName=j.name||suffix;
    toast(suffix?(picked&&picked.active===false
      ? '首选已保存：'+savedName+'；该方案当前不可用，请求会直接失败，不会自动切换'
      : '首选方案已保存：'+savedName)
      :'已恢复默认自动（按方案组调度）');
    await load();
  }catch(e){toast(e.message||'保存失败')}
  finally{prefSaving=false;renderPreferred()}
}
// 「可直连」后缀芯片：点击复制完整入口地址。地址跟随当前访问环境
// （location.origin 含协议+域名/IP+端口），局域网 IP、域名、HTTPS 部署各自得到
// 各自的正确链接；复制用 navigator.clipboard，非安全上下文(HTTP)回退 execCommand。
async function copyDcText(t){
  try{
    if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(t);return true}
  }catch(e){}
  try{
    const ta=document.createElement('textarea');
    ta.value=t;ta.setAttribute('readonly','');
    ta.style.cssText='position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.appendChild(ta);ta.focus();ta.select();
    const ok=document.execCommand('copy');ta.remove();return ok;
  }catch(e){return false}
}
async function onPrefDcCopy(ev){
  const chip=ev.target.closest('.pref-dc-path[data-dc-copy]');
  if(!chip||prefSaving)return;
  const suffix=chip.dataset.dcCopy||'';
  if(!suffix)return;
  // OpenAI 类工具的 base_url 惯例以 /v1 结尾（自己再拼 /responses）；
  // Anthropic 工具（Claude Code）吃尾斜杠 base（自己拼 v1/messages）。
  const tail=(chip.dataset.dcProto==='responses')?('/'+suffix+'/v1'):('/'+suffix+'/');
  const url=location.origin+tail;
  const ok=await copyDcText(url);
  if(ok){
    const orig=chip.textContent;
    chip.classList.add('copied');chip.textContent='已复制';
    setTimeout(()=>{chip.classList.remove('copied');chip.textContent=orig},1400);
    toast('已复制直连入口：'+url);
  }else{
    // 复制失败（罕见：旧浏览器且权限受限）——把地址留在 toast 里供手动抄写
    toast('复制失败，请手动复制：'+url);
  }
}
// 模型表的「点数」列:只有点数模式才存在,服务端模板里的表头是静态的,所以这里
// 自己增删表头单元格(幂等),避免 tbody 与 thead 列数错位。
function syncPointsColumn(){
  const head=document.querySelector('#modelTable thead tr');
  if(!head)return false;
  const on=isPointsMode();
  let th=head.querySelector('th[data-points-col]');
  if(on&&!th){
    th=document.createElement('th');
    th.className='n';th.dataset.pointsCol='1';th.textContent='点数';
    th.title='点数计权（含点数倍率与系数）÷ '+fmtT(pointsUnit());
    head.appendChild(th);
  }
  if(!on&&th)th.remove();
  return on;
}
// ── 渲染分片 ──
// 常驻部分:工具条(协议/方案/申请加量)、meta、通知条、KPI 卡、签到条。都不依赖面板宽度,
// 面板隐藏时也能安全渲染 —— 30 秒轮询每次都刷新它们。
function renderChrome(){
  if(!D)return;
  const sel=document.getElementById('profileSel');
  // Always rebuild from the freshest D.availableProfiles (the backend narrows
  // the list when a protocol filter is active); keep the current selection.
  rebuildProfileOptions();
  sel.value=currentProfile;
  const curProto=(D.availableProfiles||[]).find(p=>p.suffix===currentProfile)?.protocol;
  const linkTag=currentProfile==='all'?(PROTO?' · 协议: '+(PROTO==='responses'?'OpenAI':'Anthropic'):''):' · 协议: '+(curProto==='responses'?'OpenAI':'Anthropic');
  const q=D.quota,t=D.today;
  const pct=q.limit>0?Math.min(100,Math.round(q.used/q.limit*100)):0;
  const color=pct>90?'var(--red)':pct>70?'var(--orange)':'var(--green)';
  document.getElementById('meta').innerHTML=D.username+' · 方案: '+D.profile+linkTag+(q.limit>0?' · <span style="color:'+color+'">'+pct+'% 已用</span> '+hpBar(pct,16)+rateTag(q)+(q.autoAdjusted?' <span class="tag">AUTO</span>':'')+(q.bonus>0?' <span class="tag" style="background:rgba(46,164,79,.12);color:var(--green)" title="'+bonusTip()+'">临时+'+fmtTk(q.bonus)+'</span>':'')+(q.resetApplied?' <span class="tag" title="管理员已重置今日用量，统计数据保留">已重置</span>':''):' · 无配额限制'+rateTag(q));
  renderQNotice(q);
  document.getElementById('cards').innerHTML=
    '<div class="card"><div class="l">今日用量 <span style="font-size:9px;color:var(--dim);font-weight:400">输入+输出</span></div><div class="v" data-cu="'+ioTokens(t)+'" data-cu-k style="color:var(--accent)">0</div></div>'+
    '<div class="card"><div class="l">今日请求</div><div class="v" data-cu="'+t.requests+'" data-cu-k style="color:var(--blue)">0</div></div>'+
    // Weighted card only appears when weighting is live — otherwise it would just
    // duplicate 今日用量 and add noise.
    (((q.rawUsed!=null&&q.rawUsed!==q.used)||(q.rate!==null&&q.rate!==undefined&&q.rate!==1))?'<div class="card" style="border-top:2px solid var(--accent)"><div class="l">计权用量 <span style="font-size:9px;color:var(--dim);font-weight:400">计入配额</span></div><div class="v" data-cu="'+q.used+'" data-cu-k style="color:var(--accent)">0</div>'+rateFootnote(q)+'</div>':'')+
    (q.limit>0?'<div class="card"'+(q.bonus>0?' style="border-top:2px solid var(--green)"':'')+'><div class="l">剩余额度'+(q.bonus>0?' <span class="tag" style="background:rgba(47,110,80,.1);color:var(--green)">含临时加量</span>':'')+'</div><div class="v" data-cu="'+q.remaining+'" data-cu-k style="color:'+color+'">0</div><div style="margin-top:8px">'+hpBar(pct,16)+'</div>'+rateFootnote(q)+'</div>'+
    '<div class="card"><div class="l">每日限额'+((q.rate!==null&&q.rate!==undefined&&q.rate!==1)?' <span style="font-size:9px;color:var(--dim);font-weight:400">计权口径</span>':'')+'</div><div class="v" data-cu="'+q.limit+'" data-cu-k style="color:var(--dim)">0</div>'+(q.bonus>0?'<div style="margin-top:6px;font-size:10px;color:var(--green);font-weight:550">基础 '+fmtTk(q.limit-q.bonus)+' + 临时 '+fmtTk(q.bonus)+'</div>':'')+'</div>':'')+
    // 输入/输出 merged into one card so all nine stats stay on a single row.
    '<div class="card"><div class="l">今日输入 / 输出</div><div class="v" style="font-size:19px"><span style="color:var(--green)">'+fmtTk(t.input)+'</span><span style="color:var(--dim2);font-weight:400"> / </span><span style="color:var(--orange)">'+fmtTk(t.output)+'</span></div><div style="margin-top:6px;font-size:10px;color:var(--dim);font-variant-numeric:tabular-nums">'+fmtT(t.input)+' / '+fmtT(t.output)+'</div></div>'+
    '<div class="card"><div class="l">今日缓存写入</div><div class="v" data-cu="'+t.cacheWrite+'" data-cu-k>0</div></div>'+
    '<div class="card"><div class="l">今日缓存命中</div><div class="v" data-cu="'+t.cacheRead+'" data-cu-k>0</div></div>';
  runCountUps(document.getElementById('cards'));
  renderCheckin();
  renderQuotaRequest();
}
// 配额相关两片都是纯 innerHTML,没有几何依赖,面板隐藏时渲染也不会画错 ——
// 所以它们跟着 30 秒轮询刷新,不走「切过去才画」那套(两个渲染函数各自见名)。
function cacheFactorVals(){
  const p=(typeof pointsData==='function'?pointsData():null)||{};
  const r=Number(p.cacheReadFactor),w=Number(p.cacheWriteFactor);
  return {read:Number.isFinite(r)?r:0.1,write:Number.isFinite(w)?w:0.01};
}
function renderModelTable(){
  // Model table. Two token columns side by side is the whole point: "实际" is what
  // the user spent, "计入配额" is what it cost them. The per-row multiplier is the
  // realised ratio (weighted/raw) — for a row that straddled a peak boundary or a
  // rate change that lands between the two configured values, which is correct.
  const mt=document.querySelector("#modelTable tbody");
  const models=Object.entries(D.models||{}).sort((a,b)=>b[1].requests-a[1].requests);
  // 倍率列展示的是「实际计权比例」(weighted/原始),weighted 是落表时算好的历史值,
  // 区间求和依然精确 —— 只有措辞跟窗口变(今日 / 区间)。
  const scopeW=D.usageRange?'区间实际计权比例':'今日实际计权比例';
  const anyWeighted=models.some(([,d])=>d.weighted!=null&&d.weighted!==d.total);
  const ptsOn=syncPointsColumn(),pu=pointsUnit(),cf=cacheFactorVals();
  if(!models.length){mt.innerHTML='<tr><td colspan="'+(ptsOn?9:8)+'" style="text-align:center;color:var(--dim)">暂无数据</td></tr>'}else{
    mt.innerHTML=models.map(([m,d])=>{
      const raw=d.total||0,w=d.weighted!=null?d.weighted:raw,bw=d.billingWeighted!=null?d.billingWeighted:w;
      const realised=raw>0?Math.round(w/raw*100)/100:null;
      const now=d.rate;
      // Show the realised ratio, and flag when the live rate differs from it (rate
      // changed today, or the day spanned a peak boundary).
      // 点数模式展示的是「点数倍率」（独立于额度池倍率）；非点数模式仍展示历史计权比例。
      const rateCell=ptsOn
        ? (now==null?'<span style="color:var(--dim)">-</span>':'<span title="当前点数倍率">×'+now+'</span>')
        : (realised==null?'<span style="color:var(--dim)">-</span>'
          :'<span'+(realised!==1?' style="color:var(--accent)"':'')+' title="'+scopeW+(now!=null&&now!==realised?'；当前时段该模型为 ×'+now:'')+'">×'+realised+(now!=null&&now!==realised?' <span style="color:var(--dim);font-size:10px">(现 ×'+now+')</span>':'')+'</span>');
      return '<tr><td style="color:var(--blue)">'+(d.profile||'-')+'</td>'
        +'<td style="color:var(--blue)">'+(d.model||m)+(d.rateIsDefault===false?' <span class="tag" style="font-size:9px">单独定价</span>':'')+'</td>'
        +'<td class="n">'+fmtT(d.requests)+'</td>'
        +'<td class="n" title="输入 '+fmtT(d.inputTokens||0)+' / 输出 '+fmtT(d.outputTokens||0)+'">'+fmtTk(raw)+'</td>'
        +'<td class="n" title="缓存读取 token，按点数价目的 '+cf.read+' 折算">'+fmtTk(d.cacheReadTokens||0)+'</td>'
        +'<td class="n" title="缓存写入 token，按点数价目的 '+cf.write+' 折算">'+fmtTk(d.cacheWriteTokens||0)+'</td>'
        +'<td class="n">'+rateCell+'</td>'
        +'<td class="n hl">'+fmtTk(w)+'</td>'
        +(ptsOn?'<td class="n" style="color:var(--accent)" title="计费计权 '+fmtTk(bw)+' / '+fmtT(pu)+'">'+(bw/pu).toFixed(1)+'</td>':'')+'</tr>';
    }).join("");
  }
  const note=document.getElementById('modelTableNote');
  const qq=D.quota||{};
  const cacheClause=(qq.cacheInInput&&(qq.cacheRead||0)>0&&((qq.cacheReadQuotaRate??0)<1))
    ?' <span style="white-space:nowrap">Responses 链路缓存命中 '+fmtTk(qq.cacheRead)+' 已剔除、不计入配额。</span>'
    :'';
  note.innerHTML=(anyWeighted
    ?'「实际 Token」是真实消耗，「计入配额」是按配额口径（各模型倍率；Responses/Codex 链路再剔除缓存命中）折算后从每日额度里扣掉的数额。倍率列为'+scopeW+'，跨高峰边界或期间调整过倍率时会落在两档之间。'
    :'当前没有倍率或缓存规则造成差异，实际消耗与计入配额相同。')
    +(ptsOn?' 「点数」列 = 实际点数计权（含缓存计费、点数倍率与系数）÷ '+fmtT(pu)+'（1 点 = '+fmtT(pu)+' 计费计权 token）。':'')
    +' 缓存读/写列是 token 量；点数模式按缓存读×'+cf.read+'、缓存写×'+cf.write+' 折算后再乘点数倍率，所以缓存读很大时点数会明显高于「实际 Token」。'
    +cacheClause;
}
// 客户端表:今天这些请求分别来自哪个 AI 客户端(Claude Code / Codex / ...)。
// 客户端与协议是两回事 —— Claude Code 和 zcode 都走 Anthropic 协议,zcode 还能走 OpenAI 协议,
// 所以这张表既不按方案分也不按协议分,只是把今天的量按调用方归一次。
// 没有倍率列:倍率是「模型 × 时段」的函数,与客户端无关;一个客户端下的请求可能横跨多个模型,
// 给它们合成一个倍率就是编造。额度口径仍看上面的模型表。
function renderClientTable(){
  const tb=document.querySelector("#clientTable tbody"),box=document.getElementById("clientBox");
  const clients=Object.entries(D.clients||{}).filter(([,d])=>(d.requests||0)>0).sort((a,b)=>b[1].total-a[1].total);
  if(!clients.length){box.style.display='none';return}
  box.style.display='';
  const sum=clients.reduce((a,[,d])=>a+(d.total||0),0);
  tb.innerHTML=clients.map(([c,d])=>{
    const pct=sum>0?d.total/sum*100:0;
    const isUnknown=c==='unknown';
    return '<tr><td'+(isUnknown?' style="color:var(--dim)"':' style="color:var(--blue)"')+'>'+clientLabel(c)+'</td>'
      +'<td class="n">'+fmtT(d.requests||0)+'</td>'
      +'<td class="n hl" title="输入 '+fmtT(d.inputTokens||0)+' / 输出 '+fmtT(d.outputTokens||0)+'">'+fmtTk(d.total||0)+'</td>'
      +'<td class="n">'+pct.toFixed(1)+'%</td></tr>';
  }).join("");
  const unknown=clients.find(([c])=>c==='unknown');
  document.getElementById('clientTableNote').innerHTML=
    '客户端依据请求头（User-Agent / X-App / Originator）判定，可被伪造，仅供参考。'
    +(unknown?' <span style="white-space:nowrap">其中 '+fmtT(unknown[1].requests||0)+' 次请求未能识别调用方。</span>':'');
}
function renderPlanStats(){
  const box=document.getElementById('planStatsBox'),tb=document.querySelector('#planStatsTable tbody');
  if(!box||!tb)return;
  const rows=D&&Array.isArray(D.profileStats)?D.profileStats:[];
  if(!isPointsMode()||!rows.length){box.style.display='none';return}
  box.style.display='';
  tb.innerHTML=rows.map(r=>'<tr><td style="color:var(--blue)">'+esc(r.profileName||r.profile||'-')+'</td>'
    +'<td class="n">'+fmtT(r.requests||0)+'</td>'
    +'<td class="n" title="输入+输出">'+fmtTk(r.tokens||0)+'</td>'
    +'<td class="n" style="color:var(--accent)">'+fmtPts(r.points||0)+'</td></tr>').join('');
  const rng=D.usageRange?('范围 '+D.usageRange.start+' ~ '+D.usageRange.end):'本周';
  document.getElementById('planStatsNote').textContent=rng+' · 只统计成功请求；点数为实际扣点。';
}

// 用量分析面板:两张 Chart.js 图按容器宽度绘制,面板隐藏时容器宽度是 0,建图会得到一张
// 空白图。所以这一片只在面板可见时渲染,切过去时由 paintSection() 补画。
// (使用日历已搬到概览,同理由 paintSection() 的 overview 分支补画。)
function renderAnalysisPane(){
  if(!D)return;
  const hc=document.getElementById("hourChart"),tc=document.getElementById("trendChart");
  // 口径标题:趋势图与模型表跟 ANA 日期筛选走(以服务端回显的 usageRange 为准);
  // 24 小时图恒为今天 —— D.hourly 没有日期维度,不参与筛选。
  const rangeEcho=D.usageRange||null;
  const rangeText=rangeEcho?('范围 '+rangeEcho.start+' ~ '+rangeEcho.end):'';
  const tt=document.getElementById('trendTitle');
  if(tt)tt.textContent=rangeEcho?rangeText:'近 7 天';
  const mtl=document.getElementById('modelTitle');
  if(mtl)mtl.textContent=rangeEcho?rangeText:'今日';
  // Hourly chart
  // 半小时槽位("HH:MM")同图上的 x 轴标签是同一个字符串,旧整点行的阶梯兜底在 ui.js 的 halfHourSlots 里。
  // D.hourly 是**只有今天**的一层 {hour: value} map(lib/personal-usage.mjs),没有日期维度,不做窗口过滤。
  // 口径沿用 ioTokens(输入+输出,不含缓存),与本页 KPI 卡、模型表一致;改折线后它移到右轴,
  // dataset 的 "Token(输入+输出)" 是唯一的口径提示,不能换成含义含缓存的 "总 Token"。
  const hrs=halfHourLabels();
  const ptsOn=isPointsMode(),pu=pointsUnit(),ph=D.pointHourly||{};
  const hData=Array.from({length:48},()=>({req:0,tokens:0,points:0}));
  for(const [i,h,w] of halfHourSlots(D.hourly)){
    hData[i].req+=(h.requests||0)*w;hData[i].tokens+=ioTokens(h)*w;
  }
  for(let i=0;i<hrs.length;i++){const p=ph[hrs[i]];if(p)hData[i].points+=p.points||0}
  if(C.h){C.h.destroy();C.h=null}
  // 双 Y 轴:请求数是几十、Token 是几百万,同轴会把请求数压成贴地一条线,所以必须分开。
  // 两个轴的 title 块刻意不加 —— .chart-row .box canvas 限高 190px,轴标题会吃掉约 15% 的绘图区,
  // 而图例已经写明两个单位,信息没有损失。图例同样沿用本页的内联写法,不引 dashboard 的 trendLegend()。
  if(hc)C.h=new Chart(hc,{type:"line",data:{labels:hrs,datasets:[{label:"请求数",data:hData.map(d=>d.req),borderColor:"#2f6e50",backgroundColor:"rgba(47,110,80,.12)",fill:true,tension:.28,pointRadius:0,pointHitRadius:10,pointBackgroundColor:"#2f6e50",pointHoverRadius:4,borderWidth:2,yAxisID:"y"},{label:"Token(输入+输出)",data:hData.map(d=>d.tokens),borderColor:"#181816",backgroundColor:"rgba(24,24,22,.08)",fill:true,tension:.28,pointRadius:0,pointHitRadius:10,pointBackgroundColor:"#181816",pointHoverRadius:4,borderWidth:2,yAxisID:"y1"}].concat(ptsOn?[{label:"点数",data:hData.map(d=>d.points),borderColor:"#c4a23a",backgroundColor:"rgba(196,162,58,.12)",fill:false,tension:.28,pointRadius:0,pointHitRadius:10,pointHoverRadius:4,borderWidth:2,yAxisID:"y2"}]:[])},options:{responsive:true,maintainAspectRatio:false,interaction:{mode:"index",intersect:false},plugins:{legend:{labels:{color:"#686863",font:{size:10}}},tooltip:{callbacks:{label:ctx=>ctx.dataset.label+": "+(ctx.dataset.label==="点数"?fmtPts(ctx.raw):fmtT(ctx.raw))}}},scales:{x:{ticks:{color:"#686863",font:{size:9},maxRotation:0,autoSkip:true,maxTicksLimit:12},grid:{display:false}},y:{type:"linear",position:"left",ticks:{color:"#2f6e50"},grid:{color:"rgba(24,24,22,.08)"}},y1:{type:"linear",position:"right",ticks:{color:"#181816",callback:v=>fmtTk(v)},grid:{drawOnChartArea:false}},y2:{type:"linear",position:"right",display:ptsOn,ticks:{color:"#c4a23a"},grid:{drawOnChartArea:false}}}}});
  // Trend chart —— 服务端恒给逐日序列;窗口跨度超过 92 天时按月合并再画,
  // 逐日点会密到没有可读性(月份标签保留 YYYY-MM 全串,与日的 MM-DD 区分开)。
  const trows=D.trend||[];
  let tlabels=trows.map(d=>d.date.slice(5)),tdata=trows.map(d=>d.total),tpoints=trows.map(d=>d.points||0);
  if(trows.length>1&&(Date.parse(trows[trows.length-1].date+'T00:00:00Z')-Date.parse(trows[0].date+'T00:00:00Z'))/DAY>92){
    const byMonth={};
    for(const r of trows){
      const k=r.date.slice(0,7);
      if(!byMonth[k])byMonth[k]={total:0,points:0};
      byMonth[k].total+=r.total;byMonth[k].points+=(r.points||0);
    }
    const months=Object.keys(byMonth).sort();
    tlabels=months;tdata=months.map(k=>byMonth[k].total);tpoints=months.map(k=>byMonth[k].points);
  }
  if(C.t){C.t.destroy();C.t=null}
  if(tc)C.t=new Chart(tc,{type:"line",data:{labels:tlabels,datasets:[{label:"总Token(含缓存)",data:tdata,borderColor:COL[0],backgroundColor:"rgba(47,110,80,.12)",fill:true,tension:.28,pointRadius:2,borderWidth:2,yAxisID:"y"}].concat(ptsOn?[{label:"点数",data:tpoints,borderColor:"#c4a23a",backgroundColor:"rgba(196,162,58,.10)",fill:false,tension:.28,pointRadius:2,borderWidth:2,yAxisID:"y2"}]:[])},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{labels:{color:"#686863",font:{size:10}}},tooltip:{callbacks:{label:ctx=>ctx.dataset.label+": "+(ctx.dataset.label==="点数"?fmtPts(ctx.raw):fmtT(ctx.raw))}}},scales:{x:{ticks:{color:"#686863"},grid:{display:false}},y:{ticks:{color:"#686863",callback:v=>fmtTk(v)},grid:{color:"rgba(24,24,22,.08)"}},y2:{type:"linear",position:"right",display:ptsOn,ticks:{color:"#c4a23a"},grid:{drawOnChartArea:false}}}}});
  renderModelTable();
  renderClientTable();
  renderPlanStats();
}
// Price list: what each alias costs right now. Answers "为什么额度掉这么快" before
// the user spends, not after. Cheapest first — the cheap option should be the one
// that catches the eye.
function renderRateCard(){
  const box=document.getElementById('rateCardBox'),body=document.getElementById('rateCardBody');
  if(!box||!body)return;
  const cards=D.rateCard?[D.rateCard]:(D.rateCards||[]);
  const ptsOn=isPointsMode(),pu=pointsUnit();
  const tabEl=document.getElementById('ratesTabLabel');
  if(tabEl)tabEl.textContent=ptsOn?'点数价目表':'配额价目表';
  // 点数用户即使全是默认 ×1.00 也要看到点数额率；旧配额模式仍只在有单独定价时展开。
  const meaningful=cards.filter(c=>c&&c.rows.length&&(ptsOn||c.rows.some(r=>r.custom)||c.defaultPeak!==1||c.defaultOffPeak!==1));
  if(!meaningful.length){box.style.display='none';return}
  box.style.display='';
  const nameEl=document.getElementById('rateCardName'),hintEl=document.getElementById('rateCardHint');
  if(nameEl)nameEl.textContent=ptsOn?'点数价目表':'配额价目表';
  if(hintEl)hintEl.textContent=ptsOn
    ?'当前时段每个模型消耗多少点数；1 点 = '+fmtT(pu)+' 计费计权 token'
    :'当前时段每个模型消耗 1 token 扣多少额度';
  // 点数模式:多一列「每百万 token 约多少点」,把倍率直接翻译成用户预算的单位。
  // 换算只依赖倍率(rate × 1e6 / unit),缓存命中不计入这列的估算,标注在表头上。
  const colW=ptsOn?'18%;34%;12%;14%;22%':'20%;42%;16%;22%';
  body.innerHTML=meaningful.map(c=>{
    const rows=c.rows.map(r=>'<tr><td style="color:var(--blue)">'+r.alias+'</td>'
      +'<td style="color:var(--dim);font-size:11px;overflow:hidden;text-overflow:ellipsis">'+r.model+'</td>'
      +'<td class="n"'+(r.rate<1?' style="color:var(--green);font-weight:600"':r.rate>1?' style="color:var(--orange);font-weight:600"':'')+'>×'+r.rate+'</td>'
      +'<td class="n" style="color:var(--dim);font-size:11px">'+(r.custom?'峰 ×'+r.peak+' / 谷 ×'+r.offPeak:'跟随默认')+'</td>'
      +(ptsOn?'<td class="n" style="font-weight:600" title="按当前倍率换算：1,000,000 × ×'+r.rate+' ÷ '+fmtT(pu)+' 点，未计缓存优惠">'+(r.rate*1000000/pu).toFixed(1)+'</td>':'')
      +'</tr>').join('');
    return '<div style="margin-bottom:14px">'
      +'<div style="font-size:12px;font-weight:600;margin-bottom:6px">'+c.profile
      +' <span class="tag" style="background:rgba(0,0,0,.04);color:'+(c.inPeak?'var(--orange)':'var(--green)')+'">'+(c.inPeak?'高峰时段':'低谷时段')+'</span>'
      +' <span style="font-size:10px;color:var(--dim);font-weight:400">默认 ×'+(c.inPeak?c.defaultPeak:c.defaultOffPeak)+'</span></div>'
      +'<table style="min-width:auto;table-layout:fixed;width:100%"><thead><tr>'
      +'<th style="width:'+colW.split(';')[0]+'">别名</th><th style="width:'+colW.split(';')[1]+'">实际模型</th>'
      +'<th class="n" style="width:'+colW.split(';')[2]+'">'+(ptsOn?'当前点数倍率':'当前倍率')+'</th><th class="n" style="width:'+colW.split(';')[3]+'">峰/谷</th>'
      +(ptsOn?'<th class="n" style="width:'+colW.split(';')[4]+'">约点数/百万 <span style="font-weight:400;color:var(--dim)">未计缓存</span></th>':'')
      +'</tr></thead><tbody>'+rows+'</tbody></table>'
      +'</div>';
  }).join('')
    +'<div class="note" style="font-size:11px;color:var(--dim)">倍数越低越省'+(ptsOn?'点数':'额度')+'：×0.5 表示消耗 1000 token 只扣 500 '+(ptsOn?'计权':'额度')+'。倍数随时段自动切换，调整只影响之后的请求。'
    +(ptsOn?' 每 100 万 token 扣 ×'+ (1000000/pu) +' 倍率的点数（1 点 = '+fmtT(pu)+' 计权 token），缓存命中按页面原有规则折算。':'')
    +'</div>';
}
let calRz;window.addEventListener('resize',function(){clearTimeout(calRz);calRz=setTimeout(function(){if(D&&SECTION==='overview')renderCalendar()},150)});
// ── 产出画像(仅本人;拉 /api/production/me,接口不可用时整块隐藏)──
// 注意:本文件是独立的外部资源(/assets/my-usage.js),不再是服务端模板字符串的一部分,
(function loadProdMe(){
  const ph=esc;
  fetch('/api/production/me?range=7d',{headers:{'Authorization':'Bearer '+VK}})
    .then(r=>r.ok?r.json():Promise.reject(new Error('未开放')))
    .then(d=>{
      const net=d.days.reduce((x,y)=>x+(y.la-y.ld),0);
      const edits=d.days.reduce((x,y)=>x+y.edits,0);
      const errs=d.days.reduce((x,y)=>x+y.errs,0);
      const failPct=edits?Math.round(errs*100/edits):0;
      // 阈值着色:失败率 <10% 绿 / 10-30% 默认 / ≥30% 橙;缓存命中率 ≥90% 绿 / 80-90% 黄 / <80% 红。
      // .card .v 的 color 带 !important,着色要落在内层 span 上才会生效。
      const failColor=failPct>=30?'color:var(--orange)':(failPct<10?'color:var(--green)':'');
      const hitPct=d.health?Math.round(d.health.ratio*100):0;
      const hitColor=hitPct>=90?'color:var(--green)':(hitPct>=80?'color:var(--yellow)':'color:var(--red)');
      const val=(v,c)=>'<div class="v">'+(c?'<span style="'+c+'">'+v+'</span>':v)+'</div>';
      document.getElementById('prodMeMetrics').innerHTML=
        '<div class="card"><div class="l">净产出(行)</div>'+val(net.toLocaleString('zh-CN'))+'</div>'+
        '<div class="card"><div class="l">编辑次数</div>'+val(edits)+'</div>'+
        '<div class="card"><div class="l">失败率</div>'+val(failPct+'%',failColor)+'</div>'+
        (d.health?'<div class="card"><div class="l">缓存命中率 <span style="font-size:9px;color:var(--dim);font-weight:400">近7天</span></div>'+val(hitPct+'%',hitColor)+(d.health.advice?'<div style="font-size:10px;color:var(--dim);margin-top:6px;line-height:1.5">'+ph(d.health.advice)+'</div>':'')+'</div>':'');
      document.getElementById('prodMeTrend').textContent='日趋势:'+(d.days.map(x=>x.date.slice(5)+':'+(x.la-x.ld)+'行').join(' · ')||'暂无');
      document.getElementById('prodMeLangs').innerHTML='语言分布:'+(d.languages.length?d.languages.map(l=>'<span style="display:inline-block;font-size:10px;color:var(--dim);border:1px solid var(--border-strong);border-radius:9px;padding:1px 8px;margin:0 4px 4px 0">'+ph(l.ext||'其他')+' +'+l.la+'</span>').join(''):'暂无');
    })
    .catch(()=>{const el=document.getElementById('prodProfile');if(el)el.style.display='none'});
})();
// ── 日期范围筛选(用量分析 / 会话使用情况,两个面板各自独立)──────────────
// preset 为空 = 服务端默认窗口(两块都是近 7 天),请求不带日期参数;
// 选了预设或手填日期则带 start/end(北京日期串),由服务端 parseDateRange 校验归一
// (非法 400、起止倒换对调、跨度上限 400 天)。预设窗口与 dashboard 周期 tabs 同语义:
// 今日 / 本周(周一起)/ 本月(1 日起)/ 今年(1 月 1 日起),均北京时间。
const DAY=86400000;
const RANGE_PRESETS=[['today','今日'],['week','本周'],['month','本月'],['year','今年']];
// 两个面板各带默认选中档:用量分析默认「今日」,会话使用情况默认「本周」。
// 边界在脚本载入时算一次;跨天挂着不刷新的话窗口会停在昨天,重选一次预设即恢复。
function initState(def){
  const b=presetBounds(def);
  return{def:def,preset:def,start:b.start,end:b.end};
}
const ANA=initState('week');   // 用量分析:/api/my-usage 的趋势 + 模型/客户端表
const SESS=initState('week');   // 会话使用情况:/api/my-activity(项目分布随之)
function presetBounds(p){
  const shifted=new Date(Date.now()+8*3600000);
  const td=shifted.toISOString().slice(0,10);
  if(p==='today')return{start:td,end:td};
  if(p==='week'){
    const dow=(shifted.getUTCDay()+6)%7;  // 周一=0
    return{start:new Date(Date.UTC(shifted.getUTCFullYear(),shifted.getUTCMonth(),shifted.getUTCDate()-dow)).toISOString().slice(0,10),end:td};
  }
  if(p==='month')return{start:shifted.toISOString().slice(0,7)+'-01',end:td};
  if(p==='year')return{start:shifted.toISOString().slice(0,4)+'-01-01',end:td};
  return null;
}
// 两个面板共用同一个控件构建:pill-seg 预设 + 起止 date input + 重置。state 直接读写
// 传入对象(ANA/SESS),控件重画只是回填与高亮,不持有自己的状态。
function renderRangeCtl(boxId,state,onChange){
  const box=document.getElementById(boxId);
  if(!box)return;
  const dateCss='font-size:11px;padding:2px 4px;border:1px solid var(--border-strong);border-radius:6px;background:transparent;color:var(--text)';
  box.innerHTML='<div class="pill-seg" role="tablist" aria-label="快捷周期">'
    +RANGE_PRESETS.map(function(p){
      return '<button type="button" role="tab" aria-selected="'+(p[0]===state.preset)+'" data-preset="'+p[0]+'"'+(p[0]===state.preset?' class="on"':'')+'>'+p[1]+'</button>';
    }).join('')+'</div>'
    +'<div style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--dim)">'
    +'<input type="date" aria-label="开始日期" data-edge="start" value="'+esc(state.start)+'" style="'+dateCss+'">'
    +'<span>~</span>'
    +'<input type="date" aria-label="结束日期" data-edge="end" value="'+esc(state.end)+'" style="'+dateCss+'">'
    +'<button type="button" data-reset="1" style="font-size:11px;color:var(--dim);background:none;border:1px solid var(--border-strong);border-radius:6px;padding:2px 8px;cursor:pointer">重置</button>'
    +'</div>';
  box.onchange=function(e){
    const inp=e.target.closest('input[data-edge]');
    if(!inp)return;
    if(inp.dataset.edge==='start')state.start=inp.value||'';else state.end=inp.value||'';
    if(state.start&&state.end&&state.start>state.end){const t=state.start;state.start=state.end;state.end=t}
    state.preset=(state.start||state.end)?'custom':'';
    renderRangeCtl(boxId,state,onChange);  // 重画:回填对调后的值、同步预设高亮
    onChange();
  };
  box.onclick=function(e){
    const p=e.target.closest('button[data-preset]');
    if(p&&!p.classList.contains('on')){
      state.preset=p.dataset.preset;
      const b=presetBounds(state.preset);state.start=b.start;state.end=b.end;
      renderRangeCtl(boxId,state,onChange);onChange();return;
    }
    if(e.target.closest('button[data-reset]')){
      // 重置回到本面板的默认档(用量分析=今日,会话=本周),不是清空筛选。
      const b=presetBounds(state.def);state.preset=state.def;state.start=b.start;state.end=b.end;
      renderRangeCtl(boxId,state,onChange);onChange();
    }
  };
}
function analysisRangeChanged(){load()}
function sessRangeChanged(){ACT.data=null;fetchActivity()}
// 轮询治理:页面隐藏/最小化时暂停 30s 轮询(后台标签挂一天也不再持续打满出网),
// 切回可见时立即刷一次。轮询走 slim(不带使用日历)。
load();
setInterval(function(){if(!document.hidden)load(true)},30000);
document.addEventListener('visibilitychange',function(){if(!document.hidden)load(true)});


// ── 请求点数明细（成员凭证）────────────────────────────────────────────────
// 一请求一条，游标分页；不随 30 秒轮询刷新，避免用户正在翻页时列表跳动。
const PR={items:[],loaded:false,loading:false,error:'',page:1,cursors:[null],total:0,totalPages:1};
const PR_PAGE_SIZE=20;
function prTime(ms){
  if(!ms)return '—';
  try{return new Date(ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}catch(e){return '—'}
}
function prRange(){
  const s=document.getElementById('prStart'),e=document.getElementById('prEnd');
  return {start:s?s.value:'',end:e?e.value:''};
}
function prSetRange(range){
  if(!range)return;
  const s=document.getElementById('prStart'),e=document.getElementById('prEnd');
  if(s&&!s.value&&range.start)s.value=range.start;
  if(e&&!e.value&&range.end)e.value=range.end;
}
function prPages(){
  const n=Math.max(1,Number(PR.total)||0);
  return Math.max(1,Math.ceil(n/PR_PAGE_SIZE));
}
function renderRequestSummary(j){
  const box=document.getElementById('prSummary');if(!box)return;
  if(!j.enabled){
    box.innerHTML='<div class="card"><div class="k">点数明细</div><div class="v" style="font-size:14px">未启用点数预算</div><div class="s">启用后每次请求会在这里留下扣点记录</div></div>';
    return;
  }
  const sm=j.summary||{};
  const sameDay=!!(j.range&&j.range.start&&j.range.start===j.range.end);
  const total=Number.isFinite(j.total)?j.total:(sm.requests||0);
  box.innerHTML='<div class="card"><div class="k">'+(sameDay?'当日合计':'区间合计')+'</div><div class="v">'+fmtPts(sm.points||0)+' <span style="font-size:12px;color:var(--dim)">点</span></div><div class="s">'+fmtT(sm.requests||0)+' 次请求 · 共 '+fmtT(total)+' 条</div></div>'
    +'<div class="card"><div class="k">计费计权</div><div class="v">'+fmtWan(sm.billingWeightedTokens||0)+'</div><div class="s">已按点数倍率与系数折算</div></div>';
}
// 类型徽章：该次 API 调用是谁引发的。Agent 客户端里用户发一条消息，客户端会在
// 后台连续调多次 API（工具调用循环）——末条消息是工具结果回传的行是循环后续调用，
// 是用户自然输入的行才是用户提问。历史记录/无法判定的形态显示「未知」。
function prKindBadge(kind){
  if(kind==='user')return '<span style="display:inline-block;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;color:#1d4ed8;background:#dbeafe;white-space:nowrap" title="本行由你的输入直接引发（请求末条是用户消息）">用户提问</span>';
  if(kind==='tool')return '<span style="display:inline-block;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;color:#9a3412;background:#ffedd5;white-space:nowrap" title="本行由工具调用循环引发（请求末条是工具结果回传）">工具调用</span>';
  return '<span style="display:inline-block;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;color:#6b7280;background:#f3f4f6;white-space:nowrap" title="无法判定：功能上线前的历史记录，或请求形态不适用">未知</span>';
}
// 客户端徽章：按请求头识别的发起客户端着色（依据请求头判定，可被伪造，仅供参考）。
// 词汇来自 extractClientSignal:originator 头 / UA 首个 product token / x-app，兜底 unknown。
function prClientBadge(client){
  const raw=String(client||'');
  const c=raw.toLowerCase();
  let label,color,bg;
  if(c.startsWith('claude-cli')||c.startsWith('claude-code')){label='Claude Code';color='#1d4ed8';bg='#dbeafe';}
  else if(c.startsWith('codex')){label='Codex';color='#047857';bg='#d1fae5';}
  else if(c.startsWith('minimax')){label='MiniMax';color='#0f766e';bg='#ccfbf1';}
  else if(c.startsWith('deepseek')){label='DeepSeek';color='#b45309';bg='#fef3c7';}
  else if(!c||c==='unknown'){label='未识别';color='#6b7280';bg='#f3f4f6';}
  else{label=raw.slice(0,24);color='#4b5563';bg='#eef2f7';}
  return '<span style="display:inline-block;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;color:'+color+';background:'+bg+';white-space:nowrap" title="发起工具: '+esc(raw||'unknown')+'（依据请求头判定，可被伪造）">'+esc(label)+'</span>';
}
function renderRequests(){
  const body=document.getElementById('prTableBody');if(!body)return;
  if(PR.error){body.innerHTML='<tr><td colspan="10" class="empty">'+esc(PR.error)+'</td></tr>'}
  else if(!PR.items.length){
    body.innerHTML='<tr><td colspan="10" class="empty">'+(PR.loading?'加载中…':'暂无请求记录')+'</td></tr>';
  }else{
    body.innerHTML=PR.items.map(function(r){
      return '<tr>'
        +'<td title="'+esc(r.day)+'">'+esc(prTime(r.at))+'</td>'
        +'<td>'+prKindBadge(r.turnKind)+'</td>'
        +'<td>'+prClientBadge(r.client)+'</td>'
        +'<td>'+esc(r.profileName||r.profile||'—')+'<div class="note" style="font-size:10px">/'+esc(r.profile||'')+'</div></td>'
        +'<td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+esc(r.model||'')+'">'+esc(r.model||'—')+'</td>'
        +'<td class="n">'+fmtT(r.inputTokens||0)+'</td>'
        +'<td class="n">'+fmtT(r.outputTokens||0)+'</td>'
        +'<td class="n">读 '+fmtT(r.cacheReadTokens||0)+'<div class="note" style="font-size:10px">写 '+fmtT(r.cacheCreationTokens||0)+'</div></td>'
        +'<td class="n">×'+Number(r.pointRate==null?1:r.pointRate).toFixed(2)+'</td>'
        +'<td class="n" style="font-weight:600">'+fmtPts(r.points||0)+' 点</td>'
        +'</tr>';
    }).join('');
  }
  const totalPages=prPages();
  if(PR.page>totalPages)PR.page=totalPages;
  const info=document.getElementById('prPageInfo');
  if(info)info.textContent='第 '+PR.page+' / '+totalPages+' 页 · 共 '+fmtT(PR.total||0)+' 条';
  const prev=document.getElementById('prPrev'),next=document.getElementById('prNext');
  if(prev)prev.disabled=PR.loading||PR.page<=1;
  if(next)next.disabled=PR.loading||PR.page>=totalPages;
  const note=document.getElementById('prNote');
  if(note)note.textContent='只记录成功请求；失败/被拒请求不扣点也不入表。保留 90 天，按请求完成时间倒序。';
}
async function fetchRequests(mode){
  if(PR.loading)return;
  mode=mode||'reset';
  if(mode==='reset'){
    PR.page=1;PR.cursors=[null];PR.items=[];PR.total=0;PR.totalPages=1;PR.loaded=false;PR.error='';
  }else if(mode==='next'){
    const totalPages=prPages();
    if(PR.page>=totalPages)return;
    const last=PR.items[PR.items.length-1];
    if(!last)return;
    PR.cursors[PR.page+1]=last.id;
    PR.page+=1;
  }else if(mode==='prev'){
    if(PR.page<=1)return;
    PR.page-=1;
  }
  PR.loading=true;
  const r=prRange();
  let qs='limit='+PR_PAGE_SIZE;
  if(r.start)qs+='&start='+encodeURIComponent(r.start);
  if(r.end)qs+='&end='+encodeURIComponent(r.end);
  if(PR.cursors[PR.page])qs+='&beforeId='+encodeURIComponent(PR.cursors[PR.page]);
  try{
    const res=await fetch('/api/my-usage/requests?'+qs,{headers:{'Authorization':'Bearer '+VK}});
    const j=await res.json();
    if(!res.ok)throw new Error(j.error||('HTTP '+res.status));
    prSetRange(j.range);
    PR.items=(j.items||[]).slice();
    PR.total=Number.isFinite(j.total)?j.total:((j.summary&&j.summary.requests)||0);
    PR.totalPages=prPages();
    PR.loaded=true;PR.error='';
    renderRequestSummary(j);
  }catch(e){
    PR.error=e.message||'加载失败';
    PR.items=[];
  }
  PR.loading=false;
  renderRequests();
}
function ensureRequests(){
  if(PR.loaded||PR.loading)return;
  // 默认只看当天；要看历史必须自己改日期后点“查询”。服务端默认同样是当天。
  const s=document.getElementById('prStart'),e=document.getElementById('prEnd');
  if(s&&!s.value){const t=new Date(Date.now()+8*3600*1000).toISOString().slice(0,10);s.value=t;if(e&&!e.value)e.value=t}
  fetchRequests('reset');
}
(function bindRequestDetail(){
  const reload=document.getElementById('prReload');
  if(reload)reload.addEventListener('click',function(){fetchRequests('reset')});
  const prev=document.getElementById('prPrev');
  if(prev)prev.addEventListener('click',function(){fetchRequests('prev')});
  const next=document.getElementById('prNext');
  if(next)next.addEventListener('click',function(){fetchRequests('next')});
})();

// ── 面板切换 ──
// 菜单按功能划分:概览(含使用日历、各方案配额、产出画像)/ 配额价目表 /
// 用量分析(图表、模型表、客户端用量、项目分布)/ 请求明细(逐请求点数凭证)/ 会话使用情况 / 团队排行榜 /
// 代码评审 / 通知设置 / 配置 Agent(Claude Code / Codex / MCP 三份 setup-guide
// 内嵌分区合一,分区内用 agentTabs 子 Tab 切换)。
// 顺序即导航顺序,id 由 setSection() 按 'mu-tab-'+s / 'mu-panel-'+s 硬拼 ——
// 增删菜单必须与 lib/pages.mjs 的按钮和面板同时改,否则切换会静默失效。
const SECTIONS=['overview','points','rates','analysis','requests','sessions','leaderboard','review','notify','agent'];
function setSection(name,focus){
  if(SECTIONS.indexOf(name)<0)name='overview';
  SECTION=name;
  SECTIONS.forEach(function(s){
    const btn=document.getElementById('mu-tab-'+s),panel=document.getElementById('mu-panel-'+s);
    const on=s===name;
    if(btn){btn.classList.toggle('active',on);btn.setAttribute('aria-selected',String(on));btn.tabIndex=on?0:-1}
    if(panel){panel.hidden=!on;panel.classList.toggle('active',on)}
  });
  if(focus){const b=document.getElementById('mu-tab-'+name);if(b)b.focus()}
  paintSection();
}
// 手动刷新:只刷新当前菜单。概览/点数/价目表/用量分析共用 /api/my-usage 主载荷,
// 其余菜单各有自己的接口;不要把「刷新当前」做成整页重载,否则会丢筛选条件和滚动位置。
async function refreshMyUsageSection(){
  if(SECTION==='requests'){await fetchRequests('reset');return}
  if(SECTION==='sessions'){await fetchActivity();return}
  if(SECTION==='leaderboard'){await fetchLeaderboard();return}
  if(SECTION==='review'){await fetchMyReview();loadReviewBadge();return}
  if(SECTION==='notify'){await loadMyNotify();return}
  // 概览要用 370 天日历,必须拉全量;其余共用主载荷的菜单走 slim,少传几十 KB 日历。
  await load(SECTION!=='overview');
}
async function manualMyRefresh(btn){
  if(!btn||btn.disabled)return;
  const label=btn.textContent;
  btn.disabled=true;btn.textContent='刷新中…';
  try{await refreshMyUsageSection();toast('已刷新')}
  catch(e){toast('刷新失败: '+((e&&e.message)||e))}
  finally{btn.disabled=false;btn.textContent=label}
}
(function bindMyManualRefresh(){
  const btn=document.getElementById('myManualRefreshBtn');
  if(btn)btn.addEventListener('click',function(){manualMyRefresh(btn)});
})();
// 切到「用量分析」/「概览」才补画:隐藏期间容器宽度为 0,提前建图/排日历都会画错。
// 日历现在挂在概览里,所以两个分支都要有 —— 少了 overview 这一支,切回概览会看到一张
// 按 0 宽排出来、被压到 9px 下限的日历。
// 「会话使用情况」不在补画之列:活动那两块全靠 CSS 排版,从容器读宽度的只有 renderCalendar,
// 所以在面板还隐藏时就把 innerHTML 写好是安全的,这里只需保证数据到位。
// 排行榜首次进入才请求,且不参与 30 秒轮询 —— 它和 D 是两份数据,不必跟着刷新。
function paintSection(){
  if(SECTION==='analysis'){
    if(D)renderAnalysisPane();
    if(C.h)C.h.resize();
    if(C.t)C.t.resize();
    ensureActivity();   // 项目分布与会话使用情况共用一份载荷,从哪个入口进来都拉它
  }else if(SECTION==='overview'){
    if(D)renderCalendar();
  }else if(SECTION==='requests'){
    ensureRequests();
  }else if(SECTION==='sessions'){
    ensureActivity();   // 已拉过是空操作;正在拉时 fetchActivity() 自己会早退
  }else if(SECTION==='leaderboard'){
    ensureLeaderboard();
  }else if(SECTION==='review'){
    ensureMyReview();
    markReviewSeen();          // 打开这个分区就算「看过了」→ 角标归零
  }else if(SECTION==='notify'){
    ensureMyNotify();
  }
}
(function bindMyUsageNav(){
  const nav=document.getElementById('myUsageNav');
  if(!nav)return;
  nav.addEventListener('click',function(e){
    const b=e.target.closest('.nav-btn');
    if(b)setSection(b.dataset.section,false);
  });
  nav.addEventListener('keydown',function(e){
    if(['ArrowDown','ArrowRight','ArrowUp','ArrowLeft','Home','End'].indexOf(e.key)<0)return;
    const btns=[].slice.call(nav.querySelectorAll('.nav-btn'));
    const i=btns.indexOf(document.activeElement);
    if(i<0)return;
    let n=i;
    if(e.key==='ArrowDown'||e.key==='ArrowRight')n=(i+1)%btns.length;
    else if(e.key==='ArrowUp'||e.key==='ArrowLeft')n=(i-1+btns.length)%btns.length;
    else if(e.key==='Home')n=0;
    else n=btns.length-1;
    e.preventDefault();
    setSection(btns[n].dataset.section,true);
  });
})();

// ── 排行榜 ──
// 维度清单、单位、以及「好的方向」全部由服务端随响应下发,前端不硬编码 ——
// 加维度只改 lib/leaderboard.mjs 一处,不会出现前后端各写一份而慢慢漂移。
// 默认维度/窗口同理:首次请求不带参数,服务端回落后再把结果同步回 LB,默认值只写一遍。
const LB={dim:'',win:'',data:null,error:'',loading:false};
const LB_WINDOWS=[['today','今日'],['week','本周'],['month','本月']];
// 皇冠只给领奖台最高的那张。SVG 的初始 fill 是黑、初始 stroke 是 none,所以下面这串
// 属性一个都不能省:少了 fill="none" 闭合路径会糊成一团实心黑块,少了 stroke 开放路径
// 什么都画不出来,而且两者都是静默的 —— 不报错,只是画错。stroke-width 取 2.5:viewBox 24
// 缩到 18px 是 0.75 倍,写 2 只有 1.5px,细得不像图标(与侧栏 navIco 同规格)。
const LB_CROWN='<svg class="lb-crown" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 15 4 7.5l4.2 3L12 5l3.8 5.5L20 7.5 18.5 15z"/><path d="M4 17.5h16"/></svg>';
// 升起动效只播一次。置位点必须写在真的渲染出领奖台的那个分支里 —— 写在函数开头会被
// 上面「加载中」那次占位渲染白白消耗掉(首次进入走的就是那条路),动画就永远不会播。
let lbPodiumDone=false;
function fmtLbVal(v){
  if(v==null)return'';
  if(Math.abs(v)>=10000)return fmtTk(v);
  return Number.isInteger(v)?fmtT(v):v.toFixed(1);
}
// 列表行与奖牌卡共用一套取值渲染。抽出来不只是去重:fmtLbVal(null) 返回的是**空串**,
// 少了 has 判断就会渲染出「一个孤零零的单位挂在空值后面」;而 unit 是服务端原样下发的,
// fmtLbVal 返回的字符串里**已经把 k/M 后缀烤进去了**,所以单位只能整个 esc 出去,
// 千万别按「数字 + 单位」的样子把后缀再拆一份进来。
function lbValueHtml(cls,v,unit){
  const has=v!=null;
  return '<div class="'+cls+(has?'':' none')+'">'
    +(has?'<b>'+fmtLbVal(v)+'</b><span>'+esc(unit||'')+'</span>':'<b>无数据</b>')
    +'</div>';
}
// 「样本不足」行内标。服务端已把不达标者排到达标者之后(low_sample),
// 这里只负责把原因讲清:有值的是「有观测但样本不够」;没值还标 low_sample 的是
// 质量分特例 —— 编辑过但不足门槛次数,不参与归一化,所以是「不评分」而非「无数据」。
function lbLowHtml(r,d){
  if(!r.low_sample)return'';
  if(r.value!=null)return' · <span class="lb-low">样本不足</span>';
  const ms=d.minSample||{};
  return' · <span class="lb-low">编辑 '+fmtT(r.detail.edit_count||0)+' 次,不足 '+(ms.min||0)+' 次不评分</span>';
}
function renderLbSegs(){
  const dimBox=document.getElementById('lbDim');
  if(dimBox){
    dimBox.innerHTML=((LB.data&&LB.data.dimensions)||[]).map(function(x){
      return '<button type="button" role="tab" aria-selected="'+(x.key===LB.dim)+'" data-dim="'+esc(x.key)+'" class="'+(x.key===LB.dim?'on':'')+'">'+esc(x.label)+'</button>';
    }).join('');
  }
  const winBox=document.getElementById('lbWin');
  if(winBox){
    winBox.innerHTML=LB_WINDOWS.map(function(w){
      return '<button type="button" role="tab" aria-selected="'+(w[0]===LB.win)+'" data-win="'+w[0]+'" class="'+(w[0]===LB.win?'on':'')+'">'+w[1]+'</button>';
    }).join('');
  }
}
function renderLeaderboard(){
  const board=document.getElementById('lbBoard'),sub=document.getElementById('lbSub'),note=document.getElementById('lbNote');
  if(!board)return;
  renderLbSegs();
  if(LB.error){board.innerHTML='<div class="lb-msg">加载失败：'+esc(LB.error)+'</div>';if(sub)sub.textContent='';if(note)note.innerHTML='';return}
  if(!LB.data){board.innerHTML='<div class="lb-msg">加载中…</div>';if(sub)sub.textContent='';return}
  const d=LB.data;
  // 服务端回落的维度/窗口同步回来,保证按钮高亮与真实的排序口径一致
  if(d.dimension)LB.dim=d.dimension;
  if(d.window)LB.win=d.window;
  renderLbSegs();
  if(sub)sub.textContent=(d.from||'')+' ~ '+(d.to||'');
  if(note)note.innerHTML=(d.hint?'<span class="lb-hint">'+esc(d.hint)+'</span>':'')+(d.note?'<span class="lb-flag">'+esc(d.note)+'</span>':'');
  const rows=d.rows||[],c=d.cohort||{};
  if(!rows.length){board.innerHTML='<div class="lb-msg">本期还没有人产生用量</div>';return}
  // 领奖台只在「够格」时才出现:排满三个人,而且三个人都有真实数字、都过了样本门槛。
  // 榜单常常只有一两行(lib/leaderboard.mjs 那边写着「那不是故障而是实情」),一行时立起
  // 一座戴皇冠的金卡,是把微不足道的「赢」渲染成一场比赛;两行时第 2 名会站到第 1 名左边、
  // 第 3 个位置空着,像布局坏了。null 与样本不足者恒排达标者之后,所以前三名里出现他们
  // 恰恰说明达标的人不足三个 —— 那也不该有领奖台。这两种情形整张榜退回原来的列表行,
  // 名次圆牌照旧上色。
  const top=rows.slice(0,3);
  const podium=rows.length>=3&&top.every(function(r){return r.value!=null&&!r.low_sample});
  const listed=podium?rows.slice(3):rows;
  let body='';
  if(podium){
    body+='<div class="lb-podium'+(lbPodiumDone?'':' anim')+'">'+top.map(function(r,i){
      // 台阶用**位置**取类名、用 r.rank 取数字:位置永远只该有三档,而名次是服务端给的
      // 标签。今天两者必然一致(r.rank = i+1),但台阶的形态不该被上游的排名口径牵着走。
      return '<div class="lb-pod lb-pod-'+(i+1)+(r.isMe?' me':'')+'">'
        +(r.rank===1?LB_CROWN:'')
        +'<div class="lb-pod-rank">'+r.rank+'</div>'
        +'<div class="lb-pod-name"><span class="lb-pod-nm">'+esc(r.user_name)+'</span>'+(r.isMe?'<span class="tag">我</span>':'')+'</div>'
        +'<div class="lb-pod-det">活跃 '+r.detail.active_days+' 天 · '+fmtT(r.detail.requests)+' 次请求'+(r.detail.has_edit?'':' · 无代码产出')+lbLowHtml(r,d)+'</div>'
        +lbValueHtml('lb-pod-value',r.value,d.unit)
        +'</div>';
    }).join('')+'</div>';
    lbPodiumDone=true;
  }
  if(listed.length){
    body+='<div class="lb-list">'+listed.map(function(r){
      return '<div class="lb-row'+(r.isMe?' me':'')+(r.rank<=3?' r'+r.rank:'')+'">'
        +'<span class="lb-rank">'+r.rank+'</span>'
        +'<div class="lb-who"><div class="lb-name">'+esc(r.user_name)+(r.isMe?' <span class="tag">我</span>':'')+'</div>'
        +'<div class="lb-det">'+esc(r.user_key)+' · 活跃 '+r.detail.active_days+' 天 · '+fmtT(r.detail.requests)+' 次请求'+(r.detail.has_edit?'':' · 无代码产出')+lbLowHtml(r,d)+'</div></div>'
        +lbValueHtml('lb-val',r.value,d.unit)
        +'</div>';
    }).join('')+'</div>';
  }
  // 榜单常常只有一行(窗口内只有一个人在跑),那不是故障而是实情。cohort 那行把
  // 「本期 N 人活跃 · 共 M 人」摆出来,界面才说得出榜单为什么这么短。
  // 有样本门槛的维度补一句达标人数;全员不达标时「按原始数值排序」的完整解释由
  // note 行承担(服务端下发),这里不重复一遍。
  // 一次写进去:拆成两次 += 会重新解析整个 innerHTML,把刚建好的领奖台节点连同
  // 已经挂上的动效一起重建一遍。
  board.innerHTML='<div class="lb-cohort">本期 <b>'+(c.active||0)+'</b> 人活跃'
    +(d.minSample?' · <b>'+(c.qualified||0)+'</b> 人达标':'')
    +' · 共 '+(c.total||0)+' 人 · 按「'+esc(d.dimensionLabel||'')+'」'+(d.direction==='asc'?'由低到高':'由高到低')+'排序'
    +(d.me?'':' · 你本期无数据')+'</div>'+body;
}
async function fetchLeaderboard(){
  if(LB.loading)return;
  LB.loading=true;
  renderLbSegs();                     // 立刻高亮刚点的那个,不等请求回来
  if(!LB.data)renderLeaderboard();    // 只有首次进入才需要「加载中」占位
  try{
    const r=await fetch('/api/leaderboard?dimension='+encodeURIComponent(LB.dim)+'&window='+encodeURIComponent(LB.win),{headers:{'Authorization':'Bearer '+VK}});
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    LB.data=j;LB.error='';
  }catch(e){LB.error=e.message||'加载失败';LB.data=null}
  LB.loading=false;
  renderLeaderboard();
}
function ensureLeaderboard(){if(!LB.data&&!LB.loading)fetchLeaderboard()}
(function bindLeaderboardControls(){
  const dimBox=document.getElementById('lbDim');
  if(dimBox)dimBox.addEventListener('click',function(e){
    const b=e.target.closest('button[data-dim]');
    if(!b||(b.dataset.dim===LB.dim&&LB.data))return;
    LB.dim=b.dataset.dim;fetchLeaderboard();
  });
  const winBox=document.getElementById('lbWin');
  if(winBox)winBox.addEventListener('click',function(e){
    const b=e.target.closest('button[data-win]');
    if(!b||(b.dataset.win===LB.win&&LB.data))return;
    LB.win=b.dataset.win;fetchLeaderboard();
  });
})();

// ── 项目分布 / 会话使用情况(成员侧) ─────────────────────────────────────────
// 数据来自 /api/my-activity,与 /api/my-usage 是两份:那份是「今日 + 各方案配额」的
// 实时快照,这份是「近 7 天 · 按会话聚合」的项目与习惯视图。所以两块各自独立拉取、
// 各自独立渲染,谁也不去动对方的 DOM,也不跟着 30 秒轮询刷新。
//
// 三个如实披露点,全部由服务端下发的字段驱动,前端不自己算:
//   · token_data=false → token 与缓存率显示「—」而不是 0。采集上线前的历史会话没有
//     token 记录,那是「没测到」,写成 0 会被读成「真的花了 0 token、命中 0%」。
//   · unattributed → 无会话标识、归属不到任何会话的那部分请求,必须写出来,
//     否则读者会把上表的合计当成全量。
//   · crossSessions → 横跨多个项目的会话,其 token 只能整段记在主项目名下,
//     次项目的 token 因此偏低。不写出来,那个数字会被当成错的。
const ACT={data:null,error:'',loading:false,queued:false};
const DASH='<span style="color:var(--dim)">—</span>';
const GRADE_CLS={good:'good',warn:'warn',bad:'bad'};
const THS_FALLBACK={cache_rate_good:.9,cache_rate_warn:.8,new_input_good:3000,new_input_bad:8000,fragment_max_requests:2};
// 首末时刻是 UTC ISO,展示一律北京(全站口径)。跨天是常态(会话能挂很久),
// 所以详情行带月日,而同一会话内部用纯时分更省地方。
function cnStamp(iso){
  const t=Date.parse(iso||'');
  if(!Number.isFinite(t))return '';
  const s=new Date(t+8*3600000).toISOString();
  return s.slice(5,10).replace('-','/')+' '+s.slice(11,16);
}
function fmtDur(ms){
  if(ms==null)return '';
  const m=Math.round(ms/60000);
  if(m<1)return '不足 1 分钟';
  if(m<60)return m+' 分钟';
  return Math.floor(m/60)+' 小时 '+(m%60)+' 分';
}
// 会话标识的前缀(hdr:/pck:/dig:)说明这个标识是怎么来的,留着比一串 uuid 好认
function sessShort(id){
  const raw=String(id||'');
  const i=raw.indexOf(':');
  return i>0?raw.slice(0,i+1)+raw.slice(i+1,i+9):raw.slice(0,9);
}
function ratioCell(rate,ths){
  if(rate==null)return DASH;
  const col=rate>=ths.cache_rate_good?'var(--green)':rate>=ths.cache_rate_warn?'var(--orange)':'var(--red)';
  return '<span style="color:'+col+'">'+(rate*100).toFixed(1)+'%</span>';
}
function perTurnCell(v,ths){
  if(v==null)return DASH;
  const col=v<=ths.new_input_good?'var(--green)':v<=ths.new_input_bad?'var(--orange)':'var(--red)';
  return '<span style="color:'+col+'">'+fmtT(Math.round(v))+'</span> <span style="color:var(--dim)">token/轮</span>';
}
// 两张表共用的一段脚注:归属不到会话的那部分 + 统计范围。范围必须写清楚,因为
// 上方的方案筛选(全部 / 单个方案)不影响这两块 —— 它们是全方案的近 7 天视图。
function actScopeNote(d,unit){
  const ths=Object.assign({},THS_FALLBACK,d.thresholds||{});
  const out=['统计范围 '+esc(d.from)+' ~ '+esc(d.to)+' · 全部方案'
    +(currentProfile==='all'?'':' · <b>上方的方案筛选不影响这两块</b>')];
  const un=d.unattributed||{};
  if(un.requests>0){
    out.push('另有 '+fmtT(un.requests)+' 次请求没有会话标识('+fmtTk(un.tokens)+' token),无法归属到任何'
      +(unit||'会话')+',未计入上表');
  }
  return {notes:out,ths:ths};
}
// 脚注块。第 1 条永远是 actScopeNote() 放在首位的「统计范围 …」—— 它是这一块的题头,和后面的
// 披露事项不是一类东西,所以单独给个类名让它重一档。两个面板共用一份渲染,免得两处各写一份 map
// 再慢慢长歪(它们的长句文案已经有好几条了)。
function notesHtml(notes){
  return '<div class="sess-note-list">'+notes.map(function(t,i){
    return '<div'+(i===0?' class="sess-note-scope"':'')+'>'+t+'</div>';
  }).join('')+'</div>';
}
// 指标格只放数字,单位与口径集中在表格下方说一次。5 张卡的说明文字删掉之后,「单轮新增」是什么、
// 量纲是什么,只剩这里能说 —— 不说,那两个数字就没有解释了。
const UNIT_NOTE='指标口径:单轮新增 = 每轮平均新增 token · 净产出 = 增行减删行(单位:行)';
function renderProjDist(){
  const box=document.getElementById('projDist'),tb=document.querySelector('#projDistTable tbody'),note=document.getElementById('projDistNote');
  if(!box||!tb)return;
  const d=ACT.data,rows=d.projects||[];
  if(!rows.length){box.style.display='none';return}
  box.style.display='';
  // 项目分布的数据来自 /api/my-activity,日期随「会话使用情况」面板的筛选走 ——
  // 在这里写明,免得被读成「分析面板的日期筛选对它失效了」。
  const ps=document.getElementById('projScope');
  if(ps)ps.textContent=' · 日期随「会话使用情况」面板的筛选';
  const sc=actScopeNote(d,'项目');
  tb.innerHTML=rows.map(function(p){
    return '<tr>'
      +'<td style="color:var(--blue)">'+esc(p.project)+'</td>'
      +'<td class="n">'+(p.files==null?DASH:fmtT(p.files))+'</td>'
      +'<td class="n">'+(p.net_lines==null?DASH:((p.net_lines>0?'+':'')+fmtT(p.net_lines)))+'</td>'
      +'<td class="n">'+(p.token_data?fmtTk(p.tokens):DASH)+'</td>'
      +'<td class="n">'+ratioCell(p.cache_rate,sc.ths)+'</td>'
      +'</tr>';
  }).join('');
  if(d.crossSessions>0){
    sc.notes.push('有 '+fmtT(d.crossSessions)+' 个会话横跨多个项目:token 是按会话记的,整段算在了它的主项目名下,次项目的 token 会因此偏低');
  }
  note.innerHTML=notesHtml(sc.notes);
}
function renderSessSummary(){
  const el=document.getElementById('sessSummary');
  if(!el)return;
  const d=ACT.data,s=d.sessionSummary||{},sc=actScopeNote(d,'会话');
  const share=s.fragment_share==null?null:s.fragment_share;
  // 每张卡只留三件东西:标签、数字、以及**属于这张卡的数据**(碎片数、平均轮数、工具调用总数
  // 都是别处拿不到的)。「越高说明上下文复用得越好」「越低越省:每轮重发的量」是纯谓语、一个
  // 数字都没有 —— 每张卡挂一句解释,5 处重复比 1 处集中说明更难扫。单轮新增与净产出的口径
  // 改由表下那一行 UNIT_NOTE 承担。
  const card=(l,v,sub)=>'<div class="card"><div class="l">'+l+'</div><div class="v">'+v+'</div>'
    +(sub?'<div style="margin-top:6px;font-size:10px;color:var(--dim)">'+sub+'</div>':'')+'</div>';
  el.innerHTML=
    card('会话数',fmtT(s.sessions||0),'碎片 '+(s.fragments||0)+' 个'+(share==null?'':' · '+Math.round(share*100)+'%')
      +(s.automation_sessions>0?' · 其中自动化 '+fmtT(s.automation_sessions)+' 个':''))
    +card('总轮数',fmtT(s.requests||0),'平均每会话 '+(s.sessions?Math.round(s.requests/s.sessions*10)/10:0)+' 轮')
    +card('缓存率',ratioCell(s.cache_rate,sc.ths))
    +card('平均单轮新增上下文',perTurnCell(s.new_input_per_turn,sc.ths))
    +card('工具失败率',s.fail_rate==null?DASH:'<span style="color:'+(s.fail_rate<.1?'var(--green)':s.fail_rate<.3?'var(--orange)':'var(--red)')+'">'+(s.fail_rate*100).toFixed(1)+'%</span>',fmtT(s.tool_calls||0)+' 次工具调用');
}
// 会话卡片。三层:身份行 / 指标格 / 建议列表,靠两条分隔线分层(表格顶部实线、建议顶部虚线)。
// title 属性覆盖每一格的完整口径与未缩写原值 —— fmtTk 会把 1,234,567 缩成 1.2M,原数只在这儿拿得回。
function renderSessBoard(){
  const board=document.getElementById('sessBoard');
  if(!board)return;
  const d=ACT.data,rows=d.sessions||[];
  if(!rows.length){board.innerHTML='<div class="lb-msg">'+esc(d.from)+' ~ '+esc(d.to)+' 还没有可归属到会话的请求</div>';return}
  const ths=Object.assign({},THS_FALLBACK,d.thresholds||{});
  // 一格。标签恒在、数值恒在:缺值写「—」而不是把这一格省掉,否则列会塌、行与行就对不齐。
  // dim=true 表示「—」或「测到了就是 0」,压成一档灰退后,但仍然占满一整格宽。
  const cell=function(label,val,dim,title){
    return '<div class="sess-m'+(dim?' na':'')+'" title="'+title+'"><i>'+label+'</i><b>'+val+'</b></div>';
  };
  // 卡片之间要有间隙:#sessBoard 原来是裸 div、没有任何规则命中,行与行的边框直接相贴连成一整片
  // (排行榜那边是靠 .lb-list{gap:6px} 拉开的)。间隙补在这一层,不用去动 pages.mjs。
  board.innerHTML='<div class="sess-list">'+rows.map(function(s){
    const g=GRADE_CLS[s.grade]||'none';
    // 会话名(本机 Claude Code 的 ai-title,后端现读)优先当主标题;没有才退回项目标签,
    // 再没有就是「无代码产出」占位 —— 原来写的是「纯问答」,但这类会话常常有几十次工具调用
    // (dig: 没会话头的客户端),叫「纯问答」是在替用户下错结论。
    const name=s.title?esc(s.title):(s.project?esc(s.project):'<span style="color:var(--dim)" title="没有可归属的代码项目(无文件产出)；不等于没有工具调用，工具/文件/净产出那几格照实显示">无代码产出</span>');
    const idLine=(s.title&&s.project?esc(s.project)+' · ':'')+esc(sessShort(s.session))
      // 客户端与管理端流水同一套用词(clientLabel);迁移前旧行没采集过,省略比一个灰「—」干净。
      +(s.client?' · '+esc(clientLabel(s.client)):'');
    const when=s.first_seen===s.last_seen?cnStamp(s.first_seen):(cnStamp(s.first_seen)+' → '+cnStamp(s.last_seen));
    // 时长是八格里最宽的一格(fmtDur 的空格是给「一句话里读」加的,进了定宽格会白占宽度,
    // 去掉后实测 70.6px;次宽的 Token 只有 56.8)。列宽分档就是按 70.6 定的,见 my-usage.css
    // 里 .sess-grid 上方那段。完整写法带空格,留在 title 里。
    const dur=s.duration_ms!=null?fmtDur(s.duration_ms).replace(/\s+/g,''):null;
    const nit=s.new_input_per_turn==null?null:Math.round(s.new_input_per_turn);
    const nx=s.net_lines==null?null:(s.net_lines>0?'+':'')+fmtT(s.net_lines);
    // 跨项目:后端给的是 `p ? p.cross : 0`(lib/sessions.mjs),**没有项目归属时也是 0**,不是
    // 「测到了 0」。必须先看 project 在不在,否则无代码产出的会话会被标成「跨 0 个项目」—— 假数据。
    const cross=s.project==null?null:(s.cross_projects||0);
    const cells=
      (s.requests?cell('轮数',fmtT(s.requests),false,'轮数 '+fmtT(s.requests)+' 轮')
                 :cell('轮数','未知',true,'轮数未知(这个会话只有工具记录,没有请求计数)'))
      +(dur!=null?cell('时长',dur,false,'会话跨度 '+fmtDur(s.duration_ms))
                 :cell('时长','—',true,'时长无数据(首末时刻缺失)'))
      +(s.token_data?cell('Token',fmtTk(s.tokens),false,'Token '+fmtT(s.tokens))
                    :cell('Token','—',true,'该会话早于 token 按会话采集上线,没有 token 记录'))
      +(nit!=null?cell('单轮新增',fmtT(nit),false,'单轮新增 '+fmtT(nit)+' token/轮')
                 :cell('单轮新增','—',true,'单轮新增无数据(轮数为 0,或没有输入记录)'))
      +(s.tool_calls!=null?cell('工具',fmtT(s.tool_calls),s.tool_calls===0,'工具调用 '+fmtT(s.tool_calls)+' 次')
                          :cell('工具','—',true,'没有这个会话的工具记录'))
      +(s.files!=null?cell('文件',fmtT(s.files),s.files===0,'涉及文件 '+fmtT(s.files)+' 个')
                     :cell('文件','—',true,'没有这个会话的文件记录'))
      +(nx!=null?cell('净产出',nx,s.net_lines===0,'净产出 '+fmtT(s.net_lines)+' 行(增行减删行)')
                :cell('净产出','—',true,'没有这个会话的代码行记录'))
      +(cross!=null?cell('跨项目',fmtT(cross),cross===0,'跨 '+fmtT(cross)+' 个项目')
                   :cell('跨项目','—',true,'这个会话没有项目归属,跨项目数未知'));
    // 缓存率留在右上原位,不并进指标格:它是这一行唯一带阈值配色的结论性数字,并进去就跟 466、
    // 377 一样大,权重被打平;而且窄屏退成两行时它会被甩到第三行,偏偏它是最该先看到的数字。
    const cache=s.cache_rate==null
      ?'<div class="sess-cache none"><b>缓存率 —</b></div>'
      :'<div class="sess-cache"><b style="color:'+(s.cache_rate>=ths.cache_rate_good?'var(--green)':s.cache_rate>=ths.cache_rate_warn?'var(--orange)':'var(--red)')+'">'+(s.cache_rate*100).toFixed(0)+'%</b><span>缓存率</span></div>';
    // 建议逐条一行。原来 .join('；') 挤成一段散文 —— 一条一行之后不需要分隔符,那个 join 整个消失。
    const adv=s.advice||[];
    return '<div class="sess-row '+g+'">'
      +'<div class="sess-hd">'
        +'<span class="sess-grade">'+(s.gradeLabel?esc(s.gradeLabel):'—')+'</span>'
        +'<div class="sess-id"><div class="sess-title">'+name
          +(s.automation?' <span class="chip" title="自动化账号(代码评审机器人)产生的会话：一次评审一条，读法与其他会话不同">自动化</span>':'')
          +'</div>'
          +'<div class="sess-meta">'+idLine+'</div>'
          +(when?'<div class="sess-meta">'+esc(when)+'</div>':'')
        +'</div>'
        +cache
      +'</div>'
      +'<div class="sess-grid">'+cells+'</div>'
      +(adv.length?'<ul class="sess-adv">'+adv.map(function(a){return '<li>'+esc(a)+'</li>'}).join('')+'</ul>':'')
      +'</div>';
  }).join('')+'</div>';
}
function renderActivity(){
  const pd=document.getElementById('projDist');
  if(ACT.error){
    // 项目分布与会话使用情况是同一份载荷,拉不到就两边都没数据。错误要往**两个面板各写一份**:
    // 它们现在分属不同菜单,只写会话那边的话,用量分析里的项目分布会无声消失、一个字都没有,
    // 看着像功能坏了。所以项目分布不再整体隐藏,而是保留盒子、清空表格、把错误写进脚注。
    const msg='<div class="lb-msg">加载失败：'+esc(ACT.error)+'</div>';
    if(pd){
      pd.style.display='';
      const ptb=document.querySelector('#projDistTable tbody');if(ptb)ptb.innerHTML='';
      const pn=document.getElementById('projDistNote');if(pn)pn.innerHTML=msg;
    }
    const b=document.getElementById('sessBoard');if(b)b.innerHTML=msg;
    const sm=document.getElementById('sessSummary');if(sm)sm.innerHTML='';
    const sn=document.getElementById('sessNote');if(sn)sn.innerHTML='';
    return;
  }
  if(!ACT.data)return;
  // #sessBox 的显隐已经交给所在面板了(它自己那个 pane 管 hidden),这里不再插手 ——
  // 原先这里有一句把 #sessBox 显式打开的代码,那是因为骨架里那个盒子内联了 display:none。
  renderProjDist();
  renderSessSummary();
  renderSessBoard();
  const d=ACT.data,sc=actScopeNote(d,'会话');
  const nt=document.getElementById('sessNote');
  if(nt){
    const tless=(d.sessions||[]).filter(function(s){return !s.token_data}).length;
    if(tless>0)sc.notes.push('有 '+fmtT(tless)+' 个会话早于 token 按会话采集上线,只有工具数据,token 与缓存率显示「—」');
    if(d.fragments_note)sc.notes.push(esc(d.fragments_note));
    if(d.truncated)sc.notes.push('会话流水只显示最近 '+fmtT((d.sessions||[]).length)+' 条');
    sc.notes.splice(1,0,UNIT_NOTE);   // 口径说明紧跟范围行,排在披露事项之前
    nt.innerHTML=notesHtml(sc.notes);
  }
}
async function fetchActivity(){
  if(ACT.loading){ACT.queued=true;return}
  ACT.loading=true;
  if(!ACT.data){const b=document.getElementById('sessBoard');if(b)b.innerHTML='<div class="lb-msg">加载中…</div>'}
  try{
    // 会话面板的日期窗口(SESS):默认档「本周」也照常传 start/end。
    const qp='start='+encodeURIComponent(SESS.start||'')+'&end='+encodeURIComponent(SESS.end||'');
    const r=await fetch('/api/my-activity?'+qp,{headers:{'Authorization':'Bearer '+VK}});
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    ACT.data=j;ACT.error='';
  }catch(e){ACT.error=e.message||'加载失败';ACT.data=null}
  ACT.loading=false;
  renderActivity();
  // 拉取期间筛选又被改过(queued):按最新参数再拉一次,别让旧窗口的产物留在页面上。
  if(ACT.queued){ACT.queued=false;fetchActivity()}
}
// 首次进入「用量分析」或「会话使用情况」才拉,不挂 30 秒轮询 —— 与排行榜同一处理
function ensureActivity(){if(!ACT.data&&!ACT.loading)fetchActivity()}

// ── 代码评审(成员视角)────────────────────────────────────────────────────────
// 只看得到自己**是成员**的仓库;越权过滤在服务端(/api/my-review),这里不做假设。
const MR={data:null,loading:false};
function ensureMyReview(){if(!MR.data&&!MR.loading)fetchMyReview()}
// 「打开即已读」:只在真的进到这个分区时发一次,不用每次拉数据都发。
// 只喂 MCP 的 unseenOnly 口径(last_seen_review_at);菜单角标已改按「未解决数」计,
// 不再因为打开分区而清零 —— 点了「已解决」才减少。
let MR_SEEN_SENT=false;
function markReviewSeen(){
  if(MR_SEEN_SENT)return;
  MR_SEEN_SENT=true;
  fetch('/api/my-review/seen',{method:'POST',headers:{'Authorization':'Bearer '+VK}})
    .catch(function(){MR_SEEN_SENT=false});   // 失败允许下次重试
}
function mrBadge(n){
  const b=document.getElementById('mrPendingBadge');
  if(!b)return;
  if(n>0){b.style.display='';b.textContent=n>99?'99+':String(n)}else{b.style.display='none'}
}
// 角标数据:进页面时拉一次(与仓库列表同一个请求,不额外打接口)。
// pending = 未解决数;顺手喂吉祥物提醒。
function loadReviewBadge(){
  fetch('/api/my-review?limit=1',{headers:{'Authorization':'Bearer '+VK}})
    .then(function(r){return r.ok?r.json():null})
    .then(function(d){if(d){mrBadge(d.pending||0);mrReviewReminder(d.pending||0)}})
    .catch(function(){});
}
loadReviewBadge();

// ── 我的通知设置 ──────────────────────────────────────────────────────────
const MN={prefs:null,loading:false};
function ensureMyNotify(){if(!MN.prefs&&!MN.loading)loadMyNotify()}
function mnStatus(text,cls){const el=document.getElementById('mnStatus');if(el){el.textContent=text||'';el.className='mn-status '+(cls||'')}}
function loadMyNotify(){
  if(MN.loading)return Promise.resolve();
  MN.loading=true;
  return fetch('/api/my-notify',{headers:{'Authorization':'Bearer '+VK}}).then(function(r){return r.json()}).then(function(d){
    MN.prefs=d.prefs||{};MN.loading=false;renderMyNotify(d.hasSmtp);
  }).catch(function(){MN.loading=false;mnStatus('加载失败','error')});
}
function renderMyNotify(hasSmtp){
  const p=MN.prefs||{};
  const f=function(id){return document.getElementById(id)};
  if(!f('mnEnabled'))return;
  f('mnEnabled').checked=p.enabled!==false;
  // 渠道信息明文回填:所见即所得,成员能核对填没填对;清空输入框保存 = 清除该渠道
  // (collect 对空值传 null,服务端 save 的 null=清除语义)。
  const fill=function(id,field,example){
    const el=f(id);if(!el)return;
    el.value=p[field]||'';
    el.placeholder=example;
  };
  fill('mnFeishu','feishuWebhook','https://open.feishu.cn/open-apis/bot/v2/hook/...');
  fill('mnDingtalk','dingtalkWebhook','https://oapi.dingtalk.com/robot/send?access_token=...');
  fill('mnWecom','wecomWebhook','https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...');
  fill('mnServerchan','serverchanSendKey','SCT...');
  fill('mnBarkKey','barkDeviceKey','iOS 装 Bark 后复制的 Key');
  fill('mnEmail','email','you@corp.com');
  const note=document.getElementById('mnNote');
  if(note&&!hasSmtp)note.textContent='提示:管理员还没配置 SMTP,「收件邮箱」这一项暂时发不出去;其它渠道不受影响。渠道信息明文回显,清空某一项保存即清除该渠道。';
}
function collectMyNotify(){
  // 空串转 null:服务端 save() 的 null = 清除该字段 —— 明文回显下所见即所得,
  // 「输入框里有什么,保存后就是什么」;不传(undefined)才会保留原值。
  const v=function(id){const el=document.getElementById(id);const s=el?el.value.trim():'';return s===''?null:s};
  return {
    enabled:document.getElementById('mnEnabled').checked,
    feishuWebhook:v('mnFeishu'),dingtalkWebhook:v('mnDingtalk'),wecomWebhook:v('mnWecom'),
    serverchanSendKey:v('mnServerchan'),barkDeviceKey:v('mnBarkKey'),email:v('mnEmail')
  };
}
async function saveMyNotify(){
  mnStatus('保存中…');
  try{
    const r=await fetch('/api/my-notify',{method:'POST',headers:{'Authorization':'Bearer '+VK,'Content-Type':'application/json'},body:JSON.stringify(collectMyNotify())});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||('HTTP '+r.status));
    MN.prefs=d.prefs||MN.prefs;renderMyNotify(true);mnStatus('已保存','ok');
  }catch(e){mnStatus(e.message||'保存失败','error')}
}
async function testMyNotify(){
  mnStatus('发送中…');
  try{
    const r=await fetch('/api/my-notify/test',{method:'POST',headers:{'Authorization':'Bearer '+VK,'Content-Type':'application/json'},body:JSON.stringify(collectMyNotify())});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||('HTTP '+r.status));
    MN.prefs=d.prefs||MN.prefs;
    mnStatus((d.results||[]).map(function(x){return x.channel+(x.ok?' 成功':' 失败:'+(x.error||''))}).join('；'),d.ok?'ok':'error');
  }catch(e){mnStatus(e.message||'测试失败','error')}
}
const MR_LABEL={queued:'排队中',syncing:'同步代码',running:'评审中',parsing:'解析结果',success:'完成',
  completed_with_warnings:'完成(有警告)',completed_with_errors:'完成(有错误)',partial:'部分完成',
  skipped:'已跳过',failed:'失败',timeout:'超时',canceled:'已取消'};
function mrClass(s){
  if(s==='success')return'ok';
  // 「部分完成」单独一档(深橙):与「完成(有警告)」同档的话,成员在列表里根本看不出
  // 「选了 39 个只评了 10 个」和「评完了但有几条警告」的区别。
  if(s==='partial')return'degraded';
  if(s==='completed_with_warnings'||s==='completed_with_errors')return'warn';
  if(s==='skipped')return'dim';
  if(['queued','syncing','running','parsing'].indexOf(s)>=0)return'run';
  return'bad';
}
// 未评原因的机器词 → 人话(与 lib/code-review.mjs、code-review.js 三处同一份口径)
const MR_CLASS_ZH={budget:'超出单次 token 预算'};
function mrCoverWhy(cov){
  const by=(cov&&cov.byClass&&typeof cov.byClass==='object')?cov.byClass:{};
  const es=Object.keys(by).filter(function(k){return Number(by[k])>0});
  return es.length?es.map(function(k){return by[k]+' 个'+(MR_CLASS_ZH[k]||k)}).join(' / '):'';
}
function mrTime(iso){return iso?new Date(iso).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—'}
// 「已解决」是谁、什么时候点的(紧凑格式,放列表行里)。存储层记当时的名字快照;
// 管理员代为标记记「管理员」(管理端共享口令,无逐人身份,要追 IP 看审计日志)。
function mrWhen(iso){if(!iso)return'';const d=new Date(iso);return Number.isNaN(d.getTime())?'':d.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})}
function mrResolvedWho(r){return r&&r.resolved?(r.resolvedBy||'管理员'):''}
// 评审范围文案。注意:与管理端 code-review.js 的 crRangeText、lib/code-review.mjs 的 resolveRange 同步:
// cursor=常态增量、cold=这条分支首次评(回溯最近 N 个提交)、rewritten=上次评到的提交被改写、
// manual=管理员按范围补评(不推进游标)。老记录没有 range_source,按 range_mode 兜底。
// 注意:列表行是 memberView 的驼峰字段,详情接口回的是原始蛇形行 —— 两种形状都认,别再混用。
const MR_RANGE_LABEL={cold:'冷启动回溯',rewritten:'游标失效回溯',manual:'手动补评',cursor:'增量'};
function mrRangeText(r,snake){
  const mode=snake?r.range_mode:r.rangeMode;
  const from=snake?r.from_commit:r.fromCommit;
  const to=snake?r.to_commit:r.toCommit;
  const src=(snake?r.range_source:r.rangeSource)||(mode==='single'?'single':'cursor');
  const tag=MR_RANGE_LABEL[src]||(mode==='single'?'单提交':'增量');
  return tag+' '+((mode==='single'||!from)?String(to||'').slice(0,8):(String(from||'').slice(0,8)+'→'+String(to||'').slice(0,8)));
}
function mrCommitCount(r,snake){return Number(snake?r.commits_count:r.commitsCount)||0}
function mrParseCommits(json){try{const a=JSON.parse(json||'[]');return Array.isArray(a)?a:[]}catch(e){return[]}}
(function(){
  const el=document.getElementById('mrRunSearch');
  if(el)el.addEventListener('input',function(){if(MR.data)renderMyReview()});
})();
function fetchMyReview(){
  if(MR.loading)return Promise.resolve();
  MR.loading=true;
  return fetch('/api/my-review?limit=20',{headers:{'Authorization':'Bearer '+VK}}).then(function(r){return r.json()}).then(function(d){
    MR.data=d||{repos:[],runs:[]};MR.loading=false;renderMyReview();
  }).catch(function(){MR.loading=false;const n=document.getElementById('mrNote');if(n)n.textContent='加载失败';});
}
function renderMyReview(){
  const d=MR.data||{repos:[],runs:[]};
  const note=document.getElementById('mrNote'),repos=document.getElementById('mrRepos'),runs=document.getElementById('mrRuns');
  if(!note||!repos||!runs)return;
  if(!d.repos.length){
    note.textContent='';
    repos.innerHTML='<div class="lb-msg">你还不是任何仓库的成员 —— 需要管理员在设置页·代码评审里把你加入对应仓库的成员名单。</div>';
    runs.innerHTML='';return;
  }
  note.textContent='你负责 '+d.repos.length+' 个仓库,以下是它们的评审情况(按时间倒序,最多 20 条)。';
  repos.innerHTML='<div class="lb-list">'+d.repos.map(function(r){
    // 能看 ≠ 能触发:没开「允许在线触发」的仓库照样能看到结果,只是不能从外部发起
    const trig=r.canTrigger?'':' <span style="font-size:10px;color:var(--dim2)">(仅可查看,未开外部触发)</span>';
    return '<div class="lb-row"><div class="lb-who"><div class="lb-name">'+esc(r.name)+
      ' <span class="mr-pill mr-pill-'+mrClass(r.lastStatus)+'">'+(r.lastStatus?(MR_LABEL[r.lastStatus]||r.lastStatus):'未评审')+'</span>'+trig+'</div>'+
      '<div class="lb-det">分支 '+esc(r.branch||'main')+' · 上次 '+(r.lastRunAt?esc(mrTime(r.lastRunAt)):'从未')+
      (r.consecutiveFailures?' · <span style="color:var(--red)">连续失败 '+r.consecutiveFailures+' 次</span>':'')+'</div></div></div>';
  }).join('')+'</div>';
  if(!d.runs.length){runs.innerHTML='<div class="lb-msg" style="margin-top:12px">还没有评审记录</div>';return}
  const kw=(document.getElementById('mrRunSearch')?document.getElementById('mrRunSearch').value:'').trim().toLowerCase();
  const rows=kw?d.runs.filter(function(r){return (r.repo+' '+(r.note||'')+' '+(r.error||'')).toLowerCase().indexOf(kw)>=0}):d.runs;
  const cnt=document.getElementById('mrRunCount');
  if(cnt)cnt.textContent=rows.length+' 条'+(kw&&rows.length!==d.runs.length?'(共 '+d.runs.length+')':'');
  if(!rows.length){runs.innerHTML='<div class="lb-msg" style="margin-top:12px">没有匹配的记录</div>';return}
  runs.innerHTML='<h3 style="font-size:13px;font-weight:650;margin:16px 0 8px">评审记录</h3><div class="lb-list">'+rows.map(function(r){
    // 评出过意见的记录带「已解决/未解决」:不点已解决就一直挂着未解决(角标因此常驻)
    const resolvePill=r.comments>0?(r.resolved?' <span class="mr-pill mr-pill-dim">已解决</span>':' <span class="mr-pill mr-pill-warn">未解决</span>'):'';
    // 覆盖不全:新记录看 unreviewed(数字),老记录只有服务端派生的 coverageIncomplete
    // —— 老记录的结论句仍写着「未发现问题」,不标这一行就是继续骗人。
    const unrev=Number(r.unreviewed)||0;
    const inc=r.coverageIncomplete||unrev>0;
    const legacyInc=inc&&r.status!=='partial';
    const filesText=unrev>0?('文件 '+Math.max(0,(Number(r.filesReviewed)||0)-unrev)+'/'+r.filesReviewed):('文件 '+r.filesReviewed);
    return '<div class="lb-row"><div class="lb-who"><div class="lb-name">'+esc(r.repo)+
      ' <span class="mr-pill mr-pill-'+mrClass(legacyInc?'partial':r.status)+'">'+esc(MR_LABEL[legacyInc?'partial':r.status]||r.status)+'</span>'+resolvePill+
      (inc?' <span class="mr-cov-warn">覆盖不全,详见详情</span>':'')+'</div>'+
      '<div class="lb-det">'+esc(mrTime(r.createdAt))+' · '+esc(mrRangeText(r,false))+' '+
      (mrCommitCount(r,false)>0?' · 提交 '+mrCommitCount(r,false):'')+
      ' · '+filesText+' · 意见 '+r.comments+' · '+fmtTk(r.tokens)+' token'+
      (Number(r.dismissed)>0?' · '+r.dismissed+' 条不处理':'')+
      (r.resolved?' · 已解决 '+esc(mrResolvedWho(r))+(mrWhen(r.resolvedAt)?' '+esc(mrWhen(r.resolvedAt)):''):'')+'</div>'+
      (r.note?'<div class="lb-det" style="white-space:normal">'+esc(r.note)+'</div>':'')+
      (r.error?'<div class="lb-det" style="white-space:normal;color:var(--red)">'+esc(String(r.error).slice(0,160))+'</div>':'')+
      '</div><button type="button" class="mu-btn mu-btn-outline mu-btn-sm" onclick="openMyReviewRun('+r.id+')">详情</button></div>';
  }).join('')+'</div>';
}
// 详情弹层(不再堆在列表下面):弹层内带搜索 + 分页,意见再多也只渲染当前页。
// 分页/搜索的实现在 ui.js 的 dlgPager(两页共用),这里只提供渲染与口径。
let MR_DETAIL_PAGER=null;
// 单条意见的「不用处理」:开发认为这条不需要改动时点它,必须写理由。
// 交互用原地展开的输入框(不弹窗),与管理员端同一套;理由必填,提交后原地刷新详情。
let MR_DETAIL_RUN_ID=null;   // 处置后重新拉取用
function mrDismissAsk(id){const f=document.getElementById('mrCmtForm'+id);if(!f)return;f.hidden=false;const t=document.getElementById('mrCmtReason'+id);if(t)t.focus()}
function mrDismissCancel(id){const f=document.getElementById('mrCmtForm'+id);if(f)f.hidden=true}
function mrDismissPost(id,dismissed,reason,okMsg){
  fetch('/api/my-review/comment/dismiss',{method:'POST',headers:{'Authorization':'Bearer '+VK,'Content-Type':'application/json'},body:JSON.stringify({id:id,dismissed:!!dismissed,reason:reason||''})})
    .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j})})
    .then(function(){toast(okMsg);if(MR_DETAIL_RUN_ID!=null)openMyReviewRun(MR_DETAIL_RUN_ID)})
    .catch(function(e){toast('操作失败：'+e.message)});
}
function mrDismissSubmit(id){
  const t=document.getElementById('mrCmtReason'+id);
  const reason=t?t.value.trim():'';
  if(!reason){toast('请填写不处理的理由');if(t)t.focus();return}
  mrDismissPost(id,true,reason,'已标记不处理');
}
function mrDismissUndo(id){mrDismissPost(id,false,'','已撤销不处理')}
function mrDetailRow(c){
  const loc=c.start_line?(':'+c.start_line+(c.end_line&&c.end_line!==c.start_line?'-'+c.end_line:'')):'';
  const dismissed=Number(c.dismissed)===1;
  const act=dismissed
    ? '<div class="mr-cmt-act"><span class="mr-pill mr-pill-dim">不处理</span>'+
      '<span class="mr-cmt-reason-txt">'+esc(c.dismiss_reason||'')+(c.dismissed_by?' · '+esc(c.dismissed_by):'')+(c.dismissed_at?' '+esc(mrWhen(c.dismissed_at)):'')+'</span>'+
      '<button type="button" class="mu-btn mu-btn-outline mu-btn-sm" onclick="mrDismissUndo('+c.id+')">撤销</button></div>'
    : '<div class="mr-cmt-act"><button type="button" class="mu-btn mu-btn-outline mu-btn-sm" onclick="mrDismissAsk('+c.id+')">不用处理</button></div>'+
      '<div class="mr-cmt-form" id="mrCmtForm'+c.id+'" hidden>'+
      '<textarea class="mr-cmt-reason" id="mrCmtReason'+c.id+'" maxlength="500" placeholder="请说明不处理的理由（必填，≤500 字）"></textarea>'+
      '<div class="mr-cmt-form-act"><button type="button" class="mu-btn mu-btn-primary mu-btn-sm" onclick="mrDismissSubmit('+c.id+')">提交</button>'+
      '<button type="button" class="mu-btn mu-btn-outline mu-btn-sm" onclick="mrDismissCancel('+c.id+')">取消</button></div></div>';
  return '<div class="box'+(dismissed?' is-dismissed':'')+'" style="padding:10px 12px;margin-bottom:8px">'+
    '<div class="lb-det" style="font-family:var(--font-mono)">'+esc(c.path)+esc(loc)+'</div>'+
    '<div style="font-size:12.5px;margin:6px 0;white-space:pre-wrap">'+esc(c.content||'')+'</div>'+
    (c.existing_code?'<details><summary class="lb-det" style="cursor:pointer">原代码</summary><pre style="white-space:pre-wrap;background:var(--surface-subtle);padding:8px;border-radius:4px;font-size:11.5px;overflow:auto">'+esc(c.existing_code)+'</pre></details>':'')+
    (c.suggestion_code?'<details open><summary class="lb-det" style="cursor:pointer">建议改法</summary><pre style="white-space:pre-wrap;background:var(--surface-subtle);padding:8px;border-radius:4px;font-size:11.5px;overflow:auto">'+esc(c.suggestion_code)+'</pre></details>':'')+
    act+
    '</div>';
}
// 详情弹层里「静态事实块」与「意见列表」必须是两个容器:分页器 set() 会整块重写自己的
// 列表容器,写进同一个元素的话,事实块(结论/覆盖率/警告/提交清单)一渲染就被冲掉 ——
// 0 条意见的运行只剩一句「没有内容」,看起来就是「详情没有数据」。
function mrDetailStaticBox(){
  const body=document.getElementById('mrDetailDlgBody');
  if(!body)return null;
  const st=document.getElementById('mrDetailDlgStatic');
  if(st)return st;
  // 兜底:页面骨架里没有这两个容器(旧缓存页面)就地补,别退回会被覆盖的那个元素
  const box=document.createElement('div');box.id='mrDetailDlgStatic';
  const li=document.createElement('div');li.id='mrDetailDlgList';
  body.innerHTML='';
  body.appendChild(box);body.appendChild(li);
  return box;
}
// 0 条意见时事实块自己给出结论,再挂个空列表和搜索框是噪声
function mrDetailTools(show){
  const li=document.getElementById('mrDetailDlgList');
  if(li)li.style.display=show?'':'none';
  const s=document.getElementById('mrDetailDlgSearch');
  const tools=s?s.closest('.dlg-tools'):null;
  if(tools)tools.style.display=show?'':'none';
}
function openMyReviewRun(id){
  MR_DETAIL_RUN_ID=id;
  dlgInit('mrDetailDlg');
  dlgOpen('mrDetailDlg');
  const title=document.getElementById('mrDetailDlgTitle');
  const sub=document.getElementById('mrDetailDlgSub');
  const body=mrDetailStaticBox();
  if(sub)sub.textContent='加载中…';
  if(body)body.innerHTML='<div class="lb-msg">加载中…</div>';
  mrDetailTools(false);
  if(!MR_DETAIL_PAGER){
    MR_DETAIL_PAGER=dlgPager({
      prefix:'mrDetailDlg',listId:'mrDetailDlgList',perPage:20,
      match:function(c){return (c.path||'')+' '+(c.start_line||'')+' '+(c.content||'')+' '+(c.suggestion_code||'')},
      render:mrDetailRow
    });
  }
  fetch('/api/my-review/run?id='+id,{headers:{'Authorization':'Bearer '+VK}}).then(function(r){
    if(!r.ok)throw new Error('HTTP '+r.status);return r.json();
  }).then(function(d){
    // /api/my-review/run 回的是原始 DB 行(蛇形列) —— 列表行才是 memberView 的驼峰映射,
    // 这里别再混用两套字段名(早先读驼峰,副标题全是 undefined)。
    const run=d.run,cs=d.comments||[];
    if(title)title.textContent='运行 #'+run.id+' · '+run.repo_name;
    // 覆盖率:新记录由服务端落库后透出(run.coverage),老记录由详情接口按需读原始报告补上。
    // 注意:files_json 那份清单是**选中**集,不是已评集 —— 没有 coverage 就**不编造**「评全了」。
    const cov=(run.coverage&&typeof run.coverage==='object')?run.coverage:(function(){try{const o=JSON.parse(run.coverage_json||'null');return (o&&typeof o==='object')?o:null}catch(e){return null}})();
    const covFailed=cov?Math.max(0,Number(cov.failed)||0):0;
    const covDone=cov?Math.max(0,Number(cov.completed)||0):0;
    const covSel=cov?Math.max(0,Number(cov.selected)||0):0;
    const covWhy=mrCoverWhy(cov);
    const incomplete=cov?covFailed>0:!!run.coverageIncomplete;
    if(sub)sub.textContent=[
      mrRangeText(run,true),
      mrCommitCount(run,true)>0?(mrCommitCount(run,true)+' 个提交'):'',
      run.comments_count+' 条意见 · '+(incomplete&&cov
        ?(covDone+'/'+(covSel||run.files_reviewed)+' 个文件'+(covWhy?('（'+covWhy+'）'):''))
        :(run.files_reviewed+' 个文件'))+(Number(run.dismissed_count)>0?(' · '+run.dismissed_count+' 条已标记不处理'):''),
      // 用的是哪版统一评审标准(此接口回原始行,字段是蛇形)。两次意见数不同时,先看这一项:
      // 换过标准前后的意见条数不可直接比较。
      run.standard_version?('评审标准 v'+run.standard_version):'',
      // 被机械兜底丢弃的条数:不说的话「这版意见变少了」会被当成「没问题」
      Number(run.dropped_comments)>0?('丢弃 '+run.dropped_comments+' 条（缺少取证推理）'):'',
      // 谁点的已解决(此接口回原始行,字段是蛇形)
      run.resolved?('已解决 '+(run.resolved_by||'管理员')+(mrWhen(run.resolved_at)?' '+mrWhen(run.resolved_at):'')):''
    ].filter(Boolean).join(' · ');
    mrDetailResolvePaint(run);
    let html='<div class="note" style="margin-bottom:10px">'+esc(run.note||'')+'</div>';
    // 覆盖不全:把真相放在结论**下面、意见上面** —— 否则读完意见就关了,不知道没评完。
    if(incomplete){
      html+='<div class="mr-cov-box">本次没有评完:'+(cov?('选取 '+(covSel||run.files_reviewed)+' 个文件,评了 '+covDone+' 个,'+covFailed+' 个未评审'):'覆盖不全')+
        (covWhy?('（'+esc(covWhy)+'）'):'')+'。<br>下面的结论与意见<strong>只覆盖已评部分</strong>;未评审的文件没有被检查过,不能说它们没问题。'+
        (cov&&cov.budgetNotice?'<br><span class="lb-det">'+esc(String(cov.budgetNotice).slice(0,400))+'</span>':'')+
        (cov&&cov.sample&&cov.sample.length?'<div class="lb-det" style="margin-top:6px;font-family:var(--font-mono)">'+cov.sample.map(function(s){return esc(String(s.path||''))}).filter(Boolean).join('<br>')+
          (covFailed>cov.sample.length?'<br>… 另有 '+(covFailed-cov.sample.length)+' 个未列出':'')+'</div>':'')+
        '</div>';
    }
    // 范围来源(为什么评的是这一段)—— 与结论分开显示,「回退为最近 N 个提交」不该被结论盖掉
    if(run.range_note)html+='<div class="lb-det" style="margin-bottom:10px">范围来源:'+esc(run.range_note)+'</div>';
    // 覆盖了哪些提交:范围对了也得能核对「那 5 个提交到底评没评」
    const commits=mrParseCommits(run.commits_json),ctotal=mrCommitCount(run,true)||commits.length;
    if(commits.length){
      html+='<details style="margin-bottom:10px"><summary class="lb-det" style="cursor:pointer">本次覆盖的 '+ctotal+' 个提交'+
        (commits.length<ctotal?('（清单只留最近 '+commits.length+' 条)'):'')+'</summary>'+
        '<div style="margin-top:6px">'+commits.map(function(c){
          return '<div class="lb-det" style="font-family:var(--font-mono)">'+esc(String(c.sha||'').slice(0,8))+' '+esc(c.subject||'(无标题)')+
            '<span style="font-family:inherit"> · '+esc(c.author||'?')+(mrWhen(c.at)?' '+esc(mrWhen(c.at)):'')+'</span></div>';
        }).join('')+'</div></details>';
    }
    if(!cs.length){
      // 注意:「已跳过」不能说绿字「本次没有提出意见」—— 那次**根本没评**(超当日 token 预算 /
      // 没有新提交),绿字会被读成「检查过了,这块没问题」。绿色只留给真正跑完的完成态。
      // (失败/超时/已取消进不到这里:memberRun 直接 404,连弹层都打不开。)
      if(run.status==='skipped'){
        html+='<div class="lb-msg">本次已跳过,没有进行评审'+(run.note?'(原因见上方)':'')+'</div>';
      }else if(incomplete){
        // 覆盖不全时**不给绿字** —— 绿字的意思是「检查过了,这块没问题」,而这里
        // 有几个文件压根没被读过。判定必须按 coverage,不能按 status —— 库里老记录
        // (#8/#9)的 status 至今还是 completed_with_errors,只看 status 会原样漏掉。
        html+='<div class="lb-msg" style="color:var(--degraded)">已评审的 '+(cov?covDone:'部分')+' 个文件没有提出意见 —— 这不等于「没有问题」,未评审的文件没有被检查过。</div>';
      }else{
        html+='<div class="lb-msg" style="color:var(--green)">本次没有提出意见</div>';
      }
      if(body)body.innerHTML=html;
      MR_DETAIL_PAGER.set([]);
      mrDetailTools(false);
      return;
    }
    if(body)body.innerHTML=html;
    mrDetailTools(true);
    MR_DETAIL_PAGER.set(cs);
  }).catch(function(e){
    if(sub)sub.textContent='';
    if(body)body.innerHTML='<div class="lb-msg">加载失败:'+esc(e.message)+'</div>';
    MR_DETAIL_PAGER.set([]);
    mrDetailTools(false);
  });
}
// 详情头部的「已解决」按钮:按整次运行一条,可撤销;点完刷新列表与角标。
function mrDetailResolvePaint(run){
  const rb=document.getElementById('mrDetailResolve');
  if(!rb)return;
  const hasComments=Number(run.comments_count)>0;
  rb.style.display=hasComments?'':'none';
  if(!hasComments)return;
  rb.dataset.runId=String(run.id);
  rb.dataset.resolved=run.resolved?'1':'0';
  rb.textContent=run.resolved?'撤销已解决':'标记已解决';
  // 实心只给「可推进的那一步」:未解决时是主操作,已解决后点下去是撤销(与管理端同一口径)
  rb.classList.toggle('is-primary',!run.resolved);
}
(function(){
  const rb=document.getElementById('mrDetailResolve');
  if(!rb||rb.dataset.bound)return;
  rb.dataset.bound='1';
  rb.addEventListener('click',function(){
    const id=rb.dataset.runId;
    if(!id)return;
    const want=rb.dataset.resolved!=='1';
    rb.disabled=true;
    fetch('/api/my-review/resolve',{method:'POST',headers:{'Authorization':'Bearer '+VK,'Content-Type':'application/json'},body:JSON.stringify({id:Number(id),resolved:want})})
      .then(function(r){return r.json().then(function(d){return{ok:r.ok,status:r.status,d:d}})})
      .then(function(res){
        if(!res.ok)throw new Error(res.d&&res.d.error||('HTTP '+res.status));
        rb.dataset.resolved=want?'1':'0';
        rb.textContent=want?'撤销已解决':'标记已解决';
        rb.classList.toggle('is-primary',!want);
        toast(want?'已标记为已解决':'已恢复为未解决');
        fetchMyReview();   // 列表行的 chip 同步
        loadReviewBadge(); // 角标(未解决数)同步
      })
      .catch(function(e){toast('操作失败:'+(e.message||e))})
      .then(function(){rb.disabled=false});
  });
})();

// ── 配置Agent 分区的子 Tab(Claude Code / Codex / MCP)──
// 三份 setup-guide 的容器在同一个分区内,这里只负责显隐切换;
// 内容本身由 setup-guide.js 在页面加载时就地渲染(与容器可见性无关)。
(function bindAgentTabs(){
  const tabs=document.getElementById('agentTabs');
  if(!tabs)return;
  tabs.addEventListener('click',function(e){
    const b=e.target.closest('button[data-agent-tab]');
    if(!b)return;
    [].forEach.call(tabs.querySelectorAll('button'),function(x){x.classList.toggle('on',x===b)});
    const want=b.getAttribute('data-agent-tab');
    document.querySelectorAll('#mu-panel-agent [data-agent-body]').forEach(function(p){
      p.hidden=p.getAttribute('data-agent-body')!==want;
    });
  });
})();

// ── 评审邮箱门(评审启用且 member_notify 未填邮箱时,服务端已把弹窗渲染成打开)──
// 不可关闭:没有 ✕、没有遮罩点击、没挂 dlgInit(Esc 天然无效),填完保存才消失。
// 正则与 smtp.mjs 的 isValidEmail 同款,服务端 save() 还会再校验一遍。
(function bindEmailGate(){
  if(!REVIEW_EMAIL_GATE)return;
  const input=document.getElementById('gateEmail'),err=document.getElementById('gateErr'),btn=document.getElementById('gateSubmit');
  if(!input||!btn)return;
  const EMAIL_RE=/^[^\s@<>,"]+@[^\s@<>,"]+\.[^\s@<>,"]+$/;
  async function submit(){
    const v=input.value.trim();
    if(err)err.textContent='';
    if(!EMAIL_RE.test(v)){if(err)err.textContent='邮箱格式不对，请检查后重试';input.focus();return}
    btn.disabled=true;btn.textContent='保存中…';
    try{
      const r=await fetch('/api/my-notify',{method:'POST',headers:{'Authorization':'Bearer '+VK,'Content-Type':'application/json'},body:JSON.stringify({email:v})});
      const d=await r.json();
      if(!r.ok)throw new Error(d.error||('HTTP '+r.status));
      const gate=document.getElementById('emailGate');
      if(gate)gate.classList.remove('open');
      MN.prefs=d.prefs||MN.prefs;   // 「通知设置」分区同步已保存状态
      if(window.Mascot&&Mascot.say)window.Mascot.say('邮箱已保存，评审结果会通知到这里',{duration:5000});
    }catch(e){
      if(err)err.textContent=(e.message||'保存失败，请重试');
      btn.disabled=false;btn.textContent='保存';
    }
  }
  btn.addEventListener('click',submit);
  input.addEventListener('keydown',function(e){if(e.key==='Enter')submit()});
  setTimeout(function(){input.focus()},200);
})();

setSection('overview',false);
// 日期筛选控件放在最后初始化:两个面板此刻都还隐藏,只写 innerHTML 不读宽度,安全。
renderRangeCtl('anaRangeCtl',ANA,analysisRangeChanged);
renderRangeCtl('sessRangeCtl',SESS,sessRangeChanged);

// ── 消息通知(站内信):铃铛 hover 弹未读,点击开完整列表;60s 轮询未读数 ──
const NT={items:[],unread:0,timer:null};
function noticeTime(iso){const d=new Date(new Date(iso).getTime()+8*3600000);const p=n=>String(n).padStart(2,'0');return d.getUTCFullYear()+'-'+p(d.getUTCMonth()+1)+'-'+p(d.getUTCDate())+' '+p(d.getUTCHours())+':'+p(d.getUTCMinutes())}
async function fetchNotices(poll){
  try{
    // poll=1:轮询瘦身版,不带 markdown 正文(单条上限 2 万字,公告一多 60s 全量拉
    // 就是持续出网)。首轮不带 poll,拉全文供公告弹屏;已缓存的正文在合并时保留,
    // 展开的条目不会因为一次轮询把内容丢掉。
    const r=await fetch('/api/my-notifications'+(poll?'?poll=1':''),{headers:{'Authorization':'Bearer '+VK}});
    if(!r.ok)return;
    const j=await r.json();
    const prev=new Map(NT.items.map(n=>[n.id,n]));
    NT.items=(j.items||[]).map(n=>(n.content===undefined&&prev.has(n.id)&&prev.get(n.id).content!==undefined)?Object.assign({},n,{content:prev.get(n.id).content}):n);
    NT.unread=j.unread||0;
    renderNoticeBadge();
    if(!NT.popupDone){NT.popupDone=true;queueAnnouncements()}   // 只在进页后首次成功拉取时弹公告,60s 轮询不打断
    if(!document.getElementById('noticePop').hidden)renderNoticePop();
    if(!document.getElementById('noticeModal').classList.contains('open'))renderNoticeList();
  }catch(e){/* 网络抖动静默:下一轮轮询会再试 */}
}
function renderNoticeBadge(){
  const badge=document.getElementById('noticeBadge'),bell=document.getElementById('noticeBell');
  if(!badge||!bell)return;
  if(NT.unread>0){badge.hidden=false;badge.textContent=NT.unread>99?'99+':String(NT.unread);bell.classList.add('has-unread')}
  else{badge.hidden=true;bell.classList.remove('has-unread')}
}
function renderNoticePop(){
  const list=document.getElementById('noticePopList');
  const unread=NT.items.filter(n=>!n.readAt);
  document.getElementById('noticePopCount').textContent=unread.length?unread.length+' 条':'';
  list.innerHTML=unread.length?unread.slice(0,8).map(n=>'<div class="notice-pop-item" onclick="openNoticeModal()"><div class="np-title">'+noticeTag(n)+esc(n.title)+'</div><div class="np-time">'+noticeTime(n.publishedAt)+'</div></div>').join('')
    :'<div class="notice-pop-empty">暂无未读消息</div>';
}
function noticeTag(n){return n.noticeType==='announcement'?'<span class="ni-tag">公告</span>':''}
// hover 弹层:移入铃铛弹出,移出整个 wrap(含弹层)180ms 后收起 —— 弹层与按钮之间的
// 空隙靠这个宽限兜住。弹层 fixed 定位,每次展开按铃铛当前位置摆放(窗口缩放不漂移)。
let noticePopTimer=null;
function showNoticePop(){
  clearTimeout(noticePopTimer);
  const pop=document.getElementById('noticePop');
  renderNoticePop();
  pop.hidden=false;
  const bell=document.getElementById('noticeBell').getBoundingClientRect();
  pop.style.top=(bell.bottom+8)+'px';
  pop.style.right=Math.max(8,window.innerWidth-bell.right)+'px';
  pop.style.left='auto';
}
// 铃铛与浮窗之间有 8px 空隙:鼠标从铃铛挪进浮窗要穿过它,wrap 的 mouseleave 会先触发。
// 所以除了把宽限拉到 300ms,还要在「移入浮窗」时主动撤掉关闭定时器 —— 悬停在浮窗上
// (或浮窗内点击)期间浮窗绝不消失;真正移出浮窗才走宽限收起。
function hideNoticePopSoon(){clearTimeout(noticePopTimer);noticePopTimer=setTimeout(function(){document.getElementById('noticePop').hidden=true},300)}
function renderNoticeList(){
  const list=document.getElementById('noticeList');
  document.getElementById('noticeSub').textContent=NT.unread>0?('有 '+NT.unread+' 条未读'):'共 '+NT.items.length+' 条消息';
  document.getElementById('noticeReadAll').style.display=NT.unread>0?'':'none';
  if(!NT.items.length){list.innerHTML='<div class="notice-pop-empty">还没有收到通知</div>';return}
  list.innerHTML=NT.items.map(n=>'<div class="notice-item'+(n.readAt?'':' unread')+'" data-id="'+n.id+'">'
    +'<div class="notice-item-hd" onclick="toggleNotice('+n.id+')"><span class="ni-dot"></span>'+noticeTag(n)+'<span class="ni-title">'+esc(n.title)+'</span><span class="ni-time">'+noticeTime(n.publishedAt)+(n.readAt?'':' · 未读')+'</span></div>'
    +'<div class="notice-item-body" hidden><div class="md-preview">'+window.renderMarkdown(n.content||'')+'</div></div>'
    +'</div>').join('');
}
async function toggleNotice(id){
  const item=document.querySelector('.notice-item[data-id="'+id+'"]');
  if(!item)return;
  const body=item.querySelector('.notice-item-body');
  body.hidden=!body.hidden;
  const n=NT.items.find(x=>x.id===id);
  // 增量轮询来的条目没有正文:展开时按需拉一次并缓存,之后不再请求。
  if(n&&!body.hidden&&n.content===undefined){
    try{
      const r=await fetch('/api/my-notifications?id='+id,{headers:{'Authorization':'Bearer '+VK}});
      if(r.ok){const one=await r.json();if(one&&one.id===id){n.content=one.content||'';body.querySelector('.md-preview').innerHTML=window.renderMarkdown(n.content)}}
    }catch(e){/* 拉取失败保持折叠空态,下次展开再试 */}
  }
  if(n&&!n.readAt&&!body.hidden){
    n.readAt=new Date().toISOString();
    item.classList.remove('unread');
    const timeEl=item.querySelector('.ni-time');
    if(timeEl)timeEl.textContent=noticeTime(n.publishedAt);
    NT.unread=Math.max(0,NT.unread-1);
    renderNoticeBadge();
    fetch('/api/my-notifications/read',{method:'POST',headers:{'Authorization':'Bearer '+VK,'Content-Type':'application/json'},body:JSON.stringify({ids:[id]})}).catch(()=>{});
  }
}
async function markAllNoticesRead(){
  const unreadIds=NT.items.filter(n=>!n.readAt).map(n=>n.id);
  if(!unreadIds.length)return;
  try{
    const r=await fetch('/api/my-notifications/read',{method:'POST',headers:{'Authorization':'Bearer '+VK,'Content-Type':'application/json'},body:JSON.stringify({all:true})});
    if(!r.ok)return;
    NT.items.forEach(n=>{n.readAt=n.readAt||new Date().toISOString()});
    NT.unread=0;renderNoticeBadge();renderNoticeList();renderNoticePop();
  }catch(e){}
}
function openNoticeModal(){
  document.getElementById('noticePop').hidden=true;
  renderNoticeList();
  document.getElementById('noticeModal').classList.add('open');
  // 打开列表只展示,不自动全部已读 —— 逐条展开时才标读,与评审小红点的「看过才算」同思路。
}
function closeNoticeModal(){document.getElementById('noticeModal').classList.remove('open')}

// ── 公告弹屏:管理员把类型设为「公告」时,成员每次打开本页,未读公告按发布时间从旧到新
// 逐条全屏弹出。「暂时关闭」不标读(下次进页再弹);「我已阅读」或在铃铛里展开都算已读
// —— 三者写的是同一份已读记录,任一处标读后这条公告就不再弹。
const AN={queue:[],total:0,pos:0,cur:null};
function queueAnnouncements(){
  if(!document.getElementById('announceMask'))return;   // 页面结构不匹配(如旧缓存 HTML)时静默跳过
  AN.queue=NT.items.filter(n=>n.noticeType==='announcement'&&!n.readAt)
    .sort((a,b)=>String(a.publishedAt||'').localeCompare(String(b.publishedAt||'')))
    .map(n=>n.id);
  AN.total=AN.queue.length;AN.pos=0;
  showNextAnnounce();
}
function showNextAnnounce(){
  const mask=document.getElementById('announceMask');
  AN.cur=null;
  const id=AN.queue.shift();
  if(id==null){mask.classList.remove('open');return}
  const n=NT.items.find(x=>x.id===id);
  if(!n||n.readAt)return showNextAnnounce();   // 排队期间已被标读(比如铃铛里展开过)就跳过
  AN.cur=id;AN.pos++;
  document.getElementById('announceTitle').textContent=n.title;
  document.getElementById('announceMeta').textContent='发布于 '+noticeTime(n.publishedAt);
  document.getElementById('announceIdx').textContent=AN.total>1?('第 '+AN.pos+' / '+AN.total+' 条'):'';
  document.getElementById('announceBody').innerHTML=window.renderMarkdown(n.content);
  mask.classList.add('open');
}
async function closeAnnounce(read){
  const id=AN.cur;
  if(read&&id!=null){
    const n=NT.items.find(x=>x.id===id);
    if(n&&!n.readAt){
      n.readAt=new Date().toISOString();
      NT.unread=Math.max(0,NT.unread-1);
      renderNoticeBadge();renderNoticePop();
      if(!document.getElementById('noticeModal').classList.contains('open'))renderNoticeList();
      fetch('/api/my-notifications/read',{method:'POST',headers:{'Authorization':'Bearer '+VK,'Content-Type':'application/json'},body:JSON.stringify({ids:[id]})}).catch(()=>{});
    }
  }
  showNextAnnounce();
}
(function initNotices(){
  const bell=document.getElementById('noticeBell'),wrap=document.getElementById('noticeWrap');
  if(!bell)return;
  bell.addEventListener('mouseenter',showNoticePop);
  wrap.addEventListener('mouseleave',hideNoticePopSoon);
  document.getElementById('noticePop').addEventListener('mouseenter',function(){clearTimeout(noticePopTimer)});
  bell.addEventListener('click',openNoticeModal);
  document.addEventListener('keydown',function(e){
    if(e.key!=='Escape')return;
    // Esc 关公告按「暂时关闭」处理(不标读);铃铛弹窗其次。
    if(document.getElementById('announceMask').classList.contains('open')){closeAnnounce(false);return}
    closeNoticeModal();
  });
  fetchNotices();
  // 隐藏暂停 + 切回立刷,同 30s 轮询治理;轮询走增量(poll=1,不带正文)。
  NT.timer=setInterval(function(){if(!document.hidden)fetchNotices(true)},60000);
  document.addEventListener('visibilitychange',function(){if(!document.hidden)fetchNotices(true)});
})();
