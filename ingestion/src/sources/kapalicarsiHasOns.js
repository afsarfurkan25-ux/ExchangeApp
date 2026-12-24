import { log } from '../logger.js';

export const SOURCE_NAME = 'kapalicarsi-live';

const TRUNCGIL_V3_URL = 'https://finans.truncgil.com/v3/today.json';
const SWISSQUOTE_XAU_URL = 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD';
const BINANCE_USDTRY_URL = 'https://api.binance.com/api/v3/ticker/bookTicker?symbol=USDTTRY';
const TROY_OUNCE_GRAMS = 31.1034768;

function parseTrNumber(raw) {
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
    }

    const n = Number(s);
    return Number.isFinite(n) ? n : null;
}

async function fetchJsonWithTimeout(url, timeoutMs = 6000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            headers: {
                'Accept': 'application/json',
                'User-Agent': 'KurmatikExchange/1.3 (+https://kurmatik.net)',
            },
            signal: ctrl.signal,
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status} (${url})`);
        }
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Harem / Kapalıçarşı fiziki HAS ALTIN + Uluslararası Bankalararası ONS (XAU/USD) Canlı Kaynağı.
 *
 * Çalışma prensibi:
 *  1. Her 15 saniyede bir Kapalıçarşı fiziki `gram-has-altin` alış/satış/değişim tabanını çeker
 *     (Türkiye fiziki altın makasını / primini birebir korur).
 *  2. Her 3 saniyede bir Swissquote Bankalararası XAU/USD (ONS) + canlı USD/TRY kotasını çekerek
 *     ONS'u saniyelik günceller ve iki Kapalıçarşı anlık görüntüsü arasındaki mikro hareketleri
 *     HAS ALTIN fiyatına anlık yansıtır.
 *  3. YALNIZCA `HAS` ve `ONS` sembollerini üretir; hiçbir marj eklemez (%0 marj).
 */
export function createKapalicarsiHasOnsSource({ onQuotes, onSuccess, onFailure }) {
    let fastTimer = null;
    let anchorTimer = null;
    let inFlightFast = false;
    let inFlightAnchor = false;

    // Kapalıçarşı fiziki referans çıpası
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
    let latestFastUsdTryAsk = null;

    const refreshKapalicarsiAnchor = async () => {
        if (inFlightAnchor) return;
        inFlightAnchor = true;
        try {
            const data = await fetchJsonWithTimeout(TRUNCGIL_V3_URL, 7000);
            const hasObj = data?.['gram-has-altin'];
            const onsObj = data?.['ons'];
            const usdObj = data?.['USD'];

            const hasBid = parseTrNumber(hasObj?.Buying);
            const hasAsk = parseTrNumber(hasObj?.Selling);
            const hasChg = parseTrNumber(hasObj?.Change) ?? 0;

            const onsBid = parseTrNumber(onsObj?.Buying);
            const onsAsk = parseTrNumber(onsObj?.Selling);
            const onsChg = parseTrNumber(onsObj?.Change) ?? 0;

            const usdAsk = parseTrNumber(usdObj?.Selling);

            if (hasBid && hasAsk && hasBid > 0 && hasAsk >= hasBid) {
                anchor.hasBid = hasBid;
                anchor.hasAsk = hasAsk;
                anchor.hasChangePct = hasChg;
                anchor.fastOnsAtAnchor = latestFastOnsAsk || onsAsk || anchor.onsAsk;
                anchor.fastUsdTryAtAnchor = latestFastUsdTryAsk || usdAsk || anchor.usdTry;
                anchor.updatedAtMs = Date.now();
            }
            if (onsBid && onsAsk && onsBid > 0 && onsAsk >= onsBid) {
                anchor.onsBid = onsBid;
                anchor.onsAsk = onsAsk;
                anchor.onsChangePct = onsChg;
                if (!anchor.fastOnsAtAnchor) anchor.fastOnsAtAnchor = onsAsk;
            }
            if (usdAsk && usdAsk > 0) {
                anchor.usdTry = usdAsk;
                if (!anchor.fastUsdTryAtAnchor) anchor.fastUsdTryAtAnchor = usdAsk;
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
            log.warn(`${SOURCE_NAME}: Kapalıçarşı referans yenileme uyarısı -> ${err.message}`);
        } finally {
            inFlightAnchor = false;
        }
    };

    const pollFastQuotes = async () => {
        if (inFlightFast) return;
        inFlightFast = true;
        try {
            const [sqRes, binRes] = await Promise.allSettled([
                fetchJsonWithTimeout(SWISSQUOTE_XAU_URL, 4500),
                fetchJsonWithTimeout(BINANCE_USDTRY_URL, 4500),
            ]);

            let liveOnsBid = null;
            let liveOnsAsk = null;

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
                        // İlk açılışta hızlı kaynak referansını kalibre et
                        if (anchor.fastOnsAtAnchor === anchor.onsAsk) {
                            anchor.fastOnsAtAnchor = liveOnsAsk;
                        }
                    }
                }
            }

            // Swissquote anlık yanıt vermezse Kapalıçarşı ons çıpasını kullan
            if (!liveOnsBid || !liveOnsAsk) {
                liveOnsBid = anchor.onsBid;
                liveOnsAsk = anchor.onsAsk;
            }

            let liveUsdTryBid = anchor.usdTry;
            let liveUsdTryAsk = anchor.usdTry;
            if (binRes.status === 'fulfilled' && binRes.value) {
                const bb = Number(binRes.value.bidPrice);
                const ba = Number(binRes.value.askPrice);
                if (Number.isFinite(bb) && Number.isFinite(ba) && bb > 0 && ba >= bb) {
                    liveUsdTryBid = bb;
                    liveUsdTryAsk = ba;
                    latestFastUsdTryAsk = ba;
                    // İlk açılışta USDT/TRY baz farkının HAS fiyatını kaydırmaması için çıpayı aynı kaynağa kalibre et
                    if (anchor.fastUsdTryAtAnchor === anchor.usdTry) {
                        anchor.fastUsdTryAtAnchor = ba;
                    }
                }
            }

            let liveHasBid = null;
            let liveHasAsk = null;
            const anchorFresh = anchor.updatedAtMs > 0 && (Date.now() - anchor.updatedAtMs < 5 * 60_000);

            if (anchorFresh && anchor.hasBid && anchor.hasAsk) {
                const onsRatio = (liveOnsAsk && anchor.fastOnsAtAnchor && anchor.fastOnsAtAnchor > 0)
                    ? (liveOnsAsk / anchor.fastOnsAtAnchor)
                    : 1.0;
                const fxRatio = (liveUsdTryAsk && anchor.fastUsdTryAtAnchor && anchor.fastUsdTryAtAnchor > 0)
                    ? (liveUsdTryAsk / anchor.fastUsdTryAtAnchor)
                    : 1.0;
                const combinedRatio = onsRatio * fxRatio;
                const safeRatio = (combinedRatio > 0.97 && combinedRatio < 1.03) ? combinedRatio : 1.0;
                liveHasBid = Number((anchor.hasBid * safeRatio).toFixed(2));
                liveHasAsk = Number((anchor.hasAsk * safeRatio).toFixed(2));
            } else if (liveOnsBid && liveOnsAsk && liveUsdTryBid && liveUsdTryAsk) {
                // Çıpa gecikirse uluslararası ONS * USD/TRY * son bilinen Kapalıçarşı çarpanı ile kesintisiz hesapla
                liveHasBid = Number((((liveOnsBid * liveUsdTryBid) / TROY_OUNCE_GRAMS) * anchor.premiumFactor).toFixed(2));
                liveHasAsk = Number((((liveOnsAsk * liveUsdTryAsk) / TROY_OUNCE_GRAMS) * anchor.premiumFactor).toFixed(2));
            }

            if (liveHasBid && liveHasAsk && liveHasBid > liveHasAsk) {
                liveHasBid = liveHasAsk;
            }

            const nowIso = new Date().toISOString();
            const quotes = [];

            if (liveHasBid && liveHasAsk && liveHasBid > 0 && liveHasAsk > 0) {
                const hasPrevClose = anchor.hasChangePct !== 0
                    ? Number((liveHasAsk / (1 + anchor.hasChangePct / 100)).toFixed(2))
                    : liveHasAsk;
                quotes.push({
                    symbol: 'HAS',
                    bid: liveHasBid,
                    ask: liveHasAsk,
                    prev_close: hasPrevClose,
                    change_pct: Number((anchor.hasChangePct ?? 0).toFixed(4)),
                    category: 'gold',
                    source: SOURCE_NAME,
                    upstream_symbol: 'GRAM_HAS_ALTIN',
                    is_stale: false,
                    fetched_at: nowIso,
                });
            }

            if (liveOnsBid && liveOnsAsk && liveOnsBid > 0 && liveOnsAsk > 0) {
                const onsPrevClose = anchor.onsChangePct !== 0
                    ? Number((liveOnsAsk / (1 + anchor.onsChangePct / 100)).toFixed(2))
                    : liveOnsAsk;
                quotes.push({
                    symbol: 'ONS',
                    bid: liveOnsBid,
                    ask: liveOnsAsk,
                    prev_close: onsPrevClose,
                    change_pct: Number((anchor.onsChangePct ?? 0).toFixed(4)),
                    category: 'metal',
                    source: SOURCE_NAME,
                    upstream_symbol: 'XAUUSD',
                    is_stale: false,
                    fetched_at: nowIso,
                });
            }

            if (quotes.length === 0) {
                throw new Error('HAS ve ONS kotaları alınamadı');
            }

            onQuotes(quotes);
            onSuccess();
        } catch (err) {
            onFailure(err);
        } finally {
            inFlightFast = false;
        }
    };

    const start = async () => {
        await refreshKapalicarsiAnchor();
        await pollFastQuotes();
        anchorTimer = setInterval(refreshKapalicarsiAnchor, 15_000);
        fastTimer = setInterval(pollFastQuotes, 3_000);
        log.info(`${SOURCE_NAME}: Kapalıçarşı HAS ALTIN + Bankalararası ONS canlı akışı aktif (3 sn, %0 marj)`);
    };

    const stop = () => {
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
