const LIST_LABELS = {
  1: "Utama",
  2: "Komoditas & Logam",
  3: "Kripto",
  4: "Forex Minor",
  5: "Pasangan Silang",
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
  jurusan: [
    "EUR/USD", "GBP/USD", "USD/JPY", "USD/CHF",
    "AUD/USD", "USD/CAD", "NZD/USD",
  ],
  minor: [
    "EUR/GBP", "EUR/AUD", "EUR/CAD", "EUR/NZD",
    "GBP/AUD", "GBP/CAD", "GBP/NZD", "AUD/CAD",
    "AUD/NZD", "CAD/JPY", "CHF/JPY", "NZD/JPY",
  ],
  silang: [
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

const WINDOW_4M_MS = 4 * 30 * 24 * 60 * 60 * 1000;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

ekspor default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    jika (metode permintaan === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    jika (url.pathname === "/api/analyze" && request.method === "POST") {
      kembalikan handleWebAnalyze(request, env, ctx);
    }

    jika (request.method !== "POST") {
      return new Response("Kori-signal-bot aktif", { status: 200 });
    }

    jika (env.WEBHOOK_SECRET) {
      const secret = request.headers.get("x-telegram-bot-api-secret-token");
      jika (secret !== env.WEBHOOK_SECRET) {
        return new Response("Tidak Diizinkan", { status: 401 });
      }
    }

    mari perbarui;
    coba {
      perbarui = tunggu permintaan.json();
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    jika (update?.callback_query) {
      const cq = update.callback_query;
      const chatId = String(cq.message?.chat?.id || "");
      const messageId = cq.message?.message_id;
      const data = String(cq.data || "");

      jika (env.ALLOWED_CHAT_ID && chatId !== String(env.ALLOWED_CHAT_ID)) {
        menunggu jawabanCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id, "Akses ditolak");
        kembalikan respons baru ("OK", { status: 200 });
      }

      jika (data === "noop") {
        await answerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id);
        kembalikan respons baru ("OK", { status: 200 });
      }

      jika (data.startsWith("grp:")) {
        const [, group = "major", pageStr = "0"] = data.split(":");
        const page = Number(pageStr) || 0;
        await answerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id);
        await editTelegramMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          messageId,
          `Pilih pasangan Forex (${group.toUpperCase()}):`,
          buildForexKeyboard(group, page)
        );
        kembalikan respons baru ("OK", { status: 200 });
      }

      jika (data.startsWith("fx:")) {
        const [, rawSymbol, group = "major", pageStr = "0"] = data.split(":");
        const page = Number(pageStr) || 0;
        const symbol = normalizeSymbol(rawSymbol);
        await answerCallbackQuery(
          env.TELEGRAM_BOT_TOKEN,
          cq.id,
          `Mengecek ${symbol}...`
        );

        const signalText = await evaluateSymbolSignal(symbol, env, ctx);
        tunggu kirim Telegram(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          signalText,
          buildSignalActionKeyboard(symbol, group, page)
        );
        kembalikan respons baru ("OK", { status: 200 });
      }

      await answerCallbackQuery(env.TELEGRAM_BOT_TOKEN, cq.id);
      kembalikan respons baru ("OK", { status: 200 });
    }

    const msg = update?.message;
    jika (!msg?.text) {
      kembalikan respons baru ("OK", { status: 200 });
    }

    const chatId = String(msg.chat.id);
    jika (env.ALLOWED_CHAT_ID && chatId !== String(env.ALLOWED_CHAT_ID)) {
      kembalikan respons baru ("OK", { status: 200 });
    }

    const text = msg.text.trim();

    jika (teks === "/forex" || teks dimulai dengan("/forex")) {
      tunggu kirim Telegram(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        "Pilih pasangan Forex (UTAMA):",
        buildForexKeyboard("major", 0)
      );
      kembalikan respons baru ("OK", { status: 200 });
    }

    if (teks === "/daftar" || text.startsWith("/daftar ")) {
      const lines = Object.entries(LIST_LABELS).map(
        ([k, v]) => `${k}. ${v} (${(LISTS[k] || []).join(", ")})`
      );
      tunggu kirim Telegram(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        `Daftar Kategori:\n${lines.join("\n")}`
      );
      kembalikan respons baru ("OK", { status: 200 });
    }

    jika (teks === "/cek" || teks dimulai dengan("/cek ")) {
      const arg = text.replace(/^\/cek\s*/i, "").trim();
      const parts = arg.split(/\s+/).filter(Boolean);

      misalkan kucing = 1;
      misalkan requestedPasangan = null;

      jika (panjang bagian === 0) {
        kucing = 1;
      } else if (/^[1-7]$/.test(parts[0])) {
        cat = Number(parts[0]);
        requestedPair = parts[1] || null;
      } else {
        requestedPair = parts[0];
      }

      const defaultSymbols = LISTS[cat] || LISTS[1];
      const targetSymbol = normalizeSymbol(requestedPair) || defaultSymbols[0];

      const signalText = await evaluateSymbolSignal(targetSymbol, env, ctx, cat);
      tunggu kirim Telegram(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        signalText,
        buildSignalActionKeyboard(targetSymbol, "major", 0)
      );
      kembalikan respons baru ("OK", { status: 200 });
    }

    tunggu kirim Telegram(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      "Perintah tersedia: /forex, /daftar, atau /cek <1-7> [PAIR]"
    );
    kembalikan respons baru ("OK", { status: 200 });
  },
};

