// lib/upstream-quota.mjs —— 上游额度/余额查询（平台适配器框架 + 官方 API-key 适配器）。
//
// 背景：本地配额（quota.mjs）数的是**经过本代理的用量**；但套餐里还剩多少、账户里还
// 有多少钱，只有上游自己知道。本模块负责用**用户已有的凭据**去问上游：
//   · 推理 API Key（Bearer / 裸 key）—— DeepSeek、阶跃星辰、Kimi、OpenRouter、硅基流动、
//     智谱（未文档化接口）、MiniMax 等
//   · 云账号 AK/SK 签名 —— 火山方舟、阿里云、腾讯云（见 upstream-quota-cloud.mjs）
//   · 中转网关（Sub2API / NewAPI）—— **同一种类型可以配多个站点**（config.upstreamQuota.sites[]，
//     每个站点一条独立记录、一张独立卡片），因为一个人常同时用好几家中转
//   · manualOnly —— 官方只给控制台的平台，这里只提供跳转入口 + 说明（腾讯 TokenHub、百炼套餐）
//
// 设计约束（与仓库其余部分一致）：
//   1. 零外部依赖：只用 node 内建 + 全局 fetch（Node 18+）。
//   2. 纯解析器与网络分离：parseXxx(json) 全部导出，测试不必起网络。
//   3. 失败必须「局部化」：一个平台报错绝不影响其它平台，快照里逐项带 error。
//   4. 不把密钥写进日志，快照里只出现掩码。
//   5. 缓存 + 去重：同一平台并发刷新只发一次请求（inflight 复用），TTL 内直接读缓存。
//
// 时间口径：所有 resetAt 都是 **epoch 毫秒**，展示层统一按北京时间（UTC+8）格式化。

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLOUD_PROVIDER_DEFS } from "./upstream-quota-cloud.mjs";

// ─── 通用小工具 ──────────────────────────────────────────────────────────────

// 上游返回的数字可能是字符串（"110.00"）或数字，统一转成 Number；非法值给 null。
export function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

// 百分比：优先用上游给的 percentage/percent；没有就用 used/total 算。
export function pctOf(used, total, given) {
  const g = num(given);
  if (g !== null) return g > 1.0001 ? Math.min(g, 100) : Math.round(g * 10000) / 100;
  const u = num(used), t = num(total);
  if (u === null || t === null || t <= 0) return null;
  return Math.round((u / t) * 10000) / 100;
}

export function maskKey(k) {
  const s = String(k || "");
  if (!s) return "";
  if (s.length <= 8) return s.slice(0, 2) + "***";
  return s.slice(0, 4) + "***" + s.slice(-4);
}

// 秒 / 毫秒混用的重置时间统一成毫秒 epoch。上游常见三种：epoch 秒、epoch 毫秒、ISO 串。
export function toEpochMs(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "string" && /[T:-]/.test(v) && !/^\d+$/.test(v)) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  const n = num(v);
  if (n === null || n <= 0) return null;
  return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
}

// 相对秒数（「还有 3600 秒重置」这类字段）→ epoch 毫秒。
function relToMs(v, now) {
  const n = num(v);
  return n === null || n <= 0 ? null : now + n * 1000;
}

// ─── 凭据解析 ────────────────────────────────────────────────────────────────
//
// keySource 三态：
//   "auto"    从「方案」里自动找：按 provider.matchHosts 匹配方案的 upstream 主机名，
//             再取该方案里任一**已配置真实 Key** 的成员 —— 用户接好的 plan 零配置可用。
//   "profile" 指定 方案 + 成员（管理员显式选择，用于一个平台接了多套 plan 的场景）。
//   "inline"  手动填写（云账号 AK/SK、没有经过本代理的账号都走这里）。
export function resolveApiKey(cfg, profiles, users) {
  const c = cfg || {};
  if (c.keySource === "profile") {
    const p = (profiles || []).find((x) => x.suffix === c.profileSuffix);
    if (!p) return { key: "", source: "", error: `方案「${c.profileSuffix || ""}」不存在` };
    const entry = (p.users || {})[c.memberKey];
    const key = typeof entry === "string" ? entry : (entry && entry.key) || "";
    if (!key) return { key: "", source: "", error: `方案「${p.name}」的成员 ${c.memberKey || "（未选）"} 没有配置 Key` };
    const uname = (users && users[c.memberKey] && users[c.memberKey].username) || c.memberKey;
    return { key, source: `${p.name} / ${uname}`, profileSuffix: p.suffix, memberKey: c.memberKey };
  }
  if (c.keySource === "auto") {
    const hosts = (cfg && cfg.matchHosts) || [];
    for (const host of hosts) {
      for (const p of profiles || []) {
        let h = "";
        try { h = new URL(p.upstream || "").host; } catch { h = ""; }
        if (!h || (h !== host && !h.endsWith("." + host))) continue;
        for (const [memberKey, entry] of Object.entries(p.users || {})) {
          const key = typeof entry === "string" ? entry : (entry && entry.key) || "";
          if (!key || (entry && entry.disabled)) continue;
          const uname = (users && users[memberKey] && users[memberKey].username) || memberKey;
          return { key, source: `${p.name} / ${uname}`, profileSuffix: p.suffix, memberKey, auto: true };
        }
      }
    }
    return { key: "", source: "", error: "没有找到可用的方案密钥（可在下方改为手动填写）" };
  }
  const inline = String(c.apiKey || "").trim();
  if (inline) return { key: inline, source: "手动填写" };
  return { key: "", source: "", error: "未配置凭据" };
}

// 「选方案」带出站点地址：本地已经接好的方案（profile）里配的 upstream 就是那个中转站
// 或平台的地址 —— 但它是**协议端点**（https://站/v1、https://站/anthropic、
// https://站/apps/anthropic…），而余额/用量接口的路径由各平台自己拼。这里只把常见的
// 协议尾段剥掉，**保留域名后面的子路径**（站点可能挂在 https://gw.example/newapi 下）。
export function siteBaseFromUpstream(upstream) {
  const raw = String(upstream || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    let path = u.pathname.replace(/\/+$/, "");
    const tails = [
      /\/apps\/anthropic$/i, /\/api\/coding(\/v\d+)?$/i, /\/anthropic$/i, /\/responses$/i,
      /\/chat\/completions$/i, /\/messages$/i, /\/step_plan$/i, /\/v\d+$/i, /\/api$/i,
    ];
    for (let i = 0; i < tails.length; i++) {
      const re = tails.find((r) => r.test(path));
      if (!re) break;
      path = path.replace(re, "");
    }
    return (u.origin + path).replace(/\/+$/, "");
  } catch {
    return "";
  }
}

// 本机登录凭据兜底：OpenCode CLI 的登录态存在 auth.json 里（provider 段带 key），
// 用户既然已经在用 opencode，就不必再手动抄一遍 Go 套餐 Key。只读、只取 key。
export function readLocalKey(spec) {
  const s = spec || {};
  const providerId = String(s.provider || "").trim();
  if (!providerId) return "";
  const envContent = process.env.OPENCODE_AUTH_CONTENT;
  if (envContent) {
    try {
      const e = JSON.parse(envContent)[providerId];
      if (e && e.key) return String(e.key);
    } catch { /* 内容坏了就当没有 */ }
  }
  const base = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  const file = s.file ? join(base, s.file) : join(base, "opencode", "auth.json");
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    const e = data && data[providerId];
    return e && e.key ? String(e.key) : "";
  } catch {
    return "";
  }
}

// ─── HTTP ───────────────────────────────────────────────────────────────────

// 返回 { status, ok, json, text }；非 2xx 不抛（适配器要读错误报文里的平台错误码）。
export async function httpJson(url, { method = "GET", headers = {}, body, timeoutMs = 10000, fetchImpl = fetch } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), Math.max(1000, timeoutMs));
  try {
    const res = await fetchImpl(url, { method, headers, body, signal: ac.signal, redirect: "follow" });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, ok: res.ok, json, text, headers: res.headers };
  } finally {
    clearTimeout(timer);
  }
}

// 上游把错误塞在 200 的 body 里（智谱、硅基流动都这么干），所以适配器要自己看业务码。
function apiError(r, extra = "") {
  const snippet = (r.text || "").slice(0, 200).replace(/\s+/g, " ");
  return new Error(`HTTP ${r.status}${extra ? " " + extra : ""}: ${snippet || "(空响应)"}`);
}

// ─── 平台定义（API Key 类） ───────────────────────────────────────────────────

// 每个适配器的形状：
//   { id, name, group, kind, credential:"apiKey"|"accessKey"|"none", matchHosts:[], fields:[],
//     consoleUrl, docsUrl, note, experimental?, manualOnly?, run(ctx) -> { items:[...] } }
// credential:"none" 的适配器（凭据全在 extraFields 里，如阶跃星辰 Step Plan 的控制台令牌）
// 可以再给一个 precheck(pc, creds) —— 返回非空字符串即视为「未配置」，卡片显示灰标 + 这句话，
// 而不是把「还没填令牌」报成红色的「查询失败」。precheck 的第二个参数是解析后的
// { accessKeyId, accessKeySecret }（accessKey 型平台：自己填的或复用同厂商的），
// 用来判断「没有控制台令牌、但有 AK/SK 可以自动换取」这种也算配置好了。
// credential:"accessKey" 的适配器可以再给一个 akOptional:true —— 没有 AK/SK 时不判「未配置」，
// 让适配器自己跑（阿里云百炼两张卡：个人版只认控制台令牌，AK/SK 只是自动换取令牌的备用路径）。
// run() 的返回值可以带 credSource（这一跳实际用了哪份凭据，如「控制台令牌」）——卡片上的
// 「凭据：…」优先用它，比「AK/SK 是从哪张卡复用的」更贴近事实。
// item 形状：{ id, label, kind:"balance"|"quota", used, total, remaining, unit, percent, resetAt, note }
// 接入点覆盖：设置页每张平台卡片都有「接入点覆盖（留空=官方默认）」输入框，
// 所以每个 def 都必须真的读它 —— 否则管理员填了没反应（只有 glm/minimax/custom 用过它）。
function baseOf(cfg, fallback) {
  const b = cfg && typeof cfg.baseUrl === "string" ? cfg.baseUrl.trim() : "";
  return (b || fallback).replace(/\/+$/, "");
}

