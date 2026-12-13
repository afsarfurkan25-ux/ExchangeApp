import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useExchange } from '../../hooks/useExchange';
import { parseTurkishPrice } from '../../utils/priceGuard';

interface ChartSlide {
    title: string;
    icon: string;
    buyPrice: string;
    currentPrice: string;
    spreadPct: string;
    change: string;
    isUp: boolean;
    data: number[];
    hasRealHistory: boolean;
}

const InfoCarousel: React.FC = () => {
    const { displayRates, historyLogs } = useExchange();
    const [currentSlide, setCurrentSlide] = useState(0);
    const [isAnimating, setIsAnimating] = useState(false);
    const [slideDirection, setSlideDirection] = useState<'left' | 'right'>('left');
    const [liveRingBuffer, setLiveRingBuffer] = useState<Record<string, number[]>>({});
    const [prevDisplayRates, setPrevDisplayRates] = useState(displayRates);
    const animTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const isAnimatingRef = React.useRef(false);

    // STRESS-12: Oturumsuz TV vitrinlerinde gelen gerçek canlı fiyatları bellek içi 28 noktalık halkada biriktir (sentetik veri üretmez)
    if (prevDisplayRates !== displayRates) {
        setPrevDisplayRates(displayRates);
        let changed = false;
        const nextRing: Record<string, number[]> = { ...liveRingBuffer };
        for (const r of displayRates) {
            if (!r.name || r.isVisible === false) continue;
            const sellVal = parseTurkishPrice(r.sell) ?? 0;
            if (sellVal <= 0) continue;
            const existing = nextRing[r.name] ?? [];
            if (existing.length === 0 || existing[existing.length - 1] !== sellVal) {
                nextRing[r.name] = [...existing, sellVal].slice(-28);
                changed = true;
            }
        }
        if (changed) {
            setLiveRingBuffer(nextRing);
        }
    }

    useEffect(() => {
        return () => {
            if (animTimerRef.current) clearTimeout(animTimerRef.current);
        };
    }, []);

    const slides: ChartSlide[] = useMemo(() => {
        const targetRates = [
            { name: 'Gram Altın', icon: '🥇' },
            { name: '22 Ayar Bilezik', icon: '💍' },
            { name: 'Çeyrek Altın', icon: '🪙' },
            { name: 'Amerikan Doları', icon: '💵' },
            { name: 'Euro', icon: '💶' },
            { name: 'Gümüş (Gram)', icon: '🥈' },
        ];

        return targetRates.map((target) => {
            const rate = displayRates.find(r => r.name === target.name);
            if (!rate || rate.isVisible === false) return null;

            const sellNum = parseTurkishPrice(rate.sell) ?? 0;
            const buyNum = parseTurkishPrice(rate.buy) ?? 0;
            if (sellNum <= 0) return null;

            const normalizedChange = String(rate.change ?? '0').replace('%', '').replace(',', '.');
            const changeVal = parseFloat(normalizedChange);
            const safeChange = Number.isFinite(changeVal) ? changeVal : 0;
            const isUp = safeChange >= 0;
            const spreadPct = buyNum > 0 ? (((sellNum - buyNum) / buyNum) * 100).toFixed(2) : '0.00';

            // Yalnızca gerçek history_logs verisi (>= 2 kayıt) varsa grafik çiz; sentetik dalga üretme (BUG-09)
            const historyPoints = historyLogs
                .filter((log) => log.item_name === target.name)
                .slice(0, 28)
                .reverse()
                .map((log) => parseTurkishPrice(log.new_sell || log.new_buy || '') ?? 0)
                .filter((v) => v > 0);

            if (historyPoints.length >= 1 && historyPoints[historyPoints.length - 1] !== sellNum) {
                historyPoints.push(sellNum);
            }

            const ringPoints = liveRingBuffer[target.name] ?? [];
            const effectivePoints = historyPoints.length >= 2 ? historyPoints : ringPoints;
            const hasRealHistory = effectivePoints.length >= 2;

            return {
                title: target.name,
                icon: target.icon,
                buyPrice: rate.buy,
                currentPrice: rate.sell,
                spreadPct,
                change: `${isUp ? '+' : ''}${safeChange.toFixed(2)}%`,
                isUp,
                data: hasRealHistory ? effectivePoints : [],
                hasRealHistory,
            };
        }).filter((s): s is ChartSlide => s !== null);
    }, [displayRates, historyLogs, liveRingBuffer]);

    const nextSlide = useCallback(() => {
        if (slides.length <= 1 || isAnimatingRef.current) return;
        isAnimatingRef.current = true;
        setSlideDirection('left');
        setIsAnimating(true);
        if (animTimerRef.current) clearTimeout(animTimerRef.current);
        animTimerRef.current = setTimeout(() => {
            setCurrentSlide((prev) => (prev + 1) % slides.length);
            isAnimatingRef.current = false;
            setIsAnimating(false);
        }, 500);
    }, [slides.length]);

    useEffect(() => {
        // Only run interval if we have more than 1 slide
        if (slides.length <= 1) return;

        const interval = setInterval(nextSlide, 10000);
        return () => clearInterval(interval);
    }, [nextSlide, slides.length]);

    if (slides.length === 0) return null;

    const renderChart = (data: number[], isUp: boolean, slideIdx: number = currentSlide) => {
        const width = 270;
        const height = 130;
        const padding = { top: 10, right: 10, bottom: 20, left: 40 };
        const gradId = `chartGrad-${slideIdx}-${isUp ? 'up' : 'down'}`;
        const chartW = width - padding.left - padding.right;
        const chartH = height - padding.top - padding.bottom;

        const minVal = Math.min(...data);
        const maxVal = Math.max(...data);
        const range = maxVal - minVal || 1;

        const points = data.map((val, i) => {
            const x = padding.left + (i / (data.length - 1)) * chartW;
            const y = padding.top + chartH - ((val - minVal) / range) * chartH;
            return { x, y };
        });

        const pathD = points.map((p, i) => {
            if (i === 0) return `M ${p.x} ${p.y}`;
            const prev = points[i - 1];
            const cpx1 = prev.x + (p.x - prev.x) * 0.4;
            const cpx2 = prev.x + (p.x - prev.x) * 0.6;
            return `C ${cpx1} ${prev.y} ${cpx2} ${p.y} ${p.x} ${p.y}`;
        }).join(' ');

        // Gradient fill path
        const lastPoint = points[points.length - 1];
        const firstPoint = points[0];
        const fillD = `${pathD} L ${lastPoint.x} ${padding.top + chartH} L ${firstPoint.x} ${padding.top + chartH} Z`;

        // Y-axis labels (4 ticks)
        const yLabels = [];
        for (let i = 0; i <= 3; i++) {
            const val = minVal + (range * i) / 3;
            const y = padding.top + chartH - (i / 3) * chartH;
            yLabels.push({ val, y });
        }

        // X-axis labels (days)
        const days = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];
        const today = new Date().getDay();
        const orderedDays = [];
        for (let i = 6; i >= 0; i--) {
            orderedDays.push(days[(today - i + 7) % 7]);
        }

        const lineColor = '#D4A731';

        return (
            <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ overflow: 'visible' }}>
                <defs>
                    <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={lineColor} stopOpacity="0.25" />
                        <stop offset="100%" stopColor={lineColor} stopOpacity="0" />
                    </linearGradient>
                    <filter id="glow">
                        <feGaussianBlur stdDeviation="2" result="coloredBlur" />
                        <feMerge>
                            <feMergeNode in="coloredBlur" />
                            <feMergeNode in="SourceGraphic" />
                        </feMerge>
                    </filter>
                </defs>

                {/* Grid lines */}
                {yLabels.map((label, i) => (
                    <g key={i}>
                        <line
                            x1={padding.left} y1={label.y}
                            x2={padding.left + chartW} y2={label.y}
                            stroke="rgba(255,255,255,0.06)" strokeWidth="1"
                        />
                        <text
                            x={padding.left - 4} y={label.y + 3}
                            fill="#5A6480" fontSize="8" textAnchor="end"
                            fontFamily="'JetBrains Mono', monospace"
                        >
                            {label.val >= 100 ? Math.round(label.val).toLocaleString('tr-TR') : label.val.toFixed(2)}
                        </text>
                    </g>
                ))}

                {/* X-axis day labels */}
                {orderedDays.map((day, i) => (
                    <text
                        key={i}
                        x={padding.left + (i / 6) * chartW}
                        y={height - 4}
                        fill="#5A6480" fontSize="8" textAnchor="middle"
                        fontFamily="'JetBrains Mono', monospace"
                    >
                        {day}
                    </text>
                ))}

                {/* Area fill */}
                <path d={fillD} fill={`url(#${gradId})`} />

                {/* Main line */}
                <path
                    d={pathD}
                    fill="none"
                    stroke={lineColor}
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    filter="url(#glow)"
                />

                {/* End dot */}
                <circle
                    cx={lastPoint.x} cy={lastPoint.y}
                    r="3" fill={lineColor}
                    filter="url(#glow)"
                />
                <circle
                    cx={lastPoint.x} cy={lastPoint.y}
                    r="6" fill="none" stroke={lineColor}
                    strokeWidth="1" opacity="0.4"
                />
            </svg>
        );
    };

    const safeSlideIndex = slides.length > 0 ? currentSlide % slides.length : 0;
    const slide = slides[safeSlideIndex];
    if (!slide) return null;

    return (
        <div style={{
            background: 'linear-gradient(145deg, rgba(20, 28, 50, 0.8), rgba(15, 20, 40, 0.9))',
            borderRadius: '12px',
            border: '1px solid rgba(212, 167, 49, 0.12)',
            overflow: 'hidden',
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            position: 'relative',
        }}>
            {/* Slide content */}
            <div
                style={{
                    padding: '16px',
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    boxSizing: 'border-box',
                    transition: 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1)',
                    opacity: isAnimating ? 0 : 1,
                    transform: isAnimating
                        ? `translateX(${slideDirection === 'left' ? '-30px' : '30px'})`
                        : 'translateX(0)',
                }}
            >
                {/* Header */}
                <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '8px',
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontSize: '20px' }}>{slide.icon}</span>
                        <div>
                            <div style={{
                                fontFamily: "'Playfair Display', serif",
                                fontSize: '14px',
                                fontWeight: 700,
                                color: '#F5D56E',
                            }}>{slide.title}</div>
                            <div style={{
                                fontSize: '10px',
                                color: '#5A6480',
                                fontFamily: 'var(--font-mono)',
                            }}>{slide.hasRealHistory ? 'Gerçek Fiyat Geçmişi' : 'Güncel Vitrin Özeti'}</div>
                        </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                        <div style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: '16px',
                            fontWeight: 700,
                            color: '#C8D4E8',
                        }}>₺{slide.currentPrice}</div>
                        <div style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: '12px',
                            fontWeight: 700,
                            color: slide.isUp ? '#22C55E' : '#EF4444',
                        }}>
                            {slide.isUp ? '▲' : '▼'} {slide.change}
                        </div>
                    </div>
                </div>

                {/* Chart or Honest Live Summary */}
                <div style={{
                    flex: 1,
                    background: 'rgba(10, 14, 26, 0.6)',
                    borderRadius: '10px',
                    border: '1px solid rgba(212, 167, 49, 0.08)',
                    padding: slide.hasRealHistory ? '8px 4px 0' : '12px 14px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: '140px'
                }}>
                    {slide.hasRealHistory ? (
                        renderChart(slide.data, slide.isUp, safeSlideIndex)
                    ) : (
                        <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', borderRadius: '8px', background: 'rgba(59, 130, 246, 0.08)', border: '1px solid rgba(59, 130, 246, 0.18)' }}>
                                <span style={{ fontSize: '11px', fontWeight: 700, color: '#8B97B8', letterSpacing: '0.8px' }}>ALIŞ</span>
                                <span style={{ fontFamily: 'var(--font-mono)', fontSize: '15px', fontWeight: 700, color: '#7EB8FF' }}>₺{slide.buyPrice}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', borderRadius: '8px', background: 'rgba(245, 213, 110, 0.08)', border: '1px solid rgba(245, 213, 110, 0.2)' }}>
                                <span style={{ fontSize: '11px', fontWeight: 700, color: '#8B97B8', letterSpacing: '0.8px' }}>SATIŞ</span>
                                <span style={{ fontFamily: 'var(--font-mono)', fontSize: '15px', fontWeight: 700, color: '#F5D56E' }}>₺{slide.currentPrice}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 4px', fontSize: '11px', color: '#5A6480' }}>
                                <span>Alış / Satış Makası</span>
                                <span style={{ fontFamily: 'var(--font-mono)', color: '#C8D4E8', fontWeight: 600 }}>%{slide.spreadPct}</span>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Slide indicators */}
            <div style={{
                display: 'flex',
                justifyContent: 'center',
                gap: '5px',
                paddingBottom: '10px',
            }}>
                {slides.map((s, i) => (
                    <button
                        key={s.title}
                        tabIndex={-1}
                        aria-label={`${s.title} grafiği`}
                        onClick={() => {
                            if (i === safeSlideIndex || isAnimatingRef.current) return;
                            isAnimatingRef.current = true;
                            setSlideDirection(i > safeSlideIndex ? 'left' : 'right');
                            setIsAnimating(true);
                            if (animTimerRef.current) clearTimeout(animTimerRef.current);
                            animTimerRef.current = setTimeout(() => {
                                setCurrentSlide(i);
                                isAnimatingRef.current = false;
                                setIsAnimating(false);
                            }, 500);
                        }}
                        style={{
                            width: i === safeSlideIndex ? '20px' : '6px',
                            height: '6px',
                            borderRadius: '3px',
                            border: 'none',
                            background: i === safeSlideIndex
                                ? 'linear-gradient(90deg, #D4A731, #F5D56E)'
                                : 'rgba(139, 151, 184, 0.3)',
                            cursor: 'pointer',
                            padding: 0,
                            transition: 'all 0.3s ease',
                        }}
                    />
                ))}
            </div>
        </div>
    );
};

export default InfoCarousel;
