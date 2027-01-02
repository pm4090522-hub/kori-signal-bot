const LIST_LABELS = {
  1: "Utama",
  2: "Komoditas & Logam",
  3: "Kripto",
  4: "Forex Minor",
  5: "Cross Pair",
  6: "Indeks",
  7: "Pasangan Tambahan",
};

const LISTS = {
  1: ["XAU/USD", "EUR/USD", "GBP/USD", "USD/JPY"],
  2: ["XAG/USD", "WTI/USD", "XBR/USD", "XNG/USD"],
  3: ["BTC/USD", "ETH/USD", "SOL/USD", "BNB/USD"],
  4: ["AUD/USD", "NZD/USD", "USD/CHF", "USD/CAD"],
  5: ["EUR/JPY", "GBP/JPY", "EUR/GBP", "AUD/JPY"],
  6: ["SPX", "NDX", "DJI", "IXIC"],
  7: ["EUR/AUD", "GBP/AUD", "USD/SGD", "USD/IDR"],
};

const FOREX_GROUPS = {
  major: [
    "EUR/USD", "GBP/USD", "USD/JPY", "USD/CHF",
    "AUD/USD", "USD/CAD", "NZD/USD",
  ],
  minor: [
    "EUR/GBP", "EUR/AUD", "EUR/CAD", "EUR/NZD",
    "GBP/AUD", "GBP/CAD", "GBP/NZD", "AUD/CAD",
    "AUD/NZD", "CAD/JPY", "CHF/JPY", "NZD/JPY",
  ],
  cross: [
    "EUR/JPY", "GBP/JPY", "AUD/JPY", "EUR/CHF",
    "GBP/CHF", "AUD/CHF", "CAD/CHF", "EUR/SGD",
    "USD/SGD", "USD/IDR",
  ],
};

const GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "gemini-1.5-flash",
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === "/api/analyze" && request.method === "POST") {
      return handleWebAnalyze(request, env, ctx);
    }

    if (request.method !== "POST") {
      return new Response("Kori-signal-bot active", { status: 200 });
    }

    if (env.WEBHOOK_SECRET) {
      const secret = request.headers.get("x-telegram-bot-api-secret-token");
      if (secret !== env.WEBHOOK_SECRET) {
        return new Response("Unauthorized", { status: 401 });
      }
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    if (update?.callback_query) {
      const cq = update.callback_query;
      const chatId = String(cq.message?.chat?.id || "");
      const messageId = cq.message?.message_id;
      const data = String(cq.data || "");

      if (env.ALLOWED_CHAT_ID && chatId !== String(env.ALLOWED_CHAT_ID)) {
        await answerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id, "Akses ditolak");
        return new Response("OK", { status: 200 });
      }

      if (data === "noop") {
        await answerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id);
        return new Response("OK", { status: 200 });
      }

      if (data.startsWith("grp:")) {
        const [, group = "major", pageStr = "0"] = data.split(":");
        const page = Number(pageStr) || 0;
        await answerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id);
        await editTelegramMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          messageId,
          `Pilih pair Forex (${group.toUpperCase()}):`,
          buildForexKeyboard(group, page)
        );
        return new Response("OK", { status: 200 });
      }

      if (data.startsWith("fx:")) {
        const [, rawSymbol, group = "major", pageStr = "0"] = data.split(":");
        const page = Number(pageStr) || 0;
        const symbol = normalizeSymbol(rawSymbol);
        await answerCallbackQuery(
          env.TELEGRAM_BOT_TOKEN,
          cq.id,
          `Mengecek ${symbol}...`
        );

        const signalText = await evaluateSymbolSignal(symbol, env, ctx);
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          signalText,
          buildSignalActionKeyboard(symbol, group, page)
        );
        return new Response("OK", { status: 200 });
      }

      await answerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id);
      return new Response("OK", { status: 200 });
    }

    const msg = update?.message;
    if (!msg?.text) {
      return new Response("OK", { status: 200 });
    }

    const chatId = String(msg.chat.id);
    if (env.ALLOWED_CHAT_ID && chatId !== String(env.ALLOWED_CHAT_ID)) {
      return new Response("OK", { status: 200 });
    }

    const text = msg.text.trim();

    if (text === "/forex" || text.startsWith("/forex ")) {
      await sendTelegram(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        "Pilih pair Forex (MAJOR):",
        buildForexKeyboard("major", 0)
      );
      return new Response("OK", { status: 200 });
    }

    if (text === "/daftar" || text.startsWith("/daftar ")) {
      const lines = Object.entries(LIST_LABELS).map(
        ([k, v]) => `${k}. ${v} (${(LISTS[k] || []).join(", ")})`
      );
      await sendTelegram(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        `Daftar Kategori:\n${lines.join("\n")}`
      );
      return new Response("OK", { status: 200 });
    }

    if (text === "/cek" || text.startsWith("/cek ")) {
      const arg = text.replace(/^\/cek\s*/i, "").trim();
      const parts = arg.split(/\s+/).filter(Boolean);

      let cat = 1;
      let requestedPair = null;

      if (parts.length === 0) {
        cat = 1;
      } else if (/^[1-7]$/.test(parts[0])) {
        cat = Number(parts[0]);
        requestedPair = parts[1] || null;
      } else {
        requestedPair = parts[0];
      }

      const defaultSymbols = LISTS[cat] || LISTS[1];
      const targetSymbol = normalizeSymbol(requestedPair) || defaultSymbols[0];

      const signalText = await evaluateSymbolSignal(targetSymbol, env, ctx, cat);
      await sendTelegram(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        signalText,
        buildSignalActionKeyboard(targetSymbol, "major", 0)
      );
      return new Response("OK", { status: 200 });
    }

    await sendTelegram(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      "Perintah tersedia: /forex, /daftar, atau /cek <1-7> [PAIR]"
    );
    return new Response("OK", { status: 200 });
  },
};

