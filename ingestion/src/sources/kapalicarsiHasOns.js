import { config } from '../config.js';
import { log, logThrottled } from '../logger.js';

export const SOURCE_NAME = 'kapalicarsi-live';

const TRUNCGIL_V4_URL = 'https://finans.truncgil.com/v4/today.json';
const TRUNCGIL_V3_URL = 'https://finans.truncgil.com/v3/today.json';
const SWISSQUOTE_XAU_URL = 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD';
const BINANCE_USDTRY_URL = 'https://api.binance.com/api/v3/ticker/bookTicker?symbol=USDTTRY';
const TROY_OUNCE_GRAMS = 31.1034768;

/**
 * Ham alış/satış fiyatı üzerine kalıcı referans kalibrasyon yüzdesini (ör. Harem Altın makas uyumu)
 * güvenli şekilde uygular; negatif/sıfır sonuç veya bid > ask ters makas üretmez.
 */
export function applyCalibrationMarkup(bid, ask, bidPct = 0, askPct = 0) {
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) {
        return { bid, ask };
    }
    const safeBidPct = Number.isFinite(bidPct) ? Math.min(10, Math.max(-5, bidPct)) : 0;
    const safeAskPct = Number.isFinite(askPct) ? Math.min(10, Math.max(-5, askPct)) : 0;
    let nextBid = Number((bid * (1 + safeBidPct / 100)).toFixed(2));
    let nextAsk = Number((ask * (1 + safeAskPct / 100)).toFixed(2));
    if (!Number.isFinite(nextBid) || nextBid <= 0) nextBid = Number(bid.toFixed(2));
    if (!Number.isFinite(nextAsk) || nextAsk <= 0) nextAsk = Number(ask.toFixed(2));
    if (nextBid > nextAsk) {
        nextBid = nextAsk;
    }
    return { bid: nextBid, ask: nextAsk };
}

export function parseTrNumber(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    if (typeof raw !== 'string') return null;
    let s = raw.trim().replace(/[$₺€£%\s]/g, '');
    if (!s) return null;

    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    if (lastDot !== -1 && lastComma !== -1) {
        if (lastComma > lastDot) {
            s = s.replace(/\./g, '').replace(',', '.');
        } else {
            s = s.replace(/,/g, '');
        }
    } else if (lastComma !== -1) {
        s = s.replace(',', '.');
    } else if (lastDot !== -1 && /^\d{1,3}(\.\d{3})+$/.test(s)) {
        // Virgül olmadan binlik nokta ile gelen tam sayılar (ör. "6.025" -> 6025, "109.980" -> 109980)
        s = s.replace(/\./g, '');
    }

    const n = Number(s);
    return Number.isFinite(n) ? n : null;
}

/**
 * Truncgil v3 today.json uç noktası her 15 dakikada bir (:00/:15/:30/:45) dosya yenilenirken
 * sunucu tarafında atomik olmayan yazım yüzünden ~6917. baytta kesik JSON döndürebilir.
 * Oysa "USD" ~38. baytta, "ons" ~5826. baytta ve "gram-has-altin" ~6010. baytta tam kapanmış olur.
 * Bu 3 katmanlı kurtarıcı, kuyruk kesilmiş olsa bile geçerli nesneleri eksiksiz ayıklar.
 */
export function salvageTruncgilPayload(rawText) {
    if (typeof rawText !== 'string' || rawText.length < 20) return null;

    // Katman 1: Tam geçerli JSON
    try {
        return JSON.parse(rawText);
    } catch {
        // Kesik akış -> Katman 2 ve 3'e geç
    }

    // Katman 2: Son tamamlanmış üst seviye nesne sınırından ("}") kesip kök nesneyi kapat
    const lastObjClose = rawText.lastIndexOf('}');
    if (lastObjClose > 10) {
        const candidate = rawText.slice(0, lastObjClose + 1).replace(/,\s*$/, '') + '}';
        try {
            return JSON.parse(candidate);
        } catch {
            // Katman 3'e geç
        }
    }

    // Katman 3: Yalnızca ihtiyaç duyulan "USD", "ons" ve "gram-has-altin" bloklarını nokta atışı ayıkla
    const extracted = {};
    for (const key of ['USD', 'ons', 'gram-has-altin']) {
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`"${escaped}"\\s*:\\s*(\\{[^{}]*\\})`);
        const match = rawText.match(re);
        if (match && match[1]) {
            try {
                extracted[key] = JSON.parse(match[1]);
            } catch {
                // ignore malformed single block
            }
        }
    }

    return Object.keys(extracted).length > 0 ? extracted : null;
}

