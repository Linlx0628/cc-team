// lib/proxy-core.mjs —— API 代理核心: 入站请求分类与前置校验(鉴权限额/并发/限流)、候选方案
// 排序与故障转移、上游转发(非流式与流式两条路径)、上游用量与请求日志记账、工具 pattern 被
// 上游拒绝时的即时自愈、图片桥接接入点。从 server.mjs 抽出(零缩进逐字搬移)。
// 依赖经 createProxyCore 工厂注入; 客户端断开/退避/上游路径等助手与 node 内置直接 import。
// 正文唯一改动: 两处 `_rt || rt` 改为 `_rt || d.rt` —— rt 是 server 侧会被重新赋值的模块级
// let, 工厂解构会在创建时快照住旧值, 走 d.rt(getter)才与搬移前「调用时取当前值」一致。

import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import { addClientAbortListener, buildUpstreamPath, classifyRequestTurn, createClientAbortState, createUploadBudget, getApiKey, isClientAbortError, jitter, makeClientAbortError, markClientAborted, noteUploadBudget, setActiveUpstreamRequest, sleepWithClientAbort, throwIfClientAborted, uploadBudgetExceeded } from "./proxy-helpers.mjs";
import { translateCompactionInputItems } from "./compact-bridge.mjs";
import { tryThinkingPassbackSelfHeal } from "./thinking-passback.mjs";
import { injectEmptyInputPlaceholder, tryEmptyInputSelfHeal } from "./empty-input-compat.mjs";
import { looksLikeEncodingRejection, noteEncodingRejection, noteEncodingSuccess, prepareUpstreamBody } from "./upstream-gzip.mjs";