async function handleWebAnalyze(request, env, ctx) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "Payload JSON tidak valid" },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  const symbol = normalizeSymbol(body?.symbol || "EUR/USD");
  if (!symbol) {
    return Response.json(
      { error: "Simbol tidak valid" },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  const category = inferCategoryFromSymbol(symbol, Number(body?.category) || null);
  const style = String(body?.style || "Adaptive Limit Order (4H & 1H)");
  const notes = String(body?.notes || "").trim();

  const marketData = await fetchMultiTimeframeOHLC(
    symbol,
    env.TWELVEDATA_API_KEY,
    ctx
  );

  if (!marketData.hasCandles) {
    return Response.json(
      { error: marketData.error || "Data OHLC tidak tersedia" },
      { status: 502, headers: CORS_HEADERS }
    );
  }

  const draft = await computeAiDraft(
    symbol,
    category,
    marketData,
    env.GEMINI_API_KEY,
    env,
    style,
    notes
  );
  const markdown = await buildOhlcTerminalMarkdown(
    draft,
    marketData,
    style,
    notes,
    env
  );

  return Response.json(
    { symbol, draft, markdown },
    { status: 200, headers: CORS_HEADERS }
  );
}

function inferCategoryFromSymbol(symbol, explicitCat = null) {
  if (explicitCat && LIST_LABELS[explicitCat]) return explicitCat;
  if (
    symbol.startsWith("BTC") ||
    symbol.startsWith("ETH") ||
    symbol.startsWith("SOL") ||
    symbol.startsWith("BNB")
  ) {
    return 3;
  }
  if (
    symbol.startsWith("XAG") ||
    symbol.startsWith("WTI") ||
    symbol.startsWith("XBR") ||
    symbol.startsWith("XNG")
  ) {
    return 2;
  }
  if (["SPX", "NDX", "DJI", "IXIC"].includes(symbol)) return 6;
  if (FOREX_GROUPS.major.includes(symbol)) return 1;
  if (FOREX_GROUPS.minor.includes(symbol)) return 4;
  if (FOREX_GROUPS.cross.includes(symbol)) return 5;
  return 1;
}

async function evaluateSymbolSignal(symbol, env, ctx, explicitCat = null) {
  const cat = inferCategoryFromSymbol(symbol, explicitCat);
  const marketData = await fetchMultiTimeframeOHLC(
    symbol,
    env.TWELVEDATA_API_KEY,
    ctx
  );

  if (!marketData.hasValidData) {
    return `📊 ${symbol} (AI OHLC) | Data pasar tidak tersedia (${
      marketData.error || "cek simbol/API key TwelveData"
    }). Signal tidak diterbitkan.`;
  }

  const draft = await computeAiDraft(
    symbol,
    cat,
    marketData,
    env.GEMINI_API_KEY,
    env
  );
  return buildHybridSignalMessage(draft, marketData, env.GEMINI_API_KEY, env);
}

function buildForexKeyboard(group = "major", page = 0, pageSize = 8) {
  const list = FOREX_GROUPS[group] || FOREX_GROUPS.major;
  const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const slice = list.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const rows = [];
  for (let i = 0; i < slice.length; i += 2) {
    const row = [
      { text: slice[i], callback_data: `fx:${slice[i]}:${group}:${safePage}` },
    ];
    if (slice[i + 1]) {
      row.push({
        text: slice[i + 1],
        callback_data: `fx:${slice[i + 1]}:${group}:${safePage}`,
      });
    }
    rows.push(row);
  }

  rows.push([
    { text: group === "major" ? "• Major" : "Major", callback_data: "grp:major:0" },
    { text: group === "minor" ? "• Minor" : "Minor", callback_data: "grp:minor:0" },
    { text: group === "cross" ? "• Cross" : "Cross", callback_data: "grp:cross:0" },
  ]);

  const nav = [];
  if (safePage > 0) {
    nav.push({ text: "« Prev", callback_data: `grp:${group}:${safePage - 1}` });
  }
  nav.push({ text: `${safePage + 1}/${totalPages}`, callback_data: "noop" });
  if (safePage < totalPages - 1) {
    nav.push({ text: "Next »", callback_data: `grp:${group}:${safePage + 1}` });
  }
  rows.push(nav);

  return { inline_keyboard: rows };
}

function buildSignalActionKeyboard(symbol, group = "major", page = 0) {
  return {
    inline_keyboard: [
      [
        { text: `🔄 Refresh ${symbol}`, callback_data: `fx:${symbol}:${group}:${page}` },
        { text: "📋 Menu Forex", callback_data: `grp:${group}:${page}` },
      ],
    ],
  };
}

function normalizeSymbol(raw) {
  const cleaned = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9/]/g, "");
  if (!cleaned) return null;
  if (cleaned.includes("/")) return cleaned;
  if (cleaned.length === 6) return `${cleaned.slice(0, 3)}/${cleaned.slice(3)}`;
  return cleaned;
}

