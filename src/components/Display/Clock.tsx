import React, { useState, useEffect } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { useExchange } from '../../hooks/useExchange';
import { useOptionalShowcaseCore } from '../../context/ShowcaseContexts';
import { normalizeQrUrl } from '../../utils/priceGuard';
import {
    getSyncedNowMs,
    getTurkeyTimeParts,
    subscribeClockSync,
} from '../../utils/turkeyClock';

const DAYS_TR = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const MONTHS_TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];

// Saf vektörel (SVG) 60 kadran çizgisi — r=98 dış çembere sıfır boşlukla tam oturur
const SVG_CLOCK_TICKS = Array.from({ length: 60 }, (_, i) => {
    const isMajor = i % 5 === 0;
    return (
        <line
            key={i}
            x1="100"
            y1={isMajor ? '6' : '8'}
            x2="100"
            y2={isMajor ? '23' : '17'}
            stroke={isMajor ? 'rgba(212, 167, 49, 0.86)' : 'rgba(212, 167, 49, 0.4)'}
            strokeWidth={isMajor ? '3.4' : '1.9'}
            strokeLinecap="round"
            transform={`rotate(${i * 6} 100 100)`}
        />
    );
});

// Saniyede bir 60 kadran çizgisinin ve radialGradient'in yeniden uzlaştırılmasını ve Skia Ganesh FBO
// yeniden pikselleştirilmesini (günde 86.400 kez!) sıfırlamak için statik kadran ayrı bir <svg> katmanıdır.
const StaticClockDialSvg = React.memo(() => (
    <svg
        viewBox="0 0 200 200"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
        style={{
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            width: '100%',
            height: '100%',
            display: 'block',
            pointerEvents: 'none',
        }}
    >
        <defs>
            <radialGradient id="kurmatikClockFace" cx="40%" cy="35%" r="65%">
                <stop offset="0%" stopColor="#1E2645" />
                <stop offset="100%" stopColor="#0E1326" />
            </radialGradient>
        </defs>
        <circle
            cx="100"
            cy="100"
            r="98"
            fill="url(#kurmatikClockFace)"
            stroke="rgba(212, 167, 49, 0.46)"
            strokeWidth="3.6"
        />
        {SVG_CLOCK_TICKS}
    </svg>
));

// 7/24 Stabilizasyon: Chromium <88 (Android 8-10 TV WebView) sürümlerinde aspectRatio eksikliğinden
// kaynaklanan tam genişlik beyaz kutu flaşını önler; #F8FAFC yumuşak kırık beyaz zemin (>16:1 kontrast)
// agresif dinamik arka aydınlatmalı TV panellerinde parlaklık çökmesini (kararma) sıfırlar!
const FrozenQrCodeMatrix = React.memo(({ value }: { value: string }) => (
    <svg
        viewBox="0 0 280 280"
        preserveAspectRatio="xMidYMid meet"
        style={{ width: '100%', height: '100%', display: 'block' }}
    >
        <rect x="0" y="0" width="280" height="280" rx="14" ry="14" fill="#F8FAFC" />
        <g transform="translate(12, 12)">
            <QRCodeSVG
                value={value}
                size={256}
                bgColor="#F8FAFC"
                fgColor="#000000"
                level="M"
                includeMargin={false}
            />
        </g>
    </svg>
));

const ClockLegacyBridge: React.FC = () => {
    const { displaySettings } = useExchange();
    return <ClockView qrUrl={displaySettings?.qrUrl} />;
};

const Clock: React.FC = () => {
    const core = useOptionalShowcaseCore();
    if (core) {
        return <ClockView qrUrl={core.displaySettings?.qrUrl} />;
    }
    return <ClockLegacyBridge />;
};

