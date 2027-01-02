const MAX_TD_OUTPUTSIZE = 5000;

const BAR_CONFIG_BY_MODE = {
  rule: {
    d1: { fetchSize: 240, metricBars: 240 },
    h4: { fetchSize: 360, metricBars: 360 },
    h1: { fetchSize: 480, metricBars: 480 },
    monthly: { months: 4 },
  },
  max: {
    d1: { fetchSize: MAX_TD_OUTPUTSIZE, metricBars: MAX_TD_OUTPUTSIZE },
    h4: { fetchSize: MAX_TD_OUTPUTSIZE, metricBars: MAX_TD_OUTPUTSIZE },
    h1: { fetchSize: MAX_TD_OUTPUTSIZE, metricBars: MAX_TD_OUTPUTSIZE },
    monthly: { months: 4 },
  },
};

const TF_RULE_LIMITS = {
  d1: { slMult: 1.2, tp1Mult: 1.1, tp2Mult: 2.2, spanCap: 1.1 },
  h4: { slMult: 1.2, tp1Mult: 1.1, tp2Mult: 2.2, spanCap: 0.9 },
  h1: { slMult: 1.2, tp1Mult: 1.0, tp2Mult: 2.0, spanCap: 0.75 },
};

const LIST_LABELS = {
  forex: "Forex",
  commodity: "Komoditas",
  index: "Indeks",
  crypto: "Kripto",
  default: "Utama",
};

function clampOutputsize(size) {
  const n = Number(size);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_TD_OUTPUTSIZE, Math.floor(n));
}

function normalizeMode(rawMode) {
  return rawMode === "max" ? "max" : "rule";
}

function getBarConfig(mode = "rule") {
  return BAR_CONFIG_BY_MODE[normalizeMode(mode)];
}

function sortAsc(candles) {
  return [...(Array.isArray(candles) ? candles : [])].sort((a, b) =>
    String(a?.datetime || "").localeCompare(String(b?.datetime || ""))
  );
}

function normalizeBarsForAnalysis(candles, maxBars) {
  const asc = sortAsc(Array.isArray(candles) ? candles : []);
  if (!maxBars || asc.length <= maxBars) return asc;
  return asc.slice(-maxBars);
}

function slice4MonthsAsc(candles, months = 4) {
  const asc = sortAsc(candles);
  if (!asc.length) return [];
  const latestMs = Date.parse(asc[asc.length - 1].datetime);
  if (!Number.isFinite(latestMs)) return asc;
  const cutoffMs = latestMs - months * 30 * 24 * 60 * 60 * 1000;
  const filtered = asc.filter((c) => {
    const t = Date.parse(c.datetime);
    return !Number.isFinite(t) || t >= cutoffMs;
  });
  return filtered.length ? filtered : asc;
}

function groupMonthsAsc(candles, maxMonths = 4) {
  const asc = sortAsc(candles);
  const buckets = new Map();
  for (const c of asc) {
    const key = String(c.datetime || "").slice(0, 7);
    if (!key) continue;
    const prev = buckets.get(key);
    if (!prev) {
      buckets.set(key, {
        month: key,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        bars: 1,
      });
    } else {
      prev.high = Math.max(prev.high, c.high);
      prev.low = Math.min(prev.low, c.low);
      prev.close = c.close;
      prev.bars += 1;
    }
  }
  return Array.from(buckets.values()).slice(-maxMonths);
}

function decimalsForSymbol(symbol, price) {
  const s = String(symbol || "").toUpperCase();
  if (s.includes("JPY")) return 3;
  if (s.includes("XAU") || s.includes("BTC") || s.includes("ETH")) return 2;
  if (Number.isFinite(price) && price < 10) return 5;
  return 2;
}

function fmt(val, decimals = 2) {
  if (!Number.isFinite(val)) return "N/A";
  return Number(val).toFixed(decimals);
}

function formatTdDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function buildMonthChunks(months = 4, nowMs = Date.now()) {
  const chunks = [];
  const monthMs = 30 * 24 * 60 * 60 * 1000;
  for (let i = months; i >= 1; i--) {
    const startMs = nowMs - i * monthMs;
    const endMs = i === 1 ? nowMs : nowMs - (i - 1) * monthMs - 86400000;
    chunks.push({
      startDate: formatTdDate(startMs),
      endDate: formatTdDate(Math.max(startMs, endMs)),
    });
  }
  return chunks;
}

function parseCandles(values) {
  if (!Array.isArray(values)) return [];
  return sortAsc(
    values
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
      )
  );
}

async function readCacheJson(cache, keyUrl) {
  if (!cache) return null;
  try {
    const res = await cache.match(new Request(keyUrl));
    if (!res) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function writeCacheJson(cache, keyUrl, payload, ttlSeconds, ctx) {
  if (!cache) return;
  try {
    const res = new Response(JSON.stringify(payload), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${ttlSeconds}`,
      },
    });
    const p = cache.put(new Request(keyUrl), res);
    if (ctx?.waitUntil) ctx.waitUntil(p);
    else await p;
  } catch {
    // abaikan error tulis cache
  }
}

async function fetchTimeSeries(symbol, interval, outputsize, apiKey, ctx = null) {
  if (!apiKey) {
    return { ok: false, error: "TWELVEDATA_API_KEY belum diisi", candles: [] };
  }
  const safeSize = clampOutputsize(outputsize);
  const ttlSeconds = interval === "1day" ? 3600 : interval === "4h" ? 1800 : 900;
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKeyUrl =
    `https://cache.kori-bot.local/ts?symbol=${encodeURIComponent(symbol)}` +
    `&interval=${encodeURIComponent(interval)}&size=${safeSize}`;

  const cached = await readCacheJson(cache, cacheKeyUrl);
  if (cached?.ok && Array.isArray(cached.candles) && cached.candles.length) {
    return cached;
  }

  const url =
    `https://api.twelvedata.com/time_series` +
    `?symbol=${encodeURIComponent(symbol)}` +
    `&interval=${encodeURIComponent(interval)}` +
    `&outputsize=${safeSize}` +
    `&apikey=${encodeURIComponent(apiKey)}`;

  try {
    const res = await fetch(url);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, candles: [] };
    const data = await res.json();
    if (data?.status === "error" || !Array.isArray(data?.values)) {
      return { ok: false, error: data?.message || "Data kosong", candles: [] };
    }
    const candles = parseCandles(data.values);
    const result = {
      ok: candles.length > 0,
      error: candles.length ? null : "OHLC tidak valid",
      candles,
    };
    if (result.ok) await writeCacheJson(cache, cacheKeyUrl, result, ttlSeconds, ctx);
    return result;
  } catch (err) {
    return { ok: false, error: err?.message || "Network error", candles: [] };
  }
}

async function fetchPeriodChunk(symbol, interval, startDate, endDate, apiKey, ctx = null) {
  const ttlSeconds = interval === "4h" ? 3600 : 1800;
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKeyUrl =
    `https://cache.kori-bot.local/chunk?symbol=${encodeURIComponent(symbol)}` +
    `&interval=${encodeURIComponent(interval)}` +
    `&start=${encodeURIComponent(startDate)}&end=${encodeURIComponent(endDate)}`;

  const cached = await readCacheJson(cache, cacheKeyUrl);
  if (cached?.ok && Array.isArray(cached.candles) && cached.candles.length) {
    return cached;
  }

  const outputsize = clampOutputsize(interval === "4h" ? 260 : 900);
  const url =
    `https://api.twelvedata.com/time_series` +
    `?symbol=${encodeURIComponent(symbol)}` +
    `&interval=${encodeURIComponent(interval)}` +
    `&start_date=${encodeURIComponent(startDate)}` +
    `&end_date=${encodeURIComponent(endDate)}` +
    `&outputsize=${outputsize}` +
    `&apikey=${encodeURIComponent(apiKey)}`;

  try {
    const res = await fetch(url);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, candles: [] };
    const data = await res.json();
    if (data?.status === "error" || !Array.isArray(data?.values)) {
      return { ok: false, error: data?.message || "Chunk kosong", candles: [] };
    }
    const candles = parseCandles(data.values);
    const result = {
      ok: candles.length > 0,
      error: candles.length ? null : "OHLC chunk tidak valid",
      candles,
    };
    if (result.ok) await writeCacheJson(cache, cacheKeyUrl, result, ttlSeconds, ctx);
    return result;
  } catch (err) {
    return { ok: false, error: err?.message || "Network error", candles: [] };
  }
}

async function fetchByPeriodChunks(symbol, interval, apiKey, ctx = null, months = 4) {
  if (!apiKey) {
    return { ok: false, error: "TWELVEDATA_API_KEY belum diisi", candles: [] };
  }
  const chunks = buildMonthChunks(months);
  const collected = [];
  const errors = [];

  for (const ch of chunks) {
    const res = await fetchPeriodChunk(symbol, interval, ch.startDate, ch.endDate, apiKey, ctx);
    if (res.ok && res.candles.length) {
      collected.push(...res.candles);
    } else if (res.error) {
      errors.push(`${ch.startDate}..${ch.endDate}: ${res.error}`);
    }
  }

  const deduped = new Map();
  for (const c of collected) {
    if (c?.datetime) deduped.set(String(c.datetime), c);
  }
  const mergedAsc = slice4MonthsAsc(sortAsc(Array.from(deduped.values())), months);

  return {
    ok: mergedAsc.length > 0,
    error: mergedAsc.length ? null : errors.join(" | ") || "Data periode kosong",
    candles: mergedAsc,
  };
}

async function fetchCascadeBarConfig(symbol, apiKey, ctx = null, options = {}) {
  const mode = normalizeMode(options.mode);
  const useChunks = Boolean(options.useChunks);
  const cfg = getBarConfig(mode);

  const [d1Raw, h4Raw, h1Raw] = await Promise.all([
    fetchTimeSeries(symbol, "1day", cfg.d1.fetchSize, apiKey, ctx),
    useChunks
      ? fetchByPeriodChunks(symbol, "4h", apiKey, ctx, cfg.monthly.months)
      : fetchTimeSeries(symbol, "4h", cfg.h4.fetchSize, apiKey, ctx),
    useChunks
      ? fetchByPeriodChunks(symbol, "1h", apiKey, ctx, cfg.monthly.months)
      : fetchTimeSeries(symbol, "1h", cfg.h1.fetchSize, apiKey, ctx),
  ]);

  let h4Resolved = h4Raw;
  let h1Resolved = h1Raw;

  if (useChunks && !h4Raw?.ok) {
    h4Resolved = await fetchTimeSeries(symbol, "4h", cfg.h4.fetchSize, apiKey, ctx);
  }
  if (useChunks && !h1Raw?.ok) {
    h1Resolved = await fetchTimeSeries(symbol, "1h", cfg.h1.fetchSize, apiKey, ctx);
  }

  const d1 = normalizeBarsForAnalysis(d1Raw?.candles, cfg.d1.metricBars);
  const h4 = normalizeBarsForAnalysis(h4Resolved?.candles, cfg.h4.metricBars);
  const h1 = normalizeBarsForAnalysis(h1Resolved?.candles, cfg.h1.metricBars);
  const monthly = groupMonthsAsc(d1, cfg.monthly.months);

  return {
    mode,
    d1: { ...d1Raw, candles: d1 },
    h4: { ...h4Resolved, candles: h4 },
    h1: { ...h1Resolved, candles: h1 },
    monthly,
  };
}

function calcATR(candles, period = 14) {
  const list = Array.isArray(candles) ? candles : [];
  if (list.length < 2) return null;
  const trs = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const range = Math.max(0, c.high - c.low);
    const tr =
      i === 0
        ? range
        : Math.max(range, Math.abs(c.high - list[i - 1].close), Math.abs(c.low - list[i - 1].close));
    trs.push(tr);
  }
  const slice = trs.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function computeVolatilityRegime(candles, fallbackPrice = 0) {
  const list = Array.isArray(candles) ? candles : [];
  const atr14 = calcATR(list, 14);
  const atr7 = calcATR(list, 7);
  const atr21 = calcATR(list, 21);

  const baseAtr =
    Number.isFinite(atr14) && atr14 > 0
      ? atr14
      : Math.max(1e-9, (Number(fallbackPrice) || 1) * 0.005);

  const ratio =
    Number.isFinite(atr7) && Number.isFinite(atr21) && atr21 > 0 ? atr7 / atr21 : 1;

  let regime = "NORMAL";
  if (ratio >= 1.25) regime = "HIGH";
  else if (ratio <= 0.78) regime = "LOW";

  return { atr: baseAtr, atr7, atr21, ratio, regime };
}

function computeMaxBarMovement(candles, fallbackPrice = 0) {
  const list = Array.isArray(candles) ? candles : [];
  if (!list.length) {
    return {
      bars: 0,
      maxHigh: null,
      minLow: null,
      maxSpan: 0,
      maxSingleBarRange: 0,
      peakTrueRange: 0,
      meanTrueRange: (Number(fallbackPrice) || 1) * 0.005,
    };
  }

  let maxHigh = -Infinity;
  let minLow = Infinity;
  let maxSingleBarRange = 0;
  let peakTrueRange = 0;
  let sumTR = 0;

  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c.high > maxHigh) maxHigh = c.high;
    if (c.low < minLow) minLow = c.low;

    const barRange = Math.max(0, c.high - c.low);
    if (barRange > maxSingleBarRange) maxSingleBarRange = barRange;

    const tr =
      i === 0
        ? barRange
        : Math.max(barRange, Math.abs(c.high - list[i - 1].close), Math.abs(c.low - list[i - 1].close));
    if (tr > peakTrueRange) peakTrueRange = tr;
    sumTR += tr;
  }

  return {
    bars: list.length,
    maxHigh,
    minLow,
    maxSpan: Math.max(0, maxHigh - minLow),
    maxSingleBarRange,
    peakTrueRange,
    meanTrueRange: sumTR / list.length,
  };
}

