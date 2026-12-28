import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { type Rate } from '../../context/ExchangeContext';
import { useExchange } from '../../hooks/useExchange';
import { useOptionalShowcaseCore } from '../../context/ShowcaseContexts';
import {
    parseTurkishPrice,
    isEmptySellValue,
    formatDisplayPrice,
    DEFAULT_PRODUCT_COL_WIDTH,
    DEFAULT_PRICE_FONT_SIZE,
    clampProductColWidth,
    clampDisplayFontSize,
    clampPriceFontSize,
} from '../../utils/priceGuard';

interface RateTableProps {
    rates: Rate[];
    productColWidth?: number;
    onProductColResize?: (nextPct: number) => void;
}

// Currency icon mapping
const getCurrencyIcon = (name: string): { icon: string; iconClass: string } => {
    const trimmed = (name || '').trim();
    const lower = trimmed.toLocaleLowerCase('tr-TR');

    if (lower === '1 gram' || lower === '1 gr' || lower === 'gram altın' || lower === 'gram') {
        return { icon: 'G', iconClass: 'gold' };
    }
    if (lower.includes('yarım gram') || lower.includes('0.5 gram') || lower.includes('0,5 gram')) {
        return { icon: 'YG', iconClass: 'gold' };
    }

    const iconMap: { [key: string]: { icon: string; iconClass: string } } = {
        '24 Ayar (Has) Gram': { icon: '24', iconClass: 'gold' },
        '22 Ayar Bilezik': { icon: '22', iconClass: 'gold' },
        '18 Ayar': { icon: '18', iconClass: 'gold' },
        '14 Ayar': { icon: '14', iconClass: 'gold' },
        '1 Gram': { icon: 'G', iconClass: 'gold' },
        'Yarım Gram': { icon: 'YG', iconClass: 'gold' },
        'Gram Altın': { icon: 'G', iconClass: 'gold' },
        'Çeyrek Altın': { icon: '¼', iconClass: 'gold' },
        'Yarım Altın': { icon: '½', iconClass: 'gold' },
        'Tam Altın': { icon: 'T', iconClass: 'gold' },
        'Cumhuriyet Altını': { icon: 'C', iconClass: 'gold' },
        'Ata Altın': { icon: 'A', iconClass: 'gold' },
        'Gremse (2.5)': { icon: '2½', iconClass: 'gold' },
        'Gümüş (Gram)': { icon: 'Ag', iconClass: 'silver' },
        'Amerikan Doları': { icon: '$', iconClass: 'currency' },
        'Euro': { icon: '€', iconClass: 'green' },
        'İngiliz Sterlini': { icon: '£', iconClass: 'currency' },
    };
    return iconMap[trimmed] || { icon: trimmed.substring(0, 2).toLocaleUpperCase('tr-TR').trim(), iconClass: 'gold' };
};

const iconClassStyles: { [key: string]: React.CSSProperties } = {
    gold: { background: 'rgba(245, 213, 110, 0.15)', color: '#F5D56E' },
    silver: { background: 'rgba(168, 178, 209, 0.15)', color: '#A8B2D1' },
    currency: { background: 'rgba(59, 130, 246, 0.15)', color: '#3B82F6' },
    green: { background: 'rgba(34, 197, 94, 0.15)', color: '#22C55E' },
};

interface RateTableViewProps extends RateTableProps {
    displayFontSize: number;
    priceFontSize: number;
    defaultProductColWidth: number;
    isOffline: boolean;
}

const RateTableLegacyBridge: React.FC<RateTableProps> = (props) => {
    const { displaySettings, isOffline } = useExchange();
    return (
        <RateTableView
            {...props}
            displayFontSize={displaySettings.displayFontSize || 100}
            priceFontSize={displaySettings.priceFontSize ?? DEFAULT_PRICE_FONT_SIZE}
            defaultProductColWidth={displaySettings.productColWidth ?? DEFAULT_PRODUCT_COL_WIDTH}
            isOffline={isOffline}
        />
    );
};

const RateTable: React.FC<RateTableProps> = (props) => {
    const core = useOptionalShowcaseCore();
    if (core) {
        return (
            <RateTableView
                {...props}
                displayFontSize={core.displaySettings.displayFontSize || 100}
                priceFontSize={core.displaySettings.priceFontSize ?? DEFAULT_PRICE_FONT_SIZE}
                defaultProductColWidth={core.displaySettings.productColWidth ?? DEFAULT_PRODUCT_COL_WIDTH}
                isOffline={core.isOffline}
            />
        );
    }
    return <RateTableLegacyBridge {...props} />;
};