export const LOCAL_PROVIDER_DEFS = [
  // ── DeepSeek：官方文档化的余额接口 ─────────────────────────────────────────
  {
    id: "deepseek",
    name: "DeepSeek",
    group: "官方余额",
    credential: "apiKey",
    matchHosts: ["api.deepseek.com"],
    consoleUrl: "https://platform.deepseek.com/usage",
    docsUrl: "https://api-docs.deepseek.com/zh-cn/api/get-user-balance/",
    note: "官方接口 GET /user/balance：总余额 = 赠金 + 充值。Anthropic 兼容端点用的是同一把平台 Key。",
    async run({ cred, cfg, timeoutMs, fetchImpl }) {
      const r = await httpJson(`${baseOf(cfg, "https://api.deepseek.com")}/user/balance`, {
        headers: { Authorization: `Bearer ${cred.key}` }, timeoutMs, fetchImpl,
      });
      if (!r.ok) throw apiError(r);
      return { items: parseDeepSeekBalance(r.json) };
    },
  },

  // ── 阶跃星辰：官方文档化的账户接口（Step Plan 的 Credit 也在这个账户下） ──
  {
    id: "stepfun",
    name: "阶跃星辰 StepFun",
    group: "官方余额",
    credential: "apiKey",
    matchHosts: ["api.stepfun.com"],
    consoleUrl: "https://platform.stepfun.com/step-plan",
    docsUrl: "https://platform.stepfun.com/docs/zh/api-reference/accounts/get",
    note: "官方接口 GET /v1/accounts：prepaid 预付费账户的可用余额。Step Plan 套餐额度官方只在控制台展示。",
    async run({ cred, cfg, timeoutMs, fetchImpl }) {
      const r = await httpJson(`${baseOf(cfg, "https://api.stepfun.com")}/v1/accounts`, {
        headers: { Authorization: `Bearer ${cred.key}` }, timeoutMs, fetchImpl,
      });
      if (!r.ok) throw apiError(r);
      return { items: parseStepFunAccount(r.json) };
    },
  },

  // ── 月之暗面 Kimi ──────────────────────────────────────────────────────────
  {
    id: "moonshot",
    name: "月之暗面 Kimi",
    group: "官方余额",
    credential: "apiKey",
    matchHosts: ["api.moonshot.cn", "api.moonshot.ai"],
    consoleUrl: "https://platform.moonshot.cn/console/info",
    docsUrl: "https://platform.moonshot.cn/docs/api/balance",
    note: "官方接口 GET /v1/users/me/balance：可用余额 / 代金券余额 / 现金余额。Kimi Code 订阅额度官方无接口。",
    async run({ cred, cfg, timeoutMs, fetchImpl }) {
      const r = await httpJson(`${baseOf(cfg, "https://api.moonshot.cn")}/v1/users/me/balance`, {
        headers: { Authorization: `Bearer ${cred.key}` }, timeoutMs, fetchImpl,
      });
      if (!r.ok) throw apiError(r);
      return { items: parseMoonshotBalance(r.json) };
    },
  },

  // ── OpenRouter：官方 credits 接口 ─────────────────────────────────────────
  {
    id: "openrouter",
    name: "OpenRouter",
    group: "官方余额",
    credential: "apiKey",
    matchHosts: ["openrouter.ai"],
    consoleUrl: "https://openrouter.ai/settings/credits",
    docsUrl: "https://openrouter.ai/docs/api-reference/limits",
    note: "官方接口 GET /api/v1/credits：总额度与累计消耗，差额即剩余额度（USD）。",
    async run({ cred, cfg, timeoutMs, fetchImpl }) {
      const r = await httpJson(`${baseOf(cfg, "https://openrouter.ai")}/api/v1/credits`, {
        headers: { Authorization: `Bearer ${cred.key}` }, timeoutMs, fetchImpl,
      });
      if (!r.ok) throw apiError(r);
      return { items: parseOpenRouterCredits(r.json) };
    },
  },

  // 硅基流动已挪到下面「仅控制台」组：官方 /v1/user/info 于 2026 年初下线（实测 410）。

  // ── 智谱 GLM（含 GLM Coding Plan）：接口未官方文档化，靠社区逆向 ──────────
  {
    id: "glm",
    name: "智谱 GLM / GLM Coding Plan",
    group: "套餐额度",
    credential: "apiKey",
    matchHosts: ["open.bigmodel.cn", "api.z.ai"],
    consoleUrl: "https://www.bigmodel.cn/coding-plan/personal/usage",
    docsUrl: "https://github.com/focksor/pi-glm-quota",
    experimental: true,
    note: "套餐窗口(5 小时/周)与账户余额走控制台私有接口，官方未文档化：国内站 Authorization 用「裸 Key」（不加 Bearer），"
      + "国际站 api.z.ai 用 Bearer。接口结构可能随时变化，失败时请以控制台为准。",
    extraFields: [
      { key: "org", label: "组织 ID（可选）", placeholder: "bigmodel-organization 头，可留空" },
      { key: "project", label: "项目 ID（可选）", placeholder: "bigmodel-project 头，可留空" },
    ],
    async run({ cred, cfg, timeoutMs, fetchImpl }) {
      // 国内站裸 Key、国际站 Bearer；baseUrl 留空时按国内站走，接 z.ai 的用户在设置里填基础地址。
      const base = String((cfg && cfg.baseUrl) || "https://open.bigmodel.cn").replace(/\/+$/, "");
      const isIntl = /api\.z\.ai/.test(base);
      const headers = { Authorization: isIntl ? `Bearer ${cred.key}` : cred.key, "Content-Type": "application/json" };
      const extra = (cfg && cfg.extra) || {};
      if (extra.org) headers["bigmodel-organization"] = String(extra.org);
      if (extra.project) headers["bigmodel-project"] = String(extra.project);
      const items = [];
      // 套餐窗口：官方未文档化的控制台接口。⚠️ 这里的 type 参数很坑 —— 个人版套餐用
      // 「不带 type」的默认查询才有数据，传 ?type=2（团队版）会返回 data:{}（0 个窗口、
      // HTTP 200、无任何错误），于是卡片上只剩账户余额、看不到 5 小时/周窗口。
      // 实测：个人 Key 默认查询可用；为兼容团队版，按「默认 → type=1 → type=2」依次试，
      // 取第一个真的返回窗口的响应（个人账号正常只发 1 个请求）。
      let windows = [];
      let quotaErr = null;
      for (const qs of ["", "?type=1", "?type=2"]) {
        const q = await httpJson(`${base}/api/monitor/usage/quota/limit${qs}`, { headers, timeoutMs, fetchImpl });
        if (!q.ok) { quotaErr = `套餐窗口接口 HTTP ${q.status}`; continue; }
        windows = parseGlmQuotaLimit(q.json);
        if (windows.length) { quotaErr = null; break; }
        quotaErr = "套餐窗口接口返回 0 个窗口（该 Key 可能没订阅 Coding Plan，或需要填组织 / 项目 ID）";
      }
      items.push(...windows);
      let accErr = null;
      const acc = await httpJson(`${base}/api/biz/account/query-customer-account-report`, { headers, timeoutMs, fetchImpl });
      if (acc.ok) items.push(...parseGlmAccountReport(acc.json));
      else accErr = `账户余额接口 HTTP ${acc.status}`;
      const warnings = [quotaErr, accErr].filter(Boolean);
      if (!items.length) throw new Error("智谱额度接口不可用（" + (warnings.join("；") || "没有任何返回") + "）—— 控制台私有接口可能已变更");
      return { items, warnings };
    },
  },

  // ── MiniMax Token Plan：接口未文档化 ──────────────────────────────────────
  {
    id: "minimax",
    name: "MiniMax",
    group: "套餐额度",
    credential: "apiKey",
    matchHosts: ["api.minimaxi.com", "api.minimax.chat"],
    consoleUrl: "https://platform.minimaxi.com/user-center/basic-information",
    experimental: true,
    note: "Token Plan 用量走控制台私有接口（社区逆向），字段结构随版本变动；失败时以控制台为准。",
    async run({ cred, cfg, timeoutMs, fetchImpl }) {
      const base = (cfg && cfg.baseUrl) || "https://api.minimaxi.com";
      const r = await httpJson(`${base}/v1/query/token_plan`, {
        headers: { Authorization: `Bearer ${cred.key}`, "Content-Type": "application/json" }, timeoutMs, fetchImpl,
      });
      if (!r.ok) throw apiError(r);
      return { items: parseMiniMaxTokenPlan(r.json) };
    },
  },

  // ── Claude Code 订阅窗口（OAuth token）：接口未文档化 ─────────────────────
  {
    id: "claude-sub",
    name: "Claude 订阅窗口（Claude Code）",
    group: "套餐额度",
    credential: "apiKey",
    matchHosts: ["api.anthropic.com"],
    defaultEnabled: false,   // 需要 OAuth token，普通 API Key 会 401 —— 默认不开，免得面板一片红
    consoleUrl: "https://claude.ai/settings/usage",
    experimental: true,
    note: "读取 Claude 订阅的 5 小时 / 7 天窗口用量。需要 OAuth access token（claude setup-token 或本机凭据文件里的 token），"
      + "不是 sk-ant- 开头的普通 API Key；接口未文档化。",
    extraFields: [{ key: "oauth", label: "OAuth Token（sk-ant-oat…）", type: "password", placeholder: "留空则用 apiKey 栏的值" }],
    async run({ cred, cfg, timeoutMs, fetchImpl }) {
      const token = ((cfg && cfg.extra && cfg.extra.oauth) || cred.key || "").trim();
      const r = await httpJson(`${baseOf(cfg, "https://api.anthropic.com")}/api/oauth/usage`, {
        headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" }, timeoutMs, fetchImpl,
      });
      if (!r.ok) throw apiError(r);
      return { items: parseClaudeOauthUsage(r.json) };
    },
  },

  // ── OpenCode Go / Go Plus：官方 usage 接口（2026-08-11 起可用） ───────────
  {
    id: "opencode-go",
    name: "OpenCode Go",
    group: "套餐额度",
    credential: "apiKey",
    matchHosts: ["opencode.ai", "api.opencode.ai"],
    // 留空凭据时读本机 opencode 登录态（auth.json 里的 opencode-go key）——用 CLI 的人零配置。
    localKey: { provider: "opencode-go", label: "本机 opencode 登录凭据" },
    consoleUrl: "https://opencode.ai/console/go",
    docsUrl: "https://opencode.ai/docs/go/#usage-limits",
    note: "官方接口 GET /zen/go/v1/usage（Bearer 用 Go 套餐的 API Key）：rolling 5 小时 / weekly 每周 /"
      + " monthly 每月三个独立窗口的已用百分比、上限状态与重置时间。留空凭据时自动读本机"
      + " ~/.local/share/opencode/auth.json 里的 opencode-go key。",
    async run({ cred, cfg, timeoutMs, fetchImpl, now }) {
      const r = await httpJson(`${baseOf(cfg, "https://opencode.ai")}/zen/go/v1/usage`, {
        headers: { Authorization: `Bearer ${cred.key}`, Accept: "application/json" }, timeoutMs, fetchImpl,
      });
      if (!r.ok) throw apiError(r);
      return { items: parseOpenCodeGoUsage(r.json, now) };
    },
  },

  // ── OpenAI 组织用量（Admin Key） ─────────────────────────────────────────
  {
    id: "openai-admin",
    name: "OpenAI（组织用量）",
    group: "官方余额",
    credential: "apiKey",
    matchHosts: ["api.openai.com"],
    defaultEnabled: false,   // 需要 Admin Key，普通 Key 读不到组织用量
    consoleUrl: "https://platform.openai.com/usage",
    docsUrl: "https://platform.openai.com/docs/api-reference/usage",
    experimental: true,
    note: "需要「Admin Key」（sk-admin-…），返回的是组织维度的用量/成本，不是「剩余额度」（OpenAI 无余额接口）。",
    async run({ cred, cfg, timeoutMs, fetchImpl }) {
      const start = Math.floor((Date.now() - 30 * 24 * 3600e3) / 1000);
      const r = await httpJson(`${baseOf(cfg, "https://api.openai.com")}/v1/organizations/costs?start_time=${start}&limit=31`, {
        headers: { Authorization: `Bearer ${cred.key}` }, timeoutMs, fetchImpl,
      });
      if (!r.ok) throw apiError(r);
      return { items: parseOpenAiCosts(r.json) };
    },
  },

  // ── Sub2API 中转网关（开源）：站点自带的 /v1/usage ─────────────────────────
  {
    id: "sub2api",
    name: "Sub2API 中转站",
    group: "中转站",
    credential: "apiKey",
    matchHosts: [],
    multiInstance: true,        // 可以加多个站点：每站点一条 config.upstreamQuota.sites 记录
    siteFromProfile: true,      // 「方案」选中转站方案 → 地址取它的 upstream，钥匙取该成员 Key
    profileOnly: true,          // 只能从方案里取地址与 Key：一个方案 = 一个站点，卡片名就是方案名
    defaultKeySource: "profile",
    consoleUrl: "",
    docsUrl: "https://github.com/zhuifengshaonian6/api-balance-checker-extension",
    note: "开源中转网关 Sub2API：GET {站点}/v1/usage，Bearer 用站点发的 API Key（就是方案成员密钥），"
      + "不需要面板登录态。unrestricted 模式给钱包/订阅剩余额度；quota_limited 模式按 5 小时 / 1 天 / 7 天窗口给限额。",
    async run({ cred, cfg, timeoutMs, fetchImpl, now }) {
      const base = baseOf(cfg, "");
      if (!base) throw new Error("先在「方案」里选中转站方案，或在「接入点覆盖」里填站点地址");
      const r = await httpJson(`${base}/v1/usage`, {
        headers: { Authorization: `Bearer ${cred.key}`, Accept: "application/json" }, timeoutMs, fetchImpl,
      });
      if (!r.ok) throw apiError(r);
      return { items: parseSub2ApiUsage(r.json, now) };
    },
  },

  // ── NewAPI 中转网关（开源，one-api 衍生）：管理面 /api/user/self ───────────
  {
    id: "newapi",
    name: "NewAPI 中转站",
    group: "中转站",
    credential: "apiKey",
    matchHosts: [],
    multiInstance: true,        // 可以加多个站点
    siteFromProfile: true,      // 「方案」只用来带出站点地址，凭据仍要单独填系统访问令牌
    tokenCredential: true,
    defaultKeySource: "inline",
    consoleUrl: "",
    docsUrl: "https://apifox.newapi.ai/",
    note: "开源中转网关 NewAPI：GET {站点}/api/user/self 读 quota / used_quota，单位由 /api/status 的"
      + " quota_per_unit 决定（默认 500000 = 1 美元）。凭据是控制台「个人设置 → 生成系统访问令牌」，"
      + "不是 sk- 中转 Key；请求还要带 New-Api-User 头（数字用户 ID）。",
    extraFields: [
      { key: "userId", label: "用户 ID（New-Api-User）", placeholder: "控制台个人信息里的数字 ID" },
      { key: "quotaPerUnit", label: "每单位额度（可选）", placeholder: "留空=读 /api/status，再退 500000" },
    ],
    async run({ cred, cfg, timeoutMs, fetchImpl }) {
      const base = baseOf(cfg, "");
      if (!base) throw new Error("先在「方案」里选中转站方案，或在「接入点覆盖」里填站点地址");
      const extra = (cfg && cfg.extra) || {};
      const headers = { Authorization: cred.key, Accept: "application/json" };
      const uid = String(extra.userId || "").trim();
      if (uid) headers["New-Api-User"] = uid;
      // /api/status 是公开的，用来拿 quota_per_unit 与货币符号；拿不到不影响主查询。
      const st = await httpJson(`${base}/api/status`, { timeoutMs, fetchImpl });
      const self = await httpJson(`${base}/api/user/self`, { headers, timeoutMs, fetchImpl });
      if (!self.ok) {
        const hint = uid ? "" : "（没填用户 ID 时 NewAPI 可能拒绝，去控制台个人信息里取数字 ID）";
        throw apiError(self, hint);
      }
      const warnings = [];
      if (st.ok) { /* 正常 */ } else warnings.push(`/api/status 读不到（HTTP ${st.status}），按默认 500000 单位折算`);
      return { items: parseNewApiSelf(self.json, st.ok ? st.json : null, extra), warnings };
    },
  },

  // ── 仅控制台：官方没有可编程接口的平台（提供入口与说明，不做抓取） ────────
  {
    id: "tencent-codingplan",
    name: "腾讯云 TokenHub Coding Plan",
    group: "仅控制台",
    credential: "none",
    manualOnly: true,
    consoleUrl: "https://console.cloud.tencent.com/tokenhub/codingplan",
    docsUrl: "https://cloud.tencent.com/document/product/1823/130103",
    note: "官方只在控制台展示 5 小时 / 每周 / 每订阅月用量，无 API。"
      + "账户充值余额可在「腾讯云（账户余额）」里用 SecretId/SecretKey 查；套餐额度只能在控制台看，"
      + "或等上游回报 20097 hour/week/month allocated quota exceeded。",
  },
  {
    id: "codebuddy",
    name: "腾讯 CodeBuddy",
    group: "仅控制台",
    credential: "none",
    manualOnly: true,
    consoleUrl: "https://www.codebuddy.cn/home/",
    docsUrl: "https://www.codebuddy.cn/docs/ide/Account/usage",
    note: "官方只在网页「个人主页 - 套餐与用量」展示，无 API。",
  },
  // ── 硅基流动：官方 API Key 侧没有余额接口，改读控制台 walletd 接口 ──────────
  {
    id: "siliconflow",
    name: "硅基流动 SiliconFlow",
    group: "官方余额",
    credential: "none",
    defaultKeySource: "inline",
    experimental: true,
    matchHosts: ["api.siliconflow.cn", "api.siliconflow.com"],
    extraFields: [
      { key: "sessionToken", label: "控制台会话令牌（__SF_auth.session-token）", type: "password",
        placeholder: "登录 cloud.siliconflow.cn 后，从浏览器 Cookie 里复制 __SF_auth.session-token 的值" },
      { key: "subjectId", label: "账号 ID（x-subject-id）",
        placeholder: "控制台任意请求的 x-subject-id 请求头，例如 rch2fz3g09" },
    ],
    consoleUrl: "https://cloud.siliconflow.cn/me/expensebill",
    docsUrl: "https://docs.siliconflow.cn/cn/api-reference/userinfo/get-user-info",
    note: "官方 GET /v1/user/info（余额）已于 2026 年初下线（实测 HTTP 410 + code 20092），API Key 侧没有替代接口；"
      + "本适配器读的是控制台网页版自己的接口（walletd）：GET /api/v1/subject/profile 取现金余额，"
      + "GET /api/v1/subject/wallets?stage=3 取代金券（代金券可直接抵扣消费，所以和现金一起算「可用余额」）。"
      + "两个凭据都必需：Cookie 里的 __SF_auth.session-token（控制台登录态）与请求头 x-subject-id（账号 ID，"
      + "在控制台 F12 的任意请求里都能看到）。控制台会话有效期有限，过期后卡片会提示重新复制一份。",
    precheck(pc) {
      const extra = (pc && pc.extra) || {};
      if (!normalizeSiliconFlowToken(extra.sessionToken)) {
        return "未配置「控制台会话令牌」：登录 cloud.siliconflow.cn → F12 → Application → Cookies，复制 __SF_auth.session-token 的值粘进来";
      }
      if (!String(extra.subjectId || "").trim()) {
        return "未配置「账号 ID」：控制台 F12 → Network 里任意请求的 x-subject-id 请求头（形如 rch2fz3g09）";
      }
      return "";
    },
    async run({ cfg, timeoutMs, fetchImpl, now }) {
      const extra = (cfg && cfg.extra) || {};
      const token = normalizeSiliconFlowToken(extra.sessionToken);
      const subjectId = String(extra.subjectId || "").trim();
      if (!token) throw new Error("未配置「控制台会话令牌（__SF_auth.session-token）」");
      if (!subjectId) throw new Error("未配置「账号 ID（x-subject-id）」");
      const headers = {
        accept: "*/*",
        "content-type": "application/json",
        cookie: `__SF_auth.session-token=${token}`,
        "x-subject-id": subjectId,
        "user-agent": SILICONFLOW_UA,
      };
      const base = baseOf(cfg, SILICONFLOW_WALLETD_BASE);
      const prof = await httpJson(`${base}/api/v1/subject/profile`, { headers, timeoutMs, fetchImpl });
      if (!prof.ok) {
        const hint = (prof.status === 401 || prof.status === 403)
          ? "（控制台令牌可能已过期：重新登录控制台，复制一份新的 __SF_auth.session-token）"
          : (prof.status === 400 ? "（账号 ID 不对：服务端要求 x-subject-id）" : "");
        throw apiError(prof, hint);
      }
      const warnings = [];
      let walletsJson = null;
      const wal = await httpJson(`${base}/api/v1/subject/wallets?pageSize=50&stage=3`, { headers, timeoutMs, fetchImpl });
      if (wal.ok) walletsJson = wal.json;
      else warnings.push(`代金券接口 HTTP ${wal.status}：${(wal.text || "").slice(0, 120).replace(/\s+/g, " ") || "(空响应)"}（只显示现金余额）`);
      const parsed = parseSiliconFlowConsole(prof.json, walletsJson, now);
      return { items: parsed.items, warnings: warnings.concat(parsed.warnings) };
    },
  },

  // ── 小米 MiMo 开放平台：官方财务接口（余额 + Token Plan 套餐余量） ──────────
  {
    id: "xiaomimimo",
    name: "小米 MiMo 开放平台",
    group: "套餐额度",
    credential: "apiKey",
    matchHosts: ["api.xiaomimimo.com", "token-plan-cn.xiaomimimo.com"],
    extraFields: [
      { key: "tokenPlanKey", label: "Token Plan 专属 Key（tp-…，可选）", type: "password",
        placeholder: "套餐余量接口专用（sk- Key 查不了它）；在 Token Plan 控制台（plan-manage）获取。按量付费、没买套餐就留空" },
      { key: "tokenPlanBaseUrl", label: "Token Plan Base URL（可选）",
        placeholder: "默认 https://token-plan-cn.xiaomimimo.com；控制台给了专属域名就填它" },
    ],
    consoleUrl: "https://platform.xiaomimimo.com/console/balance",
    docsUrl: "https://mimo.mi.com/docs/zh-CN/api/asset/balance-get",
    note: "官方接口（2026-11 文档化）：GET /v1/platform/balance 查账户余额（普通 API Key sk-，"
      + "「凭据来源=自动」时直接复用接 MiMo 的方案密钥），GET /v1/platform/token_plan 查套餐余量"
      + "（要用 Token Plan 专属 Key tp-，不是 sk-，在下方单独填）。"
      + "总可用余额 = 现金 + 赠金 + 可用授信；套餐周期起止时间官方口径是 UTC。",
    async run({ cred, cfg, timeoutMs, fetchImpl, now }) {
      const extra = (cfg && cfg.extra) || {};
      const mainKey = String((cred && cred.key) || "").trim();
      // 两把 Key 各管各的接口（官方文档口径）：tp- 只能查套餐，sk- 只能查余额，混用互相 401。
      const planKey = String(extra.tokenPlanKey || "").trim() || (/^tp-/.test(mainKey) ? mainKey : "");
      const balanceKey = mainKey && !/^tp-/.test(mainKey) ? mainKey : "";
      if (!balanceKey && !planKey) {
        throw new Error("未配置 API Key：余额接口要普通 API Key（sk-…，可自动复用方案密钥），"
          + "套餐余量要 Token Plan 专属 Key（tp-…），至少配一把");
      }
      const items = [];
      const warnings = [];
      let plan = null;
      if (balanceKey) {
        const r = await httpJson(`${baseOf(cfg, MIMO_API_BASE)}/v1/platform/balance`, {
          headers: { Authorization: `Bearer ${balanceKey}`, Accept: "application/json" },
          timeoutMs, fetchImpl,
        });
        if (!r.ok) {
          const hint = r.status === 401
            ? "（Key 无效或没有财务权限：余额接口要用普通 API Key sk-…，tp- 是套餐专属 Key 查不了余额）"
            : "";
          throw apiError(r, hint);
        }
        items.push(...parseXiaomiMiMoBalance(r.json));
      } else {
        warnings.push("主凭据是 Token Plan 专属 Key（tp-…），查不了账户余额：余额接口要普通 API Key（sk-…）");
      }
      if (planKey) {
        const tpBase = String(extra.tokenPlanBaseUrl || "").trim().replace(/\/+$/, "") || MIMO_TOKENPLAN_BASE;
        const r2 = await httpJson(`${tpBase}/v1/platform/token_plan`, {
          headers: { Authorization: `Bearer ${planKey}`, Accept: "application/json" },
          timeoutMs, fetchImpl,
        });
        if (!r2.ok) {
          const hint = r2.status === 401
            ? "（tp- Key 无效或套餐已失效：去 Token Plan 控制台核对专属 Base URL 与 Key）"
            : "";
          throw apiError(r2, hint);
        }
        const parsed = parseXiaomiMiMoTokenPlan(r2.json, now);
        items.push(...parsed.items);
        plan = parsed.plan;
      } else {
        warnings.push("未配置 Token Plan 专属 Key（tp-…）：套餐余量没查；按量付费（无套餐）用户可忽略");
      }
      return { items, warnings, plan };
    },
  },
];

