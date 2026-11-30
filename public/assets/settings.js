// public/assets/settings.js —— 设置页（settingsHtml）的客户端逻辑，由页面内联的
// 数据引导脚本先注入以下全局后再加载本文件（经典脚本共享全局词法环境）：
//   SETTINGS / QUOTA_OPS_BY_POOL / NOTIFIER_CFG / PAGE_CSRF / QUOTA_RATE_MAX /
//   editingProfileName / INITIAL_PROD / toast()
// 文件不含任何密钥或按请求变化的数据；带 ?v= 内容版本号强缓存。
function qoKey(suffix,key){const p=(SETTINGS.quotaPools||[]).find(x=>x.profiles.some(m=>m.suffix===suffix));return p?p.name:suffix}
function getCsrf(){return PAGE_CSRF||(document.cookie.match(/tm_csrf=([^;]+)/)||[])[1]||''}
function csrfHeaders(h){h=h||{};h['x-csrf-token']=getCsrf();return h}
async function clearStickyBindings(){
  if(!confirm('确定清除所有粘性会话绑定？\n清除后，所有会话的下一轮请求将从各自协议组头（默认方案）重新开始。'))return;
  const r=await fetch('/api/sticky/clear',{method:'POST',headers:csrfHeaders({})});
  if(r.ok){toast('粘性绑定已清除，请求将从各组默认方案重新开始')}
  else{alert('清除失败')}
}
async function clearRateLimitState(){
  if(!confirm('确定清除所有方案的限流状态？\n清除后，所有方案立即恢复参与 failover，组头（如 Coding Plan）将在下一请求重新接管。'))return;
  const r=await fetch('/api/rate-limit/clear',{method:'POST',headers:csrfHeaders({})});
  if(r.ok){toast('限流状态已清除，各方案恢复参与 failover')}
  else{alert('清除失败')}
}
async function clearImageBridgeCache(){
  if(!confirm('确定清空图片转述缓存？\n缓存按图片本身共享给所有方案，清空后这些图片在下一轮对话会重新调用辅助模型识别（会产生额外 token）。'))return;
  const r=await fetch('/api/image-bridge/cache/clear',{method:'POST',headers:csrfHeaders({})});
  if(r.ok){const j=await r.json().catch(()=>({}));const el=document.getElementById('ibCacheCount');if(el)el.textContent='已缓存 0 张图片转述（全局共享，清空后这些图下一轮会重新识别）';toast('已清空 '+(j.cleared||0)+' 条图片转述缓存')}
  else{alert('清空失败')}
}
function h(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function openDateTimePicker(input){if(typeof input.showPicker==='function'){try{input.showPicker()}catch{}}}
let pendingImportData=null;
let pendingImportPreview=null;
// 「新增方案」弹窗里粘贴的"方案代码"（已解析成对象）。非 null 时提交走
// /api/profile/import 而不是 /api/profile/save——这个模式必须看得见（提交按钮会改成
// "从代码导入"），藏起来的模式状态正是这个弹窗以前的毛病。
let pendingProfileCode=null;
function setImportStatus(message,type){const el=document.getElementById('dataImportStatus');el.textContent=message||'';el.className='inline-status '+(type||'')}
async function previewDataImport(){
  const file=document.getElementById('dataImportFile').files[0];
  if(!file){setImportStatus('请选择 data.json 文件','error');return}
  setImportStatus('正在解析文件','');
  try{
    pendingImportData=JSON.parse(await file.text());
    const r=await fetch('/api/data-import/preview',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({data:pendingImportData})});
    const result=await r.json();
    if(!r.ok)throw new Error(result.error||'预览失败');
    pendingImportPreview=result;
    const summary=result.summary||{};
    document.getElementById('dataImportSummary').innerHTML=[['用户',summary.users||0],['请求',summary.requests||0],['记录',summary.records||0],['日期',summary.minDate&&summary.maxDate?summary.minDate+' 至 '+summary.maxDate:'无日期']].map(function(item){return '<div class="import-stat"><b>'+h(item[1])+'</b><span>'+h(item[0])+'</span></div>'}).join('');
    document.getElementById('dataImportMappings').innerHTML=(result.sourceProfiles||[]).map(function(source){
      const options=['<option value="">请选择目标方案</option>'].concat(SETTINGS.profiles.map(function(profile){return '<option value="'+h(profile.suffix)+'" '+(source.matchedTarget===profile.suffix?'selected':'')+'>'+h(profile.name)+' /'+h(profile.suffix)+'</option>'})).concat(['<option value="skip">跳过此来源</option>']);
      return '<div class="mapping-row"><code>'+h(source.suffix)+'</code><span class="mapping-arrow">到</span><select class="data-import-map" data-source="'+h(source.suffix)+'">'+options.join('')+'</select></div>';
    }).join('');
    document.getElementById('dataImportPreview').classList.add('open');
    setImportStatus((result.warnings||[]).join('；')||'预览完成，请确认方案映射','ok');
  }catch(error){pendingImportData=null;pendingImportPreview=null;document.getElementById('dataImportPreview').classList.remove('open');setImportStatus(error.message||'文件格式无效','error')}
}
function toggleImportPassword(){document.getElementById('dataImportPasswordWrap').style.display=document.getElementById('dataImportMode').value==='replace'?'block':'none'}
async function applyDataImport(){
  if(!pendingImportData||!pendingImportPreview){setImportStatus('请先预览文件','error');return}
  const profileMap={};
  document.querySelectorAll('.data-import-map').forEach(function(select){profileMap[select.dataset.source]=select.value});
  if(Object.values(profileMap).some(function(value){return !value})){setImportStatus('请完成所有方案映射，或明确选择跳过','error');return}
  const mode=document.getElementById('dataImportMode').value;
  const password=document.getElementById('dataImportPassword').value;
  if(mode==='replace'&&!password){setImportStatus('替换模式需要输入后台密码','error');return}
  setImportStatus('正在导入，请勿关闭页面','');
  try{
    const r=await fetch('/api/data-import/apply',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({data:pendingImportData,sourceHash:pendingImportPreview.sourceHash,mode:mode,profileMap:profileMap,password:password})});
    const result=await r.json();
    if(!r.ok)throw new Error(result.error||'导入失败');
    setImportStatus('导入完成','ok');
    toast('数据导入完成');
  }catch(error){setImportStatus(error.message||'导入失败','error')}
}
function openDataClearModal(){const modal=document.getElementById('dataClearModal');modal.classList.add('open');document.getElementById('dataClearPassword').value='';document.getElementById('dataClearStatus').textContent='';document.getElementById('dataClearPassword').focus()}
function closeDataClearModal(){document.getElementById('dataClearModal').classList.remove('open')}
document.getElementById('dataClearModal').addEventListener('click',function(event){if(event.target===this)closeDataClearModal()});
async function clearAllData(){
  const password=document.getElementById('dataClearPassword').value;
  const status=document.getElementById('dataClearStatus');
  if(!password){status.textContent='请输入后台密码';status.className='inline-status error';return}
  status.textContent='正在创建备份并清空数据';status.className='inline-status';
  try{
    const r=await fetch('/api/data-clear',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({password:password})});
    const result=await r.json();
    if(!r.ok)throw new Error(result.error||'清空失败');
    toastThen('数据已清空，已自动备份',()=>location.reload());
  }catch(error){status.textContent=error.message||'清空失败';status.className='inline-status error'}
}
// 用户管理是右侧二级视图(原先是弹窗,复用同一套表格 id:globalUsersTable/profileUsersTable)。
// 打开时按当前编辑的方案渲染真实 Key 分配表;保存成功后整页刷新,靠 sessionStorage
// 落回本视图(与额度池视图同款套路)。
function openUserManageView(){
  const sfx=document.getElementById('profileSuffixInput').value||SETTINGS.selectedProfileSuffix;
  document.getElementById('userProfileSel').value=sfx;
  renderProfileUsers(sfx);
  const form=document.getElementById('settingsForm');
  hideAllSecondaryViews();
  form.hidden=true;
  const view=document.getElementById('userManageView');
  view.hidden=false;view.setAttribute('aria-hidden','false');
  document.getElementById('userManageNav').classList.add('active');
}
// 当前该用哪个协议：以可见的面板为准（无参调用的侧栏"新增方案"按钮就该跟着眼前的
// 标签页走），没有可见面板时退回记住的标签页。
function activeProtoTab(){
  var visible=[].slice.call(document.querySelectorAll('.proto-pane[data-proto]')).filter(function(p){return p.style.display!=='none'});
  if(visible.length)return visible[0].dataset.proto==='responses'?'responses':'anthropic';
  var t='';try{t=localStorage.getItem('tm_settings_proto_tab')||''}catch(e){}
  return t==='responses'?'responses':'anthropic';
}
// 弹窗里各字段的"出厂值"（服务端渲染出来的默认上游、默认协议等）。复位时必须还原：
// 否则粘贴过一次代码后关掉弹窗，下次打开看到的是另一个环境的地址，还以为是新建。
var profileFieldDefaults=null;
function profileDefaults(){
  if(profileFieldDefaults)return profileFieldDefaults;
  var ids=['newProfileName','newProfileSuffix','newProfileProtocol','newProfileUpstream','newProfileResponsesPath','newProfilePool'];
  var out={};
  ids.forEach(function(id){var el=document.getElementById(id);if(el)out[id]=el.value});
  profileFieldDefaults=out;
  return out;
}
// 弹窗复位：粘贴框、待导入的代码、表单字段、提交按钮文案、协议提示全部回到"新建"的白纸状态。
function resetProfileCode(){
  pendingProfileCode=null;
  var ta=document.getElementById('profileCodePaste');if(ta)ta.value='';
  var st=document.getElementById('profileCodeStatus');if(st){st.textContent='';st.className='inline-status'}
  var btn=document.getElementById('createProfileBtn');if(btn)btn.textContent='创建方案';
  var clr=document.getElementById('profileCodeClear');if(clr)clr.style.display='none';
  var defs=profileDefaults();
  Object.keys(defs).forEach(function(id){var el=document.getElementById(id);if(el)el.value=defs[id]});
  updateNewProfileProtocolHint();
}
// 协议提示以前只在传了 protocol 时才刷新，而侧栏底部那个"新增方案"是无参调用——
// 于是提示文案与 Responses 路径块可能停留在上一次的协议上。现在无条件刷新。
function openProfileModal(protocol){
  resetProfileCode();
  var sel=document.getElementById('newProfileProtocol');
  sel.value=protocol||activeProtoTab();
  updateNewProfileProtocolHint();
  document.getElementById('profileModal').classList.add('open');
  document.getElementById('newProfileName').focus();
}
// 限制直连 is ONE shared setting rendered in both protocol panes — keep all
// checkboxes in sync whichever one is toggled, and persist the choice
// right away: the checkboxes live outside both forms, so an unsaved toggle
// used to be lost (or silently flipped by the next form save). On failure
// roll all checkboxes back to the previous state and surface the error.
// The schedule dock hint blocks carry their own copy (class-based), so this
// must NOT key off the two original ids alone.
function setRestrictGroupSuffix(checked){
  var cbs=document.querySelectorAll('.restrict-group-suffix-cb');
  var prev=!checked; // checkboxes are kept in sync, so the prior state is the inverse
  cbs.forEach(function(cb){cb.checked=checked});
  fetch('/api/restrict-group-suffix',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({on:checked})})
    .then(function(r){return r.text().then(function(t){
      var j=null;try{j=JSON.parse(t)}catch(e){}
      if(!r.ok){throw new Error((j&&j.error)||('HTTP '+r.status))}
    })})
    .then(function(){toast(checked?'限制直连已开启':'限制直连已关闭')})
    .catch(function(err){
      cbs.forEach(function(cb){cb.checked=prev});
      toast('保存失败:'+(err&&err.message?err.message:'未知错误'));
    });
}
// Protocol tabs: each pane owns its protocol's profiles; the failover group
// editors live in the bottom dock and swap with the same toggle. Switching tabs
// auto-selects the first profile of that protocol so the edit form and the
// highlighted card always match the visible tab. Persists across reloads.
function switchProtoTab(tab){
  document.querySelectorAll('#protoTabs .proto-tab').forEach(function(b){b.classList.toggle('on',b.dataset.tab===tab)});
  document.querySelectorAll('[data-proto]').forEach(function(p){p.style.display=(p.dataset.proto===tab)?'':'none'});
  try{localStorage.setItem('tm_settings_proto_tab',tab)}catch(e){}
  var first=(SETTINGS.profiles||[]).find(function(p){return (p.protocol==='responses')===(tab==='responses')});
  if(first&&first.name)editProfile(first.name);
}
function closeProfileModal(){resetProfileCode();document.getElementById('profileModal').classList.remove('open')}
document.getElementById('profileModal').addEventListener('click',function(e){if(e.target===this)closeProfileModal()});
function closeCodeModal(){document.getElementById('codeModal').classList.remove('open')}
document.getElementById('codeModal').addEventListener('click',function(e){if(e.target===this)closeCodeModal()});
async function switchToProfile(n){
  // No longer exclusive switch — just reload the profile into the form
  editProfile(n);
}
function updateAccessUrl(){
  const sfx=document.getElementById('suffixInput').value.trim();
  const p=SETTINGS.profiles.find(x=>x.name===editingProfileName);
  const isResponses=p&&p.protocol==='responses';
  const entry=isResponses?'/v1/responses':'/v1/messages';
  const defaultNote=p&&p.isDefault?' <span style="color:var(--green)">默认入口也可用 http://&lt;host&gt;:6789'+entry+'</span>':'';
  document.getElementById('accessUrlPreview').innerHTML='接入地址: http://&lt;host&gt;:6789/'+h(sfx)+entry+defaultNote;
}
updateAccessUrl();
// ─── Peak hours editor (recurring daily ranges driving peak model aliases) ───
// Uses native <select> dropdowns (hours 00-23, minutes 00-59): fixed lists, no
// wheel-wrap like <input type="time">. Hidden peakStart/peakEnd inputs stay the
// form contract consumed by applySettings.
function addPeakHoursRow(start,end){
  const list=document.getElementById('peakHoursList');
  const row=document.createElement('div');
  row.style.cssText='display:flex;align-items:center;gap:6px;margin-bottom:6px';
  const sVal=/^\d{2}:\d{2}$/.test(start||'')?start:'09:00';
  const eVal=/^\d{2}:\d{2}$/.test(end||'')?end:'12:00';
  const selStyle='width:auto;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:3px 6px;border-radius:4px;font-size:12px';
  const opts=function(n,sel){var out='';for(var i=0;i<n;i++){var v=String(i).padStart(2,'0');out+='<option value="'+v+'"'+(v===sel?' selected':'')+'>'+v+'</option>'}return out};
  const [sh,sm]=sVal.split(':'),[eh,em]=eVal.split(':');
  row.innerHTML='<input type="hidden" name="peakStart" value="'+sVal+'"><input type="hidden" name="peakEnd" value="'+eVal+'">'
    +'<select data-peak="sh" style="'+selStyle+'">'+opts(24,sh)+'</select>:<select data-peak="sm" style="'+selStyle+'">'+opts(60,sm)+'</select>'
    +' <span style="color:var(--dim)">至</span> '
    +'<select data-peak="eh" style="'+selStyle+'">'+opts(24,eh)+'</select>:<select data-peak="em" style="'+selStyle+'">'+opts(60,em)+'</select>'
    +' <button type="button" class="btn btn-outline btn-sm" onclick="this.parentElement.remove();updatePeakHoursStatus()">删除</button>';
  row.querySelectorAll('select[data-peak]').forEach(function(sel){
    sel.addEventListener('change',syncPeakRow);
  });
  list.appendChild(row);
  updatePeakHoursStatus();
}
function syncPeakRow(e){
  const row=e.target.closest('div');
  if(!row)return;
  const q=k=>{const s=row.querySelector('select[data-peak="'+k+'"]');return s?s.value:'00'};
  const sh=row.querySelector('input[name="peakStart"]'),eh2=row.querySelector('input[name="peakEnd"]');
  if(sh)sh.value=q('sh')+':'+q('sm');
  if(eh2)eh2.value=q('eh')+':'+q('em');
  updatePeakHoursStatus();
}
function renderPeakHoursRows(ranges){
  const list=document.getElementById('peakHoursList');
  if(!list)return;
  list.innerHTML='';
  (ranges||[]).forEach(r=>addPeakHoursRow(r.start,r.end));
  updatePeakHoursStatus();
}
function collectPeakHours(){
  const rows=document.querySelectorAll('#peakHoursList > div');
  return Array.prototype.map.call(rows,function(row){
    const s=row.querySelector('input[name="peakStart"]'),e=row.querySelector('input[name="peakEnd"]');
    return {start:s?s.value:'',end:e?e.value:''};
  }).filter(r=>r.start&&r.end);
}
function nowInPeakHours(ranges){
  // Beijing time (UTC+8), so the hint matches the server-side peak judgment
  // regardless of the viewer's local timezone.
  const now=new Date(),cur=((now.getTime()+8*3600000)%86400000)/60000;
  const toMin=function(t){if(!t||!/^\d{2}:\d{2}$/.test(t))return null;const p=t.split(':');return parseInt(p[0],10)*60+parseInt(p[1],10)};
  return (ranges||[]).some(function(r){
    const s=toMin(r.start),e=toMin(r.end);
    if(s===null||e===null||s===e)return false;
    return s<e?(cur>=s&&cur<e):(cur>=s||cur<e);
  });
}
function updatePeakHoursStatus(){
  const el=document.getElementById('peakHoursStatus');
  if(!el)return;
  const ranges=collectPeakHours();
  if(!ranges.length){el.textContent='未设置时段';el.style.color='var(--dim)';}
  else if(nowInPeakHours(ranges)){el.textContent='当前处于高峰';el.style.color='var(--orange)'}
  else{el.textContent='当前不在高峰';el.style.color='var(--green)'}
  updateQuotaRateHint();
  // Peak/off-peak flip changes which column of every model rate is "current".
  try{updateRateRowsHint()}catch(e){}
}
// Quota-rate hint: the traps here matter more than the inputs themselves —
// an off-peak rate with no peak hours defined discounts the whole day, and
// every-slot-below-1.0 quietly inflates the nominal limit for everyone.
function updateQuotaRateHint(){
  const el=document.getElementById('quotaRateHint');
  if(!el)return;
  const peakEl=document.getElementById('peakQuotaRateInput'),offEl=document.getElementById('offPeakQuotaRateInput');
  if(!peakEl||!offEl){el.textContent='';return}
  const peak=Number(peakEl.value),off=Number(offEl.value);
  const ranges=collectPeakHours();
  const warn=function(t){el.innerHTML='<b style="color:var(--orange)">注意：'+t+'</b>';el.style.color='var(--orange)'};
  if(!Number.isFinite(peak)||!Number.isFinite(off)){warn('倍率必须是数字，非法值保存时会归一为 1.0');return}
  if(!ranges.length&&off!==1){warn('未设置高峰时段 — 低谷倍率 ×'+off+' 将全天生效');return}
  if(peak===0||off===0){warn('倍率为 0 的时段消耗完全不计入配额');return}
  if(peak<1&&off<1){warn('所有时段倍率均小于 1，名义限额将失去参照意义，建议保留一档为 1.0');return}
  const inPeak=ranges.length?nowInPeakHours(ranges):false;
  const cur=inPeak?peak:off;
  const limit=Number((document.forms.settingsForm&&document.forms.settingsForm.profileQuota||{}).value)||0;
  const equiv=(cur>0&&limit>0)?' · '+fmtRateTk(limit)+' 额度 ≈ '+fmtRateTk(Math.round(limit/cur))+' 实际 token':'';
  el.innerHTML='当前处于'+(inPeak?'高峰':'低谷')+' <b>×'+cur+'</b>（高峰 ×'+peak+' / 低谷 ×'+off+'）'+equiv;
  el.style.color='var(--dim)';
}
function fmtRateTk(n){n=Number(n)||0;if(n>=1e6)return(n/1e6).toFixed(2)+'M';if(n>=1e3)return(n/1e3).toFixed(1)+'k';return String(n)}
['peakQuotaRateInput','offPeakQuotaRateInput'].forEach(function(id){
  var el=document.getElementById(id);
  if(el)el.addEventListener('input',function(){updateQuotaRateHint();try{updateRateRowsHint()}catch(e){}});
});
(function(){var q=document.forms.settingsForm&&document.forms.settingsForm.profileQuota;if(q)q.addEventListener('input',updateQuotaRateHint)})();
setInterval(updatePeakHoursStatus,30000);
// Initial render: fill rows for the profile the page was opened with.
(function(){
  var sfx=document.getElementById('profileSuffixInput')?document.getElementById('profileSuffixInput').value:'';
  var ps=SETTINGS.profiles||[];
  var p=ps.find(function(x){return x.suffix===sfx})||ps[0];
  renderPeakHoursRows((p&&p.peakHours)||[]);
})();
function openDataManagementView(){
  const form=document.getElementById('settingsForm');
  hideAllSecondaryViews();
  const view=document.getElementById('dataManagementView');
  form.hidden=true;
  view.hidden=false;
  view.setAttribute('aria-hidden','false');
  document.getElementById('dataManagementNav').classList.add('active');
}
function showProfileSettings(){
  const form=document.getElementById('settingsForm');
  const view=document.getElementById('dataManagementView');
  const audit=document.getElementById('auditLogView');
  const pool=document.getElementById('quotaPoolView');
  const sched=document.getElementById('planScheduleView');
  const qr=document.getElementById('quotaRequestView');
  const cr=document.getElementById('codeReviewView');
  const um=document.getElementById('userManageView');
  const nm=document.getElementById('notifyManageView');
  // 上游额度也是二级视图。任何「切回主设置表单」的路径都要把它一起藏掉,否则两个视图叠着。
  const uq=document.getElementById('upstreamQuotaView');
  // 点数预算同理:它是侧栏底部入口打开的独立二级视图。
  const pb=document.getElementById('pointBudgetView');
  form.hidden=false;
  [view,audit,pool,qr,sched,cr,um,nm,uq,pb].forEach(function(el){if(el){el.hidden=true;el.setAttribute('aria-hidden','true')}});
  ['dataManagementNav','auditLogNav','quotaPoolNav','quotaRequestNav','planScheduleNav','codeReviewNav','userManageNav','notifyManageNav','upstreamQuotaNav','pointBudgetNav'].forEach(function(id){
    const el=document.getElementById(id);if(el)el.classList.remove('active');
  });
}
function hideAllSecondaryViews(){
  const cr=document.getElementById('codeReviewView'),dm=document.getElementById('dataManagementView'),audit=document.getElementById('auditLogView'),pool=document.getElementById('quotaPoolView'),qr=document.getElementById('quotaRequestView'),sched=document.getElementById('planScheduleView'),um=document.getElementById('userManageView'),nm=document.getElementById('notifyManageView'),uq=document.getElementById('upstreamQuotaView'),pb=document.getElementById('pointBudgetView');
  dm.hidden=true;dm.setAttribute('aria-hidden','true');
  if(pb){pb.hidden=true;pb.setAttribute('aria-hidden','true')}
  audit.hidden=true;audit.setAttribute('aria-hidden','true');
  if(pool){pool.hidden=true;pool.setAttribute('aria-hidden','true')}
  if(qr){qr.hidden=true;qr.setAttribute('aria-hidden','true')}
  if(sched){sched.hidden=true;sched.setAttribute('aria-hidden','true')}
  if(cr){cr.hidden=true;cr.setAttribute('aria-hidden','true')}
  if(um){um.hidden=true;um.setAttribute('aria-hidden','true')}
  if(nm){nm.hidden=true;nm.setAttribute('aria-hidden','true')}
  if(uq){uq.hidden=true;uq.setAttribute('aria-hidden','true')}
  document.querySelectorAll('.pl-item').forEach(function(el){el.classList.remove('active')});
  // Nav buttons live outside .pl-item now, so clear their highlight explicitly.
  ['quotaPoolNav','dataManagementNav','auditLogNav','quotaRequestNav','planScheduleNav','codeReviewNav','userManageNav','notifyManageNav','upstreamQuotaNav','pointBudgetNav'].forEach(function(id){
    const el=document.getElementById(id);
    if(el)el.classList.remove('active');
  });
}
function openQuotaPoolView(){
  const form=document.getElementById('settingsForm');
  hideAllSecondaryViews();
  form.hidden=true;
  const view=document.getElementById('quotaPoolView');
  view.hidden=false;view.setAttribute('aria-hidden','false');
  document.getElementById('quotaPoolNav').classList.add('active');
  // 点数模式下「每人每日配额」不再生效，这里把这批输入框禁用并挂徽标；
  // 池级上限是护栏，保持可编辑。容器可能被就地刷新换掉，所以每次进入都重跑一遍。
  enhancePointsModeInputs(view);
}
// 代码评审是二级视图(左栏菜单进入):每次进入重新读一份配置并探测引擎 ——
// 仓库保存后走 refreshReviewFromServer(),两边状态一致。
function openCodeReviewView(){
  const form=document.getElementById('settingsForm');
  hideAllSecondaryViews();
  form.hidden=true;
  const view=document.getElementById('codeReviewView');
  if(!view)return;
  view.hidden=false;view.setAttribute('aria-hidden','false');
  document.getElementById('codeReviewNav').classList.add('active');
  initReviewForm();
  probeReviewEngine();
}
// Reload should land back HERE, not on the profile form — admins adjusting
// several pools in a row shouldn't be kicked out of the view each save.
function rememberPoolViewForReload(){
  try{sessionStorage.setItem('tm_return_pool_view','1')}catch(e){}
}
// ─── 保存后就地生效，不整页重载 ────────────────────────────────────────────────
// 这些视图都是服务端一次渲染出来的（卡片/表格都是 HTML）。保存成功后若 location.reload()，
// 浏览器要重新下载＋解析整页 HTML —— 设置页体积随成员数线性膨胀（1000 用户 ~4.8MB），
// 用户看到的就是「先切回方案详情 → 等一会 → 才提示成功再跳回来」。而这几处编辑本身以
// 当前 DOM 为真值（saveUsers/savePoolQuota 都是从 DOM 读的），服务端落库后只需把结果同步
// 进内存态 SETTINGS（临时额度弹窗、方案下拉等派生视图要读它），再就地提示即可。
// 结构性变更（新建/删除额度池、方案增删改、基础方案组）走 refreshServerContainers()：向服务端
// 再要一次 /settings，把受影响的容器整块换掉 —— 服务端模板仍是唯一真值，客户端不重复实现第二套
// 渲染，也就不会两处漂移。相比 location.reload()：视图不切走、滚动位置不丢、页面里其它未保存的
// 编辑不会被冲掉（这三样 reload 都会丢）。一个容器都没换上时退回整页重载，宁可重载也不留旧界面。
const PROFILE_STRUCT_IDS=['profileListBox-anthropic','profileListBox-responses','groupBox-anthropic','groupBox-responses','quotaPoolSelect','newProfilePool','userProfileSel'];
const POOL_STRUCT_IDS=['quotaPoolSection','quotaPoolSelect','quotaPoolNav','newProfilePool'];
const GROUP_STRUCT_IDS=['groupBox-anthropic','groupBox-responses'];
// 内存态跟着服务端走：临时额度弹窗、方案下拉、用户计数等派生视图都从 SETTINGS 读。
async function refreshSettingsState(){
  try{
    const r=await fetch('/api/settings',{headers:{'x-requested-with':'fetch'},credentials:'same-origin'});
    if(!r.ok)return false;
    const fresh=await r.json();
    if(!fresh||typeof fresh!=='object'||fresh.error)return false;
    Object.assign(SETTINGS,fresh);
    return true;
  }catch(e){return false}
}
async function refreshServerContainers(ids,opts){
  opts=opts||{};
  // 用户管理的「方案」下拉也是服务端渲染的：换完以后按换之前的选择把表格重画一遍，
  // 否则下拉里多了一个新方案、而表格还停在旧方案上。
  const userSelBefore=document.getElementById('userProfileSel')?document.getElementById('userProfileSel').value:null;
  let doc=null;
  try{
    const r=await fetch('/settings',{headers:{'x-requested-with':'fetch'},credentials:'same-origin'});
    if(r.ok)doc=new DOMParser().parseFromString(await r.text(),'text/html');
  }catch(e){doc=null}
  if(!doc){location.reload();return false}
  let swapped=0;const missing=[];
  (ids||[]).forEach(function(id){
    const cur=document.getElementById(id),next=doc.getElementById(id);
    if(cur&&next){cur.replaceWith(next);swapped++}else missing.push(id);
  });
  if(!swapped){location.reload();return false}
  if(missing.length)console.warn('就地刷新缺少容器：'+missing.join('、'));
  // 侧栏方案列表是服务端按「默认方案」渲染 active 的，而表单里显示的可能不是它 ——
  // 换完容器把高亮重新对准当前正在编辑的那个方案（找不到就保留服务端的默认高亮）。
  if(editingProfileName&&document.getElementById('pl-'+editingProfileName)){
    document.querySelectorAll('.pl-item').forEach(el=>el.classList.remove('active'));
    document.getElementById('pl-'+editingProfileName).classList.add('active');
  }
  await refreshSettingsState();
  if(userSelBefore!==null){
    const sel=document.getElementById('userProfileSel');
    if(sel){sel.value=userSelBefore;if(typeof renderProfileUsers==='function')renderProfileUsers(userSelBefore)}
  }
  if(typeof opts.after==='function')opts.after();
  // 额度池卡片被整块换掉后，点数模式的禁用与徽标要重新挂上（旧的 DOM 已经不在文档里）。
  enhancePointsModeInputs(document);
  return true;
}
function poolIndexByName(name){return (SETTINGS.quotaPools||[]).findIndex(p=>p.name===name)}
// /api/quota-pool/save 直接回传 listQuotaPools() 里的那一项，形状与页面内联
// SETTINGS.quotaPools 完全一致，原样采纳即可（不用再请求一次 /api/settings）。
function adoptPool(name,pool){
  if(!pool)return;
  if(!Array.isArray(SETTINGS.quotaPools))SETTINGS.quotaPools=[];
  const i=poolIndexByName(name);
  if(i>=0)SETTINGS.quotaPools[i]=pool;else SETTINGS.quotaPools.push(pool);
}
// Collect a pool card's pool-level limit + per-user limits and POST to the single
// write path. The temporary-quota modal (bonus/reset) is separate and reaches the
// same pool via its representative profile suffix.
async function savePoolQuota(poolName){
  const card=document.querySelector('[data-poolcard="'+poolName+'"]');
  if(!card)return;
  const limitInput=card.querySelector('[data-poollimit="'+poolName+'"]');
  const users={};
  card.querySelectorAll('input[data-user]').forEach(inp=>{
    users[inp.dataset.user]=inp.value.trim()?parseInt(inp.value,10):null;
  });
  let r,data;
  try{
    r=await fetch('/api/quota-pool/save',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),
      body:JSON.stringify({pool:poolName,dailyTokenLimit:limitInput?limitInput.value.trim()||null:null,users})});
    data=await r.json();
  }catch(err){alert('保存失败: '+err.message);return}
  if(!r.ok){alert('保存失败: '+(data&&data.error?data.error:r.status));return}
  adoptPool(poolName,data&&data.pool);
  rememberPoolViewForReload();
  toast('额度池「'+((data&&data.pool&&data.pool.label)||poolName)+'」已保存');
}
// Rename a pool's display label only — the pool key (name) never changes, so
// member profile bindings and per-user limits are untouched (body omits them).
async function renamePoolLabel(poolName,currentLabel){
  const nn=prompt('新的额度池显示名（池 key '+poolName+' 不变，方案绑定与配额不受影响）',currentLabel);
  if(!nn)return;
  const label=nn.trim();
  if(!label||label===currentLabel)return;
  let r,data;
  try{
    r=await fetch('/api/quota-pool/save',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),
      body:JSON.stringify({pool:poolName,label})});
    data=await r.json();
  }catch(err){alert('重命名失败: '+err.message);return}
  if(!r.ok){alert('重命名失败: '+(data&&data.error?data.error:r.status));return}
  const newLabel=(data&&data.pool&&data.pool.label)||label;
  adoptPool(poolName,data&&data.pool);
  // 卡片上只有标题 <b> 与保存按钮文案带 label，就地改掉即可（池 key 不变）
  const card=document.querySelector('[data-poolcard="'+poolName+'"]');
  if(card){
    const b=card.querySelector('b');if(b)b.textContent=newLabel;
    const save=card.querySelector('button.btn-primary');if(save)save.textContent='保存「'+newLabel+'」';
  }
  rememberPoolViewForReload();
  toast('额度池已重命名为「'+newLabel+'」');
}
// Open the temporary-quota modal for a user from the pool view, using the pool's
// representative profile suffix so /api/quota/daily-op resolves the same pool.
function openQuotaOpFromPool(suffix,key){
  const sel=document.getElementById('userProfileSel');
  if(sel)sel.value=suffix;
  openQuotaOp(key);
}
function togglePoolCreate(){
  const row=document.getElementById('poolCreateRow');
  if(!row)return;
  row.style.display=row.style.display==='none'?'inline-flex':'none';
  if(row.style.display!=='none'){const inp=document.getElementById('newPoolName');if(inp)inp.focus()}
}
async function createPool(){
  const inp=document.getElementById('newPoolName');
  const name=inp?inp.value.trim():'';
  if(!name){alert('请填写额度池名称');return}
  let r,data;
  try{
    r=await fetch('/api/quota-pool/create',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({label:name})});
    data=await r.json().catch(()=>({}));
  }catch(err){alert('创建失败: '+err.message);return}
  if(!r.ok){alert('创建失败: '+(data.error||r.status));return}
  // 就地生效：池卡片、方案表单的池下拉、侧栏导航标题都跟着服务端重渲染，人留在额度池视图里。
  rememberPoolViewForReload();
  await refreshServerContainers(POOL_STRUCT_IDS);
  const inp2=document.getElementById('newPoolName');if(inp2)inp2.value='';
  toast('额度池「'+name+'」已创建');
}
async function deletePool(name){
  if(!confirm('确定删除额度池「'+name+'」？该池当前没有成员方案，其池级限额与每人配额配置将一并删除。'))return;
  let r,data;
  try{
    r=await fetch('/api/quota-pool/delete',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({pool:name})});
    data=await r.json().catch(()=>({}));
  }catch(err){alert('删除失败: '+err.message);return}
  if(!r.ok){alert('删除失败: '+(data.error||r.status));return}
  rememberPoolViewForReload();
  await refreshServerContainers(POOL_STRUCT_IDS);
  toast('额度池已删除');
}
// ─── 点数预算（管理端）────────────────────────────────────────────────────────
// 一位成员一份「周期点数预算」：1 点 = 10,000 计权 token，模型/峰谷倍率写时冻结。
// 契约里所有数字（本期起止、本期已用、剩余、建议预算）都随 GET /api/point-budgets 下发，
// 服务端是唯一真值 —— 客户端不做重算，只负责渲染、收集一行输入、写回。
// 与额度池的关系：点数模式成员的个人「每日配额」不再生效（服务端给这类输入框打
// data-points-mode="1"），本文件负责把它们禁用并挂「点数模式」徽标；池级上限是护栏，仍可编辑。
// 所有 DOM 访问都判空：视图与端点是并行的另一条改动，任一未就绪时本页要安静降级
// （表格里显示「接口未就绪」），绝不抛异常炸掉整个设置页。
let PB={unitTokens:10000,defaultPeriod:'month',allowSelfSelect:false,users:[],profiles:[],profileLimitUserKey:'',loaded:false,error:''};
const PB_POINT_MAX=10000000;
const PB_PERIODS=[['day','按日'],['week','按周'],['month','按月']];
const PB_COLS=13;
function pbPeriodLabel(p){
  const m=PB_PERIODS.find(x=>x[0]===p);
  return m?m[1]:(p||'—');
}
function pbNum(v){const n=Number(v);return Number.isFinite(n)?Math.round(n):0}
function pbPoints(v){return pbNum(v).toLocaleString('zh-CN')}
function pbUnitTokens(){return Number(PB.unitTokens)||10000}
function pbUser(key){return (PB.users||[]).find(u=>u.key===key)||null}
function pbSetStatus(text,isErr){
  const el=document.getElementById('pbStatus');
  if(!el)return;
  el.textContent=text||'';
  el.style.color=isErr?'var(--red)':'var(--dim)';
  el.style.fontSize='12px';
}
function pbRow(key){
  const rows=document.querySelectorAll('#pbTableBody tr[data-pbrow]');
  for(let i=0;i<rows.length;i++){if(rows[i].dataset.pbrow===key)return rows[i]}
  return null;
}
function pbField(row,name){return row?row.querySelector('[data-pb-f="'+name+'"]'):null}
function pbPrefCell(u,protocol){
  const pref=(u.preferred||{})[protocol];
  const sfx=typeof pref==='string'?pref:((pref&&pref.suffix)||'');
  if(!sfx)return '<span style="color:var(--dim)">自动</span>';
  const meta=(u.profiles||[]).find(p=>p.suffix===sfx);
  const label=(pref&&typeof pref==='object'&&pref.name)||(meta&&meta.name)||sfx;
  return h(label);
}
// 表头由 pages.mjs 渲染（12 列）；万一模板只给了空表就补一份，保证列数与行数对得上。
function pbEnsureHead(){
  const body=document.getElementById('pbTableBody');
  if(!body||!body.closest)return null;
  const table=body.closest('table');
  if(!table)return null;
  const head=table.querySelector('thead');
  if(head&&head.querySelector('th'))return table;
  const cols=['<input type="checkbox" id="pbSelectAll" title="全选/取消" style="width:auto">',
    '成员','虚拟 Key','启用','预算点数','用户系数','周期','本期已用','剩余','近 30 天用量','建议预算','首选方案','操作'];
  const html='<thead><tr>'+cols.map(c=>'<th>'+c+'</th>').join('')+'</tr></thead>';
  if(head)head.outerHTML=html;else table.insertAdjacentHTML('afterbegin',html);
  return table;
}
function pbToggleAll(on){
  document.querySelectorAll('#pbTableBody [data-pb-check]').forEach(c=>{c.checked=!!on});
  pbSyncBulkBar();
}
function pbSyncBulkBar(){
  let n=0;
  document.querySelectorAll('#pbTableBody [data-pb-check]').forEach(c=>{if(c.checked)n++});
  const all=document.getElementById('pbSelectAll');
  if(all){
    const total=document.querySelectorAll('#pbTableBody [data-pb-check]').length;
    all.checked=n>0&&n===total;
    all.indeterminate=n>0&&n<total;
  }
  const bar=document.getElementById('pbBulkBar');
  if(bar)bar.style.opacity=n?'1':'.55';
  return n;
}
function pbPending(row){
  const msg=row?row.querySelector('[data-pb-msg]'):null;
  if(!msg)return;
  const en=pbField(row,'enabled');
  const pts=pbNum(pbField(row,'budgetPoints').value);
  if(en&&en.checked&&pts===0)msg.innerHTML='<span style="color:var(--red);font-size:11px">该成员所有请求将被拒绝</span>';
  else msg.innerHTML='<span style="color:var(--dim);font-size:11px">未保存</span>';
}
function pbRowHtml(u){
  const key=u.key||'';
  const b=u.budget||{},usage=u.usage||{};
  const enabled=!!b.enabled;
  const points=pbNum(b.budgetPoints);
  const period=b.period||PB.defaultPeriod;
  const used=pbNum(usage.usedPoints);
  const remaining=u.remainingPoints!=null?pbNum(u.remainingPoints):Math.max(0,points-used);
  // 判定口径以服务端 allowed/exhausted 为准：展示点数是四舍五入的，
  // 999,999/1,000,000 会显示成 100/100，但请求其实还放行。
  const pct=enabled
    ? Math.max(0,Math.min(100,u.pct!=null?pbNum(u.pct):(points>0?Math.round(used/points*100):0)))
    : 0;
  const exhausted=enabled&&(u.exhausted===true||u.allowed===false||(u.exhausted==null&&used>=points));
  const zero=enabled&&points===0;
  const range=(u.periodStart||'')+(u.periodEnd?' ~ '+u.periodEnd:'');
  const flags=[]
    .concat(u.disabled?['<span class="pill" style="font-size:10px;color:var(--dim)">已禁用</span>']:[])
    .concat(u.superUser?['<span class="pill" style="font-size:10px;color:var(--accent)">超级</span>']:[]);
  const periods=PB_PERIODS.map(p=>'<option value="'+p[0]+'"'+(p[0]===period?' selected':'')+'>'+p[1]+'</option>').join('');
  return '<tr data-pbrow="'+h(key)+'">'
    +'<td><input type="checkbox" data-pb-check="1" style="width:auto" onchange="pbSyncBulkBar()"></td>'
    +'<td><div style="font-weight:600">'+h(u.username||'未命名')+'</div>'
    +   (flags.length?'<div style="margin-top:2px">'+flags.join(' ')+'</div>':'')
    +   (b.note?'<div style="font-size:11px;color:var(--dim)">'+h(b.note)+'</div>':'')
    +'</td>'
    +'<td><code style="font-size:11px;color:var(--dim)">'+h(key)+'</code></td>'
    +'<td><input type="checkbox" data-pb-f="enabled"'+(enabled?' checked':'')+' style="width:auto" onchange="pbPending(this.closest(\'tr\'))"></td>'
    +'<td><input type="number" data-pb-f="budgetPoints" min="0" max="'+PB_POINT_MAX+'" step="1" value="'+points+'"'
    +   ' style="width:92px" oninput="pbPending(this.closest(\'tr\'))"></td>'
    +'<td><input type="number" data-pb-f="billingFactor" min="0.1" max="10" step="0.05" value="'+(b.billingFactor==null?1:b.billingFactor)+'"'
    +   ' style="width:72px" title="用户计费系数：只影响点数，0.1~10，默认 1.00；与方案系数相乘，封顶 100" oninput="pbPending(this.closest(\'tr\'))"></td>'
    +'<td><select data-pb-f="period" style="width:78px">'+periods+'</select>'
    +   (range?'<div style="font-size:10px;color:var(--dim);white-space:nowrap" title="本期起止（北京时间）">'+h(range)+'</div>':'')
    +'</td>'
    +'<td class="n" title="本期已用">'+pbPoints(used)+' 点'
    +   '<div style="height:4px;background:var(--border);border-radius:2px;overflow:hidden;margin-top:3px;width:88px;margin-left:auto">'
    +     '<div style="height:100%;width:'+pct+'%;background:'+(exhausted||zero?'var(--red)':'var(--accent)')+'"></div>'
    +   '</div>'
    +   (zero?'<div style="color:var(--red);font-size:11px">所有请求将被拒绝</div>':'')
    +'</td>'
    +'<td class="n" title="本期剩余"'+(exhausted?' style="color:var(--red)"':'')+'>'+pbPoints(remaining)+' 点'
    +   (exhausted&&!zero?'<div style="font-size:11px">本期已用完</div>':'')
    +   (usage.tempPoints>0?'<div style="font-size:10px;color:var(--accent)">临时 +'+pbPoints(usage.tempPoints)+' 点'+(usage.tempExpiresAt?'（至 '+h(usage.tempExpiresAt)+'）':'')+'</div>':'')
    +   (usage.resetAt?'<div style="font-size:10px;color:var(--dim)">本期已重置</div>':'')+'</td>'
    +'<td class="n" style="white-space:nowrap">'+pbPoints(usage.last30dPoints)+' 点/30天'
    +   '<div style="font-size:10px;color:var(--dim)">'+pbPoints(usage.requests)+' 次</div></td>'
    +'<td class="n" style="white-space:nowrap">'+pbPoints(usage.suggestedMonthlyPoints)+' 点/月'
    +   ' <button type="button" class="btn btn-outline btn-sm" style="font-size:10px;padding:0 6px"'
    +     ' onclick="pbAdoptSuggested(\''+h(key)+'\')">采用</button></td>'
    +'<td style="font-size:11px;line-height:1.5">'
    +   '<div title="Anthropic 协议首选方案">Claude：'+pbPrefCell(u,'anthropic')+'</div>'
    +   '<div title="Responses 协议首选方案">Codex：'+pbPrefCell(u,'responses')+'</div>'
    +'</td>'
    +'<td style="white-space:nowrap">'
    +   '<button type="button" class="btn btn-primary btn-sm" onclick="savePointBudget(\''+h(key)+'\')">保存</button>'
    +   '<div style="margin-top:4px;display:flex;gap:4px">'
    +     '<button type="button" class="btn btn-outline btn-sm" onclick="pbGrantPoints(\''+h(key)+'\')">临时点数</button>'
    +     '<button type="button" class="btn btn-outline btn-sm" onclick="pbResetUsed(\''+h(key)+'\')">重置已用</button>'
    +   '</div>'
    +   '<span data-pb-msg style="margin-left:6px"></span>'
    +'</td>'
    +'</tr>';
}
function pbRenderTable(){
  const body=document.getElementById('pbTableBody');
  if(!body)return;
  pbEnsureHead();
  if(PB.error){
    body.innerHTML='<tr><td colspan="'+PB_COLS+'" class="note" style="padding:14px">'+h(PB.error)+'</td></tr>';
    pbSetStatus(PB.error,true);
    return;
  }
  if(!PB.users.length){
    body.innerHTML='<tr><td colspan="'+PB_COLS+'" class="note" style="padding:14px">还没有成员。先在「用户管理」里添加成员。</td></tr>';
    pbSyncBulkBar();
    pbRenderSummary();
    return;
  }
  body.innerHTML=PB.users.map(pbRowHtml).join('');
  pbSyncBulkBar();
  pbRenderSummary();
}
function pbRenderSummary(){
  let on=0,total=0,usedTotal=0;
  PB.users.forEach(u=>{
    const b=u.budget||{};
    if(b.enabled){on++;total+=pbNum(b.budgetPoints);usedTotal+=pbNum((u.usage||{}).usedPoints)}
  });
  pbSetStatus('成员 '+PB.users.length+' 人 · 已开启 '+on+' 人 · 预算合计 '+pbPoints(total)+' 点 · 本期已用 '+pbPoints(usedTotal)+' 点'
    +' · 1 点 = '+pbPoints(pbUnitTokens())+' 计权 token');
}
function pbRenderGlobals(){
  const sw=document.getElementById('pbGlobalSwitch');
  if(sw&&sw.type==='checkbox')sw.checked=!!PB.allowSelfSelect;
  const cr=document.getElementById('pbCacheReadFactor');
  if(cr)cr.value=Number.isFinite(PB.cacheReadFactor)?PB.cacheReadFactor:0.1;
  const cw=document.getElementById('pbCacheWriteFactor');
  if(cw)cw.value=Number.isFinite(PB.cacheWriteFactor)?PB.cacheWriteFactor:0.01;
}
function pbPeriodOpts(v){
  return '<option value="day"'+(v==='day'?' selected':'')+'>按日</option>'
    +'<option value="week"'+(v==='week'?' selected':'')+'>按周</option>'
    +'<option value="month"'+(!v||v==='month'?' selected':'')+'>按月</option>';
}
function pbLimitCheckbox(attr,checked,label){
  return '<label class="checkline" style="margin:0"><input class="cbx" type="checkbox" '+attr+' '+(checked?'checked':'')+'><span>'+label+'</span></label>';
}
function pbProfileLimitTotalRows(){
  const list=Array.isArray(PB.profiles)?PB.profiles:[];
  if(!list.length)return '<tr><td colspan="6" class="note">暂无方案</td></tr>';
  return list.map(p=>{
    const t=(p.total||{});
    const name=h(p.name);
    return '<tr data-pb-profile="'+name+'">'
      +'<td><b>'+name+'</b><div style="font-size:11px;color:var(--dim)">'+(p.suffix?'/'+h(p.suffix):'')+(p.pointsEligible===false?' · 未开放点数':'')+'</div></td>'
      +'<td>'+(p.protocol==='responses'?'OpenAI':'Anthropic')+'</td>'
      +'<td>'+pbLimitCheckbox('data-pb-total-enabled',!!t.enabled,'启用')+'</td>'
      +'<td><input type="number" data-pb-total-points value="'+(t.points||0)+'" min="0" max="10000000" step="1" style="width:110px;height:32px;box-sizing:border-box"></td>'
      +'<td><select data-pb-total-period style="width:110px;height:32px;box-sizing:border-box">'+pbPeriodOpts(t.period)+'</select></td>'
      +'<td><input type="date" data-pb-total-starts value="'+h(t.startsAt||'')+'" style="width:150px;height:32px;box-sizing:border-box"></td>'
      +'</tr>';
  }).join('');
}
function pbRenderProfileLimits(){
  const body=document.getElementById('pbProfileLimitBody');
  if(body)body.innerHTML=pbProfileLimitTotalRows();
  const sel=document.getElementById('pbProfileLimitUserSel');
  if(sel){
    const prev=PB.profileLimitUserKey||sel.value||'';
    sel.innerHTML=(PB.users||[]).map(u=>'<option value="'+h(u.key)+'">'+h(u.username||u.key)+' · '+h(u.key)+'</option>').join('');
    if(prev&&Array.from(sel.options).some(o=>o.value===prev))sel.value=prev;
    PB.profileLimitUserKey=sel.value||'';
  }
  pbRenderProfileLimitUserRows();
}
function pbCurrentProfileUserKey(){
  const sel=document.getElementById('pbProfileLimitUserSel');
  return (sel&&sel.value)||PB.profileLimitUserKey||'';
}
function pbCaptureProfileUserLimits(key){
  if(!key)return;
  const list=Array.isArray(PB.profiles)?PB.profiles:[];
  document.querySelectorAll('#pbProfileUserLimitBody tr[data-pb-user-profile]').forEach(tr=>{
    const name=tr.getAttribute('data-pb-user-profile');
    const p=list.find(x=>x.name===name);
    if(!p)return;
    if(!p.users)p.users={};
    const enabled=!!(tr.querySelector('[data-pb-user-enabled]')||{}).checked;
    if(!enabled){delete p.users[key];return}
    p.users[key]={
      enabled:true,
      points:pbNum((tr.querySelector('[data-pb-user-points]')||{}).value),
      period:(tr.querySelector('[data-pb-user-period]')||{}).value||'month',
      startsAt:(tr.querySelector('[data-pb-user-starts]')||{}).value||'',
    };
  });
}
function pbRenderProfileLimitUserRows(){
  const key=pbCurrentProfileUserKey();
  const body=document.getElementById('pbProfileUserLimitBody');
  if(!body)return;
  if(!key){body.innerHTML='<tr><td colspan="6" class="note">先选择成员</td></tr>';return}
  const list=Array.isArray(PB.profiles)?PB.profiles:[];
  body.innerHTML=list.map(p=>{
    const row=(p.users||{})[key]||{};
    const name=h(p.name);
    return '<tr data-pb-user-profile="'+name+'">'
      +'<td><b>'+name+'</b><div style="font-size:11px;color:var(--dim)">'+(p.suffix?'/'+h(p.suffix):'')+'</div></td>'
      +'<td>'+(p.protocol==='responses'?'OpenAI':'Anthropic')+'</td>'
      +'<td>'+pbLimitCheckbox('data-pb-user-enabled',!!row.enabled,'启用')+'</td>'
      +'<td><input type="number" data-pb-user-points value="'+(row.points||0)+'" min="0" max="10000000" step="1" style="width:110px;height:32px;box-sizing:border-box"></td>'
      +'<td><select data-pb-user-period style="width:110px;height:32px;box-sizing:border-box">'+pbPeriodOpts(row.period)+'</select></td>'
      +'<td><input type="date" data-pb-user-starts value="'+h(row.startsAt||'')+'" style="width:150px;height:32px;box-sizing:border-box"></td>'
      +'</tr>';
  }).join('');
}
function pbOnProfileLimitUserChange(){
  pbCaptureProfileUserLimits(PB.profileLimitUserKey);
  PB.profileLimitUserKey=pbCurrentProfileUserKey();
  pbRenderProfileLimitUserRows();
}
function pbFillAllProfileTotals(){
  const points=(document.getElementById('pbTotalBulkPoints')||{}).value;
  const period=(document.getElementById('pbTotalBulkPeriod')||{}).value||'month';
  const starts=(document.getElementById('pbTotalBulkStarts')||{}).value||'';
  const enabled=!!(document.getElementById('pbTotalBulkEnable')||{}).checked;
  document.querySelectorAll('#pbProfileLimitBody tr[data-pb-profile]').forEach(tr=>{
    const en=tr.querySelector('[data-pb-total-enabled]');if(en)en.checked=enabled;
    const pts=tr.querySelector('[data-pb-total-points]');if(pts)pts.value=points;
    const per=tr.querySelector('[data-pb-total-period]');if(per)per.value=period;
    const st=tr.querySelector('[data-pb-total-starts]');if(st)st.value=starts;
  });
}
function pbFillAllProfileUserLimits(){
  const points=(document.getElementById('pbUserBulkPoints')||{}).value;
  const period=(document.getElementById('pbUserBulkPeriod')||{}).value||'month';
  const starts=(document.getElementById('pbUserBulkStarts')||{}).value||'';
  const enabled=!!(document.getElementById('pbUserBulkEnable')||{}).checked;
  document.querySelectorAll('#pbProfileUserLimitBody tr[data-pb-user-profile]').forEach(tr=>{
    const en=tr.querySelector('[data-pb-user-enabled]');if(en)en.checked=enabled;
    const pts=tr.querySelector('[data-pb-user-points]');if(pts)pts.value=points;
    const per=tr.querySelector('[data-pb-user-period]');if(per)per.value=period;
    const st=tr.querySelector('[data-pb-user-starts]');if(st)st.value=starts;
  });
}
async function saveProfilePointLimits(){
  pbCaptureProfileUserLimits(pbCurrentProfileUserKey());
  const profiles={};
  document.querySelectorAll('#pbProfileLimitBody tr[data-pb-profile]').forEach(tr=>{
    const name=tr.getAttribute('data-pb-profile');
    const old=(PB.profiles||[]).find(p=>p.name===name)||{};
    const item={total:{
      enabled:!!(tr.querySelector('[data-pb-total-enabled]')||{}).checked,
      points:pbNum((tr.querySelector('[data-pb-total-points]')||{}).value),
      period:(tr.querySelector('[data-pb-total-period]')||{}).value||'month',
      startsAt:(tr.querySelector('[data-pb-total-starts]')||{}).value||'',
    },users:Object.assign({},old.users||{})};
    profiles[name]=item;
  });
  if(!confirm('保存所有方案的方案点数上限？\n保存后会和方案设置页同步；留空起始日表示从今天起算。'))return;
  const status=document.getElementById('pbProfileLimitStatus');
  if(status)status.textContent='保存中…';
  const res=await pbPostJson('/api/profile-point-limits/save',{profiles:profiles});
  if(!res.ok){if(status)status.textContent='保存失败：'+res.error;alert('保存失败: '+res.error);return}
  if(Array.isArray(res.data&&res.data.profiles))PB.profiles=res.data.profiles;
  else await loadPointBudgets();
  await refreshSettingsState();
  const cur=(SETTINGS.profiles||[]).find(p=>p.name===editingProfileName);
  if(cur&&typeof renderProfilePointLimitRows==='function')renderProfilePointLimitRows(cur.suffix||'');
  pbRenderProfileLimits();
  if(status)status.textContent='已保存，方案设置页已同步';
  toast('方案点数上限已保存');
}
function openPointBudgetView(){
  const form=document.getElementById('settingsForm');
  const view=document.getElementById('pointBudgetView');
  if(!view){alert('点数预算视图尚未就绪（页面模板未更新）');return}
  hideAllSecondaryViews();
  if(form)form.hidden=true;
  view.hidden=false;view.setAttribute('aria-hidden','false');
  const nav=document.getElementById('pointBudgetNav');
  if(nav)nav.classList.add('active');
  pbRenderGlobals();
  if(PB.loaded&&!PB.error){pbRenderTable();pbRenderProfileLimits();}else loadPointBudgets();
}
async function loadPointBudgets(){
  const body=document.getElementById('pbTableBody');
  if(body)body.innerHTML='<tr><td colspan="'+PB_COLS+'" class="note" style="padding:14px">正在加载…</td></tr>';
  pbSetStatus('正在加载点数预算…');
  let r,data;
  try{
    r=await fetch('/api/point-budgets',{headers:{'x-requested-with':'fetch'},credentials:'same-origin'});
    data=await r.json().catch(()=>({}));
  }catch(err){
    PB.users=[];PB.loaded=false;PB.error='读取点数预算失败：'+err.message;
    pbRenderTable();return false;
  }
  if(!r.ok||!data||data.error){
    PB.users=[];PB.loaded=false;
    PB.error='点数预算接口未就绪'+(data&&data.error?'（'+data.error+'）':'（HTTP '+r.status+'）')+' —— 服务端上线后重新打开本页即可。';
    pbRenderTable();return false;
  }
  PB.unitTokens=Number(data.unitTokens)||PB.unitTokens;
  PB.defaultPeriod=data.defaultPeriod||PB.defaultPeriod;
  PB.allowSelfSelect=!!data.allowSelfSelect;
  PB.cacheReadFactor=Number(data.cacheReadFactor);
  PB.cacheWriteFactor=Number(data.cacheWriteFactor);
  PB.users=Array.isArray(data.users)?data.users:[];
  PB.profiles=Array.isArray(data.profiles)?data.profiles:[];
  PB.loaded=true;PB.error='';
  pbRenderGlobals();
  pbRenderTable();
  pbRenderProfileLimits();
  return true;
}
// 单行写回的唯一出口：savePointBudget（带确认）与 saveAllPointBudgets（批量）共用。
async function pbPostOne(key,enabled,points,period,extra){
  const body={key:key,enabled:enabled,budgetPoints:points,period:period,_csrf:getCsrf()};
  if(extra)Object.assign(body,extra);
  let r,data;
  try{
    r=await fetch('/api/point-budget/save',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),
      body:JSON.stringify(body)});
    data=await r.json().catch(()=>({}));
  }catch(err){return {ok:false,error:err.message}}
  if(!r.ok||(data&&data.error))return {ok:false,error:(data&&data.error)||('HTTP '+r.status)};
  return {ok:true};
}
async function savePointBudget(key){
  const u=pbUser(key),row=pbRow(key);
  if(!u||!row){alert('这一行已经失效，请重新打开本页');return}
  const en=pbField(row,'enabled');
  const enabled=!!(en&&en.checked);
  const points=pbNum(pbField(row,'budgetPoints').value);
  const ps=pbField(row,'period');
  const period=(ps&&ps.value)||PB.defaultPeriod;
  const used=pbNum((u.usage||{}).usedPoints);
  const factor=pbNum(pbField(row,'billingFactor').value);
  if(enabled&&points>PB_POINT_MAX){alert('预算点数不能超过 '+pbPoints(PB_POINT_MAX));return}
  if(!(factor>=0.1&&factor<=10)){alert('用户计费系数必须在 0.1 ~ 10 之间');return}
  const tip=['成员：'+(u.username||key),
    '预算：'+(enabled?pbPoints(points)+' 点 / '+pbPeriodLabel(period):'不启用（不限点数）'),
    '用户计费系数：×'+factor];
  if(enabled)tip.push('本期已用 '+pbPoints(used)+' 点，设置 '+pbPoints(points)+' 点会立即生效。');
  if(enabled&&points===0)tip.push('注意：预算为 0，该成员所有请求将被拒绝。');
  tip.push('','是否保存？');
  if(!confirm(tip.join('\n')))return;
  const msg=row.querySelector('[data-pb-msg]');
  if(msg)msg.innerHTML='<span style="color:var(--dim);font-size:11px">保存中…</span>';
  const res=await pbPostOne(key,enabled,points,period,
    {startsAt:(u.budget&&u.budget.startsAt)||null,note:(u.budget&&u.budget.note)||'',billingFactor:factor});
  if(!res.ok){
    if(msg)msg.innerHTML='<span style="color:var(--red);font-size:11px">保存失败</span>';
    alert('保存失败: '+res.error);
    pbSetStatus('保存失败：'+res.error,true);
    return;
  }
  await refreshSettingsState();
  await loadPointBudgets();                     // 本期已用/剩余是服务端算的，重拉一次保证一致
  const ok='「'+(u.username||key)+'」的点数预算已保存';
  pbSetStatus(ok);
  toast(ok);
}
// 临时点数：只在本期预算上叠加，不修改基础预算；到期后自然失效。
async function pbGrantPoints(key){
  const u=pbUser(key);if(!u)return;
  const points=prompt('给「'+(u.username||key)+'」增加多少临时点数？\n必须是正整数；到期后自动失效。','20');
  if(points==null)return;
  const n=pbNum(points);
  if(!(n>0)||!Number.isInteger(n)){alert('临时点数必须是正整数');return}
  const d=new Date(Date.now()+8*3600000+7*86400000).toISOString().slice(0,10);
  const expiresAt=prompt('有效期至（YYYY-MM-DD，含当天）',d);
  if(expiresAt==null)return;
  const note=prompt('备注（可选）','')||'';
  const res=await pbPostJson('/api/point-budget/grant',{key:key,points:n,expiresAt:expiresAt,note:note});
  if(!res.ok){alert('增加失败: '+res.error);return}
  await loadPointBudgets();
  pbSetStatus('已给「'+(u.username||key)+'」增加 '+n+' 点临时点数，有效期至 '+expiresAt);
  toast('临时点数已增加');
}
async function pbResetUsed(key){
  const u=pbUser(key);if(!u)return;
  if(!confirm('确认重置「'+(u.username||key)+'」本期已用点数？\n历史请求不会删除，只是从当前累计量重新起算。'))return;
  const res=await pbPostJson('/api/point-budget/reset',{key:key});
  if(!res.ok){alert('重置失败: '+res.error);return}
  await loadPointBudgets();
  pbSetStatus('已重置「'+(u.username||key)+'」本期已用点数');
  toast('本期已用已重置');
}
async function pbPostJson(url,body){
  body=Object.assign({_csrf:getCsrf()},body||{});
  let r,data;
  try{
    r=await fetch(url,{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify(body)});
    data=await r.json().catch(()=>({}));
  }catch(err){return {ok:false,error:err.message}}
  if(!r.ok||(data&&data.error))return {ok:false,error:(data&&data.error)||('HTTP '+r.status)};
  return {ok:true,data:data};
}
function pbDirtyRows(){
  const out=[];
  document.querySelectorAll('#pbTableBody tr[data-pbrow]').forEach(row=>{
    const key=row.dataset.pbrow,u=pbUser(key);
    if(!u)return;
    const en=pbField(row,'enabled');
    const enabled=!!(en&&en.checked);
    const points=pbNum(pbField(row,'budgetPoints')?pbField(row,'budgetPoints').value:0);
    const ps=pbField(row,'period');
    const period=(ps&&ps.value)||PB.defaultPeriod;
    const factor=pbNum(pbField(row,'billingFactor')?pbField(row,'billingFactor').value:1);
    const b=u.budget||{};
    const oldFactor=pbNum(b.billingFactor==null?1:b.billingFactor);
    if(!!b.enabled!==enabled||pbNum(b.budgetPoints)!==points||(b.period||PB.defaultPeriod)!==period||oldFactor!==factor){
      out.push({key:key,enabled:enabled,points:points,period:period,factor:factor,u:u,row:row});
    }
  });
  return out;
}
// 「保存全部修改」：只提交与当前服务端状态不同的行，逐行走同一个写接口。
async function saveAllPointBudgets(){
  const dirty=pbDirtyRows();
  if(!dirty.length){pbSetStatus('没有需要保存的修改。');toast('没有需要保存的修改');return}
  const zero=dirty.filter(d=>d.enabled&&d.points===0).length;
  if(!confirm('将保存 '+dirty.length+' 位成员的修改'+(zero?'（其中 '+zero+' 位预算为 0，会被拒绝所有请求）':'')+'，立即生效。继续？'))return;
  pbSetStatus('正在保存 '+dirty.length+' 处修改…');
  let ok=0,fail=0,lastErr='';
  for(const d of dirty){
    const res=await pbPostOne(d.key,d.enabled,d.points,d.period,
      {startsAt:(d.u.budget&&d.u.budget.startsAt)||null,note:(d.u.budget&&d.u.budget.note)||'',billingFactor:d.factor});
    if(res.ok)ok++;else{fail++;lastErr=res.error||''}
  }
  await refreshSettingsState();
  await loadPointBudgets();
  if(fail){
    const msg='已保存 '+ok+' 位，失败 '+fail+' 位：'+lastErr;
    pbSetStatus(msg,true);
    alert(msg);
  }else{
    const msg='已保存 '+ok+' 位成员的点数预算';
    pbSetStatus(msg);
    toast(msg);
  }
}
function pbBulkKeys(){
  const keys=[];
  document.querySelectorAll('#pbTableBody [data-pb-check]').forEach(c=>{
    if(!c.checked)return;
    const row=c.closest?c.closest('tr'):null;
    if(row&&row.dataset&&row.dataset.pbrow)keys.push(row.dataset.pbrow);
  });
  return keys;
}
async function savePointBudgetBulk(){
  const keys=pbBulkKeys();
  if(!keys.length){alert('请先勾选要批量设置的成员');return}
  const en=document.getElementById('pbBulkEnabled');
  const pi=document.getElementById('pbBulkBudget');
  const ps=document.getElementById('pbBulkPeriod');
  const enabled=en?!!en.checked:false;
  const raw=pi?String(pi.value).trim():'';
  if(enabled&&raw===''){alert('请填写批量预算点数');return}
  const points=pbNum(raw);
  const period=(ps&&ps.value)||PB.defaultPeriod;
  if(enabled&&points>PB_POINT_MAX){alert('预算点数不能超过 '+pbPoints(PB_POINT_MAX));return}
  if(!confirm('将对 '+keys.length+' 位成员'+(enabled?'设置 '+pbPoints(points)+' 点 / '+pbPeriodLabel(period)+'，立即生效。':'关闭点数预算（不限点数）。')+'\n\n是否继续？'))return;
  let r,data;
  try{
    r=await fetch('/api/point-budget/bulk',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),
      body:JSON.stringify({keys:keys,enabled:enabled,budgetPoints:points,period:period,_csrf:getCsrf()})});
    data=await r.json().catch(()=>({}));
  }catch(err){
    pbSetStatus('批量保存失败：'+err.message,true);
    alert('批量保存失败: '+err.message);
    return;
  }
  if(!r.ok){
    const why=(data&&data.error)||('HTTP '+r.status);
    pbSetStatus('批量保存失败：'+why,true);
    alert('批量保存失败: '+why);
    return;
  }
  await refreshSettingsState();
  await loadPointBudgets();
  const msg='已批量更新 '+keys.length+' 位成员';
  pbSetStatus(msg);
  toast(msg);
}
// 全局开关：成员能否在「我的用量」自己切换首选方案。优先专属端点，未上线时退回统一保存入口。
async function savePointBudgetSettings(){
  const sw=document.getElementById('pbGlobalSwitch');
  const on=!!(sw&&sw.type==='checkbox'&&sw.checked);
  const crEl=document.getElementById('pbCacheReadFactor'),cwEl=document.getElementById('pbCacheWriteFactor');
  const read=crEl&&crEl.value!==''?Number(crEl.value):(Number.isFinite(PB.cacheReadFactor)?PB.cacheReadFactor:0.1);
  const write=cwEl&&cwEl.value!==''?Number(cwEl.value):(Number.isFinite(PB.cacheWriteFactor)?PB.cacheWriteFactor:0.01);
  if(!Number.isFinite(read)||read<0||read>1||!Number.isFinite(write)||write<0||write>1){
    pbSetStatus('缓存系数必须在 0~1 之间',true);return;
  }
  let ok=false,why='';
  try{
    const r=await fetch('/api/point-budget/settings',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),
      body:JSON.stringify({allowSelfSelect:on,cacheReadFactor:read,cacheWriteFactor:write,_csrf:getCsrf()})});
    const data=await r.json().catch(()=>({}));
    ok=r.ok&&!(data&&data.error);
    why=(data&&data.error)||('HTTP '+r.status);
  }catch(err){ok=false;why=err.message}
  if(!ok){
    try{
      const body=new URLSearchParams();
      body.set('pointSettings.allowSelfSelect',on?'on':'');
      const r2=await fetch('/api/settings-save',{method:'POST',
        headers:csrfHeaders({'Content-Type':'application/x-www-form-urlencoded'}),
        body:body.toString(),redirect:'manual'});
      ok=r2.ok||r2.type==='opaqueredirect';
      if(!ok)why='HTTP '+r2.status;
    }catch(e2){ok=false;why=e2.message}
  }
  if(!ok){
    const msg='保存失败：全局开关接口未就绪（'+why+'）';
    pbSetStatus(msg,true);
    alert(msg);
    if(sw&&sw.type==='checkbox')sw.checked=!on;
    return;
  }
  PB.allowSelfSelect=on;
  PB.cacheReadFactor=read;
  PB.cacheWriteFactor=write;
  const msg='已保存全局设置：'+(on?'允许成员自选首选方案':'禁止成员自选首选方案')+'；缓存读 ×'+read+'、缓存写 ×'+write;
  pbSetStatus(msg);
  toast(msg);
}
// 点数模式下个人「每日配额」不生效：禁用并挂徽标（点击进点数预算页）。池级上限不受影响。
function enhancePointsModeInputs(root){
  const scope=(root&&root.querySelectorAll)?root:document;
  scope.querySelectorAll('[data-points-mode="1"]').forEach(el=>{
    const isField=/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
    const fields=isField?[el]:Array.prototype.slice.call(el.querySelectorAll('input,select,textarea'));
    fields.forEach(inp=>{
      inp.disabled=true;
      inp.title='点数模式已开启：该成员的额度按「点数预算」计算，这里的每日配额不再生效';
      inp.style.opacity='.45';
      inp.style.textDecoration='line-through';
    });
    if(el.dataset.pbBadge==='1')return;
    el.dataset.pbBadge='1';
    const badge=document.createElement('span');
    badge.textContent='点数模式';
    badge.title='该成员使用点数预算，点击查看/调整';
    badge.style.cssText='font-size:10px;background:var(--accent-soft);color:var(--accent);padding:1px 6px;border-radius:4px;margin-left:4px;cursor:pointer;white-space:nowrap';
    badge.onclick=function(e){e.preventDefault();openPointBudgetView()};
    if(el.parentNode)el.parentNode.insertBefore(badge,el.nextSibling);
  });
}
function pbAdoptSuggested(key){
  const u=pbUser(key),row=pbRow(key);
  if(!u||!row)return;
  const sug=pbNum((u.usage||{}).suggestedMonthlyPoints);
  if(!sug){alert('近 30 天没有足够用量，暂时给不出建议');return}
  if(!confirm('建议月预算 = 近 30 天总用量的 80%（'+pbPoints(sug)+' 点），将把周期切换为「按月」并填入该值（保存后才生效）。继续？'))return;
  const pi=pbField(row,'budgetPoints');
  const ps=pbField(row,'period');
  if(pi)pi.value=sug;
  if(ps)ps.value='month';
  pbPending(row);
}
function pbBindControls(){
  const sw=document.getElementById('pbGlobalSwitch');
  if(sw)sw.onchange=savePointBudgetSettings;
  const all=document.getElementById('pbSelectAll');
  if(all)all.onchange=function(){pbToggleAll(this.checked)};
  pbSyncBulkBar();
}
pbBindControls();
enhancePointsModeInputs(document);
// ─── 操作日志（audit_log）───
let auditRows=[],auditOffset=0,auditCategory='',auditLoaded=false,auditTotal=0;
const AUDIT_PAGE=100;
function openAuditLogView(){
  const form=document.getElementById('settingsForm');
  hideAllSecondaryViews();
  form.hidden=true;
  const view=document.getElementById('auditLogView');
  view.hidden=false;view.setAttribute('aria-hidden','false');
  document.getElementById('auditLogNav').classList.add('active');
  if(!auditLoaded)loadAuditLog(true);
}
function auditActorBadge(a){
  if(a==='admin')return '<span style="color:var(--accent);font-weight:600">管理员</span>';
  if(a==='system')return '<span style="color:var(--blue);font-weight:600">系统</span>';
  if(a==='user')return '<span style="color:var(--green);font-weight:600">成员</span>';
  return '<span style="color:var(--orange);font-weight:600">'+h(a||'?')+'</span>';
}
// Coloured type tag next to the action code — makes check-in / request entries
// visually distinct even inside the "全部记录" view.
function auditCatTag(c){
  if(c==='checkin')return ' <span style="font-size:10px;background:var(--accent-soft);color:var(--green);padding:1px 6px;border-radius:4px;white-space:nowrap">签到</span>';
  if(c==='request')return ' <span style="font-size:10px;background:rgba(74,111,165,.14);color:#456b8a;padding:1px 6px;border-radius:4px;white-space:nowrap">申请</span>';
  return '';
}
function auditTime(iso){
  // 存储是 UTC ISO;展示一律北京时间(+8h 后取 UTC 字段,不依赖浏览器时区)。
  const d=new Date(new Date(iso).getTime()+8*3600000);function p(n){return String(n).padStart(2,'0')}
  return d.getUTCFullYear()+'-'+p(d.getUTCMonth()+1)+'-'+p(d.getUTCDate())+' '+p(d.getUTCHours())+':'+p(d.getUTCMinutes())+':'+p(d.getUTCSeconds());
}
async function loadAuditLog(reset){
  const status=document.getElementById('auditStatus');
  if(reset){auditOffset=0;auditRows=[]}
  status.textContent='加载中...';status.className='inline-status';
  try{
    const qs=['limit='+AUDIT_PAGE,'offset='+auditOffset];
    if(auditCategory)qs.push('category='+auditCategory);
    const r=await fetch('/api/audit-log?'+qs.join('&'));
    if(!r.ok)throw new Error('加载失败');
    const data=await r.json();
    auditRows=auditRows.concat(data.rows||[]);auditTotal=data.total||0;auditLoaded=true;
    renderAuditLog();
    status.textContent='共 '+auditTotal+' 条';status.className='inline-status';
  }catch(e){status.textContent=e.message||'加载失败';status.className='inline-status error'}
}
function loadMoreAudit(){auditOffset+=AUDIT_PAGE;loadAuditLog(false)}
// ─── 加量申请（quota_requests）───
let qrRows=[],qrFilterVal='pending';
function qrSwitchFilter(v){
  qrFilterVal=['pending','handled','rejected'].indexOf(v)>=0?v:'';
  document.querySelectorAll('#qrFilter button').forEach(function(b){b.classList.toggle('on',b.dataset.st===qrFilterVal)});
  loadQuotaRequests(true);
}
function updateQrPendingBadge(pending){
  const b=document.getElementById('qrPendingBadge');
  if(!b)return;
  if(pending>0){b.style.display='';b.textContent=pending}else{b.style.display='none'}
}
async function loadQrPendingBadge(){
  try{
    const r=await fetch('/api/quota-requests?limit=1');
    if(!r.ok)return;
    const j=await r.json();
    updateQrPendingBadge(j.pending||0);
  }catch(e){}
}
loadQrPendingBadge();
async function loadQuotaRequests(reset){
  const status=document.getElementById('qrStatus');
  status.textContent='加载中...';status.className='inline-status';
  try{
    const f=qrFilterVal;
    const r=await fetch('/api/quota-requests?limit=200'+(f?'&status='+f:''));
    if(!r.ok)throw new Error('加载失败');
    const data=await r.json();
    qrRows=data.rows||[];
    renderQuotaRequests(data.pending);
    status.textContent=qrRows.length+' 条'+(data.pending!=null?' · 待处理 '+data.pending+' 条':'');
    status.className='inline-status';
  }catch(e){status.textContent=e.message||'加载失败';status.className='inline-status error'}
}
function openQuotaRequestView(){
  const form=document.getElementById('settingsForm');
  hideAllSecondaryViews();
  form.hidden=true;
  const view=document.getElementById('quotaRequestView');
  view.hidden=false;view.setAttribute('aria-hidden','false');
  document.getElementById('quotaRequestNav').classList.add('active');
  loadQuotaRequests(true);
}
function qrRowBadge(s){
  if(s==='pending')return '<span style="color:var(--orange);font-weight:600">待处理</span>';
  if(s==='handled')return '<span style="color:var(--green);font-weight:600">已加量</span>';
  if(s==='rejected')return '<span style="color:var(--red);font-weight:600">已驳回</span>';
  return h(s||'?');
}
function renderQuotaRequests(pending){
  updateQrPendingBadge(pending);
  const tb=document.getElementById('qrBody');
  if(!qrRows.length){tb.innerHTML='<tr><td colspan="6" style="color:var(--dim);text-align:center;padding:18px">暂无申请</td></tr>';return}
  tb.innerHTML=qrRows.map(function(r){
    const ops=r.status==='pending'
      ?'<button type="button" class="btn btn-primary btn-sm" onclick="openQrGrant('+r.id+')">发放加量</button> <button type="button" class="btn btn-outline btn-sm" onclick="rejectQuotaRequest('+r.id+')">驳回</button>'
      :'<span style="font-size:11px;color:var(--dim)">'+h(r.admin_note||'-')+'</span>';
    return '<tr><td style="font-size:11px;color:var(--dim);white-space:nowrap">'+auditTime(r.created_at)+'</td>'
      +'<td style="font-weight:600">'+h(r.username||'-')+'</td>'
      +'<td style="font-weight:600">'+(r.poolLabel?h(r.poolLabel):'<span style="color:var(--dim)">-</span>')+'</td>'
      +'<td style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+h(r.reason||'')+'">'+h(r.reason||'-')+'</td>'
      +'<td>'+qrRowBadge(r.status)+'</td>'
      +'<td style="white-space:nowrap">'+ops+'</td></tr>';
  }).join('');
}
function openQrGrant(id){
  const r=qrRows.find(function(x){return x.id===id});
  if(!r||r.status!=='pending')return;
  document.getElementById('qrGrantUser').textContent=r.username||'-';
  document.getElementById('qrGrantReason').textContent='申请理由「'+(r.reason||'')+'」'+(r.poolLabel?' · 申请额度池：'+r.poolLabel:'');
  document.getElementById('qrGrantId').value=id;
  const sel=document.getElementById('qrGrantPool');
  sel.innerHTML=(r.pools&&r.pools.length?r.pools:[]).map(function(p){return '<option value="'+h(p.name)+'">'+h(p.label)+'</option>'}).join('');
  if(r.pool)sel.value=r.pool;
  document.getElementById('qrGrantAmount').value='';
  document.getElementById('qrGrantModal').classList.add('open');
}
function closeQrGrant(){document.getElementById('qrGrantModal').classList.remove('open')}
async function submitQrGrant(){
  const btn=document.getElementById('qrGrantSubmit');
  btn.disabled=true;
  try{
    const body={id:Number(document.getElementById('qrGrantId').value),pool:document.getElementById('qrGrantPool').value,amount:Number(document.getElementById('qrGrantAmount').value)};
    const r=await fetch('/api/quota-request/grant',{method:'POST',headers:Object.assign({'Content-Type':'application/json'},csrfHeaders()),body:JSON.stringify(body)});
    const j=await r.json().catch(function(){return{}});
    if(!r.ok)throw new Error(j.error||'发放失败');
    toast('已发放加量并标记该申请为已处理');
    closeQrGrant();
    loadQuotaRequests(true);
  }catch(e){alert(e.message||'发放失败')}
  btn.disabled=false;
}
async function rejectQuotaRequest(id){
  const note=prompt('驳回备注（成员在其页面可见，可留空）：','');
  if(note===null)return;
  try{
    const r=await fetch('/api/quota-request/update',{method:'POST',headers:Object.assign({'Content-Type':'application/json'},csrfHeaders()),body:JSON.stringify({id:id,status:'rejected',note:note})});
    const j=await r.json().catch(function(){return{}});
    if(!r.ok)throw new Error(j.error||'操作失败');
    toast('已驳回该申请');
    loadQuotaRequests(true);
  }catch(e){alert(e.message||'操作失败')}
}
function switchAuditFilter(v){
  auditCategory=['admin','system','auth','checkin','request'].indexOf(v)>=0?v:'';
  document.querySelectorAll('#auditFilter button').forEach(function(b){b.classList.toggle('on',b.dataset.cat===auditCategory)});
  loadAuditLog(true);
}
function renderAuditLog(){
  const tb=document.getElementById('auditBody');
  if(!auditRows.length){tb.innerHTML='<tr><td colspan="6" style="color:var(--dim);text-align:center;padding:18px">暂无记录</td></tr>'}
  else{
    tb.innerHTML=auditRows.map(function(r){
      return '<tr><td style="font-size:11px;color:var(--dim);white-space:nowrap">'+auditTime(r.time)+'</td>'
        +'<td>'+auditActorBadge(r.actor)+'</td>'
        +'<td><code style="font-size:11px;color:var(--accent)">'+h(r.action)+'</code>'+auditCatTag(r.category)+'</td>'
        +'<td style="font-size:11px">'+h(r.target||'-')+'</td>'
        +'<td style="font-size:12px;min-width:260px">'+h(r.detail||'')+'</td>'
        +'<td style="font-size:11px;color:var(--dim)">'+h(r.ip||'-')+'</td></tr>';
    }).join('');
  }
  document.getElementById('auditMoreBtn').hidden=auditRows.length>=auditTotal;
}
// ─── 通知设置（notifier）───
function initNotifierForm(){
  const n=NOTIFIER_CFG||{};
  document.getElementById('notifEnabled').checked=!!n.enabled;
  document.getElementById('notifRecovery').checked=n.notifyRecovery!==false;
  document.getElementById('notifFeishu').value=n.feishuWebhook||'';
  document.getElementById('notifDingtalk').value=n.dingtalkWebhook||'';
  document.getElementById('notifWecom').value=n.wecomWebhook||'';
  document.getElementById('notifServerchan').value=n.serverchanSendKey||'';
  document.getElementById('notifBarkKey').value=n.barkDeviceKey||'';
  document.getElementById('notifBarkServer').value=n.barkServer||'';
  document.getElementById('notifInterval').value=(n.minIntervalSeconds!==undefined?n.minIntervalSeconds:300);
  // SMTP:密码明文回填(管理员要核对;服务端「空=保留原值」的语义仍在,清空保存不会误删)
  document.getElementById('notifSmtpHost').value=n.smtpHost||'';
  document.getElementById('notifSmtpFrom').value=n.smtpFrom||'';
  document.getElementById('notifSmtpPort').value=n.smtpPort||465;
  document.getElementById('notifSmtpUser').value=n.smtpUser||'';
  document.getElementById('notifSmtpFromName').value=n.smtpFromName||'';
  document.getElementById('notifSmtpTo').value=n.smtpTo||'';
  document.getElementById('notifSmtpSecure').checked=n.smtpSecure!==false;
  document.getElementById('notifSmtpInsecure').checked=n.smtpInsecure===true;
  const pass=document.getElementById('notifSmtpPass');
  pass.value=n.smtpPass||'';
  pass.placeholder=n.hasSmtpPass?'':'未设置 —— 填入邮箱的授权码(不是网页登录密码)';
}
function collectNotifier(){
  return {
    enabled:document.getElementById('notifEnabled').checked,
    notifyRecovery:document.getElementById('notifRecovery').checked,
    feishuWebhook:document.getElementById('notifFeishu').value.trim(),
    dingtalkWebhook:document.getElementById('notifDingtalk').value.trim(),
    wecomWebhook:document.getElementById('notifWecom').value.trim(),
    serverchanSendKey:document.getElementById('notifServerchan').value.trim(),
    barkDeviceKey:document.getElementById('notifBarkKey').value.trim(),
    barkServer:document.getElementById('notifBarkServer').value.trim(),
    minIntervalSeconds:parseInt(document.getElementById('notifInterval').value,10)||0,
    smtpHost:document.getElementById('notifSmtpHost').value.trim(),
    smtpFrom:document.getElementById('notifSmtpFrom').value.trim(),
    smtpPort:parseInt(document.getElementById('notifSmtpPort').value,10)||465,
    smtpUser:document.getElementById('notifSmtpUser').value.trim(),
    smtpFromName:document.getElementById('notifSmtpFromName').value.trim(),
    smtpPass:document.getElementById('notifSmtpPass').value,   // 空 = 服务端保留原值
    smtpTo:document.getElementById('notifSmtpTo').value.trim(),
    smtpSecure:document.getElementById('notifSmtpSecure').checked,
    smtpInsecure:document.getElementById('notifSmtpInsecure').checked
  };
}
function setNotifierStatus(text,cls){const el=document.getElementById('notifStatus');el.textContent=text||'';el.className='inline-status '+(cls||'')}
async function saveNotifier(){
  setNotifierStatus('保存中...');
  try{
    const r=await fetch('/api/notifier/save',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify(collectNotifier())});
    const data=await r.json();
    if(!r.ok)throw new Error(data.error||'保存失败');
    setNotifierStatus('已保存','ok');
    toast('通知设置已保存');
  }catch(e){setNotifierStatus(e.message||'保存失败','error')}
}
async function testNotifier(){
  setNotifierStatus('测试消息发送中，最长约 5 秒...');
  try{
    const r=await fetch('/api/notifier/test',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify(collectNotifier())});
    const data=await r.json();
    if(!r.ok)throw new Error(data.error||'测试失败');
    const parts=(data.results||[]).map(function(x){return x.channel+(x.ok?' ✓':' ✗ '+(x.error||'失败'))});
    const allOk=(data.results||[]).length>0&&(data.results||[]).every(function(x){return x.ok});
    setNotifierStatus(parts.join('；'),allOk?'ok':'error');
  }catch(e){setNotifierStatus(e.message||'测试失败','error')}
}
initNotifierForm();
// ─── Stats cleanup (residual user/model stats) ───
let cleanupData={users:[],models:[]},cleanupTab='users',cleanupLoaded=false;
function fmtCleanupNum(n){return Number(n||0).toLocaleString('zh-CN')}
function fmtCleanupTk(n){n=Number(n||0);if(n>=1e6)return(n/1e6).toFixed(1)+'M';if(n>=1e3)return(n/1e3).toFixed(1)+'k';return String(n)}
function cleanupAgo(iso){if(!iso)return'-';const d=Date.now()-new Date(iso).getTime();const m=Math.floor(d/6e4);if(m<1)return'刚刚';if(m<60)return m+'分钟前';const hr=Math.floor(m/60);if(hr<24)return hr+'小时前';return Math.floor(hr/24)+'天前'}
function maskCleanupKey(k){const v=String(k||'');return v.length<=12?v:v.slice(0,8)+'****'+v.slice(-4)}
async function loadCleanupList(){
  const status=document.getElementById('cleanupStatus');
  status.textContent='正在加载...';status.className='inline-status';
  try{
    const r=await fetch('/api/stats-cleanup/list');if(!r.ok)throw new Error('加载失败');
    cleanupData=await r.json();cleanupLoaded=true;renderCleanup();
    status.textContent='';status.className='inline-status';
  }catch(e){status.textContent=e.message||'加载失败';status.className='inline-status error'}
}
function switchCleanupTab(t){
  cleanupTab=t;
  document.querySelectorAll('.cleanup-tab').forEach(b=>b.classList.toggle('on',b.dataset.t===t));
  document.getElementById('cleanupUsersView').hidden=(t!=='users');
  document.getElementById('cleanupModelsView').hidden=(t!=='models');
  if(!cleanupLoaded)loadCleanupList();else renderCleanup();
}
function renderCleanup(){
  document.getElementById('cleanupUserCount').textContent=cleanupData.users.length;
  document.getElementById('cleanupModelCount').textContent=cleanupData.models.length;
  const ub=document.getElementById('cleanupUsersBody');
  if(!cleanupData.users.length){ub.innerHTML='<tr><td colspan="6" style="color:var(--dim);text-align:center;padding:18px">暂无用户统计数据</td></tr>'}
  else{ub.innerHTML=cleanupData.users.map(u=>{
    const orphan=!u.existsInConfig;const bg='style="background:'+(orphan?'#fff5f3':'transparent')+'"';
    const nameCell=orphan?'<span style="color:var(--red)">'+h(u.name)+'</span> <span style="color:var(--red);font-size:10px">(未配置)</span>':h(u.name);
    const cfgCell=orphan?'<span style="color:var(--red);font-size:11px">无</span>':'<span style="color:var(--green);font-size:11px">有</span>';
    return '<tr '+bg+'><td><code style="font-size:11px">'+h(maskCleanupKey(u.key))+'</code></td><td>'+nameCell+'</td><td class="n">'+fmtCleanupNum(u.requests)+'</td><td style="font-size:11px;color:var(--dim)">'+cleanupAgo(u.lastActive)+'</td><td>'+cfgCell+'</td><td><button type="button" class="btn btn-outline btn-sm cleanup-del-user" data-key="'+h(u.key)+'">删除</button></td></tr>';
  }).join('')}
  const mb=document.getElementById('cleanupModelsBody');
  if(!cleanupData.models.length){mb.innerHTML='<tr><td colspan="4" style="color:var(--dim);text-align:center;padding:18px">暂无模型统计数据</td></tr>'}
  else{mb.innerHTML=cleanupData.models.map(m=>{
    return '<tr><td><code style="font-size:11px">'+h(m.model)+'</code></td><td class="n">'+fmtCleanupNum(m.requests)+'</td><td class="n">'+fmtCleanupTk(m.tokens)+'</td><td><button type="button" class="btn btn-outline btn-sm cleanup-del-model" data-model="'+h(m.model)+'">删除</button></td></tr>';
  }).join('')}
  ub.querySelectorAll('.cleanup-del-user').forEach(b=>b.addEventListener('click',()=>deleteCleanupUser(b.dataset.key)));
  mb.querySelectorAll('.cleanup-del-model').forEach(b=>b.addEventListener('click',()=>deleteCleanupModel(b.dataset.model)));
}
async function deleteCleanupUser(key){
  if(!confirm('确定删除该用户的所有统计数据？\nKey: '+maskCleanupKey(key)+'\n此操作只清理统计数据，不影响 config.json 配置，执行前自动备份。'))return;
  const status=document.getElementById('cleanupStatus');
  status.textContent='正在删除并备份...';status.className='inline-status';
  try{
    const r=await fetch('/api/stats-user/delete',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({key:key})});
    const result=await r.json();if(!r.ok)throw new Error(result.error||'删除失败');
    status.textContent='已删除用户残留统计';status.className='inline-status ok';
    toast('已删除用户残留统计');
    cleanupData.users=cleanupData.users.filter(u=>u.key!==key);renderCleanup();
  }catch(e){status.textContent=e.message||'删除失败';status.className='inline-status error'}
}
async function deleteCleanupModel(model){
  if(!confirm('确定删除该模型的所有统计数据？\n模型: '+model+'\n此操作只清理统计数据，不影响 config.json 配置，执行前自动备份。'))return;
  const status=document.getElementById('cleanupStatus');
  status.textContent='正在删除并备份...';status.className='inline-status';
  try{
    const r=await fetch('/api/stats-model/delete',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({model:model})});
    const result=await r.json();if(!r.ok)throw new Error(result.error||'删除失败');
    status.textContent='已删除模型残留统计';status.className='inline-status ok';
    toast('已删除模型残留统计');
    cleanupData.models=cleanupData.models.filter(m=>m.model!==model);renderCleanup();
  }catch(e){status.textContent=e.message||'删除失败';status.className='inline-status error'}
}
async function editProfile(n){
  const p=SETTINGS.profiles.find(x=>x.name===n);
  if(!p)return;
  showProfileSettings();
  editingProfileName=n;
  // Pool summary follows the select; declared before use inside the fn body.
  ;
  window.updatePoolSummary=function(){
    const sel=document.getElementById('quotaPoolSelect'),el=document.getElementById('poolSummary');
    if(!sel||!el)return;
    const name=sel.value;
    if(name==='__new__'){el.innerHTML='将在保存时新建一个与方案同名的额度池';return}
    const pool=(SETTINGS.quotaPools||[]).find(x=>x.name===name);
    if(!pool){el.innerHTML='未关联额度池';return}
    const memberNames=pool.profiles.map(m=>m.name).join('、');
    const limit=pool.dailyTokenLimit?('池级上限 '+pool.dailyTokenLimit.toLocaleString('zh-CN')):'池级不限制';
    const nUsers=Object.keys(pool.userLimits||{}).length;
    el.innerHTML='本池成员：'+h(memberNames)+' · '+h(limit)+' · '+nUsers+' 人有个人配额'
      +(pool.profiles.length>1?'<br><b style="color:var(--orange)">注意：此方案保存后，其用量与额度立即与上述方案合并计算</b>':'');
  };
  const fm=document.forms.settingsForm;
  fm.upstream.value=p.upstream||'';
  document.getElementById('suffixInput').value=p.suffix||'';
  document.getElementById('profileNameInput').value=p.name||'';
  renderAliasRows(p);
  renderProfileSettingsKeys(p.suffix||'');
  renderProfilePointLimitRows(p.suffix||'');
  const poolSel=document.getElementById('quotaPoolSelect');if(poolSel)poolSel.value=p.quotaPool||'__new__';
  updatePoolSummary();
  const pqr=document.getElementById('peakQuotaRateInput');if(pqr)pqr.value=(p.peakQuotaRate??1);
  const oqr=document.getElementById('offPeakQuotaRateInput');if(oqr)oqr.value=(p.offPeakQuotaRate??1);
  const ppq=fm.querySelector('input[name="pointPeakRate"]');if(ppq)ppq.value=(p.pointPeakRate==null?'':p.pointPeakRate);
  const poq=fm.querySelector('input[name="pointOffPeakRate"]');if(poq)poq.value=(p.pointOffPeakRate==null?'':p.pointOffPeakRate);
  const pbf=fm.querySelector('input[name="pointsBillingFactor"]');if(pbf)pbf.value=(p.pointsBillingFactor??1);
  const cqr=document.getElementById('cacheReadQuotaRateInput');if(cqr)cqr.value=(p.cacheReadQuotaRate??0);
  // cacheReadQuotaRate only means something on Responses/Codex profiles (OpenAI
  // upstreams fold cache hits into input_tokens) — hide it on Anthropic profiles.
  updatePointRateRowsHint();
  const cqF=document.getElementById('cacheReadQuotaField');if(cqF)cqF.style.display=(p.protocol==='responses')?'':'none';
  const cqN=document.getElementById('cacheReadQuotaNote');if(cqN)cqN.style.display=(p.protocol==='responses')?'':'none';
  // Responses outbound endpoint is Responses-profile-only (hidden on Anthropic).
  const rpF=document.getElementById('responsesPathRow');if(rpF)rpF.style.display=(p.protocol==='responses')?'':'none';
  const rpI=document.getElementById('responsesPathInput');if(rpI)rpI.value=p.responsesPath||'/v1/responses';
  const bt=fm.querySelector('select[name="billingType"]');if(bt)bt.value=p.billingType||'on_demand';
  // 这些 checkbox 是「当前方案」的状态，切换方案时必须一起回填；否则会沿用
  // 上一个方案的勾选状态，看起来像所有方案都被改了，实际只改了内存 DOM。
  const pe=fm.querySelector('input[name="pointsEligible"]');
  if(pe)pe.checked=p.pointsEligible!==false;
  const dc=fm.querySelector('input[name="allowDirectConnect"]');
  if(dc)dc.checked=p.allowDirectConnect===true;
  const tags=Array.isArray(p.pointTags)?p.pointTags:[];
  document.querySelectorAll('#pointTagPicker input[name="pointTag"]').forEach(cb=>{cb.checked=tags.indexOf(cb.value)>=0});
  updatePointTagLimit();
  renderPeakHoursRows(p.peakHours||[]);
  refreshBridgeSelect(p);
  document.querySelectorAll('.pl-item').forEach(el=>el.classList.remove('active'));
  const el=document.getElementById('pl-'+n);
  if(el)el.classList.add('active');
  document.getElementById('profileSuffixInput').value=p.suffix||'';
  const userSel=document.getElementById('userProfileSel');
  if(userSel){userSel.value=p.suffix||'';renderProfileUsers(p.suffix||'')}
  updateAccessUrl();
}
function updateNewProfileProtocolHint(){
  var isResp=document.getElementById('newProfileProtocol').value==='responses';
  document.getElementById('newProfileUpstream').placeholder=isResp?'https://open.bigmodel.cn/api/v1':'https://open.bigmodel.cn/api/anthropic';
  document.getElementById('newProfileProtocolNote').textContent=isResp?'Codex 走 /v1/responses，上游必须是原生 Responses 端点（如智谱 /api/v1）。':'Claude Code 走 /v1/messages；Codex 走 /v1/responses。两种协议的方案完全隔离。';
  document.getElementById('newProfileResponsesPathBlock').style.display=isResp?'':'none';
}
// 一个新弹窗两种模式：粘了方案代码就"从代码导入"（走 /api/profile/import，把表单装
// 不下的字段也从代码里带过来），否则还是原来的"新建"（走 /api/profile/save）。表单里
// 可见的那几项在导入时同样说了算——服务端会拿它们覆盖代码里的同名值。
async function createProfile(){
  const name=document.getElementById('newProfileName').value.trim();
  const suffix=document.getElementById('newProfileSuffix').value.trim();
  const upstream=document.getElementById('newProfileUpstream').value.trim();
  const protocol=document.getElementById('newProfileProtocol').value;
  const pool=document.getElementById('newProfilePool')?document.getElementById('newProfilePool').value:'';
  const responsesPath=protocol==='responses'?(document.getElementById('newProfileResponsesPath').value||'').trim():'';
  if(!name||!suffix||!upstream){alert('方案名称、URL 后缀和上游 API 地址必填');return}
  const paste=document.getElementById('profileCodePaste');
  const importing=!!pendingProfileCode&&!!(paste&&paste.value.trim());
  const r=await fetch(importing?'/api/profile/import':'/api/profile/save',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify(
    importing
      ?{code:pendingProfileCode,name:name,suffix:suffix,upstream:upstream,protocol:protocol,quotaPool:pool,responsesPath:responsesPath}
      :{profile:name,suffix:suffix,upstream:upstream,protocol:protocol,quotaPool:pool,responsesPath:responsesPath}
  )});
  if(!r.ok){
    const e=await r.json().catch(()=>({}));
    // 粘贴出错是"改一下再试"的事，摆在内联提示里比弹窗顺手。
    if(importing)setProfileCodeStatus('导入失败：'+(e.error||('HTTP '+r.status)),'error');
    else alert('创建失败: '+(e.error||('HTTP '+r.status)));
    return;
  }
  // 就地生效：侧栏方案列表、池下拉、两个方案组都从服务端重渲染，弹窗关掉、人留在当前视图。
  const closeProfileModal=function(){const pm=document.getElementById('profileModal');if(pm)pm.classList.remove('open');resetProfileCode()};
  if(!importing){
    closeProfileModal();
    await refreshServerContainers(PROFILE_STRUCT_IDS);
    toast('方案已创建 — 点击左侧方案配置模型别名');
    return;
  }
  const j=await r.json().catch(()=>({}));
  const warn=(j.warnings&&j.warnings.length)?'。注意：'+j.warnings.join('；'):'';
  closeProfileModal();
  await refreshServerContainers(PROFILE_STRUCT_IDS);
  toast('方案已导入（额度池'+(j.poolAction==='reused'?'复用 ':'新建 ')+(j.quotaPool||'')+'；不含用户分配，请分配真实Key并加入故障转移分组）'+warn);
}
async function setDefaultProfile(n,protocol){
  const r=await fetch('/api/profile/default',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({profile:n,protocol:protocol||'anthropic'})});
  if(!r.ok){const e=await r.json().catch(()=>({}));alert('设置失败: '+(e.error||''));return}
  await refreshServerContainers(PROFILE_STRUCT_IDS);
  toast('已设为默认方案');
}
async function deleteProfile(n){
  if(!confirm('确定删除方案 "'+n+'"？'))return;
  const r=await fetch('/api/profile/delete',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({profile:n})});
  if(!r.ok){const e=await r.json().catch(()=>({}));alert('删除失败: '+(e.error||''));return}
  // 删掉的正是当前在编辑的那个方案时，表单也得换 —— 服务端会渲染成默认方案，否则表单里
  // 还留着一个已经不存在的方案。
  const ids=PROFILE_STRUCT_IDS.slice();
  if(editingProfileName===n)ids.push('settingsForm');
  await refreshServerContainers(ids);
  toast('方案已删除');
}
async function renameProfile(n){
  const nn=prompt('新的方案名称（后缀 /xxx 与用量统计不受影响）',n);
  if(!nn)return;
  const name=nn.trim();
  if(!name||name===n)return;
  const r=await fetch('/api/profile/rename',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({profile:n,name:name})});
  if(!r.ok){const e=await r.json().catch(()=>({}));alert('重命名失败: '+(e.error||''));return}
  const renamed=n;
  const ids=PROFILE_STRUCT_IDS.slice();
  if(editingProfileName===renamed){editingProfileName=name;ids.push('settingsForm')}
  await refreshServerContainers(ids);
  toast('方案已重命名');
}
async function cloneProfile(n){
  const r=await fetch('/api/profile/clone',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({profile:n})});
  if(!r.ok){const e=await r.json().catch(()=>({}));alert('复制失败: '+(e.error||''));return}
  await refreshServerContainers(PROFILE_STRUCT_IDS);
  toast('方案已复制（用户与真实Key不复制）');
}
// 方案「测试」：服务端直接拿该方案的真实 Key 向上游发一个最小的 "hi" 请求，2xx 即算通。
// 等待期间按钮要禁用并改成「测试中…」，无论成败都在 finally 里还原 —— 否则出错时按钮
// 会永远卡在禁用态。测试不落库、不动侧栏结构，所以只弹提示，不整页重载。
async function testProfile(n,btn){
  const label=btn?btn.textContent:'测试';
  if(btn){btn.disabled=true;btn.textContent='测试中…'}
  try{
    const r=await fetch('/api/profile/test',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({profile:n})});
    const j=await r.json().catch(()=>({}));
    if(r.ok&&j.ok){
      const reply=j.text?('，回复「'+j.text+'」'):'';
      toast('方案「'+n+'」测试成功：HTTP '+j.status+' · '+j.ms+' ms · 模型 '+(j.model||'-')+reply);
    }else{
      alert('方案「'+n+'」测试失败：'+(j.error||('HTTP '+r.status)));
    }
  }catch(e){
    alert('方案「'+n+'」测试失败：'+((e&&e.message)||'网络错误'));
  }finally{
    if(btn){btn.disabled=false;btn.textContent=label}
  }
}
// 把方案导出成可粘贴的"方案代码"放进剪贴板。含该方案的全部配置，但不含用户分配
// （真实Key 不出机器）与额度池（目标环境自选）。剪贴板写不进去时（明文 http 下
// navigator.clipboard 不存在）退到弹窗让用户手动复制，而不是静默失败。
async function copyProfileCode(btn,n){
  const r=await fetch('/api/profile/export',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({profile:n})});
  if(!r.ok){const e=await r.json().catch(()=>({}));alert('导出失败: '+(e.error||('HTTP '+r.status)));return}
  const j=await r.json().catch(()=>({}));
  if(!j.code||!j.code.profile){alert('导出失败: 返回内容不完整');return}
  const text=JSON.stringify(j.code,null,2);
  const warnings=(j.warnings||[]).join('；');
  const ok=await copyText(text,btn);
  if(!ok)showCodeModal(text,warnings);
  else if(warnings)toast(warnings);
}
function showCodeModal(text,warnings){
  const ta=document.getElementById('codeModalText');
  ta.value=text;
  const note=document.getElementById('codeModalNote');
  if(note)note.textContent=(warnings?warnings+'。':'')+'浏览器不允许本页直接写剪贴板，请手动全选复制下面这段 JSON。它可以粘贴到另一套环境的「新增方案」里重建同名方案，不含用户分配与额度池。';
  document.getElementById('codeModal').classList.add('open');
  ta.focus();ta.select();
}
async function copyCodeModalText(btn){
  const ta=document.getElementById('codeModalText');
  const ok=await copyText(ta.value,btn);
  if(ok){toast('方案代码已复制');closeCodeModal()}
  else{ta.focus();ta.select();alert('复制失败，请手动全选复制（Ctrl/Cmd+C）')}
}
function setProfileCodeStatus(msg,type){const el=document.getElementById('profileCodeStatus');el.textContent=msg||'';el.className='inline-status '+(type||'')}
// 粘贴/编辑粘贴框时解析：成功就填满表单并切到"导入"模式，失败只提示、不改模式。
function applyProfileCode(){
  const raw=(document.getElementById('profileCodePaste').value||'').trim();
  if(!raw){resetProfileCode();return}
  let code=null;
  try{code=JSON.parse(raw)}catch(e){code=null}
  if(!code||typeof code!=='object'||Array.isArray(code)||code.codeFormat!=='token-monitor-profile'||!code.profile||typeof code.profile!=='object'){
    pendingProfileCode=null;
    document.getElementById('createProfileBtn').textContent='创建方案';
    document.getElementById('profileCodeClear').style.display='';
    setProfileCodeStatus('不是有效的方案代码：这里要粘「复制代码」导出的那段 JSON','error');
    return;
  }
  pendingProfileCode=code;
  const p=code.profile;
  const name=String(code.name||'').trim();
  const proto=p.protocol==='responses'?'responses':'anthropic';
  document.getElementById('newProfileName').value=name;
  document.getElementById('newProfileSuffix').value=String(code.suffix||'').trim();
  document.getElementById('newProfileProtocol').value=proto;
  updateNewProfileProtocolHint();
  // 上游必须显式覆盖：弹窗是服务端渲染的，默认填着当前方案的上游。少这一步就会把
  // 新方案悄悄指到另一个供应商去。
  document.getElementById('newProfileUpstream').value=String(p.upstream||'');
  document.getElementById('newProfileResponsesPath').value=String(p.responsesPath||'/v1/responses');
  // 额度池默认"同名池存在则复用"：下拉里正好有与方案同名的池就选中它，否则留在
  // "＋ 新建额度池（与方案同名）"那一项上。
  const poolSel=document.getElementById('newProfilePool');
  const sameNamed=[].slice.call(poolSel.options).some(function(o){return o.value===name});
  poolSel.value=sameNamed?name:'';
  document.getElementById('createProfileBtn').textContent='从代码导入';
  document.getElementById('profileCodeClear').style.display='';
  const aliasCount=Object.keys(p.modelAliases||{}).length;
  setProfileCodeStatus('已识别「'+name+'」（'+(proto==='responses'?'OpenAI Responses':'Anthropic')+'，'+(aliasCount?aliasCount+' 条模型别名':'无模型别名')+'）；额度池：'+(sameNamed?'复用同名池 '+name:'新建同名池'),'ok');
}
function clearProfileCode(){resetProfileCode();document.getElementById('profileCodePaste').focus()}
async function saveDefaultGroup(group){
  const r=await fetch('/api/profile/default-group',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({group:group,protocol:'anthropic'})});
  if(!r.ok){const e=await r.json().catch(()=>({}));alert('保存失败: '+(e.error||''));return}
  // 就地生效：组列表、组头、未加入方案的「＋ 加入」弹卡都从服务端重渲染；顺手关掉弹卡。
  closeGroupAddPop();
  await refreshServerContainers(GROUP_STRUCT_IDS);
  toast('默认方案组已保存');
}
function currentDefaultGroupFromDom(){return Array.prototype.map.call(document.querySelectorAll('#defaultGroupList .group-item'),function(el){return el.dataset.name})}
async function addToDefaultGroup(n){const g=currentDefaultGroupFromDom();if(!g.includes(n))g.push(n);saveDefaultGroup(g)}
async function removeFromDefaultGroup(n){saveDefaultGroup(currentDefaultGroupFromDom().filter(function(x){return x!==n}))}
async function moveDefaultGroup(n,d){const g=currentDefaultGroupFromDom();const i=g.indexOf(n);if(i<0)return;const j=i+d;if(j<0||j>=g.length)return;g.splice(i,1);g.splice(j,0,n);saveDefaultGroup(g)}
async function saveResponsesGroup(group){
  const r=await fetch('/api/profile/default-group',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({group:group,protocol:'responses'})});
  if(!r.ok){const e=await r.json().catch(()=>({}));alert('保存失败: '+(e.error||''));return}
  closeGroupAddPop();
  await refreshServerContainers(GROUP_STRUCT_IDS);
  toast('OpenAI 方案组已保存');
}
function currentResponsesGroupFromDom(){return Array.prototype.map.call(document.querySelectorAll('#responsesGroupList .group-item'),function(el){return el.dataset.name})}
async function addToResponsesGroup(n){const g=currentResponsesGroupFromDom();if(!g.includes(n))g.push(n);saveResponsesGroup(g)}
async function removeFromResponsesGroup(n){saveResponsesGroup(currentResponsesGroupFromDom().filter(function(x){return x!==n}))}
async function moveResponsesGroup(n,d){const g=currentResponsesGroupFromDom();const i=g.indexOf(n);if(i<0)return;const j=i+d;if(j<0||j>=g.length)return;g.splice(i,1);g.splice(j,0,n);saveResponsesGroup(g)}
// ── 方案组「加入」弹卡：贴组区右侧，点选即加（reload 后自然关闭）──
let _groupPopId=null;
function toggleGroupAddPop(id,btn){
  const pop=document.getElementById(id);
  if(!pop)return;
  if(_groupPopId===id){closeGroupAddPop();return}
  closeGroupAddPop();
  pop.style.display='flex';
  const r=btn.getBoundingClientRect(),w=pop.offsetWidth;
  let left=r.right+8;
  if(left+w>innerWidth-8)left=Math.max(8,r.right-w);
  pop.style.left=left+'px';
  pop.style.top=Math.min(r.top,innerHeight-pop.offsetHeight-8)+'px';
  _groupPopId=id;
}
function closeGroupAddPop(){document.querySelectorAll('.group-add-pop').forEach(function(p){p.style.display='none'});_groupPopId=null}
document.addEventListener('click',function(e){
  if(!_groupPopId)return;
  if(e.target.closest('.group-add-pop')||e.target.closest('[data-grouppop-btn]'))return;
  closeGroupAddPop();
},true);
async function deleteGlobalUser(k){
  if(!confirm('确定删除用户？该用户将从所有方案中移除。'))return;
  const r=await fetch('/api/global-user/delete',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({key:k})});
  if(!r.ok){const e=await r.json().catch(()=>({}));alert('删除失败: '+(e.error||r.status));return}
  // 就地删除：全局表那一行、额度池卡片里的每人配额行、内存态与方案分配表一起更新。
  // 服务端会把该用户从所有方案的 users 里删掉、并清掉他的用量历史，所以这里也要把
  // 每个方案的「N位用户」计数重算一遍，而不是只动当前这个方案。
  document.querySelectorAll('#globalUsersTable tbody tr').forEach(tr=>{
    if(rowUserKey(tr)===k)tr.remove();
  });
  document.querySelectorAll('#quotaPoolSection input[data-user]').forEach(inp=>{
    if(inp.dataset.user===k){const row=inp.closest('tr');if(row)row.remove()}
  });
  if(SETTINGS.globalUsers)delete SETTINGS.globalUsers[k];
  const pa=SETTINGS.profileAssignments||{};
  Object.keys(pa).forEach(s=>{if(pa[s])delete pa[s][k]});
  const sel=document.getElementById('userProfileSel');
  if(sel)renderProfileUsers(sel.value);
  refreshProfileUserCounts();
  try{sessionStorage.setItem('tm_return_user_view','1')}catch(e){}
  toast('用户已删除');
}
function renderProfileSettingsKeys(suffix){
  const body=document.getElementById('profileSettingsKeyBody');
  if(!body)return;
  const assignments=(SETTINGS.profileAssignments||{})[suffix]||{};
  body.innerHTML=Object.entries(SETTINGS.globalUsers||{}).map(([k,v])=>{
    const username=v&&v.username?v.username:'';
    const globalDisabled=!!(v&&v.disabled);
    const pu=assignments[k]||null;
    const realKey=(pu&&pu.key)||'';
    const profileDisabled=!!(pu&&pu.disabled);
    return '<tr style="'+(globalDisabled?'opacity:0.4':'')+'">'
      +'<td><code style="font-size:11px;color:var(--accent)">'+h(k)+'</code></td>'
      +'<td>'+h(username||'—')+'</td>'
      +'<td><input type="text" name="pu_rk_'+h(k)+'" value="'+h(realKey)+'" style="width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:4px;font-size:12px;font-family:monospace" placeholder="真实 Key（必填）"></td>'
      +'<td><label style="display:inline-flex;align-items:center;gap:4px;margin:0;cursor:pointer;white-space:nowrap"><input type="checkbox" name="pu_dis_'+h(k)+'" '+(profileDisabled?'checked':'')+' style="width:auto;accent-color:var(--orange)"><span style="font-size:11px;color:'+(profileDisabled?'var(--orange)':'var(--dim)')+'">'+(profileDisabled?'已禁用':'正常')+'</span></label></td></tr>';
  }).join('');
}
function renderProfilePointLimitRows(suffix){
  const body=document.getElementById('profilePointLimitBody');
  if(!body)return;
  const prof=(SETTINGS.profiles||[]).find(p=>(p.suffix||'')===suffix)||{};
  const cfg=((SETTINGS.profilePointLimits||{})[prof.name])||{};
  const total=cfg.total||{};
  const users=cfg.users||{};
  const set=(id,val)=>{const el=document.getElementById(id);if(el)el.value=val;};
  const chk=document.getElementById('pplTotalEnabled');if(chk)chk.checked=!!total.enabled;
  set('pplTotalPoints',total.points||0);
  set('pplTotalStarts',total.startsAt||'');
  const totalPeriod=document.getElementById('pplTotalPeriod');
  if(totalPeriod)totalPeriod.value=total.period||'month';
  const opts=(v)=>'<option value="day"'+(v==='day'?' selected':'')+'>日</option><option value="week"'+(v==='week'?' selected':'')+'>周</option><option value="month"'+(!v||v==='month'?' selected':'')+'>月</option>';
  body.innerHTML=Object.entries(SETTINGS.globalUsers||{}).map(([k,u])=>{
    const row=users[k]||{};
    const username=u&&u.username?u.username:'—';
    const globalDisabled=!!(u&&u.disabled);
    return '<tr style="'+(globalDisabled?'opacity:0.45':'')+'">'
      +'<td><code style="font-size:11px;color:var(--accent)">'+h(k)+'</code><div style="font-size:11px;color:var(--dim)">'+h(username)+'</div></td>'
      +'<td><label class="checkline" style="margin:0"><input class="cbx" type="checkbox" name="ppl_'+h(k)+'_enabled" '+(row.enabled?'checked':'')+'><span>启用</span></label></td>'
      +'<td><input type="number" name="ppl_'+h(k)+'_points" value="'+(row.points||0)+'" min="0" max="10000000" step="1" style="width:110px;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:4px;font-size:12px"></td>'
      +'<td><select name="ppl_'+h(k)+'_period" style="width:92px;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 6px;border-radius:4px;font-size:12px">'+opts(row.period||'month')+'</select></td>'
      +'<td><input type="date" name="ppl_'+h(k)+'_starts" value="'+h(row.startsAt||'')+'" style="width:140px;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:4px;font-size:12px"></td>'
      +'<td style="color:var(--dim);font-size:11px">'+(row.enabled?'已启用':'—')+'</td></tr>';
  }).join('');
}
function fillAllProfilePointLimitRows(){
  const pointsEl=document.getElementById('pplBulkPoints');
  const periodEl=document.getElementById('pplBulkPeriod');
  const startsEl=document.getElementById('pplBulkStarts');
  const enableEl=document.getElementById('pplBulkEnable');
  const points=pointsEl?String(pointsEl.value||'').trim():'';
  if(points===''||Number(points)<0||!Number.isFinite(Number(points))){alert('请先填写有效的点数');return}
  const period=periodEl?periodEl.value:'month';
  const starts=startsEl?String(startsEl.value||''):'';
  const enable=!!(enableEl&&enableEl.checked);
  const rows=document.querySelectorAll('#profilePointLimitBody tr');
  rows.forEach(tr=>{
    const k=(tr.querySelector('input[name^="ppl_"]')||{}).name||'';
    const m=k.match(/^ppl_(.+)_enabled$/);
    if(!m)return;
    const key=m[1];
    const en=tr.querySelector('input[name="ppl_'+key+'_enabled"]');
    const pts=tr.querySelector('input[name="ppl_'+key+'_points"]');
    const per=tr.querySelector('select[name="ppl_'+key+'_period"]');
    const st=tr.querySelector('input[name="ppl_'+key+'_starts"]');
    if(en)en.checked=enable;
    if(pts)pts.value=points;
    if(per)per.value=period;
    if(st)st.value=starts;
    const status=tr.lastElementChild;
    if(status)status.textContent=enable?'已启用':'—';
  });
  toast('已填入 '+rows.length+' 个成员，点「保存设置」后生效');
}
function renderProfileUsers(suffix){
  const assignments=SETTINGS.profileAssignments[suffix]||{};
  const tbody=document.querySelector("#profileUsersTable tbody");
  tbody.innerHTML=Object.entries(SETTINGS.globalUsers).map(([k,v])=>{
    const username=v.username||'';
    const globalDisabled=!!v.disabled;
    const pu=assignments[k]||null;
    const realKey=(pu&&pu.key)||'';
    const profileDisabled=!!(pu&&pu.disabled);
    const rowStyle=globalDisabled?'opacity:0.4':'';
    return '<tr style="'+rowStyle+'">'
      +'<td><code style="font-size:11px;color:var(--accent)">'+h(k)+'</code></td>'
      +'<td>'+h(username)+'</td>'
      +'<td><input type="text" name="pu_rk_'+h(k)+'" value="'+h(realKey)+'" style="width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:4px;font-size:12px;font-family:monospace" placeholder="真实Key (留空=不可用此方案)"></td>'
      +'<td><label style="display:inline-flex;align-items:center;gap:4px;margin:0;cursor:pointer;white-space:nowrap"><input type="checkbox" name="pu_dis_'+h(k)+'" '+(profileDisabled?'checked':'')+' style="width:auto;accent-color:var(--orange)"><span style="font-size:11px;color:'+(profileDisabled?'var(--orange)':'var(--dim)')+'">'+(profileDisabled?'已禁用':'正常')+'</span></label></td></tr>';
  }).join('');
}
function switchUserProfile(suffix){renderProfileUsers(suffix)}
// 一行全局用户对应的虚拟 Key：服务端渲染的行放在第一个 <code> 里，页面上「添加用户」新加的
// 行用 hidden input 带 key。读法与 saveUsers() 完全一致 —— 两处口径必须相同，否则就地更新
// 会认错行（把 A 的用户名写到 B 上）。
function rowUserKey(tr){
  const hid=tr.querySelector('input[type=hidden]');
  if(hid)return hid.value;
  const code=tr.querySelector('code');
  return code?code.textContent.trim():'';
}
// 保存成功后：内存态 + 派生视图就地更新（不再整页重载）。形状与 server.mjs 的
// /api/global-user/save 落库口径一致：用户名留空 → key 前 8 位；方案分配 = {key,disabled}。
function applySavedUsers(users,profileUsers,profileSuffix){
  const gu=SETTINGS.globalUsers||(SETTINGS.globalUsers={});
  Object.keys(gu).forEach(k=>{delete gu[k]});
  users.forEach(u=>{gu[u.key]={username:u.username||u.key.slice(0,8),expiresAt:u.expiresAt||'',disabled:!!u.disabled,superUser:!!u.superUser}});
  // 留空用户名的那一行，服务端存的是 key 前 8 位：写回输入框，免得下次保存又读到空串
  document.querySelectorAll('#globalUsersTable tbody tr').forEach(tr=>{
    const k=rowUserKey(tr);if(!k)return;
    const u=users.find(x=>x.key===k);if(!u)return;
    const un=tr.querySelector('input[name^="gu_un_"]');
    if(un&&!un.value.trim())un.value=gu[k].username;
  });
  const pa=SETTINGS.profileAssignments||(SETTINGS.profileAssignments={});
  const next={};
  profileUsers.forEach(pu=>{next[pu.key]={key:pu.realKey||'',disabled:!!pu.disabled}});
  pa[profileSuffix]=next;
  refreshProfileUserCounts();
}
// 侧栏方案卡上的「N位用户」= 该方案里配了真实 Key 的用户数（server.mjs 里 userCount 同口径）。
function refreshProfileUserCounts(){
  const pa=SETTINGS.profileAssignments||{};
  (SETTINGS.profiles||[]).forEach(prof=>{
    const n=Object.values(pa[prof.suffix]||{}).filter(v=>v&&v.key).length;
    prof.userCount=n;
    const el=document.getElementById('pl-'+prof.name);
    const t=el&&el.querySelector('.pl-users');
    if(t)t.textContent=n+'位用户';
  });
}
async function saveUsers(){
  const tbody=document.querySelector("#globalUsersTable tbody");
  const rows=tbody.querySelectorAll("tr");
  const users=[];
  rows.forEach(tr=>{
    const hidden=tr.querySelector('input[type=hidden]');
    const vk=hidden?hidden.value:tr.querySelector('code')?.textContent?.trim()||'';
    const unInput=tr.querySelector('input[name^="gu_un_"]');
    const exInput=tr.querySelector('input[name^="gu_ex_"]');
    const disInput=tr.querySelector('input[name^="gu_dis_"]');
    const adInput=tr.querySelector('input[name^="gu_su_"]');
    if(!vk||!unInput)return;
    users.push({key:vk,username:unInput.value||vk.slice(0,8),expiresAt:exInput?exInput.value:'',disabled:disInput?disInput.checked:false,superUser:adInput?adInput.checked:false});
  });
  const ptbody=document.querySelector("#profileUsersTable tbody");
  const prows=ptbody.querySelectorAll("tr");
  const profileUsers=[];
  prows.forEach(tr=>{
    const vk=tr.querySelector('code')?.textContent?.trim()||'';
    const rkInput=tr.querySelector('input[name^="pu_rk_"]');
    const disInput=tr.querySelector('input[name^="pu_dis_"]');
    if(!vk)return;
    profileUsers.push({key:vk,realKey:rkInput?rkInput.value.trim():'',disabled:disInput?disInput.checked:false});
  });
  const profileSuffix=document.getElementById('userProfileSel').value;
  try{sessionStorage.setItem('tm_return_user_view','1')}catch(e){}
  const r=await fetch('/api/global-user/save',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({users,profileUsers,profileSuffix})});
  if(r.ok){applySavedUsers(users,profileUsers,profileSuffix);toast('用户配置已保存')}
  else{const e=await r.json().catch(()=>({}));alert('保存失败: '+(e.error||r.status))}
}
// ── 今日临时额度（bonus / reset）弹窗 ──────────────────────────────────────
function qFmt(n){n=Number(n)||0;if(n>=1e6)return(n/1e6).toFixed(1)+'M';if(n>=1e3)return(n/1e3).toFixed(1)+'k';return String(n)}
const QUOTA_OP_CTX={suffix:'',key:''};
function qoOp(){const pool=QUOTA_OPS_BY_POOL[qoKey(QUOTA_OP_CTX.suffix,'')];return pool?pool[QUOTA_OP_CTX.key]:undefined}
function openQuotaOp(key){
  const suffix=document.getElementById('userProfileSel').value;
  QUOTA_OP_CTX.suffix=suffix;QUOTA_OP_CTX.key=key;
  const username=((SETTINGS.globalUsers||{})[key]||{}).username||key.slice(0,8);
  const profile=(SETTINGS.profiles||[]).find(p=>p.suffix===suffix)||{};
  const pool=(SETTINGS.quotaPools||[]).find(p=>p.profiles.some(m=>m.suffix===suffix));
  const userLimit=pool?((pool.userLimits||{})[key]||0):0;
  const poolLimit=pool?(pool.dailyTokenLimit||0):0;
  const base=userLimit>0?userLimit:poolLimit;
  // Note the unit when weighting is on: bonus/reset amounts are weighted tokens,
  // not raw ones, so an admin typing "1,000,000" is granting 1M of quota currency.
  const weighted=(profile.peakQuotaRate!==undefined&&(profile.peakQuotaRate!==1||profile.offPeakQuotaRate!==1));
  const poolNote=pool&&pool.profiles.length>1?' · 额度池「'+h(pool.label)+'」'+pool.profiles.length+' 个方案共用':'';
  document.getElementById('qoTitle').textContent='临时额度 · '+username;
  document.getElementById('qoInfo').innerHTML='额度池：'+h(pool?pool.label:'')+' · 基础每日配额：'+(base>0?(base.toLocaleString('zh-CN')+(userLimit>0?'（个人）':'（池级）')+(poolNote)+(weighted?' <span style="color:var(--accent)">· 计权口径（峰 ×'+profile.peakQuotaRate+' / 谷 ×'+profile.offPeakQuotaRate+'）</span>':'')):'<span style="color:var(--orange)">未设置（当前无限制）</span>');
  document.getElementById('qoBonusInput').value='';
  const noBase=!(base>0);
  document.getElementById('qoSetBtn').disabled=noBase;
  document.getElementById('qoResetBtn').disabled=noBase;
  document.getElementById('qoResetBtn').title=noBase?'该用户与额度池均未设置每日配额，无限制状态下无需重置':'';
  qoRenderStatus();
  document.getElementById('quotaOpModal').classList.add('open');
}
function closeQuotaOpModal(){document.getElementById('quotaOpModal').classList.remove('open')}
document.getElementById('quotaOpModal').addEventListener('click',function(e){if(e.target===this)closeQuotaOpModal()});
function qoRenderStatus(q){
  const op=qoOp();
  const parts=[];
  if(op&&op.bonus>0)parts.push('<span style="font-size:11px;color:var(--green);border:1px solid var(--green);border-radius:3px;padding:1px 5px">今日临时 +'+qFmt(op.bonus)+'</span>');
  if(op&&op.reset_baseline>0)parts.push('<span style="font-size:11px;color:var(--accent);border:1px solid var(--accent);border-radius:3px;padding:1px 5px">今日已重置</span>');
  if(q&&q.limit>0)parts.push('<span style="font-size:11px;color:var(--dim)">生效额度 '+q.limit.toLocaleString('zh-CN')+' · 已用 '+q.used.toLocaleString('zh-CN')+' · 剩余 '+q.remaining.toLocaleString('zh-CN')+'</span>');
  if(q&&q.rawUsed!=null&&q.rawUsed!==q.used){const d=q.rawUsed-q.used;parts.push('<span style="font-size:11px;color:var(--accent)">实际 '+q.rawUsed.toLocaleString('zh-CN')+'（'+(q.inPeak?'高峰':'低谷')+' ×'+q.rate+(d>0?' 已抵扣 '+qFmt(d):' 已加收 '+qFmt(-d))+'）</span>')}
  if(!op&&!q)parts.push('<span style="font-size:12px;color:var(--dim)">今日暂无手工操作</span>');
  document.getElementById('qoStatus').innerHTML=parts.join(' ');
  document.getElementById('qoClearBtn').style.display=op?'':'none';
}
function qoQuickAdd(n){const el=document.getElementById('qoBonusInput');el.value=((parseInt(el.value,10)||0)+n)}
async function qoPost(action,amount){
  let r,data;
  try{
    r=await fetch('/api/quota/daily-op',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({profileSuffix:QUOTA_OP_CTX.suffix,key:QUOTA_OP_CTX.key,action:action,amount:amount})});
    data=await r.json();
  }catch(err){alert('操作失败: '+err.message);return null}
  if(!r.ok){alert('操作失败: '+(data&&data.error?data.error:r.status));return null}
  const poolName=qoKey(QUOTA_OP_CTX.suffix,'');
  if(data.quota&&(data.quota.bonus>0||data.quota.resetApplied)){
    (QUOTA_OPS_BY_POOL[poolName]=QUOTA_OPS_BY_POOL[poolName]||{})[QUOTA_OP_CTX.key]={bonus:data.quota.bonus||0,reset_baseline:data.quota.resetApplied?1:0};
  } else if(QUOTA_OPS_BY_POOL[poolName]) {
    delete QUOTA_OPS_BY_POOL[poolName][QUOTA_OP_CTX.key];
  }
  renderProfileUsers(QUOTA_OP_CTX.suffix);
  return data.quota;
}
async function qoSetBonus(){
  const raw=document.getElementById('qoBonusInput').value.trim();
  const n=parseInt(raw===''?'0':raw,10);
  if(isNaN(n)||n<0){alert('请输入 ≥0 的整数 token 数');return}
  const q=await qoPost('bonus',n);
  if(q){toast(n>0?('已设置今日临时加量 +'+qFmt(n)+'，明日自动失效'):'已清除今日临时加量');qoRenderStatus(q)}
}
async function qoReset(){
  if(!confirm('确定重置该用户今日用量？\n配额将立即恢复满额，可继续使用；用量统计与报表数据保留不动。'))return;
  const q=await qoPost('reset');
  if(q){toast('今日用量已重置');qoRenderStatus(q)}
}
async function qoClear(){
  if(!confirm('确定撤销该用户今日全部手工额度操作（临时加量与重置）？'))return;
  const q=await qoPost('clear');
  if(q){toast('已撤销今日手工额度操作');qoRenderStatus(q)}
}
function genVK(){const c="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";const a=new Uint8Array(24);crypto.getRandomValues(a);let k="jx-";for(let i=0;i<24;i++)k+=c[a[i]%c.length];return k}
function addGlobalUser(){
  const tbody=document.querySelector("#globalUsersTable tbody");
  const tr=document.createElement("tr");
  const vk=genVK();
  tr.innerHTML='<td><code style="font-size:11px;color:var(--accent);user-select:all">'+vk+'</code><input type="hidden" name="gu_new_'+vk+'" value="'+vk+'"></td>'
    +'<td><input type="text" name="gu_un_new_'+vk+'" placeholder="用户名" style="width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:4px;font-size:12px"></td>'
    +'<td><input type="datetime-local" name="gu_ex_new_'+vk+'" onclick="openDateTimePicker(this)" style="width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:3px 6px;border-radius:4px;font-size:11px"></td>'
    +'<td><label style="display:inline-flex;align-items:center;gap:4px;margin:0;cursor:pointer;white-space:nowrap"><input type="checkbox" name="gu_dis_new_'+vk+'" style="width:auto;accent-color:var(--red)"><span style="font-size:11px;color:var(--dim)">正常</span></label></td>'
    +'<td><label style="display:inline-flex;align-items:center;gap:4px;margin:0;cursor:pointer;white-space:nowrap" title="超级用户：可直连任意方案并借用其真实Key，不受限制策略约束"><input type="checkbox" name="gu_su_new_'+vk+'" style="width:auto;accent-color:var(--accent)"><span style="font-size:11px;color:var(--dim)">常规</span></label></td>'
    +'<td><button type="button" onclick="this.closest(\'tr\').remove()" style="background:#fff2f0;color:var(--red);border:1px solid #f1c8c2;padding:2px 8px;border-radius:4px;cursor:pointer;font-size:11px;white-space:nowrap">删除</button></td>';
  tbody.appendChild(tr);
  SETTINGS.globalUsers[vk]={username:'',expiresAt:'',disabled:false,superUser:false};
  for(const p of SETTINGS.profiles){if(!SETTINGS.profileAssignments[p.suffix])SETTINGS.profileAssignments[p.suffix]={}}
  renderProfileUsers(document.getElementById('userProfileSel').value);
}
// ── 模型别名的结构化行编辑器 ─────────────────────────────────────────────
// 通用别名行 ma_alias_N/ma_model_N/ma_ctx_N；高峰覆盖行 pa_alias_N/pa_model_N。
// 行增删后统一重排索引；允许模型标签实时汇总所有实际模型。
const CW_OPTIONS=[[32768,'32K（32,768）'],[65536,'64K（65,536）'],[128000,'128K（128,000）'],[200000,'200K（200,000）'],[262144,'256K（262,144）'],[400000,'400K（400,000）'],[1048576,'1M（1,048,576）']];
function cwSelectHtml(name,val){return '<select name="'+name+'">'+CW_OPTIONS.map(o=>'<option value="'+o[0]+'"'+(String(o[0])===String(val||128000)?' selected':'')+'>'+o[1]+'</option>').join('')+'</select>'}
function renumberRows(prefix){
  const wrap=prefix==='ma'?document.getElementById('aliasRows'):prefix==='mr'?document.getElementById('rateRows'):prefix==='pmr'?document.getElementById('pointRateRows'):document.getElementById('peakRows');
  const rows=[...wrap.querySelectorAll('.alias-row')];
  rows.forEach((row,i)=>{row.querySelectorAll('[name^="'+prefix+'_"]').forEach(el=>{
    const parts=el.name.split('_');el.name=prefix+'_'+parts[1]+'_'+i;});});
}
function collectAliasRows(){
  return [...document.querySelectorAll('#aliasRows .alias-row')].map(row=>({
    alias:row.querySelector('[name^="ma_alias_"]').value.trim(),
    model:row.querySelector('[name^="ma_model_"]').value.trim(),
  }));
}
function refreshPeakSelects(){
  const names=collectAliasRows().filter(r=>r.alias).map(r=>r.alias);
  document.querySelectorAll('#peakRows .alias-row select[name^="pa_alias_"]').forEach(sel=>{
    const keep=sel.value;sel.innerHTML='<option value="">选择别名…</option>'+names.map(n=>'<option value="'+n+'"'+(n===keep?' selected':'')+'>'+n+'</option>').join('');
    if(keep&&!names.includes(keep))sel.value='';
  });
}
function updateAllowedTags(){
  const models=[...new Set([...document.querySelectorAll('#aliasRows [name^="ma_model_"], #peakRows [name^="pa_model_"]')].map(el=>el.value.trim()).filter(Boolean))];
  const box=document.getElementById('allowedTags');
  box.innerHTML=models.length?models.map(m=>'<span class="m-tag">'+m.replace(/</g,'&lt;')+'</span>').join(''):'<span class="m-empty">暂无——填入别名实际模型后自动生成</span>';
}
function aliasRowEl(alias,model,cw,mm){
  const div=document.createElement('div');div.className='alias-row';
  div.innerHTML='<input type="text" name="ma_alias_0" value="'+String(alias||'').replace(/"/g,'&quot;')+'" placeholder="别名，如 jx-opus" list="stdAliasList">'
    +'<input type="text" name="ma_model_0" value="'+String(model||'').replace(/"/g,'&quot;')+'" placeholder="实际模型，如 glm-5.3">'
    +cwSelectHtml('ma_ctx_0',cw||128000)
    +'<label class="mm-cell" title="勾选=该别名原生支持视觉（图片直通，且可作为图片识别辅助模型）；不勾选=该别名贴图时由网关自动转述">'
    +'<input type="checkbox" name="ma_mm_0"'+(mm!==false?' checked':'')+'>图</label>'
    +'<button type="button" class="row-del" title="删除该行">×</button>';
  div.querySelector('.row-del').onclick=()=>{div.remove();renumberRows('ma');refreshPeakSelects();updateAllowedTags()};
  return div;
}
function peakRowEl(alias,model){
  const div=document.createElement('div');div.className='alias-row peak';
  div.innerHTML='<select name="pa_alias_0"></select>'
    +'<input type="text" name="pa_model_0" value="'+String(model||'').replace(/"/g,'&quot;')+'" placeholder="高峰期实际模型">'
    +'<button type="button" class="row-del" title="删除该行">×</button>';
  div.querySelector('.row-del').onclick=()=>{div.remove();renumberRows('pa');updateAllowedTags()};
  return div;
}
function addAliasRow(presetName){
  const row=aliasRowEl(presetName||'','',128000,true);
  document.getElementById('aliasRows').appendChild(row);
  renumberRows('ma');refreshPeakSelects();updateAllowedTags();
  (presetName?row.querySelector('[name^="ma_model_"]'):row.querySelector('[name^="ma_alias_"]')).focus();
}
function addPeakRow(){document.getElementById('peakRows').appendChild(peakRowEl('',''));renumberRows('pa');refreshPeakSelects();updateAllowedTags()}
// ── Per-model quota rates ────────────────────────────────────────────────────
// Keyed on the REAL model name (what the upstream echoes and what the usage
// tables store), picked from a dropdown of the profile's alias targets so a typo
// cannot silently fall back to the default rate.
function allRateModels(){
  return [...new Set([...document.querySelectorAll('#aliasRows [name^="ma_model_"], #peakRows [name^="pa_model_"]')]
    .map(el=>el.value.trim()).filter(Boolean))].sort();
}
function rateRowEl(model,peak,off){
  const div=document.createElement('div');div.className='alias-row rate';
  div.innerHTML='<select name="mr_model_0"></select>'
    +'<input type="number" name="mr_peak_0" min="0" max="+QUOTA_RATE_MAX+" step="0.05" value="'+(peak==null?'':peak)+'" placeholder="高峰">'
    +'<input type="number" name="mr_off_0" min="0" max="+QUOTA_RATE_MAX+" step="0.05" value="'+(off==null?'':off)+'" placeholder="低谷">'
    +'<span class="rate-eff"></span>'
    +'<button type="button" class="row-del" title="删除该行">×</button>';
  div.querySelector('.row-del').onclick=()=>{div.remove();renumberRows('mr');updateRateRowsHint()};
  div.addEventListener('input',updateRateRowsHint);
  refreshRateSelect(div.querySelector('select[name^="mr_model_"]'),model);
  return div;
}
function refreshRateSelect(sel,want){
  if(!sel)return;
  const keep=want!==undefined?want:sel.value;
  const models=allRateModels();
  sel.innerHTML='<option value="">选择模型…</option>'+models.map(m=>'<option value="'+m.replace(/"/g,'&quot;')+'"'+(m===keep?' selected':'')+'>'+m.replace(/</g,'&lt;')+'</option>').join('');
  // A rate configured for a model no longer referenced by any alias would vanish
  // silently on save; keep it visible and explicitly flagged instead.
  if(keep&&!models.includes(keep)){
    sel.insertAdjacentHTML('beforeend','<option value="'+keep.replace(/"/g,'&quot;')+'">'+keep.replace(/</g,'&lt;')+'（未在别名中引用）</option>');
  }
  sel.value=keep||'';
}
function refreshAllRateSelects(){
  document.querySelectorAll('#rateRows select[name^="mr_model_"]').forEach(sel=>refreshRateSelect(sel));
  document.querySelectorAll('#pointRateRows select[name^="pmr_model_"]').forEach(sel=>refreshRateSelect(sel));
  updateRateRowsHint();
  updatePointRateRowsHint();
}
function addRateRow(model,peak,off){
  document.getElementById('rateRows').appendChild(rateRowEl(model||'',peak,off));
  renumberRows('mr');updateRateRowsHint();
}
// Convenience: one row per model still lacking an explicit rate, prefilled with
// the profile default so the admin edits numbers instead of hunting model names.
function fillAllRateRows(){
  const have=new Set([...document.querySelectorAll('#rateRows select[name^="mr_model_"]')].map(s=>s.value).filter(Boolean));
  const dp=Number(document.getElementById('peakQuotaRateInput').value),
        dof=Number(document.getElementById('offPeakQuotaRateInput').value);
  allRateModels().filter(m=>!have.has(m)).forEach(m=>addRateRow(m,Number.isFinite(dp)?dp:1,Number.isFinite(dof)?dof:1));
}
function pointRateRowEl(model,peak,off){
  const div=document.createElement('div');div.className='alias-row rate';
  div.innerHTML='<select name="pmr_model_0"></select>'
    +'<input type="number" name="pmr_peak_0" min="0" max="+QUOTA_RATE_MAX+" step="0.05" value="'+(peak==null?'':peak)+'" placeholder="留空=1.00">'
    +'<input type="number" name="pmr_off_0" min="0" max="+QUOTA_RATE_MAX+" step="0.05" value="'+(off==null?'':off)+'" placeholder="留空=1.00">'
    +'<span class="rate-eff"></span>'
    +'<button type="button" class="row-del" title="删除该行">×</button>';
  div.querySelector('.row-del').onclick=()=>{div.remove();renumberRows('pmr');updatePointRateRowsHint()};
  div.addEventListener('input',updatePointRateRowsHint);
  refreshRateSelect(div.querySelector('select[name^="pmr_model_"]'),model);
  return div;
}
function addPointRateRow(model,peak,off){
  document.getElementById('pointRateRows').appendChild(pointRateRowEl(model||'',peak,off));
  renumberRows('pmr');updatePointRateRowsHint();
}
function fillAllPointRateRows(){
  const have=new Set([...document.querySelectorAll('#pointRateRows select[name^="pmr_model_"]')].map(s=>s.value).filter(Boolean));
  allRateModels().filter(m=>!have.has(m)).forEach(m=>addPointRateRow(m,null,null));
}
function updatePointRateRowsHint(){
  const el=document.getElementById('pointRateRowsHint');
  if(!el)return;
  const rows=[...document.querySelectorAll('#pointRateRows .alias-row')];
  const peakEl=document.querySelector('input[name="pointPeakRate"]'),offEl=document.querySelector('input[name="pointOffPeakRate"]');
  const rawPeak=peakEl&&peakEl.value.trim()!==''?Number(peakEl.value):1;
  const rawOff=offEl&&offEl.value.trim()!==''?Number(offEl.value):1;
  const dp=Number.isFinite(rawPeak)?rawPeak:1,dof=Number.isFinite(rawOff)?rawOff:1;
  const inPeak=nowInPeakHours(collectPeakHours());
  const priced=new Set();
  rows.forEach(row=>{
    const m=row.querySelector('select[name^="pmr_model_"]').value;
    const p=row.querySelector('[name^="pmr_peak_"]').value,o=row.querySelector('[name^="pmr_off_"]').value;
    const cell=row.querySelector('.rate-eff');
    if(m)priced.add(m);
    if(!m){cell.textContent='未选择模型';cell.style.color='var(--orange)';return}
    const v=inPeak?p:o;
    const eff=v===''?1:Number(v);
    if(!Number.isFinite(eff)){cell.textContent='倍率无效 → 归一为 1.00';cell.style.color='var(--orange)';return}
    cell.textContent='×'+eff+(inPeak?'（高峰）':'（低谷）');
    cell.style.color='var(--dim)';
  });
  const dupes=rows.map(r=>r.querySelector('select[name^="pmr_model_"]').value).filter(Boolean)
    .filter((m,i,arr)=>arr.indexOf(m)!==i);
  if(dupes.length){el.innerHTML='<b style="color:var(--orange)">注意：模型 "'+h(dupes[0])+'" 配置了多行，保存时以最后一行为准</b>';el.style.color='var(--orange)';return}
  const uncovered=allRateModels().filter(m=>!priced.has(m));
  el.innerHTML=(rows.length?'已单独定价 '+priced.size+' 个模型。':'')
    +'留空按 ×1.00。'
    +(uncovered.length?'其余 '+uncovered.length+' 个模型走默认点数倍率（'+(inPeak?'高峰 ×'+dp:'低谷 ×'+dof)+'）：'+uncovered.map(m=>h(m)).join('、'):'全部模型均已单独定价。');
  el.style.color='var(--dim)';
}
function renderPointRateRows(profile){
  const wrap=document.getElementById('pointRateRows');
  if(!wrap)return;
  wrap.innerHTML='';
  Object.entries(profile.pointModelRates||{}).forEach(([m,r])=>wrap.appendChild(pointRateRowEl(m,r.peak,r.offPeak)));
  renumberRows('pmr');updatePointRateRowsHint();
}
function renderRateRows(profile){
  const wrap=document.getElementById('rateRows');
  if(!wrap)return;
  wrap.innerHTML='';
  Object.entries(profile.modelQuotaRates||{}).forEach(([m,r])=>wrap.appendChild(rateRowEl(m,r.peak,r.offPeak)));
  renumberRows('mr');updateRateRowsHint();
}
function updateRateRowsHint(){
  const el=document.getElementById('rateRowsHint');
  if(!el)return;
  const rows=[...document.querySelectorAll('#rateRows .alias-row')];
  const peakEl=document.getElementById('peakQuotaRateInput'),offEl=document.getElementById('offPeakQuotaRateInput');
  const dp=peakEl?Number(peakEl.value):1,dof=offEl?Number(offEl.value):1;
  const inPeak=nowInPeakHours(collectPeakHours());
  // Per-row "current" cell: what a request for that model would cost right now.
  const priced=new Set();
  rows.forEach(row=>{
    const m=row.querySelector('select[name^="mr_model_"]').value;
    const p=Number(row.querySelector('[name^="mr_peak_"]').value),o=Number(row.querySelector('[name^="mr_off_"]').value);
    const cell=row.querySelector('.rate-eff');
    if(m)priced.add(m);
    if(!m){cell.textContent='未选择模型';cell.style.color='var(--orange)';return}
    const eff=inPeak?p:o;
    if(!Number.isFinite(eff)){cell.textContent='倍率无效 → 归一为 1.0';cell.style.color='var(--orange)';return}
    cell.textContent='×'+eff+(inPeak?'（高峰）':'（低谷）');
    cell.style.color='var(--dim)';
  });
  const dupes=rows.map(r=>r.querySelector('select[name^="mr_model_"]').value).filter(Boolean)
    .filter((m,i,arr)=>arr.indexOf(m)!==i);
  if(dupes.length){el.innerHTML='<b style="color:var(--orange)">注意：模型 "'+h(dupes[0])+'" 配置了多行，保存时以最后一行为准</b>';el.style.color='var(--orange)';return}
  const uncovered=allRateModels().filter(m=>!priced.has(m));
  el.innerHTML=(rows.length?'已单独定价 '+priced.size+' 个模型。':'')
    +(uncovered.length?'其余 '+uncovered.length+' 个模型走默认倍率（'+(inPeak?'高峰 ×'+dp:'低谷 ×'+dof)+'）：'+uncovered.map(m=>h(m)).join('、'):'全部模型均已单独定价。');
  el.style.color='var(--dim)';
}
function renderAliasRows(profile){
  const wrap=document.getElementById('aliasRows');wrap.innerHTML='';
  const aliases=profile.modelAliases||{},ctxs=profile.modelContextWindows||{},mms=profile.modelMultimodal||{};
  const names=Object.keys(aliases);
  if(names.length){names.forEach(n=>wrap.appendChild(aliasRowEl(n,aliases[n],ctxs[n]||profile.contextWindow||128000,mms[n]!==false)))}
  else{['jx-fable','jx-opus','jx-haiku','jx-sonnet'].forEach(n=>wrap.appendChild(aliasRowEl(n,'',ctxs[n]||128000,true)))}
  renumberRows('ma');
  const pwrap=document.getElementById('peakRows');pwrap.innerHTML='';
  const peakEntries=Object.entries(profile.peakModelAliases||{});
  peakEntries.forEach(([n,m])=>pwrap.appendChild(peakRowEl(n,m)));
  renumberRows('pa');refreshPeakSelects();
  // refreshPeakSelects rebuilds each select's options; now restore the saved
  // alias choice per row (row order matches peakEntries order). A stale name
  // not among the defined aliases gets an explicitly marked option so it is
  // visible rather than silently dropped.
  pwrap.querySelectorAll('.alias-row').forEach((row,i)=>{
    const sel=row.querySelector('select[name^="pa_alias_"]');
    if(sel&&peakEntries[i]){
      const want=peakEntries[i][0];
      if(want&&![...sel.options].some(o=>o.value===want)){
        sel.insertAdjacentHTML('beforeend','<option value="'+want.replace(/"/g,'&quot;')+'">'+want.replace(/</g,'&lt;')+'（未在通用别名中定义）</option>');
      }
      sel.value=want;
    }
  });
  refreshBridgeSelect(profile);
  renderRateRows(profile);
  renderPointRateRows(profile);
  updateAllowedTags();
}
// Rebuild the image-bridge helper-model dropdown from the profile's multimodal
// aliases, keeping the current selection when still valid.
function refreshBridgeSelect(profile){
  const sel=document.getElementById('imgBridgeModel');
  if(!sel)return;
  const aliases=profile.modelAliases||{},mms=profile.modelMultimodal||{};
  // Seed from THIS profile's saved helper, not the DOM's current value. The page
  // renders the select for the default profile, then repopulates it per-profile on
  // switch; reading sel.value here would carry the previous/default profile's model
  // over (blank or stale) instead of the one the edited profile actually stores.
  const keep=(profile.imageBridge&&profile.imageBridge.model)||'';
  const options=Object.keys(aliases).filter(a=>mms[a]!==false).map(a=>'<option value="'+String(aliases[a]).replace(/"/g,'&quot;')+'"'+(String(aliases[a])===keep?' selected':'')+'>'+a+' → '+String(aliases[a]).replace(/</g,'&lt;')+'</option>').join('');
  sel.innerHTML='<option value="">未选择</option>'+options;
  if(keep&&![...sel.options].some(o=>o.value===keep))sel.value='';
  else sel.value=keep;
}
// ─── 方案组调度（预先排列多套方案组 + 按星期几/时段自动切换） ────────────────────
// **服务端一个实现，前端只渲染与提交**：命中的规则、下次切换时刻、各组健康告警全部来自
// GET /api/schedule（首屏来自 SETTINGS.schedule，服务端跑的是同一个函数）。前端不复刻
// 任何匹配逻辑 —— 两份判定必然漂移，现成的教训就是 nowInPeakHours 与 isInPeakHours 各写了一份。
const SCHED_PROTOS=['anthropic','responses'];
const SCHED_PROTO_LABEL={anthropic:'Anthropic',responses:'OpenAI'};
const SCHED_BASE='@base';   // 必须与 lib/schedule.mjs 的 BASE_GROUP_TOKEN 一致
// 星期复选框按周一开头排列（中文习惯），值仍是 0=周日…6=周六，与 config 同一口径。
const SCHED_DAY_ORDER=[1,2,3,4,5,6,0];
// min-width:0/max-width:100% 是防溢出的硬约束：下拉的固有宽度由**最长的 option** 决定，
// 而组名是用户输入（最长 24 字）。没有它，一个长组名会把整行顶出去，在窄屏上变成横向滚动。
const SCHED_SEL_STYLE='width:auto;min-width:0;max-width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:3px 6px;border-radius:4px;font-size:12px';
let schedState=(SETTINGS.schedule&&SETTINGS.schedule.protocols)||{};
// 调度正在接管某协议（active 指向命名组）时，侧栏 dock 的基础组编辑器被只读提示替换。
// 编辑器 DOM 仍是服务端渲染那份，状态翻回来时直接撤掉 hidden，无需重建。
// 切换只翻转 [hidden]，不能用 .sidebar-global[data-proto] 选择器定位编辑器 ——
// 提示块同名同属性会一起命中；也不能给 .sidebar-global 加 display: CSS（会压过 [hidden]）。
function schedDockSteers(proto){
  var st=schedState[proto],a=st&&st.active;
  return !!(a&&a.group&&a.group!==SCHED_BASE);
}
function applyScheduleDockState(){
  SCHED_PROTOS.forEach(function(proto){
    var on=schedDockSteers(proto);
    var hint=document.getElementById('schedDockHint-'+proto);
    var list=document.getElementById(proto==='responses'?'responsesGroupList':'defaultGroupList');
    var editor=list?list.closest('.sidebar-global'):null;
    if(hint){
      hint.hidden=!on;
      if(on){
        // 组名与来源分两个 span：标题只留固定短语，长的摘要放在会换行的说明行里。
        var a=schedState[proto].active,
            gt=document.getElementById('schedDockHintText-'+proto),
            st2=document.getElementById('schedDockHintSrc-'+proto);
        if(gt)gt.textContent=a.group||'';
        if(st2)st2.textContent=a.source==='manual'?'手动指定':(a.ruleSummary||'调度规则');
      }
    }
    if(editor)editor.hidden=on;
  });
}
let schedGroups={};   // proto → { 组名: [方案名...] }：提交前的编辑副本
let schedDirty={};    // proto → 规则表有未保存的重排；此时不回显「命中」徽章，免得张冠李戴
function schedProfileByName(n){return (SETTINGS.profiles||[]).filter(function(p){return p.name===n})[0]||null}
function schedProfilesOf(proto){return (SETTINGS.profiles||[]).filter(function(p){return p.protocol===proto&&p.configured})}
function schedBillingLabel(p){
  if(!p)return '方案已不存在';
  return p.billingType==='coding_plan'?'Coding Plan':p.billingType==='token_plan'?'Token Plan':'按量计费';
}
function schedOpts(vals,sel,labelOf){return vals.map(function(v){
  return '<option value="'+h(v)+'"'+(v===sel?' selected':'')+'>'+h(labelOf?labelOf(v):v)+'</option>'}).join('')}
function schedHourOpts(sel){var o='';for(var i=0;i<24;i++){var v=String(i).padStart(2,'0');o+='<option value="'+v+'"'+(v===sel?' selected':'')+'>'+v+'</option>'}return o}
function schedMinOpts(sel){var o='';for(var i=0;i<60;i++){var v=String(i).padStart(2,'0');o+='<option value="'+v+'"'+(v===sel?' selected':'')+'>'+v+'</option>'}return o}
// 规则的紧凑标签。**只用于告警文案**：哪条命中由服务端算，这里只把行内控件回显一遍，
// 所以 describeRuleDays 算错也只是标签难看，不会让人误判路由。
function schedRuleLabel(r){
  var allDay=r.start===null||r.end===null||r.start===undefined||r.end===undefined;
  return describeRuleDays(r.days)+' '+(allDay?'全天':(r.start+'-'+r.end))+' → '+(r.group===SCHED_BASE?'默认方案组':r.group);
}
function schedGroupOptions(proto,sel){
  // 标签故意短：option 文本决定 select 的固有宽度，把基础组成员链写进标签会让这个下拉
  // 宽到 438px，窄屏下直接顶穿整行。顺序在「当前生效」条与侧栏基础组编辑器里已经写全了。
  var names=Object.keys(schedGroups[proto]||{});
  return '<option value="'+SCHED_BASE+'"'+(sel===SCHED_BASE?' selected':'')+'>'+h('默认方案组（基础组）')+'</option>'
    +schedOpts(names,sel);
}
function schedLoadDraft(){
  schedGroups={};schedDirty={};
  SCHED_PROTOS.forEach(function(proto){
    var st=schedState[proto]||{},g={};
    Object.keys(st.groups||{}).forEach(function(n){g[n]=(st.groups[n].members||[]).slice()});
    schedGroups[proto]=g;
    schedDirty[proto]=false;
  });
}
// 保存成功后**就地生效**，不再整页重载：/api/schedule 的五个写接口回的都是
// `{ok:true, ...buildScheduleState()}`（与 GET /api/schedule 同源），采纳服务端状态后只重画
// 刚刚保存过的那一个协议块即可。此前每存一次都要 location.reload()：设置页是服务端一次
// 渲染的整页 HTML（成员多时有几百 KB），而且会把页面上**其它没保存的编辑一起冲掉**。
// 只重画 proto 这一块：另一个协议的规则表 / 组卡片（可能正在编辑）原样留着。
function schedAdoptSaved(data,proto){
  if(data&&data.protocols)schedState=data.protocols;
  schedLoadDraft();
  renderScheduleProto(proto);
  applyScheduleDockState();   // 侧栏「方案组调度生效中」提示跟着更新
}
function openPlanScheduleView(){
  const form=document.getElementById('settingsForm');
  hideAllSecondaryViews();
  form.hidden=true;
  const view=document.getElementById('planScheduleView');
  view.hidden=false;view.setAttribute('aria-hidden','false');
  document.getElementById('planScheduleNav').classList.add('active');
  schedLoadDraft();
  SCHED_PROTOS.forEach(renderScheduleProto);
  updateScheduleStatus();
}
function renderScheduleProto(proto){
  const st=schedState[proto];
  if(!st){   // 服务端生成调度状态失败时给一句人话，而不是留一片空白
    document.getElementById('schedGroups-'+proto).innerHTML='<div class="note">调度状态不可用（服务端生成失败），请查看服务端日志。</div>';
    document.getElementById('schedRules-'+proto).innerHTML='';
    document.getElementById('schedOverridePick-'+proto).innerHTML='';
    return;
  }
  renderScheduleOverridePick(proto);
  renderScheduleGroups(proto);
  renderScheduleRules(proto,st.rules||[]);
  renderScheduleStatus(proto);
}
// ── 手动指定（决策④：允许临时覆盖，到下一个时间边界自动收回）──
function renderScheduleOverridePick(proto){
  const box=document.getElementById('schedOverridePick-'+proto);
  if(!box)return;
  box.innerHTML='<label style="color:var(--dim);margin:0">手动指定</label>'
    +'<select id="schedOverrideSel-'+proto+'" style="'+SCHED_SEL_STYLE+'">'+schedGroupOptions(proto,'')+'</select>'
    +'<button type="button" class="btn btn-outline btn-sm" onclick="scheduleSetOverride(\''+proto+'\')">指定</button>'
    +'<span class="note" style="margin:0">覆盖当前调度，到下一个时间边界自动收回（见下方「下次切换」）；也可用 <code>/api/schedule</code> 读到当前是否处于手动指定。</span>';
}
// ── 命名方案组 ──
function renderScheduleGroups(proto){
  const box=document.getElementById('schedGroups-'+proto);
  if(!box)return;
  const names=Object.keys(schedGroups[proto]||{});
  if(!names.length){
    box.innerHTML='<div class="note">还没有命名方案组。规则可以指向命名组，也可以指向侧栏基础组，所以这不是必填的 —— 没有命名组时调度等于「按时间重排基础组」之外什么都没发生。</div>';
    return;
  }
  box.innerHTML=names.map(function(name,gi){return schedGroupCardHtml(proto,gi,name,schedGroups[proto][name])}).join('');
}
function schedGroupCardHtml(proto,gi,name,members){
  const rows=members.length?members.map(function(m,mi){
    const p=schedProfileByName(m);
    const nav=function(label,d,dis){return '<button type="button" class="btn btn-outline btn-sm" onclick="scheduleMoveMember(\''+proto+'\','+gi+','+mi+','+d+')"'+(dis?' disabled':'')+'>'+label+'</button>'};
    // 每一行都可以按住拖动排序；不想拖的用「置顶」一键挪到组头（+↑/↓ 微调）。
    return '<div class="group-item sched-row" draggable="true" data-mi="'+mi+'"'
      +' ondragstart="schedDragStart(event,'+mi+')" ondragover="schedDragOver(event,'+mi+')"'
      +' ondrop="schedDrop(event,'+mi+')" ondragend="schedDragEnd()"'
      +' title="按住这一行拖动可调整顺序（也可以点「置顶」直接挪到第一位）"'
      +' style="display:flex;align-items:center;gap:8px;padding:5px 8px;border:1px solid var(--border);border-radius:6px;margin-bottom:5px">'
      +'<span class="sched-grip" aria-hidden="true">⋮⋮</span>'
      +'<span style="color:var(--blue);font-weight:600;min-width:20px">'+(mi+1)+'</span>'
      +'<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+h(m)+' <span style="color:var(--dim);font-size:11px">'+h(schedBillingLabel(p))+'</span></span>'
      +nav('↑',-1,mi===0)+nav('↓',1,mi===members.length-1)
      +'<button type="button" class="btn btn-outline btn-sm" onclick="scheduleMoveMemberTo(\''+proto+'\','+gi+','+mi+',0)"'+(mi===0?' disabled':'')+' title="移到第一位（组头）">置顶</button>'
      +'<button type="button" class="btn btn-outline btn-sm" onclick="scheduleRemoveMember(\''+proto+'\','+gi+','+mi+')">移出</button></div>';
  }).join(''):'<div class="note" style="margin:0 0 6px;color:var(--orange)">此组没有有效成员 —— 命中它的规则会被跳过（继续往下找），侧栏基础组不受影响。</div>';
  const addable=schedProfilesOf(proto).map(function(p){return p.name}).filter(function(n){return members.indexOf(n)<0});
  // 两种情况都让「加入」消失，但原因不同：一个是本协议压根没有可用方案，一个是**都已经在组里**
  // （本协议只有 3 个方案、组里恰好是这 3 个时最常见）。同一句话会让人以为方案丢了。
  const noneLeft=schedProfilesOf(proto).length===0?'本协议下没有可加入的方案':'本协议下的方案都已在此组中';
  const addRow=addable.length
    ?'<select data-sadd style="'+SCHED_SEL_STYLE+'">'+schedOpts(addable,'')+'</select>'
      +'<button type="button" class="btn btn-outline btn-sm" onclick="scheduleAddMember(\''+proto+'\','+gi+')">加入</button>'
    :'<span class="note" style="margin:0">'+noneLeft+'</span>';
  return '<div data-sgi="'+gi+'" data-proto="'+h(proto)+'" style="border:1px solid var(--border);border-radius:6px;padding:10px 12px;margin-bottom:10px;background:var(--surface)">'
    +'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">'
    +'<div style="min-width:0"><b style="font-size:13px">'+h(name)+'</b> <span class="note" style="margin:0">'+members.length+' 个方案'+(members.length?' · 组头 '+h(members[0]):'')+'</span></div>'
    +'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">'+addRow
    +'<button type="button" class="btn btn-outline btn-sm" onclick="scheduleRenameGroup(\''+proto+'\','+gi+')">重命名</button>'
    +'<button type="button" class="btn btn-danger btn-sm" onclick="scheduleDeleteGroup(\''+proto+'\','+gi+')">删除</button>'
    +'</div></div>'
    +rows
    +'</div>';
}
function schedCopyGroups(proto){
  var out={},g=schedGroups[proto]||{};
  Object.keys(g).forEach(function(n){out[n]=g[n].slice()});
  return out;
}
async function schedSaveGroups(proto,next,okMsg){
  let r,data;
  try{
    r=await fetch('/api/schedule/groups',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),
      body:JSON.stringify({protocol:proto,groups:next})});
    data=await r.json().catch(function(){return {}});
  }catch(err){alert('保存失败: '+err.message);return}
  if(!r.ok){
    // 服务端拒绝就**弹回服务端的状态**，绝不让界面留着一次没生效的改动 ——
    // 决策⑦（删被引用的组）就靠这条路径给出人话的拒绝理由。
    alert('保存失败: '+(data&&data.error?data.error:r.status));
    schedLoadDraft();renderScheduleProto(proto);
    return;
  }
  schedAdoptSaved(data,proto);
  toast(okMsg);
}
function scheduleToggleAddGroup(proto){
  const box=document.getElementById('schedGroupCreate-'+proto);
  if(!box)return;
  if(box.innerHTML){box.innerHTML='';return}
  const addable=schedProfilesOf(proto).map(function(p){return p.name});
  if(!addable.length){alert('本协议下还没有可用方案，先到方案编辑页配置好方案再建组。');return}
  box.innerHTML='<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:9px 11px;border:1px dashed var(--border);border-radius:6px">'
    +'<input type="text" id="schedNewGroupName-'+proto+'" placeholder="组名，如：周末（最多 24 字）" maxlength="24" style="width:220px;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:5px 9px;border-radius:5px;font-size:12px">'
    +'<span style="color:var(--dim);font-size:12px">第一个方案</span>'
    +'<select id="schedNewGroupHead-'+proto+'" style="'+SCHED_SEL_STYLE+'">'+schedOpts(addable,'')+'</select>'
    +'<button type="button" class="btn btn-primary btn-sm" onclick="scheduleCreateGroup(\''+proto+'\')">创建</button>'
    +'<button type="button" class="btn btn-outline btn-sm" onclick="scheduleToggleAddGroup(\''+proto+'\')">取消</button>'
    +'<span class="note" style="margin:0">方案组至少要有 1 个方案，所以创建时必须给出第一个；其余成员创建后随时增删。</span></div>';
  const inp=document.getElementById('schedNewGroupName-'+proto);
  if(inp)inp.focus();
}
function scheduleCreateGroup(proto){
  const inp=document.getElementById('schedNewGroupName-'+proto),sel=document.getElementById('schedNewGroupHead-'+proto);
  const name=(inp?inp.value:'').trim();
  if(!name){alert('请填写方案组名称');return}
  const head=sel?sel.value:'';
  if(!head){alert('请选择第一个方案');return}
  const next=schedCopyGroups(proto);
  if(next[name]){alert('方案组「'+name+'」已存在');return}
  if(name.charAt(0)==='@'){alert('方案组名称不能以 @ 开头（@base 是保留字）');return}
  next[name]=[head];
  schedSaveGroups(proto,next,'方案组「'+name+'」已创建');
}
function scheduleRenameGroup(proto,gi){
  const names=Object.keys(schedGroups[proto]||{}),name=names[gi];
  if(!name)return;
  const to=prompt('新的方案组名称（引用它的时间规则会一起改写）',name);
  if(to===null)return;
  const nn=to.trim();
  if(!nn||nn===name)return;
  let r2,data;
  fetch('/api/schedule/groups/rename',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({protocol:proto,name:name,to:nn})})
    .then(function(r){r2=r;return r.json().catch(function(){return {}})})
    .then(function(d){
      data=d;
      if(!r2.ok){alert('重命名失败: '+(data&&data.error?data.error:r2.status));return}
      schedAdoptSaved(data,proto);
      toast('方案组已重命名为「'+nn+'」');
    })
    .catch(function(err){alert('重命名失败: '+err.message)});
}
function scheduleDeleteGroup(proto,gi){
  const names=Object.keys(schedGroups[proto]||{}),name=names[gi];
  if(!name)return;
  if(!confirm('确定删除方案组「'+name+'」？正被时间规则引用的组会被服务端拒绝，请先修改规则。'))return;
  fetch('/api/schedule/groups/delete',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({protocol:proto,name:name})})
    .then(function(r){return r.json().catch(function(){return {}}).then(function(d){
      if(!r.ok){alert('删除失败: '+(d&&d.error?d.error:r.status));return}
      schedAdoptSaved(d,proto);
      toast('方案组「'+name+'」已删除');
    })})
    .catch(function(err){alert('删除失败: '+err.message)});
}
function scheduleAddMember(proto,gi){
  const card=document.querySelector('#schedGroups-'+proto+' [data-sgi="'+gi+'"]');
  const sel=card&&card.querySelector('select[data-sadd]');
  const name=Object.keys(schedGroups[proto]||{})[gi];
  if(!card||!sel||!sel.value||!name)return;
  const next=schedCopyGroups(proto);
  if(next[name].indexOf(sel.value)>=0)return;
  next[name].push(sel.value);
  schedSaveGroups(proto,next,'已把「'+sel.value+'」加入方案组「'+name+'」');
}
function scheduleRemoveMember(proto,gi,mi){
  const name=Object.keys(schedGroups[proto]||{})[gi];
  const members=name?(schedGroups[proto][name]||[]):[];
  const member=members[mi];
  if(!name||!member)return;
  const next=schedCopyGroups(proto);
  next[name]=next[name].filter(function(x){return x!==member});
  schedSaveGroups(proto,next,'已把「'+member+'」移出方案组「'+name+'」');
}
function scheduleMoveMember(proto,gi,mi,d){
  const name=Object.keys(schedGroups[proto]||{})[gi];
  const members=name?(schedGroups[proto][name]||[]):[];
  const j=mi+d;
  if(!name||j<0||j>=members.length)return;
  scheduleMoveMemberTo(proto,gi,mi,j);
}
// 把第 from 项挪到第 to 项（0 = 组头）。「置顶」按钮与拖动排序都走这里，保证两种操作同一条保存路径。
function schedReorderList(arr,from,to){
  const a=arr.slice();
  const x=a.splice(from,1)[0];
  a.splice(to,0,x);
  return a;
}
// 拖动落点的目标下标：over 是鼠标所在行，after 表示落在该行下半部分（= 插到它后面）。
function schedDropTargetIndex(from,over,after){
  const to=after?over+1:over;
  // 往后拖时目标下标要 -1：源项先被摘掉，后面的项整体前移一位。
  return to>from?to-1:to;
}
function scheduleMoveMemberTo(proto,gi,from,to){
  const name=Object.keys(schedGroups[proto]||{})[gi];
  const members=name?(schedGroups[proto][name]||[]):[];
  if(!name||from<0||from>=members.length)return;
  const j=Math.max(0,Math.min(members.length-1,to));
  if(j===from)return;
  const next=schedCopyGroups(proto);
  const arr=schedReorderList(next[name],from,j);
  next[name]=arr;
  schedSaveGroups(proto,next,'方案组「'+name+'」顺序已更新（'+members[from]+' → 第 '+(j+1)+' 位）');
}
// ── 拖动排序（HTML5 drag & drop；不用拖也能用「置顶」+↑/↓）──
var schedDrag=null;
function schedClearDropMarks(){
  Array.prototype.forEach.call(document.querySelectorAll('.sched-row'),function(el){
    el.classList.remove('dragging','drop-before','drop-after');
  });
}
function schedDragStart(ev,mi){
  const row=ev.currentTarget;
  const card=row&&row.closest?row.closest('[data-sgi]'):null;
  if(!card)return;
  schedDrag={proto:card.getAttribute('data-proto'),gi:Number(card.getAttribute('data-sgi')),from:mi};
  row.classList.add('dragging');
  try{ev.dataTransfer.effectAllowed='move';ev.dataTransfer.setData('text/plain',String(mi))}catch(e){}
}
function schedDragOver(ev,mi){
  if(!schedDrag)return;
  ev.preventDefault();
  try{ev.dataTransfer.dropEffect='move'}catch(e){}
  const row=ev.currentTarget,box=row.getBoundingClientRect();
  const after=(ev.clientY-box.top)>box.height/2;
  schedClearDropMarks();
  row.classList.add(after?'drop-after':'drop-before');
}
function schedDrop(ev,mi){
  if(!schedDrag)return;
  ev.preventDefault();
  const row=ev.currentTarget,box=row.getBoundingClientRect();
  const after=(ev.clientY-box.top)>box.height/2;
  const st=schedDrag;
  schedDrag=null;
  schedClearDropMarks();
  scheduleMoveMemberTo(st.proto,st.gi,st.from,schedDropTargetIndex(st.from,mi,after));
}
function schedDragEnd(){schedDrag=null;schedClearDropMarks()}
// ── 时间规则 ──
function renderScheduleRules(proto,rules){
  const box=document.getElementById('schedRules-'+proto);
  if(!box)return;
  const rows=(rules||[]).map(function(r,i){return schedRuleRowHtml(proto,i,r)}).join('');
  box.innerHTML=(rows||'<div class="note">暂无规则 —— 未命中任何规则时用侧栏基础组的顺序，与未配置调度时完全一致。</div>')
    +'<div style="display:flex;justify-content:flex-end;margin-top:8px">'
    +'<button type="button" class="btn btn-primary btn-sm" onclick="scheduleSaveRules(\''+proto+'\')">保存「'+h(SCHED_PROTO_LABEL[proto])+'」规则</button></div>';
}
function schedRuleRowHtml(proto,i,r){
  const days=Array.isArray(r.days)?r.days:[];
  const allDay=r.start===null||r.end===null||r.start===undefined||r.end===undefined;
  const start=allDay?'09:00':r.start,end=allDay?'13:00':r.end;
  const sh=String(start).slice(0,2),sm=String(start).slice(3,5),eh=String(end).slice(0,2),em=String(end).slice(3,5);
  const boxStyle='display:inline-flex;align-items:center;gap:3px;cursor:pointer;font-weight:400;margin:0;white-space:nowrap';
  const dayBoxes=SCHED_DAY_ORDER.map(function(d){
    return '<label style="'+boxStyle+'"><input type="checkbox" class="sr-day" data-day="'+d+'"'+(days.indexOf(d)>=0?' checked':'')
      +' onchange="scheduleMarkDirty(\''+proto+'\')" style="width:auto;accent-color:var(--accent)">'+h(RULE_DAY_NAMES[d])+'</label>';
  }).join('');
  const nav=function(label,d,dis){return '<button type="button" class="btn btn-outline btn-sm" onclick="scheduleMoveRule(\''+proto+'\','+i+','+d+')"'+(dis?' disabled':'')+'>'+label+'</button>'};
  const timeSel='<select class="sr-sh" style="'+SCHED_SEL_STYLE+'"'+(allDay?' disabled':'')+' onchange="scheduleMarkDirty(\''+proto+'\')">'+schedHourOpts(sh)+'</select>'
    +'<select class="sr-sm" style="'+SCHED_SEL_STYLE+'"'+(allDay?' disabled':'')+' onchange="scheduleMarkDirty(\''+proto+'\')">'+schedMinOpts(sm)+'</select>'
    +'<span style="color:var(--dim)">至</span>'
    +'<select class="sr-eh" style="'+SCHED_SEL_STYLE+'"'+(allDay?' disabled':'')+' onchange="scheduleMarkDirty(\''+proto+'\')">'+schedHourOpts(eh)+'</select>'
    +'<select class="sr-em" style="'+SCHED_SEL_STYLE+'"'+(allDay?' disabled':'')+' onchange="scheduleMarkDirty(\''+proto+'\')">'+schedMinOpts(em)+'</select>';
  return '<div class="sched-rule" data-sri="'+i+'" style="border:1px solid var(--border);border-radius:6px;padding:9px 11px;margin-bottom:8px;font-size:12px;background:var(--surface)">'
    +'<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">'
    +'<b style="color:var(--dim);min-width:20px">'+(i+1)+'</b>'
    +'<label style="'+boxStyle+'"><input type="checkbox" class="sr-on"'+(r.enabled===false?'':' checked')
    +' onchange="scheduleMarkDirty(\''+proto+'\')" style="width:auto;accent-color:var(--accent)">启用</label>'
    +'<span style="display:inline-flex;gap:8px;flex-wrap:wrap">'+dayBoxes+'</span>'
    +'<label style="'+boxStyle+'"><input type="checkbox" class="sr-allday"'+(allDay?' checked':'')
    +' onchange="scheduleToggleAllDay(this)" style="width:auto;accent-color:var(--accent)">全天</label>'
    +timeSel
    +'<span style="color:var(--dim)">生效组</span>'
    +'<select class="sr-group" style="'+SCHED_SEL_STYLE+'" onchange="scheduleMarkDirty(\''+proto+'\')">'+schedGroupOptions(proto,r.group)+'</select>'
    +'<span class="sr-match" style="font-size:11px"></span>'
    +'<span style="margin-left:auto;display:flex;gap:4px">'+nav('↑',-1,i===0)+nav('↓',1,false)
    +'<button type="button" class="btn btn-outline btn-sm" onclick="scheduleRemoveRule(\''+proto+'\','+i+')">删除</button></span>'
    +'</div></div>';
}
// 「全天」勾上就禁用时段下拉：截断的时段比禁用控件更容易被误读成「已生效的 09:00-13:00」。
function scheduleToggleAllDay(cb){
  const row=cb.closest('.sched-rule');
  if(!row)return;
  row.querySelectorAll('.sr-sh,.sr-sm,.sr-eh,.sr-em').forEach(function(s){s.disabled=cb.checked});
  const proto=(row.closest('[data-sched-proto]')||{}).dataset.schedProto;
  if(proto)scheduleMarkDirty(proto);
}
function scheduleMarkDirty(proto){
  schedDirty[proto]=true;
  document.querySelectorAll('#schedRules-'+proto+' .sr-match').forEach(function(b){b.textContent='未保存';b.style.color='var(--dim)'});
}
function scheduleCollectRules(proto){
  const rows=document.querySelectorAll('#schedRules-'+proto+' .sched-rule');
  return Array.prototype.map.call(rows,function(row){
    const days=[];
    row.querySelectorAll('.sr-day').forEach(function(cb){if(cb.checked)days.push(parseInt(cb.dataset.day,10))});
    const q=function(k){const s=row.querySelector('.sr-'+k);return s?s.value:''};
    const rule={days:days,start:null,end:null,group:q('group')};
    if(!row.querySelector('.sr-allday').checked)rule.start=q('sh')+':'+q('sm'),rule.end=q('eh')+':'+q('em');
    if(!row.querySelector('.sr-on').checked)rule.enabled=false;
    return rule;
  });
}
function scheduleAddRule(proto){
  const r=scheduleCollectRules(proto);
  const names=Object.keys(schedGroups[proto]||{});
  r.push({days:[1,2,3,4,5],start:'09:00',end:'13:00',group:names.length?names[0]:SCHED_BASE});
  schedDirty[proto]=true;
  renderScheduleRules(proto,r);
}
function scheduleRemoveRule(proto,i){
  const r=scheduleCollectRules(proto);
  r.splice(i,1);
  schedDirty[proto]=true;
  renderScheduleRules(proto,r);
}
function scheduleMoveRule(proto,i,d){
  const r=scheduleCollectRules(proto);
  const j=i+d;
  if(j<0||j>=r.length)return;
  const x=r.splice(i,1)[0];
  r.splice(j,0,x);
  schedDirty[proto]=true;
  renderScheduleRules(proto,r);
}
async function scheduleSaveRules(proto){
  const rules=scheduleCollectRules(proto);
  let r,data;
  try{
    r=await fetch('/api/schedule/rules',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),
      body:JSON.stringify({protocol:proto,rules:rules})});
    data=await r.json().catch(function(){return {}});
  }catch(err){alert('保存失败: '+err.message);return}
  if(!r.ok){alert('保存失败: '+(data&&data.error?data.error:r.status));return}
  schedAdoptSaved(data,proto);
  toast(SCHED_PROTO_LABEL[proto]+'时间规则已保存（'+rules.length+' 条，自上而下首条命中胜）');
}
async function scheduleSetOverride(proto){
  const sel=document.getElementById('schedOverrideSel-'+proto);
  if(!sel)return;
  const label=sel.options[sel.selectedIndex]?sel.options[sel.selectedIndex].textContent:sel.value;
  if(!confirm('把「'+label+'」指定为当前生效组？它会在下一个时间边界自动收回。'))return;
  await schedPostOverride(proto,sel.value,'手动指定已生效');
}
async function scheduleClearOverride(proto){
  await schedPostOverride(proto,null,'已取消手动指定');
}
async function schedPostOverride(proto,group,okMsg){
  let r,data;
  try{
    r=await fetch('/api/schedule/override',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),
      body:JSON.stringify({protocol:proto,group:group,action:group?'set':'clear'})});
    data=await r.json().catch(function(){return {}});
  }catch(err){alert('操作失败: '+err.message);return}
  if(!r.ok){alert('操作失败: '+(data&&data.error?data.error:r.status));return}
  schedAdoptSaved(data,proto);
  toast(okMsg);
}
// ── 状态回显（30s 轮询 + 打开视图时立即一次）──
// **只改横幅、告警与「命中」徽章，绝不重建输入控件** —— 重建会把用户正在编辑的规则表抹掉。
async function updateScheduleStatus(){
  let r,data;
  try{
    r=await fetch('/api/schedule',{headers:csrfHeaders({})});
    data=await r.json();
  }catch(e){return}   // 轮询失败保持上一次的显示：调度本身不受影响，不值得打断用户
  if(!r.ok||!data||!data.protocols)return;
  schedState=data.protocols;
  SCHED_PROTOS.forEach(function(proto){if(document.getElementById('schedActive-'+proto))renderScheduleStatus(proto)});
  // dock 不依赖调度视图存在，无条件刷新 —— #schedActive-* 只在调度视图里才有。
  applyScheduleDockState();
}
function renderScheduleStatus(proto){
  const st=schedState[proto];
  if(!st)return;
  // ① 当前生效：这一条是「默认入口」徽章在规则生效期间会误导人的唯一补丁，必须写清组头。
  const el=document.getElementById('schedActive-'+proto);
  if(el){
    const a=st.active||{};
    const baseLabel='基础组（侧栏「'+(proto==='responses'?'OpenAI 方案组':'默认方案组')+'」）';
    const gname=a.group===SCHED_BASE?baseLabel:(a.group||'（未知）');
    let line='<b>当前生效：'+h(gname)+'</b>（'+h((a.members||[]).join(' → ')||'无成员')+'）';
    if(a.source==='manual')line+=' <span style="color:var(--orange)">手动指定覆盖中</span>';
    else if(a.source==='rule')line+=' · 规则「'+h(a.ruleSummary||'')+'」';
    else line+=' · 无规则命中';
    if(st.next){
      line+='<br>下次切换：'+h(st.next.at)
        +(st.next.reason==='override_expire'?' 手动指定到期，按规则重新判定':' → '+h(st.next.group===SCHED_BASE?'基础组':st.next.group));
    }
    line+='<br><span style="color:var(--dim)">组头（failover 首选）：'+h(a.head||'无')+' · 规则表 '+(st.rules||[]).length+' 条</span>';
    el.innerHTML=line;
  }
  // ② 手动指定横幅：到点自动收回这件事必须看得见，否则用户不知道它已经过期了
  const ov=document.getElementById('schedOverride-'+proto),ovt=document.getElementById('schedOverrideText-'+proto);
  if(ov&&ovt){
    if(st.override){
      ov.style.display='flex';
      ovt.innerHTML='<b>手动指定：'+h(st.override.group===SCHED_BASE?'基础组':st.override.group)+'</b>（覆盖调度规则）· '+h(st.override.untilLabel)+' 自动收回'
        +(st.override.by?' · 由 '+h(st.override.by)+' 指定':'');
    }else{ov.style.display='none';ovt.textContent=''}
  }
  // ③ 配置健康度：空组与永不生效的规则都点名说出来，不静默
  const hl=document.getElementById('schedHealth-'+proto);
  if(hl){
    const hh=st.health||{},msgs=[];
    (hh.emptyGroups||[]).forEach(function(n){msgs.push('方案组「'+h(n)+'」没有有效成员')});
    (hh.inertRules||[]).forEach(function(x){
      const rule=(st.rules||[])[x.index];
      msgs.push('第 '+(x.index+1)+' 条规则'+(rule?'（'+h(schedRuleLabel(rule))+'）':'')
        +(x.reason==='empty_group'?'指向的方案组为空，求值时会被跳过':'引用的方案组不存在，永不生效'));
    });
    hl.innerHTML=msgs.length?'<b style="color:var(--orange)">注意：'+msgs.join('；')+'</b>':'';
  }
  // ④ 逐行「命中」：由服务端算好，前端只回显。规则表有未保存的重排时不回显（下标会对不上）。
  const rows=document.querySelectorAll('#schedRules-'+proto+' .sched-rule');
  if(schedDirty[proto])return;
  const matched=st.ruleMatched||[];
  Array.prototype.forEach.call(rows,function(row,i){
    const badge=row.querySelector('.sr-match');
    if(!badge)return;
    if(matched[i]){badge.textContent='当前命中';badge.style.color='var(--green)'}
    else{badge.textContent=''}
  });
}
// 30s 轮询不再局限于调度视图打开时：侧栏 dock 的「调度生效中」提示也依赖这份状态，
// 设置页停在方案表单上跨过时间边界时，侧栏要自己变回基础组编辑器。
// 页面隐藏时暂停(后台标签不再持续打满出网),切回可见立刷一次。
setInterval(function(){
  if(!document.hidden)updateScheduleStatus();
},30000);
document.addEventListener('visibilitychange',function(){if(!document.hidden)updateScheduleStatus()});
// Editing an alias's target model changes the set of models the rate rows can
// point at, so keep those dropdowns in sync with every keystroke.
document.getElementById('aliasRows').addEventListener('input',()=>{refreshPeakSelects();updateAllowedTags();refreshAllRateSelects()});
document.getElementById('peakRows').addEventListener('input',()=>{updateAllowedTags();refreshAllRateSelects()});
// Init LAST: editProfile/switchProtoTab assign let-declared module state
// (editingProfileName), so running this any earlier throws a TDZ ReferenceError
// and leaves the alias rows unrendered.
(function(){var saved=null;try{saved=localStorage.getItem('tm_settings_proto_tab')}catch(e){}
if(saved==='responses'){try{switchProtoTab('responses')}catch(e){}}
else{renderAliasRows(SETTINGS.profiles.find(p=>p.suffix===SETTINGS.selectedProfileSuffix)||SETTINGS.profiles[0]||{})}
// Pool ops (save/create/delete) set a one-shot flag so the reload lands back on
// the 额度池 view instead of the profile form. sessionStorage = once only, this
// session; a fresh open of the settings page starts on profiles as usual.
try{if(sessionStorage.getItem('tm_return_pool_view')==='1'){sessionStorage.removeItem('tm_return_pool_view');openQuotaPoolView()}}catch(e){}
// 方案组调度视图不再有 reload 一说：五个写接口都在 schedAdoptSaved() 里就地生效，
// 所以 sessionStorage 那个「保存后要落回哪个视图」的一次性标记也随之删掉了。
try{if(sessionStorage.getItem('tm_return_user_view')==='1'){sessionStorage.removeItem('tm_return_user_view');openUserManageView()}}catch(e){}
// 侧栏 dock 的调度提示切换。与服务端渲染的 hidden 属性幂等（同一判定函数），
// 放在 init 末尾是因为它只读 schedState，不依赖别的前置状态。
applyScheduleDockState();
})();
document.addEventListener("keydown",e=>{if(e.key==="Enter"&&e.target.tagName!=="TEXTAREA"&&e.target.tagName!=="INPUT")e.preventDefault()});
// ─── 产出与成本设置(参考牌价表 + 产出解析开关;走 /api/production/settings,独立于 settings-save 表单)───
// 峰时段复用各方案设置里的「高峰时段」,此处不再单独配置;项目名归并功能已移除。
function costRateRow(m,r,i){
  return '<div data-i="'+i+'" style="display:flex;gap:6px;margin:4px 0;align-items:center">'
    +'<input class="cr-model" value="'+h(m)+'" placeholder="模型名(支持前缀)" style="flex:2;min-width:0">'
    +'<input class="cr-in" type="number" step="0.01" min="0" value="'+Number(r.input||0)+'" placeholder="输入" style="flex:1;min-width:0">'
    +'<input class="cr-out" type="number" step="0.01" min="0" value="'+Number(r.output||0)+'" placeholder="输出" style="flex:1;min-width:0">'
    +'<input class="cr-cw" type="number" step="0.01" min="0" value="'+Number(r.cacheWrite||0)+'" placeholder="缓存写" style="flex:1;min-width:0">'
    +'<input class="cr-cr" type="number" step="0.01" min="0" value="'+Number(r.cacheRead||0)+'" placeholder="缓存读" style="flex:1;min-width:0">'
    +'<input class="cr-pin" type="number" step="0.01" min="0" value="'+(r.peakInput==null?'':r.peakInput)+'" placeholder="峰In" style="flex:1;min-width:0">'
    +'<input class="cr-pout" type="number" step="0.01" min="0" value="'+(r.peakOutput==null?'':r.peakOutput)+'" placeholder="峰Out" style="flex:1;min-width:0">'
    +'<input class="cr-pcw" type="number" step="0.01" min="0" value="'+(r.peakCacheWrite==null?'':r.peakCacheWrite)+'" placeholder="峰缓存写" style="flex:1;min-width:0">'
    +'<input class="cr-pcr" type="number" step="0.01" min="0" value="'+(r.peakCacheRead==null?'':r.peakCacheRead)+'" placeholder="峰缓存读" style="flex:1;min-width:0">'
    +'<button type="button" class="btn btn-outline btn-sm" onclick="this.parentElement.remove()">删</button></div>';
}
function addCostRateRow(m,r){document.getElementById('costRateRows').insertAdjacentHTML('beforeend',costRateRow(m,r,document.querySelectorAll('#costRateRows > div').length))}
function saveProdSettings(){
  const costRates={};
  document.querySelectorAll('#costRateRows > div').forEach(row=>{
    const m=row.querySelector('.cr-model').value.trim();if(!m)return;
    costRates[m]={input:+row.querySelector('.cr-in').value||0,output:+row.querySelector('.cr-out').value||0,
      cacheWrite:+row.querySelector('.cr-cw').value||0,cacheRead:+row.querySelector('.cr-cr').value||0,
      peakInput:row.querySelector('.cr-pin').value.trim(),peakOutput:row.querySelector('.cr-pout').value.trim(),
      peakCacheWrite:row.querySelector('.cr-pcw').value.trim(),peakCacheRead:row.querySelector('.cr-pcr').value.trim()};
  });
  const msg=document.getElementById('prodSettingsMsg');
  msg.textContent='保存中...';
  fetch('/api/production/settings',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),
    body:JSON.stringify({productionTracking:{enabled:document.getElementById('prodTrackingToggle').checked,storeFilePaths:document.getElementById('prodPathToggle').checked},costRates:costRates})})
    .then(r=>r.json().then(d=>{if(!r.ok)throw new Error((d&&d.error)||String(r.status));return d}))
    .then(()=>{msg.textContent='已保存';toast('产出与成本设置已保存')})
    .catch(e=>{msg.textContent='保存失败: '+e.message});
}
(function(){
  document.getElementById('prodTrackingToggle').checked=INITIAL_PROD.productionTracking.enabled!==false;
  document.getElementById('prodPathToggle').checked=INITIAL_PROD.productionTracking.storeFilePaths!==false;
  const rates=INITIAL_PROD.costRates||{};
  const names=Object.keys(rates);
  if(names.length){names.forEach(m=>addCostRateRow(m,rates[m]))}
  else{addCostRateRow('',{input:0,output:0,cacheWrite:0,cacheRead:0})}
})();

// ─── 代码评审（二级视图，从左栏菜单进入）─────────────────────────────────────
// 数据源是页面注入的 INITIAL_REVIEW(getPublicSettings().codeReview,已脱敏)。
// 设计要点:管理员**不需要重复配置 API 信息** —— 评审就是经本网关发往所选方案,
// 端点/协议由服务端按方案推导;评审账号一键创建(超级用户,借用方案已有的真实 Key)。
let CR = { repos: [], editingRepoId: null, standard: null };

function crEl(id) { return document.getElementById(id); }
function crSetStatus(text, cls) {
  const el = crEl('crStatus');
  if (el) { el.textContent = text || ''; el.className = 'inline-status ' + (cls || ''); }
}
function crSetRepoStatus(text, cls) {
  const el = crEl('crRepoStatus');
  if (el) { el.textContent = text || ''; el.className = 'inline-status ' + (cls || ''); }
}
function crApi(path, opts) {
  return fetch(path, opts).then(async (r) => {
    const text = await r.text();
    let body = null; try { body = text ? JSON.parse(text) : null; } catch (e) {}
    if (!r.ok) throw new Error((body && body.error) || ('HTTP ' + r.status));
    return body;
  });
}
async function refreshReviewFromServer() {
  const r = await fetch('/api/settings', { headers: { 'Accept': 'application/json' } });
  const data = await r.json();
  INITIAL_REVIEW = data.codeReview || {};
  initReviewForm();
}
function crProfiles() { return (INITIAL_REVIEW && INITIAL_REVIEW.profiles) || []; }
function crSelectedProfile() { return crProfiles().find((p) => p.name === crEl('crProfile').value) || null; }

// 换方案 → 重填模型下拉,并提示该方案有没有可用凭证
function crOnProfileChange() {
  const p = crSelectedProfile();
  const sel = crEl('crModel');
  if (!sel) return;
  const models = p ? Array.from(new Set([].concat(p.aliases || [], p.allowedModels || []))) : [];
  const prev = sel.value;
  sel.innerHTML = models.length
    ? models.map((m) => '<option value="' + h(m) + '">' + h(m) + '</option>').join('')
    : '<option value="">（该方案没有可选模型）</option>';
  if (models.indexOf(prev) >= 0) sel.value = prev;
  if (p && !p.hasRealKey) crSetStatus('方案「' + p.name + '」还没有分配真实上游 Key —— 评审会拿不到凭证,请先在该方案下分配', 'error');
  else crSetStatus('');
}
function crOnRepoSourceChange() {
  const local = crEl('crRepoSource').value === 'local';
  crEl('crRepoUrlLabel').textContent = local ? '本地仓库绝对路径' : '仓库地址';
  crEl('crRepoUrl').placeholder = local ? '/srv/repos/my-project' : 'https://github.com/org/repo.git';
}
// ── 统一评审标准（只读展示）────────────────────────────────────────────────
// 标准正文内置在服务端 lib/review-standard/，改它走代码发版 —— 这一屏只读，没有保存入口。
// 标准坏掉时服务端**不是**回 HTTP 错误，而是 200 + {ok:false,error}：坏在哪一行正是此刻
// 唯一要看的东西，压成一句「请求失败」就白跑了这一趟。所以这里把 error 原样摊开，并说清后果
// —— 评审会失败，而不是退回引擎自带标准凑合评。
async function loadReviewStandard(reload) {
  const body = crEl('crStdBody');
  const pill = crEl('crStdPill');
  if (!body) return;
  if (reload) body.innerHTML = '<div class="note">重新载入中…</div>';
  try {
    const s = await crApi('/api/code-review/standard');
    if (!s || s.ok !== true) throw new Error((s && s.error) || '标准不可用');
    CR.standard = s;
    renderReviewStandard(s);
    if (pill) { pill.textContent = 'v' + s.version; pill.className = 'status status-ok'; }
  } catch (e) {
    CR.standard = null;
    if (pill) { pill.textContent = '不可用'; pill.className = 'status status-error'; }
    body.innerHTML = '<div class="note" style="color:var(--danger)">评审标准不可用：' + h(e.message || '')
      + '<br>这期间发起的评审会直接失败并写明原因（不会退回引擎自带标准凑合评）。修好 lib/review-standard/ 下的正文后重启服务，再点「重新载入」。</div>';
  }
}
function renderReviewStandard(s) {
  const body = crEl('crStdBody');
  if (!body) return;
  const kb = (n) => (n / 1024).toFixed(1) + ' KB';
  const segTitle = (id) => { const g = (s.segments || []).find((x) => x.id === id); return g ? g.title : id; };
  const rules = (s.rules || []).map((r) => '<tr><td style="font-family:var(--font-mono);font-size:11px">' + h(r.path)
    + '</td><td style="font-size:12px">' + h(segTitle(r.segment)) + '</td></tr>').join('');
  const segs = (s.segments || []).map((g, i) => '<details' + (i === 0 ? ' open' : '')
    + ' style="margin-top:6px;border:1px solid var(--border);border-radius:5px;padding:8px 10px">'
    + '<summary style="cursor:pointer;font-size:12px;font-weight:600">' + h(g.title)
    + ' <span class="note" style="font-weight:400">' + h(g.file) + ' · ' + kb(g.bytes) + '</span></summary>'
    + '<pre style="margin:8px 0 0;font-size:11px;line-height:1.55;white-space:pre-wrap;max-height:340px;overflow:auto">' + h(g.text) + '</pre>'
    + '</details>').join('');
  body.innerHTML = '<div class="note" style="margin:0">版本 <b>v' + h(s.version) + '</b>（完整指纹 ' + h(s.versionFull || '')
    + '）· ' + (s.segments || []).length + ' 段 · 合计 ' + kb(s.bytes) + '。命中顺序从上往下、第一条匹配即生效，所以具体类型排在兜底之后是不行的；而每一段都自带通用段，任何文件都逃不掉这份标准。</div>'
    + '<div style="margin-top:8px;overflow-x:auto"><table><thead><tr><th>文件（glob）</th><th>用哪一段</th></tr></thead><tbody>' + rules + '</tbody></table></div>'
    + '<div style="margin-top:10px;font-size:12px;font-weight:600">各段正文</div>' + segs;
}
// 全局业务背景的字数提示：上限 20000 是硬截断，先说清比让人自己数好
function renderBackgroundNote() {
  const el = crEl('crBackground');
  const note = crEl('crBackgroundNote');
  if (!el || !note) return;
  const n = (el.value || '').length;
  note.textContent = n
    ? ('已填 ' + n + ' / 20000 字' + (n >= 20000 ? '（已达上限，超出部分保存时会被截断）' : ''))
    : '留空 = 不给评审任何团队级业务背景，只靠标准正文与代码本身。';
}
function initReviewForm() {
  if (!crEl('crEnabled')) return;
  const c = INITIAL_REVIEW || {};
  loadReviewStandard();
  CR.repos = (c.repos || []).map((x) => Object.assign({}, x));
  crEl('crEnabled').checked = !!c.enabled;
  crEl('crOcrPath').value = c.ocrPath || '';
  crEl('crConcurrency').value = c.defaultConcurrency || 4;
  crEl('crTimeout').value = c.defaultTimeoutMinutes || 30;
  crEl('crBudget').value = c.defaultMaxTokensBudget || 0;
  // 0 是有效值(关闭续评 / 不下发单请求超时),不能用 || 兜底成默认值
  crEl('crResumeRounds').value = c.autoResumeRounds != null ? c.autoResumeRounds : 2;
  crEl('crLlmTimeout').value = c.llmRequestTimeoutSeconds != null ? c.llmRequestTimeoutSeconds : 0;
  crEl('crParallel').value = c.maxParallelJobs || 2;
  crEl('crRetention').value = c.runRetentionDays || 90;
  crEl('crKeepRuns').value = c.keepRunsPerRepo || 50;
  crEl('crDiskLimit').value = c.perRepoDiskLimitMB || 2048;
  crEl('crDailyBudget').value = c.dailyTokenBudget || 0;
  crEl('crColdStart').value = c.coldStartCommits || 10;
  crEl('crNotifyOn').value = c.notifyOn || 'always';
  crEl('crExclude').value = (c.exclude || []).join(',');
  crEl('crStoreComments').checked = c.storeComments !== false;
  crEl('crEffort').value = c.defaultEffort || 'high';
  crEl('crBackground').value = c.background || '';
  renderBackgroundNote();
  const pill = crEl('crStatusPill');
  if (pill) { pill.textContent = c.enabled ? '已启用' : '未启用'; pill.className = 'status ' + (c.enabled ? 'status-ok' : ''); }
  // 评审方案下拉(含模型联动)
  const sel = crEl('crProfile');
  const profiles = crProfiles();
  sel.innerHTML = profiles.length
    ? profiles.map((p) => '<option value="' + h(p.name) + '">' + h(p.name) + (p.hasRealKey ? '' : '（无真实 Key）') + '</option>').join('')
    : '<option value="">（还没有方案）</option>';
  if (c.providerProfile && profiles.some((p) => p.name === c.providerProfile)) sel.value = c.providerProfile;
  crOnProfileChange();
  if (c.providerModel) crEl('crModel').value = c.providerModel;
  crEl('crKeyText').value = c.hasProviderKey ? (c.providerKeyMasked || '已创建') : '';
  // Webhook:地址用当前站点拼出来(容器/反代下 origin 才是平台可达的地址);
  // 密钥明文回填 —— 管理员要复制去托管平台填,掩码等于没法配置。
  crEl('crWebhookUrl').value = location.origin + '/api/code-review/webhook';
  const wh = crEl('crWebhookSecret');
  if (wh) { wh.value = c.webhookSecret || ''; }
  crEl('crWebhookDebounce').value = c.webhookDebounceSeconds != null ? c.webhookDebounceSeconds : 300;
  renderReviewRepoTable();
  renderReviewRepoMembers([]);
  crEl('crRepoEditor').hidden = true;
  CR.editingRepoId = null;
}
// 仓库编辑器的「成员」勾选表:列表里的成员 = 能触发这个仓库 + 能在「我的用量」页看它的结果。
// 勾选状态在打开编辑器时按该仓库的 members 预置。
function renderReviewRepoMembers(selected) {
  const body = crEl('crRepoMemberBody');
  if (!body) return;
  const users = (SETTINGS && SETTINGS.globalUsers) || {};
  const allowed = new Set(Array.isArray(selected) ? selected : []);
  // 超级用户(含评审账号本身)本来就能触发,不需要也不该出现在成员列表里
  const keys = Object.keys(users).filter((k) => !users[k].superUser);
  if (!keys.length) { body.innerHTML = '<tr><td colspan="3" class="empty">还没有成员</td></tr>'; return; }
  body.innerHTML = keys.map((k) => {
    return '<tr><td><label style="display:inline-flex;align-items:center;margin:0;cursor:pointer">'
      + '<input type="checkbox" class="cr-member" value="' + h(k) + '"' + (allowed.has(k) ? ' checked' : '') + ' style="width:auto;accent-color:var(--accent)"></label></td>'
      + '<td>' + h(users[k].username || '—') + (users[k].disabled ? ' <span class="note">(已停用)</span>' : '') + '</td>'
      + '<td style="font-family:var(--font-mono);font-size:11px;color:var(--dim)">' + h(k.slice(0, 12)) + '****</td></tr>';
  }).join('');
}
function renderReviewRepoTable() {
  const body = crEl('crRepoBody');
  if (!body) return;
  if (!CR.repos.length) { body.innerHTML = '<tr><td colspan="9" class="empty">还没有仓库 —— 点右上「＋ 添加仓库」</td></tr>'; return; }
  body.innerHTML = CR.repos.map((r) => {
    const cred = r.credential ? '已配置 ****' + String(r.credential).slice(-4) : '未配置';
    const wd = (r.schedule && r.schedule.weekdays) || [];
    const sched = (r.schedule && r.schedule.mode !== 'off'
      ? (r.schedule.mode === 'interval' ? '每 ' + r.schedule.intervalHours + ' 小时'
        : '每天 ' + r.schedule.at + (wd.length ? ' 周' + wd.join('/') : '')) : '关闭')
      + (r.pushTrigger ? ' · push' : '');
    const src = r.source === 'remote' ? 'remote' : 'local';
    const members = Array.isArray(r.members) ? r.members : [];
    // 成员:显示姓名而不是 Key,超过 2 个收成 +N
    const users = (SETTINGS && SETTINGS.globalUsers) || {};
    const names = members.map((k) => (users[k] && users[k].username) || k.slice(0, 8) + '****');
    const memText = names.length ? names.slice(0, 2).join('、') + (names.length > 2 ? ' +' + (names.length - 2) : '') : '—';
    return '<tr><td>' + h(r.name) + (r.enabled ? '' : ' <span class="note">(停用)</span>') + '</td><td>' + src + '</td>'
      + '<td style="font-size:11px;color:var(--dim);max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + h(r.source === 'remote' ? r.url : r.localPath) + '</td>'
      + '<td>' + h(r.branch) + '</td><td>' + h(cred) + '</td><td>' + h(sched) + '</td><td>' + (r.apiTrigger ? '允许' : '—') + '</td>'
      + '<td title="' + h(members.join(', ')) + '">' + h(memText) + '</td>'
      + '<td style="white-space:nowrap"><button type="button" class="btn btn-outline btn-sm" onclick="editReviewRepo(\'' + r.id + '\')">编辑</button> '
      + '<button type="button" class="btn btn-outline btn-sm" onclick="copyReviewRepo(\'' + r.id + '\')">复制</button> '
      + '<button type="button" class="btn btn-outline btn-sm" onclick="testReviewRepo(\'' + r.id + '\')">测试</button> '
      + '<button type="button" class="btn btn-outline btn-sm" onclick="deleteReviewRepo(\'' + r.id + '\')">删除</button></td></tr>';
  }).join('');
}
// 复制仓库:同一条配置克隆成新条目(name 加「副本」),用于同仓库多分支监控 ——
// 复制完改个分支即可。凭据客户端拿不到明文,一律不复制;push 自动评审默认关,
// 避免同 URL 同分支双条目同时勾着触发重复评审。只改本地状态,点「保存代码评审设置」才落盘。
function copyReviewRepo(id) {
  const r = CR.repos.find((x) => x.id === id);
  if (!r) return;
  const bytes = new Uint8Array(4);
  (window.crypto || {}).getRandomValues ? crypto.getRandomValues(bytes) : bytes.fill(0);
  // 8 位 hex 的合法 id 服务端会原样保留(sanitizeRepo 只重生成非法形状)
  const nid = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  const copy = JSON.parse(JSON.stringify(r));
  copy.id = nid;
  copy.name = (r.name || '仓库') + ' (副本)';
  copy.pushTrigger = false;
  CR.repos.push(copy);
  renderReviewRepoTable();
  crSetRepoStatus('已复制为「' + copy.name + '」—— push 自动评审已关(避免与原条目同分支双触发);改完分支记得「保存代码评审设置」', 'ok');
}
function addReviewRepo() {
  CR.editingRepoId = null;
  crEl('crRepoName').value = ''; crEl('crRepoSource').value = 'remote'; crEl('crRepoUrl').value = '';
  crEl('crRepoBranch').value = 'main'; crEl('crRepoAuth').value = 'none'; crEl('crRepoCred').value = '';
  crEl('crRepoSched').value = 'off'; crEl('crRepoInterval').value = '6'; crEl('crRepoAt').value = '03:00';
  crEl('crRepoWeekdays').value = ''; crEl('crRepoColdStart').value = '';
  crEl('crRepoApiTrigger').checked = false;
  crEl('crRepoPushTrigger').checked = false;
  renderReviewRepoMembers([]);   // 新仓库:成员从空开始勾
  crOnRepoSourceChange();
  crEl('crRepoEditor').hidden = false;
  crBranchReset();
  crSetRepoStatus('');
}
function editReviewRepo(id) {
  const r = CR.repos.find((x) => x.id === id);
  if (!r) return;
  CR.editingRepoId = id;
  crEl('crRepoName').value = r.name || '';
  crEl('crRepoSource').value = r.source || 'remote';
  crEl('crRepoUrl').value = r.source === 'remote' ? (r.url || '') : (r.localPath || '');
  crEl('crRepoBranch').value = r.branch || 'main';
  crEl('crRepoAuth').value = r.authType || 'none';
  crEl('crRepoCred').value = r.credential || '';   // 凭据明文回显,可直接核对/修改
  crEl('crRepoSched').value = (r.schedule && r.schedule.mode) || 'off';
  crEl('crRepoInterval').value = (r.schedule && r.schedule.intervalHours) || 6;
  crEl('crRepoAt').value = (r.schedule && r.schedule.at) || '03:00';
  crEl('crRepoWeekdays').value = ((r.schedule && r.schedule.weekdays) || []).join(',');
  crEl('crRepoColdStart').value = (r.overrides && r.overrides.coldStartCommits) || '';   // 空 = 跟随全局
  crEl('crRepoBackground').value = (r.overrides && r.overrides.background) || '';       // 空 = 只用全局背景
  crEl('crRepoApiTrigger').checked = !!r.apiTrigger;
  crEl('crRepoPushTrigger').checked = !!r.pushTrigger;
  renderReviewRepoMembers(r.members || []);   // 预置该仓库的成员勾选
  crOnRepoSourceChange();
  crBranchReset();   // 换了仓库地址,旧分支列表作废(点「拉取分支」重新拉)
  crEl('crRepoEditor').hidden = false;
  crSetRepoStatus('凭据留空 = 不修改原凭据');
}
function cancelReviewRepoEdit() {
  crEl('crRepoEditor').hidden = true;
  CR.editingRepoId = null;
  crSetRepoStatus('');
}
// 生成 32 位 hex 的随机密钥(前端生成,不经网络;保存后服务端只存这串)
function genWebhookSecret() {
  const bytes = new Uint8Array(16);
  (window.crypto || {}).getRandomValues ? crypto.getRandomValues(bytes) : bytes.fill(0);
  const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  const el = crEl('crWebhookSecret');
  if (el) { el.value = hex; crSetStatus('已生成新密钥 —— 保存后需要同步更新托管平台里填的值', 'ok'); }
}
// Webhook 密钥复制(http 明文下 navigator.clipboard 可能不存在,copyText 内部有兜底)
async function copyWebhookSecret(btn) {
  const v = (crEl('crWebhookSecret') || {}).value || '';
  if (!v) { crSetStatus('还没有密钥 —— 先点「生成」并保存', 'error'); return; }
  await copyText(v, btn);
}
function collectReviewSettings() {
  return {
    enabled: crEl('crEnabled').checked,
    providerProfile: crEl('crProfile').value,
    providerModel: crEl('crModel') ? crEl('crModel').value : '',
    ocrPath: crEl('crOcrPath').value.trim(),
    defaultConcurrency: parseInt(crEl('crConcurrency').value, 10) || 4,
    defaultTimeoutMinutes: parseInt(crEl('crTimeout').value, 10) || 30,
    defaultEffort: crEl('crEffort') ? crEl('crEffort').value : 'high',
    // 全局业务背景:显式提交(空串 = 清空)。服务端对「载荷缺省」才保留原值,这里**总是**带上,
    // 否则把框清空再保存会清不掉。
    background: crEl('crBackground') ? crEl('crBackground').value : '',
    defaultMaxTokensBudget: parseInt(crEl('crBudget').value, 10) || 0,
    // 0 是有效值(关闭自动续评 / 单请求超时不设),先判空再 parseInt,不能用 || 兜底
    autoResumeRounds: crEl('crResumeRounds').value === '' ? 2 : (parseInt(crEl('crResumeRounds').value, 10) || 0),
    llmRequestTimeoutSeconds: crEl('crLlmTimeout').value === '' ? 0 : (parseInt(crEl('crLlmTimeout').value, 10) || 0),
    maxParallelJobs: parseInt(crEl('crParallel').value, 10) || 2,
    runRetentionDays: parseInt(crEl('crRetention').value, 10) || 90,
    keepRunsPerRepo: parseInt(crEl('crKeepRuns').value, 10) || 50,
    perRepoDiskLimitMB: parseInt(crEl('crDiskLimit').value, 10) || 2048,
    dailyTokenBudget: parseInt(crEl('crDailyBudget').value, 10) || 0,
    coldStartCommits: parseInt(crEl('crColdStart').value, 10) || 10,
    notifyOn: crEl('crNotifyOn').value,
    exclude: crEl('crExclude').value.split(',').map((x) => x.trim()).filter(Boolean),
    storeComments: crEl('crStoreComments').checked,
    webhookSecret: crEl('crWebhookSecret') ? crEl('crWebhookSecret').value : '',
    webhookDebounceSeconds: parseInt(crEl('crWebhookDebounce').value, 10) || 0,
    // 端点与协议由服务端按所选方案推导;这里带上现值只为保持载荷形状
    providerProtocol: (INITIAL_REVIEW && INITIAL_REVIEW.providerProtocol) || 'anthropic',
    providerUrl: (INITIAL_REVIEW && INITIAL_REVIEW.providerUrl) || '',
    repos: CR.repos.map((r) => ({
      id: r.id, name: r.name, source: r.source, url: r.url, localPath: r.localPath, branch: r.branch,
      authType: r.authType, username: r.username, credential: '', enabled: r.enabled,
      apiTrigger: r.apiTrigger, pushTrigger: r.pushTrigger === true,
      members: Array.isArray(r.members) ? r.members : [], schedule: r.schedule, overrides: r.overrides, createdAt: r.createdAt,
    })),
  };
}
async function saveCodeReviewSettings() {
  crSetStatus('保存中…');
  try {
    await crApi('/api/code-review/settings', { method: 'POST', headers: csrfHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(collectReviewSettings()) });
    crSetStatus('已保存', 'ok');
    toast('代码评审设置已保存');
    await refreshReviewFromServer();
  } catch (e) { crSetStatus(e.message || '保存失败', 'error'); }
}
// ── 分支下拉(自定义 combobox)──
// 旧的 <datalist> 在选项动态填充后很多浏览器点不开/不弹列表 —— 换成自绘下拉:
// 输入框照常手输(输入即过滤),点 ▾ 或「拉取分支」展开列表点选。列表按地址缓存,
// 编辑器里改了仓库地址就重置,防止串到别的仓库的旧分支。
const CR_BRANCH = { addr: '', branches: [] };
let crBranchHideTimer = 0;   // blur 的延迟隐藏:展开时取消它,避免「刚展开又被旧定时器关掉」
function crBranchAddr() {
  const repo = collectReviewRepoForm();
  return repo.source === 'remote' ? (repo.url || '') : (repo.localPath || '');
}
function crBranchDropRender() {
  const drop = crEl('crRepoBranchDrop');
  if (!drop) return;
  const kw = crEl('crRepoBranch').value.trim().toLowerCase();
  const list = CR_BRANCH.branches.filter((b) => !kw || b.toLowerCase().includes(kw));
  drop.innerHTML = list.length
    ? list.map((b) => '<button type="button" data-branch="' + h(b) + '">' + h(b) + '</button>').join('')
    : '<div class="empty">' + (CR_BRANCH.branches.length ? '没有匹配的分支' : '还没有分支列表 —— 点「拉取分支」获取') + '</div>';
}
function crBranchDropShow() {
  const drop = crEl('crRepoBranchDrop');
  if (!drop) return;
  window.clearTimeout(crBranchHideTimer);
  crBranchDropRender();
  drop.hidden = false;
  crEl('crRepoBranch').setAttribute('aria-expanded', 'true');
}
function crBranchDropHide() {
  window.clearTimeout(crBranchHideTimer);
  const drop = crEl('crRepoBranchDrop');
  if (drop) { drop.hidden = true; crEl('crRepoBranch').setAttribute('aria-expanded', 'false'); }
}
// 失焦后延迟隐藏:给 option 的 mousedown(先于 blur 触发)留出执行窗口
function crBranchDropHideSoon() {
  window.clearTimeout(crBranchHideTimer);
  crBranchHideTimer = window.setTimeout(crBranchDropHide, 120);
}
function crBranchReset() {
  CR_BRANCH.addr = ''; CR_BRANCH.branches = [];
  crBranchDropHide();
}
async function fetchReviewRepoBranches() {
  const repo = collectReviewRepoForm();
  const addr = repo.source === 'remote' ? repo.url : repo.localPath;
  if (!addr) { crSetRepoStatus(repo.source === 'remote' ? '请先填仓库地址' : '请先填本地路径', 'error'); return; }
  crSetRepoStatus('拉取分支中…');
  try {
    const r = await crApi('/api/code-review/repos/branches', { method: 'POST', headers: csrfHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ repo }) });
    if (!r.ok || !(r.branches || []).length) { crSetRepoStatus('拉取失败：' + (r.detail || '该仓库没有分支'), 'error'); return; }
    CR_BRANCH.addr = addr; CR_BRANCH.branches = r.branches;
    crBranchDropShow();   // 先渲染全量列表(此刻输入框还是空,不会触发过滤)……
    const cur = crEl('crRepoBranch').value.trim();
    if (!cur) crEl('crRepoBranch').value = r.branches[0];   // ……再填默认分支,否则过滤器会把其它分支全滤没
    crSetRepoStatus('拉到 ' + r.branches.length + ' 条分支 —— 点选项或直接手输', 'ok');
  } catch (e) { crSetRepoStatus(e.message || '拉取分支失败', 'error'); }
}
(function bindBranchDrop(){
  const input = crEl('crRepoBranch');
  const arrow = crEl('crRepoBranchArrow');
  const drop = crEl('crRepoBranchDrop');
  if (!input || !arrow || !drop) return;
  input.addEventListener('focus', function () { if (CR_BRANCH.branches.length) crBranchDropShow(); });
  input.addEventListener('input', crBranchDropShow);   // 输入即过滤并展开
  input.addEventListener('keydown', function (e) { if (e.key === 'Escape') crBranchDropHide(); });
  input.addEventListener('blur', crBranchDropHideSoon);
  arrow.addEventListener('mousedown', function (e) { e.preventDefault(); });   // 防止抢焦点让 input 先 blur
  arrow.addEventListener('click', function () {
    if (!CR_BRANCH.branches.length || crBranchAddr() !== CR_BRANCH.addr) { fetchReviewRepoBranches(); return; }
    if (drop.hidden) crBranchDropShow(); else crBranchDropHide();
  });
  drop.addEventListener('mousedown', function (e) {
    const b = e.target.closest('button[data-branch]');
    if (!b) return;
    e.preventDefault();   // mousedown 选值,避免 input blur 抢先把列表关掉
    input.value = b.getAttribute('data-branch');
    crBranchDropHide();
  });
})();

