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
          `📊 ${targetSymbol} (4H & 1H)\n\nData pasar tidak tersedia atau gagal diambil (${marketData.error || "cek simbol/API key TwelveData"}). Signal tidak diterbitkan.`
        );
        return new Response("OK", { status: 200 });
      }

      const signalMessage = await generateSingleSignal(
        targetSymbol,
        cat,
        marketData,
        env.GEMINI_API_KEY,
        env
      );

      await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, signalMessage);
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
      }));

    return { ok: true, error: null, candles };
  } catch (err) {
    return { ok: false, error: err?.message || "Network error", candles: [] };
  }
}

async function fetchMultiTimeframeOHLC(symbol, apiKey) {
  if (!apiKey) {
    return {
      symbol,
      hasValidData: false,
      error: "TWELVEDATA_API_KEY belum diisi",
      h4: { ok: false, error: "TWELVEDATA_API_KEY belum diisi", candles: [] },
      h1: { ok: false, error: "TWELVEDATA_API_KEY belum diisi", candles: [] },
      promptText: `${symbol}: TWELVEDATA_API_KEY belum diisi.`,
    };
  }

  const [h4, h1] = await Promise.all([
    fetchTimeSeries(symbol, "4h", 12, apiKey),
    fetchTimeSeries(symbol, "1h", 15, apiKey),
  ]);

  const formatCandles = (label, tf) => {
    if (!tf.ok) return `[${label}] Gagal: ${tf.error}`;
    const rows = tf.candles.map(
      (c) => `${c.datetime} | O:${c.open} H:${c.high} L:${c.low} C:${c.close}`
    );
    return `[${label}]\n${rows.join("\n")}`;
  };

  let fallbackQuote = "";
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
        const price = q?.close ?? q?.price;
        if (price !== undefined && price !== null && !q?.code) {
          quoteOk = true;
          fallbackQuote = `\n[QUOTE FALLBACK] ${symbol}: ${price} (H:${
            q?.high ?? "-"
          }, L:${q?.low ?? "-"}, ${q?.percent_change ?? 0}%)`;
        }
      }
    } catch {
      // abaikan error fallback quote
    }
  }

  const hasValidData = h4.ok || h1.ok || quoteOk;
  const error = !hasValidData
    ? [h4.error, h1.error].filter(Boolean).join(" | ")
    : null;

  return {
    symbol,
    hasValidData,
    error,
    h4,
    h1,
    promptText: `${formatCandles("4H", h4)}\n\n${formatCandles(
      "1H",
      h1
    )}${fallbackQuote}`,
  };
}

async function generateSingleSignal(symbol, category, marketData, apiKey, env = {}) {
  const label = LIST_LABELS[category] || "Utama";
  const modelList = env.GEMINI_MODEL
    ? [env.GEMINI_MODEL, ...GEMINI_MODELS.filter((m) => m !== env.GEMINI_MODEL)]
    : GEMINI_MODELS;

  const fallbackHeader = `📊 ${symbol} (4H & 1H) | Risk 1.0% | Model: ${modelList[0]}`;

  if (!apiKey) {
    return `${fallbackHeader}\n\nGEMINI_API_KEY belum diisi.`;
  }

  const prompt = [
    `Kamu adalah analis teknikal. Gunakan struktur 4H sebagai bias utama dan 1H sebagai konfirmasi titik Entry, SL, dan TP. Berikan HANYA SATU signal untuk ${symbol} (Kategori ${category} - ${label}). Jangan berikan banyak signal sekaligus.`,
    "JANGAN menulis baris header 📊 atau kata 'Model:'. Mulai langsung dari nomor 1.",
    "Gunakan format persis berikut (bahasa Indonesia, ringkas, angka spesifik berdasarkan data OHLC):",
    "1. Bias / Struktur Pasar:",
    "   • ...",
    "2. Sinyal:",
    "   • BUY / SELL / WAIT (Risiko per trade: 1.0%)",
    "3. Titik Entry, SL, dan TP:",
    "   • Entry: ...",
    "   • Stop Loss (SL): ...",
    "   • TP1: ...",
    "   • TP2: ...",
    "4. Alasan Singkat:",
    "   • ...",
    "",
    `Data OHLC:\n${marketData.promptText}`,
  ].join("\n");

  let lastStatus = null;
  let lastDetail = "";

  for (const model of modelList) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
      }),
    });

    if (res.ok) {
      const json = await res.json();
      const aiText =
        json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
      if (!aiText) {
        return `📊 ${symbol} (4H & 1H) | Risk 1.0% | Model: ${model}\n\nGemini tidak mengembalikan teks signal.`;
      }

      const cleanBody = aiText
        .replace(/^📊[^\n]*\n*/i, "")
        .replace(/\*\*/g, "")
        .replace(/^\s*\*\s+/gm, "• ")
        .trim();

      return `📊 ${symbol} (4H & 1H) | Risk 1.0% | Model: ${model}\n\n${cleanBody}`;
    }

    lastStatus = res.status;
    try {
      const errJson = await res.json();
      lastDetail = errJson?.error?.message || "";
    } catch {
      lastDetail = "";
    }

    if (res.status !== 404) {
      break;
    }
  }

  const suffix = lastDetail ? ` (${lastDetail.slice(0, 120)})` : "";
  return `${fallbackHeader}\n\nGemini gagal merespons (${lastStatus})${suffix}.`;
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