const RateTableView: React.FC<RateTableViewProps> = React.memo(({
    rates,
    productColWidth,
    onProductColResize,
    displayFontSize,
    priceFontSize,
    defaultProductColWidth,
    isOffline,
}) => {
    const fontScale = clampDisplayFontSize(displayFontSize) / 100;
    const safeProductColPct = clampProductColWidth(productColWidth ?? defaultProductColWidth ?? DEFAULT_PRODUCT_COL_WIDTH);
    const priceColPct = Number(((100 - safeProductColPct) / 2).toFixed(2));
    const tableWrapperRef = useRef<HTMLDivElement | null>(null);
    const colDragCleanupRef = useRef<(() => void) | null>(null);
    const [tableSize, setTableSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
    const previousRatesRef = useRef<{ [key: string]: { buy: string; sell: string } }>({});
    const [flashStates, setFlashStates] = useState<{ [key: string]: { buy?: 'up' | 'down'; sell?: 'up' | 'down' } }>({});
    const hasSeededInitialRef = useRef(false);
    const mountedAtRef = useRef<number>(0);
    const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        const el = tableWrapperRef.current;
        if (!el) return;
        let resizeTimer: ReturnType<typeof setTimeout> | null = null;
        const measure = () => {
            const rect = el.getBoundingClientRect();
            const nextW = Math.round(rect.width);
            const nextH = Math.round(rect.height);
            if (nextW <= 0 || nextH <= 0) return;
            setTableSize((prev) =>
                Math.abs(prev.w - nextW) > 2 || Math.abs(prev.h - nextH) > 2
                    ? { w: nextW, h: nextH }
                    : prev
            );
        };
        measure();
        const onResize = () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(measure, 120);
        };
        window.addEventListener('resize', onResize);
        let ro: ResizeObserver | null = null;
        if (typeof ResizeObserver !== 'undefined') {
            ro = new ResizeObserver(onResize);
            ro.observe(el);
        }
        return () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            window.removeEventListener('resize', onResize);
            ro?.disconnect();
        };
    }, []);

    useEffect(() => {
        mountedAtRef.current = Date.now();
        return () => {
            if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
            if (colDragCleanupRef.current) colDragCleanupRef.current();
        };
    }, []);

    const handleProductDividerPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (!onProductColResize || !tableWrapperRef.current) return;
        e.preventDefault();
        e.stopPropagation();
        if (colDragCleanupRef.current) colDragCleanupRef.current();

        const updateFromClientX = (clientX: number) => {
            const rect = tableWrapperRef.current?.getBoundingClientRect();
            if (!rect || rect.width < 240) return;
            const rawPct = ((clientX - rect.left) / rect.width) * 100;
            onProductColResize(clampProductColWidth(rawPct));
        };

        const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
        const onUp = () => {
            if (colDragCleanupRef.current) colDragCleanupRef.current();
        };
        const cleanup = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            document.body.style.userSelect = '';
            document.body.style.cursor = '';
            colDragCleanupRef.current = null;
        };

        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'col-resize';
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        colDragCleanupRef.current = cleanup;
    }, [onProductColResize]);

    useEffect(() => {
        // İlk açılış dönemindeki (ilk 3.5 sn içinde varsayılan -> önbellek -> ağ geçişleri) 15 satır toplu flaşını kesin engelle;
        // yalnızca ekran oturduktan sonra gelen gerçek fiyat değişimlerinde sadece değişen hücreyi vurgula.
        const isWithinBootGrace = !hasSeededInitialRef.current
            || (mountedAtRef.current > 0 && Date.now() - mountedAtRef.current < 3500);
        if (isWithinBootGrace) {
            hasSeededInitialRef.current = true;
            const initial: { [key: string]: { buy: string; sell: string } } = {};
            rates.forEach(rate => {
                const safeName = (rate.name || '').trim();
                if (safeName) {
                    initial[safeName] = { buy: rate.buy, sell: rate.sell };
                }
            });
            previousRatesRef.current = initial;
            return;
        }

        const newFlashStates: { [key: string]: { buy?: 'up' | 'down'; sell?: 'up' | 'down' } } = {};

        rates.forEach(rate => {
            const safeName = (rate.name || '').trim();
            if (!safeName) return;
            const prev = previousRatesRef.current[safeName];
            if (prev) {
                const curBuy = parseTurkishPrice(rate.buy);
                const prvBuy = parseTurkishPrice(prev.buy);
                if (curBuy !== null && prvBuy !== null && curBuy !== prvBuy) {
                    newFlashStates[safeName] = { ...newFlashStates[safeName], buy: curBuy > prvBuy ? 'up' : 'down' };
                }
                if (!isEmptySellValue(rate.sell) && !isEmptySellValue(prev.sell)) {
                    const curSell = parseTurkishPrice(rate.sell);
                    const prvSell = parseTurkishPrice(prev.sell);
                    if (curSell !== null && prvSell !== null && curSell !== prvSell) {
                        newFlashStates[safeName] = { ...newFlashStates[safeName], sell: curSell > prvSell ? 'up' : 'down' };
                    }
                }
            }
        });

        const newPrevious: { [key: string]: { buy: string; sell: string } } = {};
        rates.forEach(rate => {
            const safeName = (rate.name || '').trim();
            if (safeName) {
                newPrevious[safeName] = { buy: rate.buy, sell: rate.sell };
            }
        });
        previousRatesRef.current = newPrevious;

        if (Object.keys(newFlashStates).length === 0) return;

        const startTimer = setTimeout(() => {
            setFlashStates((prev) => ({ ...prev, ...newFlashStates }));
        }, 0);
        if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
        clearTimerRef.current = setTimeout(() => {
            setFlashStates({});
            clearTimerRef.current = null;
        }, 1500);
        return () => {
            clearTimeout(startTimer);
        };
    }, [rates]);

    // Split rates into gold and currency based on type and visibility (memoized to avoid re-allocating on unrelated flash clears)
    const { goldRates, currencyRates, effectiveThStyle, rowScale } = useMemo(() => {
        const golds = rates.filter(r => r.type === 'gold' && r.isVisible !== false);
        const currencies = rates.filter(r => r.type === 'currency' && r.isVisible !== false);
        const totalRows = Math.max(1, golds.length + currencies.length);
        const needsScroll = totalRows > 14;
        const computedRowScale = Number(Math.min(1.18, Math.max(0.68, 11 / totalRows)).toFixed(3));
        return {
            goldRates: golds,
            currencyRates: currencies,
            effectiveThStyle: needsScroll ? thStyle : { ...thStyle, position: 'relative' as const },
            rowScale: computedRowScale,
        };
    }, [rates]);
    const needsTableScroll = goldRates.length + currencyRates.length > 14;
    const priceFontScale = Number((clampPriceFontSize(priceFontSize) / 100).toFixed(3));
    // Eski Android TV WebView'ları (Chromium 60-104) clamp()/min()/cqw desteklemediği için
    // alış/satış yazı boyutunu doğrudan ölçülen hücre yüksekliği ve genişliğinden px olarak hesapla.
    // Sıfır polling: yalnızca ilk açılış ve pencere yeniden boyutlandırmada çalışır.
    const priceFontSizeCss = useMemo(() => {
        const visibleAll = [...goldRates, ...currencyRates];
        const totalVisibleRows = Math.max(1, Math.min(14, visibleAll.length));
        let maxChars = 5;
        for (const r of visibleAll) {
            const bLen = formatDisplayPrice(r.buy).length;
            const sLen = isEmptySellValue(r.sell) ? 0 : formatDisplayPrice(r.sell).length;
            if (bLen > maxChars) maxChars = bLen;
            if (sLen > maxChars) maxChars = sLen;
        }
        if (tableSize.w > 0 && tableSize.h > 0) {
            const headerH = Math.max(24, Math.min(44, tableSize.h * 0.04));
            const dividerH = goldRates.length > 0 && currencyRates.length > 0 ? 4 : 0;
            const rowHeightPx = (tableSize.h - headerH - dividerH) / totalVisibleRows;
            const maxVertPx = Math.max(18, rowHeightPx * 0.94);
            const priceColInnerW = Math.max(80, tableSize.w * (priceColPct / 100) - 20);
            const maxHorizPx = priceColInnerW / (maxChars * 0.56);
            const desiredPx = tableSize.h * 0.056 * priceFontScale * rowScale;
            return `${Math.floor(Math.max(18, Math.min(desiredPx, maxVertPx, maxHorizPx)))}px`;
        }
        const fallbackVh = Number(Math.max(2.6, Math.min(7.2, 5.0 * rowScale * priceFontScale)).toFixed(2));
        return `${fallbackVh}vh`;
    }, [goldRates, currencyRates, tableSize.w, tableSize.h, priceColPct, priceFontScale, rowScale]);

    // Ürün adı yazı boyutunu da eski Android TV WebView'larının (Chromium 60-104) calc(clamp(...))
    // desteğine takılmadan doğrudan ölçülen hücre boyutundan saf px olarak hesapla.
    const nameFontSizeCss = useMemo(() => {
        const visibleAll = [...goldRates, ...currencyRates];
        const totalVisibleRows = Math.max(1, Math.min(14, visibleAll.length));
        let maxNameChars = 10;
        for (const r of visibleAll) {
            const len = (r.name || '').trim().length;
            if (len > maxNameChars) maxNameChars = len;
        }
        if (tableSize.w > 0 && tableSize.h > 0) {
            const headerH = Math.max(24, Math.min(44, tableSize.h * 0.04));
            const dividerH = goldRates.length > 0 && currencyRates.length > 0 ? 4 : 0;
            const rowHeightPx = (tableSize.h - headerH - dividerH) / totalVisibleRows;
            const maxVertPx = Math.max(14, rowHeightPx * 0.68);
            const iconReservePx = Math.max(38, Math.min(62, tableSize.h * 0.056)) + 20;
            const nameColInnerW = Math.max(80, tableSize.w * (safeProductColPct / 100) - iconReservePx);
            const maxHorizPx = nameColInnerW / (maxNameChars * 0.49);
            const desiredPx = tableSize.h * 0.029 * fontScale * rowScale;
            return `${Math.floor(Math.max(13, Math.min(desiredPx, maxVertPx, maxHorizPx)))}px`;
        }
        const fallbackVh = Number(Math.max(1.6, Math.min(4.2, 2.35 * rowScale * fontScale)).toFixed(2));
        return `${fallbackVh}vh`;
    }, [goldRates, currencyRates, tableSize.w, tableSize.h, safeProductColPct, fontScale, rowScale]);

    return (
        <div ref={tableWrapperRef} className="rate-table-wrapper" style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            background: '#0E1529',
            borderRadius: '8px',
            border: '1px solid rgba(212, 167, 49, 0.52)',
            overflow: 'hidden',
            minHeight: 0,
        }}>
            <div className="rate-table-scroll" style={{
                flex: 1,
                overflowY: needsTableScroll ? 'auto' : 'hidden',
                overflowX: 'hidden',
                padding: 0,
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
            }}>
                <table className="rt-table" style={{
                    width: '100%',
                    height: '100%',
                    tableLayout: 'fixed',
                    borderCollapse: 'separate',
                    borderSpacing: 0
                }}>
                    <colgroup>
                        <col className="rt-col-product" style={{ width: `${safeProductColPct}%` }} />
                        <col className="rt-col-buy" style={{ width: `${priceColPct}%` }} />
                        <col className="rt-col-sell" style={{ width: `${priceColPct}%` }} />
                    </colgroup>
                    <thead>
                        <tr>
                            <th style={effectiveThStyle} className="rt-th rt-cell">
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                                    <span>Ürün</span>
                                    {isOffline && (
                                        <span style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '5px',
                                            fontSize: 'clamp(9.5px, 1.2vh, 11px)',
                                            fontWeight: 700,
                                            letterSpacing: '0.6px',
                                            color: '#F59E0B',
                                            background: 'rgba(10, 14, 26, 0.55)',
                                            border: '1px solid rgba(245, 158, 11, 0.35)',
                                            padding: '1px 7px',
                                            borderRadius: '999px',
                                        }}>
                                            <span>ÇEVRİMDIŞI — ÖNBELLEK</span>
                                        </span>
                                    )}
                                </div>
                                {onProductColResize && (
                                    <div
                                        role="separator"
                                        aria-orientation="vertical"
                                        aria-label="Ürün sütunu çizgisini kaydır"
                                        title="Ürün ve Alış/Satış sütun çizgisini sola/sağa sürükleyin"
                                        className="rt-col-resizer"
                                        onPointerDown={handleProductDividerPointerDown}
                                    />
                                )}
                            </th>
                            <th style={{ ...effectiveThStyle, ...thCenterStyle, color: '#F5D56E' }} className="rt-th rt-cell">Alış</th>
                            <th style={{ ...effectiveThStyle, ...thCenterStyle, color: '#4ADE80', borderRight: 'none' }} className="rt-th rt-cell rt-cell-last">Satış</th>
                        </tr>
                    </thead>
                    <tbody>
                        {goldRates.map((rate, index) => {
                            const nextRate = goldRates[index + 1];
                            const safeName = (rate.name || '').trim();
                            const curNorm = safeName.toLocaleLowerCase('tr-TR');
                            const isThickAyarDivider = Boolean(nextRate) && curNorm.includes('14 ayar');
                            const rowFlash = flashStates[safeName];
                            return (
                                <RateRow
                                    key={rate.id ?? `gold-${safeName}-${index}`}
                                    rate={rate}
                                    rowIndex={index}
                                    buyFlash={rowFlash?.buy}
                                    sellFlash={rowFlash?.sell}
                                    nameFontSizeCss={nameFontSizeCss}
                                    priceFontScale={priceFontScale}
                                    priceFontSizeCss={priceFontSizeCss}
                                    rowScale={rowScale}
                                    thickDividerBottom={isThickAyarDivider}
                                />
                            );
                        })}
                        {goldRates.length > 0 && currencyRates.length > 0 && (
                            <tr aria-hidden="true">
                                <td colSpan={3} style={{
                                    padding: 0,
                                    height: '3px',
                                    background: 'linear-gradient(90deg, rgba(212, 167, 49, 0.45), rgba(245, 213, 110, 0.85), rgba(212, 167, 49, 0.45))',
                                    borderBottom: '1px solid rgba(212, 167, 49, 0.6)'
                                }} />
                            </tr>
                        )}
                        {currencyRates.map((rate, index) => {
                            const safeName = (rate.name || '').trim();
                            const rowFlash = flashStates[safeName];
                            return (
                                <RateRow
                                    key={rate.id ?? `curr-${safeName}-${index}`}
                                    rate={rate}
                                    rowIndex={goldRates.length + index}
                                    buyFlash={rowFlash?.buy}
                                    sellFlash={rowFlash?.sell}
                                    nameFontSizeCss={nameFontSizeCss}
                                    priceFontScale={priceFontScale}
                                    priceFontSizeCss={priceFontSizeCss}
                                    rowScale={rowScale}
                                />
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </div>
    );
});

const THICK_DIVIDER_BORDER = '5px solid #F5D56E';

const RateRow = React.memo<{
    rate: Rate;
    rowIndex: number;
    buyFlash?: 'up' | 'down';
    sellFlash?: 'up' | 'down';
    nameFontSizeCss: string;
    priceFontScale: number;
    priceFontSizeCss: string;
    rowScale: number;
    thickDividerBottom?: boolean;
}>(({ rate, rowIndex, buyFlash, sellFlash, nameFontSizeCss, priceFontScale, priceFontSizeCss, rowScale, thickDividerBottom = false }) => {
    const safeName = (rate.name || '').trim();
    const { icon, iconClass } = getCurrencyIcon(safeName);
    const iconCharLen = Array.from(icon).length;
    const iconFontSize =
        iconCharLen >= 2 && icon.includes('½')
            ? 'clamp(10px, 1.45vh, 15.5px)'
            : iconCharLen >= 2
                ? 'clamp(10.5px, 1.62vh, 17.5px)'
                : 'clamp(12px, 1.88vh, 20px)';
    const hasSell = !isEmptySellValue(rate.sell);
    const isEvenRow = rowIndex % 2 === 0;
    // Yarı saydam rgba katman birleştirme yerine tam opak renkler — düşük RAM'li Smart TV GPU'larında titremeyi önler
    const rowBg = isEvenRow ? '#11192E' : '#17223F';
    const rowBottomBorder = thickDividerBottom ? THICK_DIVIDER_BORDER : CELL_BORDER;

    return (
        <tr className={`rt-row${thickDividerBottom ? ' rt-row-ayar-divider' : ''}`} style={{
            background: rowBg,
        }}>
            <td style={{ ...tdStyle, borderBottom: rowBottomBorder }} className="rt-td rt-cell">
                <div style={{ display: 'flex', alignItems: 'center', gap: 'clamp(6px, 0.7vw, 10px)', minWidth: 0 }} className="rt-name-cell">
                    <span className="rt-icon" style={{
                        width: 'clamp(28px, 4.1vh, 44px)',
                        height: 'clamp(22px, 3.25vh, 35px)',
                        borderRadius: '6px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 0,
                        margin: 0,
                        boxSizing: 'border-box',
                        overflow: 'hidden',
                        fontFamily: "'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
                        fontVariantNumeric: 'lining-nums tabular-nums',
                        fontSize: iconFontSize,
                        lineHeight: 1,
                        letterSpacing: 0,
                        textAlign: 'center',
                        fontWeight: 800,
                        flexShrink: 0,
                        border: '1px solid rgba(212, 167, 49, 0.34)',
                        ...iconClassStyles[iconClass]
                    }}>
                        <span style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            lineHeight: 1,
                            letterSpacing: 0,
                            textIndent: 0,
                        }}>
                            {icon}
                        </span>
                    </span>
                    <span className="rt-name" style={{
                        color: '#E2E8F0',
                        fontWeight: 700,
                        fontSize: nameFontSizeCss,
                        lineHeight: 1.12,
                        fontFamily: "'Times New Roman', Times, serif",
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                    }}>{safeName}</span>
                </div>
            </td>
            <td style={{
                ...tdStyle,
                ...tdCenterStyle,
                padding: 'clamp(1px, 0.2vh, 4px) clamp(6px, 0.7vw, 10px)',
                borderBottom: rowBottomBorder,
                backgroundColor: isEvenRow ? 'rgba(212, 167, 49, 0.05)' : 'rgba(212, 167, 49, 0.088)',
                fontFamily: "'Times New Roman', Times, serif",
                fontWeight: 900,
                letterSpacing: '0.4px',
                color: '#F5D56E',
                ['--rt-font-scale' as string]: String(priceFontScale),
                ['--rt-row-scale' as string]: String(rowScale),
            }} className={`rt-td rt-cell rt-val ${buyFlash ? `flash-${buyFlash}` : ''}`}>
                <div className="rt-val-box">
                    <span className="rt-val-text" style={{ fontSize: priceFontSizeCss }}>{formatDisplayPrice(rate.buy)}</span>
                </div>
            </td>
            <td style={{
                ...tdStyle,
                ...tdCenterStyle,
                padding: 'clamp(1px, 0.2vh, 4px) clamp(6px, 0.7vw, 10px)',
                borderBottom: rowBottomBorder,
                borderRight: 'none',
                backgroundColor: isEvenRow ? 'rgba(34, 197, 94, 0.05)' : 'rgba(34, 197, 94, 0.088)',
                fontFamily: "'Times New Roman', Times, serif",
                fontWeight: 900,
                letterSpacing: '0.4px',
                color: '#4ADE80',
                ['--rt-font-scale' as string]: String(priceFontScale),
                ['--rt-row-scale' as string]: String(rowScale),
            }} className={`rt-td rt-cell rt-cell-last rt-val ${sellFlash ? `flash-${sellFlash}` : ''}`}>
                <div className="rt-val-box">
                    <span className="rt-val-text" style={{ fontSize: priceFontSizeCss }}>{hasSell ? formatDisplayPrice(rate.sell) : ''}</span>
                </div>
            </td>
        </tr>
    );
});

const CELL_BORDER = '1px solid rgba(212, 167, 49, 0.5)';

const thStyle: React.CSSProperties = {
    padding: 'clamp(4px, 0.7vh, 8px) clamp(8px, 0.9vw, 12px)',
    fontSize: 'clamp(11px, 1.5vh, 15px)',
    fontWeight: 800,
    textTransform: 'uppercase',
    letterSpacing: '1.2px',
    color: '#E2E8F0',
    textAlign: 'left',
    background: 'linear-gradient(180deg, #182341 0%, #10182e 100%)',
    borderRight: CELL_BORDER,
    borderBottom: '2px solid rgba(212, 167, 49, 0.72)',
    position: 'sticky',
    top: 0,
    zIndex: 2
};

const thCenterStyle: React.CSSProperties = {
    textAlign: 'center'
};

const tdStyle: React.CSSProperties = {
    padding: 'clamp(1.5px, 0.34vh, 6px) clamp(8px, 0.9vw, 12px)',
    fontSize: '20px',
    borderRight: CELL_BORDER,
    borderBottom: CELL_BORDER
};

const tdCenterStyle: React.CSSProperties = {
    textAlign: 'center'
};

export default React.memo(RateTable);