const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;

async function fetchTextStreamTolerant(url, timeoutMs = 7000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const chunks = [];
    let totalBytes = 0;
    try {
        const res = await fetch(url, {
            headers: {
                'Accept': 'application/json',
                'Accept-Encoding': 'identity',
                'Cache-Control': 'no-cache',
                'User-Agent': 'KurmatikExchange/1.3 (+https://kurmatik.net)',
            },
            signal: ctrl.signal,
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status} (${url})`);
        }
        if (!res.body || typeof res.body.getReader !== 'function') {
            const text = await res.text();
            if (text.length > MAX_UPSTREAM_BYTES) {
                throw new Error(`Response exceeded ${MAX_UPSTREAM_BYTES} bytes (${url})`);
            }
            return text;
        }
        const reader = res.body.getReader();
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) {
                    totalBytes += value.byteLength;
                    if (totalBytes > MAX_UPSTREAM_BYTES) {
                        ctrl.abort();
                        throw new Error(`Stream exceeded ${MAX_UPSTREAM_BYTES} bytes (${url})`);
                    }
                    chunks.push(Buffer.from(value));
                }
            }
        } catch (streamErr) {
            if (totalBytes > MAX_UPSTREAM_BYTES) throw streamErr;
            // Akış ~6917. baytta kesildiyse o ana kadar gelen baytları kurtar
            if (chunks.length === 0) throw streamErr;
        }
        return Buffer.concat(chunks).toString('utf8');
    } finally {
        clearTimeout(timer);
    }
}

async function fetchJsonWithTimeout(url, timeoutMs = 6000) {
    const raw = await fetchTextStreamTolerant(url, timeoutMs);
    return JSON.parse(raw);
}

/**
 * Harem / Kapalıçarşı fiziki HAS ALTIN + Uluslararası Bankalararası ONS (XAU/USD) Canlı Kaynağı.
 */
export function createKapalicarsiHasOnsSource({ onQuotes, onSuccess, onFailure, shouldPoll }) {
    let fastTimer = null;
    let anchorTimer = null;
    let inFlightFast = false;
    let inFlightAnchor = false;
    let stopped = false;
    let consecutiveAnchorFailures = 0;

    let anchor = {
        hasBid: null,
        hasAsk: null,
        hasChangePct: 0,
        onsBid: null,
        onsAsk: null,
        onsChangePct: 0,
        usdTry: null,
        fastOnsAtAnchor: null,
        fastUsdTryAtAnchor: null,
        premiumFactor: 1.0,
        updatedAtMs: 0,
    };
    let latestFastOnsAsk = null;
    let latestFastOnsAtMs = 0;
    let latestFastUsdTryAsk = null;
    let latestFastUsdTryAtMs = 0;

    const refreshKapalicarsiAnchor = async () => {
        if (inFlightAnchor || stopped) return;
        if (typeof shouldPoll === 'function' && !shouldPoll()) return;
        inFlightAnchor = true;
        try {
            let data = null;
            let anchorFromV4 = false;
            let lastErr = null;

            // 1. Öncelik: Truncgil v4 (68ms, temiz sayısal float JSON, kesilme hatasız; GRA = 1000 milyem saf gram)
            try {
                const v4Json = await fetchJsonWithTimeout(TRUNCGIL_V4_URL, 5500);
                if (v4Json && typeof v4Json === 'object' && v4Json.GRA && v4Json.USD) {
                    data = v4Json;
                    anchorFromV4 = true;
                }
            } catch (v4Err) {
                lastErr = v4Err;
            }

            // 2. Yedek: Truncgil v3 (kesik akış kurtarıcılı)
            if (!data && !stopped) {
                let rawText = null;
                for (let attempt = 0; attempt < 2; attempt++) {
                    try {
                        rawText = await fetchTextStreamTolerant(TRUNCGIL_V3_URL, 7000);
                        break;
                    } catch (err) {
                        lastErr = err;
                        if (attempt === 0 && !stopped) {
                            await new Promise((resolve) => setTimeout(resolve, 1500));
                        }
                    }
                }
                if (stopped) return;
                if (rawText !== null) {
                    data = salvageTruncgilPayload(rawText);
                }
            }

            if (stopped) return;
            if (!data) {
                throw lastErr || new Error('Truncgil JSON gövdesi ayrıştırılamadı');
            }

            consecutiveAnchorFailures = 0;
            const usedNineNineFiveBasis = !anchorFromV4 || (!data?.['GRA'] && Boolean(data?.['HAS']));
            const hasObj = anchorFromV4
                ? (data?.['GRA'] || data?.['HAS'])
                : data?.['gram-has-altin'];
            const onsObj = anchorFromV4 ? data?.['ONS'] : data?.['ons'];
            const usdObj = data?.['USD'];

            let hasBid = parseTrNumber(hasObj?.Buying);
            let hasAsk = parseTrNumber(hasObj?.Selling);
            const hasChg = parseTrNumber(hasObj?.Change) ?? 0;
            // v3 veya v4 HAS yedeğine düşülürse 0.995 milyemli olduğu için 1000 milyem bazına eşitle
            // (kalibrasyon marjı hiçbir yedek yolda eksik kalmasın!)
            if (usedNineNineFiveBasis && hasBid && hasAsk) {
                hasBid = Number((hasBid / 0.995).toFixed(2));
                hasAsk = Number((hasAsk / 0.995).toFixed(2));
            }

            const onsBid = parseTrNumber(onsObj?.Buying);
            const onsAsk = parseTrNumber(onsObj?.Selling);
            const onsChg = parseTrNumber(onsObj?.Change) ?? 0;

            const usdAsk = parseTrNumber(usdObj?.Selling);
            const nowMs = Date.now();

            if (hasBid && hasAsk && hasBid > 0 && hasAsk >= hasBid && (hasAsk - hasBid) / hasBid <= 0.05) {
                anchor.hasBid = hasBid;
                anchor.hasAsk = hasAsk;
                anchor.hasChangePct = Math.abs(hasChg) < 95 ? hasChg : 0;
                // Yalnızca aynı hızlı kaynağın taze (<30 sn) kotasıyla eşleştir; spot USD ile USDT bazını ASLA karıştırma!
                anchor.fastOnsAtAnchor = (latestFastOnsAsk && nowMs - latestFastOnsAtMs < 30_000)
                    ? latestFastOnsAsk
                    : null;
                anchor.fastUsdTryAtAnchor = (latestFastUsdTryAsk && nowMs - latestFastUsdTryAtMs < 30_000)
                    ? latestFastUsdTryAsk
                    : null;
                anchor.updatedAtMs = nowMs;
            }
            if (onsBid && onsAsk && onsBid > 0 && onsAsk >= onsBid && (onsAsk - onsBid) / onsBid <= 0.05) {
                anchor.onsBid = onsBid;
                anchor.onsAsk = onsAsk;
                anchor.onsChangePct = Math.abs(onsChg) < 95 ? onsChg : 0;
            }
            if (usdAsk && usdAsk > 0) {
                anchor.usdTry = usdAsk;
            }

            if (anchor.hasAsk && anchor.onsAsk && anchor.usdTry) {
                const theoreticalGram = (anchor.onsAsk * anchor.usdTry) / TROY_OUNCE_GRAMS;
                if (theoreticalGram > 0) {
                    const factor = anchor.hasAsk / theoreticalGram;
                    if (factor > 0.85 && factor < 1.25) {
                        anchor.premiumFactor = factor;
                    }
                }
            }
        } catch (err) {
            consecutiveAnchorFailures += 1;
            // Swissquote + Binance yedeği aktifken geçici 15 dakikalık Truncgil kopmaları hata logunu şişirmesin;
            // yalnızca ardışık 3 başarısızlıkta (ve en fazla 30 dakikada bir) uyarı yaz!
            if (consecutiveAnchorFailures >= 3) {
                logThrottled(`${SOURCE_NAME}:anchor-warn`, 30 * 60_000, () =>
                    log.warn(`${SOURCE_NAME}: Kapalıçarşı referans yenileme uyarısı (${consecutiveAnchorFailures}x) -> ${err.message}`)
                );
            }
        } finally {
            inFlightAnchor = false;
        }
    };

    const pollFastQuotes = async () => {
        if (inFlightFast || stopped) return;
        if (typeof shouldPoll === 'function' && !shouldPoll()) return;
        inFlightFast = true;
        try {
            const [sqRes, binRes] = await Promise.allSettled([
                fetchJsonWithTimeout(SWISSQUOTE_XAU_URL, 4500),
                fetchJsonWithTimeout(BINANCE_USDTRY_URL, 4500),
            ]);

            const nowMs = Date.now();
            let liveOnsBid = null;
            let liveOnsAsk = null;
            let gotFreshFastOns = false;

            if (sqRes.status === 'fulfilled' && Array.isArray(sqRes.value) && sqRes.value.length > 0) {
                const profiles = sqRes.value[0]?.spreadProfilePrices;
                if (Array.isArray(profiles) && profiles.length > 0) {
                    const elite = profiles.find((p) => p.spreadProfile === 'elite') || profiles[0];
                    const b = Number(elite?.bid);
                    const a = Number(elite?.ask);
                    if (Number.isFinite(b) && Number.isFinite(a) && b > 0 && a >= b) {
                        liveOnsBid = Number(b.toFixed(2));
                        liveOnsAsk = Number(a.toFixed(2));
                        latestFastOnsAsk = liveOnsAsk;
                        latestFastOnsAtMs = nowMs;
                        gotFreshFastOns = true;
                        if (!anchor.fastOnsAtAnchor) {
                            anchor.fastOnsAtAnchor = liveOnsAsk;
                        }
                    }
                }
            }

            if (!liveOnsBid || !liveOnsAsk) {
                liveOnsBid = anchor.onsBid;
                liveOnsAsk = anchor.onsAsk;
            }

            let liveUsdTryBid = anchor.usdTry;
            let liveUsdTryAsk = anchor.usdTry;
            let gotFreshFastFx = false;
            if (binRes.status === 'fulfilled' && binRes.value) {
                const bb = Number(binRes.value.bidPrice);
                const ba = Number(binRes.value.askPrice);
                if (Number.isFinite(bb) && Number.isFinite(ba) && bb > 0 && ba >= bb) {
                    liveUsdTryBid = bb;
                    liveUsdTryAsk = ba;
                    latestFastUsdTryAsk = ba;
                    latestFastUsdTryAtMs = nowMs;
                    gotFreshFastFx = true;
                    if (!anchor.fastUsdTryAtAnchor) {
                        anchor.fastUsdTryAtAnchor = ba;
                    }
                }
            }

            let liveHasBid = null;
            let liveHasAsk = null;
            const anchorFresh = anchor.updatedAtMs > 0 && (nowMs - anchor.updatedAtMs < 5 * 60_000);

            if (anchorFresh && anchor.hasBid && anchor.hasAsk) {
                const onsRatio = (gotFreshFastOns && liveOnsAsk && anchor.fastOnsAtAnchor && anchor.fastOnsAtAnchor > 0)
                    ? (liveOnsAsk / anchor.fastOnsAtAnchor)
                    : 1.0;
                const fxRatio = (gotFreshFastFx && liveUsdTryAsk && anchor.fastUsdTryAtAnchor && anchor.fastUsdTryAtAnchor > 0)
                    ? (liveUsdTryAsk / anchor.fastUsdTryAtAnchor)
                    : 1.0;
                const combinedRatio = onsRatio * fxRatio;
                const safeRatio = (combinedRatio > 0.97 && combinedRatio < 1.03) ? combinedRatio : 1.0;
                liveHasBid = Number((anchor.hasBid * safeRatio).toFixed(2));
                liveHasAsk = Number((anchor.hasAsk * safeRatio).toFixed(2));
            } else if (liveOnsBid && liveOnsAsk && liveUsdTryBid && liveUsdTryAsk) {
                liveHasBid = Number((((liveOnsBid * liveUsdTryBid) / TROY_OUNCE_GRAMS) * anchor.premiumFactor).toFixed(2));
                liveHasAsk = Number((((liveOnsAsk * liveUsdTryAsk) / TROY_OUNCE_GRAMS) * anchor.premiumFactor).toFixed(2));
            }

            if (liveHasBid && liveHasAsk && liveHasBid > liveHasAsk) {
                liveHasBid = liveHasAsk;
            }

            const nowIso = new Date().toISOString();
            const hasIsStale = !(anchorFresh && anchor.hasBid && anchor.hasAsk) && !(gotFreshFastOns && gotFreshFastFx);
            const onsIsStale = !gotFreshFastOns && !anchorFresh;
            const hasSourceTsMs = hasIsStale
                ? (anchor.updatedAtMs || Math.min(latestFastOnsAtMs || nowMs, latestFastUsdTryAtMs || nowMs))
                : nowMs;
            const onsSourceTsMs = gotFreshFastOns
                ? nowMs
                : (anchor.updatedAtMs || latestFastOnsAtMs || nowMs);
            const hasFetchedIso = hasSourceTsMs > 0 ? new Date(hasSourceTsMs).toISOString() : nowIso;
            const onsFetchedIso = onsSourceTsMs > 0 ? new Date(onsSourceTsMs).toISOString() : nowIso;
            const quotes = [];
            const cal = config.calibration || {
                hasBidMarkupPct: 0,
                hasAskMarkupPct: 0,
                onsBidMarkupPct: 0,
                onsAskMarkupPct: 0,
            };

            if (liveHasBid && liveHasAsk && liveHasBid > 0 && liveHasAsk >= liveHasBid) {
                const calibratedHas = applyCalibrationMarkup(
                    liveHasBid,
                    liveHasAsk,
                    cal.hasBidMarkupPct,
                    cal.hasAskMarkupPct
                );
                if (calibratedHas.bid > 0 && calibratedHas.ask >= calibratedHas.bid
                    && (calibratedHas.ask - calibratedHas.bid) / calibratedHas.bid <= 0.05) {
                    const safeHasChg = Number.isFinite(anchor.hasChangePct) && Math.abs(anchor.hasChangePct) < 95 ? anchor.hasChangePct : 0;
                    const hasPrevClose = safeHasChg !== 0
                        ? Number((calibratedHas.ask / (1 + safeHasChg / 100)).toFixed(2))
                        : calibratedHas.ask;
                    quotes.push({
                        symbol: 'HAS',
                        bid: calibratedHas.bid,
                        ask: calibratedHas.ask,
                        prev_close: hasPrevClose,
                        change_pct: Number(safeHasChg.toFixed(4)),
                        category: 'gold',
                        source: SOURCE_NAME,
                        upstream_symbol: 'GRAM_HAS_ALTIN',
                        is_stale: hasIsStale,
                        fetched_at: hasFetchedIso,
                    });
                }
            }

            if (liveOnsBid && liveOnsAsk && liveOnsBid > 0 && liveOnsAsk >= liveOnsBid) {
                const calibratedOns = applyCalibrationMarkup(
                    liveOnsBid,
                    liveOnsAsk,
                    cal.onsBidMarkupPct,
                    cal.onsAskMarkupPct
                );
                if (calibratedOns.bid > 0 && calibratedOns.ask >= calibratedOns.bid
                    && (calibratedOns.ask - calibratedOns.bid) / calibratedOns.bid <= 0.05) {
                    const safeOnsChg = Number.isFinite(anchor.onsChangePct) && Math.abs(anchor.onsChangePct) < 95 ? anchor.onsChangePct : 0;
                    const onsPrevClose = safeOnsChg !== 0
                        ? Number((calibratedOns.ask / (1 + safeOnsChg / 100)).toFixed(2))
                        : calibratedOns.ask;
                    quotes.push({
                        symbol: 'ONS',
                        bid: calibratedOns.bid,
                        ask: calibratedOns.ask,
                        prev_close: onsPrevClose,
                        change_pct: Number(safeOnsChg.toFixed(4)),
                        category: 'metal',
                        source: SOURCE_NAME,
                        upstream_symbol: 'XAUUSD',
                        is_stale: onsIsStale,
                        fetched_at: onsFetchedIso,
                    });
                }
            }

            if (quotes.length === 0) {
                throw new Error('HAS ve ONS kotaları alınamadı');
            }

            if (!stopped) {
                onQuotes(quotes);
                onSuccess();
            }
        } catch (err) {
            if (!stopped) {
                onFailure(err);
            }
        } finally {
            inFlightFast = false;
        }
    };

    const start = async () => {
        stopped = false;
        if (fastTimer) clearInterval(fastTimer);
        if (anchorTimer) clearInterval(anchorTimer);
        await refreshKapalicarsiAnchor();
        if (stopped) return;
        await pollFastQuotes();
        if (stopped) return;
        anchorTimer = setInterval(refreshKapalicarsiAnchor, 15_000);
        fastTimer = setInterval(pollFastQuotes, 3_000);
        const cal = config.calibration || {};
        log.info(
            `${SOURCE_NAME}: Truncgil v4 GRA + Swissquote ONS canlı akışı aktif (3 sn | HAS marj: alış %${cal.hasBidMarkupPct ?? 0}, satış %${cal.hasAskMarkupPct ?? 0})`
        );
    };

    const stop = () => {
        stopped = true;
        if (fastTimer) clearInterval(fastTimer);
        if (anchorTimer) clearInterval(anchorTimer);
        fastTimer = null;
        anchorTimer = null;
    };

    return {
        name: SOURCE_NAME,
        priority: 1,
        start,
        stop,
    };
}
