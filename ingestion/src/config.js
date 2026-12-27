import 'dotenv/config';

const num = (name, fallback) => {
    const v = process.env[name];
    if (v === undefined || v === '') return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} pozitif sonlu bir sayı olmalı, gelen: ${v}`);
    return n;
};

const signedPct = (name, fallback) => {
    const v = process.env[name];
    if (v === undefined || v === '') return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < -5 || n > 10) {
        throw new Error(`${name} -5 ile 10 arasında bir yüzde olmalı, gelen: ${v}`);
    }
    return n;
};

const optionalSupabaseSecret = () => {
    const v = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    if (!v) return '';
    if (v.startsWith('sb_publishable_') || v.startsWith('sb_anon')) {
        return '';
    }
    return v;
};

export const config = {
    supabaseUrl: (process.env.SUPABASE_URL || 'https://sptmzqontngwkdqyhvdg.supabase.co').replace(/\/+$/, ''),
    supabaseKey: optionalSupabaseSecret(),

    // Yalnızca HAS ALTIN ve ONS canlı güncellenir (%0 marj)
    onlySymbols: ['HAS', 'ONS'],

    altinapi: {
        url: (process.env.ALTINAPI_URL || 'https://altinapi.com').replace(/\/+$/, ''),
        key: (process.env.ALTINAPI_KEY || '').trim(),
        useSocket: String(process.env.ALTINAPI_USE_SOCKET ?? 'true').trim().toLowerCase() !== 'false',
        categories: (process.env.ALTINAPI_CATEGORIES || 'MADEN')
            .split(',').map((s) => s.trim()).filter(Boolean),
    },

    staleMs: num('STALE_MS', 60_000),
    maxSpreadPct: num('MAX_SPREAD_PCT', 5),
    maxJumpPct: num('MAX_JUMP_PCT', 15),
    writeIntervalMs: num('WRITE_INTERVAL_MS', 2500),
    restPollMs: num('REST_POLL_MS', 3000),
    configRefreshMs: num('CONFIG_REFRESH_MS', 30_000),
    statusLogMs: num('STATUS_LOG_MS', 60_000),
    rateSyncMs: num('RATE_SYNC_MS', 3000),

    // Kalıcı referans kalibrasyon yüzdeleri (ör. Harem Altın toptan makas uyumu; 0 = ham fiyat)
    calibration: {
        hasBidMarkupPct: signedPct('HAS_BID_MARKUP_PCT', 0),
        hasAskMarkupPct: signedPct('HAS_ASK_MARKUP_PCT', 0),
        onsBidMarkupPct: signedPct('ONS_BID_MARKUP_PCT', 0),
        onsAskMarkupPct: signedPct('ONS_ASK_MARKUP_PCT', 0),
    },
};

export const SYMBOL_MAP = {
    HAS:    { upstream: 'ALTIN',        category: 'gold' },
    KULCE:  { upstream: 'KULCEALTIN',   category: 'gold' },
    AYAR22: { upstream: 'AYAR22',       category: 'gold', maxSpreadPct: 8 },
    AYAR14: { upstream: 'AYAR14',       category: 'gold', maxSpreadPct: 30 },
    CEYREK: { upstream: 'CEYREK_YENI',  category: 'gold' },
    YARIM:  { upstream: 'YARIM_YENI',   category: 'gold' },
    TAM:    { upstream: 'TEK_YENI',     category: 'gold' },
    ATA:    { upstream: 'ATA_YENI',     category: 'gold' },
    GREMSE: { upstream: 'GREMESE_YENI', category: 'gold' },
    GUMUS:  { upstream: 'GUMUSTRY',     category: 'gold', maxSpreadPct: 12 },
    ONS:    { upstream: 'XAUUSD',       category: 'metal' },
    XAG:    { upstream: 'XAGUSD',       category: 'metal' },
    USD:    { upstream: 'USDTRY',       category: 'currency' },
    EUR:    { upstream: 'EURTRY',       category: 'currency' },
    GBP:    { upstream: 'GBPTRY',       category: 'currency' },
};

export const UPSTREAM_TO_CANONICAL = Object.fromEntries(
    Object.entries(SYMBOL_MAP).map(([canonical, { upstream }]) => [upstream, canonical])
);