function decimalsForSymbol(symbol, refPrice) {
  if (symbol.includes("JPY") || symbol.includes("IDR")) return 2;
  if (symbol.startsWith("XAU") || symbol.startsWith("XAG")) return 2;
  if (
    symbol.startsWith("BTC") ||
    symbol.startsWith("ETH") ||
    symbol.startsWith("SOL") ||
    symbol.startsWith("BNB")
  ) {
    return 2;
  }
  if (["SPX", "NDX", "DJI", "IXIC"].includes(symbol)) return 2;
  if (typeof refPrice === "number" && refPrice >= 100) return 2;
  return 5;
}

function fmt(val, decimals) {
  if (val === null || val === undefined || !Number.isFinite(val)) return "N/A";
  return Number(val).toFixed(decimals);
}

async function fetchTimeSeries(symbol, interval, outputsize, apiKey, ctx = null) {
  const ttlSeconds = interval === "4h" ? 1200 : 300;
  const cacheKeyUrl = `https://cache.kori-bot.local/ts?symbol=${encodeURIComponent(
    symbol
  )}&interval=${encodeURIComponent(interval)}&outputsize=${outputsize}`;
  const cache = typeof caches !== "undefined" ? caches.default : null;

  if (cache) {
    try {
      const cached = await cache.match(new Request(cacheKeyUrl));
      if (cached) {
        const parsed = await cached.json();
        if (parsed?.ok && Array.isArray(parsed.candles)) {
          return parsed;
        }
      }
    } catch {
      // abaikan error baca cache
    }
  }

  const url =
    `https://api.twelvedata.com/time_series` +
    `?symbol=${encodeURIComponent(symbol)}` +
    `&interval=${encodeURIComponent(interval)}` +
    `&outputsize=${outputsize}` +
    `&apikey=${encodeURIComponent(apiKey)}`;

  try {
    const res = await fetch(url);
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}`, candles: [] };
    }

    const data = await res.json();
    if (
      data?.status === "error" ||
      !Array.isArray(data?.values) ||
      data.values.length === 0
    ) {
      return {
        ok: false,
        error: data?.message || "Data time_series kosong",
        candles: [],
      };
    }

    const candles = data.values
      .slice(0, outputsize)
      .reverse()
      .map((v) => ({
        datetime: v.datetime,
        open: Number(v.open),
        high: Number(v.high),
        low: Number(v.low),
        close: Number(v.close),
        volume: v.volume !== undefined ? Number(v.volume) : null,
      }))
      .filter(
        (c) =>
          Number.isFinite(c.open) &&
          Number.isFinite(c.high) &&
          Number.isFinite(c.low) &&
          Number.isFinite(c.close)
      );

    const result = {
      ok: candles.length > 0,
      error: candles.length ? null : "OHLC tidak valid",
      candles,
    };

    if (cache && result.ok) {
      const cacheRes = new Response(JSON.stringify(result), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${ttlSeconds}`,
        },
      });
      const putPromise = cache.put(new Request(cacheKeyUrl), cacheRes);
      if (ctx?.waitUntil) ctx.waitUntil(putPromise);
      else await putPromise;
    }

    return result;
  } catch (err) {
    return { ok: false, error: err?.message || "Network error", candles: [] };
  }
}

function calcATR(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length < 2) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const curr = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prevClose),
      Math.abs(curr.low - prevClose)
    );
    trs.push(tr);
  }
  const slice = trs.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function computeVolatilityRegime(candles, fallbackPrice) {
  const atrRecent = calcATR(candles, 7);
  const atrBaseline = calcATR(candles, 21);
  const atr = atrRecent ?? atrBaseline ?? fallbackPrice * 0.005;

  if (!atrRecent || !atrBaseline || atrBaseline <= 0) {
    return { regime: "NORMAL", ratio: 1.0, atr };
  }

  const ratio = atrRecent / atrBaseline;
  if (ratio < 0.85) return { regime: "LOW", ratio, atr };
  if (ratio > 1.35) return { regime: "HIGH", ratio, atr };
  return { regime: "NORMAL", ratio, atr };
}

function getAssetProfile(category) {
  if (category === 3) {
    return { distMult: 1.18, entryOffset: 0.22, slOffset: 0.12 };
  }
  if (category === 2 || category === 6) {
    return { distMult: 1.1, entryOffset: 0.18, slOffset: 0.06 };
  }
  return { distMult: 1.0, entryOffset: 0.15, slOffset: 0.0 };
}

function getAdaptiveParams(category, regime, ratio) {
  const asset = getAssetProfile(category);
  const base =
    regime === "LOW"
      ? { limitMult: 1.9, slBuf: 0.45, tp1Mult: 1.4, tp2Mult: 2.3 }
      : regime === "HIGH"
        ? { limitMult: 3.3, slBuf: 0.75, tp1Mult: 1.85, tp2Mult: 3.1 }
        : { limitMult: 2.6, slBuf: 0.55, tp1Mult: 1.6, tp2Mult: 2.65 };

  const ratioClamp = Math.min(1.4, Math.max(0.75, ratio || 1));
  const slBuf = Number(
    ((base.slBuf + asset.slOffset) * Math.sqrt(ratioClamp)).toFixed(2)
  );
  const tp1Mult = Number((base.tp1Mult * (0.9 + ratioClamp * 0.1)).toFixed(2));
  const tp2Mult = Number(
    Math.max(tp1Mult + 0.75, base.tp2Mult * (0.9 + ratioClamp * 0.1)).toFixed(2)
  );

  return {
    maxLimitMult: Number((base.limitMult * asset.distMult).toFixed(2)),
    entryBuf: Number((slBuf * 0.25 + asset.entryOffset).toFixed(2)),
    slBuf,
    tp1Mult,
    tp2Mult,
  };
}

