import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { Rate, Settings, TickerItem } from '../context/ExchangeContext';
import {
    formatDisplayPrice,
    isEmptySellValue,
    isStaticUsdOrEurTickerItem,
    splitTickerBuySellValue,
} from './priceGuard';
import {
    formatTurkeyDateDots,
    formatTurkeyTimeHMS,
    getLastServerSyncEpochMs,
    getServerClockOffsetMs,
    getSyncedNowMs,
} from './turkeyClock';

export const MAX_BLACKBOX_EVENTS = 60;
const BLACKBOX_STORAGE_KEY = 'kurmatik_blackbox_ring_v1';
const DEDUP_COOLDOWN_MS = 5_000;

export interface BlackboxEventRecord {
    ts: number;
    time: string;
    type: string;
    reason: string;
    availRamMb?: number;
    totalRamMb?: number;
    lowMemory?: boolean;
    jsHeapUsedMb?: number;
    webView?: string;
    rasterMode?: string;
    crashes?: number;
    surfaceLocks?: number;
}

export interface TvDiagnosticsReport {
    platform: 'android-tv' | 'electron-pc' | 'web';
    appVersion: string;
    versionCode?: number;
    deviceModel: string;
    hardware: string;
    androidVersion: string;
    webViewVersion: string;
    screenResolution: string;
    isTelevision: boolean;
    totalRamMb: number;
    availRamMb: number;
    thresholdRamMb?: number;
    lowMemory: boolean;
    isLowRamDevice: boolean;
    jsHeapUsedMb?: number;
    jsHeapLimitMb?: number;
    rasterMode: string;
    softwareLayerActive: boolean;
    persistedSafeOverride: boolean | null;
    sessionCrashCount: number;
    sessionSurfaceLockCount: number;
    sessionRecoveryCount: number;
    totalPersistedRecoveries: number;
    lastPixelHealth: string;
    lastPixelCheckAtMs: number;
    isOnline: boolean;
    events: BlackboxEventRecord[];
}

interface PerformanceWithMemory extends Performance {
    memory?: {
        usedJSHeapSize: number;
        totalJSHeapSize: number;
        jsHeapSizeLimit: number;
    };
}

let memoryRingFallback: BlackboxEventRecord[] = [];
let lastDedupSig = '';
let lastDedupAtMs = 0;
let globalListenersCleanup: (() => void) | null = null;
let snapshotSyncTimer: ReturnType<typeof setTimeout> | null = null;
let lastSyncedSnapshotSig = '';