// ─── 纯解析器（导出供测试；对上游字段缺失必须容错） ──────────────────────────

export function parseDeepSeekBalance(json) {
  const infos = (json && json.balance_infos) || [];
  if (!Array.isArray(infos) || !infos.length) throw new Error("响应里没有 balance_infos");
  return infos.map((b) => {
    const total = num(b.total_balance);
    return {
      id: `balance-${b.currency || "CNY"}`,
      label: "账户余额（含赠金）",
      kind: "balance",
      total, remaining: total, used: null, unit: b.currency || "CNY",
      note: `赠金 ${num(b.granted_balance) ?? "—"} / 充值 ${num(b.topped_up_balance) ?? "—"}`,
      available: json.is_available !== false,
    };
  });
}

export function parseStepFunAccount(json) {
  const j = json || {};
  const balance = num(j.balance);
  return [{
    id: "balance",
    label: j.type === "postpaid" ? "后付费账户余额" : "预付费账户余额",
    kind: "balance",
    total: balance, remaining: balance, used: null, unit: "CNY",
    note: `累计充值 ${num(j.total_cash_balance) ?? "—"} / 累计赠送 ${num(j.total_voucher_balance) ?? "—"}`,
  }];
}

export function parseMoonshotBalance(json) {
  const j = (json && json.data) || json || {};
  const avail = num(j.available_balance);
  return [{
    id: "balance",
    label: "可用余额",
    kind: "balance",
    total: avail, remaining: avail, used: null, unit: "CNY",
    note: `代金券 ${num(j.voucher_balance) ?? "—"} / 现金 ${num(j.cash_balance) ?? "—"}`,
  }];
}

