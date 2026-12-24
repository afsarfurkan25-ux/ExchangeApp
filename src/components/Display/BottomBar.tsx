import React from 'react';
import Ticker from './Ticker';

interface BottomBarProps {
    hasValue?: string;
    hasChange?: string;
    onsValue?: string;
    onsChange?: string;
    isFullscreen?: boolean;
    onToggleFullscreen?: () => void;
    onOpenInfoPanel?: () => void;
}

const BottomBar: React.FC<BottomBarProps> = ({
    hasValue = '—',
    hasChange = '0.00',
    onsValue = '—',
    onsChange = '0.00',
    isFullscreen = false,
    onToggleFullscreen,
    onOpenInfoPanel,
}) => {
    // Native Android TV APK zaten kalıcı donanım tam ekran modunda çalışır
    const isNativeTvApk = typeof window !== 'undefined' && Boolean(window.KurmatikAndroidUpdater);

    const getChangeColor = (changeStr: string) => {
        const val = parseFloat(changeStr);
        if (isNaN(val) || val === 0) return '#C8D4E8';
        return val > 0 ? '#22C55E' : '#EF4444';
    };

    const getChangeBg = (changeStr: string) => {
        const val = parseFloat(changeStr);
        if (isNaN(val) || val === 0) return 'rgba(139, 151, 184, 0.1)';
        return val > 0 ? 'rgba(34, 197, 94, 0.1)' : 'rgba(239, 68, 68, 0.1)';
    };

    return (
        <div className="bottom-bar-wrapper" style={{
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            padding: 'clamp(3px, 0.5vh, 6px) 14px',
            background: 'linear-gradient(135deg, rgba(16, 23, 42, 0.97), rgba(9, 13, 24, 0.98))',
            borderTop: '1px solid rgba(212, 167, 49, 0.22)',
            gap: '14px',
            minHeight: 'clamp(28px, 4.2vh, 38px)',
        }}>
            {/* Mobil / Dar Ekranda Sağ Paneli Açma Butonu */}
            {onOpenInfoPanel && (
                <button
                    type="button"
                    className="mobile-info-btn"
                    onClick={onOpenInfoPanel}
                    style={{
                        display: 'none',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '3px 9px',
                        background: 'linear-gradient(135deg, rgba(212, 167, 49, 0.16), rgba(212, 167, 49, 0.06))',
                        border: '1px solid rgba(212, 167, 49, 0.35)',
                        borderRadius: '6px',
                        color: '#F5D56E',
                        fontSize: '11px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                    }}
                >
                    📊 Grafikler
                </button>
            )}

            {/* Live Data Block (Has & ONS) */}
            <div className="bottom-bar-live-data" style={{ display: 'flex', alignItems: 'center', gap: '14px', flexShrink: 0 }}>
                {/* Has value */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span className="bottom-bar-label" style={{
                        fontSize: 'clamp(9.5px, 1.2vh, 11px)',
                        fontWeight: 700,
                        color: 'rgba(212, 167, 49, 0.65)',
                        textTransform: 'uppercase',
                        letterSpacing: '1px'
                    }}>
                        Has
                    </span>
                    <span className="bottom-bar-val" style={{
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: 'clamp(12.5px, 1.7vh, 15px)',
                        fontWeight: 700,
                        color: '#F5D56E'
                    }}>
                        {hasValue}
                    </span>
                    <span className="bottom-bar-change" style={{
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: 'clamp(9.5px, 1.15vh, 10.5px)',
                        fontWeight: 600,
                        color: getChangeColor(hasChange),
                        background: getChangeBg(hasChange),
                        padding: '1px 4px',
                        borderRadius: '4px'
                    }}>
                        {hasChange}%
                    </span>
                </div>

                {/* Vertical Divider */}
                <div style={{ width: '1px', height: '13px', background: 'rgba(212, 167, 49, 0.22)' }} />

                {/* ONS value */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span className="bottom-bar-label" style={{
                        fontSize: 'clamp(9.5px, 1.2vh, 11px)',
                        fontWeight: 700,
                        color: 'rgba(212, 167, 49, 0.65)',
                        textTransform: 'uppercase',
                        letterSpacing: '1px'
                    }}>
                        ONS
                    </span>
                    <span className="bottom-bar-val" style={{
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: 'clamp(12.5px, 1.7vh, 15px)',
                        fontWeight: 700,
                        color: '#F5D56E'
                    }}>
                        {onsValue}
                    </span>
                    <span className="bottom-bar-change" style={{
                        fontFamily: "'JetBrains Mono', monospace",
                        fontSize: 'clamp(9.5px, 1.15vh, 10.5px)',
                        fontWeight: 600,
                        color: getChangeColor(onsChange),
                        background: getChangeBg(onsChange),
                        padding: '1px 4px',
                        borderRadius: '4px'
                    }}>
                        {onsChange}%
                    </span>
                </div>
            </div>

            {/* Ticker - Kalan yatay alanı doldurur */}
            <div className="bottom-bar-ticker-slot" style={{
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                position: 'relative',
                contain: 'content',
                WebkitMaskImage: 'linear-gradient(to right, transparent 0px, #000 16px, #000 calc(100% - 16px), transparent 100%)',
                maskImage: 'linear-gradient(to right, transparent 0px, #000 16px, #000 calc(100% - 16px), transparent 100%)',
            }}>
                <Ticker />
            </div>

            {/* Sağ Blok: Bilgi Notu + Marka + Web Tam Ekran Butonu (Tek Barda Birleştirildi) */}
            <div className="bottom-bar-right" style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                flexShrink: 0,
                position: 'relative',
                zIndex: 2,
            }}>
                <span className="footer-info-text" style={{
                    fontSize: 'clamp(8.5px, 1.1vh, 10px)',
                    fontWeight: 700,
                    color: 'rgba(212, 167, 49, 0.48)',
                    letterSpacing: '1.5px',
                    textTransform: 'uppercase',
                    userSelect: 'none',
                    whiteSpace: 'nowrap',
                }}>
                    FİYATLAR BİLGİ AMAÇLIDIR
                </span>

                <div className="bottom-bar-brand" style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    paddingLeft: '8px',
                    borderLeft: '1px solid rgba(212, 167, 49, 0.18)',
                }}>
                    <span style={{
                        fontSize: 'clamp(10px, 1.25vh, 12px)',
                        fontWeight: 600,
                        color: 'rgba(212, 167, 49, 0.45)',
                        letterSpacing: '0.6px'
                    }}>
                        kurmatik.net
                    </span>
                </div>

                {!isNativeTvApk && onToggleFullscreen && (
                    <button
                        type="button"
                        onClick={onToggleFullscreen}
                        className="desktop-tv-btn"
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            padding: '2px 9px',
                            background: isFullscreen
                                ? 'rgba(239, 68, 68, 0.15)'
                                : 'linear-gradient(135deg, rgba(212, 167, 49, 0.15), rgba(212, 167, 49, 0.05))',
                            border: isFullscreen
                                ? '1px solid rgba(239, 68, 68, 0.35)'
                                : '1px solid rgba(212, 167, 49, 0.32)',
                            borderRadius: '6px',
                            color: isFullscreen ? '#F87171' : '#D4A731',
                            fontSize: '10.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {isFullscreen ? '✕ Çık' : '📺 TV Modu'}
                    </button>
                )}
            </div>
        </div>
    );
};

export default BottomBar;