const ClockView: React.FC<{ qrUrl?: string }> = React.memo(({ qrUrl }) => {
    const [nowMs, setNowMs] = useState<number>(() => getSyncedNowMs());
    const [showingClock, setShowingClock] = useState(true);
    const isNativeTv = typeof window !== 'undefined' && Boolean(window.KurmatikAndroidUpdater);

    // Tüm kullanıcılar için varsayılan QR adresi https://www.kurmatik.net; manuel değiştirildiğinde özel link gösterilir (SEC-09)
    const rawQr = normalizeQrUrl(qrUrl, true);
    const hasValidQr = /^https?:\/\/[^\s]+$/i.test(rawQr);
    const qrUrlToDisplay = rawQr.length > 500 ? rawQr.slice(0, 500) : rawQr;
    const effectiveShowClock = !hasValidQr || showingClock;

    useEffect(() => {
        const unsub = subscribeClockSync(() => {
            setNowMs(getSyncedNowMs());
        });
        return () => {
            unsub();
        };
    }, []);

    // 7/24 Sabit TV Koruması:
    // - Android TV'de (isNativeTv=true) 1 Hz saniye ibresi yerine tam dakika başı hizalı HH:MM çalışır
    //   (86.400 yerine günde yalnızca ~1.440 yeniden boyama = %98,3 daha az ekran yenilemesi!).
    // - Saat <-> QR geçişi de aynı 60 sn ritmine hizalanır; ekran her dakikanın 59.9 saniyesinde %100 sabit kalır.
    useEffect(() => {
        if (!effectiveShowClock) return;
        if (!isNativeTv) {
            const timer = setInterval(() => {
                setNowMs(getSyncedNowMs());
            }, 1000);
            return () => clearInterval(timer);
        }

        let cancelled = false;
        let minuteTimer: ReturnType<typeof setTimeout> | null = null;
        const scheduleNextMinute = () => {
            if (cancelled) return;
            const current = getSyncedNowMs();
            const msIntoMinute = ((current % 60_000) + 60_000) % 60_000;
            const delayMs = Math.max(250, 60_000 - msIntoMinute + 150);
            minuteTimer = setTimeout(() => {
                if (cancelled) return;
                setNowMs(getSyncedNowMs());
                scheduleNextMinute();
            }, delayMs);
        };
        scheduleNextMinute();
        return () => {
            cancelled = true;
            if (minuteTimer) clearTimeout(minuteTimer);
        };
    }, [effectiveShowClock, isNativeTv]);

    useEffect(() => {
        if (!hasValidQr) return;
        const togglePeriodMs = isNativeTv ? 60_000 : 30_000;
        const viewTimer = setInterval(() => {
            setShowingClock((prev) => {
                const next = !prev;
                if (next) {
                    setNowMs(getSyncedNowMs());
                }
                return next;
            });
        }, togglePeriodMs);
        return () => clearInterval(viewTimer);
    }, [hasValidQr, isNativeTv]);

    const { hours, minutes, seconds, dayOfWeek, dayOfMonth, month } = getTurkeyTimeParts(nowMs);

    const secondDeg = (seconds / 60) * 360;
    const minuteDeg = (isNativeTv ? minutes / 60 : (minutes + seconds / 60) / 60) * 360;
    const hourDeg = ((hours % 12 + minutes / 60) / 12) * 360;
    const digitalText = (isNativeTv ? [hours, minutes] : [hours, minutes, seconds])
        .map((v) => String(v).padStart(2, '0'))
        .join(':');

    return (
        <div className="clock-card" style={{
            background: 'linear-gradient(145deg, rgba(20, 28, 50, 0.9), rgba(13, 18, 36, 0.97))',
            borderRadius: '10px',
            border: '1px solid rgba(212, 167, 49, 0.28)',
            width: '100%',
            height: '100%',
            position: 'relative',
            overflow: 'hidden',
            boxSizing: 'border-box',
        }}>
            {/* Clock View — Sabit position:absolute (Chromium 60+ uyumlu top/right/bottom/left:0; TV'de FBO katman sıçramasız geçiş) */}
            <div className="clock-inner-scale" style={{
                transition: isNativeTv ? 'none' : 'opacity 0.4s ease-in-out',
                opacity: effectiveShowClock ? 1 : 0,
                visibility: isNativeTv ? (effectiveShowClock ? 'visible' : 'hidden') : 'visible',
                position: 'absolute',
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                padding: '6px',
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'space-between',
                width: '100%',
                height: '100%',
                minHeight: 0,
                gap: 'clamp(2px, 0.4vh, 4px)',
                pointerEvents: effectiveShowClock ? 'auto' : 'none',
            }}>
                <div style={{
                    flex: '1 1 0',
                    minHeight: 0,
                    width: '100%',
                    height: '100%',
                    position: 'relative',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                }}>
                    <StaticClockDialSvg />
                    <svg
                        viewBox="0 0 200 200"
                        preserveAspectRatio="xMidYMid meet"
                        style={{
                            position: 'relative',
                            width: '100%',
                            height: '100%',
                            display: 'block',
                        }}
                    >
                        {/* Akrep */}
                        <line
                            x1="100"
                            y1="100"
                            x2="100"
                            y2="49"
                            stroke="#E8D9A8"
                            strokeWidth="5.8"
                            strokeLinecap="round"
                            transform={`rotate(${hourDeg} 100 100)`}
                        />
                        {/* Yelkovan */}
                        <line
                            x1="100"
                            y1="100"
                            x2="100"
                            y2="29"
                            stroke="#C8D4E8"
                            strokeWidth="4"
                            strokeLinecap="round"
                            transform={`rotate(${minuteDeg} 100 100)`}
                        />
                        {/* Saniye (yalnızca Web/PC'de; Android TV 7/24 sabit ekran modunda 1 Hz çizim yapılmaz) */}
                        {!isNativeTv && (
                            <line
                                x1="100"
                                y1="113"
                                x2="100"
                                y2="23"
                                stroke="#EF4444"
                                strokeWidth="2.1"
                                strokeLinecap="round"
                                transform={`rotate(${secondDeg} 100 100)`}
                            />
                        )}
                        <circle cx="100" cy="100" r="6.8" fill="#F5D56E" />
                    </svg>
                </div>

                <div style={{
                    flexShrink: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '1px',
                    width: '100%',
                }}>
                    <div className="clock-digital-time" style={{
                        fontFamily: "'JetBrains Mono', monospace",
                        fontVariantNumeric: 'tabular-nums',
                        fontSize: 'clamp(14.5px, 2.25vh, 24px)',
                        fontWeight: 800,
                        color: '#F5D56E',
                        letterSpacing: '1.6px',
                        lineHeight: 1.05,
                    }}>
                        {digitalText}
                    </div>
                    <div style={{
                        fontFamily: "'DM Sans', sans-serif",
                        fontSize: 'clamp(9.5px, 1.2vh, 12.5px)',
                        fontWeight: 600,
                        color: '#94A3B8',
                        letterSpacing: '0.3px',
                        lineHeight: 1.1,
                    }}>
                        {dayOfMonth} {MONTHS_TR[month]} {DAYS_TR[dayOfWeek]}
                    </div>
                </div>
            </div>

            {/* QR Code View — Sabit position:absolute ve saf SVG ölçekleme ile her WebView sürümünde sıfır taşma */}
            {hasValidQr && (
                <div className="clock-qr-view" style={{
                    transition: isNativeTv ? 'none' : 'opacity 0.4s ease-in-out',
                    opacity: effectiveShowClock ? 0 : 1,
                    visibility: isNativeTv ? (effectiveShowClock ? 'hidden' : 'visible') : 'visible',
                    position: 'absolute',
                    top: 0,
                    right: 0,
                    bottom: 0,
                    left: 0,
                    padding: '6px',
                    boxSizing: 'border-box',
                    width: '100%',
                    height: '100%',
                    minHeight: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 'clamp(2px, 0.4vh, 4px)',
                    pointerEvents: effectiveShowClock ? 'none' : 'auto',
                }}>
                    <div style={{
                        flex: '1 1 0',
                        minHeight: 0,
                        width: '100%',
                        height: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}>
                        <FrozenQrCodeMatrix value={qrUrlToDisplay} />
                    </div>
                    <div style={{
                        flexShrink: 0,
                        fontSize: 'clamp(10px, 1.35vh, 13px)',
                        color: '#F5D56E',
                        fontWeight: 800,
                        textAlign: 'center',
                        lineHeight: 1.15,
                        letterSpacing: '0.6px',
                        textTransform: 'uppercase',
                        whiteSpace: 'nowrap',
                    }}>
                        Bizi Telefondan Takip Edin
                    </div>
                </div>
            )}
        </div>
    );
});

export default React.memo(Clock);