export function sanitizeBlackboxText(raw: unknown, maxLen = 220): string {
    const str = typeof raw === 'string'
        ? raw
        : raw instanceof Error
            ? `${raw.name}: ${raw.message}`
            : String(raw ?? '');
    const cleaned = str
        .replace(/(access_token|refresh_token|apikey|token|password|secret)=[^&\s]+/gi, '$1=[REDACTED]')
        .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
        .replace(/[\r\n\t]+/g, ' ')
        .trim();
    return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}...` : cleaned;
}

function readJsHeapStats(): { usedMb?: number; limitMb?: number } {
    if (typeof performance === 'undefined') return {};
    const mem = (performance as PerformanceWithMemory).memory;
    if (!mem || typeof mem.usedJSHeapSize !== 'number') return {};
    return {
        usedMb: Math.round(mem.usedJSHeapSize / (1024 * 1024)),
        limitMb: Math.round(mem.jsHeapSizeLimit / (1024 * 1024)),
    };
}

function loadLocalRing(): BlackboxEventRecord[] {
    if (typeof window === 'undefined') return memoryRingFallback;
    try {
        const raw = window.localStorage?.getItem(BLACKBOX_STORAGE_KEY);
        if (!raw) return memoryRingFallback;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            memoryRingFallback = parsed.slice(0, MAX_BLACKBOX_EVENTS);
            return memoryRingFallback;
        }
    } catch {
        // fallback to in-memory ring
    }
    return memoryRingFallback;
}

function saveLocalRing(events: BlackboxEventRecord[]): void {
    const bounded = events.slice(0, MAX_BLACKBOX_EVENTS);
    memoryRingFallback = bounded;
    if (typeof window === 'undefined') return;
    try {
        window.localStorage?.setItem(BLACKBOX_STORAGE_KEY, JSON.stringify(bounded));
    } catch {
        // ignore storage quota errors
    }
}

function formatNowTr(): string {
    const now = getSyncedNowMs();
    return `${formatTurkeyDateDots(now)} ${formatTurkeyTimeHMS(now)}`;
}

export function extractBrowserOrWebViewVersion(ua: string): string {
    if (!ua) return 'unknown';
    const wvMatch = ua.match(/Chrome\/([\d.]+)/i);
    const isWv = /\bwv\b/i.test(ua);
    if (wvMatch) {
        return `${isWv ? 'AndroidWebView' : 'Chromium'}@${wvMatch[1]}`;
    }
    const ffMatch = ua.match(/Firefox\/([\d.]+)/i);
    if (ffMatch) return `Firefox@${ffMatch[1]}`;
    const sfMatch = ua.match(/Version\/([\d.]+).*Safari/i);
    if (sfMatch) return `Safari@${sfMatch[1]}`;
    return sanitizeBlackboxText(ua, 48);
}

/**
 * TV / Kiosk üzerinde JS hatası, ağ kopması, Realtime düşmesi veya ErrorBoundary kurtarmasını
 * sabit 60 kayıtlık döngüsel kara kutuya yazar (Android TV'de yerel RAM & WebView sürümüyle birleşir).
 */
export function recordBlackboxEvent(type: string, reason: unknown): void {
    const safeType = sanitizeBlackboxText(type, 40) || 'INFO';
    const safeReason = sanitizeBlackboxText(reason, 220);
    const nowMs = Date.now();
    const sig = `${safeType}|${safeReason}`;

    if (sig === lastDedupSig && nowMs >= lastDedupAtMs && nowMs - lastDedupAtMs < DEDUP_COOLDOWN_MS) {
        return;
    }
    lastDedupSig = sig;
    lastDedupAtMs = nowMs;

    if (typeof window !== 'undefined' && window.KurmatikAndroidUpdater?.recordJsDiagnostic) {
        try {
            window.KurmatikAndroidUpdater.recordJsDiagnostic(safeType, safeReason);
        } catch {
            // fallback to local ring
        }
    }

    const heap = readJsHeapStats();
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const entry: BlackboxEventRecord = {
        ts: nowMs,
        time: formatNowTr(),
        type: safeType,
        reason: safeReason,
        ...(heap.usedMb !== undefined ? { jsHeapUsedMb: heap.usedMb } : {}),
        webView: extractBrowserOrWebViewVersion(ua),
    };

    const prev = loadLocalRing();
    saveLocalRing([entry, ...prev].slice(0, MAX_BLACKBOX_EVENTS));
}

export function clearBlackboxDiagnostics(): void {
    lastDedupSig = '';
    lastDedupAtMs = 0;
    memoryRingFallback = [];
    if (typeof window !== 'undefined') {
        try {
            window.localStorage?.removeItem(BLACKBOX_STORAGE_KEY);
        } catch {
            // ignore
        }
        try {
            window.KurmatikAndroidUpdater?.clearDiagnostics?.();
        } catch {
            // ignore
        }
    }
}

export function setAndroidSafeRasterMode(forceSoftware: boolean): boolean {
    if (typeof window !== 'undefined' && window.KurmatikAndroidUpdater?.setForceSafeRasterMode) {
        try {
            return Boolean(window.KurmatikAndroidUpdater.setForceSafeRasterMode(forceSoftware));
        } catch {
            return false;
        }
    }
    return false;
}

export function getDiagnosticsReport(fallbackVersion = ''): TvDiagnosticsReport {
    const heap = readJsHeapStats();
    const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const viewport = typeof window !== 'undefined'
        ? `${window.innerWidth}x${window.innerHeight} @${Number((window.devicePixelRatio || 1).toFixed(2))}x`
        : '0x0';

    if (typeof window !== 'undefined' && window.KurmatikAndroidUpdater?.getDiagnosticsJson) {
        try {
            const raw = window.KurmatikAndroidUpdater.getDiagnosticsJson();
            if (raw) {
                const parsed = JSON.parse(raw) as Record<string, unknown>;
                const nativeEvents = Array.isArray(parsed.events)
                    ? (parsed.events as BlackboxEventRecord[]).slice(0, MAX_BLACKBOX_EVENTS)
                    : [];
                return {
                    platform: 'android-tv',
                    appVersion: String(parsed.appVersion || fallbackVersion || ''),
                    versionCode: typeof parsed.versionCode === 'number' ? parsed.versionCode : undefined,
                    deviceModel: String(parsed.deviceModel || 'Android TV'),
                    hardware: String(parsed.hardware || 'SoC'),
                    androidVersion: String(parsed.androidVersion || 'Android'),
                    webViewVersion: String(parsed.webViewVersion || extractBrowserOrWebViewVersion(ua)),
                    screenResolution: String(parsed.screenResolution || viewport),
                    isTelevision: Boolean(parsed.isTelevision),
                    totalRamMb: Number(parsed.totalRamMb) || 0,
                    availRamMb: Number(parsed.availRamMb) || 0,
                    thresholdRamMb: typeof parsed.thresholdRamMb === 'number' ? parsed.thresholdRamMb : undefined,
                    lowMemory: Boolean(parsed.lowMemory),
                    isLowRamDevice: Boolean(parsed.isLowRamDevice),
                    jsHeapUsedMb: heap.usedMb,
                    jsHeapLimitMb: heap.limitMb,
                    rasterMode: String(parsed.rasterMode || 'SAFE_SOFTWARE_1080P'),
                    softwareLayerActive: Boolean(parsed.softwareLayerActive),
                    persistedSafeOverride: typeof parsed.persistedSafeOverride === 'boolean' ? parsed.persistedSafeOverride : null,
                    sessionCrashCount: Number(parsed.sessionCrashCount) || 0,
                    sessionSurfaceLockCount: Number(parsed.sessionSurfaceLockCount) || 0,
                    sessionRecoveryCount: Number(parsed.sessionRecoveryCount) || 0,
                    totalPersistedRecoveries: Number(parsed.totalPersistedRecoveries) || 0,
                    lastPixelHealth: String(parsed.lastPixelHealth || 'WAITING_FIRST_SAMPLE'),
                    lastPixelCheckAtMs: Number(parsed.lastPixelCheckAtMs) || 0,
                    isOnline,
                    events: nativeEvents.length > 0 ? nativeEvents : loadLocalRing(),
                };
            }
        } catch {
            // fallback below
        }
    }

    const isElectron = typeof window !== 'undefined' && Boolean(window.electronAPI);
    const navMemGb = typeof navigator !== 'undefined' && 'deviceMemory' in navigator
        ? Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory || 0)
        : 0;

    return {
        platform: isElectron ? 'electron-pc' : 'web',
        appVersion: fallbackVersion,
        deviceModel: isElectron ? 'Windows PC Kiosk' : 'Web Tarayıcı',
        hardware: sanitizeBlackboxText(typeof navigator !== 'undefined' ? navigator.platform : 'Web', 48),
        androidVersion: '—',
        webViewVersion: extractBrowserOrWebViewVersion(ua),
        screenResolution: viewport,
        isTelevision: false,
        totalRamMb: navMemGb > 0 ? Math.round(navMemGb * 1024) : 0,
        availRamMb: 0,
        lowMemory: false,
        isLowRamDevice: navMemGb > 0 && navMemGb <= 2,
        jsHeapUsedMb: heap.usedMb,
        jsHeapLimitMb: heap.limitMb,
        rasterMode: 'BROWSER_COMPOSITOR',
        softwareLayerActive: false,
        persistedSafeOverride: null,
        sessionCrashCount: 0,
        sessionSurfaceLockCount: 0,
        sessionRecoveryCount: 0,
        totalPersistedRecoveries: 0,
        lastPixelHealth: 'DOM_ACTIVE',
        lastPixelCheckAtMs: Date.now(),
        isOnline,
        events: loadLocalRing(),
    };
}

/**
 * user_presence.device_info sütunu için hafif ve okunabilir canlı telemetri özeti üretir.
 */
export function buildPresenceDeviceInfo(): string {
    // 90 sn kalp atışlarında 60 kayıtlık kara kutu JSON dizisini ayrıştırmadan hafif yerel özeti kullan (0 GC şişmesi!)
    if (typeof window !== 'undefined' && window.KurmatikAndroidUpdater?.getPresenceSummary) {
        try {
            const lightweight = window.KurmatikAndroidUpdater.getPresenceSummary();
            if (lightweight && lightweight.trim().length > 0) {
                return sanitizeBlackboxText(lightweight, 180);
            }
        } catch {
            // fallback below
        }
    }
    const rep = getDiagnosticsReport();
    if (rep.platform === 'android-tv') {
        const ramPart = rep.totalRamMb > 0 ? `RAM ${rep.availRamMb}/${rep.totalRamMb}MB` : 'RAM ?';
        const verPart = rep.appVersion ? `v${rep.appVersion}` : '';
        return sanitizeBlackboxText(
            `Android TV ${verPart} (${rep.deviceModel}) • ${rep.rasterMode} • ${ramPart} • ${rep.webViewVersion} • Kurtarma:${rep.sessionCrashCount + rep.sessionSurfaceLockCount}`,
            180
        );
    }
    if (rep.platform === 'electron-pc') {
        const heapPart = rep.jsHeapUsedMb ? ` • Heap:${rep.jsHeapUsedMb}MB` : '';
        return sanitizeBlackboxText(`Windows PC Kiosk • ${rep.screenResolution}${heapPart}`, 180);
    }
    return sanitizeBlackboxText(`Web • ${rep.webViewVersion} • ${rep.screenResolution}`, 180);
}

export interface NativeShieldBottomQuote {
    label: string;
    value: string;
}

function formatStaticUsdEurForShield(rawValue: string): string {
    const { buy, sell } = splitTickerBuySellValue(rawValue);
    const hasBuy = !isEmptySellValue(buy);
    const hasSell = !isEmptySellValue(sell);
    if (hasBuy && hasSell) return `${buy} - ${sell}`;
    if (hasBuy) return buy;
    return '—';
}

function resolveStaticBottomQuotesForShield(
    tickerItems: TickerItem[],
    displayRates: Rate[],
    isApiMode: boolean
): NativeShieldBottomQuote[] {
    const visibleUsdEur = tickerItems.filter(
        (item) => item.isVisible !== false && Boolean(item.name?.trim()) && isStaticUsdOrEurTickerItem(item)
    );
    return visibleUsdEur.slice(0, 4).map((item) => {
        const label = item.name.trim();
        if (isApiMode && item.liveSymbol) {
            const matched = displayRates.find((r) => r.liveSymbol === item.liveSymbol);
            if (matched && !isEmptySellValue(matched.buy)) {
                const val = !isEmptySellValue(matched.sell)
                    ? `${matched.buy} - ${matched.sell}`
                    : matched.buy;
                return { label, value: val };
            }
        }
        return {
            label,
            value: formatStaticUsdEurForShield(item.value),
        };
    });
}

function resolveSyncedClockOffsetMs(): number {
    const t0 = Date.now();
    const syncedNow = getSyncedNowMs();
    const t1 = Date.now();
    const knownOffset = getServerClockOffsetMs();
    if (syncedNow >= t0 + knownOffset && syncedNow <= t1 + knownOffset) {
        return Math.round(knownOffset);
    }
    return Math.round(syncedNow - t0);
}

/**
 * Android TV Yerel Vitrin Kalkanına (NativeShowcaseShieldView) son geçerli kurları,
 * 14 Ayar altın kalın ayırıcı çizgisini, alt bant HAS/ONS/USD/EUR kotalarını ve
 * sunucu saat farkını (clockOffsetMs) sıfır-gereksiz çağrıyla (400ms birleştirilmiş) senkronlar.
 */
export function syncShowcaseSnapshotToNativeShield(
    displayRates: Rate[],
    displaySettings: Settings,
    liveRates: { has: string; ons: string },
    tickerItems?: TickerItem[]
): void {
    if (typeof window === 'undefined' || !window.KurmatikAndroidUpdater?.syncNativeShowcaseSnapshot) {
        return;
    }

    const visibleGold = displayRates.filter(
        (r) => r.type !== 'currency' && r.isVisible !== false && Boolean(r.name?.trim())
    );
    const visibleCurrency = displayRates.filter(
        (r) => r.type === 'currency' && r.isVisible !== false && Boolean(r.name?.trim())
    );

    const formattedGold: Array<{
        name: string;
        buy: string;
        sell: string;
        type?: 'currency';
        thickDivider?: boolean;
    }> = visibleGold.map((r, idx) => {
        const safeName = r.name.trim();
        const hasNextGold = Boolean(visibleGold[idx + 1]);
        const thickDivider = hasNextGold && safeName.toLocaleLowerCase('tr-TR').includes('14 ayar');
        return {
            name: safeName,
            buy: formatDisplayPrice(r.buy),
            sell: isEmptySellValue(r.sell) ? '' : formatDisplayPrice(r.sell),
            ...(thickDivider ? { thickDivider: true } : {}),
        };
    });

    const formattedCurrency: Array<{
        name: string;
        buy: string;
        sell: string;
        type?: 'currency';
        thickDivider?: boolean;
    }> = visibleCurrency.map((r) => ({
        name: r.name.trim(),
        buy: formatDisplayPrice(r.buy),
        sell: isEmptySellValue(r.sell) ? '' : formatDisplayPrice(r.sell),
        type: 'currency',
    }));

    const visibleRows = [...formattedGold, ...formattedCurrency].slice(0, 15);
    if (visibleRows.length === 0) return;

    const lastRow = visibleRows[visibleRows.length - 1];
    if (lastRow?.thickDivider) {
        delete lastRow.thickDivider;
    }

    const clockOffsetMs = resolveSyncedClockOffsetMs();
    const clockSyncRefMs = getLastServerSyncEpochMs();
    const bottomQuotes = Array.isArray(tickerItems)
        ? resolveStaticBottomQuotesForShield(tickerItems, displayRates, Boolean(displaySettings.isApiMode))
        : undefined;

    const payloadObj = {
        shopName: (displaySettings.shopName || 'KURMATİK').trim(),
        scrollingText: (displaySettings.scrollingText || '').trim(),
        has: liveRates.has || '—',
        ons: liveRates.ons || '—',
        ...(bottomQuotes !== undefined ? { bottomQuotes } : {}),
        clockOffsetMs,
        ...(clockSyncRefMs > 0 ? { clockSyncRefMs } : {}),
        rates: visibleRows,
    };

    const serialized = JSON.stringify(payloadObj);
    if (serialized === lastSyncedSnapshotSig) {
        return;
    }
    lastSyncedSnapshotSig = serialized;

    if (snapshotSyncTimer) {
        clearTimeout(snapshotSyncTimer);
    }
    snapshotSyncTimer = setTimeout(() => {
        snapshotSyncTimer = null;
        try {
            window.KurmatikAndroidUpdater?.syncNativeShowcaseSnapshot?.(serialized);
        } catch {
            // ignore bridge race
        }
    }, 400);
}

interface InternalPhoenixSocket {
    channels?: unknown[];
    sendBuffer?: unknown[];
    remove?: (phxChannel: unknown) => void;
    off?: (refs: unknown[]) => void;
    isConnected?: () => boolean;
}

interface InternalPhoenixChannel {
    stateChangeRefs?: unknown[];
    socket?: InternalPhoenixSocket;
    teardown?: () => void;
}

interface InternalRealtimeClient {
    channels?: RealtimeChannel[];
    _remove?: (ch: RealtimeChannel) => void;
    socketAdapter?: {
        getSocket?: () => InternalPhoenixSocket | undefined;
    };
}

interface InternalRealtimeChannel {
    topic?: string;
    bindings?: Record<string, unknown>;
    socket?: InternalRealtimeClient;
    channelAdapter?: {
        getChannel?: () => InternalPhoenixChannel | undefined;
    };
    teardown?: () => void;
}

/**
 * Tek bir RealtimeChannel örneğini hem RealtimeClient.channels hem de alt katmandaki
 * @supabase/phoenix Socket (channels + stateChangeCallbacks + çevrimdışı sendBuffer)
 * dizilerinden eksiksiz tahliye eder.
 *
 * KRİTİK NEDEN: channel.teardown() tek başına phoenixChannel.bindings dizisini sıfırladığı
 * için _onClose kancası tetiklenmez, kanal RealtimeClient.channels içinde joinedOnce=true
 * olarak asılı kalır ve bir sonraki supabase.channel(topic).subscribe() çağrısı
 * "tried to join multiple times" hatasıyla çöker! Bu fonksiyon o kör noktayı kökten kapatır.
 */
export function forceEvictRealtimeChannelInstance(
    client: { realtime?: InternalRealtimeClient; getChannels?: () => RealtimeChannel[] },
    ch: RealtimeChannel
): void {
    const internalCh = ch as unknown as InternalRealtimeChannel;
    const rtClient: InternalRealtimeClient | undefined = internalCh.socket ?? client.realtime;
    const phxChannel = internalCh.channelAdapter?.getChannel?.();
    const phxSocket = phxChannel?.socket ?? rtClient?.socketAdapter?.getSocket?.();

    try {
        internalCh.teardown?.();
    } catch {
        // ignore
    }

    try {
        if (internalCh.bindings && typeof internalCh.bindings === 'object') {
            internalCh.bindings = {};
        }
    } catch {
        // ignore
    }

    if (phxSocket && phxChannel) {
        try {
            if (typeof phxSocket.remove === 'function') {
                phxSocket.remove(phxChannel);
            } else {
                if (typeof phxSocket.off === 'function' && Array.isArray(phxChannel.stateChangeRefs)) {
                    phxSocket.off(phxChannel.stateChangeRefs);
                }
                if (Array.isArray(phxSocket.channels)) {
                    phxSocket.channels = phxSocket.channels.filter((c) => c !== phxChannel);
                }
            }
        } catch {
            // ignore
        }
    }

    // Gece 12 saatlik modem kapanışında phoenixSocket.sendBuffer içinde biriken bayat leave/push çerçevelerini temizle
    if (phxSocket && Array.isArray(phxSocket.sendBuffer) && phxSocket.sendBuffer.length > 0) {
        try {
            if (typeof phxSocket.isConnected === 'function' && !phxSocket.isConnected()) {
                phxSocket.sendBuffer.length = 0;
            }
        } catch {
            // ignore
        }
    }

    if (rtClient) {
        try {
            rtClient._remove?.(ch);
        } catch {
            // ignore
        }
        try {
            if (Array.isArray(rtClient.channels)) {
                const idx = rtClient.channels.indexOf(ch);
                if (idx !== -1) {
                    rtClient.channels.splice(idx, 1);
                }
            }
        } catch {
            // ignore
        }
    }
}

export function forceEvictTopicChannels(
    client: { realtime?: InternalRealtimeClient; getChannels?: () => RealtimeChannel[] },
    topicName: string
): void {
    if (!topicName || typeof client.getChannels !== 'function') return;
    const expectedRealtimeTopic = topicName.startsWith('realtime:') ? topicName : `realtime:${topicName}`;
    const snapshot = [...client.getChannels()];
    for (const candidate of snapshot) {
        const cTopic = (candidate as unknown as InternalRealtimeChannel)?.topic;
        if (cTopic === expectedRealtimeTopic || cTopic === topicName) {
            forceEvictRealtimeChannelInstance(client, candidate);
        }
    }
}

/**
 * @supabase/realtime-js'te çevrimdışı kopma anında removeChannel() 'timed out' döndüğünde
 * kanalın RealtimeClient.channels ve Phoenix.Socket.channels dizilerinde joinedOnce=true olarak
 * asılı kalıp bir sonraki yeniden bağlanmada "tried to join multiple times" çökmesine veya
 * dinleyici/sendBuffer sızıntısına yol açmasını kökten kapatır!
 */
export async function safeDisposeRealtimeChannel(
    client: Pick<SupabaseClient, 'removeChannel'> & {
        realtime?: InternalRealtimeClient;
        getChannels?: () => RealtimeChannel[];
    },
    channel: RealtimeChannel | null,
    topicName?: string
): Promise<void> {
    const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    if (channel) {
        if (!isBrowserOffline) {
            let rmTimer: ReturnType<typeof setTimeout> | null = null;
            try {
                await Promise.race([
                    Promise.resolve(client.removeChannel(channel)).catch(() => {}),
                    new Promise<void>((resolve) => {
                        rmTimer = setTimeout(resolve, 2_500);
                    }),
                ]);
            } finally {
                if (rmTimer) clearTimeout(rmTimer);
            }
        }
        forceEvictRealtimeChannelInstance(client, channel);
    }

    if (topicName) {
        forceEvictTopicChannels(client, topicName);
    }
}

export function installGlobalBlackboxListeners(): void {
    if (typeof window === 'undefined' || globalListenersCleanup) return;

    const onError = (ev: ErrorEvent) => {
        const msg = ev?.error || ev?.message || 'Bilinmeyen JS hatasi';
        const loc = ev?.filename ? ` (${ev.filename.split('/').pop()}:${ev.lineno || 0})` : '';
        recordBlackboxEvent('JS_ERROR', `${ sanitizeBlackboxText(msg, 170) }${loc}`);
    };

    const onRejection = (ev: PromiseRejectionEvent) => {
        recordBlackboxEvent('UNHANDLED_PROMISE', ev?.reason || 'Promise reddedildi');
    };

    const onOffline = () => {
        recordBlackboxEvent('NETWORK_OFFLINE', 'Cihaz ag baglantisi koptu; yerel onbellek devrede');
    };

    const onOnline = () => {
        recordBlackboxEvent('NETWORK_ONLINE', 'Cihaz ag baglantisi yeniden kuruldu');
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);

    globalListenersCleanup = () => {
        window.removeEventListener('error', onError);
        window.removeEventListener('unhandledrejection', onRejection);
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('online', onOnline);
        globalListenersCleanup = null;
    };
}

export function resetBlackboxStateForTests(): void {
    if (globalListenersCleanup) {
        globalListenersCleanup();
    }
    if (snapshotSyncTimer) {
        clearTimeout(snapshotSyncTimer);
        snapshotSyncTimer = null;
    }
    lastSyncedSnapshotSig = '';
    lastDedupSig = '';
    lastDedupAtMs = 0;
    memoryRingFallback = [];
}