// 把编辑器里当前填的值拼成 repo 对象(保存与「测试连接」共用,保证测的就是要存的)
function collectReviewRepoForm() {
  const source = crEl('crRepoSource').value;
  // 注意:overrides 必须**带全** ——服务端保存仓库时用 sanitizeRepo 重建整个对象,载荷里
  // 没有的字段会被落回 null —— 早先这里不返回 overrides,于是每点一次「保存仓库」就把
  // exclude/background/timeoutMinutes 静默清空。现在按「现有值 + 本次编辑的字段」合并。
  const prev = CR.repos.find((x) => x.id === CR.editingRepoId) || {};
  const coldStart = parseInt(crEl('crRepoColdStart').value, 10);
  const overrides = Object.assign({}, prev.overrides || {});
  overrides.coldStartCommits = Number.isFinite(coldStart) && coldStart > 0 ? Math.min(500, coldStart) : null;
  // 本仓库业务背景:空串 = 清空(服务端 sanitizeRepo 是「按载荷重建」,整字段回写才清得掉)。
  // 控件不存在时不动 overrides —— 保留 Object.assign 带过来的旧值,免得旧缓存页面把背景抹掉。
  const bgEl = crEl('crRepoBackground');
  if (bgEl) overrides.background = bgEl.value.trim().slice(0, 20000);
  return {
    id: CR.editingRepoId || undefined,
    name: crEl('crRepoName').value.trim(),
    source,
    url: source === 'remote' ? crEl('crRepoUrl').value.trim() : '',
    localPath: source === 'local' ? crEl('crRepoUrl').value.trim() : '',
    branch: crEl('crRepoBranch').value.trim() || 'main',
    authType: crEl('crRepoAuth').value,
    credential: crEl('crRepoCred').value,
    apiTrigger: crEl('crRepoApiTrigger').checked,
    pushTrigger: crEl('crRepoPushTrigger').checked,
    members: Array.from(document.querySelectorAll('.cr-member')).filter((x) => x.checked).map((x) => x.value),
    enabled: true,
    schedule: {
      mode: crEl('crRepoSched').value,
      intervalHours: parseInt(crEl('crRepoInterval').value, 10) || 6,
      at: crEl('crRepoAt').value.trim() || '03:00',
      // 星期用「1,3,5」这种最省事的写法:能填错的只有数字,服务端还会二次过滤
      weekdays: crEl('crRepoWeekdays').value.split(',').map((x) => parseInt(x.trim(), 10)).filter((d) => d >= 1 && d <= 7),
    },
    overrides,
  };
}
// 保存前就地测连接:测的是编辑器里当前的值(还没落库),填错能当场看到,不用先存再改
async function testReviewRepoForm() {
  const repo = collectReviewRepoForm();
  const addr = repo.source === 'remote' ? repo.url : repo.localPath;
  if (!addr) { crSetRepoStatus(repo.source === 'remote' ? '请先填仓库地址' : '请先填本地路径', 'error'); return; }
  crSetRepoStatus('测试连接中…');
  try {
    const r = await crApi('/api/code-review/repos/test', { method: 'POST', headers: csrfHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ repo }) });
    crSetRepoStatus(r.ok ? ('连接成功：' + (r.detail || '')) : ('连接失败：' + (r.detail || '')), r.ok ? 'ok' : 'error');
  } catch (e) { crSetRepoStatus(e.message || '测试失败', 'error'); }
}
async function saveReviewRepo() {
  const repo = collectReviewRepoForm();
  crSetRepoStatus('保存中…');
  try {
    await crApi('/api/code-review/repos/save', { method: 'POST', headers: csrfHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ repo }) });
    crSetRepoStatus('已保存', 'ok');
    await refreshReviewFromServer();
  } catch (e) { crSetRepoStatus(e.message || '保存失败', 'error'); }
}
async function deleteReviewRepo(id) {
  const r = CR.repos.find((x) => x.id === id);
  if (!confirm('删除仓库「' + ((r && r.name) || id) + '」？工作区目录会保留,可在磁盘上手动清理。')) return;
  try {
    await crApi('/api/code-review/repos/delete', { method: 'POST', headers: csrfHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ id }) });
    await refreshReviewFromServer();
    toast('仓库已删除');
  } catch (e) { crSetRepoStatus(e.message || '删除失败', 'error'); }
}
async function testReviewRepo(id) {
  // 表格行的「测试」在编辑器关着时点 —— crRepoStatus 藏在编辑器里看不见,所以走 toast
  const repo = CR.repos.find((x) => x.id === id);
  toast('测试「' + ((repo && repo.name) || id) + '」连接中…');
  try {
    const r = await crApi('/api/code-review/repos/test', { method: 'POST', headers: csrfHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ id }) });
    toast(r.ok ? ('连接成功：' + (r.detail || '')) : ('连接失败：' + (r.detail || '')));
  } catch (e) { toast(e.message || '测试失败'); }
}
// 一键创建评审账号:不需要任何 Key 输入 —— 账号是超级用户,运行期向所选方案借用
// 已有的真实 Key(系统自身的既有语义)。
async function createReviewAccount() {
  const profile = crEl('crProfile').value;
  if (!profile) { crSetStatus('请先选择评审用哪个方案', 'error'); return; }
  if (!confirm('创建评审专用账号并绑定方案「' + profile + '」？账号会以代码评审身份调用网关,用量记在「代码评审」名下。')) return;
  crSetStatus('创建中…');
  try {
    const r = await crApi('/api/code-review/key/create', { method: 'POST', headers: csrfHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ profile }) });
    crSetStatus('已创建:' + r.key + '（明文只显示这一次,之后只显示掩码）', 'ok');
    await refreshReviewFromServer();
  } catch (e) { crSetStatus(e.message || '创建失败', 'error'); }
}
async function probeReviewEngine() {
  const note = crEl('crEngineNote');
  if (!note) return;
  note.textContent = '检测引擎中…';
  try {
    const st = await crApi('/api/code-review/status');
    const o = st.ocr || {};
    const parts = [];
    parts.push(o.installed ? o.version : '未检测到 ocr（需 npm i -g @alibaba-group/open-code-review）');
    parts.push(o.gitOk ? o.git : (o.git ? o.git + '（需要 ≥ 2.41）' : '未检测到 git'));
    parts.push('工作区 ' + (st.workspaceBytes / 1048576).toFixed(1) + 'MB');
    parts.push('队列 ' + st.queue + ' · 运行中 ' + st.running);
    if (st.dailyTokenBudget > 0) parts.push('今日 ' + (st.todayTokens || 0).toLocaleString('zh-CN') + '/' + st.dailyTokenBudget.toLocaleString('zh-CN') + ' token' + (st.budgetExhausted ? '（已用尽，当日不再自动触发）' : ''));
    note.textContent = '引擎：' + parts.join(' · ');
    const wsInfo = crEl('crWorkspaceInfo');
    if (wsInfo) wsInfo.value = '工作区 ' + (st.workspaceBytes / 1048576).toFixed(1) + 'MB · ' + (st.workspaceDir || '');
    const pill = crEl('crStatusPill');
    if (pill) pill.textContent = st.enabled ? (o.installed && o.gitOk ? '已启用' : '缺依赖') : '未启用';
    if (pill) pill.className = 'status ' + (st.enabled ? (o.installed && o.gitOk ? 'status-ok' : 'status-warn') : '');
  } catch (e) { note.textContent = '引擎检测失败：' + e.message; }
}

