/**
 * Kurmatik Exchange — "Para Yattı / Altın Kasa Zili" (Ka-Ching) Ses Sentezleyicisi
 *
 * Dış MP3/CDN bağımlılığı olmadan saf Web Audio API ile parlak metalik para/kasa zili üretir.
 * Çevrimdışı modda, Android TV WebView'da, Electron PC Kiosk'ta ve Web tarayıcılarında %100 çalışır.
 *
 * HDMI Ses/Görüntü Senkron Koruması:
 * Zil çalmayı bitirdikten 2.5 sn sonra AudioContext otomatik olarak 'suspended' (uyku) durumuna
 * alınır ve tüm Oscillator/Gain düğümleri disconnect edilir. Böylece Android TV AudioFlinger'ın
 * 7/24 HDMI üzerinden sıfır PCM akışı basıp HDMI-ARC/TMDS sinyal düşmesi (1-2 sn siyah ekran)
 * yaratması kesin olarak engellenir.
 */

type WebkitWindow = Window & {
    webkitAudioContext?: typeof AudioContext;
};

let sharedAudioCtx: AudioContext | null = null;
let unlockListenersBound = false;
let autoSuspendTimer: ReturnType<typeof setTimeout> | null = null;
let lastChimeTimestampMs = 0;
const playedBatchIds = new Set<string>();

function getOrCreateAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || (window as WebkitWindow).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
        sharedAudioCtx = new AudioCtx();
    }
    return sharedAudioCtx;
}

function scheduleAutoSuspend(ctx: AudioContext): void {
    if (autoSuspendTimer) {
        clearTimeout(autoSuspendTimer);
    }
    autoSuspendTimer = setTimeout(() => {
        autoSuspendTimer = null;
        try {
            if (ctx.state === 'running' && typeof ctx.suspend === 'function') {
                ctx.suspend().catch(() => {});
            }
        } catch {
            // ignore
        }
    }, 2500);
}

/**
 * Tarayıcıların otomatik ses (autoplay) kısıtını ilk kullanıcı etkileşiminde bir kez açar,
 * ardından dinleyicileri hemen kaldırır ve HDMI ses hattını meşgul etmemek için uykuya alır.
 */
export function initAudioUnlockListeners(): void {
    if (typeof window === 'undefined' || unlockListenersBound) return;
    unlockListenersBound = true;

    const cleanup = () => {
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
        window.removeEventListener('touchstart', unlock);
    };

    function unlock() {
        cleanup();
        try {
            const ctx = getOrCreateAudioContext();
            if (ctx && ctx.state === 'suspended') {
                ctx.resume()
                    .then(() => scheduleAutoSuspend(ctx))
                    .catch(() => {});
            }
        } catch {
            // ignore
        }
    }

    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
}

function attachSafeCleanup(osc: OscillatorNode, gain: GainNode): void {
    osc.onended = () => {
        try {
            osc.disconnect();
        } catch {
            // ignore
        }
        try {
            gain.disconnect();
        } catch {
            // ignore
        }
    };
}

function scheduleBellTone(
    ctx: AudioContext,
    startTime: number,
    fundamentalHz: number,
    durationSec: number,
    peakGain: number
) {
    const partials: Array<{ ratio: number; weight: number; decayRatio: number }> = [
        { ratio: 1.0, weight: 1.0, decayRatio: 1.0 },
        { ratio: 2.0, weight: 0.45, decayRatio: 0.72 },
        { ratio: 3.01, weight: 0.24, decayRatio: 0.48 },
        { ratio: 4.18, weight: 0.12, decayRatio: 0.3 },
    ];

    for (const p of partials) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(fundamentalHz * p.ratio, startTime);

        const partialDuration = Math.max(0.08, durationSec * p.decayRatio);
        const amp = peakGain * p.weight;

        gain.gain.setValueAtTime(0.0001, startTime);
        gain.gain.linearRampToValueAtTime(amp, startTime + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, startTime + partialDuration);

        osc.connect(gain);
        gain.connect(ctx.destination);
        attachSafeCleanup(osc, gain);

        osc.start(startTime);
        osc.stop(startTime + partialDuration + 0.02);
    }
}

function scheduleCoinShimmer(ctx: AudioContext, startTime: number) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(2450, startTime);
    osc.frequency.exponentialRampToValueAtTime(4100, startTime + 0.042);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(0.14, startTime + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.048);

    osc.connect(gain);
    gain.connect(ctx.destination);
    attachSafeCleanup(osc, gain);

    osc.start(startTime);
    osc.stop(startTime + 0.055);
}

/**
 * Gelen batchId daha önce işlenmediyse true döner ve işlendi olarak kaydeder (çift zil/bildirimi önler).
 */
export function claimNewBatchNotification(batchId?: string | null): boolean {
    const clean = batchId?.trim();
    if (!clean) return true;
    if (playedBatchIds.has(clean)) {
        return false;
    }
    playedBatchIds.add(clean);
    if (playedBatchIds.size > 100) {
        const oldest = playedBatchIds.values().next().value;
        if (oldest) playedBatchIds.delete(oldest);
    }
    return true;
}

/**
 * "Para Yattı / Ka-Ching" çift vuruşlu parlak zil sesini çalar ve bitiminde HDMI ses kanalını serbest bırakır.
 */
export function playPriceUpdateChime(options?: { force?: boolean }): boolean {
    const force = Boolean(options?.force);
    const nowMs = Date.now();
    if (!force && nowMs - lastChimeTimestampMs < 1800) {
        return false;
    }

    try {
        const ctx = getOrCreateAudioContext();
        if (!ctx) return false;

        if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
        }

        lastChimeTimestampMs = nowMs;
        const t0 = ctx.currentTime + 0.01;

        // 1) Madeni para klik/şıkırtı başlangıcı ("Ka-")
        scheduleCoinShimmer(ctx, t0);
        // 2) Birinci altın çan vuruşu (Si5 - 987.77 Hz)
        scheduleBellTone(ctx, t0 + 0.055, 987.77, 0.52, 0.26);
        // 3) İkinci yükselen parlak onay çanı ("-Ching!" Mi6 - 1318.51 Hz + Sol#6 ışıltısı)
        scheduleBellTone(ctx, t0 + 0.175, 1318.51, 1.05, 0.32);
        scheduleBellTone(ctx, t0 + 0.185, 1661.22, 0.75, 0.11);

        scheduleAutoSuspend(ctx);
        return true;
    } catch {
        return false;
    }
}

export function markBatchChimeSeenSilently(batchId?: string | null): void {
    const clean = batchId?.trim();
    if (!clean) return;
    playedBatchIds.add(clean);
    if (playedBatchIds.size > 100) {
        const oldest = playedBatchIds.values().next().value;
        if (oldest) playedBatchIds.delete(oldest);
    }
}
