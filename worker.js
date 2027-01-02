const MAX_TD_OUTPUTSIZE = 5000;

const BAR_CONFIG_BY_MODE = {
  ai: {
    d1: { fetchSize: 120, metricBars: 120, promptBars: 16 },
    h4: { fetchSize: 180, metricBars: 180, promptBars: 20 },
    h1: { fetchSize: 150, metricBars: 150, promptBars: 24 },
    monthly: { months: 4, promptBars: 4 },
  },
  rule: {
    d1: { fetchSize: 240, metricBars: 240, promptBars: 0 },
    h4: { fetchSize: 360, metricBars: 360, promptBars: 0 },
    h1: { fetchSize: 480, metricBars: 480, promptBars: 0 },
    monthly: { months: 4, promptBars: 0 },
  },
  max: {
    d1: { fetchSize: MAX_TD_OUTPUTSIZE, metricBars: MAX_TD_OUTPUTSIZE, promptBars: 16 },
    h4: { fetchSize: MAX_TD_OUTPUTSIZE, metricBars: MAX_TD_OUTPUTSIZE, promptBars: 20 },
    h1: { fetchSize: MAX_TD_OUTPUTSIZE, metricBars: MAX_TD_OUTPUTSIZE, promptBars: 24 },
    monthly: { months: 4, promptBars: 4 },
  },
};

const MAX_SPAN_LIMITS = {
  slVs1H: 0.6,
  tp1Vs4H: 0.85,
  tp2Vs1D: 1.1,
};

const RR_POLICY = {
  enabled: false,
  minRR1: 1.0,
  minRR2: 1.5,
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
  if (rawMode === "max") return "max";
  if (rawMode === "rule") return "rule";
  return "ai";
}

function getBarConfig(mode = "ai") {
  return BAR_CONFIG_BY_MODE[normalizeMode(mode)];
}