export function createProxyCore(d) {
  const {
    RateLimitedError,
    acquireProfileInflight,
    applyStickyReorder,
    attachRequestLogger,
    borrowProfileRealKey,
    canUseProfile,
    checkAndRecordRate,
    checkIpRateLimit,
    checkModelAllowed,
    checkPointBudget,
    checkProfilePointLimit,
    checkTokenQuota,
    classifyInboundPath,
    classifyRateLimit,
    config,
    deleteStickyProfile,
    extractClientSignal,
    extractSessionSignal,
    gProxy,
    getAvailableDefaultProfiles,
    getAvailableResponsesProfiles,
    getClientIp,
    getRateLimitInfo,
    getPreferredProfileCandidate,
    getPreferredProfileSuffix,
    getRealKey,
    getStickyProfile,
    getUserName,
    handleLocalModelsRequest,
    isRateLimited,
    isSuperUser,
    markRateLimited,
    maskAuditKey,
    mergeUsageCounters,
    modelNotAllowedMessage,
    noteFailoverServed,
    noteGroupSwitch,
    resolveRequestGroup,
    notifierApi,
    parseRetryAfterMs,
    port,
    pointsErrorDetail,
    pointsExceededMessage,
    profilePointsErrorDetail,
    profilePointsExceededMessage,
    productionEnabled,
    productionTracker,
    quotaErrorDetail,
    quotaExceededMessage,
    readBody,
    recordError,
    recordUsage,
    releaseConcurrency,
    releaseProfileInflight,
    resolveModel,
    resolveProfile,
    resolveResponsesProfile,
    resolveUserKey,
    sanitizeJson,
    secondsUntilNextCnMidnight,
    sendOpenAiError,
    sendUpstream,
    setStickyProfile,
    toolPatternApi,
    tryAcquireConcurrency,
    unsupportedInboundMessage,
    usageHasTokens,
    userHasUsableGroupProfile,
    visionApi,
  } = d;

function proxyRequest(req, res) {
  // Correlation tag: concurrent clients (Claude Code + Codex) interleave their log
  // lines in one console; every line of a request carries the same tag so the
  // interleaving can be undone by eye. Short on purpose — 2 bytes of hex.
  const reqTag = "#" + crypto.randomBytes(2).toString("hex");
  const inbound = classifyInboundPath(req.url, req.method);
  if (inbound.kind === "unsupported") {
    sendOpenAiError(res, 404, "unsupported_endpoint", unsupportedInboundMessage(inbound.reason));
    return;
  }
  if (inbound.kind === "models") {
    handleLocalModelsRequest(req, res, inbound);
    return;
  }

  // Resolve which profile this request targets, scoped to the inbound protocol.
  const protocol = inbound.kind;
  const resolvedProfile = protocol === "responses"
    ? resolveResponsesProfile(inbound, req.url)
    : resolveProfile(req.url);
  if (resolvedProfile.noResponsesProfile) {
    sendOpenAiError(res, 503, "no_responses_profile", "No responses profile configured yet. Create one in Settings to use Codex.");
    return;
  }
  if (resolvedProfile.error) {
    if (protocol === "responses") {
      sendOpenAiError(res, 404, "invalid_request", resolvedProfile.error);
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: resolvedProfile.error }));
    }
    return;
  }
  const { suffix, runtime, strippedUrl } = resolvedProfile;
  if (!runtime) {
    if (protocol === "responses") {
      sendOpenAiError(res, 503, "no_responses_profile", "No responses profile configured yet. Create one in Settings to use Codex.");
    } else {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "No configured proxy profile. Open Settings to configure an Anthropic upstream." }));
    }
    return;
  }
  const apiKey = getApiKey(req);

  // Request log: attach as soon as the user context exists so every
  // user-visible outcome below (403/429/5xx/proxied traffic) is captured.
  // The readBody callback enriches the holder with model / source / profile.
  const reqLog = {
    start: Date.now(),
    user: getUserName(apiKey, runtime),
    key: maskAuditKey(apiKey),
    ip: getClientIp(req),
    proto: protocol,
    src: "",
    model: "",
    profile: "",
    // 客户端维度。client 是解析出的标识(展示用),ua 是原文 —— 留着是为了日后排查
    // 没见过的客户端:只有 UA 原文才看得出该往 CLIENT_LABELS 里补什么。
    // 日志只保 30 天且不入库,原文 UA 落在这里可接受。
    client: extractClientSignal(req.headers),
    userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 256) : "",
  };

  // Cross-protocol guard: an Anthropic-protocol request must never be served by
  // a responses profile, even via direct suffix access (and vice versa above).
  if (protocol === "anthropic" && runtime.protocol !== "anthropic") {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: `方案 "${runtime.profileName}" 是 Responses(Codex) 方案，不能通过 /v1/messages 访问。请通过 /v1/responses 或 /${suffix}/v1/responses 使用。` }));
    recordError(apiKey, 400, `cross_protocol: /${suffix} Responses 方案收到 /v1/messages 请求`, req.url, "unknown", suffix, runtime);
    console.log(`${reqTag} [拦截] ${getUserName(apiKey, runtime)} 跨协议访问被拒 /${suffix} 是 Responses 方案`);
    return;
  }

  // Reject non-API requests (browser favicon, Chrome DevTools, etc.) before any group check.
  // These requests carry no auth header (apiKey === "unknown") and would otherwise be mis-logged
  // as "直连被拒" when the path falls through to a default-runtime group member.
  if (apiKey === "unknown") {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
    return;
  }

  // Group members (default-profile-group with ≥2 entries) are reachable only via the
  // protocol's /v1 entry, which fails over across the group. Reject direct /<suffix>/...
  // access so users can't bypass failover to pin an expensive on-demand profile.
  // Super users (global user superUser=true) are exempt and may direct-connect any profile.
  // 调度组的成员同样在守卫范围内：判定集合是本协议**基础组与全部命名组的并集**。
  // 否则一个只出现在调度组里的方案可以带后缀直连，绕过「不许绕开 failover 直连贵方案」。
  // 并集是严格超集 —— 严格了，不放宽任何既有情形。启用条件（任一组 ≥2 人）因此也是
  // 有意的行为扩大：多成员组存在就意味着有 failover 可绕。逃生门是 restrictGroupSuffix=false。
  // 第二个逃生门是方案级 allowDirectConnect（lib/pages.mjs 方案表单勾选框），且**仅对
  // 点数计费成员生效**：额度池成员一律走组调度。设计动机：点数成员的「首选」每协议
  // 只有一槽，多个 Agent 工具各钉一个方案时不够用，后缀直连是第二入口；额度池成员
  // 没有首选机制，也没有「钉方案」的计费理由，保持吃 failover。直连仍受 canUseProfile
  // （必须分配真实 Key）、协议匹配与点数计费准入约束，failover 对其余方案照旧。
  //
  // 用户级周期点数预算：一次请求只判一次，和候选方案无关。提前到守卫前算（守卫需要
  // 知道请求者是否点数计费才能裁决 allowDirectConnect 豁免）；耗尽时的 429 拦截仍在
  // 构建候选之后，不进入 failover；也用来拦截「直连未开放点数计费的方案」。
  let pointsBudget = { enabled: false, allowed: true };
  try {
    pointsBudget = checkPointBudget(apiKey);
  } catch (err) {
    // 点数判定异常不应把请求变成 500；记日志后按未启用处理，保持既有代理路径。
    console.error(`[POINTS] checkPointBudget failed for ${apiKey.slice(0, 8)}****: ${err.message}`);
  }
  const dpg = protocol === "responses"
    ? (Array.isArray(config.responsesProfileGroup) ? config.responsesProfileGroup : [])
    : (Array.isArray(config.defaultProfileGroup) ? config.defaultProfileGroup : []);
  const groupNames = new Set(dpg);
  let anyGroupHasFailover = dpg.length >= 2;
  // 分桶存储：只扫**本协议**的桶。扁平表时代这里是全表扫描，改成分桶后若还遍历
  // 顶层会拿到两个桶对象（没有 members），全部被跳过 → 直连限制静默失效。
  for (const g of Object.values((config.scheduleGroups || {})[protocol] || {})) {
    if (!g || typeof g !== "object" || g.protocol !== protocol || !Array.isArray(g.members)) continue;
    for (const m of g.members) {
      if (typeof m === "string" && m) groupNames.add(m);
    }
    if (g.members.length >= 2) anyGroupHasFailover = true;
  }
  const groupEntryPath = protocol === "responses" ? "/v1/responses" : "/v1/messages";
  if (config.restrictGroupSuffix !== false && anyGroupHasFailover && !isSuperUser(apiKey, runtime) && !(runtime.allowDirectConnect && pointsBudget.enabled) && !resolvedProfile.isDefaultEntry && groupNames.has(runtime.profileName)) {
    if (protocol === "responses") {
      sendOpenAiError(res, 403, "group_member_restricted", `方案 "${runtime.profileName}" 是 Responses 方案组成员，请通过 /v1/responses 入口使用（系统按 failover 顺序自动调度）。`);
    } else {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        type: "error",
        error: {
          type: "group_member_restricted",
          message: `方案 "${runtime.profileName}" 是默认方案组成员，请通过 /v1 入口使用（系统按 failover 顺序自动调度）。`
        },
        hint: "Use /v1/messages instead."
      }));
    }
    recordError(apiKey, 403, `group_member_restricted: /${suffix} 直连被拒，引导走 ${groupEntryPath}`, req.url, "unknown", suffix, runtime);
    console.log(`${reqTag} [拦截] ${getUserName(apiKey, runtime)} 直连组内方案 /${suffix} 被拒 → 引导 ${groupEntryPath}`);
    return;
  }

  const proxyStartTime = Date.now();
  let proxyPhase = "init";
  const clientState = createClientAbortState();
  clientState.tag = reqTag;
  clientState.reqLog = reqLog;
  attachRequestLogger(res, clientState, reqLog);

  // 出网观测:下行字节在 res 的出口处统一计数 —— 包装 write/end 一处埋点,覆盖流式
  // chunk/prelude/错误缓冲与 JSON 整包所有写点,后续新增写点也自动纳入。计数是应用层
  // 字节(不含响应头);res.write 返回值原样透传,不影响背压语义。
  clientState.egress = { up: 0, dn: 0, att: 0 };
  clientState.uploadBudget = createUploadBudget(gProxy);
  {
    const rawWrite = res.write.bind(res);
    const rawEnd = res.end.bind(res);
    const byteLen = (chunk) => {
      if (typeof chunk === "string") return Buffer.byteLength(chunk);
      if (Buffer.isBuffer(chunk)) return chunk.length;
      return 0;   // res.end(cb) 只传回调等形态
    };
    res.write = (chunk, ...rest) => {
      clientState.egress.dn += byteLen(chunk);
      return rawWrite(chunk, ...rest);
    };
    res.end = (chunk, ...rest) => {
      clientState.egress.dn += byteLen(chunk);
      return rawEnd(chunk, ...rest);
    };
  }

  // Global IP rate limit
  const clientIp = getClientIp(req);
  if (!checkIpRateLimit(clientIp)) {
    if (protocol === "responses") sendOpenAiError(res, 429, "ip_rate_limit_exceeded", "IP rate limit exceeded. Please slow down.", { "Retry-After": "60" });
    else {
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
      res.end(JSON.stringify({ error: "IP rate limit exceeded. Please slow down.", type: "ip_rate_limit_exceeded" }));
    }
    recordError(apiKey, 429, `ip_rate_limit_exceeded: ${clientIp}`, req.url, "unknown", suffix, runtime);
    return;
  }

  req.on("error", (err) => {
    console.error(`${reqTag} [Socket] 客户端请求错误 phase=${proxyPhase} elapsed=${Date.now() - proxyStartTime}ms user=${getUserName(apiKey, runtime)} err=${err.message}`);
  });
  res.on("error", (err) => {
    console.error(`${reqTag} [Socket] 客户端响应错误 phase=${proxyPhase} elapsed=${Date.now() - proxyStartTime}ms user=${getUserName(apiKey, runtime)} err=${err.message}`);
    markClientAborted(clientState, "response-error");
  });
  req.on("aborted", () => {
    if (!res.writableEnded) {
      markClientAborted(clientState, "request-aborted");
      console.log(`${reqTag} [Socket] 客户端提前断开 phase=${proxyPhase} elapsed=${Date.now() - proxyStartTime}ms user=${getUserName(apiKey, runtime)} reason=request-aborted`);
    }
  });
  res.on("close", () => {
    if (!res.writableEnded) {
      markClientAborted(clientState, "response-closed");
      console.log(`${reqTag} [Socket] 客户端提前断开 phase=${proxyPhase} elapsed=${Date.now() - proxyStartTime}ms user=${getUserName(apiKey, runtime)} reason=response-closed`);
    }
  });


  const userKey = resolveUserKey(apiKey, runtime);
  const targetUrl = strippedUrl || req.url;

  // 生效组在门口就解析一次（原来在 readBody 回调里才解析）：early gate 的宽门和后面的
  // 候选构建、粘性判定、failover 审计必须看到同一个组头。非默认入口没有生效组，恒为 null。
  const effectiveGroup = resolvedProfile.isDefaultEntry ? resolveRequestGroup(protocol) : null;

  // Reject unknown API keys and users not assigned to this profile before any upstream work.
  // 默认入口放宽：组头对该用户不可用 ≠ 拒绝 —— 用户只给部分方案配真实 Key 是常态，
  // 生效组里只要还有他能用的方案就放行进门，候选构建会自动跳过无权成员。
  // 只有整个生效组没有一个他能用的方案才拦下；此时 reason 若是「不允许用方案 X」要
  // 改说成「组里没有你可用的方案」，不然用户会以为只是组头那一个方案的问题。
  const earlyAccess = canUseProfile(apiKey, runtime);
  const wideGatePass = !earlyAccess.allowed && effectiveGroup !== null
    && userHasUsableGroupProfile(apiKey, protocol, effectiveGroup.members);
  if (!earlyAccess.allowed && !wideGatePass) {
    let denyReason = earlyAccess.reason;
    if (effectiveGroup !== null && denyReason.startsWith("User is not allowed to use profile")) {
      denyReason = "当前入口的方案组里没有你可用的方案，请联系管理员为你的 Key 分配至少一个组内方案";
    }
    if (protocol === "responses") sendOpenAiError(res, 403, "forbidden", denyReason);
    else {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: denyReason }));
    }
    console.log(`[拦截] ${apiKey.slice(0, 8)}**** profile=${runtime.profileName} ${req.method} ${targetUrl} ${denyReason}`);
    return;
  }

  readBody(req, 50_000_000).then(async (body) => {
    proxyPhase = "body-read";
    let reqModel = "unknown";
    let reqSource = "用户请求";
    let originalModel = "unknown";
    let parsedBody = null;
    try {
      const parsed = parsedBody = sanitizeJson(JSON.parse(body.toString()));
      reqModel = parsed.model || "unknown";
      originalModel = reqModel;
      if (protocol === "responses") {
        // Responses input: a trailing tool-output item marks a tool-result turn.
        const items = Array.isArray(parsed.input) ? parsed.input : [];
        const lastItem = items[items.length - 1];
        if (lastItem && typeof lastItem === "object" &&
          (lastItem.type === "function_call_output" || lastItem.type === "custom_tool_call_output" || lastItem.type === "local_shell_call_output")) {
          reqSource = "工具调用";
        }
      } else {
        // Detect request source: user input vs tool result vs subagent
        const msgs = parsed.messages || [];
        const lastMsg = msgs[msgs.length - 1];
        if (lastMsg && lastMsg.role === "user") {
          const content = lastMsg.content;
          if (Array.isArray(content)) {
            const hasToolResult = content.some(b => b.type === "tool_result");
            const hasText = content.some(b => b.type === "text");
            if (hasToolResult && !hasText) reqSource = "工具调用";
            else if (hasToolResult && hasText) reqSource = "用户+工具";
          }
          const sys = typeof parsed.system === "string" ? parsed.system :
            Array.isArray(parsed.system) ? parsed.system.map(b => b.text || "").join(" ") : "";
          if (sys.includes("SUBAGENT_STOP")) {
            reqSource = "子代理";
          }
        }
      }
    } catch {}

    // Enrich the request log with what only the parsed body reveals.
    reqLog.model = originalModel;
    reqLog.src = reqSource;

    // Sticky-session signal for cache-affinity routing (group entries only).
    const sessionSignal = extractSessionSignal(protocol, req.headers, parsedBody);
    // 客户端标识。与协议无关,也不参与路由 —— 只透传给 recordUsage 记进客户端维度的表。
    // 这里算一次而不是在 recordUsage 里算:recordUsage 只看得到 apiKey/usage,拿不到 headers。
    const clientSignal = extractClientSignal(req.headers);
    // 请求轮次性质:Agent 客户端里用户发一条消息,后台会连续打多次 API(工具调用循环)。
    // 末条消息是工具结果 → 本次调用由循环引发("tool");是用户自然输入 → "user"。
    // 只用于明细页分类展示,不参与路由与计费。与 clientSignal 同理:只有这里有请求体。
    const turnKind = classifyRequestTurn(protocol, parsedBody);

    // 产出质量观测:纯观察旁路,setImmediate 不阻塞代理主路径,不改请求/响应字节。
    if (parsedBody && productionEnabled()) {
      const prodUser = resolveUserKey(apiKey, runtime);
      setImmediate(() => productionTracker.observe({
        protocol, userKey: prodUser, userName: getUserName(prodUser, runtime),
        profile: runtime?.profileName || "", model: originalModel,
        session: sessionSignal || "nosession", parsed: parsedBody,
      }));
    }

    // Save the pre-resolve body so each failover candidate can re-resolve the model
    // against its own modelAliases.
    const originalBody = body;

    if (pointsBudget.enabled && !pointsBudget.allowed) {
      const reqHost = req.headers.host || `localhost:${port}`;
      const usageUrl = `http://${reqHost}/usage/${apiKey}`;
      const retryAfter = pointsBudget.retryAfterSeconds || 60;
      const resetAt = new Date(Date.now() + retryAfter * 1000).toISOString();
      const detail = {
        usedPoints: pointsBudget.usedPoints,
        limitPoints: pointsBudget.budgetPoints,
        remainingPoints: pointsBudget.remainingPoints,
        overPoints: pointsBudget.overPoints,
        period: pointsBudget.period,
        periodStart: pointsBudget.periodStart,
        periodEnd: pointsBudget.periodEnd,
        exhausted: pointsBudget.exhausted,
      };
      if (protocol === "responses") {
        const message = pointsExceededMessage(pointsBudget, usageUrl);
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": String(retryAfter),
          "X-CC-Points-Reset": resetAt,
        });
        res.end(JSON.stringify({
          error: { code: "points_exceeded", type: "points_exceeded", message, points: detail, usageUrl },
        }));
      } else {
        res.writeHead(429, {
          "Content-Type": "application/json",
          "Retry-After": String(retryAfter),
          "X-CC-Points-Reset": resetAt,
        });
        res.end(JSON.stringify({
          type: "error",
          error: { type: "points_exceeded", message: pointsExceededMessage(pointsBudget, usageUrl), points: detail, usageUrl },
        }));
      }
      recordError(apiKey, 429, `${pointsErrorDetail(pointsBudget)}, retry in ${retryAfter}s`, req.url, reqModel, suffix, runtime);
      return;
    }
    // 显式后缀直连：点数模式下，未开放点数计费的方案不能被绕过。
    if (!resolvedProfile.isDefaultEntry && pointsBudget.enabled && runtime.pointsEligible === false) {
      const msg = "该方案未开放点数计费，不能通过点数预算使用。";
      if (protocol === "responses") sendOpenAiError(res, 403, "points_profile_not_allowed", msg);
      else {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: msg, type: "points_profile_not_allowed" }));
      }
      recordError(apiKey, 403, "points_profile_not_allowed: 该方案未开放点数计费", req.url, reqModel, suffix, runtime);
      return;
    }

    // Build the ordered candidate list. Default-group entries fail over across
    // the whole protocol-matched group; explicit /<suffix>/... requests stay pinned.
    // 生效组已在门口解析（见 early gate 宽门注释），这里复用同一个引用：门口、候选
    // 构建、粘性判定与 failover 审计看到的是同一个组头。
    const effectiveHead = effectiveGroup ? (effectiveGroup.members[0] || null) : null;
    let candidateList = resolvedProfile.isDefaultEntry
      ? (protocol === "responses"
        ? getAvailableResponsesProfiles(apiKey, effectiveGroup.members)
        : getAvailableDefaultProfiles(apiKey, effectiveGroup.members))
      : [{ name: runtime.profileName, suffix, runtime }];
    if (resolvedProfile.isDefaultEntry) {
      candidateList = applyStickyReorder(candidateList, getStickyProfile(protocol, userKey, sessionSignal));
      reqLog.group = effectiveGroup.groupName;
      reqLog.groupSource = effectiveGroup.source;
    }
    // 成员首选方案：手动选择是显式覆盖自动调度。选中后本请求只走该方案，
    // 不再回退到组内其他候选（用户要求：选中的方案不可用时必须报错，不能偷偷换方案）。
    let routeHeadName = effectiveHead;
    let preferredPinnedName = "";
    if (resolvedProfile.isDefaultEntry) {
      const preferredSuffix = getPreferredProfileSuffix(userKey, protocol);
      if (preferredSuffix) {
        const preferred = getPreferredProfileCandidate(apiKey, protocol);
        if (!preferred) {
          const msg = `你手动选择的方案「${preferredSuffix}」当前不可用（未分配、已删除或未开放点数计费）。请到「我的用量 → 概览 → 请求方案」改选其他方案，或联系管理员。`;
          if (protocol === "responses") sendOpenAiError(res, 409, "preferred_profile_unavailable", msg);
          else {
            res.writeHead(409, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: msg, type: "preferred_profile_unavailable" }));
          }
          recordError(apiKey, 409, `preferred_profile_unavailable: ${preferredSuffix}`, req.url, reqModel, suffix, runtime);
          return;
        }
        candidateList = [preferred];
        routeHeadName = preferred.name;
        preferredPinnedName = preferred.name;
      }
    }
    // If every default-group member is currently unavailable (all rate-limited / breaker
    // open / unauthorized), fall back to the resolved default so the normal error path runs.
    // 注意：这里回退到的是**基础组头**（resolveProfile 的默认入口初值），它可能根本不在生效组里。
    // 「规则组被换成基础组」是继承既有语义（宁可服务也不 429），本功能不改这条语义。
    // 留痕走 noteFailoverServed：审计里是一条 failover.switch，说清「生效组头不可用、由谁接手」。
    // 这里**不是** schedule.group_switch —— 生效组本身没变，变的只是这一次的实际服务方案，
    // 所以 lastServedGroup 的基线不该被这次兜底改写。
    if (candidateList.length === 0) {
      // 兜底只兜「组头他能用」的情形（典型：全组限流/熔断 —— 组头有他的真实 Key，兜过
      // 去走正常上游错误路径，宁可不 429）。组头他不可用（没配 Key）时绝不兜：兜过去
      // 只能把**虚拟 Key** 发往上游，上游回 401 伪装成「API 密钥无效」。走到这里说明
      // 宽门放行后，组里他有权的成员全被健康过滤掉了（限流/熔断/调度换组），明确回
      // 429 让客户端稍后重试。
      const fallbackAllowed = canUseProfile(apiKey, runtime).allowed
        && !(pointsBudget.enabled && runtime.pointsEligible === false);
      if (fallbackAllowed) {
        candidateList.push({ name: runtime.profileName, suffix, runtime });
      } else {
        const msg = "当前方案组里暂时没有你可用的方案（你被授权的成员都被限流或熔断），请稍后重试。";
        if (protocol === "responses") sendOpenAiError(res, 429, "no_usable_profile", msg, { "Retry-After": "60" });
        else {
          res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
          res.end(JSON.stringify({ error: msg, type: "no_usable_profile" }));
        }
        recordError(apiKey, 429, "no_usable_profile: 组内该用户可用的方案都被限流/熔断", req.url, reqModel, suffix, runtime);
        return;
      }
    }

    // Rate + concurrency are per-user, independent of which profile serves the request.
    if (!checkAndRecordRate(userKey)) {
      if (protocol === "responses") sendOpenAiError(res, 429, "rate_limit_exceeded", "Rate limit exceeded. Please slow down.", { "Retry-After": "60" });
      else {
        res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
        res.end(JSON.stringify({ error: "Rate limit exceeded. Please slow down.", type: "rate_limit_exceeded" }));
      }
      recordError(apiKey, 429, "rate_limit_exceeded", req.url, reqModel, suffix, runtime);
      return;
    }
    if (!tryAcquireConcurrency(userKey)) {
      if (protocol === "responses") sendOpenAiError(res, 429, "concurrency_exceeded", "Too many concurrent requests. Please try again later.", { "Retry-After": "1" });
      else {
        res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "1" });
        res.end(JSON.stringify({ error: "Too many concurrent requests. Please try again later.", type: "concurrency_exceeded" }));
      }
      recordError(apiKey, 429, "concurrency_exceeded", req.url, reqModel, suffix, runtime);
      return;
    }

    let lastFailure = null;   // { kind, status?, message?, runtime, suffix, quota?, err? }
    let served = false;
    let servedBy = null;      // profile that actually served (for sticky binding)
    try {
      for (let ci = 0; ci < candidateList.length; ci++) {
        const cand = candidateList[ci];
        const cruntime = cand.runtime;
        const csuffix = cand.suffix;
        const isLastCandidate = ci === candidateList.length - 1;

        // Per-candidate model resolution (each profile may map aliases differently).
        // 顺带做一次 compaction 回放翻译:客户端把上一轮压缩得到的 compaction 条目
        // 存进历史,后续轮次原样回放(见 lib/compact-bridge.mjs)——上游不认识该类型,
        // 换成带摘要原文的 message。两种改写合并成一次序列化。
        let cbody = originalBody;
        let creqModel = reqModel;
        try {
          const resolved = resolveModel(reqModel, cruntime);
          const parsed = JSON.parse(originalBody.toString());
          let dirty = false;
          if (resolved !== reqModel) { parsed.model = resolved; creqModel = resolved; dirty = true; }
          if (cruntime.protocol === "responses") {
            if (translateCompactionInputItems(parsed)) dirty = true;
            // sticky 已置位(该上游拒绝过空 input)→ 直接带占位发,不再吃一次 400 往返
            if (cruntime.requiresInputItems && injectEmptyInputPlaceholder(parsed)) dirty = true;
          }
          if (dirty) cbody = Buffer.from(JSON.stringify(parsed));
        } catch {}

        if (!checkModelAllowed(creqModel, cruntime)) {
          lastFailure = { kind: "model", status: 403, model: creqModel, originalModel, message: modelNotAllowedMessage(creqModel, cruntime), runtime: cruntime, suffix: csuffix };
          if (!isLastCandidate) continue;
          break;
        }

        // 手动首选可能指向一个已被限流的方案；正常组候选会被 getAvailable* 过滤掉，
        // 这里显式拦住，避免先打一次上游 429 才报错。
        if (isRateLimited(cand.name)) {
          const rl = getRateLimitInfo(cand.name) || { resumeAt: Date.now(), source: "upstream" };
          lastFailure = { kind: "rate-limit", status: 429, err: rl, runtime: cruntime, suffix: csuffix };
          break;
        }

        // Circuit breaker: skip an open upstream and try the next candidate (default
        // group entries are pre-filtered, so this mainly guards explicit /suffix/ use).
        if (!cruntime.breaker.allowRequest()) {
          lastFailure = { kind: "breaker", status: 503, runtime: cruntime, suffix: csuffix };
          if (!isLastCandidate) continue;
          break;
        }

        // creqModel is already resolved through this candidate's aliases, so the
        // quota figures (and any 429 copy) reflect the model that would actually
        // be billed — not the profile default.
        const quota = checkTokenQuota(apiKey, csuffix, cruntime, creqModel);
        if (!quota.allowed) {
          lastFailure = { kind: "quota", status: 429, quota, runtime: cruntime, suffix: csuffix };
          if (!isLastCandidate) continue;
          break;
        }

        // 方案级点数上限：只对点数成员生效。自动路由时跳过该方案继续试下一个；
        // 手动首选/显式 /后缀 是硬选择，直接报错，不拿别的方案顶替。
        const profilePoints = checkProfilePointLimit(apiKey, csuffix, cruntime);
        if (profilePoints.enabled && !profilePoints.allowed) {
          lastFailure = { kind: "profile_points", status: 429, profilePoints, runtime: cruntime, suffix: csuffix };
          if (!preferredPinnedName && resolvedProfile.isDefaultEntry && !isLastCandidate) continue;
          break;
        }

        try {
          proxyPhase = "upstream-connect";
          let realKey = getRealKey(apiKey, cruntime);
          if (realKey === apiKey && !isSuperUser(apiKey, cruntime)) {
            // 硬闸：非超级用户的候选理应全部经过 canUseProfile（候选过滤 + 门口宽门 +
            // 空候选兜底闸），正常到不了这里；万一将来到达（改动漏了过滤），宁可本候选
            // 失败也绝不把虚拟 Key 发往上游 —— 那会被上游 401，用户只看到「API 密钥
            // 无效」却查无出处。getRealKey 对没配 Key 的用户返回的正是虚拟 Key 本身。
            lastFailure = { kind: "no_real_key", status: 403,
              err: new Error(`内部路由异常：方案 "${cruntime.profileName}" 没有分配给你的真实 Key，已阻止转发。请联系管理员。`),
              runtime: cruntime, suffix: csuffix };
            if (!isLastCandidate) continue;
            break;
          }
          if (realKey === apiKey && isSuperUser(apiKey, cruntime)) {
            // 超级用户未在该方案分配真实Key：借用方案上已有的key转发。
            // 借不到（方案一个真实Key都没有）时明确拒绝，绝不把虚拟Key发往上游。
            const borrowed = borrowProfileRealKey(cruntime);
            if (!borrowed) {
              lastFailure = { kind: "no_real_key", status: 403,
                err: new Error(`方案 "${cruntime.profileName}" 未配置任何可用真实Key，无法为超级用户转发请求。请先在设置中为该方案分配真实Key。`),
                runtime: cruntime, suffix: csuffix };
              if (!isLastCandidate) continue;
              break;
            }
            realKey = borrowed;
          }
          const reqHeaders = { ...req.headers, host: cruntime.upstreamUrl.host, "content-length": cbody.length };
          console.log(`── 请求开始 ── ${reqTag} ${getUserName(apiKey, cruntime)} [${reqSource}] 模型=${originalModel}${originalModel !== creqModel ? "→" + creqModel : ""}${csuffix ? ` [${csuffix}]` : ""} ──`);
          if (realKey !== apiKey) {
            // Rewrite BOTH auth conventions so a tool that also sends the virtual
            // key in x-api-key (e.g. ZCode sends VK in both authorization and
            // x-api-key) doesn't leak the jx- virtual key upstream. Anthropic-style
            // upstreams read x-api-key first and would 401 on the malformed key.
            reqHeaders["authorization"] = `Bearer ${realKey}`;
            reqHeaders["x-api-key"] = realKey;
            console.log(`${reqTag} [映射] ${getUserName(apiKey, cruntime)} 虚拟key=${apiKey.slice(0,8)}**** 请求模型=${originalModel}${originalModel !== creqModel ? " → 实际=" + creqModel : ""}`);
          }
          delete reqHeaders["connection"];
          delete reqHeaders["transfer-encoding"];
          delete reqHeaders["accept-encoding"];

          const isStreamRequest = (req.headers["accept"] || "").includes("text/event-stream") ||
            (function() { try { return JSON.parse(cbody.toString()).stream; } catch { return false; } })();

          // Tool-schema compat: some upstream validators (GLM 1210) reject the
          // whole request when a tool schema carries lookaround regex. Runs
          // before the image bridge so the bridge re-serializes the stripped
          // body, never resurrecting a removed pattern.
          if (cruntime.toolPatternsActive && cbody.includes('"tools"')) {
            try {
              const strippedBody = JSON.parse(cbody.toString());
              toolPatternApi.rememberToolPatterns(cruntime, strippedBody);   // 供探针复考(必须在剔除前)
              const removedPatterns = toolPatternApi.stripUnsupportedToolPatterns(strippedBody);
              if (removedPatterns > 0) {
                cbody = Buffer.from(JSON.stringify(strippedBody));
                reqHeaders["content-length"] = cbody.length;
                console.log(`${reqTag} [工具兼容] ${getUserName(apiKey, cruntime)} 剔除 ${removedPatterns} 处上游不支持的 pattern model=${creqModel}`);
              }
            } catch {}
          }

          // Image-recognition bridge (both protocols): non-multimodal aliases
          // with images are rewritten into helper-model descriptions before the
          // request goes upstream. Runs for both streaming and JSON requests
          // (only the request body is touched; the response mode is unaffected).
          {
            const bridged = await visionApi.bridgeImagesInRequest(cbody, cruntime, clientState, originalModel, protocol);
            if (bridged) {
              cbody = bridged.body;
              reqHeaders["content-length"] = cbody.length;
              const bs = bridged.stats;
              clientState.bridgeMs = (clientState.bridgeMs || 0) + bs.ms;
              clientState.bridgeRan = true;
              console.log(`${reqTag} [图片桥接] ${getUserName(apiKey, cruntime)} 图 ${bs.total} 张（命中 ${bs.hit} / 新识 ${bs.got} / 占位 ${bs.ph} / 失败 ${bs.failed}）耗时 ${(bs.ms / 1000).toFixed(1)}s 辅助=${bridged.helperModel} → ${creqModel}`);
            }
          }

          proxyPhase = isStreamRequest ? "streaming-proxy" : "json-proxy";
          const timeout = isStreamRequest ? gProxy.streamTimeout : gProxy.timeout;

          // responsesPath can differ per profile (e.g. Volcano uses base+/responses
          // while most others use base+/v1/responses). The default entry's strippedUrl
          // is built from the group HEAD's responsesPath, so it must NOT be reused for
          // a failover member — rebuild it from this candidate's own responsesPath.
          const candStrippedUrl = protocol === "responses"
            ? (cruntime.responsesPath || "/v1/responses") + (req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "")
            : strippedUrl;

          // 归属必须在派发前写入: 两个 handler 内部都会 res.end(), 而请求日志挂在
          // res 的 finish 事件上。若等 handler 返回后再赋值, finish 可能已经跑完
          // (非流式路径实测会丢 profile), 事后再补也补不回来 —— write() 那时已落盘。
          // 「使用状态」计数同点位 acquire: 该候选开始向上游派发时 +1,
          // finally 里必然配对 -1 —— 覆盖成功/失败/取消/failover 的所有出口。
          acquireProfileInflight(csuffix);
          reqLog.profile = cand.name;
          if (isStreamRequest) {
            await handleStreamingProxy(req, res, cbody, reqHeaders, apiKey, creqModel, timeout, reqSource, cruntime, csuffix, candStrippedUrl, clientState, sessionSignal, clientSignal, turnKind);
          } else {
            await handleJsonProxy(req, res, cbody, reqHeaders, apiKey, creqModel, timeout, reqSource, cruntime, csuffix, candStrippedUrl, clientState, sessionSignal, clientSignal, turnKind);
          }
          served = true;
          servedBy = cand.name;
          break;
        } catch (err) {
          // 上传预算超限:属于整个逻辑请求(次数/字节按全链累计),换候选也一样超,
          // 直接进入失败出口 —— 503 + Retry-After 交给客户端 CLI 的指数退避。
          if (err?.isUploadBudget) {
            reqLog.budgetExhausted = true;
            lastFailure = { kind: "budget", err, runtime: cruntime, suffix: csuffix };
            break;
          }
          if (err?.isRateLimited) {
            markRateLimited(cand.name, err.resumeAt, err.source);
            lastFailure = { kind: "rate-limit", status: 429, err, runtime: cruntime, suffix: csuffix };
            if (!isLastCandidate) continue;
            break;
          }
          if (isClientAbortError(err)) {
            console.log(`${reqTag} [取消] ${getUserName(apiKey, cruntime)} 客户端已断开，停止代理 model=${creqModel} phase=${proxyPhase}`);
            served = true;   // client disconnect is not a failure to surface
            break;
          }
          lastFailure = { kind: "proxy", status: err.statusCode || (err.isTimeout ? 504 : 502), err, runtime: cruntime, suffix: csuffix };
          if (!isLastCandidate) continue;
          break;
        } finally {
          // 与派发前的 acquireProfileInflight 配对;continue/break/异常路径都会经过这里
          releaseProfileInflight(csuffix);
        }
      }

      // Every candidate failed: surface the last failure to the client.
      if (!served && lastFailure && !res.headersSent) {
        // 没有任何方案真正接管, 撤掉派发前写入的归属(否则会留下最后一个试过的方案名)。
        // 失败候选之间用 continue 切换时无需清理: 下一轮派发前会用新候选名直接覆盖。
        reqLog.profile = "";
        const pinnedPrefix = preferredPinnedName
          ? `你手动选择的方案「${preferredPinnedName}」当前不可用，已按设置停止自动切换。`
          : "";
        // 模型未启用不是“方案不可用”：不要把“已停止自动切换”套在模型错误上，
        // 否则用户会以为方案本身挂了；消息本身已含方案名，直接告诉他换模型。
        if (protocol === "responses") {
          // Responses-protocol clients (Codex) get OpenAI-style error bodies.
          if (lastFailure.kind === "model") {
            sendOpenAiError(res, 403, "model_not_allowed", lastFailure.message);
            console.log(`${reqTag} [拦截] ${apiKey.slice(0, 8)}**** profile=${lastFailure.runtime.profileName} model 拒绝 请求模型=${lastFailure.originalModel} 解析后=${lastFailure.model} 允许=${(lastFailure.runtime.allowedModels || []).join(",")}`);
          } else if (lastFailure.kind === "breaker") {
            const remaining = Math.ceil(lastFailure.runtime.breaker.status().cooldownRemaining / 1000);
            sendOpenAiError(res, 503, "upstream_unavailable", pinnedPrefix + `Upstream temporarily unavailable. Circuit open, retry in ${remaining}s.`);
            recordError(apiKey, 503, "Circuit breaker open", req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
          } else if (lastFailure.kind === "quota") {
            const q = lastFailure.quota;
            const reqHost = req.headers.host || `localhost:${port}`;
            const usageUrl = `http://${reqHost}/usage/${apiKey}`;
            const retryAfter = secondsUntilNextCnMidnight();
            sendOpenAiError(res, 429, "quota_exceeded",
              pinnedPrefix + "\n" + quotaExceededMessage(q, lastFailure.runtime, usageUrl),
              { "Retry-After": String(retryAfter) });
            recordError(apiKey, 429, `${quotaErrorDetail(q)}, retry in ${retryAfter}s`, req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
          } else if (lastFailure.kind === "profile_points") {
            const pp = lastFailure.profilePoints;
            const hit = pp.blocking === "total" ? pp.total : pp.user;
            const reqHost = req.headers.host || `localhost:${port}`;
            const usageUrl = `http://${reqHost}/usage/${apiKey}`;
            const retryAfter = Math.max(1, pp.retryAfterSeconds || 60);
            sendOpenAiError(res, 429, "profile_points_exceeded",
              pinnedPrefix + "\n" + profilePointsExceededMessage(pp, usageUrl),
              { "Retry-After": String(retryAfter) });
            recordError(apiKey, 429, `${profilePointsErrorDetail(pp)}, retry in ${retryAfter}s`, req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
          } else if (lastFailure.kind === "rate-limit") {
            const retryAfter = Math.max(1, Math.ceil((lastFailure.err.resumeAt - Date.now()) / 1000));
            sendOpenAiError(res, 429, "rate_limit_exceeded",
              (preferredPinnedName
                ? `${pinnedPrefix}该方案已限额，最早 ${notifierApi.beijingTimeString(new Date(lastFailure.err.resumeAt))} 恢复。请切换方案或等待恢复。`
                : `所有可用方案均已限额，最早 ${notifierApi.beijingTimeString(new Date(lastFailure.err.resumeAt))} 恢复。`),
              { "Retry-After": String(retryAfter) });
            recordError(apiKey, 429, `all profiles rate-limited until ${notifierApi.beijingTimeString(new Date(lastFailure.err.resumeAt))}`, req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
          } else if (lastFailure.kind === "budget") {
            // 上传预算超限:503 + Retry-After,客户端(Codex/Claude Code)自带指数退避。
            sendOpenAiError(res, 503, "upload_budget_exceeded", pinnedPrefix + lastFailure.err.message, { "Retry-After": "30" });
            recordError(apiKey, 503, `upload budget exceeded (${lastFailure.err.budget?.reason || "?"}): ${lastFailure.err.message}`, req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
          } else {
            const status = lastFailure.status;
            const label = status === 504 ? "Gateway Timeout" : status === 502 ? "Bad Gateway" : "Request Error";
            // 4xx from gateway-internal validation (e.g. bridge limits): surface
            // the actual status + message instead of masking it as Bad Gateway.
            const clientMsg = status < 500 ? lastFailure.err.message : `Proxy ${label}. Please try again later.`;
            sendOpenAiError(res, status, "proxy_error", pinnedPrefix + clientMsg);
            recordError(apiKey, status, `${label}: ${lastFailure.err.message}`, req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
          }
        } else if (lastFailure.kind === "model") {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: lastFailure.message }));
          console.log(`${reqTag} [拦截] ${apiKey.slice(0, 8)}**** profile=${lastFailure.runtime.profileName} model 拒绝 请求模型=${lastFailure.originalModel} 解析后=${lastFailure.model} 允许=${(lastFailure.runtime.allowedModels || []).join(",")}`);
        } else if (lastFailure.kind === "breaker") {
          const remaining = Math.ceil(lastFailure.runtime.breaker.status().cooldownRemaining / 1000);
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: pinnedPrefix + `Upstream temporarily unavailable. Circuit open, retry in ${remaining}s.` }));
          recordError(apiKey, 503, "Circuit breaker open", req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
        } else if (lastFailure.kind === "quota") {
          const q = lastFailure.quota;
          const reqHost = req.headers.host || `localhost:${port}`;
          const usageUrl = `http://${reqHost}/usage/${apiKey}`;
          const retryAfter = secondsUntilNextCnMidnight();
          res.writeHead(429, { "Content-Type": "application/json", "Retry-After": String(retryAfter) });
          res.end(JSON.stringify({
            error: pinnedPrefix + "\n" + quotaExceededMessage(q, lastFailure.runtime, usageUrl),
            type: "quota_exceeded",
            quota: { used: q.used, limit: q.limit, remaining: q.remaining, source: q.source, rawUsed: q.rawUsed, discounted: q.discounted, rate: q.rate },
            usageUrl,
          }));
          recordError(apiKey, 429, `${quotaErrorDetail(q)}, retry in ${retryAfter}s`, req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
        } else if (lastFailure.kind === "profile_points") {
          const pp = lastFailure.profilePoints;
          const hit = pp.blocking === "total" ? pp.total : pp.user;
          const reqHost = req.headers.host || `localhost:${port}`;
          const usageUrl = `http://${reqHost}/usage/${apiKey}`;
          const retryAfter = Math.max(1, pp.retryAfterSeconds || 60);
          res.writeHead(429, { "Content-Type": "application/json", "Retry-After": String(retryAfter) });
          res.end(JSON.stringify({
            error: pinnedPrefix + "\n" + profilePointsExceededMessage(pp, usageUrl),
            type: "profile_points_exceeded",
            profilePoints: {
              profile: pp.profile, scope: pp.blocking,
              used: hit ? hit.usedPoints : 0, limit: hit ? hit.budgetPoints : 0,
              remaining: hit ? hit.remainingPoints : 0, period: hit ? hit.period : "",
              periodStart: hit ? hit.periodStart : "", periodEnd: hit ? hit.periodEnd : "",
            },
            usageUrl,
          }));
          recordError(apiKey, 429, `${profilePointsErrorDetail(pp)}, retry in ${retryAfter}s`, req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
        } else if (lastFailure.kind === "rate-limit") {
          const retryAfter = Math.max(1, Math.ceil((lastFailure.err.resumeAt - Date.now()) / 1000));
          res.writeHead(429, { "Content-Type": "application/json", "Retry-After": String(retryAfter) });
          res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: (preferredPinnedName
            ? `${pinnedPrefix}该方案已限额，最早 ${notifierApi.beijingTimeString(new Date(lastFailure.err.resumeAt))} 恢复。请切换方案或等待恢复。`
            : `所有可用方案均已限额，最早 ${notifierApi.beijingTimeString(new Date(lastFailure.err.resumeAt))} 恢复。`) } }));
          recordError(apiKey, 429, `all profiles rate-limited until ${notifierApi.beijingTimeString(new Date(lastFailure.err.resumeAt))}`, req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
        } else if (lastFailure.kind === "budget") {
          // 上传预算超限:Anthropic 形态的 overloaded_error,CLI 识别后指数退避重试。
          res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "30" });
          res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: pinnedPrefix + lastFailure.err.message } }));
          recordError(apiKey, 503, `upload budget exceeded (${lastFailure.err.budget?.reason || "?"}): ${lastFailure.err.message}`, req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
        } else {
          const status = lastFailure.status;
          const label = status === 504 ? "Gateway Timeout" : status === 502 ? "Bad Gateway" : "Request Error";
          const clientMsg = status < 500 ? lastFailure.err.message : `Proxy ${label}. Please try again later.`;
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: pinnedPrefix + clientMsg }));
          recordError(apiKey, status, `${label}: ${lastFailure.err.message}`, req.url, reqModel, lastFailure.suffix, lastFailure.runtime);
        }
      }

      // Cache-affinity binding: the binding may only ever point at the protocol's
      // **当前生效**组头（方案组调度生效时它不是基础组头）。A normal turn served by the
      // head refreshes it (cache affinity across turns); a turn served by a failover
      // member clears it — so once the head recovers from a limit/breaker it naturally
      // returns to the front instead of the conversation staying pinned to the fallback.
      //
      // 这里必须用生效组头而不是基础组头：规则生效期间由规则组头（如 GLM）服务时，
      // 拿基础组头（如 DeepSeek）比较会得出 servedBy !== headName，于是**每一轮都清掉绑定**
      // —— 跨轮 prompt 缓存亲和静默失效，不报错、只是变慢变贵。
      if (servedBy && resolvedProfile.isDefaultEntry && sessionSignal) {
        const headName = routeHeadName;
        if (headName && servedBy === headName) {
          setStickyProfile(protocol, userKey, sessionSignal, servedBy);
        } else {
          deleteStickyProfile(protocol, userKey, sessionSignal);
        }
      }

      // Failover audit: one "switch"/"recover" per state change, not per request.
      // 组头取生效组头，理由同上：否则计划内的调度切换会被写进审计，谎称组头
      // 「被限流/熔断/不可用」。真实的调度切换由 noteGroupSwitch 单独写 schedule.group_switch。
      if (servedBy && resolvedProfile.isDefaultEntry) {
        const userName = getUserName(apiKey, runtime);
        noteGroupSwitch(protocol, effectiveGroup, userName);
        noteFailoverServed(protocol, servedBy, userName, routeHeadName);
      }
    } finally {
      releaseConcurrency(userKey);
      // Timings on the closing line: total, time-to-first-byte and how much of it
      // the image bridge spent, so "why was that turn slow" is answerable from the log.
      const secs = (ms) => (ms / 1000).toFixed(1) + "s";
      const totalMs = Date.now() - proxyStartTime;
      const parts = [`总耗时 ${secs(totalMs)}`];
      if (clientState.firstByteAt) {
        parts.push(`首字节 ${secs(clientState.firstByteAt - proxyStartTime)}`);
        // Split what is left into generation time + rate: prefill-bound turns (huge
        // context, cold prompt cache) and generation-bound turns (slow upstream)
        // look identical from the total alone.
        const genMs = Date.now() - clientState.firstByteAt;
        const outTok = clientState.lastUsage?.usage?.output_tokens || 0;
        if (genMs > 500) {
          parts.push(outTok > 0
            ? `生成 ${secs(genMs)}(${outTok}tok ${(outTok / (genMs / 1000)).toFixed(1)}tok/s)`
            : `生成 ${secs(genMs)}`);
        }
      }
      // bridgeRan, not bridgeMs: a 0ms bridge is exactly the "cost zero helper
      // calls" proof worth seeing, and 0 is falsy.
      if (clientState.bridgeRan) parts.push(`图片桥接 ${secs(clientState.bridgeMs || 0)}`);
      console.log(`── 请求结束 ── ${reqTag} ${getUserName(apiKey, runtime)} ${parts.join(" ")} ──`);
    }
  }).catch(() => {
    if (!res.headersSent) {
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Request body too large" }));
    }
  });
}

