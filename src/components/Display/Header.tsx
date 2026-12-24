import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useExchange } from '../../hooks/useExchange';
import { useOptionalShowcaseCore, type ShowcaseCoreValue } from '../../context/ShowcaseContexts';
import {
    formatTurkeyDateDots,
    formatTurkeyTimeHMS,
    getSyncedNowMs,
    subscribeClockSync,
} from '../../utils/turkeyClock';

interface HeaderProps {
    shopName?: string;
    bannerText?: string;
    onLogoClick?: () => void;
}

const HeaderLegacyBridge: React.FC<HeaderProps> = (props) => {
    const ctx = useExchange();
    return <HeaderView {...props} core={ctx} />;
};

const Header: React.FC<HeaderProps> = (props) => {
    const core = useOptionalShowcaseCore();
    if (core) {
        return <HeaderView {...props} core={core} />;
    }
    return <HeaderLegacyBridge {...props} />;
};

const HeaderView: React.FC<HeaderProps & { core: ShowcaseCoreValue }> = React.memo(({ bannerText, onLogoClick, core }) => {
    const { isOffline, isStaleOrOffline, lastUpdated, currentUser, displaySettings } = core;
    const navigate = useNavigate();
    const [currentDateStr, setCurrentDateStr] = useState<string>(() => formatTurkeyDateDots(getSyncedNowMs()));

    // 7/24 Stabilizasyon (Madde 5): Mükerrer ağ isteği atmadan yalnızca gece 00:00 gün dönümünde veya saat farkı güncellendiğinde render et!
    useEffect(() => {
        const refreshDateIfChanged = () => {
            const nextDate = formatTurkeyDateDots(getSyncedNowMs());
            setCurrentDateStr((prev) => (prev === nextDate ? prev : nextDate));
        };
        const unsub = subscribeClockSync(refreshDateIfChanged);
        const tick = setInterval(refreshDateIfChanged, 60_000);
        return () => {
            unsub();
            clearInterval(tick);
        };
    }, []);

    const handleLogoActivate = () => {
        if (onLogoClick) {
            onLogoClick();
            return;
        }
        if (currentUser) {
            navigate(currentUser.role === 'Admin' || currentUser.role === 'Yönetici' ? '/admin' : '/panel');
        } else {
            navigate('/login');
        }
    };

    const rawBannerText =
        (bannerText ?? displaySettings?.scrollingText ?? '').trim() ||
        'Soma Sarraf ve Kuyumcular Derneği Tavsiye edilen perakende satış fiyatlarıdır.';
    const resolvedBannerText = rawBannerText.toLocaleUpperCase('tr-TR');
    // Çok uzun özel metin girilirse taşmaması için otomatik karakter uzunluğu katsayısı
    const textLen = resolvedBannerText.length;
    const lenScale = textLen > 85 ? Math.max(0.66, Number((85 / textLen).toFixed(3))) : 1;

    return (
        <div className="display-header" style={{
            flexShrink: 0,
            minHeight: 'clamp(42px, min(7vh, 5.2vw), 68px)',
            padding: 'clamp(4px, 0.6vh, 8px) clamp(10px, 1.2vw, 18px)',
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 'clamp(8px, 1.3vw, 22px)',
            position: 'relative',
            background: 'linear-gradient(180deg, rgba(30, 36, 58, 0.96), rgba(12, 17, 34, 0.99))',
            borderBottom: '1.5px solid rgba(212, 167, 49, 0.42)',
        }}>
            {/* Sol üst Kurmatik logosu (Flex akışında — merkez yazıyla asla üst üste binmez) */}
            <button
                type="button"
                onClick={handleLogoActivate}
                aria-label="Kullanıcı Girişi"
                className="header-logo-btn"
                style={{
                    flexShrink: 0,
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    margin: 0,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    zIndex: 5,
                    WebkitTapHighlightColor: 'transparent',
                }}
            >
                <img
                    src="./Kurmatiklogo_256.png"
                    alt="Kurmatik Logo"
                    className="header-logo"
                    style={{
                        height: 'clamp(28px, min(5.2vh, 3.6vw), 50px)',
                        width: 'auto',
                        borderRadius: '7px',
                        objectFit: 'contain',
                        display: 'block',
                        boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
                    }}
                />
            </button>

            {/* Üst Banner Merkez Metni: Esnek kalan alana (cqw + vw + vh) göre otomatik büyüyüp küçülür, asla patlamaz */}
            <div className="header-center-group" style={{
                flex: 1,
                minWidth: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '0 clamp(4px, 0.6vw, 12px)',
            }}>
                <div
                    className="header-association-text"
                    style={{
                        fontFamily: "'Playfair Display', Georgia, 'Times New Roman', serif",
                        fontWeight: 700,
                        color: '#F5D56E',
                        letterSpacing: '0.3px',
                        textShadow: 'none',
                        lineHeight: 1.18,
                        margin: 0,
                        maxWidth: '100%',
                        textAlign: 'center',
                        overflowWrap: 'anywhere',
                        ['--hdr-len-scale' as string]: String(lenScale),
                    }}
                >
                    {resolvedBannerText}
                </div>
            </div>

            {/* Sağ Üst Köşe: Hem genişlik hem yüksekliğe duyarlı tamamen gölgesiz güncel tarih (+ varsa çevrimdışı rozeti) */}
            <div className="header-right-group" style={{
                flexShrink: 0,
                display: 'flex',
                alignItems: 'center',
                gap: 'clamp(6px, 0.8vw, 12px)',
                background: 'transparent',
                boxShadow: 'none',
                zIndex: 10,
            }}>
                {isStaleOrOffline && (
                    <div className="header-offline-badge" style={{
                        background: 'rgba(245, 158, 11, 0.18)',
                        border: '1px solid #F59E0B',
                        color: '#FBBF24',
                        padding: '2px 8px',
                        borderRadius: '6px',
                        fontSize: 'clamp(8.5px, min(1.1vh, 1vw), 11px)',
                        fontWeight: 700,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: '1px',
                        animation: isOffline ? 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite' : 'none',
                        whiteSpace: 'nowrap',
                    }}>
                        <span>⚠ Piyasa Kapalı / Çevrimdışı</span>
                        <span style={{ fontSize: '9px', opacity: 0.9 }}>
                            Son kur: {formatTurkeyTimeHMS(lastUpdated.getTime())}
                        </span>
                    </div>
                )}

                <div
                    className="header-date"
                    aria-label="Güncel Tarih"
                    style={{
                        fontFamily: "'Playfair Display', Georgia, 'Times New Roman', serif",
                        fontSize: 'clamp(14px, min(2.55vw, 4.6vh), 46px)',
                        fontWeight: 900,
                        color: '#F5D56E',
                        letterSpacing: 'clamp(0.5px, 0.2vw, 3px)',
                        fontVariantNumeric: 'lining-nums tabular-nums',
                        textShadow: 'none',
                        boxShadow: 'none',
                        background: 'transparent',
                        filter: 'none',
                        lineHeight: 0.98,
                        margin: 0,
                        whiteSpace: 'nowrap',
                        userSelect: 'none',
                    }}
                >
                    {currentDateStr}
                </div>
            </div>

            <style>{`
                @keyframes pulse {
                    0%, 100% { opacity: 1; }
                    50% { opacity: 0.5; }
                }
            `}</style>
        </div>
    );
});

export default React.memo(Header);