function extractSwings(candles) {
  const list = Array.isArray(candles) ? candles : [];
  const highs = [];
  const lows = [];
  for (let i = 1; i < list.length - 1; i++) {
    if (list[i].high >= list[i - 1].high && list[i].high >= list[i + 1].high) {
      highs.push(list[i].high);
    }
    if (list[i].low <= list[i - 1].low && list[i].low <= list[i + 1].low) {
      lows.push(list[i].low);
    }
  }
  return {
    lastSwingHigh: highs.length ? highs[highs.length - 1] : null,
    lastSwingLow: lows.length ? lows[lows.length - 1] : null,
    recentHighs: highs.slice(-8),
    recentLows: lows.slice(-8),
  };
}

function analyzeAdaptiveCandleStructure(candles, atr, regime) {
  const list = Array.isArray(candles) ? candles : [];
  if (!list.length) {
    return {
      bias: "NEUTRAL",
      anchoredSupport: null,
      anchoredResistance: null,
      recentHighs: [],
      recentLows: [],
      wickNoiseRatio: 0,
    };
  }
  const swings = extractSwings(list);
  const last = list[list.length - 1];
  const first = list[0];
  const delta = last.close - first.open;
  const tol = Math.max(atr || 0, (last.close || 1) * 0.002);

  let supportHits = 0;
  let resistanceHits = 0;
  let wickSum = 0;
  let bodySum = 0;

  for (const c of list.slice(-30)) {
    const body = Math.max(1e-9, Math.abs(c.close - c.open));
    const upperWick = Math.max(0, c.high - Math.max(c.open, c.close));
    const lowerWick = Math.max(0, Math.min(c.open, c.close) - c.low);
    wickSum += upperWick + lowerWick;
    bodySum += body;

    if (swings.lastSwingLow !== null && Math.abs(c.low - swings.lastSwingLow) <= tol) {
      supportHits += 1;
    }
    if (swings.lastSwingHigh !== null && Math.abs(c.high - swings.lastSwingHigh) <= tol) {
      resistanceHits += 1;
    }
  }

  let bias = "NEUTRAL";
  if (resistanceHits > supportHits + 1) bias = "RESISTANCE_HEAVY";
  else if (supportHits > resistanceHits + 1) bias = "SUPPORT_HEAVY";
  else if (delta > tol * 2) bias = "BULLISH";
  else if (delta < -tol * 2) bias = "BEARISH";

  return {
    bias,
    regime,
    anchoredSupport: swings.lastSwingLow ?? last.low,
    anchoredResistance: swings.lastSwingHigh ?? last.high,
    recentHighs: swings.recentHighs,
    recentLows: swings.recentLows,
    wickNoiseRatio: Number((wickSum / Math.max(1e-9, bodySum)).toFixed(2)),
  };
}

