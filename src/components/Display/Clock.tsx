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

// 7/24 Stabilizasyon (Madde 5): QR Kod SVG matrisini dondur — saniye ibresi hareket ettiğinde 256px QR matrisi ASLA yeniden hesaplanmaz!
const FrozenQrCodeMatrix = React.memo(({ value }: { value: string }) => (
    <QRCodeSVG
        value={value}
        size={256}
        level="M"
        includeMargin={false}
        style={{ width: '100%', height: '100%', display: 'block' }}
    />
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

    // Ekranda QR Kod açıkken (30 sn boyunca) görünmeyen saniye ibresini boşuna çizme (TV CPU/GPU tasarrufu)
    useEffect(() => {
        if (!effectiveShowClock) return;
        const timer = setInterval(() => {
            setNowMs(getSyncedNowMs());
        }, 1000);
        return () => {
            clearInterval(timer);
        };
    }, [effectiveShowClock]);

    useEffect(() => {
        if (!hasValidQr) return;
        const viewTimer = setInterval(() => {
            setShowingClock((prev) => {
                const next = !prev;
                if (next) {
                    setNowMs(getSyncedNowMs());
                }
                return next;
            });
        }, 30000);
        return () => clearInterval(viewTimer);
    }, [hasValidQr]);

    const { hours, minutes, seconds, dayOfWeek, dayOfMonth, month } = getTurkeyTimeParts(nowMs);

    const secondDeg = (seconds / 60) * 360;
    const minuteDeg = ((minutes + seconds / 60) / 60) * 360;
    const hourDeg = ((hours % 12 + minutes / 60) / 12) * 360;

    return (
        <div className="clock-card" style={{
            background: 'linear-gradient(145deg, rgba(20, 28, 50, 0.9), rgba(13, 18, 36, 0.97))',
            borderRadius: '10px',
            border: '1px solid rgba(212, 167, 49, 0.28)',
            padding: 'clamp(4px, 0.65vh, 7px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            width: '100%',
            height: '100%',
            position: 'relative',
            overflow: 'hidden',
            boxSizing: 'border-box',
        }}>
            {/* Clock View — Bulunduğu kareye kenarlarda boşluk bırakmadan tam oturur */}
            <div className="clock-inner-scale" style={{
                transition: 'opacity 0.4s ease-in-out',
                opacity: effectiveShowClock ? 1 : 0,
                position: effectiveShowClock ? 'relative' : 'absolute',
                inset: effectiveShowClock ? undefined : 0,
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
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                }}>
                    <svg
                        viewBox="0 0 200 200"
                        style={{
                            height: '100%',
                            width: 'auto',
                            maxWidth: '100%',
                            aspectRatio: '1 / 1',
                            display: 'block',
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
                        {/* Saniye */}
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
                        {[hours, minutes, seconds].map(v => String(v).padStart(2, '0')).join(':')}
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

            {/* QR Code View — Bulunduğu kareye kenarlarda boşluk kalmadan tam oturur */}
            {hasValidQr && (
                <div className="clock-qr-view" style={{
                    transition: 'opacity 0.4s ease-in-out',
                    opacity: effectiveShowClock ? 0 : 1,
                    position: effectiveShowClock ? 'absolute' : 'relative',
                    inset: effectiveShowClock ? 0 : undefined,
                    width: '100%',
                    height: '100%',
                    minHeight: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 'clamp(2px, 0.4vh, 4px)',
                    padding: effectiveShowClock ? 'clamp(4px, 0.65vh, 7px)' : 0,
                    boxSizing: 'border-box',
                    pointerEvents: effectiveShowClock ? 'none' : 'auto',
                }}>
                    <div style={{
                        flex: '1 1 0',
                        minHeight: 0,
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}>
                        <div style={{
                            height: '100%',
                            aspectRatio: '1 / 1',
                            maxWidth: '100%',
                            background: '#ffffff',
                            padding: 'clamp(5px, 0.8vh, 9px)',
                            borderRadius: '8px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            boxSizing: 'border-box',
                        }}>
                            <FrozenQrCodeMatrix value={qrUrlToDisplay} />
                        </div>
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