function extractSwings(candles) {
  const highs = [];
  const lows = [];
  for (let i = 1; i < candles.length - 1; i++) {
    if (
      candles[i].high >= candles[i - 1].high &&
      candles[i].high >= candles[i + 1].high
    ) {
      highs.push(candles[i].high);
    }
    if (
      candles[i].low <= candles[i - 1].low &&
      candles[i].low <= candles[i + 1].low
    ) {
      lows.push(candles[i].low);
    }
  }
  const allHighs = candles.map((c) => c.high);
  const allLows = candles.map((c) => c.low);
  return {
    lastSwingHigh: highs.length ? highs[highs.length - 1] : Math.max(...allHighs),
    lastSwingLow: lows.length ? lows[lows.length - 1] : Math.min(...allLows),
    rangeHigh: Math.max(...allHighs),
    rangeLow: Math.min(...allLows),
  };
}

function analyzeAdaptiveCandleStructure(candles, atr, regime = "NORMAL") {
  if (!Array.isArray(candles) || candles.length < 4) {
    return {
      regime,
      structureState: "INSUFFICIENT",
      supportScore: 0,
      resistanceScore: 0,
      anchoredSupport: null,
      anchoredResistance: null,
      lastImpulse: "NONE",
      wickNoiseRatio: 0,
    };
  }

  const safeAtr = atr && atr > 0 ? atr : 1;
  const minBodyRatio =
    regime === "HIGH" ? 0.45 : regime === "LOW" ? 0.55 : 0.5;
  const spikeThreshold =
    regime === "HIGH" ? 2.4 : regime === "LOW" ? 1.8 : 2.1;

  const enriched = candles.map((c) => {
    const range = Math.max(c.high - c.low, 1e-9);
    const body = Math.abs(c.close - c.open);
    const upperWick = c.high - Math.max(c.open, c.close);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    return {
      ...c,
      range,
      bodyRatio: body / range,
      upperWickRatio: upperWick / range,
      lowerWickRatio: lowerWick / range,
      rangeAtr: range / safeAtr,
      isBull: c.close > c.open,
      isBear: c.close < c.open,
      isSpike: range / safeAtr >= spikeThreshold,
    };
  });

  const recent = enriched.slice(-12);
  const spikeCount = recent.filter((c) => c.isSpike).length;
  const wickNoiseRatio = Number((spikeCount / recent.length).toFixed(2));

  const pivotLows = [];
  const pivotHighs = [];
  for (let i = 1; i < enriched.length - 1; i++) {
    const prev = enriched[i - 1];
    const curr = enriched[i];
    const next = enriched[i + 1];

    if (curr.low <= prev.low && curr.low <= next.low) {
      const anchor =
        regime === "HIGH" && curr.isSpike
          ? Math.min(curr.open, curr.close)
          : curr.low;
      pivotLows.push({ price: anchor, lowerWickRatio: curr.lowerWickRatio, idx: i });
    }
    if (curr.high >= prev.high && curr.high >= next.high) {
      const anchor =
        regime === "HIGH" && curr.isSpike
          ? Math.max(curr.open, curr.close)
          : curr.high;
      pivotHighs.push({ price: anchor, upperWickRatio: curr.upperWickRatio, idx: i });
    }
  }

  const clusterTolerance =
    safeAtr * (regime === "HIGH" ? 0.65 : regime === "LOW" ? 0.35 : 0.45);

  const scoreCluster = (pivots, isSupport) => {
    if (!pivots.length) return { price: null, score: 0 };
    const latest = pivots[pivots.length - 1];
    const touches = pivots.filter(
      (p) => Math.abs(p.price - latest.price) <= clusterTolerance
    );
    const wickBonus = touches.reduce(
      (acc, p) => acc + (isSupport ? p.lowerWickRatio : p.upperWickRatio),
      0
    );
    const score = Number((touches.length * 1.2 + wickBonus).toFixed(2));
    const avgPrice = touches.reduce((s, p) => s + p.price, 0) / touches.length;
    return { price: avgPrice, score };
  };

  const sup = scoreCluster(pivotLows, true);
  const res = scoreCluster(pivotHighs, false);

  const last = enriched[enriched.length - 1];
  const prev = enriched[enriched.length - 2];
  const isEngulfingBull =
    last.isBull && prev.isBear && last.close > prev.open && last.open < prev.close;
  const isEngulfingBear =
    last.isBear && prev.isBull && last.close < prev.open && last.open > prev.close;

  let lastImpulse = "RANGE";
  if (isEngulfingBull || (last.isBull && last.bodyRatio >= minBodyRatio)) {
    lastImpulse = "BULL_IMPULSE";
  } else if (
    isEngulfingBear ||
    (last.isBear && last.bodyRatio >= minBodyRatio)
  ) {
    lastImpulse = "BEAR_IMPULSE";
  }

  let structureState = "BALANCED";
  if (sup.score >= res.score + 0.8) structureState = "SUPPORT_HEAVY";
  else if (res.score >= sup.score + 0.8) structureState = "RESISTANCE_HEAVY";

  return {
    regime,
    structureState,
    supportScore: sup.score,
    resistanceScore: res.score,
    anchoredSupport: sup.price,
    anchoredResistance: res.price,
    lastImpulse,
    wickNoiseRatio,
  };
}

