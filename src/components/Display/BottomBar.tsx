import React, { useEffect, useMemo, useRef, useState } from 'react';
import Ticker from './Ticker';
import {
    isStaticUsdOrEurTickerItem,
    splitTickerBuySellValue,
    DEFAULT_BOTTOM_BAR_SCALE,
    DEFAULT_BOTTOM_BAR_FONT_SIZE,
    clampBottomBarScale,
    clampBottomBarFontSize,
} from '../../utils/priceGuard';
import { useExchange } from '../../hooks/useExchange';
import { useOptionalShowcaseCore, useOptionalLiveQuotes } from '../../context/ShowcaseContexts';
import type { Rate, Settings, TickerItem } from '../../context/ExchangeContext';

interface BottomBarProps {
    hasValue?: string;
    hasChange?: string;
    onsValue?: string;
    onsChange?: string;
    bottomBarScale?: number;
    bottomBarFontSize?: number;
    isFullscreen?: boolean;
    onToggleFullscreen?: () => void;
    isLayoutTunerOpen?: boolean;
    onToggleLayoutTuner?: () => void;
    onOpenInfoPanel?: () => void;
}

interface StaticBottomQuote {
    key: string;
    label: string;
    value: string;
}

function formatStaticUsdEurDisplay(rawValue: string): string {
    const { buy, sell } = splitTickerBuySellValue(rawValue);
    if (buy && sell) return `${buy} - ${sell}`;
    if (buy) return buy;
    return '—';
}

function resolveCurrencyTickerQuote(
    item: TickerItem,
    displayRates: Rate[],
    isApiMode: boolean
): StaticBottomQuote {
    if (isApiMode && item.liveSymbol) {
        const matched = displayRates.find((r) => r.liveSymbol === item.liveSymbol);
        if (matched) {
            const val = matched.sell?.trim()
                ? `${matched.buy} - ${matched.sell}`
                : matched.buy;
            return {
                key: `ticker-${item.id ?? item.name}`,
                label: item.name,
                value: val,
            };
        }
    }

    return {
        key: `ticker-${item.id ?? item.name}`,
        label: item.name,
        value: formatStaticUsdEurDisplay(item.value),
    };
}

interface BottomBarViewProps extends BottomBarProps {
    tickerItems: TickerItem[];
    displayRates: Rate[];
    displaySettings: Settings;
}

const BottomBarLegacyBridge: React.FC<BottomBarProps> = (props) => {
    const { tickerItems, displayRates, displaySettings, liveRates } = useExchange();
    return (
        <BottomBarView
            {...props}
            hasValue={props.hasValue ?? liveRates.has}
            onsValue={props.onsValue ?? liveRates.ons}
            tickerItems={tickerItems}
            displayRates={displayRates}
            displaySettings={displaySettings}
        />
    );
};

const BottomBar: React.FC<BottomBarProps> = (props) => {
    const core = useOptionalShowcaseCore();
    const liveQuotes = useOptionalLiveQuotes();
    if (core && liveQuotes) {
        return (
            <BottomBarView
                {...props}
                hasValue={props.hasValue ?? liveQuotes.liveRates.has}
                onsValue={props.onsValue ?? liveQuotes.liveRates.ons}
                tickerItems={core.tickerItems}
                displayRates={core.displayRates}
                displaySettings={core.displaySettings}
            />
        );
    }
    return <BottomBarLegacyBridge {...props} />;
};

