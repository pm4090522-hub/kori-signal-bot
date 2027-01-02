const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

const FOREX_MARKETS_BY_GROUP = {
  major: [
    "EUR/USD",
    "GBP/USD",
    "USD/JPY",
    "USD/CHF",
    "AUD/USD",
    "USD/CAD",
    "NZD/USD",
  ],
  cross1: [
    "EUR/JPY",
    "EUR/GBP",
    "EUR/AUD",
    "EUR/CAD",
    "EUR/CHF",
    "GBP/JPY",
    "GBP/AUD",
    "GBP/CAD",
  ],
  cross2: [
    "AUD/JPY",
    "CAD/JPY",
    "CHF/JPY",
    "NZD/JPY",
    "AUD/NZD",
    "AUD/CAD",
    "GBP/CHF",
  ],
};

const ALL_FOREX_PAIRS = new Set([
  ...FOREX_MARKETS_BY_GROUP.major,
  ...FOREX_MARKETS_BY_GROUP.cross1,
  ...FOREX_MARKETS_BY_GROUP.cross2,
]);

const FOREX_CURRENCIES = new Set([
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "CHF",
  "AUD",
  "CAD",
  "NZD",
]);

const RR_POLICY = {
  minRR1: 1.0,
  minRR2: 1.5,
};

const BAR_CONFIG_BY_MODE = {
  ai: {
    monthly: { promptBars: 12 },
    d1: { outputsize: 120, promptBars: 30 },
    h4: { outputsize: 180, promptBars: 30 },
    h1: { outputsize: 150, promptBars: 30 },
  },
  rule: {
    monthly: { promptBars: 12 },
    d1: { outputsize: 240, promptBars: 40 },
    h4: { outputsize: 360, promptBars: 40 },
    h1: { outputsize: 480, promptBars: 40 },
  },
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "POST" && (path === "/telegram" || path === "/webhook")) {
      return handleTelegramWebhook(request, env, ctx);
    }

    if (request.method === "GET" && path === "/health") {
      return jsonResponse({
        ok: true,
        service: "kori-signal-bot",
        defaultGeminiModel: env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
        forceRuleOnly: isForceRuleOnly(env),
        forexGroups: {
          major: FOREX_MARKETS_BY_GROUP.major.length,
          cross1: FOREX_MARKETS_BY_GROUP.cross1.length,
          cross2: FOREX_MARKETS_BY_GROUP.cross2.length,
        },
      });
    }

    const rawSymbol = url.searchParams.get("symbol") || "EUR/USD";
    const ruleParam = url.searchParams.get("rule_only") === "1";
    const forceParam = url.searchParams.get("force_signal");
    const forceSignal = forceParam == null ? true : forceParam !== "0";
    const mode = resolveEffectiveMode(
      url.searchParams.get("mode") || (ruleParam ? "rule" : "ai"),
      env
    );
    const strictRr = url.searchParams.get("strict_rr") === "1";

    const detected = detectSymbolAndCategory(rawSymbol, url.searchParams.get("category"));
    const marketData = await fetchCascadeBarConfig(detected.symbol, env.TWELVEDATA_API_KEY, ctx, {
      mode,
    });
    const baseDraft = computeDeterministicDraft(detected.symbol, detected.category, marketData);
    const finalDraft =
      mode === "rule"
        ? computeRuleOnlySignal(baseDraft, marketData, strictRr, forceSignal)
        : await computeAiDraft(
            detected.symbol,
            baseDraft,
            marketData,
            env.GEMINI_API_KEY,
            mode,
            strictRr,
            env.GEMINI_MODEL,
            forceSignal
          );

    return jsonResponse({
      ok: true,
      symbol: detected.symbol,
      category: detected.category,
      mode,
      forceRuleOnly: isForceRuleOnly(env),
      signal: finalDraft,
    });
  },
};

function getPriceDecimals(symbol) {
  const upper = String(symbol || "").toUpperCase();
  if (upper.includes("JPY")) return 3;
  if (upper.includes("XAU") || upper.includes("GOLD")) return 2;
  if (upper.includes("XAG") || upper.includes("SILVER")) return 3;
  return 5;
}

function roundPrice(value, symbol) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const decimals = getPriceDecimals(symbol);
  return Number(value.toFixed(decimals));
}