function resolveRrPolicy(strictRr = false) {
  return {
    enabled: RR_POLICY.enabled || Boolean(strictRr),
    strictRr: Boolean(strictRr),
    minRR1: RR_POLICY.minRR1,
    minRR2: RR_POLICY.minRR2,
  };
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

  const d1 = normalizeBarsForAnalysis(
    mode === "ai" ? slice4MonthsAsc(d1Raw?.candles, cfg.monthly.months) : d1Raw?.candles,
    cfg.d1.metricBars
  );
  const h4 = normalizeBarsForAnalysis(h4Resolved?.candles, cfg.h4.metricBars);
  const h1 = normalizeBarsForAnalysis(h1Resolved?.candles, cfg.h1.metricBars);
  const monthly = groupMonthsAsc(d1, cfg.monthly.months);

  const lastBar = h1[h1.length - 1] || h4[h4.length - 1] || d1[d1.length - 1] || null;
  const referencePrice = lastBar ? lastBar.close : 0;

  return {
    mode,
    d1: { ...d1Raw, candles: d1 },
    h4: { ...h4Resolved, candles: h4 },
    h1: { ...h1Resolved, candles: h1 },
    monthly,
    referencePrice,
    usedFallbackQuote: false,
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
  let lastSwingHigh = null;
  let lastSwingLow = null;
  for (let i = 1; i < list.length - 1; i++) {
    if (list[i].high >= list[i - 1].high && list[i].high >= list[i + 1].high) {
      lastSwingHigh = list[i].high;
    }
    if (list[i].low <= list[i - 1].low && list[i].low <= list[i + 1].low) {
      lastSwingLow = list[i].low;
    }
  }
  return { lastSwingHigh, lastSwingLow };
}

function analyzeAdaptiveCandleStructure(candles, atr, regime) {
  const list = Array.isArray(candles) ? candles : [];
  if (!list.length) {
    return { bias: "NEUTRAL", anchoredSupport: null, anchoredResistance: null, wickNoiseRatio: 0 };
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
    wickNoiseRatio: Number((wickSum / Math.max(1e-9, bodySum)).toFixed(2)),
  };
}

function buildTimeframeMetrics(candles, fallbackPrice) {
  const list = Array.isArray(candles) ? candles : [];
  const vol = computeVolatilityRegime(list, fallbackPrice);
  const struct = analyzeAdaptiveCandleStructure(list, vol.atr, vol.regime);
  const maxMove = computeMaxBarMovement(list, fallbackPrice);
  return { vol, struct, maxMove };
}

function computeRiskReward(draft) {
  if (!draft || (draft.signal !== "BUY LIMIT" && draft.signal !== "SELL LIMIT")) {
    return { risk: null, reward1: null, reward2: null, rr1: null, rr2: null };
  }
  const { entry, sl, tp1, tp2, signal } = draft;
  if (![entry, sl, tp1, tp2].every(Number.isFinite)) {
    return { risk: null, reward1: null, reward2: null, rr1: null, rr2: null };
  }

  const risk = signal === "BUY LIMIT" ? entry - sl : sl - entry;
  const reward1 = signal === "BUY LIMIT" ? tp1 - entry : entry - tp1;
  const reward2 = signal === "BUY LIMIT" ? tp2 - entry : entry - tp2;

  if (risk <= 0 || reward1 <= 0 || reward2 <= 0) {
    return { risk, reward1, reward2, rr1: null, rr2: null };
  }

  return {
    risk,
    reward1,
    reward2,
    rr1: Number((reward1 / risk).toFixed(2)),
    rr2: Number((reward2 / risk).toFixed(2)),
  };
}

function computeDeterministicDraft(symbol, category, marketData) {
  const label = LIST_LABELS[category] || LIST_LABELS.default;
  const d1Candles = marketData.d1?.candles || [];
  const h4Candles = marketData.h4?.candles || [];
  const h1Candles = marketData.h1?.candles || [];

  const price = marketData.referencePrice;
  const decimals = decimalsForSymbol(symbol, price);

  const tf1D = buildTimeframeMetrics(d1Candles, price);
  const tf4H = buildTimeframeMetrics(h4Candles, price);
  const tf1H = buildTimeframeMetrics(h1Candles, price);

  const primaryVol = h1Candles.length ? tf1H.vol : h4Candles.length ? tf4H.vol : tf1D.vol;

  return {
    symbol,
    category,
    categoryLabel: label,
    decimals,
    volRegime: primaryVol.regime,
    volRatio: Number(primaryVol.ratio.toFixed(2)),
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
    supportZone: tf1H.struct.anchoredSupport ?? price,
    resistanceZone: tf1H.struct.anchoredResistance ?? price,
    signal: "WAIT",
    orderType: "NONE",
    entry: null,
    sl: null,
    tp1: null,
    tp2: null,
    rr: { risk: null, reward1: null, reward2: null, rr1: null, rr2: null },
    validationReason: null,
    source: "RULE",
    ruleReason: "Menunggu konfirmasi struktur 1D, 4H, dan 1H.",
  };
}

function isWithinSpanCap(distance, maxSpan, multiplier) {
  if (!Number.isFinite(distance) || distance <= 0) return false;
  if (!Number.isFinite(maxSpan) || maxSpan <= 0) return true;
  return distance <= maxSpan * multiplier;
}

function validateAiDraftNoRR(draft, context = {}) {
  if (!draft || (draft.signal !== "BUY LIMIT" && draft.signal !== "SELL LIMIT")) {
    return { valid: false, signal: "WAIT", orderType: "NONE", reason: "Sinyal bukan limit order" };
  }

  const { entry, sl, tp1, tp2 } = draft;
  if (![entry, sl, tp1, tp2].every(Number.isFinite)) {
    return { valid: false, signal: "WAIT", orderType: "NONE", reason: "Level harga tidak valid" };
  }

  const orderOk =
    (draft.signal === "BUY LIMIT" && sl < entry && entry < tp1 && tp1 < tp2) ||
    (draft.signal === "SELL LIMIT" && tp2 < tp1 && tp1 < entry && entry < sl);

  if (!orderOk) {
    return { valid: false, signal: "WAIT", orderType: "NONE", reason: "Urutan SL/Entry/TP tidak valid" };
  }

  const maxSpan1D = context.maxSpan1D ?? draft.maxMove1D?.maxSpan ?? null;
  const maxSpan4H = context.maxSpan4H ?? draft.maxMove4H?.maxSpan ?? null;
  const maxSpan1H = context.maxSpan1H ?? draft.maxMove1H?.maxSpan ?? null;

  const slDist = Math.abs(entry - sl);
  const tp1Dist = Math.abs(tp1 - entry);
  const tp2Dist = Math.abs(tp2 - entry);

  if (!isWithinSpanCap(slDist, maxSpan1H, MAX_SPAN_LIMITS.slVs1H)) {
    return {
      valid: false,
      signal: "WAIT",
      orderType: "NONE",
      reason: "SL melebihi batas ekstrem maxSpan 1H",
    };
  }

  if (!isWithinSpanCap(tp1Dist, maxSpan4H, MAX_SPAN_LIMITS.tp1Vs4H)) {
    return {
      valid: false,
      signal: "WAIT",
      orderType: "NONE",
      reason: "TP1 melebihi batas ekstrem maxSpan 4H",
    };
  }

  if (!isWithinSpanCap(tp2Dist, maxSpan1D, MAX_SPAN_LIMITS.tp2Vs1D)) {
    return {
      valid: false,
      signal: "WAIT",
      orderType: "NONE",
      reason: "TP2 melebihi batas ekstrem maxSpan 1D",
    };
  }

  return {
    valid: true,
    signal: draft.signal,
    orderType: draft.signal === "BUY LIMIT" ? "BUY_LIMIT" : "SELL_LIMIT",
    reason: "OK",
  };
}

function finalizeDraftWithRR(baseDraft, candidate, check, strictRr = false) {
  const policy = resolveRrPolicy(strictRr);
  const rr = computeRiskReward(candidate);

  if (policy.enabled && (!Number.isFinite(rr.rr1) || rr.rr1 < policy.minRR1)) {
    const reason = `R:R TP1 (${rr.rr1 ?? "N/A"}) < ${policy.minRR1}`;
    return {
      ...baseDraft,
      signal: "WAIT",
      orderType: "NONE",
      source: candidate.source,
      rr,
      validationReason: reason,
      ruleReason: `${candidate.ruleReason} (WAIT: ${reason})`,
    };
  }

  return {
    ...candidate,
    orderType: check.orderType,
    rr,
    validationReason: check.reason,
  };
}

function computeRuleOnlySignal(baseDraft, strictRr = false) {
  const price = baseDraft.price;
  const atr1h = baseDraft.atr1h;
  const atr4h = baseDraft.atr4h;
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(atr1h) || atr1h <= 0) {
    return { ...baseDraft, source: "RULE_ONLY", validationReason: "Data harga/ATR tidak cukup" };
  }

  const d1Bias = baseDraft.struct1D?.bias;
  const h4Bias = baseDraft.struct4H?.bias;
  const support = baseDraft.struct1H?.anchoredSupport ?? baseDraft.struct4H?.anchoredSupport;
  const resistance = baseDraft.struct1H?.anchoredResistance ?? baseDraft.struct4H?.anchoredResistance;

  let candidate = null;
  if ((d1Bias === "BULLISH" || d1Bias === "SUPPORT_HEAVY") && Number.isFinite(support) && support < price) {
    const entry = support;
    const sl = entry - atr1h * 1.2;
    const tp1 = entry + Math.max(atr4h * 1.0, (price - entry) * 0.8);
    const tp2 = tp1 + Math.max(atr4h * 1.2, atr1h * 2.0);
    candidate = {
      ...baseDraft,
      signal: "BUY LIMIT",
      entry,
      sl,
      tp1,
      tp2,
      source: "RULE_ONLY",
      ruleReason: `Support 1H/4H selaras bias 1D (${d1Bias}).`,
    };
  } else if (
    (d1Bias === "BEARISH" || d1Bias === "RESISTANCE_HEAVY") &&
    Number.isFinite(resistance) &&
    resistance > price
  ) {
    const entry = resistance;
    const sl = entry + atr1h * 1.2;
    const tp1 = entry - Math.max(atr4h * 1.0, (entry - price) * 0.8);
    const tp2 = tp1 - Math.max(atr4h * 1.2, atr1h * 2.0);
    candidate = {
      ...baseDraft,
      signal: "SELL LIMIT",
      entry,
      sl,
      tp1,
      tp2,
      source: "RULE_ONLY",
      ruleReason: `Resistance 1H/4H selaras bias 1D (${d1Bias}).`,
    };
  }

  if (!candidate) {
    return {
      ...baseDraft,
      signal: "WAIT",
      orderType: "NONE",
      source: "RULE_ONLY",
      validationReason: "Struktur belum selaras",
      ruleReason: `WAIT rule-only (1D: ${d1Bias}, 4H: ${h4Bias}).`,
    };
  }

  const check = validateAiDraftNoRR(candidate, {
    maxSpan1D: baseDraft.maxMove1D?.maxSpan,
    maxSpan4H: baseDraft.maxMove4H?.maxSpan,
    maxSpan1H: baseDraft.maxMove1H?.maxSpan,
  });

  if (!check.valid) {
    return {
      ...baseDraft,
      signal: "WAIT",
      orderType: "NONE",
      source: "RULE_ONLY",
      validationReason: check.reason,
      ruleReason: `${candidate.ruleReason} (WAIT: ${check.reason})`,
    };
  }

  return finalizeDraftWithRR(baseDraft, candidate, check, strictRr);
}

