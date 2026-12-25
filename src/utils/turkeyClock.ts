// Türkiye 2016'dan beri yıl boyu kalıcı UTC+3 (Europe/Istanbul) saat dilimindedir.
// Android TV / TV Box / BlueStacks cihazların sistem saati veya saat dilimi yanlış olsa dahi
// CORS-açık JSON uç noktasından (/api/live-quotes -> serverEpochMs) milisaniye hassasiyetinde
// sunucu saat farkını hesaplar, localStorage'da saklar ve Clock + Header bileşenlerini anında senkronlar.

const TURKEY_UTC_OFFSET_MS = 3 * 60 * 60 * 1000;
const CLOCK_OFFSET_STORAGE_KEY = 'kurmatik_server_clock_offset_ms_v1';
const CLOCK_META_STORAGE_KEY = 'kurmatik_server_clock_meta_v2';
const CLOCK_SYNC_API_URL = 'https://kurmatik.net/api/live-quotes';
const MIN_PLAUSIBLE_EPOCH_MS = 1_700_000_000_000;
const MAX_REASONABLE_OFFSET_MS = 100 * 365 * 24 * 3600 * 1000;
const ONE_DAY_MS = 24 * 3600 * 1000;
const LEGACY_PRE_NTP_OFFSET_THRESHOLD_MS = 20 * 365 * 24 * 3600 * 1000;

const IS_TEST_ENV = Boolean(
    (import.meta as unknown as { env?: Record<string, unknown> })?.env?.VITEST ||
    (import.meta as unknown as { env?: Record<string, unknown> })?.env?.MODE === 'test'
);

let serverOffsetMs = 0;
let hasLiveSample = false;
let lastSampleServerMs = 0;
let lastSampleClientMs = 0;
let lastSamplePerfMs = 0;
let pendingJumpNotify = false;
const listeners = new Set<() => void>();

function readMonotonicMs(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}

/**
 * Kaydedilmiş saat farkını cihazın o anki sistem saatine göre doğrular:
 * - Cihaz hala 1970 / 2020 (RTC sıfırlanmış) tarihindeyse büyük pozitif ofseti korur.
 * - Android NetworkTimeUpdateService (NTP) sistem saatini sonradan gerçek tarihe düzeltmişse
 *   eski +56/+6 yıllık veya negatif ofsetin gerçek saatin üstüne ikinci kez eklenmesini (2083/2033 hatası) engeller.
 */
export function sanitizePersistedClockOffsetMs(
    systemNowMs: number,
    candidateOffsetMs: number,
    persistedServerEpochMs = 0
): number {
    if (!Number.isFinite(candidateOffsetMs) || Math.abs(candidateOffsetMs) >= MAX_REASONABLE_OFFSET_MS) {
        return 0;
    }
    const roundedOffset = Math.round(candidateOffsetMs);
    const candidateSynced = systemNowMs + roundedOffset;

    if (Number.isFinite(persistedServerEpochMs) && persistedServerEpochMs >= MIN_PLAUSIBLE_EPOCH_MS) {
        if (roundedOffset > ONE_DAY_MS && systemNowMs >= persistedServerEpochMs - ONE_DAY_MS) {
            return 0;
        }
        if (candidateSynced < persistedServerEpochMs - 300_000 && systemNowMs >= persistedServerEpochMs - 300_000) {
            return 0;
        }
    } else {
        if (candidateSynced < MIN_PLAUSIBLE_EPOCH_MS && systemNowMs >= MIN_PLAUSIBLE_EPOCH_MS) {
            return 0;
        }
        if (systemNowMs >= MIN_PLAUSIBLE_EPOCH_MS && roundedOffset > LEGACY_PRE_NTP_OFFSET_THRESHOLD_MS) {
            return 0;
        }
    }

    return roundedOffset;
}

function persistClockSyncState(offsetMs: number, serverEpochMs: number, clientEpochMs: number): void {
    if (IS_TEST_ENV || typeof window === 'undefined') return;
    try {
        window.localStorage?.setItem(CLOCK_OFFSET_STORAGE_KEY, String(offsetMs));
        if (serverEpochMs >= MIN_PLAUSIBLE_EPOCH_MS) {
            window.localStorage?.setItem(
                CLOCK_META_STORAGE_KEY,
                JSON.stringify({
                    offsetMs,
                    serverEpochMs,
                    clientEpochMs,
                })
            );
        }
    } catch {
        // ignore quota errors
    }
}