function isForceRuleOnly(env) {
  const v = String(env?.FORCE_RULE_ONLY || "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

function resolveEffectiveMode(requestedMode, env) {
  if (isForceRuleOnly(env)) return "rule";
  return normalizeMode(requestedMode);
}

function findGroupForSymbol(symbol) {
  const upper = String(symbol || "").toUpperCase();
  for (const [group, pairs] of Object.entries(FOREX_MARKETS_BY_GROUP)) {
    if (pairs.includes(upper)) return group;
  }
  return "major";
}

async function handleTelegramWebhook(request, env, ctx) {
  const expectedSecret = env.TELEGRAM_WEBHOOK_SECRET;
  if (expectedSecret) {
    const receivedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (receivedSecret !== expectedSecret) {
      return new Response("Unauthorized", { status: 401 });
    }
  }

  let update;
  try {
    update = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON" }, 400);
  }

  if (update.callback_query) {
    await handleCallbackQuery(update.callback_query, env, ctx);
    return jsonResponse({ ok: true });
  }

  const msg = update.message || update.edited_message;
  if (!msg || !msg.chat?.id) {
    return jsonResponse({ ok: true });
  }

  const chatId = msg.chat.id;
  const text = (msg.text || "").trim();
  if (!text) {
    return jsonResponse({ ok: true });
  }

  if (/^\/ping\b/i.test(text)) {
    const modeLabel = isForceRuleOnly(env) ? "RULE_ONLY (forced)" : "AI + RULE_ONLY";
    await sendTelegramMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      `Pong! Bot aktif (${modeLabel}). Pilih market Forex (Major / Cross 1 / Cross 2) atau tombol Rule di bawah.`,
      buildForexKeyboard("EUR/USD", env, "ai", "major")
    );
    return jsonResponse({ ok: true });
  }

  if (/^\/(start|menu|help)\b/i.test(text)) {
    const menuText = [
      "*Menu Market Forex & Sinyal*",
      "- Major: `/EURUSD`, `/GBPUSD`, `/USDJPY`, `/USDCHF`, `/AUDUSD`, `/USDCAD`, `/NZDUSD`",
      "- Cross: `/EURJPY`, `/GBPJPY`, `/AUDJPY`, `/EURGBP`, `/GBPCHF`, dll.",
      "- Manual `RULE_ONLY`: `/rule EURUSD` atau `/EURUSD --rule`",
      "- `/cek XAU/USD commodity --rule` atau `/cek EUR/USD forex --strict-rr`",
      isForceRuleOnly(env)
        ? "- Status: *FORCE_RULE_ONLY aktif* (AI dilewati)"
        : "- Status: AI aktif (bisa manual `--rule`)",
    ].join("\n");
    await sendTelegramMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      menuText,
      buildForexKeyboard("EUR/USD", env, "ai", "major")
    );
    return jsonResponse({ ok: true });
  }

  const cmd = parseTelegramAnalysisCommand(text, env);
  await runAnalysisAndReply(chatId, cmd, env, ctx, findGroupForSymbol(cmd.symbol));
  return jsonResponse({ ok: true });
}

async function handleCallbackQuery(cb, env, ctx) {
  const cbId = cb.id;
  const cbData = String(cb.data || "");
  const chatId = cb.message?.chat?.id;

  await answerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cbId);
  if (!chatId) return;

  if (cbData.startsWith("menu:")) {
    const requestedGroup = cbData.replace("menu:", "").trim();
    const group = FOREX_MARKETS_BY_GROUP[requestedGroup] ? requestedGroup : "major";
    const defaultSym = FOREX_MARKETS_BY_GROUP[group][0] || "EUR/USD";
    await sendTelegramMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      `Katalog Forex *${group.toUpperCase()}*. Pilih pair (AI) atau tombol Rule (manual RULE_ONLY).`,
      buildForexKeyboard(defaultSym, env, "ai", group)
    );
    return;
  }

  if (cbData.startsWith("fx:") || cbData.startsWith("rule:")) {
    const isRulePrefix = cbData.startsWith("rule:");
    const parts = cbData.split(":");
    const rawSym = parts[1] || "EURUSD";
    const rawMode = isRulePrefix ? "rule" : parts[2] || "ai";
    const groupParam = isRulePrefix ? parts[2] : parts[3];
    const detected = detectSymbolAndCategory(rawSym);
    const group = FOREX_MARKETS_BY_GROUP[groupParam]
      ? groupParam
      : findGroupForSymbol(detected.symbol);

    const cmd = {
      symbol: detected.symbol,
      category: detected.category,
      mode: resolveEffectiveMode(rawMode, env),
      strictRr: false,
      forceSignal: true,
    };
    await runAnalysisAndReply(chatId, cmd, env, ctx, group);
    return;
  }

  if (cbData.startsWith("refresh:")) {
    const [, rawSym = "EURUSD", rawMode = "ai", groupParam = "major"] = cbData.split(":");
    const detected = detectSymbolAndCategory(rawSym);
    const group = FOREX_MARKETS_BY_GROUP[groupParam]
      ? groupParam
      : findGroupForSymbol(detected.symbol);
    const cmd = {
      symbol: detected.symbol,
      category: detected.category,
      mode: resolveEffectiveMode(rawMode, env),
      strictRr: false,
      forceSignal: true,
    };
    await runAnalysisAndReply(chatId, cmd, env, ctx, group);
    return;
  }

  await sendTelegramMessage(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    "Aksi tidak dikenali. Pilih grup Forex di bawah.",
    buildForexKeyboard("EUR/USD", env, "ai", "major")
  );
}

