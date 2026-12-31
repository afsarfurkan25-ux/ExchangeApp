import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getSyncedNowMs } from '../../utils/turkeyClock';

const TARGET_TURKEY_DATE = '2027-01-01';
const SEEN_STORAGE_KEY = 'kurmatik_ny_2027_seen_v1';
const DISPLAY_DURATION_MS = 15_000;
const FADE_OUT_MS = 350;
const CLOCK_RECHECK_MS = 2_000;
const MAX_CLOCK_RECHECKS = 30;
const TURKEY_OFFSET_MS = 3 * 3600_000;

function getTurkeyDateKey(): string {
    const ms = getSyncedNowMs();
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const tr = new Date(ms + TURKEY_OFFSET_MS);
    const y = tr.getUTCFullYear();
    const m = String(tr.getUTCMonth() + 1).padStart(2, '0');
    const d = String(tr.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function hasAlreadyBeenSeen(): boolean {
    try {
        return typeof window !== 'undefined' && window.localStorage.getItem(SEEN_STORAGE_KEY) === '1';
    } catch {
        return false;
    }
}

function markSeenSafely(): void {
    try {
        if (typeof window !== 'undefined') {
            window.localStorage.setItem(SEEN_STORAGE_KEY, '1');
        }
    } catch {
        // Depolama kısıtlı cihazlarda vitrin akışını bozma
    }
}

function playSingleFireworkBurst(ctx: AudioContext, delaySec: number, pitchScale: number): void {
    try {
        const start = ctx.currentTime + delaySec;

        // 1) Yükselen ıslık
        const osc = ctx.createOscillator();
        const oscGain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(340 * pitchScale, start);
        osc.frequency.exponentialRampToValueAtTime(1450 * pitchScale, start + 0.42);
        oscGain.gain.setValueAtTime(0.001, start);
        oscGain.gain.linearRampToValueAtTime(0.06, start + 0.14);
        oscGain.gain.exponentialRampToValueAtTime(0.001, start + 0.46);
        osc.connect(oscGain);
        oscGain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.48);

        // 2) Patlama (düşük tok bom + bant filtreli gürültü)
        const boomAt = start + 0.45;
        const boomOsc = ctx.createOscillator();
        const boomGain = ctx.createGain();
        boomOsc.type = 'triangle';
        boomOsc.frequency.setValueAtTime(125 * pitchScale, boomAt);
        boomOsc.frequency.exponentialRampToValueAtTime(38, boomAt + 0.35);
        boomGain.gain.setValueAtTime(0.28, boomAt);
        boomGain.gain.exponentialRampToValueAtTime(0.001, boomAt + 0.42);
        boomOsc.connect(boomGain);
        boomGain.connect(ctx.destination);
        boomOsc.start(boomAt);
        boomOsc.stop(boomAt + 0.44);

        const bufLen = Math.max(1, Math.floor(ctx.sampleRate * 0.85));
        const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
        const data = noiseBuf.getChannelData(0);
        for (let i = 0; i < bufLen; i++) {
            data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufLen, 1.8);
        }
        const noise = ctx.createBufferSource();
        noise.buffer = noiseBuf;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1100 * pitchScale, boomAt);
        filter.Q.setValueAtTime(0.8, boomAt);
        const noiseGain = ctx.createGain();
        noiseGain.gain.setValueAtTime(0.24, boomAt);
        noiseGain.gain.exponentialRampToValueAtTime(0.001, boomAt + 0.85);
        noise.connect(filter);
        filter.connect(noiseGain);
        noiseGain.connect(ctx.destination);
        noise.start(boomAt);
        noise.stop(boomAt + 0.87);

        // 3) Kıvılcım çıtırtıları
        for (let k = 0; k < 5; k++) {
            const popAt = boomAt + 0.16 + k * 0.11 + Math.random() * 0.05;
            const pLen = Math.max(1, Math.floor(ctx.sampleRate * 0.05));
            const pBuf = ctx.createBuffer(1, pLen, ctx.sampleRate);
            const pData = pBuf.getChannelData(0);
            for (let j = 0; j < pLen; j++) {
                pData[j] = (Math.random() * 2 - 1) * (1 - j / pLen);
            }
            const pSrc = ctx.createBufferSource();
            pSrc.buffer = pBuf;
            const pFilt = ctx.createBiquadFilter();
            pFilt.type = 'highpass';
            pFilt.frequency.setValueAtTime(2800 + Math.random() * 1600, popAt);
            const pGain = ctx.createGain();
            pGain.gain.setValueAtTime(0.1, popAt);
            pGain.gain.exponentialRampToValueAtTime(0.001, popAt + 0.05);
            pSrc.connect(pFilt);
            pFilt.connect(pGain);
            pGain.connect(ctx.destination);
            pSrc.start(popAt);
            pSrc.stop(popAt + 0.055);
        }
    } catch {
        // Ses donanımı veya autoplay kısıtı varsa sessiz devam et
    }
}