async function computeAiDraft(symbol, baseDraft, marketData, apiKey, mode = "ai", strictRr = false) {
  if (!apiKey) return computeRuleOnlySignal(baseDraft, strictRr);

  const cfg = getBarConfig(mode);
  const monthlySlice = (marketData.monthly || []).slice(-cfg.monthly.promptBars);
  const d1Slice = (marketData.d1?.candles || []).slice(-cfg.d1.promptBars);
  const h4Slice = (marketData.h4?.candles || []).slice(-cfg.h4.promptBars);
  const h1Slice = (marketData.h1?.candles || []).slice(-cfg.h1.promptBars);

  const promptPayload = {
    symbol,
    referencePrice: marketData.referencePrice,
    orderInstruction: "Gunakan BUY LIMIT, SELL LIMIT, atau WAIT tanpa filter R:R.",
    barsUsed: {
      d1: marketData.d1?.candles?.length || 0,
      h4: marketData.h4?.candles?.length || 0,
      h1: marketData.h1?.candles?.length || 0,
    },
    metrics: {
      d1: { atr: baseDraft.atr1d, regime: baseDraft.vol1D?.regime, maxMove: baseDraft.maxMove1D },
      h4: { atr: baseDraft.atr4h, regime: baseDraft.vol4H?.regime, maxMove: baseDraft.maxMove4H },
      h1: { atr: baseDraft.atr1h, regime: baseDraft.vol1H?.regime, maxMove: baseDraft.maxMove1H },
    },
    monthlySummaryAsc: monthlySlice,
    d1RecentAsc: d1Slice,
    h4RecentAsc: h4Slice,
    h1RecentAsc: h1Slice,
  };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [
      {
        role: "user",
        parts: [
          {
            text:
              "Analisis 1D, 4H, dan 1H secara independen (urutan terlama -> terbaru). " +
              "Balas JSON saja: {\"signal\":\"BUY LIMIT|SELL LIMIT|WAIT\",\"entry\":number|null,\"sl\":number|null,\"tp1\":number|null,\"tp2\":number|null,\"reason\":\"string\"}\n" +
              JSON.stringify(promptPayload),
          },
        ],
      },
    ],
    generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
  };

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      return { ...baseDraft, validationReason: `Gemini HTTP ${res.status}` };
    }
    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const parsed = JSON.parse(rawText);

    const candidate = {
      ...baseDraft,
      signal: parsed.signal || "WAIT",
      entry: parsed.entry !== null ? Number(parsed.entry) : null,
      sl: parsed.sl !== null ? Number(parsed.sl) : null,
      tp1: parsed.tp1 !== null ? Number(parsed.tp1) : null,
      tp2: parsed.tp2 !== null ? Number(parsed.tp2) : null,
      ruleReason: parsed.reason || baseDraft.ruleReason,
      source: "AI",
    };

    const check = validateAiDraftNoRR(candidate, {
      maxSpan1D: baseDraft.maxMove1D?.maxSpan,
      maxSpan4H: baseDraft.maxMove4H?.maxSpan,
      maxSpan1H: baseDraft.maxMove1H?.maxSpan,
    });

    if (!check.valid) {
      return {
        ...baseDraft,
        signal: "WAIT",
        orderType: "NONE",
        source: "RULE",
        rr: computeRiskReward(candidate),
        validationReason: check.reason,
        ruleReason: `${candidate.ruleReason} (WAIT: ${check.reason})`,
      };
    }

    return finalizeDraftWithRR(baseDraft, candidate, check, strictRr);
  } catch {
    return { ...baseDraft, validationReason: "Gemini parse/network error" };
  }
}