async function runAnalysisAndReply(chatId, cmd, env, ctx, group = "major") {
  const effectiveMode = resolveEffectiveMode(cmd.mode, env);
  const forceSignal = cmd.forceSignal !== false;
  const marketData = await fetchCascadeBarConfig(cmd.symbol, env.TWELVEDATA_API_KEY, ctx, {
    mode: effectiveMode,
  });
  const baseDraft = computeDeterministicDraft(cmd.symbol, cmd.category, marketData);
  const finalDraft =
    effectiveMode === "rule"
      ? computeRuleOnlySignal(baseDraft, marketData, cmd.strictRr, forceSignal)
      : await computeAiDraft(
          cmd.symbol,
          baseDraft,
          marketData,
          env.GEMINI_API_KEY,
          effectiveMode,
          cmd.strictRr,
          env.GEMINI_MODEL,
          forceSignal
        );

  const formatted = formatSignalMessage({ ...finalDraft, modeUsed: effectiveMode }, cmd.strictRr);
  await sendTelegramMessage(
    env.TELEGRAM_BOT_TOKEN,
    chatId,
    formatted,
    buildForexKeyboard(cmd.symbol, env, effectiveMode, group)
  );
}

function buildForexKeyboard(activeSymbol = "EUR/USD", env = null, activeMode = "ai", group = "major") {
  const validGroup = FOREX_MARKETS_BY_GROUP[group] ? group : "major";
  const pairs = FOREX_MARKETS_BY_GROUP[validGroup];
  const rows = [];

  for (let i = 0; i < pairs.length; i += 2) {
    const chunk = pairs.slice(i, i + 2).map((sym) => ({
      text: `FX ${sym}`,
      callback_data: `fx:${sym.replace("/", "")}:ai:${validGroup}`,
    }));
    rows.push(chunk);
  }

  const cleanActive = String(activeSymbol || "EUR/USD").replace("/", "");
  const effectiveMode = env ? resolveEffectiveMode(activeMode, env) : normalizeMode(activeMode);

  rows.push([
    { text: `Rule ${activeSymbol}`, callback_data: `rule:${cleanActive}:${validGroup}` },
    {
      text: `Refresh (${effectiveMode.toUpperCase()})`,
      callback_data: `refresh:${cleanActive}:${effectiveMode}:${validGroup}`,
    },
  ]);

  rows.push([
    { text: "Major", callback_data: "menu:major" },
    { text: "Cross 1", callback_data: "menu:cross1" },
    { text: "Cross 2", callback_data: "menu:cross2" },
  ]);

  return { inline_keyboard: rows };
}

function normalizeMode(raw) {
  return String(raw || "").toLowerCase() === "rule" ? "rule" : "ai";
}

function parseTelegramAnalysisCommand(text, env = null) {
  const strictRr = /--strict-rr\b/i.test(text);
  const noForce = /--no-force\b/i.test(text);
  const explicitRule = /^\/rule\b/i.test(text) || /--rule\b/i.test(text);
  const mode = resolveEffectiveMode(explicitRule ? "rule" : "ai", env);

  const cleaned = text
    .replace(/^\/(cek|rule)\b/i, "")
    .replace(/^\/([a-z0-9/]+)(?:@[a-z0-9_]+)?/i, "$1")
    .replace(/--(rule|max|chunks|strict-rr|no-force)\b/gi, "")
    .trim();

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const rawSymbol = tokens[0] || "EUR/USD";
  const rawCategory = tokens[1] || null;
  const detected = detectSymbolAndCategory(rawSymbol, rawCategory);

  return {
    symbol: detected.symbol,
    category: detected.category,
    mode,
    strictRr,
    forceSignal: !noForce,
  };
}

function detectSymbolAndCategory(rawSymbol, explicitCategory = null) {
  const upper = String(rawSymbol || "EUR/USD").toUpperCase().replace(/\s+/g, "");
  const compact = upper.replace("/", "");

  if (compact === "XAUUSD" || compact === "GOLD") {
    return { symbol: "XAU/USD", category: explicitCategory || "commodity" };
  }
  if (compact === "XAGUSD" || compact === "SILVER") {
    return { symbol: "XAG/USD", category: explicitCategory || "commodity" };
  }

  if (compact.length === 6 && /^[A-Z]{6}$/.test(compact)) {
    const formatted = `${compact.slice(0, 3)}/${compact.slice(3)}`;
    const base = compact.slice(0, 3);
    const quote = compact.slice(3);
    const isForex =
      ALL_FOREX_PAIRS.has(formatted) ||
      (FOREX_CURRENCIES.has(base) && FOREX_CURRENCIES.has(quote));

    return {
      symbol: formatted,
      category: explicitCategory || (isForex ? "forex" : "commodity"),
    };
  }

  return {
    symbol: upper.includes("/") ? upper : "EUR/USD",
    category: explicitCategory || "forex",
  };
}

function getBarConfig(mode) {
  return BAR_CONFIG_BY_MODE[normalizeMode(mode)];
}

