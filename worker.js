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

const GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "gemini-1.5-flash",
];

export default {
  async fetch(request, env) {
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

    const msg = update?.message;
    if (!msg?.text) {
      return new Response("OK", { status: 200 });
    }

    const chatId = String(msg.chat.id);
    if (env.ALLOWED_CHAT_ID && chatId !== String(env.ALLOWED_CHAT_ID)) {
      return new Response("OK", { status: 200 });
    }

    const text = msg.text.trim();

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

      const marketData = await fetchMultiTimeframeOHLC(
        targetSymbol,
        env.TWELVEDATA_API_KEY
      );

      if (!marketData.hasValidData) {
        await sendTelegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `📊 ${targetSymbol} (D1, 4H & 1H)\n\nData pasar tidak tersedia (${marketData.error || "cek simbol/API key TwelveData"}). Signal tidak diterbitkan.`
        );
        return new Response("OK", { status: 200 });
      }

      const draft = computeDeterministicDraft(targetSymbol, cat, marketData);
      const finalMessage = await buildHybridSignalMessage(
        draft,
        marketData,
        env.GEMINI_API_KEY,
        env
      );

      await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, finalMessage);
      return new Response("OK", { status: 200 });
    }

    await sendTelegram(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      "Perintah tersedia: /daftar atau /cek <1-7> [PAIR]"
    );
    return new Response("OK", { status: 200 });
  },
};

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

async function fetchTimeSeries(symbol, interval, outputsize, apiKey) {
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

    return {
      ok: candles.length > 0,
      error: candles.length ? null : "OHLC tidak valid",
      candles,
    };
  } catch (err) {
    return { ok: false, error: err?.message || "Network error", candles: [] };
  }
}

function calcEMA(values, period) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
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
    // Kripto
    return { distMult: 1.15, entryOffset: 0.2, slOffset: 0.1 };
  }
  if (category === 2 || category === 6) {
    // Komoditas & Indeks
    return { distMult: 1.08, entryOffset: 0.18, slOffset: 0.05 };
  }
  // Forex / Cross
  return { distMult: 1.0, entryOffset: 0.15, slOffset: 0.0 };
}

