import React, { useState, useEffect } from 'react';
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

// Saniyede/dakikada bir 60 kadran çizgisinin ve radialGradient'in yeniden uzlaştırılmasını ve Skia Ganesh FBO
// yeniden pikselleştirilmesini sıfırlamak için statik kadran ayrı bir <svg> katmanıdır.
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

const Clock: React.FC = React.memo(() => {
    const [nowMs, setNowMs] = useState<number>(() => getSyncedNowMs());
    const isNativeTv = typeof window !== 'undefined' && Boolean(window.KurmatikAndroidUpdater);

    useEffect(() => {
        const unsub = subscribeClockSync(() => {
            setNowMs(getSyncedNowMs());
        });
        return () => {
            unsub();
        };
    }, []);

    // 7/24 Sabit TV Koruması (QR altyapısı kaldırıldı — saat kesintisiz ekranda kalır):
    // - Android TV'de (isNativeTv=true) 1 Hz saniye ibresi yerine tam dakika başı hizalı HH:MM çalışır
    //   (86.400 yerine günde yalnızca ~1.440 yeniden boyama = %98,3 daha az ekran yenilemesi!).
    // - Web/PC'de saniyeli (HH:MM:SS) saat sürekli görünür.
    useEffect(() => {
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
    }, [isNativeTv]);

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
            <div className="clock-inner-scale" style={{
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
        </div>
    );
});

export default Clock;