function formatSignalMessage(draft, strictRr = false) {
  const d = draft.decimals;
  const policy = resolveRrPolicy(strictRr);
  const lines = [
    `*${draft.symbol}* (${draft.categoryLabel}) — *${draft.signal}* [${draft.source}]`,
    `Ref: \`${fmt(draft.price, d)}\``,
    `1D: ATR \`${fmt(draft.atr1d, d)}\` (${draft.vol1D?.regime}) | Span \`${fmt(draft.maxMove1D?.maxSpan, d)}\` (${draft.maxMove1D?.bars || 0} bar)`,
    `4H: ATR \`${fmt(draft.atr4h, d)}\` (${draft.vol4H?.regime}) | Span \`${fmt(draft.maxMove4H?.maxSpan, d)}\` (${draft.maxMove4H?.bars || 0} bar)`,
    `1H: ATR \`${fmt(draft.atr1h, d)}\` (${draft.vol1H?.regime}) | Span \`${fmt(draft.maxMove1H?.maxSpan, d)}\` (${draft.maxMove1H?.bars || 0} bar)`,
  ];
  if (draft.signal !== "WAIT") {
    lines.push(
      `Entry: \`${fmt(draft.entry, d)}\` | SL: \`${fmt(draft.sl, d)}\``,
      `TP1: \`${fmt(draft.tp1, d)}\` | TP2: \`${fmt(draft.tp2, d)}\``
    );
  }
  if (draft.rr?.rr1 != null) {
    lines.push(
      `R:R: TP1 \`1:${fmt(draft.rr.rr1, 2)}\` | TP2 \`1:${fmt(draft.rr.rr2, 2)}\` (${policy.enabled ? `strict >= ${policy.minRR1}` : "info"})`
    );
  }
  if (draft.validationReason && draft.validationReason !== "OK") {
    lines.push(`Validator: ${draft.validationReason}`);
  }
  lines.push(`Catatan: ${draft.ruleReason}`);
  return lines.join("\n");
}