async function fetchMultiTimeframeOHLC(symbol, apiKey, ctx = null) {
  if (!apiKey) {
    return {
      symbol,
      hasValidData: false,
      hasCandles: false,
      error: "TWELVEDATA_API_KEY belum diisi",
      h4: { ok: false, error: "TWELVEDATA_API_KEY belum diisi", candles: [] },
      h1: { ok: false, error: "TWELVEDATA_API_KEY belum diisi", candles: [] },
      referencePrice: null,
    };
  }

  const [h4, h1] = await Promise.all([
    fetchTimeSeries(symbol, "4h", 24, apiKey, ctx),
    fetchTimeSeries(symbol, "1h", 36, apiKey, ctx),
  ]);

  let fallbackQuote = null;
  let quoteOk = false;

  if (!h4.ok || !h1.ok) {
    try {
      const qRes = await fetch(
        `https://api.twelvedata.com/quote?symbol=${encodeURIComponent(
          symbol
        )}&apikey=${encodeURIComponent(apiKey)}`
      );
      if (qRes.ok) {
        const q = await qRes.json();
        const price = Number(q?.close ?? q?.price);
        if (Number.isFinite(price) && !q?.code) {
          quoteOk = true;
          fallbackQuote = { price };
        }
      }
    } catch {
      // abaikan error fallback quote
    }
  }

  const lastH1 = h1.candles[h1.candles.length - 1];
  const lastH4 = h4.candles[h4.candles.length - 1];
  const referencePrice =
    lastH1?.close ?? lastH4?.close ?? fallbackQuote?.price ?? null;
  const hasCandles = h4.ok || h1.ok;

  return {
    symbol,
    hasValidData: hasCandles || quoteOk,
    hasCandles,
    error: !(hasCandles || quoteOk)
      ? [h4.error, h1.error].filter(Boolean).join(" | ")
      : null,
    h4,
    h1,
    referencePrice,
    usedFallbackQuote: !hasCandles && quoteOk,
  };
}

