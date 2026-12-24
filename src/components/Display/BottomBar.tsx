import React, { useMemo } from 'react';
import Ticker from './Ticker';
import { isStaticUsdOrEurTickerItem, splitTickerBuySellValue } from '../../utils/priceGuard';
import { useExchange } from '../../hooks/useExchange';
import { useOptionalShowcaseCore, useOptionalLiveQuotes } from '../../context/ShowcaseContexts';
import type { Rate, Settings, TickerItem } from '../../context/ExchangeContext';

interface BottomBarProps {
    hasValue?: string;
    hasChange?: string;
    onsValue?: string;
    onsChange?: string;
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

    const { staticQuotes, hasScrollingRemainder } = useMemo(() => {
        const visibleTicker = tickerItems.filter((item) => item.isVisible !== false);
        const usdEurItems = visibleTicker.filter(isStaticUsdOrEurTickerItem);
        const otherItems = visibleTicker.filter((item) => !isStaticUsdOrEurTickerItem(item));

        const items: StaticBottomQuote[] = [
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
            ...usdEurItems.map((it) => resolveCurrencyTickerQuote(it, displayRates, displaySettings.isApiMode)),
        ];

        return {
            staticQuotes: items,
            hasScrollingRemainder: otherItems.length > 0,
        };
    }, [tickerItems, displayRates, displaySettings.isApiMode, hasValue, onsValue]);

    return (
        <div className="bottom-bar-wrapper" style={{
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: 'clamp(4px, 0.65vh, 8px) clamp(12px, 1.4vw, 20px)',
            background: 'linear-gradient(135deg, rgba(16, 23, 42, 0.98), rgba(9, 13, 24, 0.99))',
            borderTop: '1.5px solid rgba(212, 167, 49, 0.34)',
            gap: 'clamp(10px, 1.3vw, 20px)',
            minHeight: 'clamp(36px, 5.4vh, 52px)',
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

            {/* Sabit Alt Bant Verileri: HAS, ONS, USD ve EURO (% değişim oranları inaktif) */}
            <div
                className="bottom-bar-live-data"
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: hasScrollingRemainder ? 'flex-start' : 'space-around',
                    gap: 'clamp(12px, 1.8vw, 32px)',
                    flex: hasScrollingRemainder ? '0 0 auto' : 1,
                    minWidth: 0,
                }}
            >
                {staticQuotes.map((q, idx) => (
                    <React.Fragment key={q.key}>
                        {idx > 0 && (
                            <div
                                aria-hidden="true"
                                style={{
                                    width: '1.5px',
                                    height: 'clamp(16px, 2.5vh, 24px)',
                                    background: 'rgba(212, 167, 49, 0.3)',
                                    flexShrink: 0,
                                }}
                            />
                        )}
                        <div
                            className="bottom-bar-static-item"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 'clamp(6px, 0.75vw, 11px)',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            <span className="bottom-bar-label" style={{
                                fontSize: 'clamp(13px, 1.9vh, 20px)',
                                fontWeight: 800,
                                color: '#E5BC4A',
                                textTransform: 'uppercase',
                                letterSpacing: '0.7px',
                                lineHeight: 1,
                            }}>
                                {q.label}
                            </span>
                            <span className="bottom-bar-val" style={{
                                fontFamily: "'JetBrains Mono', monospace",
                                fontVariantNumeric: 'tabular-nums',
                                fontSize: 'clamp(16px, 2.65vh, 26px)',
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

            {/* Yalnızca USD/EURO dışında başka görünür alt bant öğesi varsa kayan yazı yuvasını aç (Mali TV GPU FBO tükenmesini önleyen maskesiz hafif kenar geçişi) */}
            {hasScrollingRemainder && (
                <div className="bottom-bar-ticker-slot" style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    position: 'relative',
                    contain: 'content',
                }}>
                    <Ticker />
                    <div
                        aria-hidden="true"
                        style={{
                            position: 'absolute',
                            top: 0,
                            bottom: 0,
                            left: 0,
                            width: '16px',
                            background: 'linear-gradient(to right, rgba(13, 18, 34, 0.98), rgba(13, 18, 34, 0))',
                            pointerEvents: 'none',
                        }}
                    />
                    <div
                        aria-hidden="true"
                        style={{
                            position: 'absolute',
                            top: 0,
                            bottom: 0,
                            right: 0,
                            width: '16px',
                            background: 'linear-gradient(to left, rgba(10, 14, 26, 0.98), rgba(10, 14, 26, 0))',
                            pointerEvents: 'none',
                        }}
                    />
                </div>
            )}

            {/* Sağ Blok: Bilgi Notu + Marka + Web Tam Ekran Butonu */}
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

                {!isNativeTvApk && !isFullscreen && onToggleLayoutTuner && (
                    <button
                        type="button"
                        onClick={onToggleLayoutTuner}
                        className="desktop-tv-btn"
                        title="Ürün sütunu çizgisini ve sağ grafik paneli genişliğini ayarla"
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            padding: '2px 9px',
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
});

export default React.memo(BottomBar);
