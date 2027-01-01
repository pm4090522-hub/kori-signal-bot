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
  1: ["EUR/USD", "GBP/USD", "USD/JPY", "XAU/USD"],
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
      const arg = text.replace(/^\/cek\s*/, "").trim();
      const cat = Number(arg || "1");
      const symbols = (LISTS[cat] || LISTS[1]).slice(0, 9);

      const quotes = await fetchTwelveDataQuotes(symbols, env.TWELVEDATA_API_KEY);
      const summary = await analyzeWithGemini(cat, quotes, env.GEMINI_API_KEY, env);

      await sendTelegram(env.TELEGRAM_BOT_TOKEN, chatId, summary);
      return new Response("OK", { status: 200 });
    }

    await sendTelegram(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      "Perintah tersedia: /daftar atau /cek <1-7>"
    );
    return new Response("OK", { status: 200 });
  },
};

async function fetchTwelveDataQuotes(symbols, apiKey) {
  if (!apiKey) return symbols.map((s) => `${s}: API key belum diisi`);
  const joined = encodeURIComponent(symbols.join(","));
  const url = `https://api.twelvedata.com/quote?symbol=${joined}&apikey=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url);
  if (!res.ok) {
    return symbols.map((s) => `${s}: gagal ambil quote (${res.status})`);
  }

  const data = await res.json();
  if (data.symbol) {
    return [
      `${data.symbol}: ${data.close ?? data.price ?? "-"} (${data.percent_change ?? 0}%)`,
    ];
  }

  return symbols.map((sym) => {
    const item = data[sym];
    if (!item || item.code) return `${sym}: tidak tersedia`;
    return `${sym}: ${item.close ?? item.price ?? "-"} (${item.percent_change ?? 0}%)`;
  });
}

async function analyzeWithGemini(category, quotes, apiKey, env = {}) {
  const label = LIST_LABELS[category] || "Utama";
  const header = `Analisis Kategori ${category} - ${label}\n${quotes.join("\n")}`;

  if (!apiKey) {
    return `${header}\n\nCatatan: GEMINI_API_KEY belum diisi.`;
  }

  const prompt = [
    "Buat ringkasan analisis teknikal singkat dalam bahasa Indonesia untuk data berikut.",
    "Jangan berikan saran finansial pasti; sertakan catatan risiko singkat.",
    header,
  ].join("\n\n");

  const models = env.GEMINI_MODEL
    ? [env.GEMINI_MODEL, ...GEMINI_MODELS.filter((m) => m !== env.GEMINI_MODEL)]
    : GEMINI_MODELS;

  let lastStatus = null;
  let lastDetail = "";

  for (const model of models) {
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
        json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ||
        "Tidak ada ringkasan AI.";
      return `${header}\n\n${aiText}`;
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
  return `${header}\n\nGemini gagal merespons (${lastStatus})${suffix}.`;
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
