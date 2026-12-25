// Türkiye 2016'dan beri yıl boyu kalıcı UTC+3 (Europe/Istanbul) saat dilimindedir.
// Android TV / TV Box / BlueStacks cihazların sistem saati veya saat dilimi yanlış olsa dahi
// CORS-açık JSON uç noktasından (/api/live-quotes -> serverEpochMs) milisaniye hassasiyetinde
// sunucu saat farkını hesaplar, localStorage'da saklar ve Clock + Header bileşenlerini anında senkronlar.

const TURKEY_UTC_OFFSET_MS = 3 * 60 * 60 * 1000;
const CLOCK_OFFSET_STORAGE_KEY = 'kurmatik_server_clock_offset_ms_v1';
const CLOCK_SYNC_API_URL = 'https://kurmatik.net/api/live-quotes';

const IS_TEST_ENV = Boolean(
    (import.meta as unknown as { env?: Record<string, unknown> })?.env?.VITEST ||
    (import.meta as unknown as { env?: Record<string, unknown> })?.env?.MODE === 'test'
);

let serverOffsetMs = 0;
let hasLiveSample = false;
const listeners = new Set<() => void>();

// İlk açılışta (henüz Wi-Fi bağlanmadan önce dahi) son doğrulanmış saat farkını yükle
if (!IS_TEST_ENV && typeof window !== 'undefined') {
    try {
        const raw = window.localStorage?.getItem(CLOCK_OFFSET_STORAGE_KEY);
        if (raw !== null) {
            const parsed = Number(raw);
            // Makul sınır: ±100 yıl (1970 Unix epoch RTC sıfırlanmış Android TV'ler dahil)
            if (Number.isFinite(parsed) && Math.abs(parsed) < 100 * 365 * 24 * 3600 * 1000) {
                serverOffsetMs = parsed;
            }
        }
    } catch {
        // localStorage erişimi kısıtlıysa bellek içi offset ile devam et
    }
}

export function getSyncedNowMs(): number {
    return Date.now() + serverOffsetMs;
}

export function getServerClockOffsetMs(): number {
    return serverOffsetMs;
}

export function resetServerClockOffsetForTests(): void {
    serverOffsetMs = 0;
    hasLiveSample = false;
}

export function subscribeClockSync(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function recordServerEpochSample(serverEpochMs: number, clientMidpointMs: number = Date.now()): void {
    if (!Number.isFinite(serverEpochMs) || serverEpochMs <= 1_700_000_000_000) return;
    const refLocal = Number.isFinite(clientMidpointMs) ? clientMidpointMs : Date.now();
    const measuredOffset = Math.round(serverEpochMs - refLocal);
    // Cihaz saati < 1 saniye içindeyse sıfır kabul et; > 1 sn kaymışsa tam farkı uygula
    const normalizedOffset = Math.abs(measuredOffset) > 1000 ? measuredOffset : 0;

    const changedSignificantly = !hasLiveSample || Math.abs(normalizedOffset - serverOffsetMs) >= 1000;
    serverOffsetMs = normalizedOffset;
    hasLiveSample = true;

    if (!IS_TEST_ENV && typeof window !== 'undefined' && changedSignificantly) {
        try {
            window.localStorage?.setItem(CLOCK_OFFSET_STORAGE_KEY, String(serverOffsetMs));
        } catch {
            // ignore quota errors
        }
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