function computeDeterministicDraft(symbol, category, marketData) {
  const label = LIST_LABELS[category] || "Utama";
  const h4Candles = marketData.h4?.candles || [];
  const h1Candles = marketData.h1?.candles || [];

  const price = marketData.referencePrice;
  const decimals = decimalsForSymbol(symbol, price);

  const vol = computeVolatilityRegime(h1Candles, price);
  const adaptive = getAdaptiveParams(category, vol.regime, vol.ratio);
  const atr1h = vol.atr;

  const struct1H = analyzeAdaptiveCandleStructure(h1Candles, atr1h, vol.regime);
  const struct4H = analyzeAdaptiveCandleStructure(
    h4Candles,
    atr1h * 1.8,
    vol.regime
  );

  const h4Swings = h4Candles.length >= 3 ? extractSwings(h4Candles) : null;
  const h1Swings = h1Candles.length >= 3 ? extractSwings(h1Candles) : null;

  const rawSupport = Math.min(
    h1Swings?.lastSwingLow ?? price,
    h4Swings?.lastSwingLow ?? price
  );
  const rawResistance = Math.max(
    h1Swings?.lastSwingHigh ?? price,
    h4Swings?.lastSwingHigh ?? price
  );

  const supportZone =
    struct1H.anchoredSupport !== null
      ? (rawSupport + struct1H.anchoredSupport) / 2
      : rawSupport;
  const resistanceZone =
    struct1H.anchoredResistance !== null
      ? (rawResistance + struct1H.anchoredResistance) / 2
      : rawResistance;

  const maxLimitDistance = atr1h * adaptive.maxLimitMult;
  const distToSupport = price - supportZone;
  const distToResistance = resistanceZone - price;

  const supportValid = distToSupport > 0 && distToSupport <= maxLimitDistance;
  const resistanceValid =
    distToResistance > 0 && distToResistance <= maxLimitDistance;

  let chosenSide = null;
  if (!marketData.hasCandles) {
    chosenSide = null;
  } else if (supportValid && resistanceValid) {
    const supCost = distToSupport / atr1h - struct1H.supportScore * 0.15;
    const resCost = distToResistance / atr1h - struct1H.resistanceScore * 0.15;
    chosenSide = supCost <= resCost ? "BUY" : "SELL";
  } else if (supportValid) {
    chosenSide = "BUY";
  } else if (resistanceValid) {
    chosenSide = "SELL";
  }

  let signal = "WAIT";
  let orderType = "NONE";
  let entry = null;
  let sl = null;
  let tp1 = null;
  let tp2 = null;
  let ruleReason = !marketData.hasCandles
    ? "Data candle OHLC tidak tersedia (hanya quote fallback); WAIT demi keamanan."
    : `Rejim ${vol.regime} (${vol.ratio.toFixed(
        2
      )}x): harga di luar batas limit ${adaptive.maxLimitMult}x ATR (S:${fmt(
        supportZone,
        decimals
      )} | R:${fmt(resistanceZone, decimals)} | ATR:${fmt(atr1h, decimals)}).`;

  if (chosenSide === "BUY") {
    const candidateEntry = Number(
      (supportZone + atr1h * adaptive.entryBuf).toFixed(decimals)
    );
    const candidateSl = Number(
      (supportZone - atr1h * adaptive.slBuf).toFixed(decimals)
    );
    const risk = candidateEntry - candidateSl;

    if (risk > 0) {
      const structTp1 =
        resistanceZone > candidateEntry + atr1h * 0.2
          ? resistanceZone - atr1h * 0.1
          : candidateEntry + atr1h * adaptive.tp1Mult;
      const candidateTp1 = Number(
        Math.max(candidateEntry + atr1h * 0.2, structTp1).toFixed(decimals)
      );
      const candidateTp2 = Number(
        Math.max(
          candidateTp1 + atr1h * 0.4,
          candidateEntry + atr1h * adaptive.tp2Mult
        ).toFixed(decimals)
      );

      if (
        candidateSl < candidateEntry &&
        candidateEntry < candidateTp1 &&
        candidateTp1 < candidateTp2
      ) {
        signal = "BUY LIMIT";
        orderType = "LIMIT";
        entry = candidateEntry;
        sl = candidateSl;
        tp1 = candidateTp1;
        tp2 = candidateTp2;
        ruleReason = `Adaptive ${vol.regime} (${vol.ratio.toFixed(
          2
        )}x, ${struct1H.structureState}, wickNoise ${struct1H.wickNoiseRatio}): BUY LIMIT di support ${fmt(
          supportZone,
          decimals
        )}.`;
      }
    }
  } else if (chosenSide === "SELL") {
    const candidateEntry = Number(
      (resistanceZone - atr1h * adaptive.entryBuf).toFixed(decimals)
    );
    const candidateSl = Number(
      (resistanceZone + atr1h * adaptive.slBuf).toFixed(decimals)
    );
    const risk = candidateSl - candidateEntry;

    if (risk > 0) {
      const structTp1 =
        supportZone < candidateEntry - atr1h * 0.2
          ? supportZone + atr1h * 0.1
          : candidateEntry - atr1h * adaptive.tp1Mult;
      const candidateTp1 = Number(
        Math.min(candidateEntry - atr1h * 0.2, structTp1).toFixed(decimals)
      );
      const candidateTp2 = Number(
        Math.min(
          candidateTp1 - atr1h * 0.4,
          candidateEntry - atr1h * adaptive.tp2Mult
        ).toFixed(decimals)
      );

      if (
        candidateTp2 < candidateTp1 &&
        candidateTp1 < candidateEntry &&
        candidateEntry < candidateSl
      ) {
        signal = "SELL LIMIT";
        orderType = "LIMIT";
        entry = candidateEntry;
        sl = candidateSl;
        tp1 = candidateTp1;
        tp2 = candidateTp2;
        ruleReason = `Adaptive ${vol.regime} (${vol.ratio.toFixed(
          2
        )}x, ${struct1H.structureState}, wickNoise ${struct1H.wickNoiseRatio}): SELL LIMIT di resistance ${fmt(
          resistanceZone,
          decimals
        )}.`;
      }
    }
  }

  return {
    symbol,
    category,
    categoryLabel: label,
    decimals,
    volRegime: vol.regime,
    volRatio: Number(vol.ratio.toFixed(2)),
    adaptiveParams: adaptive,
    struct1H,
    struct4H,
    price,
    supportZone,
    resistanceZone,
    atr1h,
    signal,
    orderType,
    entry,
    sl,
    tp1,
    tp2,
    rr: null,
    ruleReason,
    source: "RULE",
    usedFallbackQuote: Boolean(marketData.usedFallbackQuote),
  };
}

function validateAiDraftNoRR(draft, decimals) {
  if (!draft || typeof draft !== "object") return null;

  const signal = String(draft.signal || "WAIT").toUpperCase();
  const round = (n) =>
    typeof n === "number" && Number.isFinite(n)
      ? Number(n.toFixed(decimals))
      : null;

  if (signal === "WAIT") {
    return {
      signal: "WAIT",
      orderType: "NONE",
      entry: null,
      sl: null,
      tp1: null,
      tp2: null,
      reason: String(
        draft.reason || "Struktur belum jelas, tunggu retest."
      ).slice(0, 240),
    };
  }

  const entry = round(Number(draft.entry));
  const sl = round(Number(draft.sl));
  const tp1 = round(Number(draft.tp1));
  const tp2 = round(Number(draft.tp2));

  if ([entry, sl, tp1, tp2].some((v) => v === null)) return null;

  if (signal === "BUY LIMIT") {
    if (!(sl < entry && entry < tp1 && tp1 < tp2)) return null;
    return {
      signal: "BUY LIMIT",
      orderType: "LIMIT",
      entry,
      sl,
      tp1,
      tp2,
      reason: String(
        draft.reason || "BUY LIMIT dari pembacaan OHLC AI."
      ).slice(0, 240),
    };
  }

  if (signal === "SELL LIMIT") {
    if (!(tp2 < tp1 && tp1 < entry && entry < sl)) return null;
    return {
      signal: "SELL LIMIT",
      orderType: "LIMIT",
      entry,
      sl,
      tp1,
      tp2,
      reason: String(
        draft.reason || "SELL LIMIT dari pembacaan OHLC AI."
      ).slice(0, 240),
    };
  }

  return null;
}