export function parseOpenRouterCredits(json) {
  const j = (json && json.data) || json || {};
  const total = num(j.total_credits);
  const used = num(j.total_usage);
  const remaining = total === null ? null : Math.round((total - (used || 0)) * 1e6) / 1e6;
  return [{
    id: "credits",
    label: "剩余额度",
    kind: "balance",
    total, used, remaining, unit: "USD",
    percent: pctOf(used, total),
    note: `已用 ${used ?? "—"} USD`,
  }];
}

// 硅基流动的解析器：官方 /v1/user/info 已于 2026 年初下线，内置平台里不再有 run 调它。
// 保留是因为字段口径（totalBalance / chargeBalance / balance）仍然成立——将来官方公布
// 替代接口时可以直接复用。
export function parseSiliconFlowUserInfo(json) {
  const j = (json && json.data) || json || {};
  const total = num(j.totalBalance);
  return [{
    id: "balance",
    label: "账户总余额",
    kind: "balance",
    total, remaining: total, used: null, unit: "CNY",
    note: `赠费 ${num(j.chargeBalance) ?? "—"} / 充值 ${num(j.balance) ?? "—"}`,
  }];
}

// ─── 硅基流动控制台（walletd）：现金余额 + 代金券 ─────────────────────────────
// 控制台是 Next.js 应用，把 `walletd-server/*` 反代到 https://walletd.siliconflow.cn/*（路由表在它的
// chunk 里），所以这里直连 walletd。两个必需凭据：Cookie `__SF_auth.session-token`（登录态）与
// 请求头 `x-subject-id`（账号 ID；缺了服务端回 400 validate error: invalid parameter: SubjectId）。
export const SILICONFLOW_WALLETD_BASE = "https://walletd.siliconflow.cn";
export const SILICONFLOW_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";
// 代金券的 cap/used/balance 是 12 位小数的定点整数（16000000000000 = ¥16，官方文案「16 元「认证奖励券」」可证），
// 而 financialInfo 里的金额已经是元（十进制字符串）。所以只有代金券要除以 1e12。
const SF_WALLET_SCALE = 1e12;