fungsi asinkron handleWebAnalyze(request, env, ctx) {
  let body;
  coba {
    isi = tunggu permintaan.json();
  } catch {
    return Response.json(
      { error: "Payload JSON tidak valid" },
      { status: 400, header: CORS_HEADERS }
    );
  }

  const symbol = normalizeSymbol(body?.symbol || "EUR/USD");
  jika (!symbol) {
    return Response.json(
      { error: "Simbol tidak valid" },
      { status: 400, header: CORS_HEADERS }
    );
  }

  const category = inferCategoryFromSymbol(symbol, Number(body?.category) || null);
  const style = String(body?.style || "Adaptive Limit Order (4M -> 1D, 4H, 1H)");
  const notes = String(body?.notes || "").trim();

  const marketData = await fetch4MonthCascadeOHLC(
    simbol,
    env.TWELVEDATA_API_KEY,
    ctx
  );

  jika (!marketData.hasCandles) {
    return Response.json(
      { kesalahan: marketData.error || "Data OHLC tidak tersedia" },
      { status: 502, header: CORS_HEADERS }
    );
  }

  const draft = await computeAiDraft(
    simbol,
    kategori,
    marketData,
    env.GEMINI_API_KEY,
    env,
    gaya,
    catatan
  );
  const markdown = await buildOhlcTerminalMarkdown(
    draf,
    marketData,
    gaya,
    catatan,
    lingkungan
  );

  return Response.json(
    { simbol, draf, markdown },
    { status: 200, header: CORS_HEADERS }
  );
}

fungsi inferCategoryFromSymbol(symbol, explicitCat = null) {
  jika (explicitCat && LIST_LABELS[explicitCat]) kembalikan explicitCat;
  jika (
    symbol.startsWith("BTC") ||
    symbol.startsWith("ETH") ||
    symbol.startsWith("SOL") ||
    symbol.startsWith("BNB")
  ) {
    kembalikan 3;
  }
  jika (
    symbol.startsWith("XAG") ||
    symbol.startsWith("WTI") ||
    symbol.startsWith("XBR") ||
    symbol.startsWith("XNG")
  ) {
    kembalikan 2;
  }
  jika (["SPX", "NDX", "DJI", "IXIC"].includes(symbol)) kembalikan 6;
  Jika (FOREX_GROUPS.major.includes(symbol)) kembalikan 1;
  jika (FOREX_GROUPS.minor.includes(symbol)) kembalikan 4;
  jika (FOREX_GROUPS.cross.includes(symbol)) kembalikan 5;
  kembalikan 1;
}

fungsi asinkron evaluateSymbolSignal(symbol, env, ctx, explicitCat = null) {
  const cat = inferCategoryFromSymbol(symbol, explicitCat);
  const marketData = await fetch4MonthCascadeOHLC(
    simbol,
    env.TWELVEDATA_API_KEY,
    ctx
  );

  jika (!marketData.hasValidData) {
    kembalikan `📊 ${symbol} (AI 4M OHLC) | Data pasar tidak tersedia (${
      marketData.kesalahan || "cek simbol/kunci API Dua BelasData"
    }). Signal tidak dipublikasikan.`;
  }

  const draft = await computeAiDraft(
    simbol,
    kucing,
    marketData,
    env.GEMINI_API_KEY,
    env,
    "Perintah Batas Adaptif (4M -> 1D, 4H, 1H)",
    ""
  );
  return buildHybridSignalMessage(draft);
}