async function computeAiDraft(
  symbol,
  category,
  marketData,
  apiKey,
  env = {},
  style = "",
  notes = ""
) {
  const label = LIST_LABELS[category] || "Utama";
  const h1Candles = marketData.h1?.candles || [];
  const h4Candles = marketData.h4?.candles || [];
  const price = marketData.referencePrice;
  const decimals = decimalsForSymbol(symbol, price);
  const vol = computeVolatilityRegime(h1Candles, price);
  const struct1H = analyzeAdaptiveCandleStructure(h1Candles, vol.atr, vol.regime);
  const struct4H = analyzeAdaptiveCandleStructure(
    h4Candles,
    vol.atr * 1.8,
    vol.regime
  );

  const fallbackDraft = computeDeterministicDraft(symbol, category, marketData);
  if (!apiKey || !marketData.hasCandles) {
    return { ...fallbackDraft, source: "RULE" };
  }

  const formatTail = (candles, n) =>
    candles
      .slice(-n)
      .map(
        (c) =>
          `${c.datetime} O:${fmt(c.open, decimals)} H:${fmt(
            c.high,
            decimals
          )} L:${fmt(c.low, decimals)} C:${fmt(c.close, decimals)}`
      )
      .join("\n");

  const prompt = [
    "Tentukan rencana limit order dari data OHLC berikut. JANGAN gunakan atau hitung Risk-to-Reward (R:R).",
    "Kembalikan HANYA JSON valid dengan format:",
    '{"signal":"BUY LIMIT|SELL LIMIT|WAIT","entry":number|null,"sl":number|null,"tp1":number|null,"tp2":number|null,"reason":"string"}',
    "Aturan urutan: BUY LIMIT -> sl < entry < tp1 < tp2; SELL LIMIT -> tp2 < tp1 < entry < sl; WAIT -> semua level null.",
    `Symbol: ${symbol} | Harga terakhir: ${fmt(price, decimals)} | ATR 1H: ${fmt(
      vol.atr,
      decimals
    )} | Vol: ${vol.regime}`,
    style ? `Gaya: ${style}` : "",
    notes ? `Catatan: ${notes}` : "",
    "Candle 4H terakhir:",
    formatTail(h4Candles, 6),
    "Candle 1H terakhir:",
    formatTail(h1Candles, 12),
  ]
    .filter(Boolean)
    .join("\n");

  const models = env.GEMINI_MODEL
    ? [env.GEMINI_MODEL, ...GEMINI_MODELS.filter((m) => m !== env.GEMINI_MODEL)]
    : GEMINI_MODELS;

  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          model
        )}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: "application/json",
            },
          }),
        }
      );
      if (!res.ok) continue;

      const json = await res.json();
      const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const parsed = JSON.parse(raw);
      const checked = validateAiDraftNoRR(parsed, decimals);

      if (checked) {
        return {
          ...fallbackDraft,
          symbol,
          category,
          categoryLabel: label,
          decimals,
          volRegime: vol.regime,
          volRatio: Number(vol.ratio.toFixed(2)),
          struct1H,
          struct4H,
          price,
          atr1h: vol.atr,
          signal: checked.signal,
          orderType: checked.orderType,
          entry: checked.entry,
          sl: checked.sl,
          tp1: checked.tp1,
          tp2: checked.tp2,
          rr: null,
          ruleReason: checked.reason,
          source: `AI (${model})`,
        };
      }
    } catch {
      // lanjut ke model berikutnya atau fallback
    }
  }

  return { ...fallbackDraft, rr: null, source: "RULE_FALLBACK" };
}

function formatDeterministicBody(draft) {
  const d = draft.decimals;
  const orderLabel = draft.orderType === "LIMIT" ? "LIMIT" : "WAIT";
  const s1 = draft.struct1H;
  const s4 = draft.struct4H;
  const lines = [
    "1. Bias / Struktur Pasar:",
    `   • Struktur: 1H ${s1.structureState} (${s1.lastImpulse}) | 4H ${s4.structureState} | WickNoise: ${s1.wickNoiseRatio}`,
    `   • Volatilitas: ${draft.volRegime} (${draft.volRatio}x) | S: ${fmt(
      draft.supportZone,
      d
    )} | R: ${fmt(draft.resistanceZone, d)} | ATR 1H: ${fmt(draft.atr1h, d)}`,
    "2. Sinyal:",
    `   • ${draft.signal} | Order Type: ${orderLabel}`,
    "3. Titik Entry, SL, dan TP:",
  ];

  if (draft.signal === "WAIT") {
    lines.push("   • Entry: Tunggu retest zona S/R");
    lines.push("   • Stop Loss (SL): -");
    lines.push("   • TP1: -");
    lines.push("   • TP2: -");
  } else {
    lines.push(`   • Entry (${draft.signal}): ${fmt(draft.entry, d)}`);
    lines.push(`   • Stop Loss (SL): ${fmt(draft.sl, d)}`);
    lines.push(`   • TP1: ${fmt(draft.tp1, d)}`);
    lines.push(`   • TP2: ${fmt(draft.tp2, d)}`);
  }

  lines.push("4. Alasan Singkat:");
  lines.push(`   • ${draft.ruleReason}`);

  if (draft.usedFallbackQuote) {
    lines.push("   • Catatan: Sebagian data memakai quote fallback.");
  }

  return lines.join("\n");
}

function buildHybridSignalMessage(draft) {
  const body = formatDeterministicBody(draft);
  const src = draft.source || "RULE";
  return `📊 ${draft.symbol} | ${draft.volRegime} | Source: ${src}\n\n${body}`;
}