// session 是 extractSessionSignal 的产出,由 proxyRequest 的闭包透传进来(模块级函数
// 看不到那个 const)。只用于把 token 记进 usage_session,不参与路由决策。
// client 同理(extractClientSignal),只用于客户端维度的记账。
async function handleJsonProxy(req, res, body, reqHeaders, apiKey, reqModel, timeout, reqSource, _rt, suffix, strippedUrl, clientState, session, client, turnKind) {
  const runtime = _rt || d.rt;
  let lastError = null;
  // A tool-schema self-heal resend is not a retry of the same request (the body
  // changed), so it gets one extra pass beyond maxRetries rather than competing
  // with them. At most one heal per request.
  let healUsed = false;
  // 上游拒绝 gzip 编码后的明文重发也同理:同一 body 原样重发,只是本请求不再压缩,
  // 独立于自愈名额计一次额外机会。
  let gzRetryUsed = false;

  for (let attempt = 0; attempt <= gProxy.maxRetries + (healUsed ? 1 : 0) + (gzRetryUsed ? 1 : 0); attempt++) {
    try {
      throwIfClientAborted(clientState);
      const upRes = await sendUpstream(body, strippedUrl || req.url, req.method, reqHeaders, timeout, runtime, clientState);
      const text = upRes.body.toString();

      // 编码指纹命中且本次确实是压缩发出的:置 gzSkip 后 continue 重发一次明文。
      // 真 malformed-JSON(客户端的错)也会命中 —— 明文重发仍 400 照常回给客户端,无害。
      if (upRes.gzUsed && !gzRetryUsed && looksLikeEncodingRejection(upRes.statusCode, text)) {
        gzRetryUsed = true;
        clientState.gzSkip = true;
        noteEncodingRejection(runtime);
        console.log(`${clientState.tag || ""} [上游压缩] ${getUserName(apiKey, runtime)} 上游拒绝 gzip 请求体(状态 ${upRes.statusCode}),透明重发明文`);
        continue;
      }
      if (upRes.gzUsed && upRes.statusCode < 400) noteEncodingSuccess(runtime);

      // Live self-heal: the probe said this upstream accepts tool patterns but a
      // real request just got rejected over one — strip and resend instead of
      // handing the user a 400 they cannot act on. 同一位置并列处理「thinking 必须
      // 回传」的 400(第三方 Anthropic 兼容端点 + CC 丢 thinking 块/中途换厂商,
      // 见 lib/thinking-passback.mjs):同样只重发一次,两种修复共用 healUsed。
      if (!healUsed) {
        const healed = toolPatternApi.tryToolPatternSelfHeal(body, reqHeaders, upRes.statusCode, text, runtime);
        if (healed) { body = healed; healUsed = true; continue; }
        const thinkingHealed = tryThinkingPassbackSelfHeal(body, upRes.statusCode, text);
        if (thinkingHealed) {
          console.log(`[自愈] thinking 回传修复后重试 profile=${suffix} model=${reqModel}`);
          reqHeaders["content-length"] = thinkingHealed.length;   // 体变了,长度必须跟着变(与 toolPattern 自愈同)
          body = thinkingHealed; healUsed = true; continue;
        }
        // 空 input 被拒(DeepSeek 等无状态端点):注入占位重发并置 sticky,见 lib/empty-input-compat.mjs
        const emptyInputHealed = tryEmptyInputSelfHeal(body, upRes.statusCode, text, runtime);
        if (emptyInputHealed) {
          reqHeaders["content-length"] = emptyInputHealed.length;
          body = emptyInputHealed; healUsed = true; continue;
        }
      }

      // Record success to circuit breaker for non-5xx responses
      if (upRes.statusCode < 500) {
        runtime.breaker.recordSuccess();
      }

      // Check for plan-exhausted / payment required
      if (upRes.statusCode === 402 || upRes.statusCode === 403) {
        const isPaymentIssue = text.includes("quota") || text.includes("balance") ||
          text.includes("insufficient") || text.includes("exhausted") || text.includes("billing");
        if (isPaymentIssue) {
          console.log(`[套餐] 上游套餐已耗尽或需要付款 状态码: ${upRes.statusCode}`);
        }
      }

      // Plan-exhaustion 429: hand off to the failover layer (do not retry same upstream).
      const rateLimitHit = classifyRateLimit(upRes.statusCode, text, upRes.headers);
      if (rateLimitHit) throw new RateLimitedError(rateLimitHit.resumeAt, rateLimitHit.source);

      // Retryable status codes
      if (gProxy.retryableStatusCodes.includes(upRes.statusCode) && attempt < gProxy.maxRetries) {
        const baseDelay = Math.min(gProxy.retryDelay * Math.pow(2, attempt), 10000);
        let waitMs = baseDelay;
        // retry-after 模式(config.proxy.retry429Mode,缺省 "backoff" 维持旧行为):
        // 频率类 429 尊重服务端 Retry-After,但钳在 [1s, 20s] —— 超过 20s 还原地持着
        // MB 级请求空等纯属浪费出网,直接把 429 原样透传(带原 Retry-After 头),交给
        // 客户端 CLI 自己的退避;粘性会话保住,上游缓存前缀也不浪费。
        if (gProxy.retry429Mode === "retry-after" && upRes.statusCode === 429) {
          const raMs = parseRetryAfterMs(upRes.headers && upRes.headers["retry-after"]);
          if (raMs != null && raMs > 20000) {
            if (!res.headersSent) {
              const passHeaders = { ...upRes.headers };
              delete passHeaders["content-length"];
              delete passHeaders["content-encoding"];
              delete passHeaders["transfer-encoding"];
              res.writeHead(upRes.statusCode, passHeaders);
              res.end(text);
            }
            recordError(apiKey, upRes.statusCode, `429 pass-through: Retry-After ${Math.round(raMs / 1000)}s exceeds 20s incline window`, req.url, reqModel, suffix, runtime);
            return;
          }
          if (raMs != null) waitMs = Math.min(Math.max(raMs, baseDelay), 20000);
        }
        const delay = Math.round(jitter(waitMs));
        console.log(`[重试] ${getUserName(apiKey, runtime)} ${upRes.statusCode} model=${reqModel} 第${attempt + 1}/${gProxy.maxRetries}次 ${delay}ms后重试`);
        recordError(apiKey, upRes.statusCode, `Retryable error (attempt ${attempt + 1}/${gProxy.maxRetries})`, req.url, reqModel, suffix, runtime);
        await sleepWithClientAbort(delay, clientState);
        continue;
      }

      // Parse and record
      try {
        const json = JSON.parse(text);
        if (upRes.statusCode >= 400) {
          recordError(apiKey, upRes.statusCode, json.error?.message || json.message || text.slice(0, 2000), req.url, reqModel, suffix, runtime);
          if (upRes.statusCode >= 500) runtime.breaker.recordFailure();
        } else {
          // Try multiple possible usage field names
          const usage = json.usage || json.token_usage || json.usage_info;
          if (usage) {
            recordUsage(apiKey, usage, json.model, suffix, runtime, session, client, turnKind);
            clientState.lastUsage = { usage, model: json.model || reqModel };
            const modelName = json.model || reqModel;
            console.log(`${clientState.tag || ""} [Token] ${getUserName(apiKey, runtime)} [${reqSource}] model=${modelName} 输入=${usage.input_tokens || usage.prompt_tokens || 0} 输出=${usage.output_tokens || usage.completion_tokens || 0} 缓存写=${usage.cache_creation_input_tokens || 0} 缓存读=${usage.cache_read_input_tokens || 0}`);
          } else {
            console.log(`[响应] ${getUserName(apiKey, runtime)} 200 OK 但无usage字段 model=${reqModel} body[0:300]=${text.slice(0, 300).replace(/\n/g, "\\n")}`);
          }
        }
      } catch {
        if (upRes.statusCode >= 400) {
          recordError(apiKey, upRes.statusCode, text.slice(0, 2000), req.url, reqModel, suffix, runtime);
          if (upRes.statusCode >= 500) runtime.breaker.recordFailure();
        } else {
          console.log(`[响应] ${getUserName(apiKey, runtime)} ${upRes.statusCode} 非JSON响应 body[0:300]=${text.slice(0, 300).replace(/\n/g, "\\n")}`);
        }
      }

      const respHeaders = { ...upRes.headers };
      delete respHeaders["content-encoding"];
      delete respHeaders["content-length"];
      if (attempt > 0) respHeaders["x-proxy-retry"] = String(attempt);
      if (clientState && !clientState.firstByteAt) clientState.firstByteAt = Date.now();
      res.writeHead(upRes.statusCode, respHeaders);
      res.end(text);
      return;
    } catch (err) {
      if (err?.isRateLimited) throw err;   // propagate to outer failover loop — no breaker/retry
      if (err?.isUploadBudget) throw err;  // 预算超限:换候选也一样,直达失败出口(503)
      if (isClientAbortError(err)) {
        console.log(`${clientState.tag || ""} [取消] ${getUserName(apiKey, runtime)} JSON 客户端断开 model=${reqModel}`);
        return;
      }
      lastError = err;
      runtime.breaker.recordFailure();
      if (attempt < gProxy.maxRetries) {
        const baseDelay = Math.min(gProxy.retryDelay * Math.pow(2, attempt), 10000);
        const delay = Math.round(jitter(baseDelay));
        console.log(`[重试] ${getUserName(apiKey, runtime)} 网络错误 model=${reqModel} 第${attempt + 1}/${gProxy.maxRetries}次 ${delay}ms后重试`);
        await sleepWithClientAbort(delay, clientState);
      }
    }
  }

  // All retries exhausted
  const finalStatus = lastError?.isTimeout ? 504 : 502;
  const finalLabel = lastError?.isTimeout ? "Gateway Timeout" : "Bad Gateway";
  recordError(apiKey, finalStatus, `${finalLabel} after ${gProxy.maxRetries} retries: ${lastError?.message}`, req.url, reqModel, suffix, runtime);
  if (!res.headersSent) {
    res.writeHead(finalStatus, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: `Proxy ${finalLabel} after ${gProxy.maxRetries} retries. Please try again later.` }));
  }
}