async function fetchCascadeBarConfig(symbol, apiKey, ctx, { mode = "ai" } = {}) {
  const cfg = getBarConfig(mode);
  if (!apiKey) {
    return {
      referencePrice: 1.0542,
      monthly: [],
      d1: { candles: [] },
      h4: { candles: [] },
      h1: { candles: [] },
    };
  }

  const intervals = [
    { key: "d1", interval: "1day", outputsize: cfg.d1.outputsize },
    { key: "h4", interval: "4h", outputsize: cfg.h4.outputsize },
    { key: "h1", interval: "1h", outputsize: cfg.h1.outputsize },
  ];

  const results = await Promise.all(
    intervals.map(async ({ key, interval, outputsize }) => {
      const endpoint =
        `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}` +
        `&interval=${encodeURIComponent(interval)}&outputsize=${outputsize}&apikey=${encodeURIComponent(apiKey)}`;
      try {
        const res = await fetch(
          endpoint,
          ctx ? { cf: { cacheTtl: 120, cacheEverything: true } } : undefined
        );
        const json = await res.json();
        const values = Array.isArray(json?.values) ? [...json.values].reverse() : [];
        const candles = values.map((v) => ({
          datetime: v.datetime,
          open: Number(v.open),
          high: Number(v.high),
          low: Number(v.low),
          close: Number(v.close),
        }));
        return [key, { candles }];
      } catch {
        return [key, { candles: [] }];
      }
    })
  );

  const map = Object.fromEntries(results);
  const ref =
    map.h1?.candles?.at(-1)?.close ??
    map.h4?.candles?.at(-1)?.close ??
    map.d1?.candles?.at(-1)?.close ??
    0;

  return {
    referencePrice: ref,
    monthly: [],
    d1: map.d1 || { candles: [] },
    h4: map.h4 || { candles: [] },
    h1: map.h1 || { candles: [] },
  };
}

function buildTimeframeMetrics(candles, fallbackPrice) {
  if (!Array.isArray(candles) || candles.length < 2) {
    return {
      atr: 0,
      regime: "NORMAL",
      struct: "NEUTRAL",
      maxSpan: 0,
      swingHigh: fallbackPrice,
      swingLow: fallbackPrice,
      lastClose: fallbackPrice,
      bars: candles?.length || 0,
    };
  }

  const trs = [];
  let minLow = Infinity;
  let maxHigh = -Infinity;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (Number.isFinite(c.low) && c.low < minLow) minLow = c.low;
    if (Number.isFinite(c.high) && c.high > maxHigh) maxHigh = c.high;

    const prevClose = i > 0 ? candles[i - 1].close : c.open;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    if (Number.isFinite(tr)) trs.push(tr);
  }

  const period = Math.min(14, trs.length);
  const atr = period ? trs.slice(-period).reduce((a, b) => a + b, 0) / period : 0;
  const maxSpan = Number.isFinite(maxHigh - minLow) ? maxHigh - minLow : 0;

  const first = candles[0].close;
  const last = candles.at(-1).close;
  const pct = first ? (last - first) / first : 0;
  const struct = pct > 0.008 ? "BULLISH" : pct < -0.008 ? "BEARISH" : "NEUTRAL";

  const avgTr = trs.reduce((a, b) => a + b, 0) / (trs.length || 1);
  const regime = atr > avgTr * 1.35 ? "HIGH" : atr < avgTr * 0.65 ? "LOW" : "NORMAL";

  return {
    atr,
    regime,
    struct,
    maxSpan,
    swingHigh: Number.isFinite(maxHigh) ? maxHigh : fallbackPrice,
    swingLow: Number.isFinite(minLow) ? minLow : fallbackPrice,
    lastClose: Number.isFinite(last) ? last : fallbackPrice,
    bars: candles.length,
  };
}

function computeDeterministicDraft(symbol, category, marketData) {
  const ref = marketData.referencePrice || 0;
  const m1D = buildTimeframeMetrics(marketData.d1?.candles, ref);
  const m4H = buildTimeframeMetrics(marketData.h4?.candles, ref);
  const m1H = buildTimeframeMetrics(marketData.h1?.candles, ref);

  return {
    symbol,
    category,
    referencePrice: ref,
    ref1D: m1D.lastClose,
    ref4H: m4H.lastClose,
    ref1H: m1H.lastClose,
    signal: "WAIT",
    orderType: "NONE",
    source: "RULE",
    forcedSignal: false,
    slSource: "NONE",
    entry: null,
    sl: null,
    tp1: null,
    tp2: null,
    atr1d: m1D.atr,
    atr4h: m4H.atr,
    atr1h: m1H.atr,
    vol1D: { regime: m1D.regime },
    vol4H: { regime: m4H.regime },
    vol1H: { regime: m1H.regime },
    struct1D: m1D.struct,
    struct4H: m4H.struct,
    struct1H: m1H.struct,
    maxMove1D: { maxSpan: m1D.maxSpan, bars: m1D.bars, swingHigh: m1D.swingHigh, swingLow: m1D.swingLow },
    maxMove4H: { maxSpan: m4H.maxSpan, bars: m4H.bars, swingHigh: m4H.swingHigh, swingLow: m4H.swingLow },
    maxMove1H: { maxSpan: m1H.maxSpan, bars: m1H.bars, swingHigh: m1H.swingHigh, swingLow: m1H.swingLow },
    validationReason: "Menunggu evaluasi",
    ruleReason: "Menunggu konfirmasi struktur 1D, 4H, dan 1H.",
    rr: { tp1: null, tp2: null },
  };
}