const BottomBarView: React.FC<BottomBarViewProps> = React.memo(({
    hasValue = '—',
    onsValue = '—',
    bottomBarScale,
    bottomBarFontSize,
    isFullscreen = false,
    onToggleFullscreen,
    isLayoutTunerOpen = false,
    onToggleLayoutTuner,
    onOpenInfoPanel,
    tickerItems,
    displayRates,
    displaySettings,
}) => {
    // Native Android TV APK zaten kalıcı donanım tam ekran modunda çalışır
    const isNativeTvApk = typeof window !== 'undefined' && Boolean(window.KurmatikAndroidUpdater);
    const heightScale = clampBottomBarScale(bottomBarScale ?? displaySettings.bottomBarScale ?? DEFAULT_BOTTOM_BAR_SCALE) / 100;
    const fontScale = clampBottomBarFontSize(bottomBarFontSize ?? displaySettings.bottomBarFontSize ?? DEFAULT_BOTTOM_BAR_FONT_SIZE) / 100;
    const rootRef = useRef<HTMLDivElement | null>(null);
    const liveDataRef = useRef<HTMLDivElement | null>(null);
    const hasRightButtons = !isNativeTvApk && ((!isFullscreen && Boolean(onToggleLayoutTuner)) || Boolean(onToggleFullscreen));
    const [availWidth, setAvailWidth] = useState<number>(() => {
        if (typeof window === 'undefined') return 1400;
        const rightReserve = isNativeTvApk ? 300 : (hasRightButtons ? 470 : 300);
        return Math.max(240, window.innerWidth - rightReserve);
    });

    const { staticQuotes, hasScrollingRemainder } = useMemo(() => {
        const visibleTicker = tickerItems.filter((item) => item.isVisible !== false);
        const usdEurItems = visibleTicker.filter(isStaticUsdOrEurTickerItem);
        const otherItems = visibleTicker.filter((item) => !isStaticUsdOrEurTickerItem(item));

        const items: StaticBottomQuote[] = [
            ...usdEurItems.map((it) => resolveCurrencyTickerQuote(it, displayRates, displaySettings.isApiMode)),
            {
                key: 'live-has',
                label: 'HAS',
                value: hasValue,
            },
            {
                key: 'live-ons',
                label: 'ONS',
                value: onsValue,
            },
        ];

        return {
            staticQuotes: items,
            hasScrollingRemainder: otherItems.length > 0,
        };
    }, [tickerItems, displayRates, displaySettings.isApiMode, hasValue, onsValue]);

    useEffect(() => {
        const rightReserve = isNativeTvApk ? 300 : (hasRightButtons ? 470 : 300);
        const tickerReserve = hasScrollingRemainder ? 140 : 0;
        const measure = () => {
            const rootW = rootRef.current?.clientWidth;
            if (rootW && rootW > 0) {
                const next = Math.max(220, rootW - rightReserve - tickerReserve - 20);
                setAvailWidth((prev) => (Math.abs(prev - next) >= 4 ? next : prev));
                return;
            }
            if (typeof window !== 'undefined') {
                const fallback = Math.max(220, window.innerWidth - rightReserve - tickerReserve);
                setAvailWidth((prev) => (Math.abs(prev - fallback) >= 4 ? fallback : prev));
            }
        };
        measure();
        window.addEventListener('resize', measure);
        let ro: ResizeObserver | null = null;
        if (typeof ResizeObserver !== 'undefined' && rootRef.current) {
            ro = new ResizeObserver(measure);
            ro.observe(rootRef.current);
        }
        return () => {
            window.removeEventListener('resize', measure);
            if (ro) ro.disconnect();
        };
    }, [isNativeTvApk, isFullscreen, hasRightButtons, hasScrollingRemainder]);

    // Genişliği dar ekranlarda (örn. 960/1280/1366/1440px veya %200 yazı + kayan bant) kırpılmayı önle;
    // 1920px TV ekranlarında %100-130 aralığında fitFactor=1.0 kalır ve istenen tam punto kullanılır.
    const rawItemMargin = Math.min(14, Math.max(6, 10 * fontScale));
    const rawKvGap = Math.min(9, Math.max(4, 6 * fontScale));
    const estimatedWidthPx = useMemo(() => {
        let total = 16;
        staticQuotes.forEach((q, idx) => {
            if (idx > 0) total += 2 + rawItemMargin * 2;
            total += q.label.length * (12.8 * fontScale);
            total += rawKvGap;
            total += q.value.length * (16.4 * fontScale);
        });
        return total;
    }, [staticQuotes, fontScale, rawItemMargin, rawKvGap]);
    const fitFactor = (availWidth > 0 && estimatedWidthPx > availWidth)
        ? Math.max(0.35, (availWidth - 12) / estimatedWidthPx)
        : 1;
    const effectiveFontScale = fontScale * fitFactor;

    // WebView 74 (Google A13 TV) clamp() ve flex gap desteklemediği için alt bantta saf px değerler kullanılır
    const barMinHeight = `${Math.round(44 * heightScale)}px`;
    const barPadY = `${Math.round(6 * heightScale)}px`;
    const dividerHeight = `${Math.round(20 * Math.max(heightScale, effectiveFontScale * 0.9))}px`;
    const labelFontSize = `${Math.round(17 * effectiveFontScale)}px`;
    const valFontSize = `${Math.round(23 * effectiveFontScale)}px`;
    const itemMarginPx = `${Math.round(Math.min(14, Math.max(5, 10 * effectiveFontScale)))}px`;
    const kvGapPx = `${Math.round(Math.min(9, Math.max(4, 6 * effectiveFontScale)))}px`;

    return (
        <div ref={rootRef} className="bottom-bar-wrapper" style={{
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingTop: barPadY,
            paddingBottom: barPadY,
            paddingLeft: '10px',
            paddingRight: '10px',
            background: 'linear-gradient(135deg, rgba(16, 23, 42, 0.98), rgba(9, 13, 24, 0.99))',
            borderTop: '1.5px solid rgba(212, 167, 49, 0.34)',
            minHeight: barMinHeight,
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

            {/* Sabit Alt Bant Verileri: USD, EURO solda — HAS, ONS sağda (% değişim oranları inaktif) */}
            <div
                ref={liveDataRef}
                className="bottom-bar-live-data"
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: hasScrollingRemainder ? 'flex-start' : 'space-around',
                    flex: hasScrollingRemainder ? '0 0 auto' : 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    marginRight: '10px',
                }}
            >
                {staticQuotes.map((q, idx) => (
                    <React.Fragment key={q.key}>
                        {idx > 0 && (
                            <div
                                aria-hidden="true"
                                style={{
                                    width: '1.5px',
                                    height: dividerHeight,
                                    background: 'rgba(212, 167, 49, 0.3)',
                                    flexShrink: 0,
                                    marginLeft: itemMarginPx,
                                    marginRight: itemMarginPx,
                                }}
                            />
                        )}
                        <div
                            className="bottom-bar-static-item"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                whiteSpace: 'nowrap',
                                flexShrink: 0,
                            }}
                        >
                            <span className="bottom-bar-label" style={{
                                fontSize: labelFontSize,
                                fontWeight: 800,
                                color: '#E5BC4A',
                                textTransform: 'uppercase',
                                letterSpacing: '0.7px',
                                lineHeight: 1,
                                marginRight: kvGapPx,
                            }}>
                                {q.label}
                            </span>
                            <span className="bottom-bar-val" style={{
                                fontFamily: "'JetBrains Mono', monospace",
                                fontVariantNumeric: 'tabular-nums',
                                fontSize: valFontSize,
                                fontWeight: 800,
                                color: '#F5D56E',
                                letterSpacing: '-0.3px',
                                lineHeight: 1,
                            }}>
                                {q.value}
                            </span>
                        </div>
                    </React.Fragment>
                ))}
            </div>

            {/* Yalnızca USD/EURO dışında başka görünür alt bant öğesi varsa kayan yazı yuvasını aç (60 FPS translate3d üzerinde kardeş örtüşme / kOverlap GPU katman çoğalmasını önlemek için üst bindirme katmanı kullanılmaz) */}
            {hasScrollingRemainder && (
                <div className="bottom-bar-ticker-slot" style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    position: 'relative',
                    contain: 'content',
                }}>
                    <Ticker />
                </div>
            )}

            {/* Sağ Blok: Bilgi Notu + Marka + Web Tam Ekran Butonu */}
            <div className="bottom-bar-right" style={{
                display: 'flex',
                alignItems: 'center',
                flexShrink: 0,
                position: 'relative',
                zIndex: 2,
            }}>
                <span className="footer-info-text" style={{
                    fontSize: '10px',
                    fontWeight: 700,
                    color: '#F5D56E',
                    letterSpacing: '1.5px',
                    textTransform: 'uppercase',
                    userSelect: 'none',
                    whiteSpace: 'nowrap',
                    marginRight: '10px',
                }}>
                    FİYATLAR BİLGİ AMAÇLIDIR
                </span>

                <div className="bottom-bar-brand" style={{
                    display: 'flex',
                    alignItems: 'center',
                    paddingLeft: '8px',
                    borderLeft: '1px solid rgba(212, 167, 49, 0.34)',
                    marginRight: (!isNativeTvApk && !isFullscreen && onToggleLayoutTuner) ? '10px' : '0px',
                }}>
                    <span style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        color: '#F5D56E',
                        letterSpacing: '0.6px'
                    }}>
                        kurmatik.net
                    </span>
                </div>

                {!isNativeTvApk && !isFullscreen && onToggleLayoutTuner && (
                    <button
                        type="button"
                        onClick={onToggleLayoutTuner}
                        className="desktop-tv-btn"
                        title="Ürün sütunu çizgisini ve sağ grafik paneli genişliğini ayarla"
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            padding: '2px 9px',
                            marginRight: (!isNativeTvApk && onToggleFullscreen) ? '6px' : '0px',
                            background: isLayoutTunerOpen
                                ? 'rgba(74, 222, 128, 0.16)'
                                : 'linear-gradient(135deg, rgba(212, 167, 49, 0.14), rgba(212, 167, 49, 0.04))',
                            border: isLayoutTunerOpen
                                ? '1px solid rgba(74, 222, 128, 0.45)'
                                : '1px solid rgba(212, 167, 49, 0.3)',
                            borderRadius: '6px',
                            color: isLayoutTunerOpen ? '#4ADE80' : '#D4A731',
                            fontSize: '10.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        📐 Genişlik
                    </button>
                )}

                {!isNativeTvApk && onToggleFullscreen && (
                    <button
                        type="button"
                        onClick={onToggleFullscreen}
                        className="desktop-tv-btn"
                        style={{
                            display: 'flex',
                            alignItems: 'center',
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
});

export default React.memo(BottomBar);