function notifyClockListenersAsync(): void {
    if (pendingJumpNotify) return;
    pendingJumpNotify = true;
    const schedule = typeof queueMicrotask === 'function'
        ? queueMicrotask
        : (cb: () => void) => Promise.resolve().then(cb);
    schedule(() => {
        pendingJumpNotify = false;
        listeners.forEach((fn) => {
            try {
                fn();
            } catch {
                // ignore listener error
            }
        });
    });
}

function reconcileWallClockDiscontinuity(nowWall: number): void {
    if (!hasLiveSample) {
        if (serverOffsetMs === 0) return;
        const sanitized = sanitizePersistedClockOffsetMs(nowWall, serverOffsetMs, lastSampleServerMs);
        if (sanitized !== serverOffsetMs) {
            serverOffsetMs = sanitized;
            persistClockSyncState(serverOffsetMs, lastSampleServerMs, nowWall);
            notifyClockListenersAsync();
        }
        return;
    }

    const nowPerf = readMonotonicMs();
    const deltaPerf = nowPerf > lastSamplePerfMs ? nowPerf - lastSamplePerfMs : 0;
    const deltaWall = nowWall - lastSampleClientMs;
    const wallVsPerfDrift = deltaWall - deltaPerf;
    if (deltaWall >= -5_000 && wallVsPerfDrift >= -30_000 && wallVsPerfDrift <= 30_000) {
        return;
    }

    const predictedServerMs = Math.round(lastSampleServerMs + deltaPerf);
    const jumpedBackwards = deltaWall < -5_000;
    const jumpedForwardMoreThanDay = wallVsPerfDrift > ONE_DAY_MS;
    const snappedToPredictedRealTime =
        Math.abs(serverOffsetMs) > 2_000
        && Math.abs(nowWall - predictedServerMs) <= 300_000;

    if (jumpedBackwards || jumpedForwardMoreThanDay || snappedToPredictedRealTime) {
        const rawNewOffset = Math.round(predictedServerMs - nowWall);
        const nextOffset = Math.abs(rawNewOffset) > 1000 ? rawNewOffset : 0;
        const prevOffset = serverOffsetMs;
        serverOffsetMs = nextOffset;
        lastSampleServerMs = predictedServerMs;
        lastSampleClientMs = nowWall;
        lastSamplePerfMs = nowPerf;
        persistClockSyncState(serverOffsetMs, lastSampleServerMs, lastSampleClientMs);
        if (Math.abs(nextOffset - prevOffset) >= 1000) {
            notifyClockListenersAsync();
        }
    }
}

// İlk açılışta (henüz Wi-Fi bağlanmadan önce dahi) son doğrulanmış saat farkını NTP-sıçrama korumasıyla yükle
if (!IS_TEST_ENV && typeof window !== 'undefined') {
    try {
        const nowBootMs = Date.now();
        const metaRaw = window.localStorage?.getItem(CLOCK_META_STORAGE_KEY);
        if (metaRaw) {
            const parsedMeta = JSON.parse(metaRaw) as {
                offsetMs?: unknown;
                serverEpochMs?: unknown;
            };
            const metaOffset = Number(parsedMeta?.offsetMs);
            const metaServer = Number(parsedMeta?.serverEpochMs) || 0;
            if (Number.isFinite(metaOffset)) {
                lastSampleServerMs = metaServer >= MIN_PLAUSIBLE_EPOCH_MS ? Math.round(metaServer) : 0;
                serverOffsetMs = sanitizePersistedClockOffsetMs(nowBootMs, metaOffset, lastSampleServerMs);
            }
        } else {
            const raw = window.localStorage?.getItem(CLOCK_OFFSET_STORAGE_KEY);
            if (raw !== null) {
                const parsed = Number(raw);
                if (Number.isFinite(parsed)) {
                    serverOffsetMs = sanitizePersistedClockOffsetMs(nowBootMs, parsed, 0);
                }
            }
        }
    } catch {
        // localStorage erişimi kısıtlıysa bellek içi offset ile devam et
    }
}

export function getSyncedNowMs(): number {
    const nowWall = Date.now();
    reconcileWallClockDiscontinuity(nowWall);
    return nowWall + serverOffsetMs;
}

export function getServerClockOffsetMs(): number {
    reconcileWallClockDiscontinuity(Date.now());
    return serverOffsetMs;
}

export function getLastServerSyncEpochMs(): number {
    return lastSampleServerMs >= MIN_PLAUSIBLE_EPOCH_MS ? lastSampleServerMs : 0;
}

export function resetServerClockOffsetForTests(): void {
    serverOffsetMs = 0;
    hasLiveSample = false;
    lastSampleServerMs = 0;
    lastSampleClientMs = 0;
    lastSamplePerfMs = 0;
    pendingJumpNotify = false;
}