function findNearestSwingLevel(candles, side, entry, atr) {
  const list = Array.isArray(candles) ? candles : [];
  if (list.length < 3 || !Number.isFinite(entry)) return null;

  const buffer = atr > 0 ? atr * 0.15 : Math.abs(entry) * 0.0005;
  const swings = [];

  for (let i = 1; i < list.length - 1; i++) {
    const prev = list[i - 1];
    const curr = list[i];
    const next = list[i + 1];

    if (side === "BUY") {
      const isSwingLow =
        Number.isFinite(curr.low) &&
        curr.low <= prev.low &&
        curr.low <= next.low &&
        curr.low < entry;
      if (isSwingLow) {
        swings.push({ price: curr.low, idx: i, dist: entry - curr.low });
      }
    } else if (side === "SELL") {
      const isSwingHigh =
        Number.isFinite(curr.high) &&
        curr.high >= prev.high &&
        curr.high >= next.high &&
        curr.high > entry;
      if (isSwingHigh) {
        swings.push({ price: curr.high, idx: i, dist: curr.high - entry });
      }
    }
  }

  if (!swings.length) return null;

  const minDist = atr > 0 ? atr * 0.25 : 0;
  const valid = swings.filter((s) => s.dist >= minDist);
  const pool = valid.length ? valid : swings;

  pool.sort((a, b) => a.dist - b.dist || b.idx - a.idx);
  const nearest = pool[0].price;
  return side === "BUY" ? nearest - buffer : nearest + buffer;
}

function resolveStopLossFromSR(signal, entry, atr, marketData, baseDraft) {
  const side = signal === "BUY LIMIT" ? "BUY" : signal === "SELL LIMIT" ? "SELL" : null;
  if (!side || !Number.isFinite(entry)) {
    return { sl: null, sourceTf: "NONE", usedSr: false };
  }

  const fallbackSl = side === "BUY" ? entry - atr * 1.2 : entry + atr * 1.2;
  const sources = [
    { tf: "1H", candles: marketData?.h1?.candles, maxSpan: baseDraft?.maxMove1H?.maxSpan },
    { tf: "4H", candles: marketData?.h4?.candles, maxSpan: baseDraft?.maxMove4H?.maxSpan },
    { tf: "1D", candles: marketData?.d1?.candles, maxSpan: baseDraft?.maxMove1D?.maxSpan },
  ];

  for (const src of sources) {
    const candidateSl = findNearestSwingLevel(src.candles, side, entry, atr);
    if (candidateSl == null || !Number.isFinite(candidateSl)) continue;

    const risk = Math.abs(entry - candidateSl);
    const maxAllowed = src.maxSpan && src.maxSpan > 0 ? src.maxSpan * 1.5 : Infinity;
    const rightSide = side === "BUY" ? candidateSl < entry : candidateSl > entry;

    if (rightSide && risk > 0 && risk <= maxAllowed) {
      return { sl: candidateSl, sourceTf: `SR_${src.tf}`, usedSr: true };
    }
  }

  return { sl: fallbackSl, sourceTf: "ATR_FALLBACK", usedSr: false };
}

function computeRiskReward(draft) {
  if (!draft.entry || !draft.sl || draft.entry === draft.sl) {
    return { tp1: null, tp2: null };
  }
  const risk = Math.abs(draft.entry - draft.sl);
  if (!risk) return { tp1: null, tp2: null };
  return {
    tp1: draft.tp1 != null ? Math.abs(draft.tp1 - draft.entry) / risk : null,
    tp2: draft.tp2 != null ? Math.abs(draft.tp2 - draft.entry) / risk : null,
  };
}