async function streamUpstreamOnce(req, res, body, reqHeaders, apiKey, reqModel, timeout, reqSource, _rt, suffix, strippedUrl, clientState, session, client, turnKind) {
  const runtime = _rt || d.rt;
  throwIfClientAborted(clientState);
  // 上游压缩在发送咽喉的最后一刻决策:上游自愈/桥接改写过的 body 每次都重新评估,
  // 同一 Buffer 的重试经 clientState.gzCache 免重压。绝不 mutate 调用方的 reqHeaders。
  const gzPrep = await prepareUpstreamBody(body, reqHeaders, runtime, gProxy, { skip: clientState && clientState.gzSkip, gzCache: clientState && clientState.gzCache });
  const sendBody = gzPrep ? gzPrep.body : body;
  const sendHeaders = gzPrep ? gzPrep.headers : reqHeaders;
  const gzUsed = !!gzPrep;
  // 上传预算(次数/字节)在写出前检查:流式路径只在此处发请求体,超限即整单 503。
  // budgetExempt>0 = 图片桥接辅助调用进行中(理论上流式主发送不会与之并发,防御性豁免)。
  const budgetExempt = clientState && clientState.budgetExempt;
  const budgetHit = budgetExempt ? null : uploadBudgetExceeded(clientState && clientState.uploadBudget, sendBody.length);
  if (budgetHit) {
    const err = new Error(budgetHit.reason === "attempts"
      ? `Upstream upload budget exceeded (${budgetHit.attempts} posts, cap ${budgetHit.cap}). Try again later.`
      : `Upstream upload budget exceeded (${(budgetHit.upBytes / 1048576).toFixed(1)}MB, cap ${(budgetHit.cap / 1048576).toFixed(1)}MB). Try again later.`);
    err.isUploadBudget = true;
    err.budget = budgetHit;
    throw err;
  }
  const opts = {
    hostname: runtime.upstreamUrl.hostname,
    port: runtime.upstreamUrl.port || (runtime.upstreamUrl.protocol === "https:" ? 443 : 80),
    path: buildUpstreamPath(strippedUrl || req.url, runtime),
    method: req.method,
    headers: sendHeaders,
    agent: runtime.agent,
  };

  const transport = runtime.upstreamUrl.protocol === "https:" ? https : http;

  await new Promise((resolve, reject) => {
    let clientGone = !!clientState?.aborted;
    let resolved = false;
    let cleanupUpstream = () => {};
    let cleanupClientAbort = () => {};
    // Idle watchdog: SSE streams rarely pause for long — a long silent gap means
    // the upstream hung. Cut it at streamIdleTimeout instead of waiting out the
    // socket-level streamTimeout backstop. Timer re-arms on every chunk.
    let idleTimer = null;
    function clearIdleTimer() {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    }
    function armIdleTimer() {
      const idleMs = Number(gProxy.streamIdleTimeout);
      if (!Number.isFinite(idleMs) || idleMs <= 0) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimer = null;
        console.log(`${clientState.tag || ""} [超时] ${getUserName(apiKey, runtime)} 流式空闲超过 ${idleMs}ms，中断上游 model=${reqModel}`);
        upReq.destroy(new Error(`Upstream stream idle timeout (${idleMs}ms)`));
      }, idleMs);
      idleTimer.unref?.();
    }
    function safeResolve() {
      if (!resolved) {
        resolved = true;
        clearIdleTimer();
        cleanupClientAbort();
        cleanupUpstream();
        resolve();
      }
    }
    function safeReject(err) {
      if (!resolved) {
        resolved = true;
        clearIdleTimer();
        cleanupClientAbort();
        cleanupUpstream();
        reject(err);
      }
    }
    const upReq = transport.request(opts, (upRes) => {
      const h = { ...upRes.headers };
      delete h["transfer-encoding"];
      delete h["content-encoding"];
      delete h["content-length"];
      h["content-type"] = "text/event-stream";
      h["cache-control"] = "no-cache";
      h["connection"] = "keep-alive";
      res.on("error", () => {
        clientGone = true;
        upReq.destroy(makeClientAbortError("response-error"));
        safeResolve();
      });

      let buf = "", usage = { input_tokens: 0, output_tokens: 0 }, model = reqModel;
      let sseDataLines = 0;
      let rawSample = "";
      let streamFailure = null;

      // Plan-exhaustion 429: buffer the full body, then hand off to the failover
      // layer WITHOUT writing anything to the client — so the next profile can own
      // the response. A burst 429 (no plan-limit signal) is passed through instead.
      if (upRes.statusCode === 429) {
        let errBuf = "";
        upRes.on("data", (c) => { if (!clientGone) errBuf += c.toString(); });
        upRes.on("end", () => {
          const rl = classifyRateLimit(upRes.statusCode, errBuf, upRes.headers);
          if (rl) {
            recordError(apiKey, upRes.statusCode, errBuf.slice(0, 2000), req.url, reqModel, suffix, runtime);
            safeReject(new RateLimitedError(rl.resumeAt, rl.source));
            return;
          }
          recordError(apiKey, upRes.statusCode, errBuf.slice(0, 2000), req.url, reqModel, suffix, runtime);
          runtime.breaker.recordSuccess();
          if (!clientGone) {
            res.writeHead(upRes.statusCode, h);
            if (errBuf) res.write(errBuf);
            res.end();
          }
          safeResolve();
        });
        return;
      }

      if (upRes.statusCode >= 400) {
        // Buffer the error body whole and write nothing yet: a 400 that is really
        // a tool-pattern rejection must be rewound and resent (see
        // tryToolPatternSelfHeal) instead of reaching the client as a failure.
        let errBuf = "";
        upRes.on("data", (c) => { errBuf += c.toString(); });
        upRes.on("end", () => {
          // 上游拒绝 gzip 编码(编码指纹命中):置 gzSkip 后同请求重发一次明文。
          // 排在三种业务自愈之前 —— 传输层编码问题不解决,pattern/thinking 修复
          // 发过去还是同一个 400。不占自愈名额,单请求一次(gzSkip 置位后不再压缩)。
          if (gzUsed && looksLikeEncodingRejection(upRes.statusCode, errBuf)) {
            noteEncodingRejection(runtime);
            const retry = new Error("upstream-gzip plain resend");
            retry.gzPlainRetry = true;
            console.log(`${clientState.tag || ""} [上游压缩] ${getUserName(apiKey, runtime)} 上游拒绝 gzip 请求体(状态 ${upRes.statusCode}),透明重发明文`);
            safeReject(retry);
            upReq.destroy();
            return;
          }
          const healed = !clientGone && toolPatternApi.tryToolPatternSelfHeal(body, reqHeaders, upRes.statusCode, errBuf, runtime);
          if (healed) {
            const retry = new Error("tool-pattern resend");
            retry.toolPatternRetry = true;
            retry.body = healed;
            safeReject(retry);
            upReq.destroy();
            return;
          }
          // 同一条 400 链路并列处理「thinking 必须回传」(见 lib/thinking-passback.mjs)
          const thinkingHealed = !clientGone && tryThinkingPassbackSelfHeal(body, upRes.statusCode, errBuf);
          if (thinkingHealed) {
            console.log(`[自愈] thinking 回传修复后重试 profile=${suffix} model=${reqModel}`);
            reqHeaders["content-length"] = thinkingHealed.length;   // 体变了,长度必须跟着变
            const retry = new Error("thinking-passback resend");
            retry.thinkingRetry = true;
            retry.body = thinkingHealed;
            safeReject(retry);
            upReq.destroy();
            return;
          }
          // 以及「空 input 被拒」(DeepSeek 等):注入占位重发并置 sticky
          const emptyInputHealed = !clientGone && tryEmptyInputSelfHeal(body, upRes.statusCode, errBuf, runtime);
          if (emptyInputHealed) {
            reqHeaders["content-length"] = emptyInputHealed.length;
            const retry = new Error("empty-input resend");
            retry.emptyInputRetry = true;
            retry.body = emptyInputHealed;
            safeReject(retry);
            upReq.destroy();
            return;
          }
          recordError(apiKey, upRes.statusCode, errBuf.slice(0, 2000), req.url, reqModel, suffix, runtime);
          if (upRes.statusCode >= 500) runtime.breaker.recordFailure();
          else if (upRes.statusCode < 500) runtime.breaker.recordSuccess();
          if (!clientGone) {
            res.writeHead(upRes.statusCode, h);
            if (errBuf) res.write(errBuf);
            res.end();
          }
          safeResolve();
        });
        return;
      }

      // Streamed 200 responses: the upstream may signal a plan-limit *in-band*
      // (HTTP 200 + SSE `response.failed`/`error`) before any business data. To
      // fail over cleanly to the next group candidate we must not send headers
      // or bytes to the client until we've confirmed it's a real stream — so we
      // buffer a short prelude, and only writeHead once a content event arrives.
      if (gzUsed) noteEncodingSuccess(runtime);
      let prelude = "";
      let started = false;
      const PRELUDE_LIMIT = 64 * 1024;
      const flushPrelude = () => {
        if (started) return;
        started = true;
        if (clientState && !clientState.firstByteAt) clientState.firstByteAt = Date.now();
        res.writeHead(upRes.statusCode, h);
        runtime.breaker.recordSuccess();
        armIdleTimer();
        if (prelude) res.write(prelude);
        prelude = "";
      };

      upRes.on("data", (chunk) => {
        armIdleTimer();
        if (clientGone) return;
        const text = chunk.toString();
        if (started) {
          res.write(chunk);
        } else {
          prelude += text;
          if (prelude.length > PRELUDE_LIMIT) flushPrelude();
        }
        buf += text;
        // Save sample of raw response for debug
        if (rawSample.length < 500) rawSample += text;

        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          let jsonStr = "";
          if (line.startsWith("data:")) {
            jsonStr = line.slice(5).trim();
          } else if (line.startsWith("event:")) {
            continue;
          } else if (line.startsWith("{")) {
            jsonStr = line;
          } else {
            continue;
          }
          if (jsonStr === "[DONE]") continue;
          sseDataLines++;
          try {
            const d = JSON.parse(jsonStr);
            if (sseDataLines <= 3) console.log(`${clientState.tag || ""} [SSE] ${getUserName(apiKey, runtime)} 第${sseDataLines}条 类型=${d.type} 字段=${Object.keys(d).join(",")}`);
            if (d.type === "message_start") {
              if (d.message) {
                model = d.message.model || model;
                if (d.message.usage) {
                  usage.input_tokens = d.message.usage.input_tokens || 0;
                  usage.cache_creation_input_tokens = d.message.usage.cache_creation_input_tokens || 0;
                  usage.cache_read_input_tokens = d.message.usage.cache_read_input_tokens || 0;
                }
              }
              model = d.model || model;
            } else if (d.type === "message_delta") {
              usage.output_tokens = d.usage?.output_tokens || 0;
            } else if (d.response) {
              model = d.response.model || model;
              mergeUsageCounters(usage, d.response.usage);
            }
            if (d.usage) {
              mergeUsageCounters(usage, d.usage);
            }
            if (d.model) model = d.model;
            // Responses API signals failures in-stream (HTTP stays 200): capture
            // for the error log; usage stays absent on failed streams.
            if (d.type === "response.failed" || d.type === "response.incomplete" || d.type === "error") {
              streamFailure = `${d.type}: ${d.error?.message || d.response?.error?.message || "no detail"}`;
              if (!started) {
                const msg = d.error?.message || d.response?.error?.message || "";
                const rl = classifyRateLimit(429, msg, upRes.headers);
                if (rl) {
                  // Plan-limit signalled in the first frame, before any bytes
                  // reached the client: hand off to the failover layer (next
                  // group candidate) without sending headers or data.
                  recordError(apiKey, 429, msg.slice(0, 2000) || streamFailure, req.url, reqModel, suffix, runtime);
                  clientGone = true;
                  safeReject(new RateLimitedError(rl.resumeAt, rl.source));
                  upReq.destroy();
                  return;
                }
              }
            } else if (!started && d.type !== "response.created") {
              // A real content event (output_item.added / .delta / .completed / …):
              // only now do we commit to forwarding this stream to the client.
              flushPrelude();
            }
          } catch {}
        }
      });

      upRes.on("end", () => {
        if (resolved) return;
        clearIdleTimer();
        // Stream ended before any content event arrived (e.g. a non-limit error
        // stream or an empty stream): still commit headers + buffered prelude so
        // the client sees the upstream text (matches pre-fix passthrough).
        if (!started) flushPrelude();
        if (buf.startsWith("data: ")) {
          try {
            const tail = buf.slice(6).trim();
            if (tail !== "[DONE]") {
              const d = JSON.parse(tail);
              if (d.model) model = d.model;
              if (d.response?.model) model = d.response.model;
              mergeUsageCounters(usage, d.usage);
              mergeUsageCounters(usage, d.response?.usage);
            }
          } catch {}
        }
        if (usageHasTokens(usage)) {
          recordUsage(apiKey, usage, model, suffix, runtime, session, client, turnKind);
          clientState.lastUsage = { usage, model };
          console.log(`${clientState.tag || ""} [Token] ${getUserName(apiKey, runtime)} [${reqSource}] model=${model} 输入=${usage.input_tokens} 输出=${usage.output_tokens} 缓存写=${usage.cache_creation_input_tokens || 0} 缓存读=${usage.cache_read_input_tokens || 0}`);
        } else {
          console.log(`[响应] ${getUserName(apiKey, runtime)} 流结束 无usage数据 model=${model} sse行数=${sseDataLines} 原始数据[0:200]=${rawSample.slice(0, 200).replace(/\n/g, "\\n")}`);
        }
        if (streamFailure) {
          recordError(apiKey, 502, `Responses stream failed: ${streamFailure}`, req.url, model, suffix, runtime);
        }
        if (!clientGone) res.end();
        safeResolve();
      });
    });
    cleanupUpstream = setActiveUpstreamRequest(clientState, upReq);
    cleanupClientAbort = addClientAbortListener(clientState, (reason) => {
      clientGone = true;
      upReq.destroy(makeClientAbortError(reason));
      safeResolve();
    });

    upReq.setTimeout(timeout, () => {
      upReq.destroy(new Error(`Upstream stream timeout (${timeout}ms)`));
    });

    upReq.on("error", (err) => {
      if (resolved) return;   // already failover'd or resolved — don't write a 502
      if (isClientAbortError(err) || clientState?.aborted) {
        console.log(`${clientState.tag || ""} [取消] ${getUserName(apiKey, runtime)} 流式客户端断开 model=${reqModel}`);
        safeResolve();
        return;
      }
      clearIdleTimer();
      runtime.breaker.recordFailure();
      const isTimeout = err.message.includes("timeout");
      const status = isTimeout ? 504 : 502;
      const label = isTimeout ? "Gateway Timeout" : "Bad Gateway";
      recordError(apiKey, status, `${label}: ${err.message}`, req.url, reqModel, suffix, runtime);
      if (!res.headersSent && !clientGone) {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `Proxy ${label}. Please try again later.` }));
      } else if (!clientGone && !res.writableEnded) {
        // Mid-stream upstream death (idle watchdog, network reset, ...): close the
        // SSE response so the client sees the cut instead of hanging until its own
        // timeout. Closing without a terminal SSE event is the standard abnormal end.
        res.end();
      }
      safeResolve();
    });

    if (clientState && clientState.egress) {
      clientState.egress.up += sendBody.length;   // 压缩后的真实出网字节
      clientState.egress.att += 1;
    }
    if (!budgetExempt) noteUploadBudget(clientState && clientState.uploadBudget, sendBody.length);
    upReq.write(sendBody);
    upReq.end();
  });
}