// ─── 自检:一次列出所有「跑不起来」的原因(引擎/方案/账号/工作区/每个仓库) ───
async function runReviewSelfCheck() {
  const box = crEl('crSelfCheck');
  if (!box) return;
  box.hidden = false;
  box.innerHTML = '<div class="note">自检中…</div>';
  try {
    const r = await crApi('/api/code-review/selfcheck', { method: 'POST', headers: csrfHeaders({ 'Content-Type': 'application/json' }), body: '{}' });
    const rows = (r.items || []).map(function (it) {
      const mark = it.ok ? '✓' : '✗';
      const color = it.ok ? 'var(--ok,#2f6e50)' : 'var(--danger,#b91c1c)';
      return '<div style="display:flex;gap:8px;padding:3px 0;align-items:baseline">'
        + '<span style="color:' + color + ';width:14px;flex:none">' + mark + '</span>'
        + '<span style="flex:none;min-width:120px">' + h(it.name) + '</span>'
        + '<span class="note" style="margin:0">' + h(it.detail) + (it.hint ? ' —— ' + h(it.hint) : '') + '</span></div>';
    }).join('');
    box.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px"><strong style="font-size:12.5px">自检结果</strong>'
      + '<span class="status ' + (r.ok ? 'status-ok' : 'status-warn') + '">' + (r.ok ? '全部通过' : '有问题项') + '</span></div>' + rows;
  } catch (e) {
    box.innerHTML = '<div class="note" style="color:var(--danger,#b91c1c)">自检失败：' + h(e.message) + '</div>';
  }
}
function crSetMaintStatus(text, cls) {
  const el = crEl('crMaintStatus');
  if (el) { el.textContent = text || ''; el.className = 'inline-status ' + (cls || ''); }
}
async function pruneReviewHistory() {
  crSetMaintStatus('清理中…');
  try {
    const r = await crApi('/api/code-review/maintenance', { method: 'POST', headers: csrfHeaders({ 'Content-Type': 'application/json' }), body: '{}' });
    crSetMaintStatus('已删除 ' + r.runs + ' 条运行、' + r.files + ' 个报告文件', 'ok');
    await refreshReviewFromServer();
    await probeReviewEngine();
  } catch (e) { crSetMaintStatus('清理失败：' + e.message, 'error'); }
}
// 清空评审数据:破坏性操作,二次密码(与「清空全部数据」同口径);includeWorkspace 连
// 拉下来的代码副本一起删 —— 那才是磁盘大头,代价只是下次评审重新 clone。
async function clearReviewData(includeWorkspace) {
  const pwd = crEl('crClearPassword') ? crEl('crClearPassword').value : '';
  if (!pwd) { crSetMaintStatus('请先填写管理员密码', 'error'); return; }
  const what = includeWorkspace ? '评审数据 + 工作区里拉下来的代码副本' : '评审数据(统计、意见、游标)';
  if (!confirm('确认清空' + what + '？\n\n会自动备份数据库;仓库定义与引擎配置保留。此操作不可撤销。')) return;
  crSetMaintStatus('清空中…');
  try {
    const r = await crApi('/api/code-review/data-clear', {
      method: 'POST', headers: csrfHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ password: pwd, includeWorkspace: !!includeWorkspace }),
    });
    crEl('crClearPassword').value = '';
    crSetMaintStatus('已清空 ' + r.runs + ' 条运行、' + r.files + ' 个报告文件' + (r.workspace ? '、工作区代码' : '') + '（已自动备份）', 'ok');
    toast('代码评审数据已清空');
    await refreshReviewFromServer();
    await probeReviewEngine();
  } catch (e) { crSetMaintStatus('清空失败：' + e.message, 'error'); }
}