/**
 * 01.01.2027 (Türkiye saati) günü her cihazda yalnızca ilk açılışta 15 sn görünür,
 * ardından otomatik kapanıp hiçbir iz/zamanlayıcı/DOM bırakmadan vitrini eski düzeninde sürdürür.
 * WebView 74 uyumu için inset:, clamp() ve flex gap kullanılmaz.
 */
const NewYear2027Popup: React.FC = () => {
    const [phase, setPhase] = useState<'hidden' | 'open' | 'closing'>('hidden');
    const [secondsLeft, setSecondsLeft] = useState<number>(15);
    const hasTriggeredRef = useRef(false);
    const isClosingRef = useRef(false);
    const audioCtxRef = useRef<AudioContext | null>(null);
    const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
    const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const cleanupAudioAndTimers = useCallback(() => {
        while (timersRef.current.length > 0) {
            const t = timersRef.current.pop();
            if (t !== undefined) clearTimeout(t);
        }
        if (intervalRef.current !== null) {
            clearInterval(intervalRef.current);
            intervalRef.current = null;
        }
        if (audioCtxRef.current) {
            const ctx = audioCtxRef.current;
            audioCtxRef.current = null;
            try {
                if (typeof ctx.close === 'function' && ctx.state !== 'closed') {
                    void ctx.close().catch(() => {});
                }
            } catch {
                // Yoksay
            }
        }
    }, []);

    const closePopup = useCallback(() => {
        if (isClosingRef.current) return;
        isClosingRef.current = true;
        cleanupAudioAndTimers();
        setPhase('closing');
        const fadeTimer = setTimeout(() => {
            setPhase('hidden');
        }, FADE_OUT_MS);
        timersRef.current.push(fadeTimer);
    }, [cleanupAudioAndTimers]);

    useEffect(() => {
        if (hasTriggeredRef.current || hasAlreadyBeenSeen()) {
            return undefined;
        }

        const startShow = () => {
            if (hasTriggeredRef.current || hasAlreadyBeenSeen()) return;
            hasTriggeredRef.current = true;
            isClosingRef.current = false;
            markSeenSafely();
            setSecondsLeft(15);
            setPhase('open');

            // Havai fişek ses efekti (Web Audio API — harici dosya gerektirmez, autoplay engeline dayanıklıdır)
            try {
                const win = window as unknown as {
                    AudioContext?: typeof AudioContext;
                    webkitAudioContext?: typeof AudioContext;
                };
                const Ctx = win.AudioContext || win.webkitAudioContext;
                if (Ctx) {
                    const ctx = new Ctx();
                    audioCtxRef.current = ctx;
                    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
                        void ctx.resume().catch(() => {});
                    }
                    playSingleFireworkBurst(ctx, 0.05, 1.0);
                    timersRef.current.push(setTimeout(() => {
                        if (audioCtxRef.current) playSingleFireworkBurst(audioCtxRef.current, 0, 1.18);
                    }, 1200));
                    timersRef.current.push(setTimeout(() => {
                        if (audioCtxRef.current) playSingleFireworkBurst(audioCtxRef.current, 0, 0.92);
                    }, 2500));
                    timersRef.current.push(setTimeout(() => {
                        if (audioCtxRef.current) playSingleFireworkBurst(audioCtxRef.current, 0, 1.14);
                    }, 5700));
                    timersRef.current.push(setTimeout(() => {
                        if (audioCtxRef.current) playSingleFireworkBurst(audioCtxRef.current, 0, 1.24);
                    }, 6850));
                }
            } catch {
                // Eski TV veya sessiz modda sessizce geç
            }

            let left = 15;
            intervalRef.current = setInterval(() => {
                left -= 1;
                if (left <= 0) {
                    closePopup();
                } else {
                    setSecondsLeft(left);
                }
            }, 1000);

            timersRef.current.push(setTimeout(() => {
                closePopup();
            }, DISPLAY_DURATION_MS));
        };

        const initialDate = getTurkeyDateKey();
        if (initialDate === TARGET_TURKEY_DATE) {
            startShow();
            return cleanupAudioAndTimers;
        }
        // Hedef tarih geçtiyse hiçbir zamanlayıcı başlatma (2027-01-02 ve sonrası sıfır yük)
        if (initialDate > TARGET_TURKEY_DATE) {
            return undefined;
        }

        // Pil bitik / 1970 saatli TV'lerde sunucu saati senkronlanana kadar en fazla 1 dk kontrol et
        let checks = 0;
        const recheckTimer = setInterval(() => {
            checks += 1;
            const d = getTurkeyDateKey();
            if (d === TARGET_TURKEY_DATE) {
                clearInterval(recheckTimer);
                startShow();
            } else if (d > TARGET_TURKEY_DATE || checks >= MAX_CLOCK_RECHECKS) {
                clearInterval(recheckTimer);
            }
        }, CLOCK_RECHECK_MS);

        return () => {
            clearInterval(recheckTimer);
            cleanupAudioAndTimers();
        };
    }, [cleanupAudioAndTimers, closePopup]);

    if (phase === 'hidden') return null;

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Hoşgeldin 2027 Mutlu Yıllar"
            onClick={closePopup}
            style={{
                position: 'fixed',
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                zIndex: 9990,
                background: 'rgba(5, 8, 16, 0.72)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '24px',
                cursor: 'pointer',
                opacity: phase === 'closing' ? 0 : 1,
                transition: 'opacity 0.35s ease',
            }}
        >
            <style>{`
                @keyframes kurmatikNy27In {
                    0% { opacity: 0; transform: scale(0.93); }
                    100% { opacity: 1; transform: scale(1); }
                }
                @keyframes kurmatikNy27Bar {
                    0% { transform: scaleX(1); }
                    100% { transform: scaleX(0); }
                }
                @keyframes kurmatikNy27Sparkle {
                    0%, 100% { opacity: 0.5; }
                    50% { opacity: 1; }
                }
                .kurmatik-ny27-card {
                    animation: kurmatikNy27In 0.42s ease-out forwards;
                    padding: 44px 56px 40px;
                    max-width: 720px;
                }
                .kurmatik-ny27-title {
                    font-size: 46px;
                }
                .kurmatik-ny27-org {
                    font-size: 22px;
                }
                @media (max-width: 768px) {
                    .kurmatik-ny27-card {
                        padding: 28px 24px 26px;
                        max-width: 94%;
                    }
                    .kurmatik-ny27-title {
                        font-size: 28px;
                    }
                    .kurmatik-ny27-org {
                        font-size: 16px;
                    }
                }
            `}</style>
            <div
                className="kurmatik-ny27-card"
                style={{
                    position: 'relative',
                    width: '100%',
                    borderRadius: '20px',
                    overflow: 'hidden',
                    textAlign: 'center',
                    background: 'linear-gradient(180deg, rgba(28, 36, 62, 0.98) 0%, rgba(11, 16, 30, 0.98) 60%, #070b14 100%)',
                    border: '2px solid rgba(245, 213, 110, 0.8)',
                    boxShadow: '0 28px 80px rgba(0, 0, 0, 0.82), 0 0 42px rgba(212, 167, 49, 0.24)',
                }}
            >
                <div
                    aria-hidden="true"
                    style={{
                        position: 'absolute',
                        top: '18px',
                        left: '22px',
                        fontSize: '26px',
                        animation: 'kurmatikNy27Sparkle 2.4s ease-in-out infinite',
                    }}
                >
                    ✨
                </div>
                <div
                    aria-hidden="true"
                    style={{
                        position: 'absolute',
                        top: '18px',
                        right: '22px',
                        fontSize: '26px',
                        animation: 'kurmatikNy27Sparkle 2.4s ease-in-out 0.8s infinite',
                    }}
                >
                    ✨
                </div>
                <div
                    aria-hidden="true"
                    style={{
                        position: 'absolute',
                        bottom: '26px',
                        left: '24px',
                        fontSize: '22px',
                        animation: 'kurmatikNy27Sparkle 2.4s ease-in-out 1.2s infinite',
                    }}
                >
                    🎊
                </div>
                <div
                    aria-hidden="true"
                    style={{
                        position: 'absolute',
                        bottom: '26px',
                        right: '24px',
                        fontSize: '22px',
                        animation: 'kurmatikNy27Sparkle 2.4s ease-in-out 0.4s infinite',
                    }}
                >
                    🎉
                </div>

                <div
                    style={{
                        display: 'inline-block',
                        padding: '5px 18px',
                        borderRadius: '999px',
                        marginBottom: '18px',
                        background: 'rgba(212, 167, 49, 0.16)',
                        border: '1px solid rgba(245, 213, 110, 0.55)',
                        color: '#F5D56E',
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: '15px',
                        fontWeight: 800,
                        letterSpacing: '3px',
                    }}
                >
                    ★ 2027 ★
                </div>

                <h1
                    className="kurmatik-ny27-title"
                    style={{
                        margin: 0,
                        fontFamily: "'Playfair Display', Georgia, 'Times New Roman', serif",
                        fontWeight: 800,
                        lineHeight: 1.2,
                        color: '#F5D56E',
                        letterSpacing: '1px',
                    }}
                >
                    HOŞGELDİN 2027
                    <br />
                    <span style={{ color: '#FFFFFF' }}>MUTLU YILLAR ❤️</span>
                </h1>

                <div
                    style={{
                        width: '260px',
                        maxWidth: '75%',
                        height: '2px',
                        margin: '22px auto',
                        background: 'linear-gradient(90deg, rgba(245,213,110,0) 0%, #F5D56E 50%, rgba(245,213,110,0) 100%)',
                    }}
                />

                <p
                    className="kurmatik-ny27-org"
                    style={{
                        margin: 0,
                        fontWeight: 700,
                        color: '#E5BC4A',
                        textTransform: 'uppercase',
                        letterSpacing: '2.5px',
                    }}
                >
                    Soma Kuyumcular Derneği
                </p>

                <div
                    style={{
                        marginTop: '18px',
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: '13px',
                        fontWeight: 600,
                        color: 'rgba(203, 213, 225, 0.78)',
                    }}
                >
                    {secondsLeft} sn sonra otomatik kapanacak
                </div>

                <div
                    style={{
                        position: 'absolute',
                        left: 0,
                        right: 0,
                        bottom: 0,
                        height: '6px',
                        background: 'rgba(255, 255, 255, 0.08)',
                    }}
                >
                    <div
                        style={{
                            width: '100%',
                            height: '100%',
                            background: 'linear-gradient(90deg, #D4A731 0%, #F5D56E 50%, #D4A731 100%)',
                            transformOrigin: 'left center',
                            animation: `kurmatikNy27Bar ${DISPLAY_DURATION_MS / 1000}s linear forwards`,
                        }}
                    />
                </div>
            </div>
        </div>
    );
};

export default NewYear2027Popup;
