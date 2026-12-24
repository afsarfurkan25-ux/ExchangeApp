import React, { useState, useEffect, useMemo } from 'react';
import { useExchange } from '../../hooks/useExchange';
import { parseTurkishPrice, isEmptySellValue } from '../../utils/priceGuard';

interface HistoryPoint {
    price: number;
    label: string;
}

interface ChartSlide {
    title: string;
    icon: string;
    buyPrice: string;
    currentPrice: string;
    spreadPct: string;
    change: string;
    changeVal: number;
    isUp: boolean;
    points: HistoryPoint[];
    subtitle: string;
}

const RING_STORAGE_KEY = 'kurmatik_tv_chart_ring_v1';

function loadPersistedRing(): Record<string, HistoryPoint[]> {
    if (typeof window === 'undefined') return {};
    try {
        const raw = localStorage.getItem(RING_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as Record<string, HistoryPoint[]>;
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function formatTrShortTime(epochOrIso?: string | number): string {
    const ms = typeof epochOrIso === 'number'
        ? epochOrIso
        : (epochOrIso ? Date.parse(epochOrIso) : NaN);
    if (!Number.isFinite(ms) || ms <= 0) return 'Canlı';
    // Türkiye sabit UTC+3
    const tr = new Date(ms + 3 * 3600_000);
    const hh = String(tr.getUTCHours()).padStart(2, '0');
    const mm = String(tr.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

function resolveProductIcon(name: string, type: 'gold' | 'currency'): string {
    const lower = name.toLocaleLowerCase('tr-TR');
    if (lower.includes('bilezik') || lower.includes('22')) return '💍';
    if (lower.includes('24') || lower.includes('has') || lower.includes('gram') || lower.includes('külçe')) return '🥇';
    if (lower.includes('gümüş') || lower.includes('ag')) return '🥈';
    if (lower.includes('dolar') || lower.includes('usd')) return '💵';
    if (lower.includes('euro') || lower.includes('eur')) return '💶';
    if (lower.includes('sterlin') || lower.includes('gbp')) return '💷';
    if (type === 'currency') return '💱';
    return '🪙';
}

const InfoCarousel: React.FC = () => {
    const { displayRates, displaySettings, historyLogs, lastUpdated } = useExchange();
    const chartItemsConfig = displaySettings?.chartItems;
    const [currentSlide, setCurrentSlide] = useState(0);
    const [liveRingBuffer, setLiveRingBuffer] = useState<Record<string, HistoryPoint[]>>(loadPersistedRing);
    const [prevDisplayRates, setPrevDisplayRates] = useState(displayRates);

    // Oturumsuz TV vitrinlerinde dahi gelen gerçek kur değişimlerini kalıcı 24 noktalık halkada biriktir
    if (prevDisplayRates !== displayRates) {
        setPrevDisplayRates(displayRates);
        let changed = false;
        const stampMs = lastUpdated instanceof Date ? lastUpdated.getTime() : 0;
        const nowLabel = stampMs > 0 ? formatTrShortTime(stampMs) : 'Canlı';
        const nextRing: Record<string, HistoryPoint[]> = { ...liveRingBuffer };

        for (const r of displayRates) {
            if (!r.name || r.isVisible === false || isEmptySellValue(r.sell)) continue;
            const sellVal = parseTurkishPrice(r.sell) ?? 0;
            if (sellVal <= 0) continue;
            const existing = nextRing[r.name] ?? [];
            if (existing.length === 0 || existing[existing.length - 1].price !== sellVal) {
                nextRing[r.name] = [...existing, { price: sellVal, label: nowLabel }].slice(-24);
                changed = true;
            }
        }

        if (changed) {
            setLiveRingBuffer(nextRing);
        }
    }

    useEffect(() => {
        if (typeof window === 'undefined' || Object.keys(liveRingBuffer).length === 0) return;
        try {
            localStorage.setItem(RING_STORAGE_KEY, JSON.stringify(liveRingBuffer));
        } catch {
            // ignore quota errors
        }
    }, [liveRingBuffer]);

    // Yalnızca Fiyat Yönetimi listesindeki aktif ve satış fiyatı girilmiş ürünleri (ve seçilmişse Admin'in belirlediği ürünleri) slayt yap
    const slides: ChartSlide[] = useMemo(() => {
        const eligibleRates = displayRates.filter(
            (rate) => rate.isVisible !== false && !isEmptySellValue(rate.sell)
        );
        const configuredNames = Array.isArray(chartItemsConfig)
            ? chartItemsConfig.map((n) => n.trim()).filter(Boolean)
            : null;

        let targetRates = eligibleRates;
        if (configuredNames && configuredNames.length > 0) {
            const allowedSet = new Set(configuredNames);
            const matched = eligibleRates.filter((r) => allowedSet.has(r.name.trim()));
            if (matched.length > 0) {
                targetRates = matched;
            }
        }

        return targetRates
            .map((rate) => {
                const sellNum = parseTurkishPrice(rate.sell) ?? 0;
                const buyNum = parseTurkishPrice(rate.buy) ?? 0;
                if (sellNum <= 0 || buyNum <= 0) return null;

                const normalizedChange = String(rate.change ?? '0').replace('%', '').replace(',', '.');
                const parsedChange = parseFloat(normalizedChange);
                const safeChange = Number.isFinite(parsedChange) && Math.abs(parsedChange) < 95 ? parsedChange : 0;
                const isUp = safeChange >= 0;
                const spreadPct = (((sellNum - buyNum) / buyNum) * 100).toFixed(2);

                // 1. Öncelik: Veritabanı history_logs gerçek fiyat geçmişi
                const dbPoints: HistoryPoint[] = historyLogs
                    .filter((log) => log.item_name === rate.name)
                    .slice(0, 24)
                    .reverse()
                    .map((log) => ({
                        price: parseTurkishPrice(log.new_sell || '') ?? 0,
                        label: formatTrShortTime(log.created_at),
                    }))
                    .filter((pt) => pt.price > 0);

                if (dbPoints.length >= 1 && dbPoints[dbPoints.length - 1].price !== sellNum) {
                    dbPoints.push({ price: sellNum, label: 'Güncel' });
                }

                // 2. Öncelik: Cihazda biriken gerçek canlı kur halkası
                const ringPoints = (liveRingBuffer[rate.name] ?? []).filter((pt) => pt.price > 0);

                let points: HistoryPoint[] = [];
                let subtitle = 'Canlı Fiyat Grafiği';

                if (dbPoints.length >= 2) {
                    points = dbPoints;
                    subtitle = `Son ${dbPoints.length} Fiyat Hareketi`;
                } else if (ringPoints.length >= 2) {
                    points = ringPoints[ringPoints.length - 1].price === sellNum
                        ? ringPoints
                        : [...ringPoints, { price: sellNum, label: 'Güncel' }];
                    subtitle = 'Gün İçi Canlı Trend';
                } else if (Math.abs(safeChange) >= 0.01) {
                    // 3. Öncelik: Ürünün gerçek değişim yüzdesinden önceki kapanış -> güncel satış trendi
                    const prevRef = Number((sellNum / (1 + safeChange / 100)).toFixed(2));
                    if (Number.isFinite(prevRef) && prevRef > 0) {
                        const midPrice = Number(((prevRef + sellNum) / 2).toFixed(2));
                        points = [
                            { price: prevRef, label: 'Önceki' },
                            { price: midPrice, label: '' },
                            { price: sellNum, label: 'Güncel' },
                        ];
                        subtitle = 'Önceki Kapanış → Güncel';
                    }
                }

                if (points.length < 2) {
                    points = [
                        { price: buyNum, label: 'Alış' },
                        { price: Number(((buyNum + sellNum) / 2).toFixed(2)), label: '' },
                        { price: sellNum, label: 'Satış' },
                    ];
                    subtitle = 'Alış → Satış Makas Grafiği';
                }

                return {
                    title: rate.name,
                    icon: resolveProductIcon(rate.name, rate.type),
                    buyPrice: rate.buy,
                    currentPrice: rate.sell,
                    spreadPct,
                    change: `${isUp ? '+' : ''}${safeChange.toFixed(2)}%`,
                    changeVal: safeChange,
                    isUp,
                    points,
                    subtitle,
                };
            })
            .filter((s): s is ChartSlide => s !== null);
    }, [displayRates, chartItemsConfig, historyLogs, liveRingBuffer]);

    useEffect(() => {
        if (slides.length <= 1) return;
        const interval = setInterval(() => {
            setCurrentSlide((prev) => (prev + 1) % slides.length);
        }, 7000);
        return () => clearInterval(interval);
    }, [slides.length]);

    if (slides.length === 0) return null;

    const safeSlideIndex = currentSlide % slides.length;
    const slide = slides[safeSlideIndex];
    if (!slide) return null;

    const renderChart = (pts: HistoryPoint[], changeVal: number, slideIdx: number) => {
        const width = 260;
        const height = 104;
        const pad = { top: 10, right: 12, bottom: 18, left: 46 };
        const chartW = width - pad.left - pad.right;
        const chartH = height - pad.top - pad.bottom;

        const values = pts.map((p) => p.price);
        const rawMin = Math.min(...values);
        const rawMax = Math.max(...values);
        const padRange = rawMax === rawMin ? Math.max(rawMax * 0.005, 1) : (rawMax - rawMin) * 0.12;
        const minVal = Math.max(0, rawMin - padRange);
        const maxVal = rawMax + padRange;
        const range = maxVal - minVal || 1;

        const coords = pts.map((pt, i) => ({
            x: pad.left + (i / Math.max(1, pts.length - 1)) * chartW,
            y: pad.top + chartH - ((pt.price - minVal) / range) * chartH,
        }));

        const pathD = coords.map((p, i) => {
            if (i === 0) return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
            const prev = coords[i - 1];
            const cpx1 = (prev.x + (p.x - prev.x) * 0.4).toFixed(1);
            const cpx2 = (prev.x + (p.x - prev.x) * 0.6).toFixed(1);
            return `C ${cpx1} ${prev.y.toFixed(1)} ${cpx2} ${p.y.toFixed(1)} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
        }).join(' ');

        const firstPt = coords[0];
        const lastPt = coords[coords.length - 1];
        const fillD = `${pathD} L ${lastPt.x.toFixed(1)} ${(pad.top + chartH).toFixed(1)} L ${firstPt.x.toFixed(1)} ${(pad.top + chartH).toFixed(1)} Z`;

        const lineColor = changeVal > 0 ? '#22C55E' : changeVal < 0 ? '#F87171' : '#F5D56E';
        const gradId = `tvChartGrad-${slideIdx}`;

        const yTicks = [0, 0.5, 1].map((t) => ({
            val: minVal + range * t,
            y: pad.top + chartH - t * chartH,
        }));

        const firstLabel = pts[0]?.label || '';
        const lastLabel = pts[pts.length - 1]?.label || 'Güncel';

        return (
            <svg
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="xMidYMid meet"
                style={{ width: '100%', height: '100%', maxHeight: '115px', display: 'block' }}
            >
                <defs>
                    <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={lineColor} stopOpacity="0.32" />
                        <stop offset="100%" stopColor={lineColor} stopOpacity="0.02" />
                    </linearGradient>
                </defs>

                {yTicks.map((tick, i) => (
                    <g key={i}>
                        <line
                            x1={pad.left}
                            y1={tick.y}
                            x2={pad.left + chartW}
                            y2={tick.y}
                            stroke="rgba(255,255,255,0.08)"
                            strokeDasharray={i === 1 ? '3 3' : undefined}
                            strokeWidth="1"
                        />
                        <text
                            x={pad.left - 5}
                            y={tick.y + 3}
                            fill="#94A3B8"
                            fontSize="8.5"
                            fontWeight="600"
                            textAnchor="end"
                            fontFamily="'JetBrains Mono', monospace"
                        >
                            {tick.val >= 100 ? Math.round(tick.val).toLocaleString('tr-TR') : tick.val.toFixed(2)}
                        </text>
                    </g>
                ))}

                {firstLabel && (
                    <text
                        x={pad.left}
                        y={height - 3}
                        fill="#64748B"
                        fontSize="8"
                        textAnchor="start"
                        fontFamily="'JetBrains Mono', monospace"
                    >
                        {firstLabel}
                    </text>
                )}
                {lastLabel && (
                    <text
                        x={pad.left + chartW}
                        y={height - 3}
                        fill="#94A3B8"
                        fontSize="8"
                        fontWeight="700"
                        textAnchor="end"
                        fontFamily="'JetBrains Mono', monospace"
                    >
                        {lastLabel}
                    </text>
                )}

                <path d={fillD} fill={`url(#${gradId})`} />
                <path
                    d={pathD}
                    fill="none"
                    stroke={lineColor}
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                />
                <circle cx={lastPt.x} cy={lastPt.y} r="3.5" fill={lineColor} />
                <circle cx={lastPt.x} cy={lastPt.y} r="6.5" fill="none" stroke={lineColor} strokeWidth="1.2" opacity="0.45" />
            </svg>
        );
    };

    return (
        <div style={{
            background: 'linear-gradient(145deg, rgba(20, 28, 50, 0.88), rgba(13, 18, 36, 0.96))',
            borderRadius: '10px',
            border: '1px solid rgba(212, 167, 49, 0.22)',
            overflow: 'hidden',
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            position: 'relative',
        }}>
            {/* Slayt içeriği — JS opacity:0 zamanlayıcısı yerine saf CSS yumuşak geçiş (asla kararmış takılı kalmaz!) */}
            <div
                key={`${safeSlideIndex}-${slide.title}`}
                className="carousel-slide-body"
                style={{
                    padding: 'clamp(8px, 1.2vh, 13px)',
                    flex: 1,
                    minHeight: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: '6px',
                    boxSizing: 'border-box',
                    animation: 'kurmatikSlideIn 0.26s ease-out',
                }}
            >
                {/* Header */}
                <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '6px',
                    flexShrink: 0,
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flex: 1 }}>
                        <span style={{ fontSize: '18px', flexShrink: 0 }}>{slide.icon}</span>
                        <div style={{ minWidth: 0 }}>
                            <div style={{
                                fontFamily: "'Playfair Display', Georgia, serif",
                                fontSize: '13.5px',
                                fontWeight: 800,
                                color: '#F5D56E',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                            }}>{slide.title}</div>
                            <div style={{
                                fontSize: '9px',
                                color: '#94A3B8',
                                fontFamily: 'var(--font-mono)',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                            }}>{slide.subtitle}</div>
                        </div>
                    </div>
                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 'clamp(13px, 1.3vw, 15.5px)',
                            fontWeight: 800,
                            color: '#F8FAFC',
                            whiteSpace: 'nowrap',
                        }}>₺{slide.currentPrice}</div>
                        <div style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: '11px',
                            fontWeight: 700,
                            color: slide.changeVal > 0 ? '#22C55E' : slide.changeVal < 0 ? '#F87171' : '#94A3B8',
                            whiteSpace: 'nowrap',
                        }}>
                            {slide.changeVal > 0 ? '▲' : slide.changeVal < 0 ? '▼' : '•'} {slide.change}
                        </div>
                    </div>
                </div>

                {/* Responsive SVG Trend Chart */}
                <div className="carousel-chart-box" style={{
                    flex: 1,
                    minHeight: 0,
                    background: 'rgba(9, 13, 24, 0.72)',
                    borderRadius: '8px',
                    border: '1px solid rgba(212, 167, 49, 0.14)',
                    padding: '4px 6px 2px 2px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                }}>
                    {renderChart(slide.points, slide.changeVal, safeSlideIndex)}
                </div>

                {/* Alt Kompakt Alış / Satış / Makas Özeti */}
                <div style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '6px',
                    flexShrink: 0,
                }}>
                    <div style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '4px 8px',
                        borderRadius: '6px',
                        background: 'rgba(59, 130, 246, 0.1)',
                        border: '1px solid rgba(59, 130, 246, 0.22)',
                    }}>
                        <span style={{ fontSize: '9.5px', fontWeight: 700, color: '#93C5FD' }}>ALIŞ</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11.5px', fontWeight: 700, color: '#E2E8F0' }}>{slide.buyPrice}</span>
                    </div>
                    <div style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '4px 8px',
                        borderRadius: '6px',
                        background: 'rgba(245, 213, 110, 0.1)',
                        border: '1px solid rgba(245, 213, 110, 0.24)',
                    }}>
                        <span style={{ fontSize: '9.5px', fontWeight: 700, color: '#F5D56E' }}>MAKAS</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11.5px', fontWeight: 700, color: '#F5D56E' }}>%{slide.spreadPct}</span>
                    </div>
                </div>
            </div>

            {/* Slide indicators */}
            <div style={{
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '4px',
                padding: '2px 8px clamp(5px, 0.8vh, 8px)',
                flexShrink: 0,
            }}>
                {slides.map((s, i) => (
                    <button
                        key={s.title}
                        type="button"
                        tabIndex={-1}
                        aria-label={`${s.title} grafiği`}
                        onClick={() => setCurrentSlide(i)}
                        style={{
                            width: i === safeSlideIndex ? '16px' : '5px',
                            height: '5px',
                            borderRadius: '3px',
                            border: 'none',
                            background: i === safeSlideIndex
                                ? 'linear-gradient(90deg, #D4A731, #F5D56E)'
                                : 'rgba(148, 163, 184, 0.32)',
                            cursor: 'pointer',
                            padding: 0,
                            transition: 'all 0.25s ease',
                        }}
                    />
                ))}
            </div>

            <style>{`
                @keyframes kurmatikSlideIn {
                    from { opacity: 0.6; transform: translateY(3px); }
                    to   { opacity: 1; transform: translateY(0); }
                }
            `}</style>
        </div>
    );
};

export default InfoCarousel;