function sanitizeTelegramMarkdown(text) {
  return String(text || "").replace(/`/g, "'");
}

async function sendTelegramMessage(token, chatId, text) {
  if (!token || !chatId) {
    console.warn("Telegram skipped: missing token or chatId");
    return { ok: false, error: "missing token or chatId" };
  }

  const endpoint = `https://api.telegram.org/bot${token}/sendMessage`;
  const safeText = sanitizeTelegramMarkdown(text);

  try {
    let res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: safeText,
        parse_mode: "Markdown",
        disable_web_page_preview: true,
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      console.error("Telegram Markdown send failed:", res.status, errBody);

      res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: safeText.replace(/\*/g, ""),
          disable_web_page_preview: true,
        }),
      });
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) {
      console.error("Telegram sendMessage error:", res.status, JSON.stringify(data));
      return { ok: false, status: res.status, data };
    }
    return { ok: true, data };
  } catch (err) {
    console.error("Telegram fetch exception:", err?.message || err);
    return { ok: false, error: err?.message || "Network error" };
  }
}

function detectSymbolAndCategory(rawToken) {
  const cleaned = String(rawToken || "")
    .trim()
    .replace(/^\/+/, "")
    .replace(/@[\w_]+$/, "")
    .toUpperCase();

  if (!cleaned) return null;
  if (["START", "PING", "MENU", "CEK", "HELP"].includes(cleaned)) return null;

  let symbol = cleaned;
  if (!symbol.includes("/")) {
    if (/^[A-Z]{6}$/.test(symbol)) {
      symbol = `${symbol.slice(0, 3)}/${symbol.slice(3)}`;
    } else if (/^(BTC|ETH|SOL|XRP|BNB)(USD|USDT|IDR)$/.test(symbol)) {
      const match = symbol.match(/^(BTC|ETH|SOL|XRP|BNB)(USD|USDT|IDR)$/);
      symbol = `${match[1]}/${match[2]}`;
    } else {
      return null;
    }
  }

  let category = "forex";
  if (symbol.startsWith("XAU") || symbol.startsWith("XAG") || symbol.includes("OIL")) {
    category = "commodity";
  } else if (/^(BTC|ETH|SOL|XRP|BNB)\//.test(symbol)) {
    category = "crypto";
  } else if (/^(US30|NAS100|SPX500|GER40)/.test(symbol)) {
    category = "index";
  }

  return { symbol, category };
}