function computeRuleOnlySignal(baseDraft, marketData, strictRr = false, forceSignal = true) {
  const candidatesTf = [
    {
      tf: "1D",
      struct: baseDraft.struct1D,
      atr: baseDraft.atr1d,
      ref: baseDraft.ref1D || baseDraft.referencePrice,
      move: baseDraft.maxMove1D,
    },
    {
      tf: "4H",
      struct: baseDraft.struct4H,
      atr: baseDraft.atr4h,
      ref: baseDraft.ref4H || baseDraft.referencePrice,
      move: baseDraft.maxMove4H,
    },
    {
      tf: "1H",
      struct: baseDraft.struct1H,
      atr: baseDraft.atr1h,
      ref: baseDraft.ref1H || baseDraft.referencePrice,
      move: baseDraft.maxMove1H,
    },
  ];

  let score = 0;
  for (const item of candidatesTf) {
    if (item.struct === "BULLISH") score += 1;
    else if (item.struct === "BEARISH") score -= 1;
  }

  const anchor = candidatesTf.find((x) => x.atr > 0 && x.ref > 0) || candidatesTf[2];
  const ref = anchor?.ref || baseDraft.referencePrice || 0;
  const atr =
    anchor?.atr ||
    baseDraft.atr1h ||
    baseDraft.atr4h ||
    baseDraft.atr1d ||
    (ref ? ref * 0.002 : 0);

  if (!ref || !atr) {
    return {
      ...baseDraft,
      signal: "WAIT",
      orderType: "NONE",
      source: "RULE_ONLY",
      forcedSignal: false,
      slSource: "NONE",
      validationReason: "Data OHLC kosong",
    };
  }

  let signal = "WAIT";
  let forcedSignal = false;
  let ruleReason = `Skor independen 1D/4H/1H=${score}.`;

  if (score > 0) {
    signal = "BUY LIMIT";
    ruleReason = `Independen BULLISH (skor ${score}: 1D=${baseDraft.struct1D}, 4H=${baseDraft.struct4H}, 1H=${baseDraft.struct1H}).`;
  } else if (score < 0) {
    signal = "SELL LIMIT";
    ruleReason = `Independen BEARISH (skor ${score}: 1D=${baseDraft.struct1D}, 4H=${baseDraft.struct4H}, 1H=${baseDraft.struct1H}).`;
  } else if (forceSignal) {
    const mid =
      anchor?.move?.swingHigh != null && anchor?.move?.swingLow != null
        ? (anchor.move.swingHigh + anchor.move.swingLow) / 2
        : ref;
    signal = ref <= mid ? "BUY LIMIT" : "SELL LIMIT";
    forcedSignal = true;
    ruleReason = `[FORCED] 1D/4H/1H netral (skor 0) -> paksa ${signal} dari posisi range (${anchor.tf}).`;
  }

  let entry = null;
  let sl = null;
  let tp1 = null;
  let tp2 = null;
  let slSource = "NONE";

  if (signal === "SELL LIMIT") {
    const rawEntry = ref + atr * 0.7;
    const sr = resolveStopLossFromSR(signal, rawEntry, atr, marketData, baseDraft);
    entry = roundPrice(rawEntry, baseDraft.symbol);
    sl = roundPrice(sr.sl, baseDraft.symbol);
    tp1 = roundPrice(rawEntry - atr * 0.95, baseDraft.symbol);
    tp2 = roundPrice(rawEntry - atr * 2.8, baseDraft.symbol);
    slSource = sr.sourceTf;
    ruleReason = `${ruleReason} SL=${slSource}.`;
  } else if (signal === "BUY LIMIT") {
    const rawEntry = ref - atr * 0.7;
    const sr = resolveStopLossFromSR(signal, rawEntry, atr, marketData, baseDraft);
    entry = roundPrice(rawEntry, baseDraft.symbol);
    sl = roundPrice(sr.sl, baseDraft.symbol);
    tp1 = roundPrice(rawEntry + atr * 0.95, baseDraft.symbol);
    tp2 = roundPrice(rawEntry + atr * 2.8, baseDraft.symbol);
    slSource = sr.sourceTf;
    ruleReason = `${ruleReason} SL=${slSource}.`;
  }

  const candidate = {
    ...baseDraft,
    signal,
    orderType: signal === "WAIT" ? "NONE" : signal,
    source: "RULE_ONLY",
    forcedSignal,
    slSource,
    entry,
    sl,
    tp1,
    tp2,
    ruleReason,
  };
  candidate.rr = computeRiskReward(candidate);

  if (strictRr && signal !== "WAIT" && (candidate.rr.tp1 ?? 0) < RR_POLICY.minRR1) {
    return {
      ...candidate,
      signal: "WAIT",
      orderType: "NONE",
      validationReason: `R:R TP1 ${(candidate.rr.tp1 ?? 0).toFixed(2)} < ${RR_POLICY.minRR1}`,
    };
  }

  return {
    ...candidate,
    validationReason: forcedSignal ? "Rule paksa sinyal aktif (SL S/R)" : "Rule independen OK (SL S/R)",
  };
}

function validateAiDraftNoRR(candidate, spans) {
  if (!["BUY LIMIT", "SELL LIMIT", "WAIT"].includes(candidate.signal)) {
    return { valid: false, reason: "Sinyal tidak valid" };
  }
  if (candidate.signal === "WAIT") {
    return { valid: true, reason: "WAIT" };
  }
  if (!candidate.entry || !candidate.sl || !candidate.tp1) {
    return { valid: false, reason: "Level Entry/SL/TP1 tidak lengkap" };
  }
  if (spans.maxSpan1H && Math.abs(candidate.entry - candidate.sl) > spans.maxSpan1H * 1.5) {
    return { valid: false, reason: "SL melebihi batas span 1H" };
  }
  return { valid: true, reason: "AI draft valid" };
}

