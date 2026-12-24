import React, { useState, useEffect, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { useExchange } from '../../hooks/useExchange';

const DAYS_TR = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const MONTHS_TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];

// Türkiye 2016'dan beri yıl boyu kalıcı olarak UTC+3 (Europe/Istanbul) saat dilimindedir.
// Android TV emülatörü veya ayarlanmamış TV Box cihazları UTC+0'da kalsa bile her zaman gerçek Türkiye saatini üretir.
const TURKEY_UTC_OFFSET_MS = 3 * 60 * 60 * 1000;

function getTurkeyTimeParts(epochMs: number) {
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

// 08:00-20:00 (43.200 sn) boyunca her saniye 60 DOM düğümü yeniden tahsis edilmesini önler
const CLOCK_MARKERS = Array.from({ length: 60 }, (_, i) => (
    <div
        key={i}
        style={{
            position: 'absolute',
            top: '8px',
            left: '50%',
            transformOrigin: '0 67px',
            width: i % 5 === 0 ? '3px' : '2px',
            height: i % 5 === 0 ? '14px' : '10px',
            background: i % 5 === 0 ? 'rgba(212, 167, 49, 0.75)' : 'rgba(212, 167, 49, 0.38)',
            marginLeft: i % 5 === 0 ? '-1.5px' : '-1px',
            transform: `rotate(${i * 6}deg)`
        }}
    />
));

const Clock: React.FC = () => {
    const { displaySettings } = useExchange();
    const serverOffsetMsRef = useRef<number>(0);
    const [nowMs, setNowMs] = useState<number>(() => Date.now());
    const [showingClock, setShowingClock] = useState(true);

    // Yalnızca geçerli http:// veya https:// QR adresi tanımlanmışsa saat <-> QR dönüşümü yap (SEC-09)
    const rawQr = displaySettings?.qrUrl?.trim() || '';
    const hasValidQr = /^https?:\/\/[^\s]+$/i.test(rawQr);
    const qrUrlToDisplay = rawQr.length > 500 ? rawQr.slice(0, 500) : rawQr;
    const effectiveShowClock = !hasValidQr || showingClock;

    // Cihazın kendi sistem saati yanlış ayarlanmış olsa bile sunucu HTTP Date başlığından gerçek zaman farkını senkronize et
    useEffect(() => {
        const isTestMode = Boolean(import.meta.env.VITEST || import.meta.env.MODE === 'test');
        if (isTestMode || typeof fetch !== 'function') return;

        let cancelled = false;
        const syncServerClock = async () => {
            try {
                const probeUrl = `https://kurmatik.net/indir/android-latest.json?clock=${Date.now()}`;
                const t0 = Date.now();
                const res = await fetch(probeUrl, { method: 'HEAD', cache: 'no-store' });
                const t1 = Date.now();
                const dateHeader = res.headers.get('Date') || res.headers.get('date');
                if (!dateHeader || cancelled) return;

                const serverEpoch = Date.parse(dateHeader);
                if (!Number.isFinite(serverEpoch)) return;

                const midpointLocal = (t0 + t1) / 2;
                const drift = serverEpoch - midpointLocal;
                // Yalnızca cihaz saati > 10 saniye kaymışsa düzelt (HTTP Date saniye çözünürlüğündedir)
                serverOffsetMsRef.current = Math.abs(drift) > 10_000 ? drift : 0;
                setNowMs(Date.now() + serverOffsetMsRef.current);
            } catch {
                // Çevrimdışıysa yerel saat + Türkiye UTC+3 dilimiyle kesintisiz çalışmaya devam et
            }
        };

        syncServerClock();
        const syncInterval = setInterval(syncServerClock, 15 * 60_000);
        return () => {
            cancelled = true;
            clearInterval(syncInterval);
        };
    }, []);

    useEffect(() => {
        const timer = setInterval(() => {
            setNowMs(Date.now() + serverOffsetMsRef.current);
        }, 1000);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        if (!hasValidQr) return;
        const viewTimer = setInterval(() => {
            setShowingClock(prev => !prev);
        }, 30000);
        return () => clearInterval(viewTimer);
    }, [hasValidQr]);

    const { hours, minutes, seconds, dayOfWeek, dayOfMonth, month } = getTurkeyTimeParts(nowMs);

    const secondDeg = (seconds / 60) * 360;
    const minuteDeg = ((minutes + seconds / 60) / 60) * 360;
    const hourDeg = ((hours % 12 + minutes / 60) / 12) * 360;

    return (
        <div className="clock-card" style={{
            background: 'linear-gradient(145deg, rgba(20, 28, 50, 0.86), rgba(13, 18, 36, 0.95))',
            borderRadius: '10px',
            border: '1px solid rgba(212, 167, 49, 0.22)',
            padding: 'clamp(10px, 1.6vh, 18px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            flex: 1,
            position: 'relative',
            overflow: 'hidden',
            minHeight: 'clamp(175px, 27vh, 240px)'
        }}>
            {/* Clock View */}
            <div className="clock-inner-scale" style={{
                transition: 'opacity 0.5s ease-in-out, transform 0.5s ease-in-out',
                opacity: effectiveShowClock ? 1 : 0,
                transform: effectiveShowClock ? 'scale(1)' : 'scale(0.95)',
                position: effectiveShowClock ? 'relative' : 'absolute',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                pointerEvents: effectiveShowClock ? 'auto' : 'none'
            }}>
                {/* Analog Clock */}
                <div style={{
                    width: '150px',
                    height: '150px',
                    borderRadius: '50%',
                    background: 'radial-gradient(circle at 40% 35%, #1E2645, #0F1428)',
                    border: '3px solid rgba(212, 167, 49, 0.35)',
                    position: 'relative',
                    boxShadow: '0 0 30px rgba(212, 167, 49, 0.08), inset 0 0 20px rgba(0,0,0,0.3)'
                }}>
                    <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
                        {CLOCK_MARKERS}
                    </div>

                    {/* Hour hand */}
                    <div style={{
                        position: 'absolute',
                        bottom: '50%',
                        left: '50%',
                        transformOrigin: 'bottom center',
                        borderRadius: '4px',
                        width: '4px',
                        height: '36px',
                        background: '#E8D9A8',
                        marginLeft: '-2px',
                        transform: `rotate(${hourDeg}deg)`
                    }} />

                    {/* Minute hand */}
                    <div style={{
                        position: 'absolute',
                        bottom: '50%',
                        left: '50%',
                        transformOrigin: 'bottom center',
                        borderRadius: '4px',
                        width: '3px',
                        height: '50px',
                        background: '#C8D4E8',
                        marginLeft: '-1.5px',
                        transform: `rotate(${minuteDeg}deg)`
                    }} />

                    {/* Second hand */}
                    <div style={{
                        position: 'absolute',
                        bottom: '50%',
                        left: '50%',
                        transformOrigin: 'bottom center',
                        borderRadius: '4px',
                        width: '1.5px',
                        height: '55px',
                        background: '#EF4444',
                        marginLeft: '-0.75px',
                        transform: `rotate(${secondDeg}deg)`
                    }} />

                    {/* Center dot */}
                    <div style={{
                        position: 'absolute',
                        top: '50%',
                        left: '50%',
                        transform: 'translate(-50%, -50%)',
                        width: '10px',
                        height: '10px',
                        background: '#F5D56E',
                        borderRadius: '50%',
                        zIndex: 10
                    }} />
                </div>

                {/* Digital time (Türkiye UTC+3) */}
                <div className="clock-digital-time" style={{
                    marginTop: 'clamp(6px, 1.1vh, 12px)',
                    fontFamily: "'JetBrains Mono', monospace",
                    fontSize: 'clamp(20px, 2.6vh, 26px)',
                    fontWeight: 700,
                    color: '#F5D56E',
                    letterSpacing: '2px',
                    lineHeight: 1.15,
                }}>
                    {[hours, minutes, seconds].map(v => String(v).padStart(2, '0')).join(':')}
                </div>

                {/* Digital date & day */}
                <div style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: '12px',
                    fontWeight: 600,
                    color: '#94A3B8',
                    marginTop: '3px',
                    letterSpacing: '0.4px',
                }}>
                    {dayOfMonth} {MONTHS_TR[month]} {DAYS_TR[dayOfWeek]}
                </div>
            </div>

            {/* QR Code View (yalnızca geçerli dükkan QR linki girilmişse render edilir) */}
            {hasValidQr && (
                <div style={{
                    transition: 'opacity 0.5s ease-in-out, transform 0.5s ease-in-out',
                    opacity: effectiveShowClock ? 0 : 1,
                    transform: effectiveShowClock ? 'scale(0.95)' : 'scale(1)',
                    position: effectiveShowClock ? 'absolute' : 'relative',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    pointerEvents: effectiveShowClock ? 'none' : 'auto',
                    top: 0, left: 0, right: 0, bottom: 0,
                }}>
                    <div style={{
                        background: '#fff',
                        padding: '8px',
                        borderRadius: '8px',
                        marginBottom: '12px',
                        boxShadow: '0 4px 15px rgba(0,0,0,0.3)'
                    }}>
                        <QRCodeSVG
                            value={qrUrlToDisplay}
                            size={128}
                            level="M"
                            includeMargin={false}
                        />
                    </div>
                    <div style={{
                        fontSize: '14px',
                        color: '#F5D56E',
                        fontWeight: 700,
                        textAlign: 'center',
                        lineHeight: '1.35',
                        letterSpacing: '0.5px',
                        textTransform: 'uppercase'
                    }}>
                        Bizi Telefondan<br />Takip Edin
                    </div>
                </div>
            )}
        </div>
    );
};

export default Clock;