function parseTelegramAnalysisCommand(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed.startsWith("/")) return null;

  const parts = trimmed.split(/\s+/);
  const firstToken = parts[0] || "";
  const isCekCommand = /^\/cek(?:@[\w_]+)?$/i.test(firstToken);

  const useChunks = parts.includes("--chunks");
  const strictRr = parts.includes("--strict-rr");
  const mode = parts.includes("--max") ? "max" : parts.includes("--rule") ? "rule" : "ai";

  if (isCekCommand) {
    const detected = detectSymbolAndCategory(parts[1] || "XAU/USD");
    const symbol = detected?.symbol || (parts[1] || "XAU/USD").toUpperCase();
    const explicitCategory =
      parts[2] && !parts[2].startsWith("--") ? parts[2].toLowerCase() : null;
    const category = explicitCategory || detected?.category || "commodity";
    return { symbol, category, useChunks, strictRr, mode };
  }

  const detected = detectSymbolAndCategory(firstToken);
  if (!detected) return null;

  const explicitCategory =
    parts[1] && !parts[1].startsWith("--") ? parts[1].toLowerCase() : null;
  return {
    symbol: detected.symbol,
    category: explicitCategory || detected.category,
    useChunks,
    strictRr,
    mode,
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    const isTelegramWebhook =
      request.method === "POST" &&
      (url.pathname.startsWith("/telegram") || url.pathname.startsWith("/webhook"));

    if (isTelegramWebhook) {
      const expectedSecret = env.TELEGRAM_WEBHOOK_SECRET;
      if (expectedSecret) {
        const gotSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
        if (gotSecret !== expectedSecret) {
          return new Response("Unauthorized", { status: 401 });
        }
      }

      const update = await request.json().catch(() => null);

      const cb = update?.callback_query;
      if (cb?.id && cb?.message?.chat?.id) {
        const cbChatId = cb.message.chat.id;
        const cbData = String(cb.data || "");
        await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callback_query_id: cb.id }),
        }).catch(() => {});

        if (cbData.startsWith("refresh:")) {
          const sym = cbData.replace("refresh:", "").toUpperCase() || "AUD/USD";
          const detected = detectSymbolAndCategory(sym);
          const symbol = detected?.symbol || sym;
          const category = detected?.category || "forex";
          const marketData = await fetchCascadeBarConfig(symbol, env.TWELVEDATA_API_KEY, ctx, {
            mode: "ai",
          });
          const baseDraft = computeDeterministicDraft(symbol, category, marketData);
          const finalDraft = await computeAiDraft(
            symbol,
            baseDraft,
            marketData,
            env.GEMINI_API_KEY,
            "ai",
            false
          );
          await sendTelegramMessage(
            env.TELEGRAM_BOT_TOKEN,
            cbChatId,
            formatSignalMessage(finalDraft, false)
          );
        } else {
          await sendTelegramMessage(
            env.TELEGRAM_BOT_TOKEN,
            cbChatId,
            "Menu: /EURUSD | /XAUUSD --rule | /cek EUR/USD forex [--max] [--chunks] [--strict-rr]"
          );
        }
        return new Response("OK", { status: 200 });
      }

      const msg = update?.message || update?.edited_message;
      const chatId = msg?.chat?.id;
      const text = String(msg?.text || "").trim();

      if (!chatId) {
        return new Response("OK", { status: 200 });
      }

      const normalizedText = text.toLowerCase();
      if (normalizedText === "/ping" || normalizedText === "ping" || normalizedText === "/start") {
        await sendTelegramMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "Bot aktif. Coba /EURUSD, /XAUUSD --rule, atau /cek EUR/USD forex [--max] [--chunks] [--strict-rr]"
        );
        return new Response("OK", { status: 200 });
      }

      if (normalizedText === "/menu") {
        await sendTelegramMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "Perintah:\n- /EURUSD\n- /XAUUSD --rule\n- /cek XAU/USD commodity --max --strict-rr"
        );
        return new Response("OK", { status: 200 });
      }

      const cmd = parseTelegramAnalysisCommand(text);
      if (cmd) {
        try {
          const marketData = await fetchCascadeBarConfig(cmd.symbol, env.TWELVEDATA_API_KEY, ctx, {
            mode: cmd.mode,
            useChunks: cmd.useChunks,
          });
          const baseDraft = computeDeterministicDraft(cmd.symbol, cmd.category, marketData);
          const finalDraft =
            cmd.mode === "rule"
              ? computeRuleOnlySignal(baseDraft, cmd.strictRr)
              : await computeAiDraft(
                  cmd.symbol,
                  baseDraft,
                  marketData,
                  env.GEMINI_API_KEY,
                  cmd.mode,
                  cmd.strictRr
                );

          await sendTelegramMessage(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            formatSignalMessage(finalDraft, cmd.strictRr)
          );
        } catch (err) {
          console.error("Telegram analysis error:", err?.message || err);
          await sendTelegramMessage(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            `Gagal memproses ${cmd.symbol}: ${err?.message || "Unknown error"}`
          );
        }
        return new Response("OK", { status: 200 });
      }

      await sendTelegramMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        `Perintah "${text}" belum dikenali. Coba /EURUSD, /XAUUSD --rule, atau /cek EUR/USD forex.`
      );
      return new Response("OK", { status: 200 });
    }

    const symbol = (url.searchParams.get("symbol") || "EUR/USD").toUpperCase();
    const category = (url.searchParams.get("category") || "forex").toLowerCase();
    const useChunks = url.searchParams.get("chunks") === "1";
    const strictRr =
      url.searchParams.get("strict_rr") === "1" || url.searchParams.get("strictRr") === "1";
    const rawMode =
      url.searchParams.get("max") === "1"
        ? "max"
        : url.searchParams.get("rule") === "1"
          ? "rule"
          : url.searchParams.get("mode");
    const mode = normalizeMode(rawMode);

    const marketData = await fetchCascadeBarConfig(symbol, env.TWELVEDATA_API_KEY, ctx, {
      mode,
      useChunks,
    });
    const baseDraft = computeDeterministicDraft(symbol, category, marketData);
    const finalDraft =
      mode === "rule"
        ? computeRuleOnlySignal(baseDraft, strictRr)
        : await computeAiDraft(symbol, baseDraft, marketData, env.GEMINI_API_KEY, mode, strictRr);

    return Response.json({
      mode,
      config: getBarConfig(mode),
      spanLimits: MAX_SPAN_LIMITS,
      rrPolicy: resolveRrPolicy(strictRr),
      barsLoaded: {
        d1: marketData.d1?.candles?.length || 0,
        h4: marketData.h4?.candles?.length || 0,
        h1: marketData.h1?.candles?.length || 0,
        monthly: marketData.monthly?.length || 0,
      },
      validationReason: finalDraft.validationReason,
      draft: finalDraft,
      message: formatSignalMessage(finalDraft, strictRr),
    });
  },
};