function pickNearestLevelBelow(levels, price, fallback) {
  const valid = (levels || []).filter((v) => Number.isFinite(v) && v < price);
  if (valid.length) return Math.max(...valid);
  return Number.isFinite(fallback) && fallback < price ? fallback : null;
}

function pickNearestLevelAbove(levels, price, fallback) {
  const valid = (levels || []).filter((v) => Number.isFinite(v) && v > price);
  if (valid.length) return Math.min(...valid);
  return Number.isFinite(fallback) && fallback > price ? fallback : null;
}

function computeSingleTimeframeRule(tfKey, candles, limits) {
  const list = Array.isArray(candles) ? candles : [];
  const lastPrice = list.length ? list[list.length - 1].close : null;
  const vol = computeVolatilityRegime(list, lastPrice || 1);
  const struct = analyzeAdaptiveCandleStructure(list, vol.atr, vol.regime);
  const maxMove = computeMaxBarMovement(list, lastPrice || 1);

  if (!Number.isFinite(lastPrice) || lastPrice <= 0 || !list.length) {
    return {
      tf: tfKey,
      lastPrice: null,
      vol,
      struct,
      maxMove,
      signal: "WAIT",
      orderType: "NONE",
      entry: null,
      sl: null,
      tp1: null,
      tp2: null,
      validationReason: "Data candle kosong",
    };
  }

  const support = pickNearestLevelBelow(struct.recentLows, lastPrice, struct.anchoredSupport);
  const resistance = pickNearestLevelAbove(struct.recentHighs, lastPrice, struct.anchoredResistance);

  let signal = "WAIT";
  let orderType = "NONE";
  let entry = null;
  let sl = null;
  let tp1 = null;
  let tp2 = null;
  let validationReason = "Struktur TF belum memicu limit order";

  if ((struct.bias === "BULLISH" || struct.bias === "SUPPORT_HEAVY") && Number.isFinite(support)) {
    entry = support;
    sl = entry - vol.atr * limits.slMult;
    tp1 = entry + Math.max(vol.atr * limits.tp1Mult, (lastPrice - entry) * 0.5);
    tp2 = tp1 + vol.atr * limits.tp2Mult;
    signal = "BUY LIMIT";
    orderType = "BUY_LIMIT";
    validationReason = "OK";
  } else if (
    (struct.bias === "BEARISH" || struct.bias === "RESISTANCE_HEAVY") &&
    Number.isFinite(resistance)
  ) {
    entry = resistance;
    sl = entry + vol.atr * limits.slMult;
    tp1 = entry - Math.max(vol.atr * limits.tp1Mult, (entry - lastPrice) * 0.5);
    tp2 = tp1 - vol.atr * limits.tp2Mult;
    signal = "SELL LIMIT";
    orderType = "SELL_LIMIT";
    validationReason = "OK";
  }

  if (signal !== "WAIT") {
    const orderOk =
      (signal === "BUY LIMIT" && sl < entry && entry < tp1 && tp1 < tp2) ||
      (signal === "SELL LIMIT" && tp2 < tp1 && tp1 < entry && entry < sl);

    const slDist = Math.abs(entry - sl);
    const tp2Dist = Math.abs(tp2 - entry);
    const cap = maxMove.maxSpan > 0 ? maxMove.maxSpan * limits.spanCap : Infinity;

    if (!orderOk) {
      signal = "WAIT";
      orderType = "NONE";
      entry = sl = tp1 = tp2 = null;
      validationReason = "Urutan SL/Entry/TP tidak valid";
    } else if (slDist > cap || tp2Dist > cap) {
      signal = "WAIT";
      orderType = "NONE";
      entry = sl = tp1 = tp2 = null;
      validationReason = `Melebihi batas maxSpan ${tfKey.toUpperCase()}`;
    }
  }

  return {
    tf: tfKey,
    lastPrice,
    vol,
    struct,
    maxMove,
    signal,
    orderType,
    entry,
    sl,
    tp1,
    tp2,
    validationReason,
  };
}