export function subscribeClockSync(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function recordServerEpochSample(serverEpochMs: number, clientMidpointMs: number = Date.now()): void {
    if (!Number.isFinite(serverEpochMs) || serverEpochMs <= MIN_PLAUSIBLE_EPOCH_MS) return;
    const nowWall = Date.now();
    const nowPerf = readMonotonicMs();
    const refLocal = Number.isFinite(clientMidpointMs) ? clientMidpointMs : nowWall;
    const measuredOffset = Math.round(serverEpochMs - refLocal);
    // Cihaz saati < 1 saniye içindeyse sıfır kabul et; > 1 sn kaymışsa tam farkı uygula
    const normalizedOffset = Math.abs(measuredOffset) > 1000 ? measuredOffset : 0;

    const changedSignificantly = !hasLiveSample || Math.abs(normalizedOffset - serverOffsetMs) >= 1000;
    serverOffsetMs = normalizedOffset;
    hasLiveSample = true;
    lastSampleServerMs = Math.round(serverEpochMs);
    lastSampleClientMs = Math.round(refLocal);
    const ageSinceMidpoint = Math.max(0, Math.min(10_000, nowWall - refLocal));
    lastSamplePerfMs = nowPerf - ageSinceMidpoint;

    if (changedSignificantly) {
        persistClockSyncState(serverOffsetMs, lastSampleServerMs, lastSampleClientMs);
    }

    if (changedSignificantly) {
        listeners.forEach((fn) => {
            try {
                fn();
            } catch {
                // ignore listener error
            }
        });
    }
}

let inFlightSync: Promise<void> | null = null;

export function syncTurkeyClockFromApi(): Promise<void> {
    if (IS_TEST_ENV || typeof fetch !== 'function') {
        return Promise.resolve();
    }
    if (inFlightSync) return inFlightSync;

    inFlightSync = (async () => {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timeoutId = controller ? setTimeout(() => controller.abort(), 4500) : null;
        try {
            const t0 = Date.now();
            const res = await fetch(`${CLOCK_SYNC_API_URL}?ts=${t0}`, {
                method: 'GET',
                cache: 'no-store',
                signal: controller ? controller.signal : undefined,
            });
            const t1 = Date.now();
            if (!res.ok) return;

            const midpoint = (t0 + t1) / 2;
            const body = (await res.json()) as { serverEpochMs?: unknown; updatedAt?: unknown };
            if (typeof body?.serverEpochMs === 'number' && Number.isFinite(body.serverEpochMs)) {
                recordServerEpochSample(body.serverEpochMs, midpoint);
                return;
            }

            const headerDate = res.headers.get('Date') || res.headers.get('date');
            if (headerDate) {
                const parsedHeader = Date.parse(headerDate);
                if (Number.isFinite(parsedHeader)) {
                    recordServerEpochSample(parsedHeader, midpoint);
                    return;
                }
            }

            if (typeof body?.updatedAt === 'string') {
                const parsedUpdated = Date.parse(body.updatedAt);
                if (Number.isFinite(parsedUpdated)) {
                    recordServerEpochSample(parsedUpdated, midpoint);
                }
            }
        } catch {
            // Çevrimdışıysa son kaydedilmiş offset + UTC+3 ile devam et
        } finally {
            if (timeoutId !== null) clearTimeout(timeoutId);
            inFlightSync = null;
        }
    })();

    return inFlightSync;
}

export function getTurkeyTimeParts(epochMs: number = getSyncedNowMs()) {
    const tr = new Date(epochMs + TURKEY_UTC_OFFSET_MS);
    return {
        hours: tr.getUTCHours(),
        minutes: tr.getUTCMinutes(),
        seconds: tr.getUTCSeconds(),
        dayOfWeek: tr.getUTCDay(),
        dayOfMonth: tr.getUTCDate(),
        month: tr.getUTCMonth(),
        year: tr.getUTCFullYear(),
    };
}

export function formatTurkeyDateDots(epochMs: number = getSyncedNowMs()): string {
    const { dayOfMonth, month, year } = getTurkeyTimeParts(epochMs);
    return `${String(dayOfMonth).padStart(2, '0')}.${String(month + 1).padStart(2, '0')}.${year}`;
}

export function formatTurkeyTimeHMS(epochMs: number = getSyncedNowMs()): string {
    const safeMs = Number.isFinite(epochMs) ? epochMs : getSyncedNowMs();
    const { hours, minutes, seconds } = getTurkeyTimeParts(safeMs);
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
