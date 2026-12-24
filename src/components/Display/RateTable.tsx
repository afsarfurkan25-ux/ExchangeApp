import React, { useState, useEffect, useRef } from 'react';
import { type Rate } from '../../context/ExchangeContext';
import { useExchange } from '../../hooks/useExchange';
import { parseTurkishPrice, isEmptySellValue } from '../../utils/priceGuard';

interface RateTableProps {
    rates: Rate[];
}

// Currency icon mapping
const getCurrencyIcon = (name: string): { icon: string; iconClass: string } => {
    const iconMap: { [key: string]: { icon: string; iconClass: string } } = {
        '24 Ayar (Has) Gram': { icon: '24', iconClass: 'gold' },
        '22 Ayar Bilezik': { icon: '22', iconClass: 'gold' },
        '18 Ayar': { icon: '18', iconClass: 'gold' },
        '14 Ayar': { icon: '14', iconClass: 'gold' },
        'Gram Altın': { icon: 'gr', iconClass: 'gold' },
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
    return iconMap[name] || { icon: name.substring(0, 2).toUpperCase(), iconClass: 'gold' };
};

const iconClassStyles: { [key: string]: React.CSSProperties } = {
    gold: { background: 'rgba(245, 213, 110, 0.15)', color: '#F5D56E' },
    silver: { background: 'rgba(168, 178, 209, 0.15)', color: '#A8B2D1' },
    currency: { background: 'rgba(59, 130, 246, 0.15)', color: '#3B82F6' },
    green: { background: 'rgba(34, 197, 94, 0.15)', color: '#22C55E' },
};

const RateTable: React.FC<RateTableProps> = ({ rates }) => {
    const { displaySettings, isOffline, isStaleOrOffline } = useExchange();
    const fontScale = (displaySettings.displayFontSize || 100) / 100;
    const previousRatesRef = useRef<{ [key: string]: { buy: string; sell: string } }>({});
    const [flashStates, setFlashStates] = useState<{ [key: string]: { buy?: 'up' | 'down'; sell?: 'up' | 'down' } }>({});
    const isFirstRender = useRef(true);
    const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        return () => {
            if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
        };
    }, []);

    useEffect(() => {
        if (isFirstRender.current) {
            isFirstRender.current = false;
            const initial: { [key: string]: { buy: string; sell: string } } = {};
            rates.forEach(rate => {
                initial[rate.name] = { buy: rate.buy, sell: rate.sell };
            });
            previousRatesRef.current = initial;
            return;
        }

        const newFlashStates: { [key: string]: { buy?: 'up' | 'down'; sell?: 'up' | 'down' } } = {};

        rates.forEach(rate => {
            const prev = previousRatesRef.current[rate.name];
            if (prev) {
                if (rate.buy !== prev.buy) {
                    const curBuy = parseTurkishPrice(rate.buy) ?? 0;
                    const prvBuy = parseTurkishPrice(prev.buy) ?? 0;
                    newFlashStates[rate.name] = { ...newFlashStates[rate.name], buy: curBuy > prvBuy ? 'up' : 'down' };
                }
                if (rate.sell !== prev.sell && !isEmptySellValue(rate.sell) && !isEmptySellValue(prev.sell)) {
                    const curSell = parseTurkishPrice(rate.sell) ?? 0;
                    const prvSell = parseTurkishPrice(prev.sell) ?? 0;
                    newFlashStates[rate.name] = { ...newFlashStates[rate.name], sell: curSell > prvSell ? 'up' : 'down' };
                }
            }
        });

        const newPrevious: { [key: string]: { buy: string; sell: string } } = {};
        rates.forEach(rate => {
            newPrevious[rate.name] = { buy: rate.buy, sell: rate.sell };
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

    // Split rates into gold and currency based on type and visibility
    const goldRates = rates.filter(r => r.type === 'gold' && r.isVisible !== false);
    const currencyRates = rates.filter(r => r.type === 'currency' && r.isVisible !== false);

    // Otomatik beslenen satırların, API modunun ve ağ bağlantısının gerçek durumu (BUG-08)
    const tracked = rates.filter(r => Boolean(r.liveSymbol) && !r.isManual);
    const staleCount = tracked.filter(r => r.isStale).length;
    const liveStatus =
        isOffline ? { label: 'ÇEVRİMDIŞI — ÖNBELLEK', color: '#F59E0B', blink: true }
        : isStaleOrOffline ? { label: 'PİYASA KAPALI / ÇEVRİMDIŞI', color: '#F59E0B', blink: false }
        : !displaySettings.isApiMode ? { label: 'MANUEL MOD', color: '#8B97B8', blink: false }
        : (tracked.length > 0 && staleCount === tracked.length) ? { label: 'PİYASA KAPALI / ÇEVRİMDIŞI', color: '#F59E0B', blink: false }
        : staleCount > 0 ? { label: 'KISMİ GECİKME', color: '#F59E0B', blink: true }
        : { label: 'CANLI', color: '#22C55E', blink: true };

    return (
        <div className="rate-table-wrapper" style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            background: 'linear-gradient(145deg, rgba(16, 23, 43, 0.96), rgba(11, 16, 32, 0.98))',
            borderRadius: '8px',
            border: '1px solid rgba(212, 167, 49, 0.52)',
            boxShadow: '0 4px 20px rgba(0, 0, 0, 0.35)',
            overflow: 'hidden',
            marginRight: '6px',
            minHeight: 0,
        }}>
            {/* Table — Ayrı ÜRÜN LİSTESİ bandı kaldırılıp CANLI rozeti sütun başlığına gömülerek TV dikey alanı kazanıldı */}
            <div className="rate-table-scroll" style={{
                flex: 1,
                overflow: 'auto',
                padding: 0,
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
            }}>
                <table className="rt-table" style={{
                    width: '100%',
                    height: '100%',
                    borderCollapse: 'separate',
                    borderSpacing: 0
                }}>
                    <thead>
                        <tr>
                            <th style={thStyle} className="rt-th rt-cell">
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                                    <span>Ürün</span>
                                    <span style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '5px',
                                        fontSize: 'clamp(9.5px, 1.2vh, 11px)',
                                        fontWeight: 700,
                                        letterSpacing: '0.6px',
                                        color: liveStatus.color,
                                        background: 'rgba(10, 14, 26, 0.55)',
                                        border: `1px solid ${liveStatus.color}44`,
                                        padding: '1px 7px',
                                        borderRadius: '999px',
                                    }}>
                                        <span style={{
                                            width: '6px',
                                            height: '6px',
                                            borderRadius: '50%',
                                            background: liveStatus.color,
                                            animation: liveStatus.blink ? 'blink 1.5s ease infinite' : 'none',
                                            flexShrink: 0,
                                        }} />
                                        <span>{liveStatus.label}</span>
                                    </span>
                                </div>
                            </th>
                            <th style={{ ...thStyle, ...thCenterStyle, color: '#60A5FA' }} className="rt-th rt-cell">Alış</th>
                            <th style={{ ...thStyle, ...thCenterStyle, color: '#F5D56E' }} className="rt-th rt-cell">Satış</th>
                            <th style={{ ...thStyle, ...thCenterStyle, color: '#CBD5E1', borderRight: 'none' }} className="rt-th rt-cell rt-cell-last">Değişim</th>
                        </tr>
                    </thead>
                    <tbody>
                        {goldRates.map((rate, index) => (
                            <RateRow key={rate.id ?? `gold-${rate.name}-${index}`} rate={rate} rowIndex={index} flashStates={flashStates} fontScale={fontScale} />
                        ))}
                        {goldRates.length > 0 && currencyRates.length > 0 && (
                            <tr aria-hidden="true">
                                <td colSpan={4} style={{
                                    padding: 0,
                                    height: '3px',
                                    background: 'linear-gradient(90deg, rgba(212, 167, 49, 0.45), rgba(245, 213, 110, 0.85), rgba(212, 167, 49, 0.45))',
                                    borderBottom: '1px solid rgba(212, 167, 49, 0.6)'
                                }} />
                            </tr>
                        )}
                        {currencyRates.map((rate, index) => (
                            <RateRow key={rate.id ?? `curr-${rate.name}-${index}`} rate={rate} rowIndex={goldRates.length + index} flashStates={flashStates} fontScale={fontScale} />
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

const RateRow: React.FC<{ rate: Rate; rowIndex: number; flashStates: Record<string, { buy?: 'up' | 'down'; sell?: 'up' | 'down' }>; fontScale: number }> = ({ rate, rowIndex, flashStates, fontScale }) => {
    const { icon, iconClass } = getCurrencyIcon(rate.name);
    const flash = flashStates[rate.name] || {};
    const hasSell = !isEmptySellValue(rate.sell);
    const parsedChange = parseFloat(String(rate.change ?? '0').replace('%', '').replace(',', '.'));
    const changeVal = Number.isFinite(parsedChange) ? parsedChange : 0;
    const changeClass = changeVal > 0 ? '#22C55E' : changeVal < 0 ? '#EF4444' : '#94A3B8';
    const changeIcon = changeVal > 0 ? '▲' : changeVal < 0 ? '▼' : '—';
    const isEvenRow = rowIndex % 2 === 0;
    const rowBg = isEvenRow ? 'rgba(17, 25, 46, 0.94)' : 'rgba(24, 34, 62, 0.94)';

    return (
        <tr className="rt-row" style={{
            background: rowBg,
            transition: 'background 0.25s'
        }}>
            <td style={tdStyle} className="rt-td rt-cell">
                <div style={{ display: 'flex', alignItems: 'center', gap: 'clamp(5px, 0.6vw, 8px)' }} className="rt-name-cell">
                    <span className="rt-icon" style={{
                        width: 'clamp(19px, 2.75vh, 33px)',
                        height: 'clamp(19px, 2.75vh, 33px)',
                        borderRadius: '5px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: `calc(clamp(10px, 1.4vh, 13.5px) * ${fontScale})`,
                        fontWeight: 800,
                        flexShrink: 0,
                        border: '1px solid rgba(212, 167, 49, 0.28)',
                        ...iconClassStyles[iconClass]
                    }}>
                        {icon}
                    </span>
                    <span className="rt-name" style={{
                        color: '#E2E8F0',
                        fontWeight: 700,
                        fontSize: `calc(clamp(13px, 2.1vh, 21px) * ${fontScale})`,
                        lineHeight: 1.12,
                        fontFamily: "'Times New Roman', Times, serif",
                    }}>{rate.name}</span>
                </div>
            </td>
            <td style={{
                ...tdStyle,
                ...tdCenterStyle,
                background: isEvenRow ? 'rgba(59, 130, 246, 0.045)' : 'rgba(59, 130, 246, 0.075)',
                fontFamily: "'Times New Roman', Times, serif",
                fontSize: `calc(clamp(15px, 2.7vh, 28px) * ${fontScale})`,
                lineHeight: 1.08,
                fontWeight: 900,
                letterSpacing: '0.4px',
                color: '#7EB8FF'
            }} className={`rt-td rt-cell rt-val ${flash.buy ? `flash-${flash.buy}` : ''}`}>
                {rate.buy}
            </td>
            <td style={{
                ...tdStyle,
                ...tdCenterStyle,
                background: isEvenRow ? 'rgba(212, 167, 49, 0.05)' : 'rgba(212, 167, 49, 0.085)',
                fontFamily: "'Times New Roman', Times, serif",
                fontSize: `calc(clamp(15px, 2.7vh, 28px) * ${fontScale})`,
                lineHeight: 1.08,
                fontWeight: 900,
                letterSpacing: '0.4px',
                color: '#F5D56E'
            }} className={`rt-td rt-cell rt-val ${flash.sell ? `flash-${flash.sell}` : ''}`}>
                {hasSell ? rate.sell : ''}
            </td>
            <td style={{
                ...tdStyle,
                ...tdCenterStyle,
                borderRight: 'none',
                fontFamily: "'Times New Roman', Times, serif",
                fontSize: `calc(clamp(11px, 1.55vh, 15.5px) * ${fontScale})`,
                lineHeight: 1.08,
                fontWeight: 700,
                color: changeClass
            }} className="rt-td rt-cell rt-cell-last rt-change">
                {hasSell ? `${changeIcon} ${Math.abs(changeVal).toFixed(2)}%` : ''}
            </td>
        </tr>
    );
};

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

export default RateTable;