function computeIndependentDraft(symbol, category, marketData) {
  const label = LIST_LABELS[category] || LIST_LABELS.default;
  const tf1D = computeSingleTimeframeRule("d1", marketData.d1?.candles, TF_RULE_LIMITS.d1);
  const tf4H = computeSingleTimeframeRule("h4", marketData.h4?.candles, TF_RULE_LIMITS.h4);
  const tf1H = computeSingleTimeframeRule("h1", marketData.h1?.candles, TF_RULE_LIMITS.h1);

  const primary =
    tf1H.signal !== "WAIT"
      ? tf1H
      : tf4H.signal !== "WAIT"
        ? tf4H
        : tf1D.signal !== "WAIT"
          ? tf1D
          : tf1H.lastPrice !== null
            ? tf1H
            : tf4H.lastPrice !== null
              ? tf4H
              : tf1D;

  const price = primary.lastPrice ?? 0;
  const decimals = decimalsForSymbol(symbol, price);

  return {
    symbol,
    category,
    categoryLabel: label,
    decimals,
    source: "RULE_ONLY_INDEPENDENT",
    primaryTimeframe: primary.tf,
    signal: primary.signal,
    orderType: primary.orderType,
    entry: primary.entry,
    sl: primary.sl,
    tp1: primary.tp1,
    tp2: primary.tp2,
    validationReason: primary.validationReason,
    tfSignals: { d1: tf1D, h4: tf4H, h1: tf1H },
    vol1D: tf1D.vol,
    vol4H: tf4H.vol,
    vol1H: tf1H.vol,
    struct1D: tf1D.struct,
    struct4H: tf4H.struct,
    struct1H: tf1H.struct,
    maxMove1D: tf1D.maxMove,
    maxMove4H: tf4H.maxMove,
    maxMove1H: tf1H.maxMove,
    atr1d: tf1D.vol.atr,
    atr4h: tf4H.vol.atr,
    atr1h: tf1H.vol.atr,
    price,
  };
}