// 用户可能粘整段 Cookie（`__SF_auth.session-token=xxx; 其它=…`）、带引号、或 URL 编码后的值。
export function normalizeSiliconFlowToken(raw) {
  let s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  s = s.replace(/^cookie:\s*/i, "").trim();
  const m = s.match(/__SF_auth\.session-token\s*=\s*([^;]+)/i);
  if (m) s = m[1];
  s = s.trim().replace(/^["']|["']$/g, "").trim();
  try { s = decodeURIComponent(s); } catch { /* 原样保留 */ }
  return s.trim();
}

// 代金券定点整数 → 元（保留 8 位：16000000000000 → 16；10090655520000 → 10.09065552）。
export function sfYuanFromWallet(v) {
  const n = num(v);
  if (n === null) return null;
  return Math.round(n / (SF_WALLET_SCALE / 1e8)) / 1e8;
}

// 代金券名字是 JSON 字符串：{"zh-cn":"认证奖励券","en-us":"Verification Gift Coupon"}。
function sfCouponName(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s || s[0] !== "{") return s || "代金券";
  try {
    const o = JSON.parse(s);
    return String(o["zh-cn"] || o["en-us"] || "代金券");
  } catch { return "代金券"; }
}

function sfDay(ms) {
  const n = num(ms);
  if (n === null) return "";
  const d = new Date(n + 8 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

// 两段响应合成面板条目：
//   financialInfo → 现金余额；wallets(stage=3) → 每张代金券一条 + 一条「可用余额」合计。
// 合计条目必须在最前面（面板用第一条 balance 画卡片主数字），而且**即使现金为 0 也要出**：
// 硅基流动的赠送额度全在代金券里，只剩一张 ¥0.00 的现金条目会被判成「余额耗尽」而误告警。
export function parseSiliconFlowConsole(profileJson, walletsJson, nowMs) {
  const fi = (((profileJson || {}).data || {}).financialInfo) || {};
  const cash = num(fi.balance) ?? 0;
  const used = num(fi.used);
  const recharged = num(fi.recharged);
  const creditLine = num(fi.lineOfCredit) ?? 0;
  const creditLeft = num(fi.remainingCreditLine) ?? 0;
  const rawList = (((walletsJson || {}).data || {}).wallets) || [];
  const now = num(nowMs) ?? Date.now();
  const coupons = [];
  let skipped = 0;
  for (const w of (Array.isArray(rawList) ? rawList : [])) {
    const amount = sfYuanFromWallet(w && w.balance);
    const expiresAt = num(w && w.expiresAt);
    const expired = expiresAt !== null && expiresAt < now;
    if (amount === null || amount <= 0 || expired) { skipped += 1; continue; }
    coupons.push({
      id: "coupon-" + String((w && w.walletId) || coupons.length + 1),
      label: sfCouponName(w && w.name),
      amount,
      cap: sfYuanFromWallet(w && w.cap),
      used: sfYuanFromWallet(w && w.used),
      expiresAt,
    });
  }
  // 先到期的排前面：用户最需要知道哪张券快过期。
  coupons.sort((a, b) => (a.expiresAt === null ? Infinity : a.expiresAt) - (b.expiresAt === null ? Infinity : b.expiresAt));
  const couponSum = Math.round(coupons.reduce((sum, c) => sum + c.amount, 0) * 1e8) / 1e8;
  const available = Math.round((cash + couponSum) * 1e8) / 1e8;

  const parts = [`现金 ¥${cash.toFixed(2)}`];
  if (coupons.length) parts.push(`代金券 ¥${couponSum.toFixed(2)}（${coupons.length} 张）`);
  if (recharged !== null && recharged > 0) parts.push(`累计充值 ¥${recharged.toFixed(2)}`);
  if (creditLine > 0) parts.push(`可透支额度剩 ¥${creditLeft.toFixed(2)}`);

  const items = [{
    id: "balance",
    label: "可用余额",
    kind: "balance",
    total: available,
    remaining: available,
    used,
    unit: "CNY",
    note: parts.join(" · "),
  }];
  for (const c of coupons) {
    const bits = ["代金券"];
    if (c.expiresAt !== null) bits.push(`有效期至 ${sfDay(c.expiresAt)}`);
    if (c.cap !== null) bits.push(`面额 ¥${c.cap.toFixed(2)}${c.used !== null ? ` · 已用 ¥${c.used.toFixed(2)}` : ""}`);
    items.push({
      id: c.id,
      label: c.label,
      kind: "balance",
      // voucher：这张是「代金券」而不是余额 —— 面板会给它单独的小卡片（用户 2026-10-14 要求
      // 代金券要和余额明显区分开），余额告警/汇总也只看上面那条「可用余额」。
      voucher: true,
      total: c.cap,
      remaining: c.amount,
      used: c.used,
      unit: "CNY",
      expiresAt: c.expiresAt,
      note: bits.join(" · "),
    });
  }
  const warnings = [];
  if (skipped > 0) warnings.push(`${skipped} 张代金券已用完或过期，未计入`);
  return { items, warnings };
}

// ─── 小米 MiMo 开放平台：官方财务接口（mimo.mi.com/docs，2026-11-03 文档更新） ──
// 余额 GET https://api.xiaomimimo.com/v1/platform/balance（普通 API Key sk-，
// Authorization: Bearer … 或 api-key: …）：
//   {"object":"balance","is_available":true,"balance_infos":[{currency:"CNY",
//    cash_balance:"100.50", gift_balance:"20.00", frozen_balance:"0.00",
//    credit_limit:"500.00", credit_available:"380.00", total_available:"500.50"}]}
// 套餐 GET https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan（Token Plan 专属
// Key tp-，普通 sk- Key 查不了它；专属 Base URL 在 Token Plan 控制台 plan-manage 获取）：
//   {"object":"token_plan","plan_code":"pro","period":{start_at,end_at},
//    "quota":{total_credits,used_credits,remaining_credits},"auto_renew":false}
// 两把 Key 各管各的接口：tp- 拿去查余额会 401，sk- 拿去查套餐也会 401。
export const MIMO_API_BASE = "https://api.xiaomimimo.com";
export const MIMO_TOKENPLAN_BASE = "https://token-plan-cn.xiaomimimo.com";

// 金额全是 2 位小数字符串、单位元。total_available = 现金 + 赠金 + 可用授信
//（官方口径，已把冻结部分加回来）；balance_infos 当前固定 1 个元素，按数组容错。
export function parseXiaomiMiMoBalance(json) {
  const infos = (json && json.balance_infos) || [];
  if (!Array.isArray(infos) || !infos.length) {
    throw new Error("响应里没有 balance_infos（接口可能已改版，或 Key 没有财务权限）");
  }
  return infos.map((b) => {
    const cash = num(b.cash_balance);
    const gift = num(b.gift_balance);
    const credit = num(b.credit_available);
    const frozen = num(b.frozen_balance);
    const parts = [];
    if (cash !== null) parts.push(`现金 ¥${cash.toFixed(2)}`);
    if (gift !== null) parts.push(`赠送 ¥${gift.toFixed(2)}`);
    if (credit !== null && credit > 0) parts.push(`可用授信 ¥${credit.toFixed(2)}`);
    if (frozen !== null && frozen > 0) parts.push(`冻结 ¥${frozen.toFixed(2)}`);
    const total = num(b.total_available);
    return {
      id: `balance-${b.currency || "CNY"}`,
      label: "总可用余额",
      kind: "balance",
      total,
      remaining: total,
      used: null,
      unit: String(b.currency || "CNY"),
      note: parts.join(" · "),
    };
  });
}

// 套餐周期时间「YYYY-MM-DD HH:mm:ss」官方口径是 UTC —— 不能直接 toEpochMs/Date.parse
//（Node 会按本地时区解），这里手动按 UTC 拆字段。
export function mimoUtcToMs(s) {
  const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return Number.isFinite(t) ? t : null;
}

// 套餐余量：积分是整数，total 含官方补偿积分；remaining 上游直接给
//（文档口径 = max(0, 总 - 已用)），缺了再用 total-used 兜底。
// 返回 { items, plan }：plan 是卡片上的套餐信息行（plan_code / 到期 / 剩余天数 / 自动续费）。
export function parseXiaomiMiMoTokenPlan(json, nowMs) {
  const j = json || {};
  const q = j.quota || {};
  const period = j.period || {};
  const total = num(q.total_credits);
  const used = num(q.used_credits);
  const remaining = num(q.remaining_credits)
    ?? (total !== null && used !== null ? Math.max(0, total - used) : null);
  const endAt = mimoUtcToMs(period.end_at);
  const startAt = mimoUtcToMs(period.start_at);
  const item = {
    id: "token-plan",
    label: "套餐余量（积分）",
    kind: "quota",
    used,
    total,
    remaining,
    unit: "积分",
    percent: pctOf(used, total),
    resetAt: endAt,
    note: "total_credits 含官方补偿积分",
  };
  const plan = {
    name: String(j.plan_code || "").trim(),
    status: "",
    startAt,
    endAt,
    remainingDays: endAt !== null
      ? Math.max(0, Math.floor((endAt - (nowMs || Date.now())) / 86400e3))
      : null,
    autoRenew: j.auto_renew === true,
  };
  return { items: [item], plan };
}

// 智谱：data.limits[] 里 unit=3 是 5 小时窗口、unit=6 是周窗口、unit=5（TIME_LIMIT）是
// **MCP 工具的每月额度**——它不是 Coding Plan 的 token 额度，别叫「每月窗口」。
// usage=窗口总额度、currentValue=已用、remaining=剩余、percentage=已用百分比(%)。
// 智谱专用：percentage 是 0–100 的百分数（不是 0–1 小数）；缺 percentage 时用 currentValue/usage 反推。
//
// 套餐额度窗口（unit 3 / 6）排在最前面，并打上 planQuota —— 面板会把它们圈进「套餐额度」虚线框，
// 与 MCP / 权益额度区分开（用户 2026-10-15：MCP 每月额度排第一时容易被当成套餐额度看错）。
const GLM_PLAN_UNITS = [3, 6];
function glmPercent(given, used, total) {
  const g = num(given);
  if (g !== null) return Math.max(0, Math.min(100, Math.round(g * 100) / 100));
  const u = num(used), t = num(total);
  if (u === null || t === null || t <= 0) return null;
  return Math.round((u / t) * 10000) / 100;
}

export function parseGlmQuotaLimit(json) {
  const data = (json && json.data) || {};
  const limits = Array.isArray(data.limits) ? data.limits : [];
  const out = [];
  for (const l of limits) {
    // 智谱把 token 额度桶从 TOKENS_LIMIT 改名成了 CREDIT_LIMIT，两种写法都当额度桶。
    const kind = String(l.type || "").toUpperCase();
    const isTokens = kind === "TOKENS_LIMIT" || kind === "CREDIT_LIMIT";
    const total = num(l.usage);
    const used = num(l.currentValue);
    const unit = num(l.unit);
    const planIdx = GLM_PLAN_UNITS.indexOf(unit);
    const isPlan = planIdx >= 0;
    let label = null;
    if (unit === 3) label = "5 小时窗口";
    else if (unit === 6) label = "每周窗口";
    else if (unit === 5 || unit === 4) label = "MCP 每月额度";
    else if (!isTokens) label = String(l.type || "额度");
    if (!label) label = `窗口(unit=${l.unit})`;
    // ⚠️ 智谱的 percentage 是 0–100 的百分数（线上：TOKENS_LIMIT 给 35 / 90，TIME_LIMIT 给 1），
    // 不能套 pctOf —— pctOf 为兼容「0–1 小数」的平台会把 1 当成 100%，卡片上就会出现假的 100%。
    const percent = glmPercent(l.percentage, used, total);
    out.push({
      // 套餐窗口按「5 小时 → 每周」固定顺序排前面（其余条目保持接口原顺序，排在其后）。
      sortKey: isPlan ? planIdx : GLM_PLAN_UNITS.length,
      item: {
        id: `glm-${l.unit || l.type}-${out.length}`,
        label,
        kind: "quota",
        // 套餐额度（Coding Plan 的 token 窗口）：面板把它圈成一块，跟 MCP 额度分开画。
        planQuota: isPlan,
        total, used, remaining: num(l.remaining), unit: isTokens ? "tokens" : "%",
        percent,
        resetAt: toEpochMs(l.nextResetTime),
        note: percent === null ? "" : `已用 ${percent}%`,
      },
    });
  }
  return out.sort((a, b) => a.sortKey - b.sortKey).map((x) => x.item);
}

export function parseGlmAccountReport(json) {
  const d = (json && json.data) || {};
  const avail = num(d.availableBalance);
  const balance = num(d.balance);
  const items = [];
  if (avail !== null || balance !== null) {
    items.push({
      id: "glm-balance",
      label: "账户余额",
      kind: "balance",
      total: avail !== null ? avail : balance, remaining: avail !== null ? avail : balance, used: null, unit: "CNY",
      note: `充值 ${num(d.rechargeAmount) ?? "—"} / 赠送 ${num(d.giveAmount) ?? "—"} / 累计消费 ${num(d.totalSpendAmount) ?? "—"}`,
    });
  }
  return items;
}

// MiniMax：社区逆向的 token_plan 响应。兼容 model_remains / token_plan 两种形状。
export function parseMiniMaxTokenPlan(json) {
  const j = json || {};
  const items = [];
  const push = (label, used, total, resetAt, unit) => {
    const percent = pctOf(used, total);
    items.push({
      id: `minimax-${items.length}`, label, kind: "quota",
      used, total, remaining: (used !== null && total !== null) ? total - used : null,
      unit: unit || "tokens", percent, resetAt: toEpochMs(resetAt),
    });
  };
  const remains = j.model_remains || j.token_plan || (j.data && (j.data.model_remains || j.data.token_plan));
  if (Array.isArray(remains)) {
    for (const m of remains) {
      const total = num(m.total_count ?? m.total ?? m.quota);
      const left = num(m.remaining_count ?? m.remain ?? m.remaining);
      const used = num(m.used_count ?? m.used) ?? (total !== null && left !== null ? total - left : null);
      push(String(m.model_name || m.model || "Token Plan"), used, total, m.end_time ?? m.reset_time ?? m.expire_time, m.unit);
    }
  }
  const buckets = [["5 小时窗口", j.hour_used ?? j.hourUsed, j.hour_total ?? j.hourTotal, j.hour_reset],
    ["每周窗口", j.week_used ?? j.weekUsed, j.week_total ?? j.weekTotal, j.week_reset]];
  for (const [label, used, total, reset] of buckets) {
    if (used !== undefined || total !== undefined) push(label, num(used), num(total), reset);
  }
  if (!items.length) throw new Error("响应里没有可识别的 Token Plan 字段（接口可能已变更）");
  return items;
}

// Claude 订阅：5 小时 / 7 天窗口，字段名随版本变动，按组递归找 utilization/resets_at。
export function parseClaudeOauthUsage(json) {
  const j = json || {};
  const items = [];
  const visit = (node, label, depth) => {
    if (!node || typeof node !== "object" || depth > 3) return;
    const util = num(node.utilization ?? node.used_percent ?? node.percentage);
    if (util !== null && (node.resets_at || node.reset_at || node.resetsAt)) {
      items.push({
        id: `claude-${items.length}`, label, kind: "quota",
        used: util, total: 100, remaining: Math.round((100 - util) * 100) / 100, unit: "%",
        percent: util, resetAt: toEpochMs(node.resets_at ?? node.reset_at ?? node.resetsAt),
      });
      return;
    }
    for (const [k, v] of Object.entries(node)) visit(v, prettyWindowLabel(k), depth + 1);
  };
  visit(j, "订阅额度", 0);
  if (!items.length) throw new Error("响应里没有可识别的窗口字段（接口可能已变更）");
  return items;
}

function prettyWindowLabel(k) {
  const s = String(k).toLowerCase();
  if (s.includes("five") || s.includes("5h") || s.includes("5_hour") || s.includes("session")) return "5 小时窗口";
  if (s.includes("seven") || s.includes("7d") || s.includes("week")) return "7 天窗口";
  return String(k);
}

export function parseOpenAiCosts(json) {
  const arr = (json && (json.data || json.buckets)) || [];
  let total = 0;
  let currency = "USD";
  for (const b of Array.isArray(arr) ? arr : []) {
    const results = b.results || [b];
    for (const r of results) {
      total += num(r.amount && (r.amount.value ?? r.amount)) || 0;
      if (r.amount && r.amount.currency) currency = r.amount.currency;
    }
  }
  return [{
    id: "openai-cost", label: "近 30 天组织消耗", kind: "balance",
    used: Math.round(total * 100) / 100, total: null, remaining: null, unit: currency,
    note: "OpenAI 无余额接口，这里只能给出组织维度的已消费金额",
  }];
}

// ─── 中转网关 / 订阅型平台的解析器 ───────────────────────────────────────────

// 取第一个「有值」的字段（上游同一含义常有多种字段名，且可能为 0）。
function firstOf(...vals) {
  for (const v of vals) if (v !== undefined && v !== null && v !== "") return v;
  return null;
}

// Sub2API（开源中转网关）：GET {站点}/v1/usage
//   unrestricted:  { remaining | balance | available, quota:{used,total}, unit, expires_at, is_active }
//   quota_limited: { mode:"quota_limited", status, rate_limits:[{window:"5h"|"1d"|"7d",
//                     limit, used, remaining, reset_at|reset_after_seconds}] }
export function parseSub2ApiUsage(json, nowMs = Date.now()) {
  const outer = json && typeof json === "object" ? json : {};
  const d = outer.data && typeof outer.data === "object" && !Array.isArray(outer.data) ? outer.data : outer;
  const quota = d.quota && typeof d.quota === "object" ? d.quota : {};
  const items = [];
  const winLabel = (w) => ({
    "5h": "5 小时窗口", "1d": "1 天窗口", "24h": "1 天窗口", "7d": "7 天窗口", "30d": "30 天窗口",
  }[String(w || "").toLowerCase()] || `${String(w || "").toUpperCase()} 窗口`);

  const limits = Array.isArray(d.rate_limits) ? d.rate_limits : [];
  limits.forEach((l, i) => {
    if (!l || typeof l !== "object") return;
    const total = num(firstOf(l.limit, l.total));
    const used = num(l.used);
    const remaining = num(l.remaining);
    if (total === null && used === null && remaining === null) return;
    const absReset = toEpochMs(firstOf(l.reset_at, l.resetAt));
    items.push({
      id: `sub2api-${String(l.window || i).toLowerCase()}`,
      label: winLabel(l.window),
      kind: "quota",
      used, total,
      remaining: remaining !== null ? remaining
        : (total !== null && used !== null ? Math.round((total - used) * 1e6) / 1e6 : null),
      unit: String(firstOf(d.unit, d.currency, "") || ""),
      percent: pctOf(used, total, l.percent),
      resetAt: absReset !== null ? absReset : relToMs(firstOf(l.reset_after_seconds, l.resetInSec), nowMs),
      note: l.status ? String(l.status) : undefined,
    });
  });

  const remaining = num(firstOf(d.remaining, d.balance, d.available, quota.remaining, quota.balance));
  const used = num(firstOf(d.used, d.usage, d.consumed, d.total_used, quota.used));
  const total = num(firstOf(d.total, d.limit, quota.total));
  if (remaining !== null || used !== null || total !== null) {
    const totalCalc = total !== null ? total
      : (remaining !== null && used !== null ? Math.round((remaining + used) * 1e6) / 1e6 : null);
    const noteBits = [
      d.mode ? `模式 ${d.mode}` : "",
      d.status ? `状态 ${d.status}` : "",
      d.isValid === false ? "Key 已停用" : "",
    ].filter(Boolean);
    items.unshift({
      id: "sub2api-balance",
      label: totalCalc !== null ? "剩余额度" : "账户余额",
      kind: "balance",
      remaining: remaining !== null ? remaining
        : (totalCalc !== null && used !== null ? Math.round((totalCalc - used) * 1e6) / 1e6 : null),
      used, total: totalCalc,
      unit: String(firstOf(d.unit, d.currency, "USD") || "USD"),
      resetAt: toEpochMs(firstOf(d.expires_at, d.expiresAt, d.expired_at, d.expiration)),
      note: noteBits.join(" · ") || undefined,
    });
  }
  if (!items.length) {
    throw new Error("响应里既没有余额也没有 rate_limits（检查站点地址与 Key，或上游响应结构有变）");
  }
  return items;
}

// NewAPI（one-api 衍生）：GET {站点}/api/user/self（Authorization: <系统访问令牌>，另有 New-Api-User 头）
//   { success, message, data:{ quota, used_quota, request_count, group, username, display_name } }
// 金额 = quota ÷ quota_per_unit（默认 500000 = 1 美元，取自公开的 /api/status）。
export function parseNewApiSelf(json, status, extra) {
  const j = json && typeof json === "object" ? json : {};
  if (j.success === false) throw new Error(String(j.message || "NewAPI 返回 success:false"));
  const d = j.data && typeof j.data === "object" ? j.data : j;
  const perUnit = num(status && status.quota_per_unit) || num(extra && extra.quotaPerUnit) || 500000;
  const symbol = (status && status.display_in_currency === false)
    ? "" : String((status && status.custom_currency_symbol) || "$");
  const rawQuota = num(d.quota);
  const rawUsed = num(d.used_quota);
  if (rawQuota === null && rawUsed === null) {
    throw new Error("响应里没有 quota / used_quota（系统访问令牌或用户 ID 可能不对）");
  }
  const toMoney = (v) => (v === null ? null : Math.round((v / perUnit) * 1e6) / 1e6);
  const remaining = toMoney(rawQuota);
  const used = toMoney(rawUsed);
  const total = remaining !== null && used !== null ? Math.round((remaining + used) * 1e6) / 1e6 : null;
  const note = [
    d.display_name || d.username ? `用户 ${d.display_name || d.username}` : "",
    d.group ? `用户组 ${d.group}` : "",
    d.request_count !== undefined ? `累计请求 ${d.request_count}` : "",
    `1 ${symbol || "额度"} = ${perUnit} 单位`,
  ].filter(Boolean).join(" · ");
  return [{
    id: "newapi-balance",
    label: "剩余额度",
    kind: "balance",
    used, total, remaining,
    unit: symbol || "USD",
    note,
  }];
}

// OpenCode Go / Go Plus：GET https://opencode.ai/zen/go/v1/usage
//   { usage: { rolling: {status:"ok"|"rate-limited", percent:0-100, resetsAt:"<ISO>"}, weekly, monthly } }
export function parseOpenCodeGoUsage(json, nowMs = Date.now()) {
  const j = json && typeof json === "object" ? json : {};
  const usage = (j.usage && typeof j.usage === "object") ? j.usage
    : (j.data && j.data.usage && typeof j.data.usage === "object" ? j.data.usage : null);
  if (!usage) throw new Error("响应里没有 usage 对象（凭据可能不是 OpenCode Go 套餐 Key）");
  const windows = [["rolling", "5 小时窗口"], ["weekly", "每周窗口"], ["monthly", "每月窗口"]];
  const items = [];
  for (const [key, label] of windows) {
    const w = usage[key];
    if (!w || typeof w !== "object") continue;
    const p = num(w.percent);
    if (p === null) continue;
    const absReset = toEpochMs(firstOf(w.resetsAt, w.reset_at, w.resetAt));
    items.push({
      id: `opencode-${key}`,
      label,
      kind: "quota",
      used: null, total: null, remaining: null,
      unit: "%",
      percent: Math.min(Math.max(p, 0), 100),
      resetAt: absReset !== null ? absReset : relToMs(firstOf(w.resetInSec, w.reset_in_seconds), nowMs),
      note: String(w.status || "") === "rate-limited" ? "已达本窗口上限（status: rate-limited）" : undefined,
    });
  }
  if (!items.length) throw new Error("响应里没有可识别的窗口（rolling / weekly / monthly）");
  return items;
}

// ─── 配置归一化 ─────────────────────────────────────────────────────────────

export const UPSTREAM_QUOTA_DEFAULTS = {
  enabled: true,
  autoRefreshMinutes: 0,   // 0 = 只在打开面板/设置页时刷新
  cacheSeconds: 300,
  timeoutMs: 10000,
  alertPercent: 90,        // 剩余/已用比例达到该值就在面板上标红
};

export function normalizeUpstreamQuotaConfig(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = { ...UPSTREAM_QUOTA_DEFAULTS };
  out.enabled = r.enabled !== false;
  const int = (v, dflt, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(Math.max(Math.round(n), min), max) : dflt;
  };
  out.autoRefreshMinutes = int(r.autoRefreshMinutes, 0, 0, 24 * 60);
  out.cacheSeconds = int(r.cacheSeconds, 300, 0, 24 * 3600);
  out.timeoutMs = int(r.timeoutMs, 10000, 1000, 60000);
  out.alertPercent = int(r.alertPercent, 90, 1, 100);
  out.providers = {};
  for (const def of ALL_PROVIDER_DEFS) {
    const p = (r.providers && r.providers[def.id]) || {};
    out.providers[def.id] = {
      // 默认开启 = 用现成 API Key 就能读到额度的官方接口；需要 Admin Key / OAuth token /
      // 手填 URL 的平台默认关闭（def.defaultEnabled === false），否则升级后面板立刻一片报错。
      enabled: p.enabled !== undefined ? p.enabled !== false : def.defaultEnabled !== false,
      // 凭据来源默认值由平台定义决定：Sub2API 走「方案」（地址+成员 Key 一起带出来），
      // NewAPI 的系统访问令牌不是 sk- 中继 Key、也没法从方案里拿到，所以默认「手动填写」。
      keySource: ["auto", "profile", "inline"].includes(p.keySource) ? p.keySource
        : (def.defaultKeySource || (def.credential === "none" ? "inline" : "auto")),
      apiKey: typeof p.apiKey === "string" ? p.apiKey : "",
      profileSuffix: typeof p.profileSuffix === "string" ? p.profileSuffix : "",
      memberKey: typeof p.memberKey === "string" ? p.memberKey : "",
      baseUrl: typeof p.baseUrl === "string" ? p.baseUrl : "",
      label: typeof p.label === "string" ? p.label : "",
      extra: (p.extra && typeof p.extra === "object") ? { ...p.extra } : {},
    };
  }
  // 中转站站点：同一种类型（Sub2API / NewAPI）可以配多个 —— 一个人常同时用好几家中转，
  // 每家一条站点记录（各自的名字 / 方案 / 成员 / 令牌），快照里就是各自一张卡片。
  const multiIds = new Set(ALL_PROVIDER_DEFS.filter((d) => d.multiInstance).map((d) => d.id));
  const rawSites = Array.isArray(r.sites) ? r.sites : [];
  const usedKeys = new Set();
  const mkKey = (v) => {
    const s = String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
    return s || "site";
  };
  const uniqKey = (want) => {
    let k = want, n = 2;
    while (usedKeys.has(k)) k = `${want}-${n++}`;
    usedKeys.add(k);
    return k;
  };
  out.sites = [];
  const pushSite = (type, s, def) => {
    const p = s && typeof s === "object" ? s : {};
    // profileOnly 型（Sub2API）：凭据与地址都来自方案，所以站点 key 也由方案后缀派生
    // （一个方案 = 一个站点），显示名跟着方案名走，不再单独存 label。
    const keyWant = def.profileOnly && p.profileSuffix
      ? String(p.profileSuffix) : (p.key || `${type}-${out.sites.length + 1}`);
    out.sites.push({
      key: uniqKey(mkKey(keyWant)),
      type,
      label: def.profileOnly ? "" : (typeof p.label === "string" ? p.label : ""),
      // 站点是用户主动加的：默认启用（关掉只是临时停查）。
      enabled: p.enabled !== false,
      keySource: def.profileOnly ? "profile"
        : (["auto", "profile", "inline"].includes(p.keySource) ? p.keySource
          : (def.defaultKeySource || "auto")),
      apiKey: typeof p.apiKey === "string" ? p.apiKey : "",
      profileSuffix: typeof p.profileSuffix === "string" ? p.profileSuffix : "",
      memberKey: typeof p.memberKey === "string" ? p.memberKey : "",
      baseUrl: typeof p.baseUrl === "string" ? p.baseUrl : "",
      extra: (p.extra && typeof p.extra === "object") ? { ...p.extra } : {},
    });
  };
  for (const s of rawSites.slice(0, 60)) {
    const type = String((s && s.type) || "");
    if (!multiIds.has(type)) continue;   // 不认识的类型直接丢：改版后删掉的类型不该残留在配置里
    pushSite(type, s, DEF_BY_ID.get(type));
  }
  // 兼容本次改版前写入的老配置：那时 sub2api / newapi 只能各配一个（providers[id]）。
  // 只要当时填过东西就原样搬成一个站点，别让人重填。
  if (!Array.isArray(r.sites)) {
    for (const def of ALL_PROVIDER_DEFS) {
      if (!def.multiInstance) continue;
      const p = (r.providers && r.providers[def.id]) || {};
      if (!p.apiKey && !p.profileSuffix && !p.baseUrl) continue;
      pushSite(def.id, { ...p, key: def.id }, def);
    }
  }
  return out;
}

// ─── 平台总表 ───────────────────────────────────────────────────────────────

const ALL_PROVIDER_DEFS = [...LOCAL_PROVIDER_DEFS, ...CLOUD_PROVIDER_DEFS];
const DEF_BY_ID = new Map(ALL_PROVIDER_DEFS.map((d) => [d.id, d]));

export function providerDef(id) {
  return DEF_BY_ID.get(id) || null;
}
export function allProviderDefs() {
  return ALL_PROVIDER_DEFS.slice();
}

// 分组展示顺序（设置页按这个顺序渲染）
export const GROUP_ORDER = ["套餐额度", "官方余额", "云平台账户", "中转站", "仅控制台"];

// ─── 面板上的桶：上游额度只分 Plan 与 余额两种 ────────────────────────────────
// 面板（dashboard「上游额度」）不再按上面的 5 个 group 分段，只分两桶，一屏能看全：
//   plan    = 订阅套餐 / 套餐窗口（含只能进控制台看的那些，以及火山方舟这种云账号但按套餐计费的）
//   balance = 充值余额 / 账户余额 / 中转站钱包
// 归属集中在这张表：改归属只动一行；新增平台忘了写会落到 balance，
// 所以 tests/upstream-quota-buckets.test.mjs 逐个平台断言这里必须有显式归属（不许靠默认值蒙）。
export const BUCKET_ORDER = ["plan", "balance"];
export const BUCKET_LABEL = { plan: "Plan", balance: "余额" };
const BUCKET_OF = {
  // Plan：订阅制套餐 / 套餐窗口
  glm: "plan", minimax: "plan", "claude-sub": "plan", "opencode-go": "plan", "aliyun-tokenplan": "plan",
  "stepfun-plan": "plan",        // 阶跃星辰 Step Plan：套餐额度只在控制台（控制台令牌）
  volcengine: "plan",            // 火山方舟：云账号（AccessKey），但口径是模型套餐 —— 用户明确归 Plan
  "tencent-codingplan": "plan",  // 以下 4 个只能进控制台看，也都是套餐
  "aliyun-bailian-plan": "plan", codebuddy: "plan",
  xiaomimimo: "plan",            // 小米 MiMo：官方接口套餐余量为主 + 账户余额，照 glm 混排进 Plan
  // 余额：充值余额 / 账户余额 / 中转站钱包
  deepseek: "balance", stepfun: "balance", moonshot: "balance", openrouter: "balance", "openai-admin": "balance",
  aliyun: "balance", tencent: "balance", siliconflow: "balance", sub2api: "balance", newapi: "balance",
};
// 查不到的 id 返回 undefined（调用处再兜底成 balance）；tests 里有用例逼着每个平台都显式归属，
// 免得新加平台时悄悄落到默认桶里没人发现。
export function bucketOf(defId) {
  return BUCKET_OF[defId];
}
export function defsSorted() {
  return ALL_PROVIDER_DEFS.slice().sort((a, b) => {
    const ga = GROUP_ORDER.indexOf(a.group), gb = GROUP_ORDER.indexOf(b.group);
    const sa = ga < 0 ? 99 : ga, sb = gb < 0 ? 99 : gb;
    return sa - sb || 0;
  });
}

// ─── 服务（缓存 / 并发 / 快照） ──────────────────────────────────────────────

export function createUpstreamQuotaService(d) {
  const {
    getConfig, saveConfig, listProfiles, getUsers = () => ({}),
    fetchImpl = fetch, now = () => Date.now(), log = console,
    loadCache = null, saveCache = null,
  } = d;

  const cache = new Map();     // id -> { fetchedAt, result }
  const inflight = new Map();  // id -> Promise

  // 启动时回填上次快照（进程重启后面板不至于一片空白，也避免立刻打上游）。
  try {
    const persisted = loadCache && loadCache();
    if (persisted && typeof persisted === "object") {
      for (const [id, v] of Object.entries(persisted)) {
        if (v && typeof v === "object" && v.result) cache.set(id, { fetchedAt: Number(v.fetchedAt) || 0, result: v.result });
      }
    }
  } catch (e) {
    log.warn(`[UpstreamQuota] 读取缓存失败: ${e.message}`);
  }

  function cfg() {
    return normalizeUpstreamQuotaConfig(getConfig().upstreamQuota);
  }

  // 方案列表 + **各自的成员密钥表**。listProfiles() 给的是脱敏视图（没有 users），
  // 而按成员取 Key 正是这里要的东西，所以从 config.profiles 里把 users 合并回来。
  function profilesWithKeys() {
    const raw = (getConfig() || {}).profiles || {};
    return (listProfiles() || []).map((p) => ({
      ...p,
      upstream: p.upstream || (raw[p.name] && raw[p.name].upstream) || "",
      users: (raw[p.name] && raw[p.name].users) || {},
    }));
  }

  function persistCache() {
    if (!saveCache) return;
    try {
      const obj = {};
      for (const [id, v] of cache) obj[id] = { fetchedAt: v.fetchedAt, result: v.result };
      saveCache(obj);
    } catch (e) {
      log.warn(`[UpstreamQuota] 写入缓存失败: ${e.message}`);
    }
  }

  // 一个实例 = 一张卡片：普通平台是 def 自己；中转站型（multiInstance）每个站点一个实例。
  // 实例 id 用 `${类型}:${站点key}`（如 sub2api:lemon）—— 缓存、单查、告警都按这个 id 走。
  function instancesOf(c) {
    const out = [];
    const profiles = profilesWithKeys();
    for (const def of defsSorted()) {
      if (def.multiInstance) {
        for (const s of (c.sites || [])) {
          if (s.type !== def.id) continue;
          // profileOnly 型（Sub2API）：方案就是凭据来源，卡片名沿用方案名。
          const prof = def.profileOnly && s.profileSuffix
            ? profiles.find((p) => p.suffix === s.profileSuffix) || null : null;
          out.push({ id: `${def.id}:${s.key}`, def, pc: s, name: (prof && prof.name) || s.label || def.name, siteKey: s.key });
        }
      } else {
        const pc = c.providers[def.id] || {};
        out.push({ id: def.id, def, pc, name: pc.label || def.name, siteKey: "" });
      }
    }
    return out;
  }
  function instanceById(c, id) {
    return instancesOf(c).find((x) => x.id === id) || null;
  }

  // 云账号型平台的 AK/SK 解析：本平台自己填的优先，没填就复用同厂商已填好的那一份
  // （阿里云的「账户余额」「百炼 Token Plan」「百炼 Coding Plan」常共用同一组 AK/SK），
  // 省得让用户把同一串密钥抄两遍。
  function resolveAccessKeyCreds(def, c, pc) {
    let ak = String((pc.extra && pc.extra.accessKeyId) || "").trim();
    let sk = String((pc.extra && pc.extra.accessKeySecret) || "").trim();
    let extra = pc.extra || {};
    let source = "AccessKey";
    if (!ak || !sk) {
      const vendor = String(def.id).split("-")[0];
      const extraOf = (d) => (c.providers[d.id] && c.providers[d.id].extra) || {};
      const filled = (d) => {
        const ex = extraOf(d);
        return !!String(ex.accessKeyId || "").trim() && !!String(ex.accessKeySecret || "").trim();
      };
      // vendor 用 id 的第一段（`aliyun-account` / `aliyun-tokenplan` / `aliyun-bailian-plan`
      // 都是 `aliyun`），同一家云厂商先找，找不到再退到任意一份填好的。
      const others = ALL_PROVIDER_DEFS.filter((d) => d.credential === "accessKey" && d.id !== def.id);
      const donor = others.find((d) => d.id.split("-")[0] === vendor && filled(d)) || others.find(filled);
      if (donor) {
        const ex = extraOf(donor);
        ak = String(ex.accessKeyId || "").trim();
        sk = String(ex.accessKeySecret || "").trim();
        // 本平台自己填过的 extra 优先（例如 region、接入点）。
        extra = { ...ex, ...(pc.extra || {}) };
        source = `复用「${donor.name}」的 AccessKey`;
      }
    }
    return { ak, sk, extra, source };
  }

  // 单个平台：凭据 → 请求 → 解析；任何异常都收敛成 { ok:false, error }。
  async function queryOne(def, c, { timeoutMs, pc: pcOverride }) {
    const cred = { key: "", source: "", accessKeyId: "", accessKeySecret: "", extra: {} };
    const pc = pcOverride || c.providers[def.id] || {};
    const profiles = profilesWithKeys();
    // 云账号型的 AK/SK 必须在 precheck 之前解析：akOptional 的平台（阿里云百炼的两张卡）
    // 没有 AK/SK 也能靠「控制台令牌」跑，precheck 得知道到底有没有 AK/SK 可用，
    // 否则「复用同厂商密钥」的用户会被误判成「未配置」。
    const akResolved = def.credential === "accessKey" ? resolveAccessKeyCreds(def, c, pc) : null;
    // 凭据全在 extraFields 里的适配器：没填就是「未配置」，不用发一次注定失败的请求。
    if (typeof def.precheck === "function") {
      const why = def.precheck(pc, akResolved
        ? { accessKeyId: akResolved.ak, accessKeySecret: akResolved.sk }
        : {});
      if (why) return { ok: false, error: why, configured: false };
    }
    // 站点型平台（Sub2API / NewAPI）：地址优先用「接入点覆盖」，空则用所选方案的 upstream 去掉
    // 协议尾段（/v1、/apps/anthropic、/api/coding/v3 …）当站点根，再拼各自的接口路径。
    let cfg = pc;
    if (def.siteFromProfile && !String(pc.baseUrl || "").trim()) {
      const prof = profiles.find((p) => p.suffix === pc.profileSuffix)
        || profiles.find((p) => p.name === pc.profileSuffix);
      const derived = prof ? siteBaseFromUpstream(prof.upstream) : "";
      if (derived) cfg = { ...pc, baseUrl: derived };
    }
    if (def.credential === "apiKey") {
      // profileOnly 型（Sub2API）：方案是必选项，没选就直说 —— 否则会漏出「方案「」不存在」这种空名字。
      if (def.profileOnly && !String(pc.profileSuffix || "").trim() && !String(pc.baseUrl || "").trim()) {
        return { ok: false, error: "先选一个中转站方案（地址与 Key 都从方案来）", configured: false };
      }
      // matchHosts 在**平台定义**上，不在用户配置里 —— 少了这一层，「自动」模式
      // 永远匹配不到方案主机名，表现成所有平台都报「没有找到可用的方案密钥」。
      const resolved = resolveApiKey({ ...cfg, matchHosts: def.matchHosts || [] }, profiles, getUsers());
      if (resolved.error) {
        // 本机登录凭据兜底（OpenCode Go）：机器上已经在用那个 CLI 的话，不必再手抄一份 Key。
        const local = def.localKey ? readLocalKey(def.localKey) : "";
        if (!local) return { ok: false, error: resolved.error, configured: false };
        cred.key = local;
        cred.source = (def.localKey && def.localKey.label) || "本机登录凭据";
      } else {
        cred.key = resolved.key;
        cred.source = resolved.source;
      }
    } else if (def.credential === "accessKey") {
      const { ak, sk, extra, source } = akResolved;
      // akOptional：没有 AK/SK 也让适配器自己跑一遍。阿里云百炼的两张卡就是这种 ——
      // 个人版只认「控制台令牌」，AK/SK 只是服务器上自动换取 / 续期令牌的备用路径；
      // 两条路都不通时，由适配器的 precheck / run 给出人话，而不是在这里一刀切成「未配置」。
      if ((!ak || !sk) && !def.akOptional) {
        return { ok: false, error: "未配置 AccessKey ID / Secret", configured: false };
      }
      cred.accessKeyId = ak;
      cred.accessKeySecret = sk;
      cred.extra = extra;
      // 没有 AK/SK 时不要把来源标成「AccessKey」，否则卡片上会写一句假的凭据来源。
      cred.source = (ak && sk) ? source : "";
    }
    const startedAt = now();
    try {
      const res = await def.run({ cred, cfg, timeoutMs, fetchImpl, now: now(), profiles: listProfiles() });
      const items = (res && res.items) || [];
      return {
        // credSource：适配器自己最清楚这次用的是哪份凭据（百炼两张卡会用「控制台令牌」，
        // 它可能来自一键授权、本机 CLI，或 AK/SK 自动换取）——它说了就以它为准，
        // 否则才回落到「凭据怎么解析出来的」（apiKey 方案 / AccessKey 复用）。
        ok: true, configured: true, items, warnings: (res && res.warnings) || [],
        credSource: (res && res.credSource) || cred.source,
        usedAccessKey: !!(cred.accessKeyId && cred.accessKeySecret),
        // 套餐本身的信息（规格 / 到期 / 剩余天数）：只有给得出的平台才有，展示层原样透传
        plan: (res && res.plan && typeof res.plan === "object") ? res.plan : null,
        latencyMs: now() - startedAt,
      };
    } catch (e) {
      return {
        ok: false,
        // 凭据是齐的，只是这次请求失败 —— 卡片要标成「查询失败」而不是「未配置」。
        configured: true,
        error: e && e.name === "AbortError" ? `请求超时（${timeoutMs}ms）` : (e && e.message) || String(e),
        credSource: cred.source, usedAccessKey: !!(cred.accessKeyId && cred.accessKeySecret),
        latencyMs: now() - startedAt,
      };
    }
  }

  async function refreshOne(inst, c, { force }) {
    const ttl = c.cacheSeconds * 1000;
    const hit = cache.get(inst.id);
    if (!force && hit && ttl > 0 && now() - hit.fetchedAt < ttl) {
      return { ...hit.result, fromCache: true };
    }
    if (inflight.has(inst.id)) return inflight.get(inst.id);
    const p = (async () => {
      const r = await queryOne(inst.def, c, { timeoutMs: c.timeoutMs, pc: inst.pc });
      const result = { ...r, fetchedAt: now() };
      if (r.ok) cache.set(inst.id, { fetchedAt: result.fetchedAt, result });
      else if (hit) { // 失败不清空上一次的好数据：面板继续显示旧值并标注是旧的。
        // ok 必须显式翻成 false —— 否则卡片会顶着「正常」的绿标、下面却挂一条错误，
        // 管理员看到的第一眼是绿的（这里踩过：旧 result 的 ok:true 被 ...hit.result 带过来了）。
        return { ...hit.result, ok: false, fromCache: true, stale: true, error: r.error, fetchedAt: hit.fetchedAt };
      }
      return result;
    })().finally(() => inflight.delete(inst.id));
    inflight.set(inst.id, p);
    return p;
  }

  // 并发度限制：平台多起来后一口气打十几个上游容易被风控，也会拖慢首屏。
  async function mapLimit(list, limit, fn) {
    const out = new Array(list.length);
    let i = 0;
    const workers = new Array(Math.min(limit, list.length)).fill(0).map(async () => {
      while (true) {
        const idx = i++;
        if (idx >= list.length) return;
        out[idx] = await fn(list[idx], idx);
      }
    });
    await Promise.all(workers);
    return out;
  }

  async function snapshot({ force = false, ids = null } = {}) {
    const c = cfg();
    if (!c.enabled) return { enabled: false, generatedAt: now(), providers: [], summary: emptySummary() };
    const all = instancesOf(c);
    // ids 可以是实例 id（sub2api:lemon），也可以是平台 id（sub2api = 它下面所有站点）。
    const list = ids ? all.filter((x) => ids.includes(x.id) || ids.includes(x.def.id)) : all;
    const results = await mapLimit(list, 4, async (inst) => {
      if (inst.pc.enabled === false) return { inst, skipped: true };
      if (inst.def.manualOnly) return { inst, manualOnly: true };
      const r = await refreshOne(inst, c, { force });
      return { inst, ...r };
    });
    if (results.some((r) => r.inst && !r.skipped && !r.manualOnly)) persistCache();

    const providers = results.map((r) => shapeProvider(r.inst, c, r));
    return {
      enabled: true,
      generatedAt: now(),
      alertPercent: c.alertPercent,
      // 面板分段用 buckets（plan / balance 两桶）；groups 是设置页那 5 个分组，面板不用。
      buckets: BUCKET_ORDER.filter((b) => providers.some((p) => p.bucket === b)),
      providers,
      summary: summarize(providers, c.alertPercent),
    };
  }

  function shapeProvider(inst, c, r) {
    const def = inst.def;
    const pc = inst.pc || {};
    const isBalance = (it) => it.kind === "balance";
    const depletedOf = (it) => (isBalance(it)
      ? (num(it.remaining) !== null && num(it.remaining) <= 0)
      : (num(it.percent) !== null && num(it.percent) >= c.alertPercent));
    // 套餐平台的「余额 0」不是告警。
    // 订阅制平台（智谱 Coding Plan、火山方舟 Agent Plan…）用量走套餐窗口，账户余额天然是
    // 0 —— 它只是「这个平台不按余额计费」。只要套餐窗口还没到告警线，余额为 0 就只算说明，
    // 不该把卡片标成「额度告警」（用户明确要求过）。反过来说：窗口都打满了、余额也是 0，
    // 那就是真的一分额度都没有了，照旧报警；纯余额型平台（没有套餐窗口）行为完全不变。
    const windows = (r.items || []).filter((it) => !isBalance(it));
    const planCovered = windows.length > 0 && !windows.some(depletedOf);
    const items = (r.items || []).map((it) => {
      const copy = { ...it };
      if (planCovered && isBalance(copy) && depletedOf(copy)) copy.coveredByPlan = true;
      return copy;
    });
    const alerts = items.filter((it) => depletedOf(it) && !it.coveredByPlan);
    // 套餐本身的信息（规格 / 到期时间 / 剩余天数）：只有少数平台的接口给（阿里云百炼个人版
    // 的控制台订阅接口、团队版 GetSubscriptionStats），给不出来就是 null，卡片不渲染那一行。
    const plan = (r.plan && typeof r.plan === "object")
      ? {
        name: String(r.plan.name || ""),
        status: String(r.plan.status || ""),
        startAt: num(r.plan.startAt),
        endAt: num(r.plan.endAt),
        remainingDays: num(r.plan.remainingDays),
        autoRenew: r.plan.autoRenew === true ? true : (r.plan.autoRenew === false ? false : null),
      }
      : null;
    return {
      // 中转站型平台的 id 是「类型:站点key」——设置页的行、面板的卡片、单查接口都认这一个 id。
      id: inst.id,
      type: def.id,
      siteKey: inst.siteKey || "",
      name: inst.name,
      group: def.group,
      // 面板上的桶（plan / balance）——「上游额度」面板只按它分两段。
      bucket: bucketOf(def.id) || "balance",
      credential: def.credential,
      manualOnly: !!def.manualOnly,
      experimental: !!def.experimental,
      enabled: pc.enabled !== false,
      // configured 是查询层显式给的判定（凭据齐不齐），不在展示层靠错误文案猜 ——
      // 之前用 /未配置/ 正则猜，把「自动模式找不到匹配的方案密钥」误判成已配置，
      // 卡片于是显示成「查询失败」而不是「未配置 + 怎么配」。
      configured: r.configured !== undefined ? !!r.configured : !!r.ok,
      keySource: pc.keySource,
      // 凭据来源：查询层给的优先；accessKey 型且真的解析到了 AK/SK 才回落到通用文案
      // （akOptional 的平台上「没填 AK/SK、只靠控制台令牌」是正常状态，不该写「凭据：AccessKey」）。
      credLabel: r.credSource || (def.credential === "accessKey" && r.usedAccessKey ? "AccessKey" : ""),
      ok: !!r.ok,
      skipped: !!r.skipped,
      items,
      plan,
      error: r.error || "",
      warnings: r.warnings || [],
      stale: !!r.stale,
      fromCache: !!r.fromCache,
      fetchedAt: r.fetchedAt || 0,
      latencyMs: r.latencyMs || 0,
      alert: alerts.length > 0,
      consoleUrl: def.consoleUrl || "",
      docsUrl: def.docsUrl || "",
      note: def.note || "",
      fields: def.fields || [],
      extraFields: def.extraFields || [],
    };
  }

  function summarize(providers, alertPercent) {
    const active = providers.filter((p) => !p.manualOnly);
    return {
      total: providers.length,
      configured: active.filter((p) => p.configured).length,
      ok: active.filter((p) => p.ok).length,
      failed: active.filter((p) => !p.ok && p.configured).length,
      alerts: active.filter((p) => p.alert).length,
      unconfigured: active.filter((p) => !p.configured).length,
      alertPercent,
    };
  }
  function emptySummary() {
    return { total: 0, configured: 0, ok: 0, failed: 0, alerts: 0, unconfigured: 0, alertPercent: 0 };
  }

  // 单个平台详情（设置页展开时用，可强制刷新）
  async function providerSnapshot(id, { force = true } = {}) {
    const c = cfg();
    const inst = instanceById(c, id);
    if (!inst) throw new Error(`未知平台: ${id}`);
    if (inst.def.manualOnly) {
      return shapeProvider(inst, c, { manualOnly: true });
    }
    const r = await refreshOne(inst, c, { force });
    return shapeProvider(inst, c, r);
  }

  // 保存：整体替换（归一化后写回 config.upstreamQuota），并清掉被改动实例的缓存。
  function save(raw) {
    const next = normalizeUpstreamQuotaConfig(raw);
    const prev = normalizeUpstreamQuotaConfig(getConfig().upstreamQuota);
    // 逐实例比较：改过的（含新增 / 删除的站点）清缓存，没动的留着（下次打开面板还是秒回）。
    const sig = (c) => new Map(instancesOf(c).map((x) => [x.id, JSON.stringify(x.pc)]));
    const before = sig(prev);
    const after = sig(next);
    for (const [id, v] of after) if (before.get(id) !== v) cache.delete(id);
    for (const id of before.keys()) if (!after.has(id)) cache.delete(id);
    const cfgObj = getConfig();
    // 保留未识别的历史字段（前向兼容：别的版本写入的未知键不因本页保存而丢失）
    const merged = { ...(cfgObj.upstreamQuota || {}), ...next };
    cfgObj.upstreamQuota = merged;
    if (saveConfig) saveConfig(cfgObj);
    return next;
  }

  // 自动刷新：由 server 每分钟 tick 一次，到点才真正发请求。
  let lastAutoAt = 0;
  async function tick() {
    const c = cfg();
    if (!c.enabled || !c.autoRefreshMinutes) return null;
    const interval = c.autoRefreshMinutes * 60e3;
    if (now() - lastAutoAt < interval) return null;
    lastAutoAt = now();
    try {
      return await snapshot({ force: true });
    } catch (e) {
      log.warn(`[UpstreamQuota] 自动刷新失败: ${e.message}`);
      return null;
    }
  }

  function clearCache(id = null) {
    if (id) cache.delete(id);
    else cache.clear();
    persistCache();
  }

  // 设置页要用「平台目录」（名称 / 分组 / 输入框 / 说明），与平台是否配置无关；
  // 只给元数据 + 归一化后的配置 —— 凭据字段照旧明文交给设置页（该页本身有后台密码门，
  // 与 SMTP 密码 / webhook 密钥同一套逻辑，管理员要能核对粘贴进去的值）。
  function catalog() {
    return defsSorted().map((def) => ({
      id: def.id, name: def.name, group: def.group, bucket: bucketOf(def.id) || "balance", credential: def.credential,
      manualOnly: !!def.manualOnly, experimental: !!def.experimental,
      // 中转站型（Sub2API / NewAPI）：设置页按「一个类型一段，段里可以加多个站点」渲染，
      // 不再渲染成一行；它们的配置在 config.sites[] 里，不在 config.providers[id] 里。
      multiInstance: !!def.multiInstance,
      matchHosts: def.matchHosts || [], fields: def.fields || [], extraFields: def.extraFields || [],
      // 站点型平台（Sub2API / NewAPI）：设置页要显示「方案」下拉（带出站点地址）；
      // 管理面令牌型（NewAPI）不给「凭据来源」下拉；localKey 型（OpenCode Go）提示本机凭据兜底。
      siteFromProfile: !!def.siteFromProfile, tokenCredential: !!def.tokenCredential,
      profileOnly: !!def.profileOnly,
      defaultKeySource: def.defaultKeySource || (def.credential === "none" ? "inline" : "auto"),
      localKey: def.localKey ? { label: def.localKey.label || "" } : null,
      consoleUrl: def.consoleUrl || "", docsUrl: def.docsUrl || "", note: def.note || "",
    }));
  }

  return { cfg, catalog, snapshot, providerSnapshot, save, tick, clearCache, defs: allProviderDefs };
}