function finalizeDraftWithRR(baseDraft, candidate, check, strictRr) {
  const rr = computeRiskReward(candidate);
  if (strictRr && candidate.signal !== "WAIT" && (rr.tp1 ?? 0) < RR_POLICY.minRR1) {
    return {
      ...baseDraft,
      signal: "WAIT",
      orderType: "NONE",
      source: "RULE",
      forcedSignal: false,
      rr,
      validationReason: `Strict R:R gagal (${(rr.tp1 ?? 0).toFixed(2)})`,
      ruleReason: `${candidate.ruleReason} (WAIT: R:R di bawah batas)`,
    };
  }
  return {
    ...candidate,
    orderType: candidate.signal === "WAIT" ? "NONE" : candidate.signal,
    rr,
    validationReason: candidate.forcedSignal ? "AI paksa sinyal aktif" : check.reason,
  };
}

async function computeAiDraft(
  symbol,
  baseDraft,
  marketData,
  apiKey,
  mode = "ai",
  strictRr = false,
  modelName = DEFAULT_GEMINI_MODEL,
  forceSignal = true
) {
  if (normalizeMode(mode) === "rule" || !apiKey) {
    return computeRuleOnlySignal(baseDraft, marketData, strictRr, forceSignal);
  }

  const model = String(modelName || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
  const cfg = getBarConfig(mode);
  const allNeutral =
    baseDraft.struct1D === "NEUTRAL" &&
    baseDraft.struct4H === "NEUTRAL" &&
    baseDraft.struct1H === "NEUTRAL";

  const promptPayload = {
    symbol,
    referencePrice: marketData.referencePrice,
    refs: { d1: baseDraft.ref1D, h4: baseDraft.ref4H, h1: baseDraft.ref1H },
    forceSignalWhenNeutral: forceSignal && allNeutral,
    orderInstruction: forceSignal
      ? "Evaluasi 1D, 4H, dan 1H secara independen. Tempatkan SL di support/resistance terdekat. Jika semuanya netral, tetap pilih BUY LIMIT atau SELL LIMIT terbaik dan set forced=true."
      : "Gunakan BUY LIMIT, SELL LIMIT, atau WAIT dengan SL di support/resistance terdekat.",
    barsUsed: {
      d1: marketData.d1?.candles?.length || 0,
      h4: marketData.h4?.candles?.length || 0,
      h1: marketData.h1?.candles?.length || 0,
    },
    metrics: {
      d1: { atr: baseDraft.atr1d, regime: baseDraft.vol1D?.regime, struct: baseDraft.struct1D },
      h4: { atr: baseDraft.atr4h, regime: baseDraft.vol4H?.regime, struct: baseDraft.struct4H },
      h1: { atr: baseDraft.atr1h, regime: baseDraft.vol1H?.regime, struct: baseDraft.struct1H },
    },
    d1RecentAsc: (marketData.d1?.candles || []).slice(-cfg.d1.promptBars),
    h4RecentAsc: (marketData.h4?.candles || []).slice(-cfg.h4.promptBars),
    h1RecentAsc: (marketData.h1?.candles || []).slice(-cfg.h1.promptBars),
  };

  const body = {
    contents: [
      {
        role: "user",
        parts: [
          {
            text:
              "Analisis 1D, 4H, dan 1H secara independen. Balas JSON saja: " +
              '{"signal":"BUY LIMIT|SELL LIMIT|WAIT","forced":boolean,"entry":number|null,"sl":number|null,"tp1":number|null,"tp2":number|null,"reason":"string"}\n' +
              JSON.stringify(promptPayload),
          },
        ],
      },
    ],
    generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
  };

  const endpoint =
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent` +
    `?key=${encodeURIComponent(apiKey)}`;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const fallback = computeRuleOnlySignal(baseDraft, marketData, strictRr, forceSignal);
      return {
        ...fallback,
        validationReason: `Gemini HTTP ${res.status} (${model})`,
        ruleReason: `${fallback.ruleReason} (Fallback rule: Gemini HTTP ${res.status})`,
      };
    }

    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const parsed = JSON.parse(rawText);

    const isForced = Boolean(parsed.forced) || (forceSignal && allNeutral && parsed.signal !== "WAIT");
    const rawEntry = parsed.entry != null ? Number(parsed.entry) : null;
    let rawSl = parsed.sl != null ? Number(parsed.sl) : null;
    let slSource = "AI";

    if (
      (parsed.signal === "BUY LIMIT" || parsed.signal === "SELL LIMIT") &&
      Number.isFinite(rawEntry) &&
      (!Number.isFinite(rawSl) ||
        (baseDraft.maxMove1H?.maxSpan &&
          Math.abs(rawEntry - rawSl) > baseDraft.maxMove1H.maxSpan * 1.5))
    ) {
      const sr = resolveStopLossFromSR(
        parsed.signal,
        rawEntry,
        baseDraft.atr1h || baseDraft.atr4h || baseDraft.atr1d || 0,
        marketData,
        baseDraft
      );
      if (sr.sl != null) {
        rawSl = sr.sl;
        slSource = sr.sourceTf;
      }
    }

    const candidate = {
      ...baseDraft,
      signal: parsed.signal || "WAIT",
      forcedSignal: isForced,
      slSource,
      entry: roundPrice(rawEntry, symbol),
      sl: roundPrice(rawSl, symbol),
      tp1: roundPrice(parsed.tp1 != null ? Number(parsed.tp1) : null, symbol),
      tp2: roundPrice(parsed.tp2 != null ? Number(parsed.tp2) : null, symbol),
      ruleReason: isForced
        ? `[FORCED] ${parsed.reason || baseDraft.ruleReason}`
        : parsed.reason || baseDraft.ruleReason,
      source: "AI",
    };

    const check = validateAiDraftNoRR(candidate, {
      maxSpan1H: baseDraft.maxMove1H?.maxSpan,
    });
    if (!check.valid) {
      return computeRuleOnlySignal(
        {
          ...baseDraft,
          ruleReason: `${candidate.ruleReason} (Fallback rule: ${check.reason})`,
        },
        marketData,
        strictRr,
        forceSignal
      );
    }

    return finalizeDraftWithRR(baseDraft, candidate, check, strictRr);
  } catch {
    const fallback = computeRuleOnlySignal(baseDraft, marketData, strictRr, forceSignal);
    return {
      ...fallback,
      validationReason: `Gemini error (${model})`,
      ruleReason: `${fallback.ruleReason} (Fallback rule: AI error)`,
    };
  }
}

function formatSignalMessage(draft, strictRr = false) {
  const labelCat = draft.category === "commodity" ? "Komoditas" : "Forex";
  const forcedTag = draft.forcedSignal ? " [FORCED]" : "";
  const decimals = getPriceDecimals(draft.symbol);
  const fmtPrice = (n) =>
    typeof n === "number" && Number.isFinite(n) ? n.toFixed(decimals) : "-";
  const fmtMetric = (n) =>
    typeof n === "number" && Number.isFinite(n) ? n.toFixed(decimals + 1) : "-";

  const lines = [
    `*${draft.symbol} (${labelCat}) — ${draft.signal}${forcedTag}*`,
    `Mode: ${draft.source}${draft.modeUsed === "rule" ? " (manual)" : ""}${draft.forcedSignal ? " (forced)" : ""}${strictRr ? " (strict-rr)" : ""}`,
    `Ref: \`${fmtPrice(draft.referencePrice)}\` (1D \`${fmtPrice(draft.ref1D)}\` | 4H \`${fmtPrice(draft.ref4H)}\` | 1H \`${fmtPrice(draft.ref1H)}\`)`,
    `1D: ATR \`${fmtMetric(draft.atr1d)}\` (${draft.vol1D?.regime}, ${draft.struct1D}) | Span \`${fmtPrice(draft.maxMove1D?.maxSpan)}\` (${draft.maxMove1D?.bars || 0} bar)`,
    `4H: ATR \`${fmtMetric(draft.atr4h)}\` (${draft.vol4H?.regime}, ${draft.struct4H}) | Span \`${fmtPrice(draft.maxMove4H?.maxSpan)}\` (${draft.maxMove4H?.bars || 0} bar)`,
    `1H: ATR \`${fmtMetric(draft.atr1h)}\` (${draft.vol1H?.regime}, ${draft.struct1H}) | Span \`${fmtPrice(draft.maxMove1H?.maxSpan)}\` (${draft.maxMove1H?.bars || 0} bar)`,
  ];

  if (draft.signal !== "WAIT") {
    lines.push(`Entry: \`${fmtPrice(draft.entry)}\` | SL: \`${fmtPrice(draft.sl)}\` (${draft.slSource || "SR"})`);
    lines.push(`TP1: \`${fmtPrice(draft.tp1)}\` | TP2: \`${fmtPrice(draft.tp2)}\``);
    const rr1 = draft.rr?.tp1 != null ? `1:${draft.rr.tp1.toFixed(2)}` : "-";
    const rr2 = draft.rr?.tp2 != null ? `1:${draft.rr.tp2.toFixed(2)}` : "-";
    lines.push(`R:R: TP1 \`${rr1}\` | TP2 \`${rr2}\``);
  }

  lines.push(`Validator: ${draft.validationReason}`);
  lines.push(`Catatan: ${draft.ruleReason}`);
  return lines.join("\n");
}

async function answerCallbackQuery(token, callbackQueryId) {
  if (!token || !callbackQueryId) return;
  await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackQueryId }),
  }).catch(() => {});
}

async function sendTelegramMessage(token, chatId, text, replyMarkup = null) {
  if (!token || !chatId) return { ok: false };
  const endpoint = `https://api.telegram.org/bot${token}/sendMessage`;
  const payload = {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  };

  let res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, parse_mode: "Markdown" }),
  });

  if (!res.ok) {
    res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        text: String(text).replace(/[*`]/g, ""),
      }),
    });
  }

  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && data?.ok !== false, data };
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
