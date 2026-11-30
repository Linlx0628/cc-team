// lib/pages.mjs —— 管理台 / 落地页 HTML 壳函数（纯模板渲染）。
// 从 server.mjs 抽出：运行时依赖经首参 d 注入（server.mjs 持有 PAGE_DEPS）。
// 页面专属样式与脚本已外置 public/assets/，此处仅保留数据引导内联片段。

import { escHtml, escJs } from "./html.mjs";
import { cnDate } from "./time.mjs";
import { QUOTA_RATE_MAX } from "./quota.mjs";
import { PROFILE_TAGS } from "./profile-tags.mjs";
import { normalizePeakHours, isInPeakHours, formatPeakHoursSummary } from "./schedule.mjs";
import { DEFAULT_COST_RATES } from "../production.mjs";

export function settingsHtml(d, errorMsg) {
  const { config, stmts, assets, CSRF_TOKEN, getPublicSettings, getDefaultProfileSuffix, normalizeProfileProtocol, formatModelAliasesInput, ibCacheRows } = d;
  const s = getPublicSettings();
  const errDiv = errorMsg ? `<div style="background:#fff2f0;color:var(--red);border:1px solid #f1c8c2;padding:10px 14px;border-radius:6px;margin-bottom:16px;font-size:13px">${errorMsg}</div>` : "";

  // 方案组调度正在接管某协议（active 指向命名组）时，侧栏方案组编辑器会被只读提示替换：
  // dock 里的编辑器编辑的是基础组，此时展示它会让管理员误以为路由的就是这套顺序。
  // 规则指向 @base 时生效组就是基础组，仍保留编辑器。hidden 只在这里与客户端
  // applyScheduleDockState()（settings.js）里翻转 —— 切换靠 [hidden]，不能给
  // .sidebar-global 加任何 display: CSS 规则，否则作者 CSS 会压过 [hidden] 让切换失效。
  const schedProtos = (s.schedule && s.schedule.protocols) || {};
  const schedSteers = (proto) => {
    const a = schedProtos[proto] && schedProtos[proto].active;
    return !!(a && a.group && a.group !== "@base");
  };
  // 标题固定短语，组名与来源放下面的换行说明里 —— 侧栏窄，标题里塞规则摘要必然截断。
  const schedHintGroup = (proto) => {
    const a = (schedProtos[proto] || {}).active || {};
    return escHtml(a.group || "");
  };
  const schedHintSrc = (proto) => {
    const a = (schedProtos[proto] || {}).active || {};
    return escHtml(a.source === "manual" ? "手动指定" : (a.ruleSummary || "调度规则"));
  };

  // Global users table rows
  const initialSuffix = s.selectedProfileSuffix || getDefaultProfileSuffix();
  const initialAssignments = s.profileAssignments[initialSuffix] || {};
  const initialProfile = s.profiles.find(p => p.suffix === initialSuffix) || s.profiles[0] || {};

  // Default profile group (failover chain for /v1) rendering
  const dpg = (Array.isArray(config.defaultProfileGroup) ? config.defaultProfileGroup : []).filter(n => config.profiles[n]);
  const groupItemsHtml = dpg.map((name, i) => {
    const p = config.profiles[name];
    const bt = p.billingType === "coding_plan" ? "Coding Plan" : p.billingType === "token_plan" ? "Token Plan" : "按量计费";
    return `<div class="group-item" data-name="${escHtml(name)}" style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px"><span style="color:var(--blue);font-weight:600;min-width:20px">${i + 1}</span><span style="flex:1">${escHtml(name)} <span style="color:var(--dim);font-size:11px">${bt}</span></span><button type="button" class="btn btn-outline btn-sm" onclick="event.stopPropagation();moveDefaultGroup('${escJs(name)}',-1)" ${i === 0 ? "disabled" : ""}>↑</button><button type="button" class="btn btn-outline btn-sm" onclick="event.stopPropagation();moveDefaultGroup('${escJs(name)}',1)" ${i === dpg.length - 1 ? "disabled" : ""}>↓</button><button type="button" class="btn btn-outline btn-sm" onclick="event.stopPropagation();removeFromDefaultGroup('${escJs(name)}')">移出</button></div>`;
  }).join("");
  const nonMembersHtml = Object.keys(config.profiles).filter(n => !dpg.includes(n) && config.profiles[n].upstream && normalizeProfileProtocol(config.profiles[n].protocol) === "anthropic").map(name => `<button type="button" class="preset" onclick="event.stopPropagation();addToDefaultGroup('${escJs(name)}')">+ ${escHtml(name)}</button>`).join("");

  // Responses group (failover chain for /v1/responses) — protocol-pure by construction.
  const rpg = (Array.isArray(config.responsesProfileGroup) ? config.responsesProfileGroup : [])
    .filter(n => config.profiles[n] && normalizeProfileProtocol(config.profiles[n].protocol) === "responses");
  const responsesGroupItemsHtml = rpg.map((name, i) => {
    const p = config.profiles[name];
    const bt = p.billingType === "coding_plan" ? "Coding Plan" : p.billingType === "token_plan" ? "Token Plan" : "按量计费";
    return `<div class="group-item" data-name="${escHtml(name)}" style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px"><span style="color:var(--blue);font-weight:600;min-width:20px">${i + 1}</span><span style="flex:1">${escHtml(name)} <span style="color:var(--dim);font-size:11px">${bt}</span></span><button type="button" class="btn btn-outline btn-sm" onclick="event.stopPropagation();moveResponsesGroup('${escJs(name)}',-1)" ${i === 0 ? "disabled" : ""}>↑</button><button type="button" class="btn btn-outline btn-sm" onclick="event.stopPropagation();moveResponsesGroup('${escJs(name)}',1)" ${i === rpg.length - 1 ? "disabled" : ""}>↓</button><button type="button" class="btn btn-outline btn-sm" onclick="event.stopPropagation();removeFromResponsesGroup('${escJs(name)}')">移出</button></div>`;
  }).join("");
  const responsesNonMembersHtml = Object.keys(config.profiles).filter(n => !rpg.includes(n) && config.profiles[n].upstream && normalizeProfileProtocol(config.profiles[n].protocol) === "responses").map(name => `<button type="button" class="preset" onclick="event.stopPropagation();addToResponsesGroup('${escJs(name)}')">+ ${escHtml(name)}</button>`).join("");

  // Sidebar profile card, protocol-aware: the group HEAD of each protocol gets
  // the 默认入口 badge (anthropic head via isDefault, responses head via group
  // order), and the activate button targets that protocol's default entry.
  const profileCard = (p) => {
    const host = p.upstream.replace(/^https?:\/\//, "").replace(/\/.*/, "");
    const isResponses = p.protocol === "responses";
    const isRespDefault = p.inResponsesGroup && p.responsesGroupOrder === 0;
    const isHead = p.isDefault || isRespDefault;
    const suffixLabel = '<span style="color:var(--accent);font-size:10px">/'+ escHtml(p.suffix)+'</span>' + (isHead ? ' <span style="color:var(--green);font-size:10px">默认入口</span>' : '') + (isResponses ? ' <span style="color:var(--blue);font-size:10px">Responses</span>' : '');
    const peakList = normalizePeakHours(p.peakHours);
    const inPeakNow = isInPeakHours(peakList);
    const peakLabel = peakList.length > 0
      ? `<div class="pl-users" style="${inPeakNow ? "color:var(--orange);font-weight:600" : ""}">${escHtml(formatPeakHoursSummary(peakList))}${inPeakNow ? " · 高峰中" : ""}</div>`
      : "";
    // Only surface the rate when weighting is actually in effect for this profile.
    const effRate = inPeakNow ? p.peakQuotaRate : p.offPeakQuotaRate;
    const customCount = Object.keys(p.modelQuotaRates || {}).length;
    const rateLabel = (p.peakQuotaRate !== 1 || p.offPeakQuotaRate !== 1 || customCount > 0)
      ? `<div class="pl-users" style="color:var(--accent)">配额 ×${effRate}<span style="color:var(--dim)"> （峰 ×${p.peakQuotaRate} / 谷 ×${p.offPeakQuotaRate}${customCount > 0 ? ` · ${customCount} 个模型单独定价` : ""}）</span></div>`
      : "";
    return `<div class="pl-item${p.suffix === initialSuffix ? " active" : ""}" id="pl-${escHtml(p.name)}" onclick="editProfile('${escJs(p.name)}')">
<div class="pl-name">${escHtml(p.name)} ${suffixLabel}</div>
<div class="pl-host">${escHtml(host)}</div>
<div class="pl-users">${p.userCount}位用户</div>
${peakLabel}
${rateLabel}
<div class="pl-actions">
  ${'<button class="pl-activate" onclick="event.stopPropagation();testProfile(\'' + escJs(p.name) + '\',this)">测试</button>'}
  ${!isHead ? '<button class="pl-activate" onclick="event.stopPropagation();setDefaultProfile(\'' + escJs(p.name) + '\',\'' + (isResponses ? "responses" : "anthropic") + '\')">设为默认入口</button>' : ''}
  ${'<button class="pl-activate" onclick="event.stopPropagation();cloneProfile(\'' + escJs(p.name) + '\')">复制</button>'}
  ${'<button class="pl-activate" onclick="event.stopPropagation();copyProfileCode(this,\'' + escJs(p.name) + '\')">复制代码</button>'}
  ${'<button class="pl-activate" onclick="event.stopPropagation();renameProfile(\'' + escJs(p.name) + '\')">重命名</button>'}
  ${!p.isDefault ? '<button class="pl-delete" onclick="event.stopPropagation();deleteProfile(\'' + escJs(p.name) + '\')">删除</button>' : ''}
</div></div>`;
  };
  const anthProfiles = s.profiles.filter(p => p.protocol !== "responses");
  const respProfiles = s.profiles.filter(p => p.protocol === "responses");

  // Today's manual quota ops (bonus / reset), now keyed by POOL. The badge needs
  // to appear under every member profile of the pool (the op affects them all),
  // so the map is suffix → set of user keys.
  const quotaOpsByPool = {};
  for (const r of stmts.todayQuotaOps.all(cnDate())) {
    quotaOpsByPool[r.pool] = quotaOpsByPool[r.pool] || {};
    quotaOpsByPool[r.pool][r.user_key] = { bonus: r.bonus || 0, reset_baseline: r.reset_baseline || 0 };
  }
  const quotaOpsJson = JSON.stringify(quotaOpsByPool).replace(/</g, "\\x3c");
  const quotaPoolCount = (s.quotaPools || []).length;

  const globalUserRows = Object.entries(s.globalUsers).map(([k, v]) => {
    const isObj = typeof v === "object" && v !== null;
    const username = isObj ? (v.username || "") : (typeof v === "string" ? v : "");
    const expiresAt = isObj ? (v.expiresAt || "") : "";
    const disabled = isObj ? !!v.disabled : false;
    const superUser = isObj ? !!(v.superUser || v.admin) : false;
    return `<tr>
<td><code style="font-size:11px;color:var(--accent);user-select:all;cursor:pointer" title="点击复制" onclick="navigator.clipboard.writeText('${escJs(k)}')">${escHtml(k)}</code></td>
<td><input type="text" name="gu_un_${escHtml(k)}" value="${escHtml(username)}" style="width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:4px;font-size:12px" placeholder="用户名"></td>
<td><input type="datetime-local" name="gu_ex_${escHtml(k)}" value="${escHtml(expiresAt)}" onclick="openDateTimePicker(this)" style="width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:3px 6px;border-radius:4px;font-size:11px;font-family:monospace" title="留空=永不过期"></td>
<td><label style="display:inline-flex;align-items:center;gap:4px;margin:0;cursor:pointer;white-space:nowrap"><input type="checkbox" name="gu_dis_${escHtml(k)}" ${disabled ? "checked" : ""} style="width:auto;accent-color:var(--red)"><span style="font-size:11px;color:${disabled ? "var(--red)" : "var(--dim)"}">${disabled ? "已禁用" : "正常"}</span></label></td>
<td><label style="display:inline-flex;align-items:center;gap:4px;margin:0;cursor:pointer;white-space:nowrap" title="超级用户：可直连任意方案并借用其真实Key，不受限制策略约束"><input type="checkbox" name="gu_su_${escHtml(k)}" ${superUser ? "checked" : ""} style="width:auto;accent-color:var(--accent)"><span style="font-size:11px;color:${superUser ? "var(--accent)" : "var(--dim)"}">${superUser ? "不限" : "常规"}</span></label></td>
<td><button type="button" onclick="deleteGlobalUser('${escJs(k)}')" style="background:#fff2f0;color:var(--red);border:1px solid #f1c8c2;padding:2px 8px;border-radius:4px;cursor:pointer;font-size:11px;white-space:nowrap">删除</button></td></tr>`;
  }).join("");

  // Profile user rows (key assignment): real key + disable only. Quota lives in
  // the pool and is edited on the 额度池 page — keeping it here would present the
  // same allowance under every member profile, reading as "one user, many limits".
  const profileUserRows = Object.entries(s.globalUsers).map(([k, v]) => {
    const isObj = typeof v === "object" && v !== null;
    const username = isObj ? (v.username || "") : (typeof v === "string" ? v : "");
    const globalDisabled = isObj ? !!v.disabled : false;
    const pu = initialAssignments[k];
    const realKey = pu ? (typeof pu === "string" ? pu : (pu.key || "")) : "";
    const profileDisabled = pu ? (typeof pu === "object" ? !!pu.disabled : false) : false;
    const rowStyle = globalDisabled ? "opacity:0.4" : "";
    return `<tr style="${rowStyle}">
<td><code style="font-size:11px;color:var(--accent)">${escHtml(k)}</code></td>
<td>${escHtml(username)}</td>
<td><input type="text" name="pu_rk_${escHtml(k)}" value="${escHtml(realKey)}" style="width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:4px;font-size:12px;font-family:monospace" placeholder="真实Key (必填)"></td>
<td><label style="display:inline-flex;align-items:center;gap:4px;margin:0;cursor:pointer;white-space:nowrap"><input type="checkbox" name="pu_dis_${escHtml(k)}" ${profileDisabled ? "checked" : ""} style="width:auto;accent-color:var(--orange)"><span style="font-size:11px;color:${profileDisabled ? "var(--orange)" : "var(--dim)"}">${profileDisabled ? "已禁用" : "正常"}</span></label></td></tr>`;
  }).join("");

  // 方案设置里也直接维护「该方案的真实 Key 分配」，与用户管理共用同一份
  // config.profiles[name].users；两边保存互不覆盖，写的是同一个对象。
  const profileSettingsKeyRows = Object.entries(s.globalUsers).map(([k, v]) => {
    const isObj = typeof v === "object" && v !== null;
    const username = isObj ? (v.username || "") : (typeof v === "string" ? v : "");
    const globalDisabled = isObj ? !!v.disabled : false;
    const pu = initialAssignments[k];
    const realKey = pu ? (typeof pu === "string" ? pu : (pu.key || "")) : "";
    const profileDisabled = pu ? (typeof pu === "object" ? !!pu.disabled : false) : false;
    return `<tr style="${globalDisabled ? "opacity:0.4" : ""}">
<td><code style="font-size:11px;color:var(--accent)">${escHtml(k)}</code></td>
<td>${escHtml(username || "—")}</td>
<td><input type="text" name="pu_rk_${escHtml(k)}" value="${escHtml(realKey)}" style="width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:4px;font-size:12px;font-family:monospace" placeholder="真实 Key（必填）"></td>
<td><label style="display:inline-flex;align-items:center;gap:4px;margin:0;cursor:pointer;white-space:nowrap"><input type="checkbox" name="pu_dis_${escHtml(k)}" ${profileDisabled ? "checked" : ""} style="width:auto;accent-color:var(--orange)"><span style="font-size:11px;color:${profileDisabled ? "var(--orange)" : "var(--dim)"}">${profileDisabled ? "已禁用" : "正常"}</span></label></td></tr>`;
  }).join("");

  // 方案级点数上限：只影响启用点数预算的成员；空行不落盘。
  const profileLimitCfg = (s.profilePointLimits || {})[initialProfile.name] || {};
  const pplTotal = profileLimitCfg.total || {};
  const pplUsers = profileLimitCfg.users || {};
  const periodSelect = (name, value) => `<select name="${escHtml(name)}" style="width:92px;height:32px;box-sizing:border-box;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 6px;border-radius:4px;font-size:12px">
<option value="day" ${value === "day" ? "selected" : ""}>日</option>
<option value="week" ${value === "week" ? "selected" : ""}>周</option>
<option value="month" ${(!value || value === "month") ? "selected" : ""}>月</option></select>`;
  const profileLimitRows = Object.entries(s.globalUsers).map(([k, v]) => {
    const isObj = typeof v === "object" && v !== null;
    const username = isObj ? (v.username || "") : (typeof v === "string" ? v : "");
    const globalDisabled = isObj ? !!v.disabled : false;
    const row = pplUsers[k] || {};
    return `<tr style="${globalDisabled ? "opacity:0.45" : ""}">
<td><code style="font-size:11px;color:var(--accent)">${escHtml(k)}</code><div style="font-size:11px;color:var(--dim)">${escHtml(username || "—")}</div></td>
<td><label class="checkline" style="margin:0"><input class="cbx" type="checkbox" name="ppl_${escHtml(k)}_enabled" ${row.enabled ? "checked" : ""}><span>启用</span></label></td>
<td><input type="number" name="ppl_${escHtml(k)}_points" value="${row.points || 0}" min="0" max="10000000" step="1" style="width:110px;height:32px;box-sizing:border-box;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:4px;font-size:12px"></td>
<td>${periodSelect(`ppl_${k}_period`, row.period || "month")}</td>
<td><input type="date" name="ppl_${escHtml(k)}_starts" value="${escHtml(row.startsAt || "")}" style="width:140px;height:32px;box-sizing:border-box;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 8px;border-radius:4px;font-size:12px" title="留空=保存时从今天起算；填更早日期会计算已有用量"></td>
<td style="color:var(--dim);font-size:11px">${row.enabled ? "已启用" : "—"}</td></tr>`;
  }).join("");

  const peakAliasesText = formatModelAliasesInput(s.peakModelAliases || {});
  const settingsJson = JSON.stringify(s).replace(/</g, "\\x3c");

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2096%2096%22%3E%3Crect%20width%3D%2296%22%20height%3D%2296%22%20rx%3D%2222%22%20fill%3D%22%232f6e50%22%2F%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23fbfbf8%22%20stroke-width%3D%2213%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%20transform%3D%22translate(48%2048)%20scale(0.88)%20translate(-48%20-48)%22%3E%3Cpath%20d%3D%22M37%2026.5H31.5Q20.5%2026.5%2020.5%2037.5V58.5Q20.5%2069.5%2031.5%2069.5H37%22%2F%3E%3Cpath%20d%3D%22M59%2026.5H64.5Q75.5%2026.5%2075.5%2037.5V58.5Q75.5%2069.5%2064.5%2069.5H59%22%2F%3E%3C%2Fg%3E%3Ccircle%20cx%3D%2248%22%20cy%3D%2248%22%20r%3D%226.2%22%20fill%3D%22%23fbfbf8%22%2F%3E%3C%2Fsvg%3E">
<title>设置 - CC Team</title>
<link rel="stylesheet" href="${assets.url("theme.css")}">
<link rel="stylesheet" href="${assets.url("settings.css")}"></head><body data-theme="editorial-light">
<div class="layout">
<div class="sidebar">
<div class="sidebar-hd"><div class="sidebar-brand"><svg class="brand-logo" width="24" height="24" viewBox="0 0 96 96" aria-hidden="true"><rect width="96" height="96" rx="22" fill="#2f6e50"/><g fill="none" stroke="#fbfbf8" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" transform="translate(48 48) scale(0.9) translate(-48 -48)"><path d="M37 26.5H31.5Q20.5 26.5 20.5 37.5V58.5Q20.5 69.5 31.5 69.5H37"/><path d="M59 26.5H64.5Q75.5 26.5 75.5 37.5V58.5Q75.5 69.5 64.5 69.5H59"/></g><circle cx="48" cy="48" r="4.95" fill="#fbfbf8"/></svg><h1>配置方案</h1></div><a href="/dashboard">返回面板</a></div>
<div class="proto-tabs" id="protoTabs">
  <button type="button" class="proto-tab on" data-tab="anthropic" onclick="switchProtoTab('anthropic')">Anthropic<small>Claude Code · /v1</small></button>
  <button type="button" class="proto-tab" data-tab="responses" onclick="switchProtoTab('responses')">OpenAI<small>Codex · /v1/responses</small></button>
</div>
<div class="proto-pane" data-proto="anthropic">
  <div class="proto-pane-hd"><span>Anthropic 方案 <span class="proto-entry">入口 /v1</span></span><button type="button" class="btn btn-outline btn-sm" onclick="openProfileModal('anthropic')">+ 新建</button></div>
  <div class="proto-pane-hint">Claude Code 走这里；默认入口与 failover 仅影响 /v1</div>
  <div class="sidebar-list" id="profileListBox-anthropic">${anthProfiles.map(profileCard).join("") || '<div style="padding:0 12px 8px;font-size:11px;color:var(--dim)">暂无 Anthropic 方案</div>'}</div>
</div>
<div class="proto-pane" data-proto="responses" style="display:none">
  <div class="proto-pane-hd"><span>OpenAI 方案 <span class="proto-entry">入口 /v1/responses</span></span><button type="button" class="btn btn-outline btn-sm" onclick="openProfileModal('responses')">+ 新建</button></div>
  <div class="proto-pane-hint">Codex 走 /v1/responses；与 Claude Code 完全隔离</div>
  <div class="sidebar-list" id="profileListBox-responses">${respProfiles.map(profileCard).join("") || '<div style="padding:0 12px 8px;font-size:11px;color:var(--dim)">暂无 OpenAI 方案 — Codex 请求将返回 503</div>'}</div>
</div>
<div class="sidebar-dock">
  <div class="sidebar-global" data-proto="anthropic" id="groupBox-anthropic" style="padding:8px 12px"${schedSteers("anthropic") ? " hidden" : ""}>
    <div style="font-size:11px;font-weight:650;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between">
      <span style="min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">默认方案组</span>
      <div style="display:flex;align-items:center;gap:6px;flex:none">
        <button type="button" class="btn btn-outline btn-sm" data-grouppop-btn onclick="toggleGroupAddPop('defaultGroupAddPop',this)" style="font-size:10px;padding:3px 8px">＋ 加入</button>
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;font-size:10px;font-weight:400;white-space:nowrap" title="全局设置：同时作用于两个协议的方案组；勾选后**基础组与调度组的成员**都不允许带 /方案后缀直连（直连会绕过 failover，等于绕开限额降级）"><input type="checkbox" id="restrictGroupSuffixCb" class="restrict-group-suffix-cb" ${config.restrictGroupSuffix !== false ? "checked" : ""} onchange="setRestrictGroupSuffix(this.checked)" style="width:auto;accent-color:var(--accent)"> 限制直连</label>
      </div>
    </div>
    <div id="defaultGroupList" style="margin-bottom:6px">${groupItemsHtml || '<span style="font-size:11px;color:var(--dim)">组为空 — 至少加入 2 个方案以启用 failover</span>'}</div>
    <div class="group-add-pop" id="defaultGroupAddPop">
      <div class="gap-hd">未加入的 Anthropic 方案</div>
      ${nonMembersHtml || '<div class="gap-empty">没有可加入的方案</div>'}
    </div>
  </div>
  <div class="sidebar-global" data-proto="anthropic" id="schedDockHint-anthropic" style="padding:8px 12px"${schedSteers("anthropic") ? "" : " hidden"}>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
      <span style="font-size:11px;font-weight:650;white-space:nowrap">方案组调度生效中</span>
      <button type="button" class="btn btn-outline btn-sm" onclick="openPlanScheduleView()" style="font-size:10px;padding:3px 8px;flex:none">查看调度</button>
    </div>
    <div style="font-size:11px;color:var(--dim);margin-bottom:6px">当前按「<span id="schedDockHintText-anthropic">${schedHintGroup("anthropic")}</span>」路由（<span id="schedDockHintSrc-anthropic">${schedHintSrc("anthropic")}</span>）。侧栏方案组暂不生效，规则结束后自动恢复编辑。</div>
    <label style="display:flex;align-items:center;gap:4px;cursor:pointer;font-size:10px" title="全局设置：同时作用于两个协议的方案组；勾选后**基础组与调度组的成员**都不允许带 /方案后缀直连（直连会绕过 failover，等于绕开限额降级）"><input type="checkbox" class="restrict-group-suffix-cb" ${config.restrictGroupSuffix !== false ? "checked" : ""} onchange="setRestrictGroupSuffix(this.checked)" style="width:auto;accent-color:var(--accent)"> 限制直连</label>
  </div>
  <div class="sidebar-global" data-proto="responses" id="groupBox-responses" style="padding:8px 12px;display:none"${schedSteers("responses") ? " hidden" : ""}>
    <div style="font-size:11px;font-weight:650;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between">
      <span style="min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">OpenAI 方案组</span>
      <div style="display:flex;align-items:center;gap:6px;flex:none">
        <button type="button" class="btn btn-outline btn-sm" data-grouppop-btn onclick="toggleGroupAddPop('responsesGroupAddPop',this)" style="font-size:10px;padding:3px 8px">＋ 加入</button>
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;font-size:10px;font-weight:400;white-space:nowrap" title="全局设置：同时作用于两个协议的方案组；勾选后**基础组与调度组的成员**都不允许带 /方案后缀直连（直连会绕过 failover，等于绕开限额降级）"><input type="checkbox" id="restrictGroupSuffixCb2" class="restrict-group-suffix-cb" ${config.restrictGroupSuffix !== false ? "checked" : ""} onchange="setRestrictGroupSuffix(this.checked)" style="width:auto;accent-color:var(--accent)"> 限制直连</label>
      </div>
    </div>
    <div id="responsesGroupList" style="margin-bottom:6px">${responsesGroupItemsHtml || '<span style="font-size:11px;color:var(--dim)">组为空 — Codex 请求将返回 503</span>'}</div>
    <div class="group-add-pop" id="responsesGroupAddPop">
      <div class="gap-hd">未加入的 OpenAI 方案</div>
      ${responsesNonMembersHtml || '<div class="gap-empty">没有可加入的方案</div>'}
    </div>
  </div>
  <div class="sidebar-global" data-proto="responses" id="schedDockHint-responses" style="padding:8px 12px;display:none"${schedSteers("responses") ? "" : " hidden"}>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
      <span style="font-size:11px;font-weight:650;white-space:nowrap">方案组调度生效中</span>
      <button type="button" class="btn btn-outline btn-sm" onclick="openPlanScheduleView()" style="font-size:10px;padding:3px 8px;flex:none">查看调度</button>
    </div>
    <div style="font-size:11px;color:var(--dim);margin-bottom:6px">当前按「<span id="schedDockHintText-responses">${schedHintGroup("responses")}</span>」路由（<span id="schedDockHintSrc-responses">${schedHintSrc("responses")}</span>）。侧栏方案组暂不生效，规则结束后自动恢复编辑。</div>
    <label style="display:flex;align-items:center;gap:4px;cursor:pointer;font-size:10px" title="全局设置：同时作用于两个协议的方案组；勾选后**基础组与调度组的成员**都不允许带 /方案后缀直连（直连会绕过 failover，等于绕开限额降级）"><input type="checkbox" class="restrict-group-suffix-cb" ${config.restrictGroupSuffix !== false ? "checked" : ""} onchange="setRestrictGroupSuffix(this.checked)" style="width:auto;accent-color:var(--accent)"> 限制直连</label>
  </div>
<div class="sidebar-nav">
  <button type="button" class="nav-btn" id="quotaPoolNav" onclick="openQuotaPoolView()" title="额度池（${quotaPoolCount} 个池）——共享额度与定价">额度池</button>
  <button type="button" class="nav-btn" id="pointBudgetNav" onclick="openPointBudgetView()" title="点数预算——按成员周期预算与模型倍率扣点">点数预算</button>
  <button type="button" class="nav-btn" id="dataManagementNav" onclick="openDataManagementView()" title="全局数据管理——导入、备份与清空">数据管理</button>
  <button type="button" class="nav-btn" id="auditLogNav" onclick="openAuditLogView()" title="操作日志——谁在何时改了什么">操作日志</button>
  <button type="button" class="nav-btn" id="quotaRequestNav" onclick="openQuotaRequestView()" title="加量申请——成员发起的用量增加申请">加量申请<span id="qrPendingBadge" style="display:none;margin-left:6px;background:var(--orange);color:#fff;border-radius:8px;font-size:10px;padding:1px 6px;vertical-align:1px"></span></button>
  <button type="button" class="nav-btn" id="planScheduleNav" onclick="openPlanScheduleView()" title="方案组调度——预先排列多套方案组，按星期与时段自动切换优先级">方案组调度</button>
  <button type="button" class="nav-btn" id="codeReviewNav" onclick="openCodeReviewView()" title="代码评审——按仓库白名单拉代码做行级评审">代码评审</button>
</div>
<div class="sidebar-ft" style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn btn-outline btn-sm" id="upstreamQuotaNav" onclick="openUpstreamQuotaView()" title="上游额度——读取各平台官方余额 / 套餐窗口，展示在 dashboard「上游额度」菜单" style="flex:1 1 100%">上游额度</button><button class="btn btn-outline btn-sm" id="userManageNav" onclick="openUserManageView()" style="flex:1">用户管理</button><button class="btn btn-outline btn-sm" id="notifyManageNav" onclick="openNotifyManageView()" style="flex:1">通知管理</button></div>
</div>
</div>
<div class="main">
${errDiv}
<form method="post" action="/api/settings-save" id="settingsForm">
<input type="hidden" name="_csrf" id="csrfToken" value="${CSRF_TOKEN}">
<input type="hidden" name="profileName" id="profileNameInput" value="${escHtml(initialProfile.name || "")}">
<input type="hidden" name="profileSuffix" id="profileSuffixInput" value="${escHtml(initialSuffix)}">

<h2>上游代理 <span class="status ${s.circuitBreaker.state === 'CLOSED' ? 'status-ok' : s.circuitBreaker.state === 'OPEN' ? 'status-err' : 'status-warn'}">${s.circuitBreaker.state === 'CLOSED' ? '正常' : s.circuitBreaker.state === 'HALF_OPEN' ? '探测中' : s.circuitBreaker.state === 'OPEN' ? '熔断中' : '未配置'}</span></h2>
<div class="section">
<div class="row">
<div><label>上游 API 地址<span class="req">*</span></label><input type="text" name="upstream" value="${s.upstream}" placeholder="https://open.bigmodel.cn/api/anthropic"></div>
<div><label>URL 后缀 <span style="font-size:11px;color:var(--dim);font-weight:400">(所有方案必填)</span></label><input type="text" name="suffix" id="suffixInput" value="${escHtml(initialSuffix)}" placeholder="如: glm" oninput="updateAccessUrl()"></div>
</div>
<div class="row" id="responsesPathRow" style="${initialProfile.protocol === "responses" ? "" : "display:none"}">
<div><label>Responses 出站端点 <span style="font-size:11px;color:var(--dim);font-weight:400">仅 Responses(Codex) 方案</span></label><input type="text" name="responsesPath" id="responsesPathInput" value="${escHtml(initialProfile.responsesPath || "/v1/responses")}" placeholder="/v1/responses 或 /responses"><span class="note">网关会把这个端点拼到上游地址后（多数上游用 /v1/responses；火山 Coding Plan 用 /responses）。</span></div>
</div>
<div class="note" id="accessUrlPreview" style="margin-top:8px;color:var(--green)">接入地址: http://&lt;host&gt;:6789/v1</div>
<div class="note">熔断期间请求自动切换到默认组的下一个方案；冷却结束后会自动放行探测请求，上游恢复即切回本方案，无需手工干预。</div>
</div>

<h2>模型别名<span class="req">*必填</span></h2>
<div class="section">
<label>通用模型别名 — 一行一个别名，别名与实际模型一一对应<span class="req">*必填</span></label>
<div class="alias-toolbar">
  <span style="font-size:11px;color:var(--dim);line-height:24px">快捷添加：</span>
  <button type="button" class="preset" onclick="addAliasRow('jx-fable')">jx-fable</button>
  <button type="button" class="preset" onclick="addAliasRow('jx-opus')">jx-opus</button>
  <button type="button" class="preset" onclick="addAliasRow('jx-haiku')">jx-haiku</button>
  <button type="button" class="preset" onclick="addAliasRow('jx-sonnet')">jx-sonnet</button>
  <button type="button" class="preset" onclick="addAliasRow('')">＋自定义别名</button>
</div>
<div class="alias-head"><span>别名</span><span>实际模型</span><span>上下文长度</span><span>多模态</span><span></span></div>
<div id="aliasRows"></div>
<datalist id="stdAliasList"><option value="jx-fable"></option><option value="jx-opus"></option><option value="jx-haiku"></option><option value="jx-sonnet"></option></datalist>
<div class="note">至少配置 1 行完整别名。「多模态」勾选表示该别名原生支持图片（直通，不转述）；不勾选的别名贴图时网关会自动转述（见下方辅助模型设置）。上下文长度写入成员 Codex 接入配置的 models.json。删除行后行号自动重排。</div>
<label style="margin-top:14px">高峰期别名覆盖（可选，仅覆盖上方同名别名）</label>
<div class="alias-toolbar">
  <button type="button" class="preset" onclick="addPeakRow()">＋添加覆盖</button>
</div>
<div class="alias-head"><span>别名</span><span>实际模型</span><span></span></div>
<div id="peakRows"></div>
<div class="note">仅在下方「高峰时段」命中时生效（按北京时间判断）：被覆盖的别名在高峰期改用这里的实际模型，未覆盖的沿用默认映射。可用来在高峰期把昂贵模型换成便宜的。</div>
</div>

<h2>允许模型<span style="font-size:11px;color:var(--dim);font-weight:400">由别名自动生成，不可手动编辑</span></h2>
<div class="section">
<div id="allowedTags" class="tag-row"></div>
<div class="note" id="allowedModelsNote">自动汇总上方所有别名（含高峰期覆盖）的实际模型并去重。不在列表中的模型请求将被拦截返回 403。</div>
</div>

<h2>图片识别辅助模型<span style="font-size:11px;color:var(--dim);font-weight:400">Claude Code 与 Codex 方案通用</span></h2>
<div class="section">
<div class="note" style="margin-bottom:10px">图片识别专用方案（全局）：${(config.imageBridge || {}).profile ? `已配置「${escHtml((config.imageBridge || {}).profile)}」，所有方案的转述固定走该方案，此处的辅助模型选择不参与` : "未配置（转述跟随成员所在方案）"}。在顶部「数据管理」页签的全局配置表单中设置。</div>
<div class="row">
<div><label>辅助模型（用于识别图片，可选）</label>
<select name="imgBridgeModel" id="imgBridgeModel">
<option value="">自动（勾选多模态的别名中取第一个）</option>
${(() => { const mm = initialProfile.modelMultimodal || {}; const aliases = initialProfile.modelAliases || {}; return Object.keys(aliases).filter(a => mm[a] !== false).map(a => `<option value="${escHtml(aliases[a])}" ${initialProfile.imageBridge?.model === aliases[a] ? "selected" : ""}>${escHtml(a)} → ${escHtml(aliases[a])}</option>`).join("") })()}
</select>
</div>
<div style="align-self:flex-end"><span class="note">勾选了「多模态」的别名收到图片会原样直通；未勾选的别名收到图片时（Claude Code 与 Codex 均生效），会自动用此辅助模型转述后再交给原模型。同图自动缓存，多轮对话不重复识别。辅助模型的每次新图片识别会产生少量额外 token。若已配置全局「图片识别专用方案」，则转述请求一律走该方案，这里的辅助模型选择不再参与。</span></div>
</div>
<div class="row" style="align-items:center;gap:10px;margin-top:6px">
<button type="button" class="btn btn-outline btn-sm" onclick="clearImageBridgeCache()">清空转述缓存</button>
<span class="note" id="ibCacheCount">${ibCacheRows()}</span>
</div>
</div>

<h2>计费类型</h2>
<div class="section">
<label>该方案的计费模式（仅用于展示；默认方案组里通常把 Coding Plan 排在按量计费之前）</label>
<select name="billingType">
  <option value="coding_plan" ${initialProfile.billingType === "coding_plan" ? "selected" : ""}>Coding Plan（套餐限额，触发 429 自动切换）</option>
  <option value="token_plan" ${initialProfile.billingType === "token_plan" ? "selected" : ""}>Token Plan（包年/包月）</option>
  <option value="on_demand" ${(!initialProfile.billingType || initialProfile.billingType === "on_demand") ? "selected" : ""}>按量计费（无限额，通常作 failover 兜底）</option>
</select>
<label class="checkline" style="align-items:flex-start;gap:10px;margin-top:14px">
  <input class="cbx" type="checkbox" name="pointsEligible" ${initialProfile.pointsEligible !== false ? "checked" : ""} style="margin-top:3px;flex:0 0 auto">
  <span style="flex:1;min-width:0">支持点数计费<span style="display:block;font-size:11px;color:var(--dim);font-weight:400;margin-top:3px;line-height:1.55">关闭后，开启点数预算的成员不会被自动路由到该方案，不能用 /后缀 直连，也不能把它设为首选；未开启点数预算的成员不受影响。</span></span>
</label>
<input type="hidden" name="pointsEligiblePresent" value="1">
<label class="checkline" style="align-items:flex-start;gap:10px;margin-top:14px">
  <input class="cbx" type="checkbox" name="allowDirectConnect" ${initialProfile.allowDirectConnect ? "checked" : ""} style="margin-top:3px;flex:0 0 auto">
  <span style="flex:1;min-width:0">允许成员直连（绕过方案组限制）<span style="display:block;font-size:11px;color:var(--dim);font-weight:400;margin-top:3px;line-height:1.55">勾选后，<b>点数计费</b>且分配了真实 Key 的成员可以带 /后缀/ 直连该方案，即使它是方案组（默认组/调度组）成员；额度池计费成员不适用，仍走组调度。适合点数成员要用多个 Agent 工具各钉一个方案的场景：每个工具配各自的 /后缀/ 入口地址。直连仍受「支持点数计费」与方案点数上限约束；组内其他方案照旧只能走 /v1 入口 failover。</span></span>
</label>
<input type="hidden" name="allowDirectConnectPresent" value="1">
</div>

<h2>方案真实 Key 分配 <span style="font-size:11px;color:var(--dim);font-weight:400">按方案独立授权；与「用户管理」是同一份数据，两边都可以改</span></h2>
<div class="section">
<div class="note" style="margin:0 0 8px">真实 Key 必填，成员才能使用此方案；全局禁用用户会灰显。这里保存只影响当前方案，不会改动其他方案的分配。</div>
<div style="overflow-x:auto">
<table>
<thead><tr><th>虚拟 Key</th><th>用户名称</th><th>真实 Key</th><th style="width:80px">方案禁用</th></tr></thead>
<tbody id="profileSettingsKeyBody">${profileSettingsKeyRows}</tbody>
</table>
</div>
</div>

<h2>方案点数上限 <span style="font-size:11px;color:var(--dim);font-weight:400">只对启用点数预算的成员生效；自动路由会跳过已达上限的方案，手动首选/后缀直连会直接报错</span></h2>
<div class="section">
<div class="note" style="margin:0 0 10px">用于限制某个成员在这个方案上的点数消耗，和成员的总点数预算叠加生效。上限从「起始日」开始累计；留空则保存时按当天起算，避免月中新加限制被历史用量立刻拦住。<br>本方案总上限可选：开启后所有成员合计不能超过该值，和单人上限同时满足更严格的那个。</div>
<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;padding:10px;border:1px dashed var(--border);border-radius:8px;margin-bottom:12px">
  <div><label>一键设置点数</label><input type="number" id="pplBulkPoints" value="100" min="0" max="10000000" step="1" style="width:120px;height:32px;box-sizing:border-box" placeholder="如 100"></div>
  <div><label>周期</label><select id="pplBulkPeriod" style="width:92px;height:32px;box-sizing:border-box"><option value="day">日</option><option value="week">周</option><option value="month" selected>月</option></select></div>
  <div><label>起始日</label><input type="date" id="pplBulkStarts" style="width:150px;height:32px;box-sizing:border-box"></div>
  <label class="checkline" style="margin:0 0 6px"><input class="cbx" type="checkbox" id="pplBulkEnable" checked><span>同时启用</span></label>
  <button type="button" class="btn btn-outline btn-sm" onclick="fillAllProfilePointLimitRows()">应用到所有成员</button>
  <span class="note" style="margin:0 0 6px">只填入表格，仍需点「保存设置」才会生效。</span>
</div>
<div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;padding:10px;border:1px solid var(--border);border-radius:8px;margin-bottom:12px;background:var(--bg-soft,#f7f7f5)">
  <label class="checkline" style="margin:0"><input class="cbx" type="checkbox" id="pplTotalEnabled" name="ppl_total_enabled" ${pplTotal.enabled ? "checked" : ""}><span style="font-weight:600">本方案总上限</span></label>
  <div><label>点数</label><input type="number" id="pplTotalPoints" name="ppl_total_points" value="${pplTotal.points || 0}" min="0" max="10000000" step="1" style="width:120px;height:32px;box-sizing:border-box"></div>
  <div><label>周期</label><select id="pplTotalPeriod" name="ppl_total_period" style="width:92px;height:32px;box-sizing:border-box;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:4px 6px;border-radius:4px;font-size:12px"><option value="day" ${pplTotal.period === "day" ? "selected" : ""}>日</option><option value="week" ${pplTotal.period === "week" ? "selected" : ""}>周</option><option value="month" ${(!pplTotal.period || pplTotal.period === "month") ? "selected" : ""}>月</option></select></div>
  <div><label>起始日</label><input type="date" id="pplTotalStarts" name="ppl_total_starts" value="${escHtml(pplTotal.startsAt || "")}" style="width:150px;height:32px;box-sizing:border-box"></div>
</div>
<div style="overflow-x:auto"><table>
<thead><tr><th>成员</th><th style="width:80px">启用</th><th style="width:120px">点数</th><th style="width:120px">周期</th><th style="width:150px">起始日</th><th style="width:70px">状态</th></tr></thead>
<tbody id="profilePointLimitBody">${profileLimitRows}</tbody>
</table></div>
<input type="hidden" name="profilePointLimitsPresent" value="1">
</div>

<h2>额度池 <span style="font-size:11px;color:var(--dim);font-weight:400">同一上游套餐的方案应放进同一个池，共享额度判定；配额只计输入+输出，北京时间每日0点重置</span></h2>
<div class="section">
<label>所属额度池 — 该方案及同池所有方案的用量合并计入同一份每日额度</label>
${(() => {
  const pools = s.quotaPools || [];
  const current = initialProfile.quotaPool || "";
  const pool = pools.find(p => p.name === current);
  const memberNames = pool ? pool.profiles.map(m => m.name).join("、") : "";
  const limitSummary = pool
    ? (pool.dailyTokenLimit ? `池级上限 ${(pool.dailyTokenLimit).toLocaleString("zh-CN")}` : "池级不限制")
      + ` · ${Object.keys(pool.userLimits).length} 人有个人配额`
    : "";
  return `<select name="quotaPool" id="quotaPoolSelect" onchange="updatePoolSummary()">
    ${pools.map(p => `<option value="${escHtml(p.name)}" ${p.name === current ? "selected" : ""}>${escHtml(p.label)}（${p.profiles.length} 个方案）</option>`).join("")}
    <option value="__new__" ${!current ? "selected" : ""}>＋ 新建额度池（与方案同名）</option>
  </select>
  <div class="note" id="poolSummary">${pool ? `本池成员：${escHtml(memberNames)} · ${escHtml(limitSummary)}${pool.profiles.length > 1 ? '<br><b style="color:var(--orange)">注意：改入此池后，该方案的用量与额度立即与上述方案合并计算</b>' : ""}` : "未关联额度池"}</div>
  <div class="note">同一上游套餐的 Anthropic 与 Responses 两个方案放进同一个池后，成员在两端的消耗从同一份额度中扣减，不会再翻倍。每人配额在用户管理弹窗中设置（写入所属池，同池方案共享）。倍率仍按方案独立配置。</div>`;
})()}
</div>

<h2>配额倍率 <span style="font-size:11px;color:var(--dim);font-weight:400">按时段折算配额消耗，只影响配额计算，统计报表始终显示真实 token</span></h2>
<div class="section">
<label>方案默认倍率 — 未单独定价的模型都走这一档</label>
<div style="display:flex;gap:18px;flex-wrap:wrap;align-items:flex-end">
<div><label>高峰时段倍率</label>
<input type="number" name="peakQuotaRate" id="peakQuotaRateInput" value="${initialProfile.peakQuotaRate ?? 1}" min="0" max="${QUOTA_RATE_MAX}" step="0.05" style="width:120px"></div>
<div><label>低谷时段倍率</label>
<input type="number" name="offPeakQuotaRate" id="offPeakQuotaRateInput" value="${initialProfile.offPeakQuotaRate ?? 1}" min="0" max="${QUOTA_RATE_MAX}" step="0.05" style="width:120px"></div>
<div id="cacheReadQuotaField" style="${initialProfile.protocol === "responses" ? "" : "display:none"}"><label>缓存命中计入比例</label>
<input type="number" name="cacheReadQuotaRate" id="cacheReadQuotaRateInput" value="${initialProfile.cacheReadQuotaRate ?? 0}" min="0" max="1" step="0.05" style="width:120px"></div>
</div>
<div class="note" id="quotaRateHint" style="margin-top:8px"></div>
<div class="note" style="margin-top:6px">1.0 = 按实际 token 计入配额；0.5 = 该时段消耗只扣一半额度。建议以「高峰期 Coding Plan 方案 = 1.0」为基准：套餐方案低谷可设 0.5，按量计费方案设 1.5~2.0 反映真实成本。<b>修改只影响之后的请求，已产生的消耗不会重算。</b></div>
<div class="note" id="cacheReadQuotaNote" style="margin-top:4px;${initialProfile.protocol === "responses" ? "" : "display:none"}">「缓存命中计入比例」仅对 <b>Responses/Codex 方案</b>生效——这类上游把缓存命中折在 input_tokens 里；0 = 缓存命中不计入配额（默认，与 Anthropic 方案口径一致）；1 = 按旧行为全额计入；0.x = 按比例计入。Anthropic 方案的 input_tokens 本不含缓存读（缓存读单列、不进配额），无需此设置。</div>

<label style="margin-top:16px">按模型单独定价（可选，覆盖上方默认倍率）</label>
<div class="alias-toolbar">
  <button type="button" class="preset" onclick="addRateRow()">＋添加模型倍率</button>
  <button type="button" class="preset" onclick="fillAllRateRows()">按全部模型铺开</button>
</div>
<div class="alias-head rate"><span>实际模型</span><span>高峰倍率</span><span>低谷倍率</span><span>当前生效</span><span></span></div>
<input type="hidden" name="mrPresent" value="1">
<div id="rateRows"></div>
<div class="note" id="rateRowsHint"></div>
<div class="note">模型下拉来自上方别名的实际模型（含高峰期覆盖），避免手打错名字导致静默回落默认倍率。同一实际模型被多个别名指向时只需配一次。适合给便宜的 flash / mini 档位设更低倍率，或给昂贵模型设更高倍率。</div>
</div>

<h2>点数倍率 <span style="font-size:11px;color:var(--dim);font-weight:400">只影响点数扣减，与上面的额度池倍率完全独立；留空 = 1.00</span></h2>
<div class="section">
<div style="display:flex;gap:18px;flex-wrap:wrap;align-items:flex-end">
<div><label>方案计费系数</label>
<input type="number" name="pointsBillingFactor" value="${initialProfile.pointsBillingFactor ?? 1}" min="0.1" max="10" step="0.05" style="width:120px"></div>
<div><label>点数高峰倍率</label>
<input type="number" name="pointPeakRate" value="${initialProfile.pointPeakRate ?? ""}" min="0" max="${QUOTA_RATE_MAX}" step="0.05" placeholder="留空=1.00" style="width:140px"></div>
<div><label>点数低谷倍率</label>
<input type="number" name="pointOffPeakRate" value="${initialProfile.pointOffPeakRate ?? ""}" min="0" max="${QUOTA_RATE_MAX}" step="0.05" placeholder="留空=1.00" style="width:140px"></div>
</div>
<div class="note" style="margin-top:8px">点数计权 = (新鲜输入 + 缓存读×全局缓存读系数 + 缓存写×全局缓存写系数 + 输出) × 点数倍率 × 方案计费系数 × 用户计费系数。缓存系数全平台统一；留空的点数倍率按 1.00 计，不沿用额度池倍率；只对开启点数预算的成员生效，额度池判定仍走上方的配额倍率。</div>
<label style="margin-top:16px">方案标签 <span id="pointTagHint" style="font-size:11px;color:var(--dim);font-weight:400">最多选 3 个；并排显示在成员「请求方案」列表的方案名下方</span></label>
<div class="tag-picker" id="pointTagPicker">
${PROFILE_TAGS.map(t => `<label class="tag-pick"><input class="cbx" type="checkbox" name="pointTag" value="${escHtml(t)}" onchange="updatePointTagLimit()" ${Array.isArray(initialProfile.pointTags) && initialProfile.pointTags.includes(t) ? "checked" : ""}><span class="ptag" data-tag="${escHtml(t)}">${escHtml(t)}</span></label>`).join("")}
</div>
<input type="hidden" name="pointTagsPresent" value="1">
<label style="margin-top:16px">按模型单独配置点数倍率（可选，覆盖上方默认值；留空仍按 1.00）</label>
<div class="alias-toolbar">
  <button type="button" class="preset" onclick="addPointRateRow()">＋添加模型点数倍率</button>
  <button type="button" class="preset" onclick="fillAllPointRateRows()">按全部模型铺开</button>
</div>
<div class="alias-head rate"><span>实际模型</span><span>高峰点数倍率</span><span>低谷点数倍率</span><span>当前生效</span><span></span></div>
<input type="hidden" name="pmrPresent" value="1">
<div id="pointRateRows"></div>
<div class="note" id="pointRateRowsHint"></div>
</div>

<h2>高峰时段 <span style="font-size:11px;color:var(--dim);font-weight:400">每日重复的时间段（按北京时间判断，与部署服务器时区无关），命中时启用上方的「高峰期模型别名」与「高峰时段倍率」</span></h2>
<div class="section">
<input type="hidden" name="peakStart" value="">
<input type="hidden" name="peakEnd" value="">
<div id="peakHoursList"></div>
<div style="display:flex;align-items:center;gap:10px;margin-top:8px">
<button type="button" class="btn btn-outline btn-sm" onclick="addPeakHoursRow()">添加时段</button>
<span class="note" id="peakHoursStatus"></span>
</div>
<div class="note" style="margin-top:6px">结束时间早于开始时间表示跨天时段（如 22:00-02:00）。可添加多个时段，均按北京时间计算。</div>
</div>

<h2 style="border-top:2px solid var(--border);padding-top:18px;margin-top:30px">全局配置 <span style="color:var(--dim);font-size:12px;font-weight:400">所有方案共享，不随方案切换</span></h2>
<div class="section" style="background:var(--surface-subtle);border-color:var(--border-strong)">
<div class="note" style="margin:0">以下设置作用于整个系统（所有方案共用同一份代理参数与自动配额策略），切换左侧方案不会改变这里的值。</div>
</div>

<div class="actions">
<button type="button" class="btn btn-outline" onclick="location.href='/dashboard'">取消</button>
<button type="submit" class="btn btn-primary">保存设置</button>
</div>
</form>

<div id="dataManagementView" hidden aria-hidden="true">
<div class="view-intro">
  <h2>全局数据管理</h2>
  <p>此处操作作用于整个系统，不属于任何单一配置方案。导入前请确认来源方案映射，危险操作执行前会自动创建本地备份。</p>
</div>
<div class="section" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
  <button type="button" class="btn btn-outline" onclick="clearRateLimitState()">清除限流状态（所有方案立即恢复参与 failover）</button>
  <button type="button" class="btn btn-outline" onclick="clearStickyBindings()">清除粘性绑定（下次请求回到各组默认方案）</button>
  <span class="note">限流状态在数据库持久化，重启不会自动清除。若确认某个方案额度实际已恢复（如 Coding Plan 重置），可点「清除限流状态」让它立即回到组头接管；若额度确已用尽，下一请求会再次触发限流并自动切到备用方案。清除粘性绑定则让所有会话的下一轮请求从各组组头重新开始。</span>
</div>
<h2>超时 &amp; 重试 <span style="font-size:11px;color:var(--dim);font-weight:400">全局代理配置，对所有方案生效</span></h2>
<form method="post" action="/api/settings-save" id="globalForm">
<input type="hidden" name="_csrf" value="${CSRF_TOKEN}">
<div class="section">
<div class="row">
<div><label>JSON 请求超时 (ms)</label><input type="number" name="timeout" value="${s.proxy.timeout}" min="10000" max="600000"></div>
<div><label>流式请求超时 (ms)</label><input type="number" name="streamTimeout" value="${s.proxy.streamTimeout}" min="30000" max="1200000"></div>
</div>
<div class="row">
<div><label>最大重试次数</label><input type="number" name="maxRetries" value="${s.proxy.maxRetries}" min="0" max="10"></div>
<div><label>重试基础延迟 (ms)</label><input type="number" name="retryDelay" value="${s.proxy.retryDelay}" min="100" max="30000"></div>
</div>
<div class="row">
<div><label>可重试状态码</label><input type="text" name="retryableStatusCodes" value="${(s.proxy.retryableStatusCodes || []).join(",")}"></div>
<div><label>熔断失败阈值</label><input type="number" name="circuitBreakerFailures" value="${s.proxy.circuitBreakerFailures || 5}" min="1" max="50"></div>
</div>
<div class="row">
<div><label>熔断冷却时间 (ms)</label><input type="number" name="circuitBreakerCooldown" value="${s.proxy.circuitBreakerCooldown || 30000}" min="5000" max="300000"></div>
<div></div>
</div>
</div>

<h2>流量控制 <span style="font-size:11px;color:var(--dim);font-weight:400">全局代理配置，对所有方案生效</span></h2>
<div class="section">
<div class="row">
<div><label>每用户最大并发数</label><input type="number" name="maxConcurrentPerUser" value="${s.proxy.maxConcurrentPerUser}" min="1" max="100"></div>
<div><label>每用户每分钟最大请求数</label><input type="number" name="rateLimitPerMinute" value="${s.proxy.rateLimitPerMinute}" min="1" max="600"></div>
</div>
</div>

<h2>图片识别桥接 <span style="font-size:11px;color:var(--dim);font-weight:400">全局配置，对所有方案生效</span></h2>
<div class="section">
<div class="row">
<div><label>图片识别专用方案（可选）</label>
<select name="imageBridgeProfile" id="imageBridgeProfile">
<option value="">不指定（辅助调用跟随成员所在方案）</option>
${Object.keys(config.profiles).map(n => `<option value="${escHtml(n)}" ${(config.imageBridge || {}).profile === n ? "selected" : ""}>${escHtml(n)}</option>`).join("")}
</select>
</div>
<div style="align-self:flex-end"><span class="note">配置后，所有方案的图片转述请求都固定发到该方案的 upstream 与密钥（辅助模型也改从该方案的别名中解析），不再跟随成员所在方案。订阅制编码端点（如百炼 Coding Plan）只接受编码工具流量，会以 405 拒绝普通转述请求——这类方案的成员贴图，必须在这里指定一个带通用端点的方案。转述缓存按图片内容全局共享，切换方案后已识别过的图不会重新识别、不重复计费。</span></div>
</div>
</div>

<h2>自动配额调整 <span style="font-size:11px;color:var(--dim);font-weight:400">用户持续用满配额时自动上调限额</span></h2>
<div class="section">
<div style="display:flex;align-items:center;gap:12px;margin-bottom:12px">
<label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" name="autoQuotaEnabled" ${s.autoQuotaAdjust?.enabled ? "checked" : ""} style="width:auto"> 启用自动调整</label>
<span class="note">启用后，系统每日评估一次，符合条件自动上调配额</span>
</div>
<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
<div><label>评估周期（天）</label><input type="number" name="aqPeriod" value="${s.autoQuotaAdjust?.evaluationPeriodDays ?? 5}" min="3" max="30"></div>
<div><label>命中阈值</label><input type="number" name="aqHitThreshold" value="${Math.round((s.autoQuotaAdjust?.hitThreshold ?? 0.9) * 100)}" min="50" max="100" step="5"><span class="note">% · 用量达到配额多少算命中</span></div>
<div><label>触发命中率</label><input type="number" name="aqTriggerRate" value="${Math.round((s.autoQuotaAdjust?.triggerRate ?? 0.9) * 100)}" min="30" max="100" step="10"><span class="note">% · 命中天数占周期多少才触发</span></div>
<div><label>增长率</label><input type="number" name="aqIncreaseFactor" value="${Math.round(((s.autoQuotaAdjust?.increaseFactor ?? 1.15) - 1) * 100)}" min="5" max="100" step="5"><span class="note">% · 每次上调比例</span></div>
<div><label>安全系数</label><input type="number" name="aqSafetyFactor" value="${Math.round((s.autoQuotaAdjust?.safetyFactor ?? 1.3) * 100)}" min="100" max="200" step="5"><span class="note">% · 按均值计算时的余量</span></div>
<div><label>单次最大增幅</label><input type="number" name="aqMaxIncrease" value="${(s.autoQuotaAdjust?.maxIncreaseFactor ?? 2.0)}" min="1.1" max="5" step="0.1"><span class="note">x · 单次调整不超过几倍</span></div>
<div><label>配额上限</label><input type="number" name="aqMaxQuota" value="${s.autoQuotaAdjust?.maxAutoQuota ?? 10000000}" min="0" step="100000"><span class="note">自动调整不超过此值</span></div>
<div><label>冷却天数</label><input type="number" name="aqCooldown" value="${s.autoQuotaAdjust?.cooldownDays ?? 3}" min="1" max="30"><span class="note">两次调整最小间隔</span></div>
</div>
${((() => { const qa = stmts.quotaAdjustRecent.all(); return qa.length > 0 ? `<h4 style="font-size:13px;color:var(--accent);margin:16px 0 8px">调整历史</h4><table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr><th style="text-align:left;padding:4px 8px;border-bottom:1px solid var(--border)">时间</th><th style="text-align:left;padding:4px 8px;border-bottom:1px solid var(--border)">用户</th><th style="text-align:left;padding:4px 8px;border-bottom:1px solid var(--border)">方式</th><th style="text-align:right;padding:4px 8px;border-bottom:1px solid var(--border)">旧配额</th><th style="text-align:right;padding:4px 8px;border-bottom:1px solid var(--border)">新配额</th><th style="text-align:right;padding:4px 8px;border-bottom:1px solid var(--border)">命中率</th><th style="text-align:right;padding:4px 8px;border-bottom:1px solid var(--border)">日均用量</th></tr></thead><tbody>${qa.map(h => `<tr><td style="padding:4px 8px">${h.date}</td><td style="padding:4px 8px">${h.user_name || h.user_key.slice(0, 8)}</td><td style="padding:4px 8px">${h.auto === 0 ? '<span style="color:var(--accent);border:1px solid var(--accent);border-radius:3px;padding:0 4px;font-size:11px" title="管理员当日临时加量，次日自动失效">手动·当日</span>' : '<span style="color:var(--dim)">自动</span>'}</td><td style="text-align:right;padding:4px 8px">${(h.old_quota || 0).toLocaleString()}</td><td style="text-align:right;padding:4px 8px;color:var(--green)">${(h.new_quota || 0).toLocaleString()}</td><td style="text-align:right;padding:4px 8px">${h.auto === 0 ? "-" : Math.round((h.hit_rate || 0) * 100) + "%"}</td><td style="text-align:right;padding:4px 8px">${h.auto === 0 ? "-" : (h.avg_daily_usage || 0).toLocaleString()}</td></tr>`).join("")}</tbody></table>` : '<div class="note" style="margin-top:8px">暂无调整记录</div>'; })())}
</div>
<h2>签到与加量申请 <span style="font-size:11px;color:var(--dim);font-weight:400">成员在「我的用量」页可用的趣味功能</span></h2>
<div class="section">
<div style="display:grid;grid-template-columns:1fr 1fr;gap:18px">
<div style="border-right:1px solid var(--border);padding-right:18px">
<label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" name="checkInEnabled" ${s.checkIn?.enabled !== false ? "checked" : ""} style="width:auto"> 启用每日签到</label>
<div class="note" style="margin:8px 0 12px">成员每天可签到一次，随机奖励一定量 token，自动加入其所有额度池的当日临时加量（明日自动失效，与手工加量累加）。</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
<div><label>随机奖励最小（token）</label><input type="number" name="checkInMin" value="${s.checkIn?.minTokens ?? 10000}" min="0" step="1000"></div>
<div><label>随机奖励最大（token）</label><input type="number" name="checkInMax" value="${s.checkIn?.maxTokens ?? 100000}" min="0" step="1000"></div>
<div><label>点数签到最小（点）</label><input type="number" name="checkInPointMin" value="${s.checkIn?.pointMinPoints ?? 10}" min="0" step="1"></div>
<div><label>点数签到最大（点）</label><input type="number" name="checkInPointMax" value="${s.checkIn?.pointMaxPoints ?? 50}" min="0" step="1"></div>
</div>
<div class="note" style="margin-top:8px">点数签到奖励直接加到成员本期点数预算，不进入额度池；token 奖励只影响未启用点数预算的成员。</div>
</div>
<div>
<label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" name="quotaRequestEnabled" ${s.quotaRequest?.enabled !== false ? "checked" : ""} style="width:auto"> 启用加量申请</label>
<div class="note" style="margin:8px 0 12px">成员可在「我的用量」页选择额度池申请加量（每人每天限提交 1 次，提交不占次数）；新申请通过通知渠道推送给你，并在侧栏「加量申请」里处理。</div>
<div><label>每人每周处理上限（次）</label><input type="number" name="quotaRequestWeeklyLimit" value="${s.quotaRequest?.weeklyLimit ?? 3}" min="0" max="1000"><span class="note">次 / 周 · 管理员处理后计入，周一刷新（设为 0 相当于关闭）</span></div>
</div>
</div>
</div>
<div class="actions" style="position:static;padding:12px 0;background:transparent;border-top:0">
<button type="submit" class="btn btn-primary">保存全局配置</button>
</div>
</form>

<h2 id="costRatesCard">产出与成本设置 <span style="font-size:11px;color:var(--dim);font-weight:400">牌价全局生效,不随方案切换;价格表驱动「等值成本」工作区</span></h2>
<div class="section">
<label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="prodTrackingToggle" style="width:auto"> 启用产出解析<span class="note" style="margin:0">仅统计结构化指标,不存储代码内容</span></label>
<label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-top:8px"><input type="checkbox" id="prodPathToggle" style="width:auto"> 记录文件路径<span class="note" style="margin:0">关闭则仅保留扩展名</span></label>
<label style="margin-top:14px">模型参考牌价(USD / 1M tokens) — 支持前缀匹配,如 claude-sonnet 覆盖所有 claude-sonnet-* 变体</label>
<div class="alias-head rate" style="grid-template-columns:2fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr auto"><span>模型名</span><span>输入</span><span>输出</span><span>缓存写</span><span>缓存读</span><span>高峰In</span><span>高峰Out</span><span>峰缓存写</span><span>峰缓存读</span><span></span></div>
<div id="costRateRows"></div>
<div style="display:flex;align-items:center;gap:10px;margin-top:8px">
<button type="button" class="btn btn-outline btn-sm" onclick="addCostRateRow('', {input:0,output:0,cacheWrite:0,cacheRead:0})">＋添加模型价格</button>
<button type="button" class="btn btn-primary btn-sm" onclick="saveProdSettings()">保存</button>
<span class="note" id="prodSettingsMsg" style="margin:0"></span>
</div>
<div class="note">牌价用于把 token 用量折算为等值美元成本(参考牌价,非实际账单)。未配置价格的模型计 0 并在「等值成本」工作区列出,可在此补充。价格为查询时现算,修改后全部历史立即按新价重算。高峰判档复用各方案设置里的「高峰时段」(按北京时间),方案未设高峰 = 该方案全天按基础价;各高峰价(高峰In/Out、峰缓存写/读)留空 = 同基础价,显式 0 = 峰时段免费。</div>
</div>

<h2>旧数据导入</h2>
<div class="section">
<div class="import-tools">
  <div><label for="dataImportFile">data.json 文件</label><input type="file" id="dataImportFile" accept="application/json,.json"></div>
  <button type="button" class="btn btn-outline" onclick="previewDataImport()">预览文件</button>
</div>
<div class="note">仅导入统计、错误和配额历史，不会覆盖当前配置。执行前必须确认每个来源方案的去向。</div>
<div class="import-preview" id="dataImportPreview">
  <div class="import-summary" id="dataImportSummary"></div>
  <div id="dataImportMappings"></div>
  <div class="row" style="margin-top:14px">
    <div><label for="dataImportMode">导入方式</label><select id="dataImportMode" onchange="toggleImportPassword()"><option value="merge">合并现有数据</option><option value="replace">替换全部请求数据</option></select></div>
    <div id="dataImportPasswordWrap" style="display:none"><label for="dataImportPassword">后台密码</label><input type="password" id="dataImportPassword" autocomplete="current-password" placeholder="替换模式需要验证密码"></div>
  </div>
  <div style="display:flex;justify-content:flex-end;margin-top:12px"><button type="button" class="btn btn-primary" onclick="applyDataImport()">执行导入</button></div>
  <div class="inline-status" id="dataImportStatus" role="status"></div>
</div>
</div>

<h2>统计数据清理</h2>
<div class="section">
  <div class="note" style="margin-top:0;margin-bottom:12px">清理数据库中已删除用户或模型的残留统计数据，不影响 config.json 配置。孤儿数据（已不在配置中的 Key 或模型）以淡红色高亮，可优先清理。每次删除前自动创建本地备份。</div>
  <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap">
    <div style="display:flex;gap:6px;flex-wrap:wrap">
      <button type="button" class="btn btn-outline btn-sm cleanup-tab on" data-t="users" onclick="switchCleanupTab('users')">用户统计残留 <span id="cleanupUserCount" style="color:var(--dim);font-weight:400">0</span></button>
      <button type="button" class="btn btn-outline btn-sm cleanup-tab" data-t="models" onclick="switchCleanupTab('models')">模型统计残留 <span id="cleanupModelCount" style="color:var(--dim);font-weight:400">0</span></button>
    </div>
    <button type="button" class="btn btn-outline btn-sm" onclick="loadCleanupList()">刷新列表</button>
  </div>
  <div id="cleanupUsersView">
    <table>
      <thead><tr><th>虚拟 Key（脱敏）</th><th>名称</th><th class="n">请求数</th><th>最后活跃</th><th style="width:80px">配置</th><th style="width:70px">操作</th></tr></thead>
      <tbody id="cleanupUsersBody"><tr><td colspan="6" style="color:var(--dim);text-align:center;padding:18px">点击「刷新列表」加载数据</td></tr></tbody>
    </table>
  </div>
  <div id="cleanupModelsView" hidden>
    <table>
      <thead><tr><th>模型</th><th class="n">请求数</th><th class="n">Token 数</th><th style="width:70px">操作</th></tr></thead>
      <tbody id="cleanupModelsBody"><tr><td colspan="4" style="color:var(--dim);text-align:center;padding:18px">点击「刷新列表」加载数据</td></tr></tbody>
    </table>
  </div>
  <div class="inline-status" id="cleanupStatus" role="status"></div>
</div>

<h2>通知设置</h2>
<div class="section">
  <div class="note" style="margin-bottom:10px">系统自动事件推送到你的群或手机。覆盖事件——故障：方案被限流、failover 自动切换、熔断开启；恢复：组头恢复接管、熔断关闭。同一故障方案只推送一条告警，真正恢复才推送一条恢复，期间重复事件静默。注意：组头**健康**时按组内顺序跳过它（该用户没配它的真实 Key、模型不在它的白名单、它的额度用尽等）属于正常路由，<b>不算故障、不推送</b>——只有组头真的被限流或熔断才推「切换」告警。</div>
  <label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;cursor:pointer"><input type="checkbox" id="notifEnabled" style="width:auto;accent-color:var(--accent)"><span style="font-size:12.5px">启用通知推送</span></label>
  <label style="display:flex;align-items:center;gap:6px;margin-bottom:10px;cursor:pointer"><input type="checkbox" id="notifRecovery" style="width:auto;accent-color:var(--accent)"><span style="font-size:12.5px">同时推送恢复事件（关闭则只收故障告警）</span></label>
  <div class="row" style="grid-template-columns:1fr 1fr;gap:10px">
    <div><label>飞书机器人 Webhook</label><input type="text" id="notifFeishu" placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..." style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>钉钉机器人 Webhook</label><input type="text" id="notifDingtalk" placeholder="https://oapi.dingtalk.com/robot/send?access_token=..." style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>企业微信机器人 Webhook</label><input type="text" id="notifWecom" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>Server酱 SendKey</label><input type="text" id="notifServerchan" placeholder="SCT..." style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>Bark Device Key</label><input type="text" id="notifBarkKey" placeholder="iOS 装 Bark 后复制的 Key" style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label> Bark 自建服务器（可选）</label><input type="text" id="notifBarkServer" placeholder="https://api.day.app" style="font-family:var(--font-mono);font-size:11px"></div>
  </div>
  <div class="note" style="margin:12px 0 8px">邮件（SMTP 直发）—— 用于把代码评审发现的问题发给提交人。465 是隐式 TLS（默认），587 请在下面把「隐式 TLS」取消勾选（走 STARTTLS）。密码框留空 = 不修改已保存的密码。</div>
  <div class="row" style="grid-template-columns:1fr 1fr;gap:10px">
    <div><label>SMTP 服务器</label><input type="text" id="notifSmtpHost" placeholder="smtp.exmail.qq.com" style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>发件人邮箱</label><input type="text" id="notifSmtpFrom" placeholder="review@your-domain.com" style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>端口</label><input type="number" id="notifSmtpPort" min="1" max="65535" placeholder="465" style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>账号 <span class="lbl-hint">(SMTP 认证用户名,填**完整邮箱地址**;留空 = 匿名发信)</span></label><input type="text" id="notifSmtpUser" placeholder="review@your-domain.com" style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>密码 / 授权码 <span class="lbl-hint">(明文显示,方便核对;清空保存 = 保留原值)</span></label><input type="text" id="notifSmtpPass" autocomplete="off" style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>默认收件人（可选）</label><input type="text" id="notifSmtpTo" placeholder="留空则测试邮件发给自己" style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>发件人显示名 <span class="lbl-hint">(可选,收件人看到的「发件人」名字)</span></label><input type="text" id="notifSmtpFromName" placeholder="如: CC-TEAM-代码评审"></div>
    <div></div>
  </div>
  <div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:8px">
    <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="notifSmtpSecure" style="width:auto;accent-color:var(--accent)"><span style="font-size:12.5px">使用隐式 TLS（465 勾选；587 取消勾选走 STARTTLS）</span></label>
    <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="notifSmtpInsecure" style="width:auto;accent-color:var(--accent)"><span style="font-size:12.5px">跳过证书校验（仅内网自签名证书时勾选）</span></label>
  </div>
  <div style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
    <label style="font-size:12px;color:var(--dim)">同类事件冷却</label>
    <input type="number" id="notifInterval" min="0" max="86400" step="30" style="width:90px;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:5px 8px;border-radius:4px;font-size:12px">
    <span style="font-size:12px;color:var(--dim)">秒</span>
    <span style="flex:1"></span>
    <button type="button" class="btn btn-outline btn-sm" onclick="testNotifier()">发送测试通知</button>
    <button type="button" class="btn btn-primary btn-sm" onclick="saveNotifier()">保存通知设置</button>
  </div>
  <div class="inline-status" id="notifStatus" role="status"></div>
</div>


<h2 style="color:var(--red)">危险操作</h2>
<div class="section danger-section">
  <div class="danger-copy"><div><strong>清空全部数据</strong><div class="note" style="margin:0">清除方案、用户、密钥、配额、统计、错误和导入记录。系统端口、后台密码与代理参数会保留，执行前自动创建备份。</div></div><button type="button" class="btn btn-danger" id="dataClearButton" onclick="openDataClearModal()">清空全部数据</button></div>
</div>
</div>

<div id="quotaPoolView" hidden aria-hidden="true">
<h2>额度池 <span style="font-size:12px;color:var(--dim);font-weight:400">同一上游套餐的多个方案放进同一个池，用量从同一份额度扣；在此处维护池级限额与每人配额</span></h2>
<div class="section" id="quotaPoolSection">
<div style="display:flex;gap:8px;align-items:center;margin-bottom:14px;flex-wrap:wrap">
  <button type="button" class="btn btn-outline btn-sm" onclick="togglePoolCreate()">＋ 新建额度池</button>
  <span id="poolCreateRow" style="display:none;gap:6px;align-items:center">
    <input type="text" id="newPoolName" placeholder="池名称，如：GLM 套餐池" style="width:220px;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:6px 10px;border-radius:5px;font-size:12px">
    <button type="button" class="btn btn-primary btn-sm" onclick="createPool()">创建</button>
  </span>
  <span class="note" style="margin:0">先建空池，再到各方案编辑页把方案并入。同一上游套餐的方案应放进同一个池。</span>
</div>
${(() => {
  const pools = s.quotaPools || [];
  if (!pools.length) return '<div class="note">暂无额度池。</div>';
  const pointsModeKeys = new Set(Object.entries(s.pointBudgets || {})
    .filter(([, b]) => b && typeof b === "object" && b.enabled !== false)
    .map(([k]) => k));
  return pools.map(p => {
    const shared = p.profiles.length > 1;
    const empty = p.profiles.length === 0;
    const memberChips = p.profiles.map(m => `<span class="tag" style="background:rgba(0,0,0,.04);color:${m.protocol === "responses" ? "var(--blue)" : "var(--accent)"}">${escHtml(m.name)}${m.protocol === "responses" ? " · OpenAI" : " · Anthropic"}</span>`).join(" ");
    const memberKeys = Object.keys(p.memberUsers || {});
    const repSuffix = p.profiles[0]?.suffix || "";
    const rows = memberKeys.map(k => {
      const mu = p.memberUsers[k];
      const lim = mu.dailyTokenLimit ?? null;
      const pointsMode = pointsModeKeys.has(k);
      return `<tr>
<td><code style="font-size:11px;color:var(--accent)">${escHtml(k)}</code></td>
<td>${escHtml(mu.username)}</td>
<td style="width:180px"><input type="number" data-pool="${escHtml(p.name)}" data-user="${escHtml(k)}"${pointsMode ? ' data-points-mode="1" disabled' : ""} value="${lim ?? ""}" min="0" step="100000" placeholder="${pointsMode ? "点数模式下不生效" : "跟随池级"}" style="width:100%;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:5px 8px;border-radius:4px;font-size:12px" title="${pointsMode ? "该成员已启用点数预算，个人日配额不生效；请到「点数预算」里调整" : "留空=跟随池级限额"}"></td>
<td><button type="button" class="btn btn-outline btn-sm" onclick="openQuotaOpFromPool('${escJs(repSuffix)}','${escJs(k)}')" style="font-size:11px;padding:2px 8px;white-space:nowrap">临时额度</button></td>
</tr>`;
    }).join("");
    return `<div data-poolcard="${escHtml(p.name)}" style="border:1px solid ${shared ? "#e5b8b2" : empty ? "#eadfc3" : "var(--border)"};border-radius:6px;padding:14px 16px;margin-bottom:12px;background:${shared ? "#fffdfc" : "var(--surface)"}${empty ? ";opacity:.85" : ""}">
  <div style="display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px">
    <div><b style="font-size:14px">${escHtml(p.label)}</b> <span style="color:var(--dim);font-size:11px">（池 key: ${escHtml(p.name)}）</span>
    ${shared ? `<span class="tag" style="background:rgba(180,35,24,.08);color:var(--red)">${p.profiles.length} 个方案共用</span>` : ''}
    ${empty ? `<span class="tag" style="background:#faf5e6;color:var(--orange)">无成员方案</span>` : ''}</div>
    <div style="display:flex;align-items:center;gap:8px">
      <button type="button" class="btn btn-outline btn-sm" onclick="renamePoolLabel('${escJs(p.name)}','${escJs(p.label)}')" title="修改显示名（池 key 不变，方案绑定不受影响）">重命名</button>
      <label style="font-size:12px;color:var(--dim);margin:0">池级每日限额</label>
      <input type="number" data-poollimit="${escHtml(p.name)}" value="${p.dailyTokenLimit ?? ""}" min="0" step="100000" placeholder="不限制" style="width:150px;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:5px 8px;border-radius:4px;font-size:12px">
      ${empty ? `<button type="button" class="btn btn-danger btn-sm" onclick="deletePool('${escJs(p.name)}')" title="删除此空池及其配额配置">删除</button>` : `<button type="button" class="btn btn-outline btn-sm" disabled title="先在方案编辑页把成员移到其他池，空池才能删除">删除</button>`}
    </div>
  </div>
  ${empty
    ? '<div class="note" style="margin-bottom:0">尚无成员方案 —— 到各方案的编辑页，在「额度池」下拉中选择本池即可将其并入。</div>'
    : `<div style="margin-bottom:10px;display:flex;gap:6px;flex-wrap:wrap">${memberChips}</div>
  ${rows ? `<table style="min-width:auto;margin:0"><thead><tr><th>虚拟 Key</th><th>成员</th><th>每日配额（留空=跟随池级）</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="note">本池还没有成员用户——成员用户是在各方案里分配了真实 Key 的用户。</div>'}`}
  <div style="margin-top:10px;display:flex;justify-content:flex-end"><button type="button" class="btn btn-primary btn-sm" onclick="savePoolQuota('${escJs(p.name)}')">保存「${escHtml(p.label)}」</button></div>
</div>`;
  }).join("");
})()}
<div class="note">池级限额对所有未单独设限的成员生效；每人配额优先于池级限额。留空 = 跟随池级（或池级也不限则不限）。池的归属在方案编辑页「额度池」下拉中调整，方案移出后若池变空会自动清理；倍率仍在方案里配置。</div>
</div>
</div>

<div id="pointBudgetView" hidden aria-hidden="true">
<h2>点数预算 <span style="font-size:12px;color:var(--dim);font-weight:400">按成员发放周期点数预算，跨方案共享；1 点 = 10,000 计权 token，模型/峰谷倍率写时冻结</span></h2>
<div class="section">
  <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
    <label class="checkline" style="margin:0"><input type="checkbox" id="pbGlobalSwitch" class="cbx"> <span style="font-weight:600">允许成员在「我的用量」里自选首选方案</span></label>
    <span style="flex:1"></span>
    <button type="button" class="btn btn-outline btn-sm" onclick="loadPointBudgets()">刷新</button>
  </div>
  <div style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap;margin-bottom:10px;padding:10px 12px;border:1px dashed var(--border);border-radius:6px">
    <label style="font-size:12px;color:var(--dim);display:flex;flex-direction:column;gap:4px">全局缓存读系数
      <input type="number" id="pbCacheReadFactor" min="0" max="1" step="0.01" placeholder="0.1" style="width:110px;height:32px;box-sizing:border-box">
    </label>
    <label style="font-size:12px;color:var(--dim);display:flex;flex-direction:column;gap:4px">全局缓存写系数
      <input type="number" id="pbCacheWriteFactor" min="0" max="1" step="0.01" placeholder="0.01" style="width:110px;height:32px;box-sizing:border-box">
    </label>
    <button type="button" class="btn btn-outline btn-sm" onclick="savePointBudgetSettings()">保存全局设置</button>
    <span class="note" style="margin:0;font-size:11px">只影响点数计费，不影响额度池；0 表示该项不另收。</span>
  </div>
  <div class="note" style="margin-bottom:10px">周期按北京时间：日 = 当天 00:00 起；周 = 周一 00:00 起；月 = 自然月 1 日 00:00 起。预算为整数点；启用后该成员的「个人日配额」失效，只保留团队池日上限作为护栏。未用完的点数不结转。</div>
  <div style="overflow-x:auto">
    <table style="min-width:1240px" id="pbTable">
      <thead><tr>
        <th style="width:34px"><input type="checkbox" id="pbSelectAll" title="全选/取消" style="width:auto"></th>
        <th>成员</th><th>虚拟 Key</th><th>启用</th><th>预算点数</th><th>用户系数</th><th>周期</th>
        <th class="n">本期已用</th><th class="n">剩余</th><th class="n">近 30 天用量</th><th class="n">建议预算</th>
        <th>首选方案</th><th>操作</th>
      </tr></thead>
      <tbody id="pbTableBody"><tr><td colspan="13" class="note">加载中…</td></tr></tbody>
    </table>
  </div>
  <div id="pbBulkBar" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:12px;padding:10px 12px;border:1px dashed var(--border);border-radius:6px">
    <span style="font-size:12px;font-weight:600">批量设置选中成员</span>
    <input type="number" id="pbBulkBudget" min="0" max="10000000" step="1" placeholder="预算点数" style="width:130px;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:5px 8px;border-radius:4px;font-size:12px">
    <select id="pbBulkPeriod" style="width:110px;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:5px 8px;border-radius:4px;font-size:12px">
      <option value="day">按日</option><option value="week">按周</option><option value="month" selected>按月</option>
    </select>
    <label style="font-size:12px;color:var(--dim);display:flex;align-items:center;gap:4px;margin:0"><input type="checkbox" id="pbBulkEnabled" style="width:auto"> 启用</label>
    <button type="button" class="btn btn-outline btn-sm" id="pbBulkApply" onclick="savePointBudgetBulk()">应用到选中</button>
    <button type="button" class="btn btn-primary btn-sm" id="pbSaveAll" onclick="saveAllPointBudgets()">保存全部修改</button>
  </div>
  <div class="inline-status" id="pbStatus" role="status"></div>
</div>

<h2>方案点数上限 <span style="font-size:12px;color:var(--dim);font-weight:400">集中给所有方案设置；与方案设置页是同一份配置，改哪边都会同步</span></h2>
<div class="section">
  <div class="note" style="margin-bottom:10px">这里只对启用点数预算的成员生效。总上限 = 该方案所有成员合计；成员上限 = 单个成员在该方案上的上限；两者同时存在时取更严格的那个。留空起始日 = 保存当天起算。</div>
  <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;padding:10px;border:1px dashed var(--border);border-radius:8px;margin-bottom:12px">
    <span style="font-size:12px;font-weight:600">批量设置所有方案总上限</span>
    <div><label>点数</label><input type="number" id="pbTotalBulkPoints" value="100" min="0" max="10000000" step="1" style="width:120px;height:32px;box-sizing:border-box"></div>
    <div><label>周期</label><select id="pbTotalBulkPeriod" style="width:110px;height:32px;box-sizing:border-box"><option value="day">按日</option><option value="week">按周</option><option value="month" selected>按月</option></select></div>
    <div><label>起始日</label><input type="date" id="pbTotalBulkStarts" style="width:150px;height:32px;box-sizing:border-box"></div>
    <label class="checkline" style="margin:0 0 6px"><input class="cbx" type="checkbox" id="pbTotalBulkEnable"><span>启用</span></label>
    <button type="button" class="btn btn-outline btn-sm" onclick="pbFillAllProfileTotals()">应用到所有方案</button>
  </div>
  <div style="overflow-x:auto"><table style="min-width:980px" id="pbProfileLimitTable">
    <thead><tr><th>方案</th><th style="width:80px">协议</th><th style="width:80px">总上限</th><th style="width:120px">点数</th><th style="width:120px">周期</th><th style="width:160px">起始日</th></tr></thead>
    <tbody id="pbProfileLimitBody"><tr><td colspan="6" class="note">加载中…</td></tr></tbody>
  </table></div>
  <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;padding:10px;border:1px dashed var(--border);border-radius:8px;margin:16px 0 12px">
    <span style="font-size:12px;font-weight:600">按成员批量设置</span>
    <div><label>成员</label><select id="pbProfileLimitUserSel" onchange="pbOnProfileLimitUserChange()" style="width:380px;max-width:100%;height:32px;box-sizing:border-box"></select></div>
    <div><label>点数</label><input type="number" id="pbUserBulkPoints" value="100" min="0" max="10000000" step="1" style="width:120px;height:32px;box-sizing:border-box"></div>
    <div><label>周期</label><select id="pbUserBulkPeriod" style="width:110px;height:32px;box-sizing:border-box"><option value="day">按日</option><option value="week">按周</option><option value="month" selected>按月</option></select></div>
    <div><label>起始日</label><input type="date" id="pbUserBulkStarts" style="width:150px;height:32px;box-sizing:border-box"></div>
    <label class="checkline" style="margin:0 0 6px"><input class="cbx" type="checkbox" id="pbUserBulkEnable"><span>启用</span></label>
    <button type="button" class="btn btn-outline btn-sm" onclick="pbFillAllProfileUserLimits()">应用到该成员的所有方案</button>
  </div>
  <div style="overflow-x:auto"><table style="min-width:980px" id="pbProfileUserLimitTable">
    <thead><tr><th>方案</th><th style="width:80px">协议</th><th style="width:80px">成员上限</th><th style="width:120px">点数</th><th style="width:120px">周期</th><th style="width:160px">起始日</th></tr></thead>
    <tbody id="pbProfileUserLimitBody"><tr><td colspan="6" class="note">先选择成员</td></tr></tbody>
  </table></div>
  <div style="display:flex;gap:10px;align-items:center;margin-top:12px">
    <button type="button" class="btn btn-primary btn-sm" onclick="saveProfilePointLimits()">保存方案上限</button>
    <span class="note" style="margin:0">保存后立即同步到方案设置页；不会影响未启用点数预算的成员。</span>
  </div>
  <div class="inline-status" id="pbProfileLimitStatus" role="status"></div>
</div>
</div>

<div id="codeReviewView" hidden aria-hidden="true">
<h2>代码评审 <span class="status" id="crStatusPill">未启用</span></h2>
<div class="note" style="margin-bottom:12px">系统按下方仓库白名单把代码拉到本地,用 <a href="https://open-codereview.ai" target="_blank" rel="noopener">open-code-review</a> 做行级评审。评审经<strong>本网关</strong>调用你选的方案,消耗计入对应账号的用量与配额;需要宿主机已安装 <code>git ≥ 2.41</code> 与 <code>npm i -g @alibaba-group/open-code-review</code>(网关不会自动安装)。功能会在服务器上执行 git 与 ocr 命令,默认关闭。</div>

<div class="section">
  <label class="checkline"><input type="checkbox" id="crEnabled" class="cbx"><span style="font-weight:600">启用代码评审</span></label>
  <div class="row" style="margin-top:12px">
    <div>
      <label>评审用哪个方案 <span class="lbl-hint">(评审请求经本网关发往该方案)</span></label>
      <select id="crProfile" onchange="crOnProfileChange()"></select>
    </div>
    <div>
      <label>评审模型 <span class="lbl-hint">(该方案可用的别名)</span></label>
      <select id="crModel"></select>
    </div>
  </div>
  <div class="row" style="margin-top:12px">
    <div>
      <label>评审账号 <span class="lbl-hint">(用量记在该账号名下,便于对账)</span></label>
      <input type="text" id="crKeyText" readonly placeholder="尚未创建">
    </div>
    <div style="display:flex;align-items:flex-end;gap:8px">
      <button type="button" class="btn btn-outline btn-sm" onclick="createReviewAccount()">创建评审账号</button>
      <button type="button" class="btn btn-outline btn-sm" onclick="probeReviewEngine()">重新检测引擎</button>
      <button type="button" class="btn btn-outline btn-sm" onclick="runReviewSelfCheck()">运行自检</button>
    </div>
  </div>
  <div class="note" id="crEngineNote" style="margin-top:10px"></div>
  <div id="crSelfCheck" hidden style="margin-top:10px"></div>
  <div class="inline-status" id="crStatus" role="status"></div>
</div>

<details style="margin-bottom:14px">
  <summary style="cursor:pointer;font-size:12.5px;font-weight:600;color:var(--accent)">统一评审标准<span class="status" id="crStdPill" style="font-weight:400;margin-left:8px">载入中…</span></summary>
  <div class="section" style="margin-top:10px">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">
      <span style="flex:1"></span>
      <button type="button" class="btn btn-outline btn-sm" onclick="loadReviewStandard(true)">重新载入</button>
    </div>
    <div class="note" style="margin-top:6px">所有仓库、每一次评审用的都是这一份标准（正文按文件类型分段：通用段 + Java / 前端 / Go / Python / 兜底段）。标准随代码发布，界面只读 —— 要改标准请改 <span style="font-family:var(--font-mono)">lib/review-standard/</span> 下的正文并走代码评审发版，这样每次改动都可评审、可回滚。每条评审记录与报告里的「评审标准 v…」就是那一版的指纹：口径变了它一定跟着变，两次评审意见条数不同时先看它是不是同一版。</div>
    <div id="crStdBody" style="margin-top:10px"></div>
  </div>
</details>

<div class="section">
  <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-bottom:6px">
    <strong style="font-size:13px">业务背景</strong>
    <span class="note" style="margin:0">标准管「怎么评」，业务背景管「这段代码在我们这儿是干什么的」 —— 要顺着调用链查业务语义，就得把约定写在这里</span>
  </div>
  <div>
    <label>全局业务背景 <span class="lbl-hint">（所有仓库共用；最多 20000 字）</span></label>
    <textarea id="crBackground" rows="6" maxlength="20000" spellcheck="false" oninput="renderBackgroundNote()" placeholder="例如：所有服务的资金变动必须走 payment-gateway，不允许直连渠道；订单状态机只允许 forward 流转，逆向必须走退款流程；库存扣减一律在事务内先扣再发消息……" style="font-size:12px;line-height:1.6;resize:vertical"></textarea>
    <div class="note" id="crBackgroundNote" style="margin-top:4px"></div>
  </div>
  <div class="note" style="margin-top:8px">每个仓库还能在自己的编辑器里再写一段（仓库白名单 →「编辑」→「本仓库业务背景」）。两者按「全局 + 本仓库」的顺序拼接后一起交给评审引擎，所以全局写团队级约定、仓库写这个库特有的东西，不必重复。</div>
</div>

<div class="section">
  <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">
    <strong style="font-size:13px">仓库白名单</strong>
    <span class="note" style="margin:0">只有这里登记的仓库会被拉取;成员无法提交任意地址</span>
    <span style="flex:1"></span>
    <button type="button" class="btn btn-outline btn-sm" onclick="addReviewRepo()">＋ 添加仓库</button>
  </div>
  <div style="overflow-x:auto">
    <table><thead><tr><th>名称</th><th>来源</th><th>地址 / 路径</th><th>分支</th><th>凭据</th><th>定时</th><th>在线触发</th><th>成员</th><th>操作</th></tr></thead>
    <tbody id="crRepoBody"></tbody></table>
  </div>
  <div id="crRepoEditor" hidden style="margin-top:12px;padding-top:12px;border-top:1px dashed var(--border)">
    <div class="row">
      <div><label>名称</label><input type="text" id="crRepoName" placeholder="例如 后端主仓"></div>
      <div><label>来源</label><select id="crRepoSource" onchange="crOnRepoSourceChange()"><option value="remote">remote(远程仓库)</option><option value="local">local(服务器本地目录)</option></select></div>
    </div>
    <div class="row" style="margin-top:10px">
      <div><label id="crRepoUrlLabel">仓库地址</label><input type="text" id="crRepoUrl" placeholder="https://github.com/org/repo.git"></div>
      <div><label>分支 <span class="lbl-hint">(可直接输入;点「拉取分支」或 ▾ 从仓库分支里选)</span></label>
        <div style="display:flex;gap:6px">
          <div style="flex:1;position:relative">
            <input type="text" id="crRepoBranch" placeholder="main" autocomplete="off" role="combobox" aria-expanded="false" style="width:100%;padding-right:26px">
            <button type="button" id="crRepoBranchArrow" title="展开分支列表" style="position:absolute;right:2px;top:50%;transform:translateY(-50%);border:0;background:transparent;cursor:pointer;color:var(--dim);font-size:9px;padding:2px 6px">▼</button>
            <div id="crRepoBranchDrop" class="cr-branch-drop" hidden></div>
          </div>
          <button type="button" class="btn btn-outline btn-sm" onclick="fetchReviewRepoBranches()">拉取分支</button>
        </div>
      </div>
    </div>
    <div class="row" style="margin-top:10px">
      <div><label>凭据方式</label><select id="crRepoAuth"><option value="none">无凭据(公开仓库 / 本地目录)</option><option value="token">HTTPS Token</option><option value="sshKey">SSH 私钥路径</option></select></div>
      <div><label>凭据 <span class="lbl-hint">(明文显示,可直接修改;清空保存 = 保留原值)</span></label><input type="text" id="crRepoCred" placeholder="Token 或私钥绝对路径"></div>
    </div>
    <div class="row3" style="margin-top:10px">
      <div><label>定时评审</label><select id="crRepoSched"><option value="off">关闭</option><option value="interval">固定间隔</option><option value="daily">每天定时</option></select></div>
      <div><label>间隔(小时)</label><input type="number" id="crRepoInterval" min="1" max="168" value="6"></div>
      <div><label>每天时刻(北京时间)</label><input type="text" id="crRepoAt" placeholder="03:00"></div>
    </div>
    <div class="row" style="margin-top:10px">
      <div><label>只在星期几 <span class="lbl-hint">(1=周一…7=周日,逗号分隔;留空=每天;仅「每天定时」用)</span></label><input type="text" id="crRepoWeekdays" placeholder="1,2,3,4,5"></div>
      <div><label>冷启动回溯提交数 <span class="lbl-hint">(留空 = 用全局值;大仓库可填小一点)</span></label><input type="number" id="crRepoColdStart" min="1" max="500" placeholder="跟随全局"></div>
    </div>
    <div style="margin-top:10px">
      <label>本仓库业务背景 <span class="lbl-hint">（最多 20000 字；会拼在全局背景之后一起交给评审；留空 = 只用全局背景）</span></label>
      <textarea id="crRepoBackground" rows="4" maxlength="20000" spellcheck="false" placeholder="这个仓库特有的东西：它负责哪些业务、有哪些不能碰的约定、哪些模块是资金/权限关键路径……" style="font-size:12px;line-height:1.6;resize:vertical"></textarea>
    </div>
    <label class="checkline"><input type="checkbox" id="crRepoApiTrigger" class="cbx"><span>允许通过 API / MCP 触发该仓库</span></label>
    <label class="checkline"><input type="checkbox" id="crRepoPushTrigger" class="cbx"><span>push 到该仓库时自动评审(Webhook)</span></label>
    <div style="margin-top:12px">
      <label>负责这个仓库的成员 <span class="lbl-hint">(勾中的人 = 能触发它 + 能在「我的用量」页看到它的评审结果)</span></label>
      <div style="overflow-x:auto;margin-top:6px;max-height:220px;overflow-y:auto">
        <table><thead><tr><th style="width:40px">加入</th><th>成员</th><th>虚拟 Key</th></tr></thead>
        <tbody id="crRepoMemberBody"></tbody></table>
      </div>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
      <button type="button" class="btn btn-outline btn-sm" onclick="cancelReviewRepoEdit()">取消</button>
      <button type="button" class="btn btn-outline btn-sm" onclick="testReviewRepoForm()">测试连接</button>
      <button type="button" class="btn btn-primary btn-sm" onclick="saveReviewRepo()">保存仓库</button>
    </div>
    <div class="inline-status" id="crRepoStatus" role="status"></div>
  </div>
</div>

<details style="margin-bottom:14px">
  <summary style="cursor:pointer;font-size:12.5px;font-weight:600;color:var(--accent)">高级参数(一般不用改)</summary>
  <div class="section" style="margin-top:10px">
    <div class="row3">
      <div><label>单任务并发</label><input type="number" id="crConcurrency" min="1" max="32" value="4"></div>
      <div><label>单任务超时(分钟)</label><input type="number" id="crTimeout" min="2" max="240" value="30"></div>
      <div><label>探索深度 <span class="lbl-hint">(评审查得多深)</span></label><select id="crEffort"><option value="high">high(默认:允许更多工具轮次,沿调用链取证)</option><option value="medium">medium(折中)</option><option value="low">low(只看改动附近,最快最省)</option></select></div>
    </div>
    <div class="note" style="margin-top:8px">「探索深度」是谨慎程度与开销的总开关：high 会多读上下游、多查调用链，意见更靠得住但更慢更贵；low 基本只看改动本身，快而省，也更容易漏掉跨文件的缺陷。</div>
    <div class="row3" style="margin-top:10px">
      <div><label>单次 token 预算 <span class="lbl-hint">(0=不限)</span></label><input type="number" id="crBudget" min="0" step="100000" value="8000000"></div>
      <div><label>当日 token 预算 <span class="lbl-hint">(0=不限;所有仓库合计)</span></label><input type="number" id="crDailyBudget" min="0" step="100000" value="50000000"></div>
      <div><label>冷启动回溯提交数 <span class="lbl-hint">(1-500;合并内容要一起评需 ≥2)</span></label><input type="number" id="crColdStart" min="1" max="500" value="10"></div>
    </div>
    <div class="row3" style="margin-top:10px">
      <div><label>自动续评轮数 <span class="lbl-hint">(0=关闭;默认 2)</span></label><input type="number" id="crResumeRounds" min="0" max="10" value="2"></div>
      <div><label>单请求超时(秒) <span class="lbl-hint">(0=引擎默认 300)</span></label><input type="number" id="crLlmTimeout" min="0" max="3600" value="0"></div>
    </div>
    <div class="note" style="margin-top:8px">评审被「单次 token 预算」掐断时,引擎会把「哪些评了、哪些没评」写进报告。打开自动续评后,网关用同一会话再跑一轮,<strong>已评完的部分直接复用、不重复烧 token</strong>,只补评剩下的文件 —— 不必手工重跑一遍(手工重跑会把已评过的部分全部再评一次)。代价是单次运行的 token 上限变成「(1+续评轮数) × 单次预算」,所以默认给 2 轮,并设了几道刹车:评完了 / 续评没有新增进展 / 当日预算用尽 / 达到轮数上限,都会立刻停下,停在哪一步写在本次结论里。<br>「单请求超时」管的是<strong>单次</strong> LLM 请求(引擎默认 300 秒):大 diff 常见整组以「LLM request timeout」失败,而调上面的「单任务超时(分钟)」没用 —— 那管的是整个任务的预算分钟数。留 0 = 不下发,行为与从前一致。</div>
    <div class="row3" style="margin-top:10px">
      <div><label>全局并发任务</label><input type="number" id="crParallel" min="1" max="4" value="2"></div>
      <div><label>记录保留天数</label><input type="number" id="crRetention" min="1" max="3650" value="90"></div>
      <div><label>结果推送</label><select id="crNotifyOn"><option value="always">每次推送</option><option value="failure">仅失败时</option><option value="never">不推送</option></select></div>
    </div>
    <div class="row" style="margin-top:10px">
      <div><label>每仓库保留运行数</label><input type="number" id="crKeepRuns" min="1" max="1000" value="50"></div>
      <div><label>单仓库磁盘上限(MB)</label><input type="number" id="crDiskLimit" min="64" max="102400" value="2048"></div>
    </div>
    <div class="note" style="margin-top:10px">定时扫描每 60 秒一次,按北京时间判定:固定间隔看「距上次评审是否满 N 小时」,每天定时看「今天到点且今天还没评过(手动跑过也算)」。当日 token 预算用尽后,当天不再自动触发 —— 它只挡自动/定时触发,手动与 CI/MCP 触发照常受理。这个数是安全网、不是配额规划:仓库多或 diff 大时按「单次预算 × 一天真要跑的仓库数」往下调。</div>
    <div class="note" style="margin-top:6px">「冷启动回溯提交数」= 一条分支第一次评审(或上次评到的提交已被 force push 改写)时,从分支末端往前回溯多少个提交作为评审起点。它是步数不是提交个数:填 1 等于只看最新那一个提交,填 2 才会把最新那个合并提交带进来的内容算在内 —— 主分支合并别的分支时,要一起评就必须 ≥2。可按仓库在仓库编辑器里单独覆盖。数值越大,冷启动那一次的评审量越大。</div>
    <div class="note" style="margin-top:6px">升级提醒:老部署的 config.json 里存的仍是旧默认值(单次 2000000 / 当日 0),代码改了默认值不会自动改写已存的配置 —— 请在这里手动改成上面显示的新默认值。</div>
    <div class="row" style="margin-top:10px">
      <div><label>排除路径 <span class="lbl-hint">(逗号分隔)</span></label><input type="text" id="crExclude" placeholder="**/node_modules/**,**/dist/**"></div>
      <div><label>OCR 可执行文件 <span class="lbl-hint">(留空 = 取 PATH)</span></label><input type="text" id="crOcrPath" placeholder="ocr"></div>
    </div>
    <div class="note" style="margin-top:10px">评审请求固定走本网关(端点由所选方案推导,不允许指向外部地址);代码片段会随评审意见入库,可用下面的开关关闭。</div>
    <label class="checkline"><input type="checkbox" id="crStoreComments" class="cbx"><span>保存评审意见里的代码片段(关闭则只存统计)</span></label>
  </div>
</details>

<div class="section">
  <strong style="font-size:13px">成员与可见范围</strong>
  <div class="note" style="margin-top:6px">谁负责哪个仓库,就在**那个仓库**的成员名单里勾谁(点仓库的「编辑」)。列在某个仓库成员里的人 = 能触发这个仓库的评审 + 能在自己的「我的用量」页看到它的评审结果。不在名单里的人既触发不了、也看不到。<br>触发还要求仓库打开「允许通过 API / MCP 触发」—— 成员名单决定「谁能」,那个开关决定「能不能从外部触发」。</div>
</div>

<div class="section">
  <strong style="font-size:13px">Webhook 自动评审</strong>
  <div class="note" style="margin-top:6px">在 GitLab / GitHub / Gitee 的项目 Webhook 里把回调指向下面的地址、事件勾「Push」,有人推代码就会自动评审。密钥全局一个:GitLab / Gitee 填进平台的「Token / 密码」框,GitHub 填进「Secret」(它会自动做签名校验)。只有仓库自己勾了「push 自动评审」、且推的正是该仓库配置的分支,才会真的触发。</div>
  <div class="row" style="margin-top:10px">
    <div><label>回调地址 <span class="lbl-hint">(只读,复制到托管平台)</span></label><input type="text" id="crWebhookUrl" readonly style="font-family:var(--font-mono);font-size:11px"></div>
    <div><label>密钥 <span class="lbl-hint">(自动回填,可直接复制;点「生成」换新密钥,保存后需同步更新托管平台)</span></label>
      <div style="display:flex;gap:6px">
        <input type="text" id="crWebhookSecret" placeholder="未设置 —— 点「生成」并保存后 Webhook 才启用" autocomplete="off" style="flex:1;font-family:var(--font-mono);font-size:11px">
        <button type="button" class="btn btn-outline btn-sm" onclick="copyWebhookSecret(this)">复制</button>
        <button type="button" class="btn btn-outline btn-sm" onclick="genWebhookSecret()">生成</button>
      </div>
    </div>
  </div>
  <div class="row" style="margin-top:10px">
    <div><label>防抖(秒) <span class="lbl-hint">同一仓库窗口内多次 push 只评一次,0=不防抖</span></label><input type="number" id="crWebhookDebounce" min="0" max="3600" step="30" value="300"></div>
    <div></div>
  </div>
  <div class="note" style="margin-top:8px">注意:托管平台那台机器必须能访问到这里的地址(容器部署别填 127.0.0.1);平台「测试/Test」按钮返回 2xx 即通。</div>
</div>

<div class="section">
  <strong style="font-size:13px">维护</strong>
  <div class="note" style="margin-top:6px">历史运行按「保留天数 + 每仓库保留条数」自动清理(默认每天一次);工作区是拉下来的代码副本,删掉只是下次评审要重新 clone。</div>
  <div class="row" style="margin-top:10px">
    <div>
      <label>立即清理历史 <span class="lbl-hint">(按上面的保留设置,不影响游标)</span></label>
      <div style="display:flex;align-items:center;gap:8px;margin-top:6px">
        <input type="text" id="crWorkspaceInfo" readonly placeholder="工作区占用 —">
        <button type="button" class="btn btn-outline btn-sm" onclick="pruneReviewHistory()">立即清理</button>
      </div>
    </div>
    <div>
      <label>清空评审数据 <span class="lbl-hint">(破坏性:统计+意见+游标全清,需管理员密码)</span></label>
      <div style="display:flex;align-items:center;gap:8px;margin-top:6px">
        <input type="password" id="crClearPassword" placeholder="管理员密码" autocomplete="current-password">
        <button type="button" class="btn btn-outline btn-sm" onclick="clearReviewData(false)">清空数据</button>
        <button type="button" class="btn btn-outline btn-sm" onclick="clearReviewData(true)">连工作区一起删</button>
      </div>
    </div>
  </div>
  <div class="inline-status" id="crMaintStatus" role="status"></div>
</div>

<div style="display:flex;justify-content:flex-end;gap:8px;margin:4px 0 24px">
  <button type="button" class="btn btn-primary" onclick="saveCodeReviewSettings()">保存代码评审设置</button>
</div>
</div>

<div id="planScheduleView" hidden aria-hidden="true">
<h2>方案组调度 <span style="font-size:12px;color:var(--dim);font-weight:400">预先排列多套方案组，按「星期几 + 时段」自动切换优先级；一个协议一套规则表，互不影响</span></h2>

${(() => {
  // 两个协议各一块：规则本来就按协议分桶、不跨协议排序，上下两块正好把这个事实画出来。
  // 用 data-sched-proto 而不是 data-proto —— switchProtoTab 会全局 toggle 所有 [data-proto]，
  // 借用它会让本视图的显示状态被侧栏标签条接管。
  const block = (proto, label, hint) => `<div class="section" data-sched-proto="${proto}" style="margin-bottom:16px">
  <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-bottom:4px">
    <b style="font-size:14px">${label}</b>
    <span class="note" style="margin:0">${hint}</span>
  </div>
  <div id="schedActive-${proto}" role="status" style="font-size:12px;line-height:1.7;margin:10px 0;padding:9px 11px;border:1px solid var(--border);border-radius:5px;background:var(--surface)">正在加载调度状态…</div>
  <div id="schedOverridePick-${proto}" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;font-size:12px"></div>
  <div id="schedOverride-${proto}" style="display:none;font-size:12px;line-height:1.6;margin-bottom:10px;padding:9px 11px;border:1px solid #eadfc3;border-radius:5px;background:#faf5e6;color:var(--orange);align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
    <span id="schedOverrideText-${proto}"></span>
    <button type="button" class="btn btn-outline btn-sm" onclick="scheduleClearOverride('${proto}')">取消手动指定</button>
  </div>
  <div id="schedHealth-${proto}" style="font-size:12px;line-height:1.7;margin-bottom:10px"></div>
  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin:14px 0 6px">
    <b style="font-size:12px">方案组 <span class="note" style="margin:0;font-weight:400">列表顺序即优先级，第一条为组头</span></b>
    <button type="button" class="btn btn-outline btn-sm" onclick="scheduleToggleAddGroup('${proto}')">＋ 新建方案组</button>
  </div>
  <div id="schedGroupCreate-${proto}" style="margin-bottom:8px"></div>
  <div id="schedGroups-${proto}"></div>
  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin:16px 0 6px">
    <b style="font-size:12px">时间规则 <span class="note" style="margin:0;font-weight:400">自上而下匹配，第一条命中的生效</span></b>
    <button type="button" class="btn btn-outline btn-sm" onclick="scheduleAddRule('${proto}')">＋ 新增规则</button>
  </div>
  <div id="schedRules-${proto}"></div>
</div>`;
  return block("anthropic", "Anthropic 调度", "入口 /v1/messages")
    + block("responses", "OpenAI 调度", "入口 /v1/responses");
})()}
<div class="note" style="margin-top:4px">调度只改变路由顺序，不改动任何方案自身配置，也无需重载。未命中任何规则时使用侧栏基础组的当前顺序，行为与未配置时完全一致。时间一律按北京时间判定；规则表为空时手动指定会在当日 24:00 收回。注意：方案卡片上的「默认入口」徽章表示侧栏基础组的组头，调度规则生效期间它不参与路由。</div>
</div>

<div id="auditLogView" hidden aria-hidden="true">
<div class="note" style="margin-bottom:12px">记录全部管理操作、系统自动事件（failover 切换/恢复、熔断、限流、自动配额调整）与成员动作（每日签到、加量申请），按类型筛选互不混杂。最多保留最近 3000 条；「清空全部数据」不会删除审计记录。</div>
<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
  <div class="seg" id="auditFilter" role="group" aria-label="日志类型筛选">
    <button type="button" class="on" data-cat="" onclick="switchAuditFilter('')">全部</button>
    <button type="button" data-cat="admin" onclick="switchAuditFilter('admin')">管理操作</button>
    <button type="button" data-cat="system" onclick="switchAuditFilter('system')">系统事件</button>
    <button type="button" data-cat="auth" onclick="switchAuditFilter('auth')">认证事件</button>
    <button type="button" data-cat="checkin" onclick="switchAuditFilter('checkin')">签到记录</button>
    <button type="button" data-cat="request" onclick="switchAuditFilter('request')">加量申请</button>
  </div>
  <button type="button" class="btn btn-outline btn-sm" onclick="loadAuditLog(true)">刷新</button>
  <span class="inline-status" id="auditStatus" role="status"></span>
</div>
<div class="section" style="padding:0;overflow-x:auto">
  <table>
    <thead><tr><th style="width:150px">时间</th><th style="width:70px">角色</th><th style="width:140px">操作</th><th style="width:170px">对象</th><th>详情</th><th style="width:110px">IP</th></tr></thead>
    <tbody id="auditBody"><tr><td colspan="6" style="color:var(--dim);text-align:center;padding:18px">打开本页时自动加载</td></tr></tbody>
  </table>
</div>
<div style="display:flex;justify-content:center;margin-top:12px">
  <button type="button" class="btn btn-outline btn-sm" id="auditMoreBtn" onclick="loadMoreAudit()" hidden>加载更多</button>
</div>
</div>

<div id="quotaRequestView" hidden aria-hidden="true">
<div class="note" style="margin-bottom:12px">成员从「我的用量」页发起的加量申请（每人每天限提交 1 次，提交不占用次数；每周处理上限在「签到与加量申请」设置中配置）。「发放加量」将奖励以当日临时加量发到其指定的额度池（明日自动失效），并自动标记该申请为已处理；驳回时可留一句备注，成员在其页面可见。</div>
<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
  <div class="seg" id="qrFilter" role="group" aria-label="申请状态筛选">
    <button type="button" class="on" data-st="pending" onclick="qrSwitchFilter('pending')">待处理</button>
    <button type="button" data-st="" onclick="qrSwitchFilter('')">全部</button>
    <button type="button" data-st="handled" onclick="qrSwitchFilter('handled')">已加量</button>
    <button type="button" data-st="rejected" onclick="qrSwitchFilter('rejected')">已驳回</button>
  </div>
  <button type="button" class="btn btn-outline btn-sm" onclick="loadQuotaRequests(true)">刷新</button>
  <span class="inline-status" id="qrStatus" role="status"></span>
</div>
<div class="section" style="padding:0;overflow-x:auto">
  <table>
    <thead><tr><th style="width:150px">时间</th><th style="width:110px">成员</th><th style="width:130px">额度池</th><th>理由</th><th style="width:80px">状态</th><th style="width:230px">操作 / 处理备注</th></tr></thead>
    <tbody id="qrBody"><tr><td colspan="6" style="color:var(--dim);text-align:center;padding:18px">打开本页时自动加载</td></tr></tbody>
  </table>
</div>
</div>

<div class="modal-overlay" id="qrGrantModal">
<div class="modal" style="max-width:470px">
<div class="modal-hd"><h3>发放加量 · <span id="qrGrantUser"></span></h3><button class="modal-close" onclick="closeQrGrant()">关闭</button></div>
<div class="modal-body">
<div class="note" id="qrGrantReason" style="margin-bottom:12px"></div>
<input type="hidden" id="qrGrantId">
<div style="margin-bottom:12px"><label>发放到额度池</label><select id="qrGrantPool" style="width:100%"></select></div>
<div><label>加量数量（token）</label><input type="number" id="qrGrantAmount" min="1" step="1000" placeholder="如 500000" style="width:100%;box-sizing:border-box"><span class="note">以当日临时加量发放，明日自动失效，与签到奖励累加</span></div>
<div style="margin-top:14px;display:flex;gap:8px;justify-content:flex-end">
<button type="button" class="btn btn-outline btn-sm" onclick="closeQrGrant()">取消</button>
<button type="button" class="btn btn-primary btn-sm" id="qrGrantSubmit" onclick="submitQrGrant()">发放并标记已处理</button>
</div>
</div>
</div>
</div>

<div id="userManageView" hidden aria-hidden="true">
<div class="section">
<div class="view-intro">
  <h2>用户管理</h2>
  <p>虚拟 Key 全局唯一，点 key 可复制；失效时间留空 = 永不过期。全局禁用后该用户在所有方案不可用（表格中灰色显示）；方案真实 Key 必填，用户才能使用该方案。保存前改动只在本页生效。</p>
</div>
<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
  <button type="button" class="btn btn-outline btn-sm" onclick="addGlobalUser()">添加用户</button>
  <span class="note" style="margin:0">虚拟Key自动生成（jx-开头24位随机码）。</span>
</div>
<h4 style="font-size:13px;color:var(--accent);margin:0 0 8px">全局用户信息</h4>
<div style="overflow-x:auto">
<table id="globalUsersTable" style="min-width:780px">
<thead><tr><th>虚拟 Key</th><th>用户名称</th><th style="width:160px">失效时间</th><th style="width:80px">全局禁用</th><th style="width:80px">超级用户</th><th style="width:70px">操作</th></tr></thead>
<tbody>${globalUserRows}</tbody>
</table>
</div>
<h4 style="font-size:13px;color:var(--accent);margin:16px 0 8px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
<span>方案真实Key分配 <span style="font-size:11px;color:var(--dim);font-weight:400">（按方案独立授权）</span></span>
<select id="userProfileSel" onchange="switchUserProfile(this.value)" style="width:auto;min-width:200px;max-width:100%;flex:0 1 auto;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:5px 8px;border-radius:4px;font-size:12px">
${s.profiles.map(p => `<option value="${escHtml(p.suffix)}" ${p.suffix === initialSuffix ? "selected" : ""}>${escHtml(p.name)} /${escHtml(p.suffix)}${p.isDefault ? " · 默认入口" : ""}</option>`).join("")}
</select>
</h4>
<div style="overflow-x:auto">
<table id="profileUsersTable">
<thead><tr><th>虚拟 Key</th><th>用户名称</th><th>真实 Key</th><th style="width:80px">方案禁用</th></tr></thead>
<tbody>${profileUserRows}</tbody>
</table>
</div>
<div class="note" style="margin-top:6px">全局禁用的用户灰色显示。真实Key必填才能使用此方案。</div>
<div style="display:flex;justify-content:flex-end;gap:8px;margin:16px 0 8px">
<button type="button" class="btn btn-primary" onclick="saveUsers()">保存全部</button>
</div>
</div>
</div>

<div id="notifyManageView" hidden aria-hidden="true">
<div class="view-intro">
  <h2>通知管理 <span style="font-size:12px;color:var(--dim);font-weight:400">创建 Markdown 站内信，发布到成员「我的用量」页</span></h2>
  <p>新建后先保存为草稿，点「发布」才会推送给成员；已发布的可撤回为草稿或删除。目标选「指定成员」时只有被选中的人能看到这条通知。</p>
</div>
<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
  <button type="button" class="btn btn-primary btn-sm" onclick="notifyOpenEditor()">＋ 新建通知</button>
  <button type="button" class="btn btn-outline btn-sm" onclick="loadNotifications(true)">刷新</button>
  <span class="inline-status" id="notifyStatus" role="status"></span>
</div>
<div class="section" id="notifyEditor" hidden>
  <input type="hidden" id="notifyEditId" value="">
  <div><label>标题<span class="req">*</span> <span class="lbl-hint">(最多 100 字)</span></label><input type="text" id="notifyTitle" maxlength="100" placeholder="一句话说明这条通知的事"></div>
  <div class="row" style="margin-top:10px">
    <div><label>类型</label>
      <select id="notifyNoticeType" onchange="notifyTypeChanged()">
        <option value="notice">通知</option>
        <option value="announcement">公告</option>
      </select>
      <div class="note" id="notifyTypeHint" style="margin-top:6px"></div>
    </div>
    <div><label>接收对象</label>
      <select id="notifyTargetType" onchange="notifyTargetTypeChanged()">
        <option value="all">全员</option>
        <option value="user">指定成员</option>
      </select>
    </div>
  </div>
  <div id="notifyTargetUsers" style="display:none;margin-top:10px">
    <label>选择成员<span class="req">*</span></label>
    <div id="notifyUserChecks" class="notify-user-checks"></div>
    <div class="note">可多选；后续要改名单需先撤回再编辑。</div>
  </div>
  <label style="margin-top:12px">正文（Markdown）<span class="req">*</span></label>
  <textarea id="notifyContent" rows="10" oninput="notifyPreview()" placeholder="支持 Markdown：标题、加粗、列表、代码块、链接、表格等" style="font-family:var(--font-body)"></textarea>
  <div style="margin-top:10px">
    <label style="font-size:12px;font-weight:650">预览 <span style="color:var(--dim);font-weight:400">(成员看到的渲染效果)</span></label>
    <div class="md-preview" id="notifyPreviewBox"></div>
  </div>
  <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
    <button type="button" class="btn btn-outline btn-sm" onclick="notifyCloseEditor()">取消</button>
    <button type="button" class="btn btn-primary btn-sm" onclick="notifySaveDraft()">保存草稿</button>
  </div>
</div>
<div class="section" style="padding:0;overflow-x:auto">
  <table>
    <thead><tr><th>标题</th><th style="width:76px">类型</th><th style="width:130px">目标</th><th style="width:80px">状态</th><th style="width:160px">发布时间</th><th style="width:250px">操作</th></tr></thead>
    <tbody id="notifyBody"><tr><td colspan="6" style="color:var(--dim);text-align:center;padding:18px">打开本页时自动加载</td></tr></tbody>
  </table>
</div>
</div>
<div id="upstreamQuotaView" hidden aria-hidden="true">
<div class="view-intro">
  <h2>上游额度 <span style="font-size:12px;color:var(--dim);font-weight:400">各平台的官方余额 / 套餐窗口</span></h2>
</div>
<div id="uqCfgBody"><div style="font-size:12px;color:var(--dim);padding:16px 0">正在读取配置…</div></div>
<!-- 二级视图必须放在 .main 里：body 是 height:100vh + overflow:hidden，
     放到 .main 外面会被整块裁掉（打开就是一片空白）。占位符不挂 uq-* 类 —— 那些规则在
     upstream-quota.js 注入的 <style id="uqStyle"> 里，静态 HTML 用它们会被
     tests/settings-view-nesting.test.mjs / multi-profile-default-ux.test.mjs 判为无样式类。 -->
</div>
</div>
</div>

<div class="modal-overlay" id="notifyViewModal">
<div class="modal" style="max-width:640px">
<div class="modal-hd"><h3 id="notifyViewTitle">通知</h3><button class="modal-close" onclick="closeNotifyView()">关闭</button></div>
<div class="modal-body">
<div style="font-size:11px;color:var(--dim);margin-bottom:10px" id="notifyViewMeta"></div>
<div class="md-preview" id="notifyViewContent"></div>
</div>
</div>
</div>

<div class="modal-overlay" id="quotaOpModal">
<div class="modal" style="max-width:540px">
<div class="modal-hd"><h3 id="qoTitle">临时额度</h3><button class="modal-close" onclick="closeQuotaOpModal()">关闭</button></div>
<div class="modal-body">
<div id="qoInfo" style="font-size:12px;color:var(--dim);margin-bottom:10px"></div>
<div id="qoStatus" style="margin-bottom:10px;display:flex;gap:6px;align-items:center;flex-wrap:wrap"></div>
<label style="font-size:12px">今日临时加量（token 数，0 = 清除；只今天生效，明日自动失效，不改动永久每日配额）</label>
<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:6px 0 2px">
<input type="number" id="qoBonusInput" min="0" step="10000" placeholder="0" style="width:150px;background:var(--bg);border:1px solid var(--border);color:var(--text);padding:5px 8px;border-radius:4px;font-size:12px">
<button type="button" class="btn btn-outline btn-sm" onclick="qoQuickAdd(100000)" style="font-size:11px">+10万</button>
<button type="button" class="btn btn-outline btn-sm" onclick="qoQuickAdd(500000)" style="font-size:11px">+50万</button>
<button type="button" class="btn btn-outline btn-sm" onclick="qoQuickAdd(1000000)" style="font-size:11px">+100万</button>
</div>
<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;flex-wrap:wrap">
<button type="button" class="btn btn-outline btn-sm" id="qoClearBtn" onclick="qoClear()">撤销今日手工操作</button>
<button type="button" class="btn btn-outline btn-sm" id="qoResetBtn" onclick="qoReset()">重置今日用量</button>
<button type="button" class="btn btn-primary btn-sm" id="qoSetBtn" onclick="qoSetBonus()">设置临时加量</button>
</div>
<div class="note" style="margin-top:8px">重置后该用户配额立即恢复满额，可继续使用；用量统计与报表数据保留不动。以上操作均只对当日（北京时间）生效。</div>
</div>
</div>
</div>
<div class="modal-overlay" id="profileModal">
<div class="modal" style="max-width:640px">
<div class="modal-hd"><h3>新增方案</h3><button class="modal-close" onclick="closeProfileModal()">关闭</button></div>
<div class="modal-body">
<label>粘贴方案代码（可选）</label>
<textarea id="profileCodePaste" rows="3" style="resize:vertical" oninput="applyProfileCode()" placeholder="把另一套环境里「复制代码」得到的 JSON 粘到这里，下面各项自动填充；不粘就直接手填新建"></textarea>
<div class="inline-status" id="profileCodeStatus" role="status"></div>
<div style="display:flex;justify-content:flex-end"><button type="button" class="btn btn-outline btn-sm" id="profileCodeClear" style="display:none" onclick="clearProfileCode()">清除代码</button></div>
<div class="note">方案代码含该方案的全部配置（协议、上游、模型别名、峰谷时段、各类配额倍率、上下文窗口等），但不含用户分配与额度池。导入后需自行分配真实Key，并把方案加入故障转移分组。</div>
<div class="row">
<div><label>方案名称<span class="req">*</span></label><input type="text" id="newProfileName" placeholder="如: GLM 项目组"></div>
<div><label>URL 后缀<span class="req">*</span></label><input type="text" id="newProfileSuffix" placeholder="如: glm"></div>
</div>
<label>接口协议<span class="req">*</span></label>
<select id="newProfileProtocol" onchange="updateNewProfileProtocolHint()" style="font-family:var(--font-body)">
<option value="anthropic">Anthropic Messages — Claude Code</option>
<option value="responses">OpenAI Responses — Codex</option>
</select>
<div class="note" id="newProfileProtocolNote">Claude Code 走 /v1/messages；Codex 走 /v1/responses。两种协议的方案完全隔离。</div>
<label>上游 API 地址<span class="req">*</span></label><input type="text" id="newProfileUpstream" value="" placeholder="https://open.bigmodel.cn/api/anthropic">
<div id="newProfileResponsesPathBlock" style="display:none">
<label>Responses 出站端点</label><input type="text" id="newProfileResponsesPath" value="/v1/responses" placeholder="/v1/responses 或 /responses">
<div class="note">默认 /v1/responses；热点：火山 Coding Plan 是 /responses。</div>
</div>
<label>所属额度池</label>
<select id="newProfilePool">
  <option value="">＋ 新建额度池（与方案同名，独立额度）</option>
  ${(s.quotaPools || []).map(p => `<option value="${escHtml(p.name)}">${escHtml(p.label)}（${p.profiles.length} 个方案共用额度）</option>`).join("")}
</select>
<div class="note">同一上游套餐的多个方案（如 Claude Code 与 Codex 各一个）应选同一个池，用量合并计入同一份额度。</div>
<div class="note">模型别名在创建后进入方案编辑页配置（允许模型由别名目标自动生成，无需手填）。别名与允许模型列表都为空时会放行所有模型名。</div>
<div style="margin-top:16px;display:flex;justify-content:flex-end;gap:8px">
<button type="button" class="btn btn-outline btn-sm" onclick="closeProfileModal()">取消</button>
<button type="button" class="btn btn-primary btn-sm" id="createProfileBtn" onclick="createProfile()">创建方案</button>
</div>
</div>
</div>
</div>
<div class="modal-overlay" id="codeModal">
<div class="modal" style="max-width:640px">
<div class="modal-hd"><h3>方案代码</h3><button class="modal-close" onclick="closeCodeModal()">关闭</button></div>
<div class="modal-body">
<div class="note" id="codeModalNote">这段 JSON 可以粘贴到另一套环境的「新增方案」里，快速重建同名方案。不含用户分配与额度池。</div>
<textarea id="codeModalText" rows="14" readonly spellcheck="false" style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.5" onclick="this.select()"></textarea>
<div style="margin-top:12px;display:flex;justify-content:flex-end;gap:8px">
<button type="button" class="btn btn-outline btn-sm" onclick="closeCodeModal()">关闭</button>
<button type="button" class="btn btn-primary btn-sm" onclick="copyCodeModalText(this)">复制</button>
</div>
</div>
</div>
</div>

<div class="modal-overlay" id="dataClearModal">
<div class="modal" style="max-width:480px">
<div class="modal-hd"><h3>确认清空全部数据</h3><button class="modal-close" onclick="closeDataClearModal()">关闭</button></div>
<div class="modal-body">
  <div style="font-size:13px;line-height:1.65">此操作会删除所有方案、用户、密钥、配额和请求历史。系统会先创建本地备份，但当前配置将立即进入未配置状态。</div>
  <label for="dataClearPassword">后台密码</label>
  <input type="password" id="dataClearPassword" autocomplete="current-password" placeholder="输入后台密码以确认">
  <div class="inline-status" id="dataClearStatus" role="status"></div>
  <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px"><button type="button" class="btn btn-outline" onclick="closeDataClearModal()">取消</button><button type="button" class="btn btn-danger" onclick="clearAllData()">确认清空</button></div>
</div>
</div>
</div>
<script src="${assets.url("ui.js")}"><\/script>
<script src="${assets.url("md.js")}"><\/script>
<script>
const SETTINGS=${settingsJson};
// Manual ops keyed by pool → user key (an op on the pool affects every member
// profile, so the badge lookup must follow the pool, not the profile).
const QUOTA_OPS_BY_POOL=${quotaOpsJson};
// 下发给页面的通知配置:SMTP 密码**明文下发**(应管理员要求,密码框显示为明文可核对;
// 与 webhook 密钥同一逻辑 —— 这是管理员自己要核对/粘贴的运维凭据,设置页本身有密码门)。
// hasSmtpPass 保留给「是否已配置」的提示用。
const NOTIFIER_CFG=${JSON.stringify((() => {
  const n = { ...(config.notifier || {}) };
  const hasSmtpPass = !!n.smtpPass;
  return { ...n, hasSmtpPass };
})()).replace(/</g, "\\x3c")};
let INITIAL_REVIEW=${JSON.stringify(getPublicSettings().codeReview || {}).replace(/</g, "\\x3c")};
const PAGE_CSRF="${CSRF_TOKEN}";
const QUOTA_RATE_MAX=${QUOTA_RATE_MAX};
let editingProfileName="${escJs(initialProfile.name || '')}";
const INITIAL_PROD=${JSON.stringify({ productionTracking: Object.assign({ enabled: true, storeFilePaths: true }, config.productionTracking || {}), costRates: config.costRates || DEFAULT_COST_RATES }).replace(/</g, "\\x3c")};
</script>
<script src="${assets.url("upstream-quota.js")}"><\/script>
<script src="${assets.url("settings.js")}"><\/script>
</body></html>`;
}

export function dashboardHtml(d) {
  const { assets } = d;
  // 侧栏图标:与「我的用量」同款范式(24 网格缩到 18px、描边 2.5 —— 这组数是配套的,
  // 改 svg 尺寸就得同步改描边与 CSS 里的过渡注释)。
  const dIco = (paths) => `<svg class="nav-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const DICO = {
    overview: dIco('<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>'),
    concurrency: dIco('<path d="M3 12h4l2.2-5.5 4.1 11 2.2-5.5H21"/>'),
    // 上游额度：电量条。额度这件事全站已经用了太多「仪表盘/信用卡」形状的图标，
    // 电池是这里唯一不会和「配额倍率 / 等值成本」两个菜单撞车的读法。
    upstream: dIco('<rect x="2.5" y="7.5" width="16.5" height="9" rx="2.5"/><path d="M21.5 10.5v3"/><rect x="5" y="10" width="6" height="4.5" rx="1" fill="currentColor" stroke="none"/>'),
    users: dIco('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.4 3.6-5 7-5s6.2 1.6 7 5"/>'),
    clients: dIco('<rect x="3" y="4.5" width="18" height="12.5" rx="2"/><path d="M9 20.5h6M12 17v3.5"/>'),
    detail: dIco('<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4.2" cy="6" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.2" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.2" cy="18" r="1.1" fill="currentColor" stroke="none"/>'),
    profiles: dIco('<path d="M12 3.5 20 8l-8 4.5L4 8Z"/><path d="M4 12.5 12 17l8-4.5"/><path d="M4 17 12 21.5 20 17"/>'),
    rates: dIco('<path d="M19 5 5 19"/><circle cx="7" cy="7" r="2.2"/><circle cx="17" cy="17" r="2.2"/>'),
    errors: dIco('<path d="M12 3.5 21 19.5H3Z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="16.8" r="1" fill="currentColor" stroke="none"/>'),
    production: dIco('<path d="M4 4v16h16"/><path d="M7.5 15.5 11 11.5l3 2.5 5-6"/>'),
    sessions: dIco('<path d="M7.5 4h9a4 4 0 0 1 4 4v3a4 4 0 0 1-4 4h-9a4 4 0 0 1-4-4v-3a4 4 0 0 1 4-4Z"/><path d="M8.5 15h5L11 20Z" fill="currentColor" stroke="none"/>'),
    costs: dIco('<circle cx="12" cy="12" r="8.5"/><path d="M12 7v10M15 9.2c-.7-1-1.8-1.4-3-1.4-1.7 0-3 .9-3 2.1 0 2.8 6 1.7 6 4.4 0 1.2-1.3 2.1-3 2.1-1.2 0-2.3-.4-3-1.4"/>'),
    review: dIco('<rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M8 9h8"/><path d="M8 13h4"/><path d="M8 16.5h8"/>'),
    settings: dIco('<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.2M12 18.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M3.5 12h2.2M18.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>'),
    docs: dIco('<path d="M5 4.5h9l5 5V19.5H5Z"/><path d="M14 4.5v5h5"/><path d="M8.5 13h7M8.5 16h7"/>'),
    logout: dIco('<path d="M14 4.5H6.5A1.5 1.5 0 0 0 5 6v12a1.5 1.5 0 0 0 1.5 1.5H14"/><path d="M10.5 12H20M16.5 8.5 20 12l-3.5 3.5"/>'),
  };
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2096%2096%22%3E%3Crect%20width%3D%2296%22%20height%3D%2296%22%20rx%3D%2222%22%20fill%3D%22%232f6e50%22%2F%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23fbfbf8%22%20stroke-width%3D%2213%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%20transform%3D%22translate(48%2048)%20scale(0.88)%20translate(-48%20-48)%22%3E%3Cpath%20d%3D%22M37%2026.5H31.5Q20.5%2026.5%2020.5%2037.5V58.5Q20.5%2069.5%2031.5%2069.5H37%22%2F%3E%3Cpath%20d%3D%22M59%2026.5H64.5Q75.5%2026.5%2075.5%2037.5V58.5Q75.5%2069.5%2064.5%2069.5H59%22%2F%3E%3C%2Fg%3E%3Ccircle%20cx%3D%2248%22%20cy%3D%2248%22%20r%3D%226.2%22%20fill%3D%22%23fbfbf8%22%2F%3E%3C%2Fsvg%3E">
<title>团队AI Coding监控</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js"><\/script>
<link rel="stylesheet" href="${assets.url("theme.css")}">
<link rel="stylesheet" href="${assets.url("dashboard.css")}"></head><body data-theme="editorial-light">
<div class="dash-layout">
<aside class="dash-side">
  <div class="sidebar-hd">
    <div class="sidebar-brand"><svg class="brand-logo" viewBox="0 0 96 96" aria-hidden="true"><rect width="96" height="96" rx="22" fill="#2f6e50"/><g fill="none" stroke="#fbfbf8" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" transform="translate(48 48) scale(0.9) translate(-48 -48)"><path d="M37 26.5H31.5Q20.5 26.5 20.5 37.5V58.5Q20.5 69.5 31.5 69.5H37"/><path d="M59 26.5H64.5Q75.5 26.5 75.5 37.5V58.5Q75.5 69.5 64.5 69.5H59"/></g><circle cx="48" cy="48" r="4.95" fill="#fbfbf8"/></svg><div><h1>团队用量</h1><div class="command-status"><span class="led on"></span>监控服务运行中</div></div></div>
    <span class="meta" id="meta">正在加载数据</span>
  </div>
  <nav class="sidebar-nav" id="dashNav" role="tablist" aria-label="功能菜单">
    <button type="button" class="nav-btn active" role="tab" id="workspace-tab-overview" aria-controls="workspace-panel-overview" aria-selected="true" tabindex="0" data-section="overview">${DICO.overview}数据总览</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-concurrency" aria-controls="workspace-panel-concurrency" aria-selected="false" tabindex="-1" data-section="concurrency">${DICO.concurrency}并发监控</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-upstream" aria-controls="workspace-panel-upstream" aria-selected="false" tabindex="-1" data-section="upstream">${DICO.upstream}上游额度</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-users" aria-controls="workspace-panel-users" aria-selected="false" tabindex="-1" data-section="users">${DICO.users}用户用量</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-points" aria-controls="workspace-panel-points" aria-selected="false" tabindex="-1" data-section="points">${DICO.users}点数余额</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-clients" aria-controls="workspace-panel-clients" aria-selected="false" tabindex="-1" data-section="clients">${DICO.clients}客户端用量</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-detail" aria-controls="workspace-panel-detail" aria-selected="false" tabindex="-1" data-section="detail">${DICO.detail}明细记录</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-profiles" aria-controls="workspace-panel-profiles" aria-selected="false" tabindex="-1" data-section="profiles">${DICO.profiles}方案中心</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-rates" aria-controls="workspace-panel-rates" aria-selected="false" tabindex="-1" data-section="rates">${DICO.rates}配额模型倍率</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-planrates" aria-controls="workspace-panel-planrates" aria-selected="false" tabindex="-1" data-section="planrates">${DICO.rates}方案模型倍率</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-errors" aria-controls="workspace-panel-errors" aria-selected="false" tabindex="-1" data-section="errors">${DICO.errors}错误记录</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-production" aria-controls="workspace-panel-production" aria-selected="false" tabindex="-1" data-section="production">${DICO.production}产出质量<span class="nav-badge" id="prodIdleBadge" title="未读空转消耗告警" hidden></span></button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-sessions" aria-controls="workspace-panel-sessions" aria-selected="false" tabindex="-1" data-section="sessions">${DICO.sessions}会话使用情况</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-costs" aria-controls="workspace-panel-costs" aria-selected="false" tabindex="-1" data-section="costs">${DICO.costs}等值成本</button>
    <button type="button" class="nav-btn" role="tab" id="workspace-tab-review" aria-controls="workspace-panel-review" aria-selected="false" tabindex="-1" data-section="review">${DICO.review}代码评审</button>
  </nav>
  <div class="dash-side-ft">
    <a class="nav-btn" href="/settings">${DICO.settings}设置</a>
    <a class="nav-btn" href="/wiki/" target="_blank">${DICO.docs}文档</a>
    <button type="button" class="nav-btn danger" onclick="fetch('/api/logout',{method:'POST',headers:{'x-csrf-token':(document.cookie.match(/tm_csrf=([^;]+)/)||[])[1]||''}}).then(()=>toastThen('已退出登录',()=>location.reload()))">${DICO.logout}退出</button>
  </div>
</aside>
<main class="dash-main">
  <div class="toolbar"><div class="controls"><button id="planExportFilesBtn" type="button" title="查看后台导出任务并下载报告文件">文件管理<span class="files-dot" id="planExportFilesDot" hidden></span></button><button id="manualRefreshBtn" type="button" title="立即刷新当前菜单的数据">刷新当前</button><button id="autoRefreshBtn" class="ar-on">自动刷新：开</button></div></div>
  <section id="workspace-panel-overview" class="workspace-panel pane active" role="tabpanel" aria-labelledby="workspace-tab-overview">
<section class="metric-strip" id="cards" aria-label="用量摘要"></section>
<section class="chart-filters" aria-label="图表筛选">
  <div class="proto-seg" id="protoSeg" role="group" aria-label="协议分类">
    <button type="button" class="on" data-proto="">全部</button><button type="button" data-proto="anthropic">Anthropic</button><button type="button" data-proto="responses">OpenAI</button>
  </div>
  <div class="tabs" id="globalTabs" aria-label="统计周期">
    <button class="tab on" data-p="day">按日</button><button class="tab" data-p="week">按周</button><button class="tab" data-p="month">按月</button><button class="tab" data-p="year">按年</button>
  </div>
  <div class="detail-field"><label for="metricSel">指标</label><select id="metricSel"><option value="tokens">Token</option><option value="requests">请求数</option></select></div>
  <div class="detail-field"><label for="profileSel">方案</label><select id="profileSel" onchange="switchProfileView(this.value)"><option value="all">全部方案</option></select></div>
  <div class="detail-field"><label for="userSel">用户</label><select id="userSel"><option value="all">全部用户</option></select></div>
  <div class="detail-field chart-date"><label for="dateStart">开始日期</label><input type="date" id="dateStart" onchange="onDateRangeChange()"></div>
  <div class="detail-field chart-date"><label for="dateEnd">结束日期</label><input type="date" id="dateEnd" onchange="onDateRangeChange()"></div>
  <button type="button" class="detail-reset" onclick="resetChartFilters()">重置</button>
  <span class="chart-filter-hint" id="chartFilterHint">24 小时图仅统计单日（选「按日」或将开始/结束日期设为同一天）；方案筛选对六张图都生效；用户筛选不作用于两张 24 小时图与「按方案 / 按模型×方案」两个维度</span>
</section>
<section class="chart-workspace" aria-label="用量图表">
  <div class="chart-panel chart-trend"><div class="chart-head"><h2>Token 用量趋势</h2><span class="chart-note" id="trendNote"></span></div><div class="chart-canvas"><canvas id="trend"></canvas></div></div>
  <div class="chart-panel chart-users"><div class="chart-head"><h2 id="pieTitle">用户分布</h2><div class="proto-seg" id="pieDim" role="group" aria-label="分布维度"><button type="button" class="on" data-dim="user">按用户</button><button type="button" data-dim="client">按客户端</button></div></div><div class="chart-canvas"><canvas id="pie"></canvas></div></div>
  <div class="chart-panel chart-models"><div class="chart-head"><h2>模型请求分布</h2><div class="proto-seg" id="modelDim" role="group" aria-label="统计维度"><button type="button" class="on" data-dim="model">按模型</button><button type="button" data-dim="profile">按方案</button><button type="button" data-dim="modelProfile">按模型×方案</button></div></div><div class="chart-canvas" id="modelCanvasBox"><div class="canvas-sizer" id="modelSizer"><canvas id="modelChart"></canvas></div></div></div>
  <div class="chart-panel chart-hourly"><div class="chart-head"><h2>24 小时趋势</h2><span class="chart-note" id="hourNote"></span></div><div class="chart-canvas"><canvas id="hourChart"></canvas></div></div>
  <div class="chart-panel chart-hmodel"><div class="chart-head"><h2>24 小时模型使用趋势</h2><span class="chart-note" id="hourModelNote"></span></div><div class="chart-canvas"><canvas id="hourModelChart"></canvas></div></div>
  <div class="chart-panel chart-profile"><div class="chart-head"><h2>方案请求情况</h2><span class="chart-note" id="profileNote"></span></div><div class="chart-canvas"><canvas id="profileChart"></canvas></div></div>
</section>
  </section>
  <section id="workspace-panel-concurrency" role="tabpanel" aria-labelledby="workspace-tab-concurrency" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
    <div class="workspace-panel-head"><strong>并发监控</strong><span class="workspace-panel-summary" id="concSummary"></span></div>
    <div class="conc-body">
      <div class="chart-filters" aria-label="并发图表筛选">
        <div class="proto-seg" id="concGran" role="group" aria-label="聚合粒度">
          <button type="button" class="on" data-g="second">秒级</button><button type="button" data-g="minute">分钟级</button>
        </div>
        <div class="detail-field"><label for="concRange">时间范围</label><select id="concRange"></select></div>
        <span class="chart-filter-hint" id="concHint">平均值 = 在途请求时长 ÷ 窗口时长；峰值 = 同一时刻最大在途数</span>
      </div>
      <section class="metric-strip conc-cards" id="concCards" aria-label="并发摘要"></section>
      <div class="chart-panel conc-chart"><div class="chart-head"><h2>平均并发趋势</h2><span class="chart-note" id="concNote"></span></div><div class="chart-canvas"><canvas id="concurrencyChart"></canvas></div></div>
      <div class="chart-panel conc-top-panel"><div class="chart-head"><h2>并发峰值 Top 8</h2><span class="chart-note">按峰值降序；点可对照趋势图上的尖峰</span></div><div class="workspace-panel-scroll"><table id="concTopTable"><thead><tr><th>时间</th><th class="n">峰值</th><th class="n">平均</th><th class="n">请求数</th></tr></thead><tbody></tbody></table></div></div>
    </div>
  </div></section>
  <section id="workspace-panel-upstream" role="tabpanel" aria-labelledby="workspace-tab-upstream" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
    <div class="workspace-panel-head"><strong>上游额度</strong>
      <button type="button" class="detail-reset" id="uqRefreshBtn" onclick="UQ.refresh()">刷新全部</button>
      <a class="detail-reset" href="/settings" title="配置要读哪些平台、用哪个凭据">配置</a>
      <span class="workspace-panel-summary" id="uqSummary"></span>
    </div>
    <div class="workspace-panel-scroll">
      <div id="uqPanelBody" style="padding:12px"><div style="font-size:12px;color:var(--dim);padding:10px 0">加载中…</div></div>
    </div>
  </div></section>
    <section id="workspace-panel-users" role="tabpanel" aria-labelledby="workspace-tab-users" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
      <div class="workspace-panel-head" id="userQuotaHead" hidden><strong>用户用量</strong><button type="button" class="q-focus-btn" id="qFocusBtn" onclick="toggleQuotaFocus()" title="隐藏 Token 统计列，只看各方案配额占用">只看配额</button><span class="workspace-panel-summary" id="userQuotaContext"></span></div>
      <div class="workspace-panel-scroll"><table id="uTable"><thead>
      <tr id="uTableHead"><th>用户</th><th>状态</th><th class="n">请求数</th><th class="n">输入</th><th class="n">输出</th><th class="n">缓存写入</th><th class="n">缓存命中</th><th class="n">合计</th><th class="n">今日</th><th class="n">配额</th><th>最后活跃</th></tr>
    </thead><tbody></tbody></table></div></div></section>
    <section id="workspace-panel-points" role="tabpanel" aria-labelledby="workspace-tab-points" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
      <div class="workspace-panel-head"><strong>点数余额</strong><span class="workspace-panel-summary" id="pointBalanceContext"></span></div>
      <div class="workspace-panel-scroll"><table id="pointBalanceTable"><thead><tr><th>成员</th><th>虚拟 Key</th><th>状态</th><th>周期</th><th class="n">预算点数</th><th class="n">本期已用</th><th class="n">剩余</th><th>使用率</th><th>本期</th><th>首选方案</th></tr></thead><tbody id="pointBalanceBody"></tbody></table></div>
    </div></section>
    <section id="workspace-panel-clients" role="tabpanel" aria-labelledby="workspace-tab-clients" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
      <div class="workspace-panel-head"><strong>客户端用量</strong><span class="workspace-panel-summary" id="clientContext"></span></div>
      <div class="workspace-panel-scroll">
        <div class="note" style="padding:6px 12px;margin-top:0;text-align:left;font-size:11px;color:var(--dim)">客户端依据请求头（User-Agent / X-App / Originator）判定，可被伪造，仅供参考；未识别的请求单列一行。客户端与协议是两个维度 —— 同一个客户端可以走不同协议，同一个协议也服务多个客户端。受模型筛选影响时不适用（该表没有模型维度）。</div>
        <table id="clientBoardTable"><thead><tr><th>客户端</th><th>用户</th><th class="n">请求数</th><th class="n">输入</th><th class="n">输出</th><th class="n">合计</th><th class="n">占比</th></tr></thead><tbody id="clientBoardBody"></tbody></table>
      </div>
    </div></section>
    <section id="workspace-panel-detail" role="tabpanel" aria-labelledby="workspace-tab-detail" class="workspace-panel pane" hidden><div id="detailSec" class="workspace-panel-inner">
      <div class="workspace-panel-head"><span class="sec-toggle open" id="detailSecIcon"></span><strong>明细记录</strong><span class="sec-hint" id="detailHint"></span></div><div class="sec-body open" id="detailSecBody">
      <div class="detail-tools">
        <div class="detail-field detail-search"><label for="detailQuery">用户</label><input type="search" id="detailQuery" placeholder="搜索用户名或虚拟 Key" oninput="updateDetailFilters()"></div>
        <div class="detail-field"><label for="detailRange">时间范围</label><select id="detailRange" onchange="updateDetailFilters()"><option value="all">全部</option><option value="7">最近 7 天</option><option value="30">最近 30 天</option><option value="90">最近 90 天</option></select></div>
        <div class="detail-field"><label for="detailSort">周期排序</label><select id="detailSort" onchange="updateDetailFilters()"><option value="time">最新优先</option><option value="tokens">Token 高到低</option><option value="requests">请求数高到低</option></select></div>
        <button type="button" class="detail-reset" id="detailReset" onclick="resetDetailFilters()">重置</button>
      </div>
      <div class="detail-table-wrap"><table id="dTable"><thead><tr><th class="detail-sticky">周期 / 用户</th><th class="n">请求数</th><th class="n">输入</th><th class="n">输出</th><th class="n">缓存写入</th><th class="n">缓存命中</th><th class="n">合计</th></tr></thead><tbody></tbody></table></div><div class="detail-pages" id="detailPages"></div>
      </div></div>
    </section>
    <section id="workspace-panel-profiles" role="tabpanel" aria-labelledby="workspace-tab-profiles" class="workspace-panel pane" hidden><div id="profileSummarySec" class="workspace-panel-inner">
      <div class="workspace-panel-head"><strong>方案中心</strong><span class="workspace-panel-summary" id="profileContext">当前查看：全部方案</span></div><div class="workspace-panel-scroll"><table><thead><tr><th>方案</th><th>入口</th><th>上游</th><th class="n">今日请求</th><th class="n">今日用量</th><th>使用状态</th><th>状态</th><th>操作</th></tr></thead><tbody id="profileSummaryBody"></tbody></table></div>
    </div></section>
    <section id="workspace-panel-rates" role="tabpanel" aria-labelledby="workspace-tab-rates" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
      <div class="workspace-panel-head"><strong>配额模型倍率</strong><span class="workspace-panel-summary" id="rateBoardContext"></span></div>
      <div class="workspace-panel-scroll"><div id="rateBoardList"></div></div>
    </div></section>
    <section id="workspace-panel-planrates" role="tabpanel" aria-labelledby="workspace-tab-planrates" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
      <div class="workspace-panel-head"><strong>方案模型倍率</strong><span class="workspace-panel-summary" id="planRateContext"></span></div>
      <div class="workspace-panel-scroll"><div id="planRateList"></div></div>
    </div></section>
    <section id="workspace-panel-errors" role="tabpanel" aria-labelledby="workspace-tab-errors" class="workspace-panel pane" hidden><div id="errorSec" class="workspace-panel-inner">
      <div class="workspace-panel-head"><span class="sec-toggle" id="errorSecIcon"></span><strong>错误记录</strong><span id="errorCount" style="font-size:10px;color:var(--red)"></span><span class="workspace-panel-summary" id="errorHint">暂无错误</span><button id="clearErrors" class="clear-btn">清除</button></div>
      <div class="sec-body" id="errorSecBody"><table id="eTable"><thead><tr><th>时间</th><th>用户</th><th class="n">状态码</th><th>模型</th><th>路径</th><th>错误信息</th></tr></thead><tbody></tbody></table><div id="errPages" style="padding:8px 12px;text-align:right"></div></div>
    </div></section>
    <section id="workspace-panel-production" role="tabpanel" aria-labelledby="workspace-tab-production" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
      <div class="workspace-panel-head"><strong>产出质量</strong><select id="prodRangeSel" onchange="loadProduction()"><option value="today">今日</option><option value="7d" selected>近7天</option><option value="30d">近30天</option></select><a id="prodReportLink" href="/api/production/report?range=7d" target="_blank" style="font-size:11px;color:var(--accent)">导出报告</a><span class="workspace-panel-summary" id="prodSummary"></span><a id="prodMetricHelp" style="font-size:11px;color:var(--accent);cursor:pointer">指标口径</a></div>
      <div id="prodMetricHelpBody" style="display:none;padding:6px 12px;font-size:11px;color:var(--dim)">失败率:编辑失败占比 · 重写率:每写10行删几行 · 验证密度:每次编辑的验证命令数 · token/行:每行产出的输出token(仅对比用)</div>
      <div class="workspace-panel-scroll">
        <table id="prodTable"><thead><tr><th>成员</th><th class="n" title="新增行−删除行;衡量实际沉淀的代码量">净产出</th><th class="n" title="去重后的改动文件数">文件</th><th class="n" title="AI 编辑失败占比;持续偏高=上下文过时或库太大。参考区间:&lt;10% 正常,≥30% 关注">失败率</th><th class="n" title="每写10行删几行;高=反复推倒。参考区间:&lt;30% 健康,≥80% 大面积回滚">重写率</th><th class="n" title="每次编辑配套的 test/lint 命令数;0=从不验证。参考区间:0.1-0.8 健康">验证密度</th><th class="n" title="净产出每行的输出token;成本效率,仅做横向对比与自身趋势,无绝对好坏">token/行</th><th class="n" title="空转/错误循环/失败爆发三类(见下方告警面板)">告警</th></tr></thead><tbody></tbody></table>
        <div id="prodZero" style="padding:6px 12px;font-size:11px;color:var(--orange)"></div>
        <div id="prodDetail" style="padding:8px 12px;display:none"></div>
        <div class="workspace-panel-head" style="border-top:1px solid var(--border)"><strong title="按会话自动识别的项目(仓库根聚类)">项目分布</strong></div>
        <table id="projTable"><thead><tr><th>项目</th><th class="n">成员</th><th class="n">文件</th><th class="n">净产出</th></tr></thead><tbody></tbody></table>
        <div class="workspace-panel-head" style="border-top:1px solid var(--border)"><strong title="规则见设置;峰值 token/同类错误/失败率触发">空转 / 循环告警</strong><button type="button" class="detail-reset" onclick="markProdAlerts()" style="margin-left:auto">全部已读</button></div>
        <table id="prodAlertTable"><thead><tr><th>时间</th><th>成员</th><th>类型</th><th>说明</th></tr></thead><tbody></tbody></table>
      </div>
    </div></section>
    <section id="workspace-panel-costs" role="tabpanel" aria-labelledby="workspace-tab-costs" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
      <div class="workspace-panel-head"><strong>等值成本</strong><span id="costPeakBadge"></span><select id="costRangeSel" onchange="loadCosts()"><option value="today">今日</option><option value="7d" selected>近7天</option><option value="30d">近30天</option></select><span class="workspace-panel-summary" id="costSummary"></span></div>
      <div class="workspace-panel-scroll">
        <div class="note" style="padding:6px 12px;margin-top:0;text-align:left;font-size:11px;color:var(--dim)">按参考牌价(USD/1M tokens)折算,非实际账单;高峰时段按高峰价、其余按基础价;缓存部分按日表混合折算。未配置价格的模型计 0 并列出。</div>
        <table id="costTable"><thead><tr><th>成员</th><th>方案</th><th class="n">模型成本</th><th class="n">缓存成本</th><th class="n">合计</th></tr></thead><tbody></tbody></table>
        <div id="unpricedNote" style="padding:4px 12px;font-size:11px;color:var(--orange)"></div>
      </div>
    </div></section>
    <section id="workspace-panel-sessions" role="tabpanel" aria-labelledby="workspace-tab-sessions" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
      <div class="workspace-panel-head"><strong>会话使用情况</strong><select id="sessRangeSel" onchange="loadSessions()"><option value="today">今日</option><option value="7d" selected>近7天</option><option value="30d">近30天</option></select><button type="button" class="q-focus-btn" id="sessDrillClear" style="display:none" onclick="clearSessDrill()">清除下钻</button><span class="workspace-panel-summary" id="sessSummary"></span></div>
      <div class="workspace-panel-scroll">
        <div class="note" style="padding:6px 12px;margin-top:0;text-align:left;font-size:11px;color:var(--dim)">会话是使用习惯的最小单位:长会话连续用缓存命中高,频繁新开则缓存反复重建。点上方某一行可下钻到该成员的会话流水。token 与缓存率只从采集上线后算起,更早的会话只有工具数据。</div>
        <table id="sessUserTable"><thead><tr><th>成员</th><th class="n">会话</th><th class="n">轮数</th><th class="n">Token</th><th class="n">缓存率</th><th class="n">单轮新增</th><th class="n">失败率</th><th class="n">碎片</th><th>分档</th></tr></thead><tbody></tbody></table>
        <div class="workspace-panel-head" style="border-top:1px solid var(--border)"><strong>会话流水</strong><span id="sessDrillHint" style="font-size:11px;color:var(--dim);font-weight:400"></span></div>
        <table id="sessTable"><thead><tr><th>成员</th><th>客户端</th><th>项目</th><th>会话</th><th>时段</th><th class="n">轮数</th><th class="n">Token</th><th class="n">缓存率</th><th class="n">单轮新增</th><th class="n">工具</th><th class="n">文件</th><th class="n">净产出</th><th class="n">失败率</th><th>分档</th></tr></thead><tbody></tbody></table>
        <div id="sessNote" class="note" style="padding:4px 12px;font-size:11px;color:var(--dim);text-align:left"></div>
      </div>
    </div></section>
    <section id="workspace-panel-review" role="tabpanel" aria-labelledby="workspace-tab-review" class="workspace-panel pane" hidden><div class="workspace-panel-inner">
      <div class="workspace-panel-head"><strong>代码评审</strong><span class="workspace-panel-summary" id="crStatusLine"></span></div>
      <div id="crPanelBody"><div class="lb-msg" style="padding:16px">加载中…</div></div>
    </div></section>
    ${reviewDetailDialog("crDetailDlg", `<a class="pager-btn" id="crDetailExport" href="#" style="display:none">导出报告</a><button type="button" class="pager-btn is-accent" id="crDetailNotify" style="display:none">发送给负责人</button><button type="button" class="pager-btn is-primary" id="crDetailResolve" style="display:none">标记已解决</button>`)}

    <div class="dlg-overlay" id="planExportDlg" role="dialog" aria-modal="true" aria-labelledby="planExportDlgTitle">
      <div class="dlg-card" style="max-width:440px">
        <div class="dlg-head"><span class="dlg-title" id="planExportDlgTitle">导出方案用量报告</span><span class="dlg-spacer"></span><button type="button" class="dlg-close" onclick="dlgClose('planExportDlg')" aria-label="关闭">✕</button></div>
        <div class="dlg-body">
          <div class="pe-field"><label>方案</label><div class="pe-profile" id="planExportProfile">—</div></div>
          <div class="pe-field"><label>报告周期</label>
            <div class="pe-seg" id="planExportPeriodSeg" role="group" aria-label="报告周期">
              <button type="button" class="on" data-period="month">月度</button><button type="button" data-period="week">周度</button>
            </div>
          </div>
          <div class="pe-field"><label for="planExportPeriodSel" id="planExportPeriodLabel">选择月份</label><select id="planExportPeriodSel" class="pe-sel"></select></div>
          <div class="pe-actions"><button type="button" class="pager-btn is-primary" id="planExportSubmit">开始导出</button><span class="pe-hint">导出在后台进行，完成后在「文件管理」里查看并下载（HTML 报告 + Excel 明细）</span></div>
          <div class="pe-error" id="planExportError" hidden></div>
        </div>
      </div>
    </div>
    <div class="dlg-overlay" id="rateLimitDlg" role="dialog" aria-modal="true" aria-labelledby="rateLimitDlgTitle">
      <div class="dlg-card" style="max-width:440px">
        <div class="dlg-head"><span class="dlg-title" id="rateLimitDlgTitle">设置限额到期时间</span><span class="dlg-spacer"></span><button type="button" class="dlg-close" onclick="dlgClose('rateLimitDlg')" aria-label="关闭">✕</button></div>
        <div class="dlg-body">
          <div class="pe-field"><label>方案</label><div class="pe-profile" id="rateLimitProfile">—</div></div>
          <div class="pe-field"><label for="rateLimitUntil">真实到期时间（北京时间）</label><input type="datetime-local" step="1" id="rateLimitUntil" class="pe-sel" autocomplete="off"></div>
          <div class="pe-actions"><button type="button" class="pager-btn is-primary" id="rateLimitSubmit">保存到期时间</button><span class="pe-hint">上游没返回准确恢复时间时，用真实到期时间覆盖 120 秒兜底。到期前该方案不参与 failover，到期后自动恢复。</span></div>
          <div class="pe-error" id="rateLimitError" hidden></div>
        </div>
      </div>
    </div>
    <div class="dlg-overlay" id="planFilesDlg" role="dialog" aria-modal="true" aria-labelledby="planFilesDlgTitle">
      <div class="dlg-card" style="max-width:880px">
        <div class="dlg-head"><span class="dlg-title" id="planFilesDlgTitle">文件管理 · 导出记录</span><span class="dlg-spacer"></span><button type="button" class="dlg-close" onclick="dlgClose('planFilesDlg')" aria-label="关闭">✕</button></div>
        <div class="dlg-body">
          <div class="pe-filter-row" id="planFilesFilterRow">
            <select class="pe-sel" id="planFilesFilterPlan" title="按方案筛选"><option value="">全部方案</option></select>
            <select class="pe-sel" id="planFilesFilterStatus" title="按状态筛选">
              <option value="">全部状态</option><option value="queued">排队中</option><option value="running">生成中</option><option value="done">完成</option><option value="failed">失败</option>
            </select>
            <select class="pe-sel" id="planFilesFilterPeriod" title="按周期类型筛选">
              <option value="">全部类型</option><option value="month">月度</option><option value="week">周度</option>
            </select>
          </div>
          <div id="planFilesBody"><div class="lb-msg" style="padding:16px">加载中…</div></div>
          <div class="pe-pager" id="planFilesPager" hidden>
            <button type="button" class="pager-btn" id="planFilesPrev">‹ 上一页</button>
            <span class="pe-page-info" id="planFilesPageInfo"></span>
            <button type="button" class="pager-btn" id="planFilesNext">下一页 ›</button>
          </div>
        </div>
      </div>
    </div>
    <div class="dlg-overlay" id="planModelDlg" role="dialog" aria-modal="true" aria-labelledby="planModelDlgTitle">
      <div class="dlg-card" style="max-width:860px">
        <div class="dlg-head"><span class="dlg-title" id="planModelDlgTitle">模型计费归因分析</span><span class="dlg-spacer"></span><button type="button" class="dlg-close" onclick="dlgClose('planModelDlg')" aria-label="关闭">✕</button></div>
        <div class="dlg-body">
          <div class="pe-field"><label>方案</label><div class="pe-profile" id="planModelProfile">—</div></div>
          <div class="pe-field"><label>分析时段</label>
            <div class="pe-seg" id="planModelWindowSeg" role="group" aria-label="分析时段">
              <button type="button" data-window="7d">近 7 天</button><button type="button" class="on" data-window="30d">近 30 天</button><button type="button" data-window="month">本月</button>
            </div>
          </div>
          <div class="pe-error" id="planModelError" hidden></div>
          <div id="planModelBody"><div class="lb-msg" style="padding:16px">加载中…</div></div>
        </div>
      </div>
    </div>

</main>
</div>
<script src="${assets.url("ui.js")}"><\/script>
<script src="${assets.url("upstream-quota.js")}"><\/script>
<script src="${assets.url("dashboard.js")}"><\/script>
<script src="${assets.url("code-review.js")}"><\/script>
</body></html>`;
}

export function loginHtml(d) {
  const { assets } = d;
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2096%2096%22%3E%3Crect%20width%3D%2296%22%20height%3D%2296%22%20rx%3D%2222%22%20fill%3D%22%232f6e50%22%2F%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23fbfbf8%22%20stroke-width%3D%2213%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%20transform%3D%22translate(48%2048)%20scale(0.88)%20translate(-48%20-48)%22%3E%3Cpath%20d%3D%22M37%2026.5H31.5Q20.5%2026.5%2020.5%2037.5V58.5Q20.5%2069.5%2031.5%2069.5H37%22%2F%3E%3Cpath%20d%3D%22M59%2026.5H64.5Q75.5%2026.5%2075.5%2037.5V58.5Q75.5%2069.5%2064.5%2069.5H59%22%2F%3E%3C%2Fg%3E%3Ccircle%20cx%3D%2248%22%20cy%3D%2248%22%20r%3D%226.2%22%20fill%3D%22%23fbfbf8%22%2F%3E%3C%2Fsvg%3E">
<title>登录 - CC Team</title>
<link rel="stylesheet" href="${assets.url("theme.css")}">
<link rel="stylesheet" href="${assets.url("login.css")}"></head><body data-theme="editorial-light">
<div class="wrap">
<div class="brand brand-row"><svg class="brand-logo" viewBox="0 0 96 96" aria-hidden="true"><rect width="96" height="96" rx="22" fill="#2f6e50"/><g fill="none" stroke="#fbfbf8" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" transform="translate(48 48) scale(0.9) translate(-48 -48)"><path d="M37 26.5H31.5Q20.5 26.5 20.5 37.5V58.5Q20.5 69.5 31.5 69.5H37"/><path d="M59 26.5H64.5Q75.5 26.5 75.5 37.5V58.5Q75.5 69.5 64.5 69.5H59"/></g><circle cx="48" cy="48" r="4.95" fill="#fbfbf8"/></svg><div><div class="t">CC Team</div><div class="s">团队 AI 编码用量网关</div></div></div>
<div class="term">
<div class="hd">登录管理后台</div>
<div class="err" id="err">密码错误，请重试。</div>
<label>访问密码</label>
<input type="password" id="pw" placeholder="••••••••" autofocus>
<button onclick="doLogin()">登录</button>
</div></div>
<script src="${assets.url("ui.js")}"><\/script>
<script>
document.getElementById("pw").addEventListener("keydown",e=>{if(e.key==="Enter")doLogin()});
async function doLogin(){const pw=document.getElementById("pw").value;const r=await fetch("/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:pw})});if(r.ok){window.location.reload()}else{document.getElementById("err").style.display="block"}}
<\/script></body></html>`;
}

export function personalUsageLandingHtml(d) {
  const { assets } = d;
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2096%2096%22%3E%3Crect%20width%3D%2296%22%20height%3D%2296%22%20rx%3D%2222%22%20fill%3D%22%232f6e50%22%2F%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23fbfbf8%22%20stroke-width%3D%2213%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%20transform%3D%22translate(48%2048)%20scale(0.88)%20translate(-48%20-48)%22%3E%3Cpath%20d%3D%22M37%2026.5H31.5Q20.5%2026.5%2020.5%2037.5V58.5Q20.5%2069.5%2031.5%2069.5H37%22%2F%3E%3Cpath%20d%3D%22M59%2026.5H64.5Q75.5%2026.5%2075.5%2037.5V58.5Q75.5%2069.5%2064.5%2069.5H59%22%2F%3E%3C%2Fg%3E%3Ccircle%20cx%3D%2248%22%20cy%3D%2248%22%20r%3D%226.2%22%20fill%3D%22%23fbfbf8%22%2F%3E%3C%2Fsvg%3E">
<title>我的用量</title>
<link rel="stylesheet" href="${assets.url("theme.css")}">
<link rel="stylesheet" href="${assets.url("landing.css")}"></head><body data-theme="editorial-light">
<div class="wrap">
<div class="brand brand-row"><svg class="brand-logo" width="38" height="38" viewBox="0 0 96 96" aria-hidden="true"><rect width="96" height="96" rx="22" fill="#2f6e50"/><g fill="none" stroke="#fbfbf8" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" transform="translate(48 48) scale(0.9) translate(-48 -48)"><path d="M37 26.5H31.5Q20.5 26.5 20.5 37.5V58.5Q20.5 69.5 31.5 69.5H37"/><path d="M59 26.5H64.5Q75.5 26.5 75.5 37.5V58.5Q75.5 69.5 64.5 69.5H59"/></g><circle cx="48" cy="48" r="4.95" fill="#fbfbf8"/></svg><div><div class="t">我的用量</div><div class="s">输入虚拟 Key 查看个人配额与消耗。</div></div></div>
<div class="term">
<div class="hd">查询个人用量</div>
<label>虚拟 Key</label>
<input type="text" id="key" placeholder="jx-xxxxxxxx" autofocus>
<button onclick="go()">查看用量</button>
<div class="note">或直接访问 <code>/usage/你的虚拟Key</code></div>
</div></div>
<script>
document.getElementById('key').addEventListener('keydown',e=>{if(e.key==='Enter')go()});
function go(){const k=document.getElementById('key').value.trim();if(k)location.href='/my-usage?key='+encodeURIComponent(k)}
</script></body></html>`;
}

// ── 接入指南的公共骨架 ────────────────────────────────────────────────────────
// 「配置 Claude Code」与「配置 Codex」共用形状、各自填文案。三条规矩（与
// public/assets/setup-guide.js 的注释同源）：
// 1. 块内不写 id，一律 data-role —— 同一页会同时存在两个引导块，重复 id 会让
//    getElementById 静默拿到另一个面板的元素；
// 2. 没有内联 onclick/oninput，交互由脚本按 root 事件委托；
// 3. 面板用 data-panel 而不是 id，切 tab 时只动自己这一块。
function setupHostRowHtml(hint) {
  return `<div class="host-row"><span>服务器地址：</span><span style="color:var(--dim)" data-role="schemeLabel">http://</span><input data-role="hostInput" value="" spellcheck="false"><code>自动取自当前访问地址（含 https），可修改</code>${hint || ""}</div>`;
}
function setupTabsHtml() {
  return `<div class="tabs"><button class="on" data-tab="script">一键脚本</button><button data-tab="manual">手动配置</button><button data-tab="ccswitch">cc-switch 用户</button></div>`;
}
function setupPreHtml(role, extraStyle) {
  return `<pre${extraStyle ? ` style="${extraStyle}"` : ""}><button class="copy-btn" data-copy>复制</button><code data-role="${role}"></code></pre>`;
}
// cc-switch 一键导入块：两个引导的第三种方式共用（app 与载荷由客户端按 guide 推导）。
function setupCcSwitchBoxHtml() {
  return `<div class="box"><h3>一键导入 cc-switch</h3>
    <ol>
      <li>确认本机已装 cc-switch（它是桌面应用，与浏览器无关）</li>
      <li>点下面的按钮，浏览器会唤起 cc-switch 并弹出确认框</li>
      <li>确认后供应商列表里会出现名为 <code>CC Team</code> 的一项，切换过去即可</li>
    </ol>
    <a class="cc-import-btn" data-role="ccLink" href="#">在 cc-switch 中打开</a>
    <div class="note">按钮没反应时（部分浏览器不允许从页面唤起本机应用），复制下面这条链接：</div>
    ${setupPreHtml("ccLinkText", "max-height:110px;overflow:auto")}
    <div class="note">重复导入会再生成一个同名供应商，导入前先把旧的删掉。</div>
    <div class="warn">网关地址是内网地址（192.168. / 10. / 127.）时，cc-switch 的确认框会提示「私有端点」风险——那是它的风险分类器在提醒数据要发往内网地址，本网关本来就在内网，确认即可。</div>
  </div>`;
}

// 「配置 Codex」主体:状态 banner + host 行 + 三个方式 tab/panel。
// /setup 独立页(codexSetupHtml)与我的用量页内分区(personalUsageHtml)共用;
// 两个宿主页面不会同屏出现两个同 kind 的块,但同页可能有 Claude Code 那一个,
// 所以块内一律 data-role / data-panel（见上面的公共骨架注释）。
function codexSetupBodyHtml(cat, banner) {
  return `<div class="setup-guide" data-guide="codex">${banner}
${setupHostRowHtml(cat.entries.length ? ` <code>可用模型：${cat.entries.map(e => e.slug).join(" / ")}（来自方案配置的别名）</code>` : "")}
${setupTabsHtml()}
<div class="panel on" data-panel="script">
  <div class="box"><h3>macOS / Linux — 在「终端」执行</h3>
    ${setupPreHtml("curlCmd")}
  </div>
  <div class="box"><h3>Windows — 在 PowerShell 执行</h3>
    ${setupPreHtml("psCmd")}
  </div>
  <div class="box"><h3>执行后</h3>
    <ol>
      <li>脚本会自动备份并更新 <code>~/.codex/config.toml</code>、写入 <code>~/.codex/models.json</code>（Windows 为 <code>%USERPROFILE%\.codex</code>）</li>
      <li><strong>完全退出 Codex（macOS: Cmd+Q）再重新打开</strong>，即可使用</li>
    </ol>
    <div class="note">脚本只管理 ccteam 相关配置，你已有的其他 provider / 项目配置全部保留；重复执行安全；结束时打印本次操作摘要与回滚方法。</div>
    <div class="warn">脚本会把顶层 <code>openai_base_url</code> 指向本网关，并同步 <code>~/.codex/auth.json</code> 的 <code>OPENAI_API_KEY</code> 为你的虚拟 Key（原内容自动备份）——这样 Codex 的 remote compact（会话压缩）也走网关，压缩的 token 进配额与统计。覆盖了你的 ChatGPT 登录态时，从备份复制回 <code>auth.json</code> 即可恢复。</div>
  </div>
</div>
<div class="panel" data-panel="manual">
  <div class="box"><h3>① 追加到 ~/.codex/config.toml 顶部（若已有同名键则替换）</h3>
    ${setupPreHtml("tomlBlock", "max-height:300px;overflow:auto")}
    <div class="warn">请确认 <code>~/.codex/auth.json</code> 的 <code>OPENAI_API_KEY</code> 是你的虚拟 Key（一键脚本会自动写入）——remote compact（会话压缩）走内置通道的 WebSocket 协议，凭据与地址缺一不可，配好后压缩也走网关并计入配额。</div>
  </div>
  <div class="box"><h3>② 另存为 ~/.codex/models.json</h3>
    ${setupPreHtml("modelsJson", "max-height:300px;overflow:auto")}
    <div class="note">保存后完全退出 Codex（Cmd+Q）重新打开。</div>
  </div>
</div>
<div class="panel" data-panel="ccswitch">
  ${setupCcSwitchBoxHtml()}
  <div class="box"><h3>手动添加自定义供应商</h3>
    <ol>
      <li>cc-switch → Codex → Add Provider → 自定义</li>
      <li>把下面的 TOML 粘贴进供应商配置（name 可自定，字段保留）：</li>
    </ol>
    ${setupPreHtml("tomlBlock2", "max-height:260px;overflow:auto")}
    <div class="warn">注意：cc-switch 切换供应商时会重写 config.toml。请把 <code>model_catalog_json = "~/.codex/models.json"</code>${cat.defaultModel ? ` 与 <code>model = "${cat.defaultModel}"</code>` : ""} 放进它的「Shared Config Snippet / 公共配置」；且切换到 ccteam 后需确认这几个顶层键仍然存在，models.json 也要按「手动配置」页准备一次。</div>
  </div>
</div></div>`;
}

// 「配置 Claude Code」主体。三种方式与 Codex 对齐，内容完全不同：
// 目标文件是 ~/.claude/settings.json 的 env 段（不是 config.toml），入口地址不带 /v1
// （Claude Code 自己接 /v1/messages）。hints 见 lib/claude-setup-script.mjs 的
// buildAnthropicSetupHints——推荐地址是按成员的方案归属算出来的，不是常量。
function claudeSetupBodyHtml(hints, banner) {
  const h = hints || {};
  const aliasList = (h.aliases || []).join(" / ");
  return `<div class="setup-guide" data-guide="claude">${banner}
${setupHostRowHtml(aliasList ? ` <code>可用模型别名：${aliasList}（来自方案配置的别名）</code>` : "")}
${setupTabsHtml()}
<div class="panel on" data-panel="script">
  <div class="box"><h3>macOS / Linux — 在「终端」执行</h3>
    ${setupPreHtml("curlCmd")}
  </div>
  <div class="box"><h3>Windows — 在 PowerShell 执行</h3>
    ${setupPreHtml("psCmd")}
  </div>
  <div class="box"><h3>执行后</h3>
    <ol>
      <li>脚本先备份，再把两个键<strong>合并</strong>进 <code>~/.claude/settings.json</code> 的 <code>env</code> 段（Windows 为 <code>%USERPROFILE%\.claude\settings.json</code>）</li>
      <li><strong>重开一个终端（或重启 Claude Code）</strong>后即可使用</li>
    </ol>
    <div class="note">只改 <code>env</code> 里的 <code>ANTHROPIC_BASE_URL</code> 与 <code>ANTHROPIC_AUTH_TOKEN</code> 两个键，你已有的 permissions / hooks / statusLine / model 与其他 env 键全部保留；重复执行安全；结束时打印本次操作摘要与回滚方法。本机没有 node / python3 / jq 时，脚本会拒绝改动并直接打印需要手动粘贴的内容。</div>
    <div class="note">为什么写文件而不是让你 export：<strong>settings.json 的 env 段优先于 shell 环境变量</strong>——只要它存在，终端里 export 的 ANTHROPIC_* 就不生效。所以这里把文件放第一位，export 只作为临时手段写在「手动配置」里。</div>
  </div>
</div>
<div class="panel" data-panel="manual">
  <div class="box"><h3>① 把下面这两个键合并进 ~/.claude/settings.json 的 env 段</h3>
    ${setupPreHtml("settingsJson", "max-height:220px;overflow:auto")}
    <div class="note">没有 <code>env</code> 段就新建一段；文件里其余内容（permissions / hooks / statusLine / model 等）原样不动。当前地址：<code data-role="baseUrl"></code></div>
  </div>
  <div class="box"><h3>② 用哪个模型名</h3>
    <ol>
      <li>网关按「模型别名」路由：别名填进 <code>ANTHROPIC_MODEL</code>，网关会换成上游的真实模型。本 Key 可用的别名：<code data-role="modelHint"></code></li>
      <li>不设 <code>ANTHROPIC_MODEL</code> 时 Claude Code 用它自带的模型名，这需要管理员在方案里放行同名模型，否则会收到 403「Model … is not allowed」——<strong>最省事的做法是设成别名</strong>。</li>
      <li>（可选）后台小模型走同一套白名单，可以把它也设成一个别名：<code>ANTHROPIC_DEFAULT_HAIKU_MODEL</code>（旧版读 <code>ANTHROPIC_SMALL_FAST_MODEL</code>）。</li>
    </ol>
  </div>
  <div class="box"><h3>③ 只对当前终端生效（临时 / 排障用）</h3>
    ${setupPreHtml("shellExport")}
    <div class="warn">仅当前这个终端有效；而且当 <code>~/.claude/settings.json</code> 已经有 <code>env</code> 段时，文件里的值优先，这两行 export 不生效。</div>
  </div>
  <div class="box"><h3>④ 地址带不带方案后缀</h3>
    <ol>
      <li><strong>不带后缀</strong>（默认入口，就是上面那个地址）：网关在「默认方案组」里按顺序 failover，某个方案限流或熔断时自动换下一个——多数人用这个</li>
      <li><strong>带后缀</strong>：<code>http://主机:端口/方案后缀</code> 把 Claude Code 钉在某一个方案上（例如 <code>/glm</code>）</li>
      <li>注意：方案属于「默认方案组」时不允许带后缀直连（否则就绕开了 failover），这类方案只能用不带后缀的地址</li>
    </ol>
    ${h.note ? `<div class="warn">${escHtml(h.note)}</div>` : ""}
  </div>
</div>
<div class="panel" data-panel="ccswitch">
  ${setupCcSwitchBoxHtml()}
  <div class="box"><h3>手动添加自定义供应商</h3>
    <ol>
      <li>cc-switch → Claude → Add Provider → 自定义</li>
      <li>Base URL 填 <code data-role="ccEndpoint"></code>，API Key 填你的虚拟 Key</li>
    </ol>
    <div class="warn">注意：cc-switch 切换供应商时会重写 <code>~/.claude/settings.json</code>。请把你的 <code>permissions</code> / <code>hooks</code> / <code>statusLine</code> 放进它的「公共配置 / Shared Config Snippet」，否则切换后会丢。</div>
  </div>
</div></div>`;
}

// 「配置 MCP」主体:把网关的 MCP 端点(见 server.mjs handleMcpPost 上方注释)接进成员的
// Claude Code / Codex。与 claude/codex 两个引导共用 setup-guide 的骨架规矩(data-role、
// host 现算、无内联交互),但没有方式 tab——Claude Code 一条命令、Codex 一段配置,
// 没有第三种分发方式。工具一览/安全提示是静态文案,不依赖 host。
function mcpSetupBodyHtml(key, banner) {
  return `<div class="setup-guide" data-guide="mcp">${banner || ""}
${setupHostRowHtml()}
<div class="box"><h3>Claude Code — 一条命令接入</h3>
    <div class="note">在本机终端执行（Claude Code 已装好；虚拟 Key 就是你在本页的接入身份）：</div>
    ${setupPreHtml("mcpClaudeCmd")}
    <div class="note">执行后<strong>重开一个 Claude Code 会话</strong>生效；<code>claude mcp list</code> 可确认连接状态。删除：<code>claude mcp remove cc-team</code>。</div>
  </div>
  <div class="box"><h3>接入后 Claude 能帮你做什么</h3>
    <ol>
      <li><strong>my_quota</strong>：查各额度池余额（已用/上限/剩余/当前峰谷倍率/临时加量）——开工前看一眼，撞 429 后定位原因</li>
      <li><strong>price_list</strong>：当前时段各模型倍率价目表（rate 越低越便宜）——选模型前对比</li>
      <li><strong>check_in</strong>：每日签到领随机 token，连续天数不断</li>
      <li><strong>request_quota</strong>：向管理员提交加量申请</li>
      <li><strong>my_usage</strong> / <strong>leaderboard</strong>：查自己的用量明细 / 团队排行榜</li>
      <li><strong>code_review_list</strong> / <strong>code_review_findings</strong>：看你负责的仓库的评审结果与<strong>具体问题</strong>（文件、行号、描述、建议改法）——直接问「我这次改动评过没有」「哪些要改」，它会读给你听并帮你改</li>
      <li><strong>code_review_trigger</strong>：触发一次评审（<strong>写操作</strong>，真消耗 token；每 Key 60 秒一次）——评的是仓库里<strong>已提交</strong>的最新代码，不是本地未提交的改动</li>
      <li><strong>使用手册</strong>：本手册已挂成 MCP 资源，Claude 能直接回答「配额怎么算」「429 是什么意思」这类问题</li>
    </ol>
    <div class="note">评审类工具（code_review_*）要在管理员把你加进<strong>某个仓库的成员名单</strong>之后才会出现——没被授权时工具列表里根本看不到它们。详见<a href="/wiki/?scope=member#/mcp" target="_blank" rel="noopener" style="color:var(--accent)">MCP 接入</a>与<a href="/wiki/?scope=member#/code-review" target="_blank" rel="noopener" style="color:var(--accent)">代码评审</a>。</div>
  </div>
<div class="box"><h3>Codex — 在 ~/.codex/config.toml 里加一段</h3>
    ${setupPreHtml("mcpCodexToml", "max-height:160px;overflow:auto")}
    <div class="note">需要你的 Codex 版本支持 streamable HTTP 形式的 MCP（<code>url</code> 字段）；较老版本要加 <code>experimental_use_rmcp_client = true</code>，字段以你版本的官方文档为准。改完重启 Codex 会话生效。</div>
  </div>
<div class="box"><h3>安全提示</h3>
  <div class="warn">命令里带你的虚拟 Key——它就是你的身份（用量、签到、申请都以它记账）。不要把带 Key 的命令发到群里或提交进代码仓库；本页的命令只在你的浏览器里生成，复制走即可。</div>
</div>
</div>`;
}

export function codexSetupHtml(d, virtualKey, state, catalog) {
  const { config, assets } = d;
  const key = virtualKey || "";
  const cat = catalog || { entries: [], json: '{\n  "models": []\n}', defaultModel: "" };
  const banner = state === "invalid"
    ? `<div style="background:#fff2f0;border:1px solid #f1c8c2;color:var(--red);padding:10px 14px;border-radius:6px;margin-bottom:16px;font-size:13px">该 Key 不存在——请检查链接里的虚拟 Key 是否完整。</div>`
    : state === "no-profile"
    ? `<div style="background:#fff7e6;border:1px solid #ffe1a6;color:#a1662f;padding:10px 14px;border-radius:6px;margin-bottom:16px;font-size:13px">该 Key 尚未分配到任何 Responses(Codex) 方案——请联系管理员在设置页为其分配后再来配置。</div>`
    : "";
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2096%2096%22%3E%3Crect%20width%3D%2296%22%20height%3D%2296%22%20rx%3D%2222%22%20fill%3D%22%232f6e50%22%2F%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23fbfbf8%22%20stroke-width%3D%2213%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%20transform%3D%22translate(48%2048)%20scale(0.88)%20translate(-48%20-48)%22%3E%3Cpath%20d%3D%22M37%2026.5H31.5Q20.5%2026.5%2020.5%2037.5V58.5Q20.5%2069.5%2031.5%2069.5H37%22%2F%3E%3Cpath%20d%3D%22M59%2026.5H64.5Q75.5%2026.5%2075.5%2037.5V58.5Q75.5%2069.5%2064.5%2069.5H59%22%2F%3E%3C%2Fg%3E%3Ccircle%20cx%3D%2248%22%20cy%3D%2248%22%20r%3D%226.2%22%20fill%3D%22%23fbfbf8%22%2F%3E%3C%2Fsvg%3E">
<title>Codex 接入配置 - 团队AI Coding监控</title>
<link rel="stylesheet" href="${assets.url("theme.css")}">
<link rel="stylesheet" href="${assets.url("codex-setup.css")}"></head><body data-theme="editorial-light">
<div class="top"><div class="top-brand"><svg class="brand-logo" width="40" height="40" viewBox="0 0 96 96" aria-hidden="true"><rect width="96" height="96" rx="22" fill="#2f6e50"/><g fill="none" stroke="#fbfbf8" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" transform="translate(48 48) scale(0.9) translate(-48 -48)"><path d="M37 26.5H31.5Q20.5 26.5 20.5 37.5V58.5Q20.5 69.5 31.5 69.5H37"/><path d="M59 26.5H64.5Q75.5 26.5 75.5 37.5V58.5Q75.5 69.5 64.5 69.5H59"/></g><circle cx="48" cy="48" r="4.95" fill="#fbfbf8"/></svg><div><h1>Codex 接入配置</h1><div class="sub">把你的 Codex 指向团队网关 — 三种方式任选其一</div></div></div></div>
${codexSetupBodyHtml(cat, banner)}
<script>
// 引导面板的数据注入。setup-guide.js 依赖 SETUP_GUIDES 这个全局（先注入、后加载）。
// 用 var 而不是 const：同一页被引用两次时 const 会抛重声明错。
// 注入前把 < 转义成 \\u003c —— 别名是管理员可控字符串，含 <\\/script> 时会直接截断脚本块。
// （这条注释里的斜杠也是转义的：HTML 解析器不认 JS 注释，正文里出现未转义的结束标签
//   会在那里把整个脚本块切掉，SETUP_GUIDES 于是一个字都没赋上——踩过一次。）
var SETUP_GUIDES=${JSON.stringify([{ guide: "codex", key, install: "/api/codex-setup/", win: "/api/codex-setup-win/", defaultModel: cat.defaultModel, catalog: cat.json, ccName: "CC Team" }]).replace(/</g, "\\u003c")};
</script>
<script src="${assets.url("ui.js")}"><\/script>
<script src="${assets.url("setup-guide.js")}"><\/script>
</body></html>`;
}

// codex(可选):{ noProfile, catalog } —— 页内「配置 Codex」分区所需的服务端数据。
// claude(可选):{ noProfile, hints } —— 页内「配置 Claude Code」分区所需的服务端数据。
// 两者缺省都按空处理,旧调用点不破。
// 评审详情弹层的外壳 —— 管理面板与「我的用量」共用同一份结构(样式在 theme.css,
// 行为在 ui.js)。详情不再堆在列表下面:弹层里带搜索 + 分页,只渲染当前页。
// extraHead 用来塞页面各自的东西(管理面板是「导出报告」)。
// Body 内部拆成两块:Static(结论/覆盖率/警告/提交清单等事实块,页面脚本整体写入)
// 与 List(意见列表,由 dlgPager 接管)。分页器 set() 会整块重写自己的容器 —— 两块同元素
// 的话事实块会被冲掉(0 条意见的运行只剩一句「没有内容」)。
function reviewDetailDialog(id, extraHead = "") {
  return `<div class="dlg-overlay" id="${id}" role="dialog" aria-modal="true" aria-labelledby="${id}Title">
  <div class="dlg-card">
    <div class="dlg-head">
      <span class="dlg-title" id="${id}Title">评审详情</span>
      <span class="dlg-spacer"></span>
      ${extraHead}
      <button type="button" class="dlg-close" onclick="dlgClose('${id}')" aria-label="关闭">✕</button>
      <span class="dlg-sub" id="${id}Sub"></span>
    </div>
    <div class="dlg-tools">
      <input type="search" class="dlg-search" id="${id}Search" placeholder="搜索文件路径或问题内容…" aria-label="搜索评审意见">
      <span class="dlg-count" id="${id}Count"></span>
    </div>
    <div class="dlg-body" id="${id}Body"><div id="${id}Static"></div><div id="${id}List"></div></div>
    <div class="dlg-foot">
      <span id="${id}Info"></span>
      <button type="button" class="pager-btn" id="${id}Prev">← 上一页</button>
      <button type="button" class="pager-btn" id="${id}Next">下一页 →</button>
    </div>
  </div>
</div>`;
}

export function personalUsageHtml(d, virtualKey, codex, claude, review) {
  const { assets } = d;
  const cxCat = (codex && codex.catalog) || { entries: [], json: '{\n  "models": []\n}', defaultModel: "" };
  const cxBanner = codex && codex.noProfile
    ? `<div style="background:#fff7e6;border:1px solid #ffe1a6;color:#a1662f;padding:10px 14px;border-radius:6px;margin-bottom:16px;font-size:13px">该 Key 尚未分配到任何 Responses(Codex) 方案——请联系管理员在设置页为其分配后再来配置。</div>`
    : "";
  const clBanner = claude && claude.noProfile
    ? `<div style="background:#fff7e6;border:1px solid #ffe1a6;color:#a1662f;padding:10px 14px;border-radius:6px;margin-bottom:16px;font-size:13px">该 Key 尚未分配到任何 Anthropic(Claude Code) 方案——请联系管理员在设置页为其分配后再来配置。</div>`
    : "";
  // 侧栏图标:统一容器,只有路径不同。stroke-width 与 18px 的显示尺寸是配套的 ——
  // 24 单位网格缩到 18px 是 0.75 倍,2.5 × 0.75 = 1.875px 的等效线宽(细线图标那种
  // 1.5px 观感是明确要避开的)。改 width/height 必须同改 stroke-width,
  // 并同步 my-usage.css 里 .nav-btn svg 上方的注释。
  const navIco = (paths) => `<svg class="nav-ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICO = {
    overview: navIco('<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>'),
    rates: navIco('<path d="M9.5 6.5h10"/><path d="M9.5 12h10"/><path d="M9.5 17.5h10"/><circle cx="4.2" cy="6.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.2" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="4.2" cy="17.5" r="1.1" fill="currentColor" stroke="none"/>'),
    analysis: navIco('<path d="M4 4v16h16"/><path d="M7.5 15.5 11 11.5l3 2.5 5-6"/>'),
    requests: navIco('<path d="M6 3.5h12v17l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6"/><path d="M9 12h6"/>'),
    // 会话。尾巴是**填实**的,不是两条描边收拢:stroke-width 2.5 下那两条线会把小三角
    // 糊成一个实心疙瘩(和下面奖杯那条注释是同一个坑),索性直接填,结果可预期。
    // 容器上是 fill="none" stroke="currentColor",所以子路径必须自带 fill/stroke,
    // 漏了不会报错,只是尾巴画不出来 —— my-usage.js 里皇冠那段注释记过同一件事。
    sessions: navIco('<path d="M7.5 4h9a4 4 0 0 1 4 4v3a4 4 0 0 1-4 4h-9a4 4 0 0 1-4-4v-3a4 4 0 0 1 4-4Z"/><path d="M8.5 15h5L11 20Z" fill="currentColor" stroke="none"/>'),
    // 奖杯。台阶/柱状在这里走不通:stroke-width 2.5 下三根独立竖线要么挨太近糊成一块,
    // 要么拉开到只剩细棍;而闭合的「天际线」路径会自带一条底边,实拍出来读作
    // 组织架构图/文件夹树,不像排行榜。奖杯没有这个歧义。
    leaderboard: navIco('<path d="M6.5 5.5h11v4.5a5.5 5.5 0 0 1-11 0Z"/><path d="M6.5 7.5a2.5 2.5 0 0 0 0 5"/><path d="M17.5 7.5a2.5 2.5 0 0 1 0 5"/><path d="M12 15.5v3"/><path d="M8 18.5h8"/>'),
    // 代码评审:一个带对勾的清单,读作「逐条看过」
    review: navIco('<rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M8 9h8"/><path d="M8 13h4"/><path d="M8 16.5h8"/>'),
    // 通知设置:铃铛
    notify: navIco('<path d="M12 3.5a5.5 5.5 0 0 0-5.5 5.5v3.2L5 15.5h14l-1.5-3.3V9A5.5 5.5 0 0 0 12 3.5Z"/><path d="M9.8 18a2.3 2.3 0 0 0 4.4 0"/>'),
    // 配置 Agent(Claude Code / Codex / MCP 三合一菜单)。「插头」:两根插脚 + 圆角插头体
    // + 接线,对应「把网关能力插进 Agent」。圆体用 path 弧线而非 rect+大 rx(描边下矩形
    // 圆体读作电池);插脚用两根短线。
    agent: navIco('<path d="M9 4.5v3"/><path d="M15 4.5v3"/><path d="M6.8 7.5h10.4v3a5.2 5.2 0 0 1-10.4 0Z"/><path d="M12 15.7v3.8"/>'),
    // 侧栏底部的「文档」链接:书页图标(与 dashboard 的文档同款),跳 wiki 的我的用量页
    docs: navIco('<path d="M5 4.5h9l5 5V19.5H5Z"/><path d="M14 4.5v5h5"/><path d="M8.5 13h7M8.5 16h7"/>'),
  };
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2096%2096%22%3E%3Crect%20width%3D%2296%22%20height%3D%2296%22%20rx%3D%2222%22%20fill%3D%22%232f6e50%22%2F%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22%23fbfbf8%22%20stroke-width%3D%2213%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%20transform%3D%22translate(48%2048)%20scale(0.88)%20translate(-48%20-48)%22%3E%3Cpath%20d%3D%22M37%2026.5H31.5Q20.5%2026.5%2020.5%2037.5V58.5Q20.5%2069.5%2031.5%2069.5H37%22%2F%3E%3Cpath%20d%3D%22M59%2026.5H64.5Q75.5%2026.5%2075.5%2037.5V58.5Q75.5%2069.5%2064.5%2069.5H59%22%2F%3E%3C%2Fg%3E%3Ccircle%20cx%3D%2248%22%20cy%3D%2248%22%20r%3D%226.2%22%20fill%3D%22%23fbfbf8%22%2F%3E%3C%2Fsvg%3E">
<title>我的用量 - 团队AI Coding监控</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js"><\/script>
<link rel="stylesheet" href="${assets.url("theme.css")}">
<link rel="stylesheet" href="${assets.url("my-usage.css")}"></head><body data-theme="editorial-light">
<div class="layout">
<aside class="sidebar">
<div class="sidebar-hd"><div class="sidebar-brand"><svg class="brand-logo" width="34" height="34" viewBox="0 0 96 96" aria-hidden="true"><rect width="96" height="96" rx="22" fill="#2f6e50"/><g fill="none" stroke="#fbfbf8" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" transform="translate(48 48) scale(0.9) translate(-48 -48)"><path d="M37 26.5H31.5Q20.5 26.5 20.5 37.5V58.5Q20.5 69.5 31.5 69.5H37"/><path d="M59 26.5H64.5Q75.5 26.5 75.5 37.5V58.5Q75.5 69.5 64.5 69.5H59"/></g><circle cx="48" cy="48" r="4.95" fill="#fbfbf8"/></svg><div><h1>我的用量</h1></div></div></div>
<nav class="sidebar-nav" id="myUsageNav" role="tablist" aria-label="功能菜单"><button type="button" class="nav-btn active" role="tab" id="mu-tab-overview" aria-controls="mu-panel-overview" aria-selected="true" data-section="overview">${ICO.overview}概览</button><button type="button" class="nav-btn" role="tab" id="mu-tab-points" aria-controls="mu-panel-points" aria-selected="false" tabindex="-1" data-section="points" data-points-only="1">${ICO.rates}本期点数</button><button type="button" class="nav-btn" role="tab" id="mu-tab-rates" aria-controls="mu-panel-rates" aria-selected="false" tabindex="-1" data-section="rates">${ICO.rates}<span id="ratesTabLabel">配额价目表</span></button><button type="button" class="nav-btn" role="tab" id="mu-tab-analysis" aria-controls="mu-panel-analysis" aria-selected="false" tabindex="-1" data-section="analysis">${ICO.analysis}用量分析</button><button type="button" class="nav-btn" role="tab" id="mu-tab-requests" aria-controls="mu-panel-requests" aria-selected="false" tabindex="-1" data-section="requests">${ICO.requests}请求明细</button><button type="button" class="nav-btn" role="tab" id="mu-tab-sessions" aria-controls="mu-panel-sessions" aria-selected="false" tabindex="-1" data-section="sessions">${ICO.sessions}会话使用情况</button><button type="button" class="nav-btn" role="tab" id="mu-tab-leaderboard" aria-controls="mu-panel-leaderboard" aria-selected="false" tabindex="-1" data-section="leaderboard">${ICO.leaderboard}团队排行榜</button><button type="button" class="nav-btn" role="tab" id="mu-tab-review" aria-controls="mu-panel-review" aria-selected="false" tabindex="-1" data-section="review">${ICO.review}<span style="display:inline-flex;align-items:center;gap:6px">代码评审<span id="mrPendingBadge" style="display:none;background:var(--orange);color:#fff;border-radius:8px;font-size:10px;padding:1px 6px;vertical-align:1px"></span></span></button><button type="button" class="nav-btn" role="tab" id="mu-tab-notify" aria-controls="mu-panel-notify" aria-selected="false" tabindex="-1" data-section="notify">${ICO.notify}通知设置</button><button type="button" class="nav-btn" role="tab" id="mu-tab-agent" aria-controls="mu-panel-agent" aria-selected="false" tabindex="-1" data-section="agent">${ICO.agent}配置 Agent</button></nav>
<div class="side-ft"><a class="nav-btn" href="/wiki/?scope=member#/my-usage" target="_blank" rel="noopener">${ICO.docs}文档</a></div>
</aside>
<main class="main">
<div class="toolbar"><div class="proto-seg" id="protoSeg" role="group" aria-label="协议分类"><button type="button" class="on" data-proto="">全部</button><button type="button" data-proto="anthropic">Anthropic</button><button type="button" data-proto="responses">OpenAI</button></div><select id="profileSel" title="只切换下方数据的查看范围，不改变请求实际走的方案" onchange="switchProfile(this.value)"><option value="all">全部可用方案</option></select><button type="button" id="qrBtn" class="qr-open-btn" style="display:none" onclick="openQrModal()">申请加量</button><button type="button" id="myManualRefreshBtn" class="mu-btn mu-btn-sm mu-btn-outline" title="立即刷新当前菜单的数据">刷新当前</button><div class="notice-wrap" id="noticeWrap" style="margin-left:auto"><button type="button" class="notice-bell" id="noticeBell" aria-label="消息通知" aria-haspopup="dialog" title="消息通知"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5a5.5 5.5 0 0 0-5.5 5.5v3.2L5 15.5h14l-1.5-3.3V9A5.5 5.5 0 0 0 12 3.5Z"/><path d="M9.8 18a2.3 2.3 0 0 0 4.4 0"/></svg><span class="notice-badge" id="noticeBadge" hidden></span></button><div class="notice-pop" id="noticePop" hidden><div class="notice-pop-hd">未读消息 <span id="noticePopCount"></span></div><div class="notice-pop-list" id="noticePopList"></div><div class="notice-pop-ft"><button type="button" class="notice-link" onclick="openNoticeModal()">查看全部</button></div></div></div></div>
<div class="pane active" id="mu-panel-overview" role="tabpanel" aria-labelledby="mu-tab-overview">
<div class="meta" id="meta">加载中...</div>
<div id="qNotice"></div>
<div class="checkin-bar" id="checkinBar"></div>
<div class="cards" id="cards"></div>
<div class="box" id="calendarBox" style="display:none"><h3>使用日历 <span style="font-size:11px;color:var(--dim);font-weight:400">过去一年 · 颜色代表每日输入+输出总量，悬浮查看明细</span></h3><div class="cal-summary" id="calSummary"></div><div class="cal-row"><div class="cal-daylabels"><i>一</i><i></i><i>三</i><i></i><i>五</i><i></i><i></i></div><div class="cal-main"><div class="cal-scroll"><div class="cal-inner"><div class="cal-months" id="calMonths"></div><div class="cal-grid" id="calGrid"></div></div></div></div></div><div class="cal-legend">少 <span class="cal-cell" style="background:#e9e9e3"></span><span class="cal-cell" style="background:#cfe3d7"></span><span class="cal-cell" style="background:#9dc4ab"></span><span class="cal-cell" style="background:#5f9a7a"></span><span class="cal-cell" style="background:#2f6e50"></span> 多</div></div>
<div id="pqSection" style="display:none"><h3 style="font-size:13px;font-weight:650;margin:0 0 10px">各方案配额 <span style="font-size:11px;color:var(--dim);font-weight:400" id="pqHint"></span></h3><div class="pq-grid" id="pqGrid"></div></div>
<div class="box" id="prodProfile"><h3>产出画像 <span style="font-size:11px;color:var(--dim);font-weight:400">仅自己可见 · 只统计指标,不存储代码</span></h3><div id="prodMeMetrics" class="cards" style="margin-bottom:8px"></div><div id="prodMeTrend" style="font-size:11px;color:var(--dim);margin-top:6px"></div><div id="prodMeLangs" style="font-size:11px;margin-top:4px"></div></div>
</div>
<div class="pane" id="mu-panel-points" role="tabpanel" aria-labelledby="mu-tab-points" hidden>
<div class="points-purpose" id="pointsPurpose">
  <b>点数用于按需切换模型强度，让开发更灵活。</b>
  额度按周期统一统计分配，请合理安排使用节奏，避免超限影响后续开发。
</div>
<div class="box" id="pointsCard" style="display:none">
  <h3 style="margin:0">本期点数 <span id="pointsMeta" style="font-size:11px;color:var(--dim);font-weight:400"></span></h3>
  <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:10px">
    <div style="flex:1;min-width:180px">
      <div style="height:10px;background:var(--border);border-radius:999px;overflow:hidden"><i id="pointsBar" style="display:block;height:100%;width:0;background:var(--accent);border-radius:999px;transition:width .3s"></i></div>
    </div>
    <div id="pointCheckinWrap" style="display:none;align-items:center;gap:8px;flex:0 0 auto">
      <span id="pointCheckinHint" class="note" style="margin:0;font-size:11px"></span>
      <button id="pointCheckinBtn" class="btn-checkin point-checkin-btn" type="button" onclick="doPointCheckIn()">签到</button>
    </div>
  </div>
  <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:10px">
    <div style="font-size:30px;font-weight:750;line-height:1.1;color:var(--accent)"><span id="pointsRemaining">--</span><span style="font-size:13px;font-weight:500;color:var(--dim);margin-left:4px">点剩余</span></div>
    <div id="pointsDetail" style="flex:1;min-width:180px;font-size:11px;color:var(--dim)"></div>
  </div>
  <div class="note" style="margin-top:8px;font-size:11px">1 点 = 10,000 计费计权 token；已按方案/模型倍率折算。周期结束后未用完的点数不结转。</div>
  <details class="points-formula" id="pointsFormula">
    <summary>计费公式</summary>
    <div class="pf-row"><b>1 点</b> = 10,000 计费计权 token。</div>
    <div class="pf-row"><b>新鲜输入</b> = 输入 token 去掉缓存读取；缓存写入不计入。</div>
    <div class="pf-row"><b>缓存计费</b> = 缓存读 × <span id="pfCacheRead">0.1</span> + 缓存写 × <span id="pfCacheWrite">0.01</span>。</div>
    <div class="pf-row"><b>点数计权</b> =（新鲜输入 + 缓存计费 + 输出）× 当前点数倍率。</div>
    <div class="pf-row"><b>实际扣点</b> = 点数计权 ÷ 10,000 × 平台调整系数。</div>
  </details>
</div>
<div class="box" id="prefPlanCard" style="display:none">
  <h3>请求方案 <span style="font-size:11px;color:var(--dim);font-weight:400">切换只影响新请求；未选择时按「默认自动」走方案组调度</span></h3>
  <div id="prefPlanPicker"></div>
</div>
</div>
<div class="pane" id="mu-panel-rates" role="tabpanel" aria-labelledby="mu-tab-rates" hidden>
<div class="box" id="rateCardBox" style="display:none"><h3><span id="rateCardName">配额价目表</span> <span id="rateCardHint" style="font-size:11px;color:var(--dim);font-weight:400">当前时段每个模型消耗 1 token 扣多少额度</span></h3><div id="rateCardBody"></div></div>
</div>
<div class="pane" id="mu-panel-analysis" role="tabpanel" aria-labelledby="mu-tab-analysis" hidden>
<div class="lb-ctl" id="anaRangeCtl"></div>
<div class="chart-row">
<div class="box"><h3>今日24小时趋势</h3><canvas id="hourChart"></canvas></div>
<div class="box"><h3>用量趋势 <span id="trendTitle" style="font-size:11px;color:var(--dim);font-weight:400"></span></h3><canvas id="trendChart"></canvas></div>
</div>
<div class="box" id="pointStatsBox">
  <h3>点数使用情况 <span style="font-size:11px;color:var(--dim);font-weight:400">最近 30 天 · 按实际扣点统计</span></h3>
  <div class="cards" id="pointStatsCards"></div>
</div>
<div class="box" id="planStatsBox">
  <h3>方案统计 <span style="font-size:11px;color:var(--dim);font-weight:400">按当前日期范围 · 实际 token 与点数</span></h3>
  <table id="planStatsTable"><thead><tr><th>方案</th><th class="n">请求数</th><th class="n">实际 Token</th><th class="n">点数</th></tr></thead><tbody></tbody></table>
  <div class="note" id="planStatsNote" style="font-size:11px;color:var(--dim);margin-top:8px"></div>
</div>
<div class="box"><h3>模型请求 <span id="modelTitle" style="font-size:11px;color:var(--dim);font-weight:400"></span></h3><table id="modelTable"><thead><tr><th>方案</th><th>模型</th><th class="n">请求数</th><th class="n">实际 Token</th><th class="n">缓存读</th><th class="n">缓存写</th><th class="n">倍率</th><th class="n">计入配额</th></tr></thead><tbody></tbody></table><div class="note" id="modelTableNote" style="font-size:11px;color:var(--dim);margin-top:8px"></div></div>
<div class="box" id="clientBox" style="display:none"><h3>客户端用量 <span style="font-size:11px;color:var(--dim);font-weight:400">识别到的调用方 · 依据请求头判定，可被伪造，仅供参考</span></h3><table id="clientTable"><thead><tr><th>客户端</th><th class="n">请求数</th><th class="n">实际 Token</th><th class="n">占比</th></tr></thead><tbody></tbody></table><div class="note" id="clientTableNote" style="font-size:11px;color:var(--dim);margin-top:8px"></div></div>
<div class="box" id="projDist" style="display:none"><h3>项目分布 <span style="font-size:11px;color:var(--dim);font-weight:400">只显示你参与过的项目 · token 与缓存率按会话归属</span> <span id="projScope" style="font-size:11px;color:var(--dim);font-weight:400"></span></h3><table id="projDistTable"><thead><tr><th>项目</th><th class="n">文件</th><th class="n">净产出</th><th class="n">Token</th><th class="n">缓存率</th></tr></thead><tbody></tbody></table><div class="note" id="projDistNote" style="font-size:11px;color:var(--dim);margin-top:8px"></div></div>
</div>
<div class="pane" id="mu-panel-requests" role="tabpanel" aria-labelledby="mu-tab-requests" hidden>
<div class="box">
<h3>请求点数明细 <span style="font-size:11px;color:var(--dim);font-weight:400">每次 API 请求一条凭证 · 不记录对话正文 · 保留 90 天</span></h3>
<div class="lb-ctl" id="prRangeCtl" style="gap:8px;flex-wrap:wrap">
<label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dim)">从 <input type="date" id="prStart" style="width:auto"></label>
<label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dim)">到 <input type="date" id="prEnd" style="width:auto"></label>
<button type="button" class="mu-btn mu-btn-sm mu-btn-outline" id="prReload">查询</button>
<span class="note" id="prRangeNote" style="font-size:11px;color:var(--dim)"></span>
</div>
<div class="cards" id="prSummary" style="margin-bottom:8px"></div>
<div style="overflow-x:auto"><table id="prTable"><thead><tr><th>时间</th><th>类型</th><th>客户端</th><th>方案</th><th>模型</th><th class="n">输入</th><th class="n">输出</th><th class="n">缓存读写</th><th class="n">点数倍率</th><th class="n">扣点</th></tr></thead><tbody id="prTableBody"></tbody></table></div>
<div class="note" id="prNote" style="font-size:11px;color:var(--dim);margin-top:8px"></div>
<div id="prPager" style="display:flex;align-items:center;gap:10px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap">
<button type="button" class="mu-btn mu-btn-sm mu-btn-outline" id="prPrev" disabled>上一页</button>
<span id="prPageInfo" style="font-size:12px;color:var(--dim)">第 1 / 1 页</span>
<button type="button" class="mu-btn mu-btn-sm mu-btn-outline" id="prNext" disabled>下一页</button>
</div>
</div>
</div>
<div class="pane" id="mu-panel-sessions" role="tabpanel" aria-labelledby="mu-tab-sessions" hidden>
<div class="box" id="sessBox"><h3>会话使用情况 <span style="font-size:11px;color:var(--dim);font-weight:400">会话是使用习惯的最小单位 · 长会话连续用更省缓存</span></h3><div class="lb-ctl" id="sessRangeCtl"></div><div class="cards" id="sessSummary" style="margin-bottom:8px"></div><div id="sessBoard"></div><div class="note" id="sessNote" style="font-size:11px;color:var(--dim);margin-top:8px"></div></div>
</div>
<div class="pane" id="mu-panel-leaderboard" role="tabpanel" aria-labelledby="mu-tab-leaderboard" hidden>
<div class="box"><h3>团队排行榜 <span class="lb-sub" id="lbSub"></span></h3><div class="lb-ctl"><div class="pill-seg" id="lbDim" role="tablist" aria-label="排序维度"></div><div class="pill-seg" id="lbWin" role="tablist" aria-label="时间窗"></div></div><div class="lb-note" id="lbNote"></div><div id="lbBoard"></div></div>
</div>
<div class="pane" id="mu-panel-agent" role="tabpanel" aria-labelledby="mu-tab-agent" hidden>
<div class="pill-seg" id="agentTabs" role="tablist" aria-label="配置 Agent 分类" style="margin-bottom:12px"><button type="button" class="on" data-agent-tab="claude">Claude Code</button><button type="button" data-agent-tab="codex">Codex</button><button type="button" data-agent-tab="mcp">MCP</button></div>
<div data-agent-body="claude">
${claudeSetupBodyHtml((claude && claude.hints) || null, clBanner)}
</div>
<div data-agent-body="codex" hidden>
${codexSetupBodyHtml(cxCat, cxBanner)}
</div>
<div data-agent-body="mcp" hidden>
${mcpSetupBodyHtml(virtualKey)}
</div>
</div>
<div class="pane" id="mu-panel-review" role="tabpanel" aria-labelledby="mu-tab-review" hidden>
<div class="box"><h3>代码评审 <span style="font-size:11px;color:var(--dim);font-weight:400">你是成员的仓库的评审结果 · 只看得到自己负责的仓库</span></h3>
<div id="mrNote" class="note" style="font-size:11px"></div>
<div id="mrRepos"></div>
<div class="dlg-tools" style="border:1px solid var(--border);border-radius:6px;margin:14px 0 10px">
  <input type="search" class="dlg-search" id="mrRunSearch" placeholder="搜索仓库名或结论…" aria-label="搜索评审记录">
  <span class="dlg-count" id="mrRunCount"></span>
</div>
<div id="mrRuns"></div>
</div>
</div>
${reviewDetailDialog("mrDetailDlg", `<button type="button" class="pager-btn is-primary" id="mrDetailResolve" style="display:none">标记已解决</button>`)}
<div class="pane" id="mu-panel-notify" role="tabpanel" aria-labelledby="mu-tab-notify" hidden>
<div class="box"><h3>通知设置 <span style="font-size:11px;color:var(--dim);font-weight:400">你负责的仓库评出问题时,按下面的渠道提醒你</span></h3>
<div class="mn-note" id="mnNote">渠道信息明文回显,方便核对;清空某一项保存即清除该渠道。</div>
<label class="mn-check"><input type="checkbox" id="mnEnabled"><span>启用我的评审通知</span></label>
<div class="mn-grid">
  <div class="mn-field"><label>飞书机器人 Webhook</label><input type="text" id="mnFeishu" placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."></div>
  <div class="mn-field"><label>钉钉机器人 Webhook</label><input type="text" id="mnDingtalk" placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."></div>
  <div class="mn-field"><label>企业微信机器人 Webhook</label><input type="text" id="mnWecom" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."></div>
  <div class="mn-field"><label>Server酱 SendKey</label><input type="text" id="mnServerchan" placeholder="SCT..."></div>
  <div class="mn-field"><label>Bark Device Key</label><input type="text" id="mnBarkKey" placeholder="iOS 装 Bark 后复制的 Key"></div>
  <div class="mn-field"><label>收件邮箱 <span class="lbl-hint">(需管理员配好 SMTP)</span></label><input type="text" id="mnEmail" placeholder="you@corp.com"></div>
</div>
<div class="mn-actions">
  <button type="button" class="mu-btn mu-btn-outline" onclick="testMyNotify()">发送测试</button>
  <button type="button" class="mu-btn mu-btn-primary" onclick="saveMyNotify()">保存</button>
</div>
<div class="mn-status" id="mnStatus" role="status"></div>
</div>
</div>
</main>
</div>
<div class="cal-tip" id="calTip"></div>
<div class="modal-overlay" id="noticeModal" onclick="if(event.target===this)closeNoticeModal()"><div class="qr-modal" role="dialog" aria-modal="true" aria-label="消息通知" style="max-width:620px"><div class="qr-mhd"><b>消息通知</b><button type="button" class="qr-close" onclick="closeNoticeModal()" aria-label="关闭">✕</button></div><div class="qr-mbody"><div class="notice-tools"><span class="notice-sub" id="noticeSub"></span><button type="button" class="mu-btn mu-btn-outline" id="noticeReadAll" onclick="markAllNoticesRead()" style="display:none">全部已读</button></div><div id="noticeList"></div></div></div></div>
<div class="announce-mask" id="announceMask"><div class="announce-card" role="dialog" aria-modal="true" aria-labelledby="announceTitle"><div class="announce-hd"><span class="announce-kind"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>系统公告</span><span class="announce-idx" id="announceIdx"></span></div><h2 class="announce-title" id="announceTitle"></h2><div class="announce-meta" id="announceMeta"></div><div class="announce-body md-preview" id="announceBody"></div><div class="announce-ft"><div class="announce-actions"><button type="button" class="mu-btn mu-btn-outline" onclick="closeAnnounce(false)">暂时关闭</button><button type="button" class="mu-btn mu-btn-primary" onclick="closeAnnounce(true)">我已阅读，不再弹出</button></div></div></div></div>
<div class="modal-overlay" id="qrModal" onclick="if(event.target===this)closeQrModal()"><div class="qr-modal" role="dialog" aria-label="申请加量"><div class="qr-mhd"><b>申请加量</b><button type="button" class="qr-close" onclick="closeQrModal()" aria-label="关闭">✕</button></div><div class="qr-mbody"><div class="qr-info" id="qrQuotaInfo"></div><div id="qrHistory"></div><div class="qr-form"><label>申请额度池 <i>*</i></label><select id="qrPool"></select><label>申请理由 <i>*</i></label><textarea id="qrReason" maxlength="200" rows="3" placeholder="说明一下用途和期望，管理员处理时会看到"></textarea></div><div class="qr-actions"><button type="button" class="btn-checkin" id="qrSubmit" onclick="submitQuotaRequest()">提交申请</button></div></div></div></div>
${(review && review.needEmail) ? `<div class="modal-overlay open" id="emailGate" style="z-index:70"><div class="qr-modal" role="dialog" aria-modal="true" aria-labelledby="emailGateTitle" style="max-width:430px"><div class="qr-mhd"><b id="emailGateTitle">请填写你的邮箱</b></div><div class="qr-mbody"><div class="qr-info" style="margin-bottom:0">代码评审的结果会按 <b>git 提交邮箱</b> 只通知到本人 —— 系统还不知道你的邮箱。填一次即可，之后不再询问（随时可在「通知设置」里修改）。</div><div class="qr-form"><label>邮箱 <i>*</i></label><input type="email" id="gateEmail" placeholder="you@corp.com" autocomplete="email" maxlength="200"><div id="gateErr" role="alert" style="color:var(--red);font-size:11px;min-height:16px;margin:4px 0 0"></div></div><div class="qr-actions"><button type="button" class="btn-checkin" id="gateSubmit">保存</button></div></div></div></div>` : ""}
<div id="mascotDock"></div>
<script src="${assets.url("ui.js")}"><\/script>
<script src="${assets.url("md.js")}"><\/script>
<script>
const VK='${escJs(virtualKey)}';
// 评审邮箱门:服务端判定(codeReview 启用且 member_notify 还没填邮箱)时随页面注入,
// 页面里那个不可关闭的弹窗已由服务端直接渲染成打开状态,JS 只负责提交逻辑。
const REVIEW_EMAIL_GATE=${JSON.stringify(!!(review && review.needEmail))};
</script>
<script src="${assets.url("my-usage.js")}"><\/script>
<script src="${assets.url("mascot.js")}"><\/script>
<script>
// 两个接入指南分区的数据注入(setup-guide.js 依赖 SETUP_GUIDES 这个全局,必须**先注入后加载**)。
// 只放「不随 host 变化」的东西:地址相关的全部由客户端按 host 输入框现算。
// 用 var 而非 const —— 同一页被引用两次时 const 会抛重声明错。
// < 转义成 \\u003c:别名是管理员可控字符串,含 <\\/script> 时会截断脚本块。
// (斜杠必须转义:HTML 解析器不认 JS 注释,正文里出现未转义的结束标签会在那里把整块切掉。)
var SETUP_GUIDES=${JSON.stringify([
    { guide: "claude", key: virtualKey || "", install: "/api/claude-setup/", win: "/api/claude-setup-win/", basePath: (claude && claude.hints && claude.hints.basePath) || "", modelLine: (claude && claude.hints && (claude.hints.aliases || []).join(" / ")) || "", ccName: "CC Team" },
    { guide: "codex", key: virtualKey || "", install: "/api/codex-setup/", win: "/api/codex-setup-win/", defaultModel: cxCat.defaultModel, catalog: cxCat.json, ccName: "CC Team" },
    { guide: "mcp", key: virtualKey || "", ccName: "CC Team" },
  ]).replace(/</g, "\\u003c")};
</script>
<script src="${assets.url("setup-guide.js")}"><\/script>
</body></html>`;
}