function getAdaptiveParams(category, regime) {
  const asset = getAssetProfile(category);
  const base =
    regime === "LOW"
      ? { limitMult: 1.8, slBuf: 0.45, tp1Mult: 1.4, tp2Mult: 2.3, minRR: 1.2 }
      : regime === "HIGH"
        ? { limitMult: 3.2, slBuf: 0.75, tp1Mult: 1.8, tp2Mult: 3.0, minRR: 1.35 }
        : { limitMult: 2.5, slBuf: 0.55, tp1Mult: 1.6, tp2Mult: 2.6, minRR: 1.25 };

  return {
    maxLimitMult: Number((base.limitMult * asset.distMult).toFixed(2)),
    entryBuf: Number((base.slBuf * 0.3 + asset.entryOffset).toFixed(2)),
    slBuf: Number((base.slBuf + asset.slOffset).toFixed(2)),
    tp1Mult: base.tp1Mult,
    tp2Mult: base.tp2Mult,
    minRR: base.minRR,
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

function classifyBias(candles, fastPeriod = 8, slowPeriod = 20) {
  if (!Array.isArray(candles) || candles.length < 2) return "Netral";
  const fast = calcEMA(candles.map((c) => c.close), fastPeriod);
  const slow = calcEMA(candles.map((c) => c.close), slowPeriod);
  if (fast === null || slow === null) return "Netral";
  if (fast > slow * 1.0005) return "Bullish";
  if (fast < slow * 0.9995) return "Bearish";
  return "Netral";
}

async function fetchMultiTimeframeOHLC(symbol, apiKey) {
  if (!apiKey) {
    return {
      symbol,
      hasValidData: false,
      error: "TWELVEDATA_API_KEY belum diisi",
      d1: { ok: false, error: "TWELVEDATA_API_KEY belum diisi", candles: [] },
      h4: { ok: false, error: "TWELVEDATA_API_KEY belum diisi", candles: [] },
      h1: { ok: false, error: "TWELVEDATA_API_KEY belum diisi", candles: [] },
      referencePrice: null,
    };
  }

  const [d1, h4, h1] = await Promise.all([
    fetchTimeSeries(symbol, "1day", 30, apiKey),
    fetchTimeSeries(symbol, "4h", 24, apiKey),
    fetchTimeSeries(symbol, "1h", 36, apiKey),
  ]);

  let fallbackQuote = null;
  let quoteOk = false;

  if (!d1.ok || !h4.ok || !h1.ok) {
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
  const lastD1 = d1.candles[d1.candles.length - 1];
  const referencePrice =
    lastH1?.close ?? lastH4?.close ?? lastD1?.close ?? fallbackQuote?.price ?? null;

  return {
    symbol,
    hasValidData: d1.ok || h4.ok || h1.ok || quoteOk,
    error: !(d1.ok || h4.ok || h1.ok || quoteOk)
      ? [d1.error, h4.error, h1.error].filter(Boolean).join(" | ")
      : null,
    d1,
    h4,
    h1,
    referencePrice,
    usedFallbackQuote: (!d1.ok || !h4.ok || !h1.ok) && quoteOk,
  };
}

function computeDeterministicDraft(symbol, category, marketData) {
  const label = LIST_LABELS[category] || "Utama";
  const d1Candles = marketData.d1?.candles || [];
  const h4Candles = marketData.h4?.candles || [];
  const h1Candles = marketData.h1?.candles || [];

  const price = marketData.referencePrice;
  const decimals = decimalsForSymbol(symbol, price);

  const vol = computeVolatilityRegime(h1Candles, price);
  const adaptive = getAdaptiveParams(category, vol.regime);
  const atr1h = vol.atr;

  const biasD1 = classifyBias(d1Candles, 8, 20);
  const bias4H = classifyBias(h4Candles, 8, 20);
  const bias1H = classifyBias(h1Candles, 8, 20);

  const h4Swings = h4Candles.length >= 3 ? extractSwings(h4Candles) : null;
  const h1Swings = h1Candles.length >= 3 ? extractSwings(h1Candles) : null;

  const supportZone = Math.min(
    h1Swings?.lastSwingLow ?? price,
    h4Swings?.lastSwingLow ?? price
  );
  const resistanceZone = Math.max(
    h1Swings?.lastSwingHigh ?? price,
    h4Swings?.lastSwingHigh ?? price
  );

  // D1 dikunci; 4H & 1H bebas mencari zona retest limit order
  const maxLimitDistance = atr1h * adaptive.maxLimitMult;
  const distToSupport = price - supportZone;
  const distToResistance = resistanceZone - price;

  const d1AllowsBuy = biasD1 !== "Bearish";
  const d1AllowsSell = biasD1 !== "Bullish";

  const canBuyLimit =
    d1AllowsBuy && distToSupport > 0 && distToSupport <= maxLimitDistance;

  const canSellLimit =
    d1AllowsSell && distToResistance > 0 && distToResistance <= maxLimitDistance;

  let signal = "WAIT";
  let orderType = "NONE";
  let entry = null;
  let sl = null;
  let tp1 = null;
  let tp2 = null;
  let rr = null;
  let ruleReason =
    "Tidak ada setup limit order yang memenuhi syarat D1 dan batas adaptif S/R.";

  if (canBuyLimit) {
    const candidateEntry = Number(
      (supportZone + atr1h * adaptive.entryBuf).toFixed(decimals)
    );
    const candidateSl = Number(
      (supportZone - atr1h * adaptive.slBuf).toFixed(decimals)
    );
    const risk = candidateEntry - candidateSl;
    const candidateTp1 = Number(
      Math.max(
        candidateEntry + risk * adaptive.tp1Mult,
        resistanceZone > candidateEntry
          ? resistanceZone
          : candidateEntry + risk * adaptive.tp1Mult
      ).toFixed(decimals)
    );
    const candidateTp2 = Number(
      (candidateEntry + risk * adaptive.tp2Mult).toFixed(decimals)
    );
    const calcRr = risk > 0 ? (candidateTp1 - candidateEntry) / risk : 0;

    if (
      candidateSl < candidateEntry &&
      candidateEntry < candidateTp1 &&
      candidateTp1 < candidateTp2 &&
      calcRr >= adaptive.minRR
    ) {
      signal = "BUY LIMIT";
      orderType = "LIMIT";
      entry = candidateEntry;
      sl = candidateSl;
      tp1 = candidateTp1;
      tp2 = candidateTp2;
      rr = Number(calcRr.toFixed(2));
      ruleReason = `Adaptive ${vol.regime} (${vol.ratio.toFixed(
        2
      )}x): D1 ${biasD1}, BUY LIMIT di support (${fmt(
        supportZone,
        decimals
      )}); 4H/1H bebas.`;
    } else {
      ruleReason = `Setup BUY LIMIT gagal lolos urutan SL/Entry/TP atau minimal R:R ${adaptive.minRR}.`;
    }
  } else if (canSellLimit) {
    const candidateEntry = Number(
      (resistanceZone - atr1h * adaptive.entryBuf).toFixed(decimals)
    );
    const candidateSl = Number(
      (resistanceZone + atr1h * adaptive.slBuf).toFixed(decimals)
    );
    const risk = candidateSl - candidateEntry;
    const candidateTp1 = Number(
      Math.min(
        candidateEntry - risk * adaptive.tp1Mult,
        supportZone < candidateEntry
          ? supportZone
          : candidateEntry - risk * adaptive.tp1Mult
      ).toFixed(decimals)
    );
    const candidateTp2 = Number(
      (candidateEntry - risk * adaptive.tp2Mult).toFixed(decimals)
    );
    const calcRr = risk > 0 ? (candidateEntry - candidateTp1) / risk : 0;

    if (
      candidateTp2 < candidateTp1 &&
      candidateTp1 < candidateEntry &&
      candidateEntry < candidateSl &&
      calcRr >= adaptive.minRR
    ) {
      signal = "SELL LIMIT";
      orderType = "LIMIT";
      entry = candidateEntry;
      sl = candidateSl;
      tp1 = candidateTp1;
      tp2 = candidateTp2;
      rr = Number(calcRr.toFixed(2));
      ruleReason = `Adaptive ${vol.regime} (${vol.ratio.toFixed(
        2
      )}x): D1 ${biasD1}, SELL LIMIT di resistance (${fmt(
        resistanceZone,
        decimals
      )}); 4H/1H bebas.`;
    } else {
      ruleReason = `Setup SELL LIMIT gagal lolos urutan TP/Entry/SL atau minimal R:R ${adaptive.minRR}.`;
    }
  } else if (
    !d1AllowsBuy &&
    distToSupport > 0 &&
    distToSupport <= maxLimitDistance
  ) {
    ruleReason = `D1 ${biasD1} menolak BUY LIMIT di support; menunggu setup SELL LIMIT searah D1.`;
  } else if (
    !d1AllowsSell &&
    distToResistance > 0 &&
    distToResistance <= maxLimitDistance
  ) {
    ruleReason = `D1 ${biasD1} menolak SELL LIMIT di resistance; menunggu setup BUY LIMIT searah D1.`;
  } else {
    ruleReason = `Rejim ${vol.regime} (${vol.ratio.toFixed(
      2
    )}x): jarak ke S/R di luar batas limit ${adaptive.maxLimitMult}x ATR (S:${fmt(
      supportZone,
      decimals
    )} | R:${fmt(resistanceZone, decimals)} | ATR:${fmt(atr1h, decimals)}).`;
  }

  return {
    symbol,
    category,
    categoryLabel: label,
    decimals,
    biasD1,
    bias4H,
    bias1H,
    volRegime: vol.regime,
    volRatio: Number(vol.ratio.toFixed(2)),
    adaptiveParams: adaptive,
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
    rr,
    ruleReason,
    usedFallbackQuote: Boolean(marketData.usedFallbackQuote),
  };
}

function formatDeterministicBody(draft) {
  const d = draft.decimals;
  const orderLabel = draft.orderType === "LIMIT" ? "LIMIT" : "WAIT";
  const lines = [
    "1. Bias / Struktur Pasar:",
    `   • D1 (Kunci): ${draft.biasD1} | 4H (Bebas): ${draft.bias4H} | 1H (Bebas): ${draft.bias1H}`,
    `   • Volatilitas: ${draft.volRegime} (${draft.volRatio}x) | Support: ${fmt(
      draft.supportZone,
      d
    )} | Resistance: ${fmt(draft.resistanceZone, d)} | ATR 1H: ${fmt(
      draft.atr1h,
      d
    )}`,
    "2. Sinyal:",
    `   • ${draft.signal} | Order Type: ${orderLabel} (Risiko per trade: 1.0%)`,
    "3. Titik Entry, SL, dan TP (Retest S/R):",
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
    lines.push(`   • TP2: ${fmt(draft.tp2, d)} (R:R ~${draft.rr})`);
  }

  lines.push("4. Alasan Singkat:");
  lines.push(`   • ${draft.ruleReason}`);

  if (draft.usedFallbackQuote) {
    lines.push("   • Catatan: Sebagian data memakai quote fallback.");
  }

  return lines.join("\n");
}

function validateNarrationAgainstDraft(aiText, draft) {
  if (!aiText) return false;
  const upper = aiText.toUpperCase();

  if (draft.signal === "BUY LIMIT") {
    if (!upper.includes("BUY LIMIT") || upper.includes("SELL LIMIT")) return false;
  } else if (draft.signal === "SELL LIMIT") {
    if (!upper.includes("SELL LIMIT") || upper.includes("BUY LIMIT")) return false;
  } else {
    if (
      !upper.includes("WAIT") ||
      upper.includes("BUY LIMIT") ||
      upper.includes("SELL LIMIT")
    ) {
      return false;
    }
  }

  return (
    aiText.includes("1. Bias") &&
    aiText.includes("2. Sinyal") &&
    aiText.includes("3. Titik Entry") &&
    aiText.includes("4. Alasan Singkat")
  );
}

async function buildHybridSignalMessage(draft, marketData, apiKey, env = {}) {
  const deterministicBody = formatDeterministicBody(draft);
  const baseHeader = `📊 ${draft.symbol} (D1, 4H & 1H) | ${draft.volRegime} | Risk 1.0%`;

  if (!apiKey) {
    return `${baseHeader} | Source: RULE\n\n${deterministicBody}`;
  }

  const modelList = env.GEMINI_MODEL
    ? [env.GEMINI_MODEL, ...GEMINI_MODELS.filter((m) => m !== env.GEMINI_MODEL)]
    : GEMINI_MODELS;

  const d = draft.decimals;
  const orderLabel = draft.orderType === "LIMIT" ? "LIMIT" : "WAIT";
  const prompt = [
    "Tugasmu HANYA menulis narasi singkat untuk draft limit order adaptif-deterministik berikut. DILARANG mengubah Sinyal, Order Type, Entry, SL, TP1, TP2, atau membuat sinyal baru.",
    "Mulai langsung dari '1. Bias / Struktur Pasar:'. Jangan tulis header 📊 atau kata 'Model:'.",
    "",
    "DRAFT TERKUNCI (READ-ONLY):",
    `Symbol: ${draft.symbol}`,
    `Bias D1 (Kunci): ${draft.biasD1} | 4H (Bebas): ${draft.bias4H} | 1H (Bebas): ${draft.bias1H}`,
    `Rejim Volatilitas: ${draft.volRegime} (${draft.volRatio}x)`,
    `Harga terakhir: ${fmt(draft.price, d)}`,
    `Support: ${fmt(draft.supportZone, d)} | Resistance: ${fmt(
      draft.resistanceZone,
      d
    )} | ATR 1H: ${fmt(draft.atr1h, d)}`,
    `Sinyal: ${draft.signal}`,
    `Order Type: ${orderLabel}`,
    `Entry: ${draft.signal === "WAIT" ? "-" : fmt(draft.entry, d)}`,
    `SL: ${draft.signal === "WAIT" ? "-" : fmt(draft.sl, d)}`,
    `TP1: ${draft.signal === "WAIT" ? "-" : fmt(draft.tp1, d)}`,
    `TP2: ${draft.signal === "WAIT" ? "-" : fmt(draft.tp2, d)}`,
    `Alasan dasar: ${draft.ruleReason}`,
    "",
    "FORMAT KELUARAN:",
    "1. Bias / Struktur Pasar:",
    "   • ...",
    "2. Sinyal:",
    `   • ${draft.signal} | Order Type: ${orderLabel} (Risiko per trade: 1.0%)`,
    "3. Titik Entry, SL, dan TP (Retest S/R):",
    `   • Entry (${draft.signal === "WAIT" ? "WAIT" : draft.signal}): ${
      draft.signal === "WAIT" ? "Tunggu retest zona S/R" : fmt(draft.entry, d)
    }`,
    `   • Stop Loss (SL): ${draft.signal === "WAIT" ? "-" : fmt(draft.sl, d)}`,
    `   • TP1: ${draft.signal === "WAIT" ? "-" : fmt(draft.tp1, d)}`,
    `   • TP2: ${draft.signal === "WAIT" ? "-" : fmt(draft.tp2, d)}`,
    "4. Alasan Singkat:",
    "   • ...",
  ].join("\n");

  for (const model of modelList) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.1, topP: 0.8 },
        }),
      });

      if (!res.ok) {
        if (res.status !== 404) break;
        continue;
      }

      const json = await res.json();
      const rawText =
        json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
      const cleanBody = rawText
        .replace(/^📊[^\n]*\n*/i, "")
        .replace(/\*\*/g, "")
        .replace(/^\s*\*\s+/gm, "• ")
        .trim();

      if (validateNarrationAgainstDraft(cleanBody, draft)) {
        return `${baseHeader} | Source: RULE+AI (${model})\n\n${cleanBody}`;
      }
    } catch {
      // lanjut fallback model atau RULE
    }
  }

  return `${baseHeader} | Source: RULE\n\n${deterministicBody}`;
}

async function sendTelegram(token, chatId, text) {
  if (!token) return;
  const safeText = String(text).slice(0, 4000);
  const url = `https://api.telegram.org/bot${token}/sendMessage`;

  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: safeText,
    }),
  });
}