// Stream proxy entry point. Owns the tool-schema self-heal: when the single
// upstream attempt rewinds because the upstream rejected a tool pattern the
// probe thought it accepted, that attempt left nothing written to the client, so
// the SAME request can be resent once with the patterns stripped.
async function handleStreamingProxy(req, res, body, reqHeaders, apiKey, reqModel, timeout, reqSource, _rt, suffix, strippedUrl, clientState, session, client, turnKind) {
  let healUsed = false;
  for (;;) {
    try {
      await streamUpstreamOnce(req, res, body, reqHeaders, apiKey, reqModel, timeout, reqSource, _rt, suffix, strippedUrl, clientState, session, client, turnKind);
      return;
    } catch (err) {
      // 编码拒绝的明文重发:同一 body 原样重发,只是本请求不再压缩。不占自愈名额
      // (gzSkip 置位后 streamUpstreamOnce 不再压缩,二次指纹无从发生,循环有界)。
      if (err?.gzPlainRetry) {
        clientState.gzSkip = true;
        continue;
      }
      // 三种自愈(tool-pattern / thinking 回传 / 空 input)共用一次重发机会,与 handleJsonProxy 同语义
      if ((!err?.toolPatternRetry && !err?.thinkingRetry && !err?.emptyInputRetry) || healUsed) throw err;
      healUsed = true;
      body = err.body;
    }
  }
}

  return { proxyRequest };
}