fungsi buildForexKeyboard(grup = "major", halaman = 0, ukuran halaman = 8) {
  const list = FOREX_GROUPS[group] || FOREX_GROUPS.major;
  const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
  const safePage = Math.min(Math.max(0, halaman), totalPages - 1);
  const irisan = daftar.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const rows = [];
  untuk (misalkan i = 0; i < panjang irisan; i += 2) {
    const baris = [
      { text: slice[i], callback_data: `fx:${slice[i]}:${group}:${safePage}` },
    ];
    jika (irisan[i + 1]) {
      row.push({
        teks: irisan[i + 1],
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

  konstanta nav = [];
  jika (safePage > 0) {
    nav.push({ text: "« Sebelumnya", callback_data: `grp:${group}:${safePage - 1}` });
  }
  nav.push({ text: `${safePage + 1}/${totalPages}`, callback_data: "noop" });
  if (Halaman Aman < totalHalaman - 1) {
    nav.push({ text: "Berikutnya »", callback_data: `grp:${group}:${safePage + 1}` });
  }
  rows.push(nav);

  kembalikan { inline_keyboard: baris };
}

fungsi buildSignalActionKeyboard(simbol, grup = "major", halaman = 0) {
  kembalikan {
    inline_keyboard: [
      [
        { text: `🔄 Segarkan ${symbol}`, callback_data: `fx:${symbol}:${group}:${page}` },
        { text: "📋 Menu Forex", callback_data: `grp:${group}:${page}` },
      ],
    ],
  };
}

fungsi normalizeSymbol(raw) {
  const cleaned = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9/]/g, "");
  jika (!dibersihkan) kembalikan null;
  jika (cleaned.includes("/")) kembalikan cleaned;
  Jika (cleaned.length === 6) kembalikan `${cleaned.slice(0, 3)}/${cleaned.slice(3)}`;
  return cleaned;
}

fungsi decimalsForSymbol(symbol, refPrice) {
  Jika (symbol.includes("JPY") || symbol.includes("IDR")) maka kembalikan 2;
  Jika (symbol.startsWith("XAU") || symbol.startsWith("XAG")) kembalikan 2;
  jika (
    symbol.startsWith("BTC") ||
    symbol.startsWith("ETH") ||
    symbol.startsWith("SOL") ||
    symbol.startsWith("BNB")
  ) {
    kembalikan 2;
  }
  jika (["SPX", "NDX", "DJI", "IXIC"].includes(symbol)) kembalikan 2;
  Jika (tipe refPrice === "number" && refPrice >= 100) kembalikan 2;
  kembalikan 5;
}

fungsi fmt(val, decimals) {
  Jika (val === null || val === undefined || !Number.isFinite(val)) kembalikan "Tidak tersedia";
  return Number(val).toFixed(decimals);
}

fungsi toEpochMs(dt) {
  const normalized = String(dt || "").trim().replace(" ", "T");
  const t = Date.parse(normalized);
  kembalikan Number.isFinite(t) ? t : 0;
}

fungsi sortAsc(candles) {
  kembalikan [...(lilin || [])].urutkan(
    (a, b) => toEpochMs(a.datetime) - toEpochMs(b.datetime)
  );
}

fungsi slice4MonthsAsc(candles) {
  const sorted = sortAsc(candles);
  jika (!sorted.length) kembalikan [];
  const latestMs = toEpochMs(sorted[sorted.length - 1].datetime) || Date.now();
  konstanta cutoff = latestMs - WINDOW_4M_MS;
  const inWindow = sorted.filter((c) => toEpochMs(c.datetime) >= cutoff);
  kembalikan inWindow.length ? inWindow : sorted;
}

fungsi groupMonthsAsc(candles1D, maxMonths = 4) {
  const win = slice4MonthsAsc(candles1D);
  const buckets = new Map();
  untuk (konstanta c dari kemenangan) {
    const key = String(c.datetime || "").slice(0, 7);
    jika (!/^\d{4}-\d{2}$/.test(key)) lanjutkan;
    jika (!buckets.has(key)) {
      buckets.set(key, {
        bulan: kunci,
        buka: c.buka,
        tinggi: c.tinggi,
        rendah: c.rendah,
        tutup: c.tutup,
        volume: c.volume || 0,
        bar: 1,
      });
    } else {
      const b = buckets.get(key);
      b.tinggi = Math.maks(b.tinggi, c.tinggi);
      b.low = Math.min(b.low, c.low);
      b.tutup = c.tutup;
      b.volume += c.volume || 0;
      b.bars += 1;
    }
  }
  return Array.from(buckets.values()).slice(-maxMonths);
}

fungsi asinkron fetchTimeSeries(simbol, interval, ukuran output, apiKey, ctx = null) {
  const ttlSeconds =
    interval === "1 hari" ? 3600 : interval === "4 jam" ? 1200 : 300;
  const cacheKeyUrl = `https://cache.kori-bot.local/ts?symbol=${encodeURIComponent(
    simbol
  )}&interval=${encodeURIComponent(interval)}&outputsize=${outputsize}`;
  const cache = typeof caches !== "undefined" ? caches.default : null;

  jika (cache) {
    coba {
      const cached = await cache.match(new Request(cacheKeyUrl));
      jika (di-cache) {
        const parsed = await cached.json();
        jika (parsed?.ok && Array.isArray(parsed.candles)) {
          return parsed;
        }
      }
    } catch {
      // kesalahan abaikan baca cache
    }
  }

  const url =
    `https://api.twelvedata.com/time_series` +
    `?symbol=${encodeURIComponent(symbol)}` +
    `&interval=${encodeURIComponent(interval)}` +
    `&outputsize=${outputsize}` +
    `&apikey=${encodeURIComponent(apiKey)}`;

  coba {
    const res = await fetch(url);
    jika (!res.ok) {
      kembalikan { ok: false, error: `HTTP ${res.status}`, candles: [] };
    }

    const data = await res.json();
    jika (
      data?.status === "error" ||
      !Array.isArray(data?.values) ||
      data.values.length === 0
    ) {
      kembalikan {
        ok: false,
        error: data?.message || "Data time_series kosong",
        lilin: [],
      };
    }

    const candles = sortAsc(
      data.values
        .slice(0, outputsize)
        .map((v) => ({
          datetime: v.datetime,
          open: Number(v.open),
          tinggi: Angka (sangat tinggi),
          rendah: Angka (sangat rendah),
          tutup: Number(v.close),
          volume: v.volume !== tidak terdefinisi ? Angka(v.volume) : null,
        }))
        .filter(
          (c) =>
            Number.isFinite(c.open) &&
            Number.isFinite(c.high) &&
            Number.isFinite(c.low) &&
            Number.isFinite(c.close)
        )
    );

    const result = {
      ok: candles.length > 0,
      error: candles.length ? null : "OHLC tidak valid",
      lilin,
    };

    jika (cache && hasil.ok) {
      const cacheRes = new Response(JSON.stringify(result), {
        header: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${ttlSeconds}`,
        },
      });
      const putPromise = cache.put(new Request(cacheKeyUrl), cacheRes);
      jika (ctx?.waitUntil) ctx.waitUntil(putPromise);
      else await putPromise;
    }

    kembalikan hasil;
  } tangkap (kesalahan) {
    kembalikan { ok: false, error: err?.message || "Kesalahan jaringan", candles: [] };
  }
}

fungsi asinkron fetch4MonthCascadeOHLC(simbol, apiKey, ctx = null) {
  jika (!apiKey) {
    kembalikan {
      simbol,
      hasValidData: false,
      hasCandles: false,
      error: "TWELVEDATA_API_KEY belum terisi",
      d1: { ok: false, candles: [] },
      h4: { ok: false, candles: [] },
      h1: { oke: salah, lilin: [] },
      MonthlySummary: [],
      referencePrice: null,
    };
  }

  const [d1Raw, h4Raw, h1Raw] = await Promise.all([
    fetchTimeSeries(symbol, "1day", 140, apiKey, ctx),
    fetchTimeSeries(symbol, "4h", 320, apiKey, ctx),
    fetchTimeSeries(symbol, "1h", 480, apiKey, ctx),
  ]);

  const d1 = slice4MonthsAsc(d1Raw.candles || []);
  const h4 = slice4MonthsAsc(h4Raw.candles || []);
  const h1 = slice4MonthsAsc(h1Raw.candles || []);
  const monthlySummary = groupMonthsAsc(d1, 4);

  biarkan fallbackQuote = null;
  biarkan quoteOk = false;
  jika (!d1.length && !h4.length && !h1.length) {
    coba {
      const qRes = await fetch(
        `https://api.twelvedata.com/quote?symbol=${encodeURIComponent(
          simbol
        )}&apikey=${encodeURIComponent(apiKey)}`
      );
      jika (qRes.ok) {
        const q = await qRes.json();
        const price = Number(q?.close ?? q?.price);
        jika (Number.isFinite(price) && !q?.code) {
          quoteOk = true;
          fallbackQuote = { harga };
        }
      }
    } catch {
      // kutipan cadangan kesalahan baikan
    }
  }

  const referencePrice =
    h1[h1.length - 1]?.tutup ??
    h4[h4.length - 1]?.tutup ??
    d1[d1.length - 1]?.tutup ??
    fallbackQuote?.price ??
    null;

  const hasCandles = d1.length > 0 || h4.length > 0 || h1.length > 0;

  kembalikan {
    simbol,
    hasValidData: hasCandles || quoteOk,
    hasCandles,
    usedFallbackQuote: !hasCandles && quoteOk,
    error:
      hasCandles || quoteOk
        ? null
        : [d1Raw.error, h4Raw.error, h1Raw.error].filter(Boolean).join(" | "),
    d1: { ...d1Raw, lilin: d1 },
    h4: { ...h4Raw, candles: h4 },
    h1: { ...h1Raw, candles: h1 },
    Ringkasan Bulanan,
    Harga referensi,
  };
}

fungsi calcATR(candles, period = 14) {
  Jika (!Array.isArray(candles) || candles.length < 2) kembalikan null;
  const trs = [];
  untuk (misalkan i = 1; i < candles.length; i++) {
    konstanta saat ini = lilin[i];
    const prevClose = candles[i - 1].close;
    konstanta tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prevClose),
      Math.abs(curr.low - prevClose)
    );
    trs.push(tr);
  }
  const slice = trs.slice(-periode);
  kembalikan slice.reduce((a, b) => a + b, 0) / slice.length;
}

fungsi computeVolatilityRegime(candles, fallbackPrice) {
  const atrRecent = calcATR(candles, 7);
  const atrBaseline = calcATR(candles, 21);
  const atr = atrRecent ?? atrBaseline ?? fallbackPrice * 0.005;

  jika (!atrRecent || !atrBaseline || atrBaseline <= 0) {
    kembalikan { rezim: "NORMAL", rasio: 1.0, atr };
  }

  const ratio = atrRecent / atrBaseline;
  jika (rasio < 0,85) kembalikan { rezim: "RENDAH", rasio, atr };
  jika (rasio > 1,35) kembalikan { rezim: "TINGGI", rasio, atr };
  kembalikan { rezim: "NORMAL", rasio, atr };
}

fungsi getAssetProfile(kategori) {
  jika (kategori === 3) {
    kembalikan { distMult: 1.18, entryOffset: 0.22, slOffset: 0.12 };
  }
  jika (kategori === 2 || kategori === 6) {
    kembalikan { distMult: 1.1, entryOffset: 0.18, slOffset: 0.06 };
  }
  kembalikan { distMult: 1.0, entryOffset: 0.15, slOffset: 0.0 };
}

fungsi getAdaptiveParams(kategori, rezim, rasio) {
  const asset = getAssetProfile(category);
  const base =
    rezim === "RENDAH"
      ? { batasMult: 1.9, slBuf: 0.45, tp1Mult: 1.4, tp2Mult: 2.3 }
      : rezim === "TINGGI"
        ? { batasMult: 3.3, slBuf: 0.75, tp1Mult: 1.85, tp2Mult: 3.1 }
        : { limitMult: 2.6, slBuf: 0.55, tp1Mult: 1.6, tp2Mult: 2.65 };

  const rasioClamp = Math.min(1.4, Math.max(0.75, rasio || 1));
  const slBuf = Number(
    ((base.slBuf + asset.slOffset) * Math.sqrt(ratioClamp)).toFixed(2)
  );
  const tp1Mult = Number((base.tp1Mult * (0.9 + ratioClamp * 0.1)).toFixed(2));
  const tp2Mult = Number(
    Math.max(tp1Mult + 0.75, base.tp2Mult * (0.9 + ratioClamp * 0.1)).toFixed(2)
  );

  kembalikan {
    maxLimitMult: Number((base.limitMult * asset.distMult).toFixed(2)),
    entryBuf: Number((slBuf * 0.25 + asset.entryOffset).toFixed(2)),
    slBuf,
    tp1Mult,
    tp2Mult,
  };
}

fungsi extractSwings(candles) {
  konstanta tinggi = [];
  konstanta rendah = [];
  untuk (misalkan i = 1; i < candles.length - 1; i++) {
    jika (
      lilin[i].tinggi >= lilin[i - 1].tinggi &&
      lilin[i].tinggi >= lilin[i + 1].tinggi
    ) {
      highs.push(candles[i].high);
    }
    jika (
      lilin[i].rendah <= lilin[i - 1].rendah &&
      lilin[i].rendah <= lilin[i + 1].rendah
    ) {
      lows.push(candles[i].low);
    }
  }
  const allHighs = candles.map((c) => c.high);
  const allLows = candles.map((c) => c.low);
  kembalikan {
    lastSwingHigh: highs.length ? highs[highs.length - 1] : Math.max(...allHighs),
    lastSwingLow: lows.length ? lows[lows.length - 1] : Math.min(...allLows),
    rangeHigh: Math.max(...allHighs),
    rangeLow: Math.min(...allLows),
  };
}

fungsi analyzeAdaptiveCandleStructure(candles, atr, regime = "NORMAL") {
  jika (!Array.isArray(candles) || candles.length < 4) {
    kembalikan {
      rezim,
      structureState: "TIDAK CUKUP",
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
    rezim === "TINGGI" ? 0,45 : rezim === "RENDAH" ? 0,55 : 0,5;
  const spikeThreshold =
    rezim === "TINGGI" ? 2,4 : rezim === "RENDAH" ? 1,8 : 2,1;

  const enriched = candles.map((c) => {
    konstanta rentang = Math.max(c.tinggi - c.rendah, 1e-9);
    const body = Math.abs(c.close - c.open);
    const upperWick = c.high - Math.max(c.open, c.close);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    kembalikan {
      ...c,
      rentang,
      bodyRatio: body / range,
      upperWickRatio: upperWick / range,
      lowerWickRatio: lowerWick / range,
      rangeAtr: rentang / safeAtr,
      isBull: c.tutup > c.buka,
      isBear: c.close < c.open,
      isSpike: rentang / safeAtr >= spikeThreshold,
    };
  });

  konstanta terbaru = diperkaya.irisan(-12);
  const spikeCount = recent.filter((c) => c.isSpike).length;
  const wickNoiseRatio = Number((spikeCount / recent.length).toFixed(2));

  const pivotLows = [];
  const pivotHighs = [];
  untuk (misalkan i = 1; i < enriched.length - 1; i++) {
    konstanta prev = diperkaya[i - 1];
    konstanta saat ini = diperkaya[i];
    konstanta berikutnya = diperkaya[i + 1];

    jika (curr.low <= prev.low && curr.low <= next.low) {
      const anchor =
        rezim === "TINGGI" && curr.isSpike
          ? Math.min(curr.open, curr.close)
          : curr.low;
      pivotLows.push({ price: anchor, lowerWickRatio: curr.lowerWickRatio, idx: i });
    }
    jika (nilai tertinggi saat ini >= nilai tertinggi sebelumnya && nilai tertinggi saat ini >= nilai tertinggi berikutnya) {
      const anchor =
        rezim === "TINGGI" && curr.isSpike
          ? Math.max(curr.open, curr.close)
          : curr.high;
      pivotHighs.push({ price: anchor, upperWickRatio: curr.upperWickRatio, idx: i });
    }
  }

  const clusterTolerance =
    safeAtr * (regime === "HIGH" ? 0.65 : regime === "LOW" ? 0.35 : 0.45);

  const scoreCluster = (pivot, isSupport) => {
    Jika (!pivots.length) kembalikan { harga: null, skor: 0 };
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
    kembalikan { harga: harga rata-rata, skor };
  };

  const sup = scoreCluster(pivotLows, true);
  const res = scoreCluster(pivotHighs, false);

  const last = enriched[enriched.length - 1];
  const prev = enriched[enriched.length - 2];
  const isEngulfingBull =
    last.isBull && prev.isBear && last.close > prev.open && last.open < prev.close;
  const isEngulfingBear =
    terakhir adalah Bear && sebelumnya adalah Bull && terakhir ditutup < sebelumnya dibuka && terakhir dibuka > sebelumnya ditutup;

  let lastImpulse = "RANGE";
  jika (isEngulfingBull || (last.isBull && last.bodyRatio >= minBodyRatio)) {
    lastImpulse = "BULL_IMPULSE";
  } jika tidak (
    isEngulfingBear ||
    (last.isBear && last.bodyRatio >= minBodyRatio)
  ) {
    lastImpulse = "BEAR_IMPULSE";
  }

  biarkan structureState = "SEIMBANG";
  jika (sup.score >= res.score + 0.8) structureState = "SUPPORT_HEAVY";
  jika (res.score >= sup.score + 0.8) structureState = "RESISTANCE_HEAVY";

  kembalikan {
    rezim,
    structureState,
    supportScore: sup.score,
    resistanceScore: res.score,
    anchoredSupport: sup.price,
    anchoredResistance: res.price,
    lastImpulse,
    wickNoiseRatio,
  };
}

fungsi computeDeterministicDraft(simbol, kategori, marketData) {
  const label = LIST_LABELS[category] || "Utama";
  const d1Candles = marketData.d1?.candles || [];
  const h4Candles = marketData.h4?.candles || [];
  const h1Candles = marketData.h1?.candles || [];

  konstanta harga = marketData.referencePrice;
  konstanta desimal = desimalUntukSimbol(simbol, harga);

  const vol = computeVolatilityRegime(h1Candles.length ? h1Candles : d1Candles, price);
  const adaptive = getAdaptiveParams(category, vol.regime, vol.ratio);
  konstanta atr1h = vol.atr;

  const struct1H = analyzeAdaptiveCandleStructure(h1Candles, atr1h, vol.regime);
  const struct4H = analyzeAdaptiveCandleStructure(h4Candles, atr1h * 1.8, vol.regime);
  const struct1D = analyzeAdaptiveCandleStructure(d1Candles, atr1h * 4.5, vol.regime);

  const swingsSource = h4Candles.length >= 3 ? h4Candles : d1Candles;
  const swings = swingsSource.length >= 3 ? extractSwings(swingsSource) : null;

  const supportZone =
    struct1H.anchoredSupport ?? swings?.lastSwingLow ?? price;
  const resistanceZone =
    struct1H.anchoredResistance ?? swings?.lastSwingHigh ?? price;

  kembalikan {
    simbol,
    kategori,
    categoryLabel: label,
    desimal,
    volRegime: vol.regime,
    volRatio: Number(vol.ratio.toFixed(2)),
    adaptiveParams: adaptif,
    struct1H,
    struct4H,
    struct1D,
    harga,
    supportZone,
    resistanceZone,
    atr1h,
    sinyal: "TUNGGU",
    orderType: "NONE",
    entri: null,
    sl: null,
    tp1: null,
    tp2: null,
    rr: null,
    ruleReason: "Menunggu konfirmasi AI dari struktur 4M -> 1D -> 4H -> 1H.",
    sumber: "RULE",
    usedFallbackQuote: Boolean(marketData.usedFallbackQuote),
  };
}

fungsi validateAiDraftNoRR(draft, decimals) {
  jika (!draft || typeof draft !== "object") kembalikan null;

  const signal = String(draft.signal || "WAIT").toUpperCase();
  konstanta pembulatan = (n) =>
    tipe n === "angka" && Angka.adalahTerbatas(n)
      ? Number(n.toFixed(decimals))
      : null;

  jika (sinyal === "TUNGGU") {
    kembalikan {
      sinyal: "TUNGGU",
      orderType: "NONE",
      entri: null,
      sl: null,
      tp1: null,
      tp2: null,
      alasan: String(
        draft.alasan || "Strukturnya belum jelas, tunggu retest."
      ).slice(0, 240),
    };
  }

  const entry = round(Number(draft.entry));
  const sl = round(Number(draft.sl));
  const tp1 = round(Number(draft.tp1));
  const tp2 = round(Number(draft.tp2));

  jika ([entri, sl, tp1, tp2].some((v) => v === null)) kembalikan null;

  jika (sinyal === "BATAS BELI") {
    jika (!(sl < entry && entry < tp1 && tp1 < tp2)) kembalikan null;
    kembalikan {
      sinyal: "BATAS BELI",
      orderType: "LIMIT",
      entri,
      sl,
      tp1,
      tp2,
      alasan: String(
        draft.alasan || "BELI LIMIT dari pembacaan OHLC AI."
      ).slice(0, 240),
    };
  }

  jika (sinyal === "BATAS JUAL") {
    Jika (!(tp2 < tp1 && tp1 < entry && entry < sl)) kembalikan null;
    kembalikan {
      sinyal: "BATAS JUAL",
      orderType: "LIMIT",
      entri,
      sl,
      tp1,
      tp2,
      alasan: String(
        draft.alasan || "SELL LIMIT dari pembacaan OHLC AI."
      ).slice(0, 240),
    };
  }

  kembalikan null;
}

fungsi asinkron computeAiDraft(
  simbol,
  kategori,
  marketData,
  apiKey,
  env = {},
  style =",
  catatan ="
) {
  const label = LIST_LABELS[category] || "Utama";
  konstanta harga = marketData.referencePrice;
  konstanta desimal = desimalUntukSimbol(simbol, harga);
  const baseDraft = computeDeterministicDraft(symbol, category, marketData);

  jika (!apiKey || !marketData.hasCandles) {
    kembalikan { ...baseDraft, sumber: "ATURAN" };
  }

  const formatOhlcLine = (c) =>
    `${c.datetime} O:${fmt(c.open, decimals)} H:${fmt(c.high, decimals)} L:${fmt(
      c.low,
      desimal
    )} C:${fmt(c.close, decimals)}`;

  const monthBlock = (marketData.monthlySummary || [])
    .peta(
      (m) =>
        `${m.month} (${m.bars}d) O:${fmt(m.open, decimals)} H:${fmt(
          m.tinggi,
          desimal
        )} L:${fmt(m.low, decimals)} C:${fmt(m.close, decimals)}`
    )
    .join("\n");

  const d1Block = (marketData.d1?.candles || [])
    .slice(-12)
    .map(formatOhlcLine)
    .join("\n");

  const h4Block = (marketData.h4?.candles || [])
    .slice(-12)
    .map(formatOhlcLine)
    .join("\n");

  const h1Block = (marketData.h1?.candles || [])
    .slice(-16)
    .map(formatOhlcLine)
    .join("\n");

  konstanta prompt = [
    "Tentukan rencana limit order dari data OHLC jendela 4 bulan berikut (SEMUA urutan dari terlama ke terbaru). JANGAN hitung atau gunakan R:R.",
    "Kembalikan HANYA JSON valid dengan format:",
    '{"signal":"BATAS BELI|BATAS JUAL|TUNGGU","entry":number|null,"sl":number|null,"tp1":number|null,"tp2":number|null,"reason":"string"}',
    "Aturan urutan: BUY LIMIT -> sl < entry < tp1 < tp2; SELL LIMIT -> tp2 < tp1 < entry < sl; WAIT -> semua level null.",
    `Simbol: ${simbol} | Harga terakhir: ${fmt(harga, desimal)} | ATR 1 jam: ${fmt(
      baseDraft.atr1h,
      desimal
    )} | Vol: ${baseDraft.volRegime}`,
    gaya ? `Gaya: ${style}` : "",
    catatan? `Catatan: ${catatan}` : "",
    "1. Ringkasan Bulanan (dari 1D, terlama -> terbaru):",
    monthBlock || "(tidak ada)",
    "2. Lilin 1D (terlama -> terbaru):",
    d1Block || "(tidak ada)",
    "3. Lilin 4H (terlama -> terbaru):",
    h4Block || "(tidak ada)",
    "4. Lilin 1H (terlama -> terbaru):",
    h1Block || "(tidak ada)",
  ]
    .filter(Boolean)
    .join("\n");

  konstanta model = env.GEMINI_MODEL
    ? [env.GEMINI_MODEL, ...GEMINI_MODELS.filter((m) => m !== env.GEMINI_MODEL)]
    : MODEL_GEMINI;

  untuk (konstanta model dari model) {
    coba {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          model
        )}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          metode: "POST",
          header: { "Content-Type": "application/json" },
          body: JSON.stringify({
            isi: [{ bagian: [{ teks: perintah }] }],
            generationConfig: {
              suhu: 0,2,
              responseMimeType: "application/json",
            },
          }),
        }
      );
      jika (!res.ok) lanjutkan;

      const json = await res.json();
      const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const parsed = JSON.parse(raw);
      const checked = validateAiDraftNoRR(parsed, decimals);

      jika (dicentang) {
        kembalikan {
          ...baseDraft,
          simbol,
          kategori,
          categoryLabel: label,
          sinyal: diperiksa.sinyal,
          orderType: checked.orderType,
          entri: diperiksa.entri,
          sl: checked.sl,
          tp1: diperiksa.tp1,
          tp2: diperiksa.tp2,
          rr: null,
          ruleReason: checked.reason,
          sumber: `AI (${model})`,
        };
      }
    } catch {
      // lanjut ke model berikutnya atau fallback
    }
  }

  kembalikan {
    ...baseDraft,
    rr: null,
    ruleReason: "AI gagal menghasilkan draft valid; status WAIT.",
    sumber: "AI_FALLBACK",
  };
}

fungsi formatDeterministicBody(draft) {
  konstanta d = draf.desimal;
  const orderLabel = draft.orderType === "LIMIT" ? "LIMIT" : "WAIT";
  konstanta s1 = draf.struktur1H;
  konstanta s4 = draf.struktur4H;
  const sD = draft.struct1D;
  const lines = [
    "1. Bias / Struktur Pasar (4M -> 1D -> 4H -> 1H):",
    ` • 1D: ${sD.structureState} | 4H: ${s4.structureState} | 1H: ${s1.structureState} (${s1.lastImpulse}) | WickNoise: ${s1.wickNoiseRatio}`,
    ` • Volatilitas: ${draft.volRegime} (${draft.volRatio}x) | S: ${fmt(
      draft.supportZone,
      d
    )} | R: ${fmt(draft.resistanceZone, d)} | ATR 1H: ${fmt(draft.atr1h, d)}`,
    "2. Sinyal:",
    ` • ${draft.signal} | Jenis Pesanan: ${orderLabel}`,
    "3. Titik Masuk, SL, dan TP:",
  ];

  jika (draft.signal === "TUNGGU") {
    line.push(" • Entri: Tunggu tes ulang zona S/R");
    lines.push(" • Stop Loss (SL): -");
    lines.push(" • TP1: -");
    lines.push(" • TP2: -");
  } else {
    lines.push(` • Entri (${draft.signal}): ${fmt(draft.entry, d)}`);
    lines.push(` • Stop Loss (SL): ${fmt(draft.sl, d)}`);
    lines.push(` • TP1: ${fmt(draft.tp1, d)}`);
    lines.push(` • TP2: ${fmt(draft.tp2, d)}`);
  }

  lines.push("4. Alasan Singkat:");
  lines.push(` • ${draft.ruleReason}`);

  jika (draft.usedFallbackQuote) {
    line.push(" • Catatan: Sebagian besar data menggunakan quote fallback.");
  }

  return lines.join("\n");
}

fungsi buildHybridSignalMessage(draft) {
  const body = formatDeterministicBody(draft);
  const src = draft.source || "ATURAN";
  kembalikan `📊 ${draft.symbol} | ${draft.volRegime} | Sumber: ${src}\n\n${body}`;
}

fungsi buildFallbackOhlcMarkdown(draf, gaya, catatan) {
  konstanta d = draf.desimal;
  const isWait = draft.signal === "TUNGGU";
  kembali [
    "## 1. Identifikasi OHLC & Mode",
    `- **Pasangan:** ${draft.symbol} (${draft.categoryLabel})`,
    `- **Mode / Gaya:** ${style}`,
    `- **Sumber:** ${draft.source || "RULE"}`,
    `- **Harga Terakhir:** ${fmt(draft.price, d)} | **Volatilitas Rejim:** ${draft.volRegime} (${draft.volRatio}x)`,
    catatan ? `- **Catatan Trader:** ${notes}` : null,
    "",
    "## 2. Struktur Lilin & Zona Kunci",
    `- **1D / 4H / 1H:** ${draft.struct1D.structureState} / ${draft.struct4H.structureState} / ${draft.struct1H.structureState} (${draft.struct1H.lastImpulse})`,
    `- **Support / Resistance:** ${fmt(draft.supportZone, d)} / ${fmt(draft.resistanceZone, d)} | **ATR 1H:** ${fmt(draft.atr1h, d)}`,
    "",
    "## 3. Rencana Limit Order",
    `- **Sinyal:** ${draft.signal} (${draft.orderType})`,
    `- **Entri:** ${isWait ? " Tunggu retest zona S/R" : fmt(draft.entry, d)}`,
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

fungsi validateOhlcMarkdown(teks, draf) {
  jika (!teks) kembalikan false;
  const upper = text.toUpperCase();

  jika (draft.signal === "BELI LIMIT") {
    Jika (!upper.includes("BATAS BELI") || upper.includes("BATAS JUAL")) kembalikan false;
  } else if (draft.signal === "SELL LIMIT") {
    Jika (!upper.includes("SELL LIMIT") || upper.includes("BUY LIMIT")) kembalikan false;
  } else if (!upper.includes("WAIT")) {
    kembalikan false;
  }

  jika (draft.signal !== "TUNGGU") {
    konstanta d = draf.desimal;
    untuk (nilai konstan dari [draft.entry, draft.sl, draft.tp1, draft.tp2]) {
      Jika (!text.includes(fmt(val, d))), kembalikan false;
    }
  }
  kembalikan true;
}

fungsi asinkron buildOhlcTerminalMarkdown(draft, marketData, style, notes, env) {
  const fallbackMd = buildFallbackOhlcMarkdown(draft, style, notes);
  jika (!env.GEMINI_API_KEY) mengembalikan fallbackMd;

  konstanta d = draf.desimal;
  const h1Tail = (marketData.h1?.candles || [])
    .slice(-8)
    .peta(
      (c) =>
        `${c.datetime} O:${fmt(c.open, d)} H:${fmt(c.high, d)} L:${fmt(
          c.low,
          d
        )} C:${fmt(c.close, d)}`
    )
    .join("\n");

  konstanta prompt = [
    "Susun laporan analisa teknikal OHLC dalam Bahasa Indonesia menggunakan Markdown rapi (tanpa mengarang angka baru dan TANPA menyebut R:R)",
    "Wajib pertahankan Sinyal, Entry, SL, TP1, dan TP2 sesuai DRAFT TERKUNCI.",
    "",
    `DRAFT TERKUNCI: Symbol=${draft.symbol} | Signal=${draft.signal} | OrderType=${draft.orderType} | Entry=${draft.entry ?? "-"} | SL=${draft.sl ?? "-"} | TP1=${draft.tp1 ?? "-"} | TP2=${draft.tp2 ?? "-"} | Regime=${draft.volRegime} (${draft.volRatio}x) | S=${fmt(draft.supportZone, d)} | R=${fmt(draft.resistanceZone, d)} | ATR=${fmt(draft.atr1h, d)}`,
    `Gaya: ${style}`,
    catatan? `Catatan: ${catatan}` : "",
    "8 Lilin 1H Terakhir (terlama -> terbaru):",
    h1Tail,
    "",
    "Gunakan judul: ## 1. Identifikasi OHLC & Mode, ## 2. Struktur Candle & Zona Kunci, ## 3. Rencana Limit Order, ## 4. Alasan & Risiko.",
  ]
    .filter(Boolean)
    .join("\n");

  konstanta model = env.GEMINI_MODEL
    ? [env.GEMINI_MODEL, ...GEMINI_MODELS.filter((m) => m !== env.GEMINI_MODEL)]
    : MODEL_GEMINI;

  untuk (konstanta model dari model) {
    coba {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          model
        )}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
        {
          metode: "POST",
          header: { "Content-Type": "application/json" },
          body: JSON.stringify({
            isi: [{ bagian: [{ teks: perintah }] }],
            generationConfig: { temperature: 0.15 },
          }),
        }
      );
      jika (!res.ok) lanjutkan;
      const json = await res.json();
      const text = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
      jika (validateOhlcMarkdown(teks, draf)) kembalikan teks;
    } catch {
      // lanjut fallback
    }
  }

  return fallbackMd;
}

fungsi asinkron kirimTelegram(token, chatId, teks, replyMarkup = null) {
  jika (!token) kembalikan;
  const payload = { chat_id: chatId, text: String(text).slice(0, 4000) };
  jika (replyMarkup) payload.reply_markup = replyMarkup;

  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    metode: "POST",
    header: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

fungsi asinkron editTelegramMessage(token, chatId, messageId, text, replyMarkup = null) {
  Jika (!token || !chatId || !messageId) maka kembalikan;
  const payload = {
    chat_id: chatId,
    message_id: messageId,
    teks: String(teks).irisan(0, 4000),
  };
  jika (replyMarkup) payload.reply_markup = replyMarkup;

  await fetch(`https://api.telegram.org/bot${token}/editMessageText`, {
    metode: "POST",
    header: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

fungsi asinkron answerCallbackQuery(token, callbackQueryId, teks = "") {
  jika (!token || !callbackQueryId) kembalikan;
  await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
    metode: "POST",
    header: { "Content-Type": "application/json" },
    isi: JSON.stringify({ callback_query_id: callbackQueryId, teks }),
  });
}