function formatTfLine(tag, tf) {
  if (!tf) return `${tag}: WAIT`;
  const d = tf.lastPrice && tf.lastPrice < 10 ? 5 : 2;
  const base = `${tag}: ${tf.signal} (${tf.struct?.bias || "NEUTRAL"}, ATR ${fmt(tf.vol?.atr, d)}, Span ${fmt(tf.maxMove?.maxSpan, d)})`;
  if (tf.signal === "WAIT") return base;
  return `${base} | E ${fmt(tf.entry, d)} SL ${fmt(tf.sl, d)} TP1 ${fmt(tf.tp1, d)} TP2 ${fmt(tf.tp2, d)}`;
}

function formatSignalMessage(draft, plainOnly = false) {
  const d = draft.decimals;
  const header = plainOnly
    ? `${draft.symbol} (${draft.categoryLabel}) - ${draft.signal} [${draft.source}]`
    : `*${draft.symbol}* (${draft.categoryLabel}) — *${draft.signal}* [${draft.source}]`;

  const lines = [
    header,
    `Primary TF: ${String(draft.primaryTimeframe || "h1").toUpperCase()} | Ref: ${fmt(draft.price, d)}`,
    formatTfLine("1D", draft.tfSignals?.d1),
    formatTfLine("4H", draft.tfSignals?.h4),
    formatTfLine("1H", draft.tfSignals?.h1),
  ];

  if (draft.signal !== "WAIT") {
    lines.push(
      `Entry: ${fmt(draft.entry, d)} | SL: ${fmt(draft.sl, d)}`,
      `TP1: ${fmt(draft.tp1, d)} | TP2: ${fmt(draft.tp2, d)}`
    );
  }
  if (draft.validationReason && draft.validationReason !== "OK") {
    lines.push(`Catatan: ${draft.validationReason}`);
  }
  return lines.join("\n");
}