function buildFallbackOhlcMarkdown(draft, style, notes) {
  const d = draft.decimals;
  const isWait = draft.signal === "WAIT";
  return [
    "## 1. Identifikasi OHLC & Mode",
    `- **Pair:** ${draft.symbol} (${draft.categoryLabel})`,
    `- **Mode / Gaya:** ${style}`,
    `- **Sumber:** ${draft.source || "RULE"}`,
    `- **Harga Terakhir:** ${fmt(draft.price, d)} | **Rejim Volatilitas:** ${draft.volRegime} (${draft.volRatio}x)`,
    notes ? `- **Catatan Trader:** ${notes}` : null,
    "",
    "## 2. Struktur Candle & Zona Kunci",
    `- **1H:** ${draft.struct1H.structureState} (${draft.struct1H.lastImpulse}) | WickNoise: ${draft.struct1H.wickNoiseRatio}`,
    `- **4H:** ${draft.struct4H.structureState}`,
    `- **Support / Resistance:** ${fmt(draft.supportZone, d)} / ${fmt(draft.resistanceZone, d)} | **ATR 1H:** ${fmt(draft.atr1h, d)}`,
    "",
    "## 3. Rencana Limit Order",
    `- **Sinyal:** ${draft.signal} (${draft.orderType})`,
    `- **Entry:** ${isWait ? "Tunggu retest zona S/R" : fmt(draft.entry, d)}`,
    `- **Stop Loss (SL):** ${isWait ? "-" : fmt(draft.sl, d)}`,
    `- **TP1:** ${isWait ? "-" : fmt(draft.tp1, d)}`,
    `- **TP2:** ${isWait ? "-" : fmt(draft.tp2, d)}`,
    "",
    "## 4. Alasan & Risiko",
    `- ${draft.ruleReason}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function validateOhlcMarkdown(text, draft) {
  if (!text) return false;
  const upper = text.toUpperCase();

  if (draft.signal === "BUY LIMIT") {
    if (!upper.includes("BUY LIMIT") || upper.includes("SELL LIMIT")) return false;
  } else if (draft.signal === "SELL LIMIT") {
    if (!upper.includes("SELL LIMIT") || upper.includes("BUY LIMIT")) return false;
  } else if (!upper.includes("WAIT")) {
    return false;
  }

  if (draft.signal !== "WAIT") {
    const d = draft.decimals;
    for (const val of [draft.entry, draft.sl, draft.tp1, draft.tp2]) {
      if (!text.includes(fmt(val, d))) return false;
    }
  }
  return true;
}

async function buildOhlcTerminalMarkdown(draft, marketData, style, notes, env) {
  const fallbackMd = buildFallbackOhlcMarkdown(draft, style, notes);
  if (!env.GEMINI_API_KEY) return fallbackMd;

  const d = draft.decimals;
  const h1Tail = (marketData.h1?.candles || [])
    .slice(-8)
    .map(
      (c) =>
        `${c.datetime} O:${fmt(c.open, d)} H:${fmt(c.high, d)} L:${fmt(
          c.low,
          d
        )} C:${fmt(c.close, d)}`
    )
    .join("\n");

  const prompt = [
    "Susun laporan analisa teknikal OHLC dalam Bahasa Indonesia menggunakan Markdown rapi (tanpa mengarang angka baru dan TANPA menyebut R:R).",
    "Wajib pertahankan Sinyal, Entry, SL, TP1, dan TP2 sesuai DRAFT TERKUNCI.",
    "",
    `DRAFT TERKUNCI: Symbol=${draft.symbol} | Signal=${draft.signal} | OrderType=${draft.orderType} | Entry=${draft.entry ?? "-"} | SL=${draft.sl ?? "-"} | TP1=${draft.tp1 ?? "-"} | TP2=${draft.tp2 ?? "-"} | Regime=${draft.volRegime} (${draft.volRatio}x) | S=${fmt(draft.supportZone, d)} | R=${fmt(draft.resistanceZone, d)} | ATR=${fmt(draft.atr1h, d)}`,
    `Gaya: ${style}`,
    notes ? `Catatan: ${notes}` : "",
    "8 Candle 1H Terakhir:",
    h1Tail,
    "",
    "Gunakan heading: ## 1. Identifikasi OHLC & Mode, ## 2. Struktur Candle & Zona Kunci, ## 3. Rencana Limit Order, ## 4. Alasan & Risiko.",
  ]
    .filter(Boolean)
    .join("\n");

  const models = env.GEMINI_MODEL
    ? [env.GEMINI_MODEL, ...GEMINI_MODELS.filter((m) => m !== env.GEMINI_MODEL)]
    : GEMINI_MODELS;

  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          model
        )}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.15 },
          }),
        }
      );
      if (!res.ok) continue;
      const json = await res.json();
      const text = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
      if (validateOhlcMarkdown(text, draft)) return text;
    } catch {
      // lanjut fallback
    }
  }

  return fallbackMd;
}

async function sendTelegram(token, chatId, text, replyMarkup = null) {
  if (!token) return;
  const payload = { chat_id: chatId, text: String(text).slice(0, 4000) };
  if (replyMarkup) payload.reply_markup = replyMarkup;

  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

async function editTelegramMessage(token, chatId, messageId, text, replyMarkup = null) {
  if (!token || !chatId || !messageId) return;
  const payload = {
    chat_id: chatId,
    message_id: messageId,
    text: String(text).slice(0, 4000),
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;

  await fetch(`https://api.telegram.org/bot${token}/editMessageText`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

async function answerCallbackQuery(token, callbackQueryId, text = "") {
  if (!token || !callbackQueryId) return;
  await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
  });
}