// ─── 通知管理(站内信):草稿→发布→撤回/删除;目标全员或指定成员 ───
const NOTIFY={rows:[],users:[]};
function notifyTime(iso){return iso?new Date(iso).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—'}
function openNotifyManageView(){
  const form=document.getElementById('settingsForm');
  hideAllSecondaryViews();
  form.hidden=true;
  const view=document.getElementById('notifyManageView');
  view.hidden=false;view.setAttribute('aria-hidden','false');
  document.getElementById('notifyManageNav').classList.add('active');
  loadNotifications();
}
function setNotifyStatus(msg,type){const el=document.getElementById('notifyStatus');if(el){el.textContent=msg||'';el.className='inline-status '+(type||'')}}
async function loadNotifications(){
  setNotifyStatus('加载中…');
  try{
    const r=await fetch('/api/notifications',{headers:csrfHeaders({})});
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    NOTIFY.rows=j.rows||[];NOTIFY.users=j.users||[];
    renderNotifyTable();
    setNotifyStatus('');
  }catch(e){setNotifyStatus('加载失败: '+e.message,'error')}
}
function notifyNameOf(key){const u=NOTIFY.users.find(x=>x.key===key);return u?u.username:(key.length>12?key.slice(0,12)+'…':key)}
function notifyTargetSummary(n){
  if(n.targetType!=='user')return '全员';
  const names=(n.targetKeys||[]).map(notifyNameOf);
  if(names.length<=2)return names.join('、')||'—';
  return names.slice(0,2).join('、')+' 等 '+names.length+' 人';
}
function renderNotifyTable(){
  const tbody=document.getElementById('notifyBody');
  if(!NOTIFY.rows.length){tbody.innerHTML='<tr><td colspan="6" style="color:var(--dim);text-align:center;padding:18px">还没有通知 — 点上方「＋ 新建通知」创建第一条</td></tr>';return}
  tbody.innerHTML=NOTIFY.rows.map(n=>{
    const published=n.status==='published';
    const ops=[];
    if(!published)ops.push('<button type="button" class="btn btn-outline btn-sm" onclick="notifyOpenEditor('+n.id+')">编辑</button>');
    ops.push('<button type="button" class="btn btn-outline btn-sm" onclick="openNotifyView('+n.id+')">查看</button>');
    if(!published)ops.push('<button type="button" class="btn btn-primary btn-sm" onclick="notifyPublish('+n.id+')">发布</button>');
    else ops.push('<button type="button" class="btn btn-outline btn-sm" onclick="notifyUnpublish('+n.id+')">撤回</button>');
    ops.push('<button type="button" class="btn btn-outline btn-sm" style="color:var(--red)" onclick="notifyDelete('+n.id+')">删除</button>');
    const statusBadge=published
      ?'<span style="color:var(--green);font-weight:600">已发布</span>'
      :'<span style="color:var(--dim)">草稿</span>';
    const kindBadge=n.noticeType==='announcement'
      ?'<span style="color:var(--accent);font-weight:600">公告</span>'
      :'<span style="color:var(--dim)">通知</span>';
    return '<tr>'
      +'<td><b style="font-size:12.5px">'+h(n.title)+'</b></td>'
      +'<td style="font-size:12px">'+kindBadge+'</td>'
      +'<td style="font-size:12px">'+h(notifyTargetSummary(n))+'</td>'
      +'<td>'+statusBadge+'</td>'
      +'<td style="font-size:11px;color:var(--dim)">'+(published?notifyTime(n.publishedAt):'—')+'</td>'
      +'<td><div style="display:flex;gap:6px;flex-wrap:wrap">'+ops.join('')+'</div></td>'
      +'</tr>';
  }).join('');
}
function notifyOpenEditor(id){
  const ed=document.getElementById('notifyEditor');
  const n=id?NOTIFY.rows.find(x=>x.id===id):null;
  document.getElementById('notifyEditId').value=n?String(n.id):'';
  document.getElementById('notifyTitle').value=n?n.title:'';
  document.getElementById('notifyNoticeType').value=n?(n.noticeType||'notice'):'notice';
  notifyTypeChanged();
  document.getElementById('notifyTargetType').value=n?n.targetType:'all';
  renderNotifyUserChecks(n?(n.targetKeys||[]):[]);
  document.getElementById('notifyContent').value=n?n.content:'';
  notifyPreview();
  ed.hidden=false;
  document.getElementById('notifyTitle').focus();
}
function notifyCloseEditor(){
  document.getElementById('notifyEditor').hidden=true;
  document.getElementById('notifyEditId').value='';
}
function renderNotifyUserChecks(checkedKeys){
  const wrap=document.getElementById('notifyUserChecks');
  const set=new Set(checkedKeys||[]);
  wrap.innerHTML=NOTIFY.users.map(u=>'<label class="notify-user-check"><input type="checkbox" value="'+h(u.key)+'" '+(set.has(u.key)?'checked':'')+'><span>'+h(u.username)+'</span><code>'+h(u.key)+'</code></label>').join('')
    ||'<span style="font-size:12px;color:var(--dim)">暂无用户 — 先在「用户管理」里添加</span>';
}
function notifyTargetTypeChanged(){
  document.getElementById('notifyTargetUsers').style.display=document.getElementById('notifyTargetType').value==='user'?'':'none';
}
// 类型说明随所选类型切换:让管理员在下单前就知道「公告」会全屏弹、未读会反复弹。
function notifyTypeChanged(){
  const hint=document.getElementById('notifyTypeHint');
  const isAnn=document.getElementById('notifyNoticeType').value==='announcement';
  hint.textContent=isAnn
    ?'成员每次打开「我的用量」页都会全屏弹出，直到点了「我已阅读」；点「暂时关闭」只关当次，下次进页仍会弹。'
    :'只在成员「我的用量」页右上角铃铛里出现，不打断使用。';
}
function notifyPreview(){
  const box=document.getElementById('notifyPreviewBox');
  const md=document.getElementById('notifyContent').value.trim();
  box.innerHTML=(window.renderMarkdown&&md)?window.renderMarkdown(md):'<span style="color:var(--dim);font-size:12px">（无内容）</span>';
}
function notifyCollectForm(){
  const ids=[].map.call(document.querySelectorAll('#notifyUserChecks input:checked'),function(cb){return cb.value});
  return {
    id:Number(document.getElementById('notifyEditId').value)||undefined,
    title:document.getElementById('notifyTitle').value.trim(),
    content:document.getElementById('notifyContent').value,
    noticeType:document.getElementById('notifyNoticeType').value,
    targetType:document.getElementById('notifyTargetType').value,
    targetKeys:ids,
  };
}
async function notifySaveDraft(){
  const body=notifyCollectForm();
  if(!body.title){setNotifyStatus('请填写标题','error');return}
  if(!body.content.trim()){setNotifyStatus('请填写正文','error');return}
  if(body.targetType==='user'&&!body.targetKeys.length){setNotifyStatus('定向通知请至少选择一位成员','error');return}
  const editing=!!body.id;
  setNotifyStatus('保存中…');
  try{
    const r=await fetch(editing?'/api/notifications/update':'/api/notifications/create',{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify(body)});
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    toast(editing?'草稿已更新':'草稿已保存 — 记得点「发布」才会推送给成员');
    notifyCloseEditor();
    await loadNotifications();
  }catch(e){setNotifyStatus('保存失败: '+e.message,'error')}
}
async function notifyPost(action,id,confirmMsg){
  if(confirmMsg&&!confirm(confirmMsg))return;
  setNotifyStatus('处理中…');
  try{
    const r=await fetch('/api/notifications/'+action,{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({id})});
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
    await loadNotifications();
    setNotifyStatus('','ok');
  }catch(e){setNotifyStatus('操作失败: '+e.message,'error')}
}
function notifyPublish(id){notifyPost('publish',id)}
function notifyUnpublish(id){notifyPost('unpublish',id,'撤回后成员铃铛里会立即消失（已读记录保留，重新发布不重置）。确定撤回？')}
function notifyDelete(id){notifyPost('delete',id,'删除后不可恢复。确定删除这条通知？')}
function openNotifyView(id){
  const n=NOTIFY.rows.find(x=>x.id===id);
  if(!n)return;
  document.getElementById('notifyViewTitle').textContent=n.title;
  document.getElementById('notifyViewMeta').textContent=(n.noticeType==='announcement'?'公告':'通知')+' · '+(n.status==='published'?'发布于 '+notifyTime(n.publishedAt):'草稿 · 创建于 '+notifyTime(n.createdAt))+' · '+notifyTargetSummary(n);
  document.getElementById('notifyViewContent').innerHTML=(window.renderMarkdown&&n.content)?window.renderMarkdown(n.content):h(n.content);
  document.getElementById('notifyViewModal').classList.add('open');
}
function closeNotifyView(){document.getElementById('notifyViewModal').classList.remove('open')}

function updatePointTagLimit(){
  const boxes=Array.prototype.slice.call(document.querySelectorAll('#pointTagPicker input[name="pointTag"]'));
  if(!boxes.length)return;
  const picked=boxes.filter(b=>b.checked).length;
  boxes.forEach(b=>{b.disabled=!b.checked&&picked>=3});
  const hint=document.getElementById('pointTagHint');
  if(hint)hint.textContent=picked>=3?'已选 3/3；要换标签请先取消一个':'最多选 3 个；并排显示在成员「请求方案」列表的方案名下方';
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>setTimeout(updatePointTagLimit,0));
else setTimeout(updatePointTagLimit,0);