async function sendTelegramMessage(token, chatId, draft) {
  if (!token || !chatId) {
    return { ok: false, error: "TELEGRAM_BOT_TOKEN atau chatId kosong" };
  }

  const mdText = formatSignalMessage(draft, false);
  const mdRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: mdText, parse_mode: "Markdown" }),
  });
  const mdData = await mdRes.json().catch(() => null);
  if (mdRes.ok && mdData?.ok) return { ok: true, mode: "Markdown" };

  const plainText = formatSignalMessage(draft, true);
  const plainRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: plainText }),
  });
  const plainData = await plainRes.json().catch(() => null);
  if (plainRes.ok && plainData?.ok) return { ok: true, mode: "plain" };

  const errMsg = plainData?.description || mdData?.description || `HTTP ${plainRes.status}`;
  console.error("Telegram sendMessage failed:", errMsg);
  return { ok: false, error: errMsg };
}

function normalizeCommandText(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";
  return raw.replace(/^(\/cek)@[A-Za-z0-9_]+/i, "$1");
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        ok: true,
        hasTelegramToken: Boolean(env.TELEGRAM_BOT_TOKEN),
        hasTwelveDataKey: Boolean(env.TWELVEDATA_API_KEY),
      });
    }

    if (request.method === "POST" && url.pathname.startsWith("/telegram")) {
      const update = await request.json().catch(() => null);
      const msg = update?.message || update?.edited_message;
      const chatId = msg?.chat?.id;
      const text = normalizeCommandText(msg?.text);

      if (chatId && /^\/cek(\s|$)/i.test(text)) {
        const parts = text.split(/\s+/);
        const symbol = (parts[1] || "XAU/USD").toUpperCase();
        const category = (parts[2] || "commodity").toLowerCase();
        const useChunks = parts.includes("--chunks");
        const mode = normalizeMode(parts.includes("--max") ? "max" : "rule");

        try {
          const marketData = await fetchCascadeBarConfig(symbol, env.TWELVEDATA_API_KEY, ctx, {
            mode,
            useChunks,
          });
          const draft = computeIndependentDraft(symbol, category, marketData);
          const sent = await sendTelegramMessage(env.TELEGRAM_BOT_TOKEN, chatId, draft);
          if (!sent.ok) {
            return Response.json({ ok: false, telegramError: sent.error }, { status: 200 });
          }
        } catch (err) {
          console.error("Telegram /cek error:", err);
          return Response.json({ ok: false, error: err?.message || "Internal error" }, { status: 200 });
        }
      }
      return new Response("OK", { status: 200 });
    }

    const symbol = (url.searchParams.get("symbol") || "EUR/USD").toUpperCase();
    const category = (url.searchParams.get("category") || "forex").toLowerCase();
    const useChunks = url.searchParams.get("chunks") === "1";
    const mode = normalizeMode(url.searchParams.get("max") === "1" ? "max" : url.searchParams.get("mode"));

    const marketData = await fetchCascadeBarConfig(symbol, env.TWELVEDATA_API_KEY, ctx, {
      mode,
      useChunks,
    });
    const draft = computeIndependentDraft(symbol, category, marketData);

    return Response.json({
      mode,
      config: getBarConfig(mode),
      tfRuleLimits: TF_RULE_LIMITS,
      barsLoaded: {
        d1: marketData.d1?.candles?.length || 0,
        h4: marketData.h4?.candles?.length || 0,
        h1: marketData.h1?.candles?.length || 0,
        monthly: marketData.monthly?.length || 0,
      },
      validationReason: draft.validationReason,
      draft,
      message: formatSignalMessage(draft, true),
    });
  },
};
