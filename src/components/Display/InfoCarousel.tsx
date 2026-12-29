import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useExchange } from '../../hooks/useExchange';
import { useOptionalShowcaseCore, useOptionalShowcaseHistory } from '../../context/ShowcaseContexts';
import type { HistoryLog, Rate, Settings } from '../../context/ExchangeContext';
import { parseTurkishPrice, isEmptySellValue, formatDisplayPrice } from '../../utils/priceGuard';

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

const LEGACY_RING_STORAGE_KEYS = ['kurmatik_tv_chart_ring_v1', 'kurmatik_tv_chart_ring_v2'];
const RING_STORAGE_KEY = 'kurmatik_tv_chart_ring_v3';
const MAX_CHART_POINTS = 10;

function loadPersistedRing(): Record<string, HistoryPoint[]> {
    if (typeof window === 'undefined') return {};
    try {
        for (const k of LEGACY_RING_STORAGE_KEYS) {
            localStorage.removeItem(k);
        }
        const raw = localStorage.getItem(RING_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as Record<string, HistoryPoint[]>;
        if (!parsed || typeof parsed !== 'object') return {};
        const trimmed: Record<string, HistoryPoint[]> = {};
        for (const [key, pts] of Object.entries(parsed)) {
            if (Array.isArray(pts)) {
                trimmed[key] = pts.slice(-MAX_CHART_POINTS);
            }
        }
        return trimmed;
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

const InfoCarouselLegacyBridge: React.FC = () => {
    const { displayRates, displaySettings, historyLogs, lastUpdated } = useExchange();
    return (
        <InfoCarouselView
            displayRates={displayRates}
            displaySettings={displaySettings}
            historyLogs={historyLogs}
            lastUpdated={lastUpdated}
        />
    );
};

const InfoCarousel: React.FC = () => {
    const core = useOptionalShowcaseCore();
    const history = useOptionalShowcaseHistory();
    if (core) {
        return (
            <InfoCarouselView
                displayRates={core.displayRates}
                displaySettings={core.displaySettings}
                historyLogs={history ?? []}
                lastUpdated={core.lastUpdated}
                hasHydratedRealRates={core.hasHydratedRealRates}
            />
        );
    }
    return <InfoCarouselLegacyBridge />;
};

const StaticChartDefs = React.memo(() => (
    <defs>
        <linearGradient id="tvChartGradUp" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#22C55E" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#22C55E" stopOpacity="0.02" />
        </linearGradient>
        <linearGradient id="tvChartGradDown" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#F87171" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#F87171" stopOpacity="0.02" />
        </linearGradient>
        <linearGradient id="tvChartGradFlat" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#F5D56E" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#F5D56E" stopOpacity="0.02" />
        </linearGradient>
    </defs>
));

const TrendChartSvg = React.memo<{
    pts: HistoryPoint[];
    changeVal: number;
    width: number;
    height: number;
}>(({ pts, width, height }) => {
    const values = pts.map((p) => p.price);
    const rawMin = Math.min(...values);
    const rawMax = Math.max(...values);
    const isFlat = Math.abs(rawMax - rawMin) < 1e-6;
    const minVal = rawMin;
    const maxVal = rawMax;
    const range = maxVal - minVal;

    const fmtTick = (val: number) =>
        val >= 100 ? Math.round(val).toLocaleString('tr-TR') : val.toFixed(2);
    const bottomLabelText = fmtTick(minVal);
    const topLabelText = fmtTick(maxVal);
    const maxLabelLen = Math.max(bottomLabelText.length, topLabelText.length);
    const dynamicLeftPad = Math.max(46, Math.ceil(maxLabelLen * 6.8 + 10));

    const pad = { top: 18, right: 12, bottom: 26, left: dynamicLeftPad };
    const chartW = Math.max(60, width - pad.left - pad.right);
    const chartH = Math.max(50, height - pad.top - pad.bottom);

    // Fiyat değişmediyse düz yatay çizgi (2 referans çizgisinin tam ortasında).
    // Fiyat değiştiyse alt çizgi = eski/en düşük fiyat, üst çizgi = yeni/en yüksek fiyat.
    const coords = pts.map((pt, i) => ({
        x: pad.left + (i / Math.max(1, pts.length - 1)) * chartW,
        y: isFlat
            ? pad.top + chartH / 2
            : pad.top + chartH - ((pt.price - minVal) / range) * chartH,
    }));

    const firstPt = coords[0];
    const lastPt = coords[coords.length - 1];
    const pathD = isFlat
        ? `M ${firstPt.x.toFixed(1)} ${firstPt.y.toFixed(1)} L ${lastPt.x.toFixed(1)} ${lastPt.y.toFixed(1)}`
        : coords.map((p, i) => {
            if (i === 0) return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
            const prev = coords[i - 1];
            const cpx1 = (prev.x + (p.x - prev.x) * 0.4).toFixed(1);
            const cpx2 = (prev.x + (p.x - prev.x) * 0.6).toFixed(1);
            return `C ${cpx1} ${prev.y.toFixed(1)} ${cpx2} ${p.y.toFixed(1)} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
        }).join(' ');

    const fillD = `${pathD} L ${lastPt.x.toFixed(1)} ${(pad.top + chartH).toFixed(1)} L ${firstPt.x.toFixed(1)} ${(pad.top + chartH).toFixed(1)} Z`;

    const firstPrice = pts[0]?.price ?? 0;
    const lastPrice = pts[pts.length - 1]?.price ?? firstPrice;
    const curveDelta = isFlat ? 0 : lastPrice - firstPrice;
    const lineColor = curveDelta > 0 ? '#22C55E' : curveDelta < 0 ? '#F87171' : '#F5D56E';
    // 3 sabit SVG gradyan kimliği: slayt değişiminde gradyan ID yeniden yaratılmadığı için 1 karelik siyah dolgu flaşı sıfırlanır!
    const gradId = curveDelta > 0 ? 'tvChartGradUp' : curveDelta < 0 ? 'tvChartGradDown' : 'tvChartGradFlat';

    // Yalnızca 2 referans çizgisi: alt = eski/en düşük fiyat, üst = yeni/en yüksek fiyat
    const yTicks = [
        { label: bottomLabelText, y: pad.top + chartH },
        { label: topLabelText, y: pad.top },
    ];

    const firstLabel = pts[0]?.label || '';
    const lastLabel = pts[pts.length - 1]?.label || 'Güncel';

    return (
        <svg
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="xMidYMid meet"
            style={{ width: '100%', height: '100%', display: 'block' }}
        >
            <StaticChartDefs />

            {yTicks.map((tick, i) => (
                <g key={i}>
                    <line
                        x1={pad.left}
                        y1={tick.y}
                        x2={pad.left + chartW}
                        y2={tick.y}
                        stroke="rgba(255,255,255,0.12)"
                        strokeWidth="1"
                    />
                    <text
                        x={pad.left - 6}
                        y={tick.y + 3.5}
                        fill="#94A3B8"
                        fontSize="10.5"
                        fontWeight="700"
                        textAnchor="end"
                        fontFamily="'JetBrains Mono', monospace"
                    >
                        {tick.label}
                    </text>
                </g>
            ))}

            {firstLabel && (
                <text
                    x={pad.left}
                    y={height - 4}
                    fill="#64748B"
                    fontSize="10"
                    textAnchor="start"
                    fontFamily="'JetBrains Mono', monospace"
                >
                    {firstLabel}
                </text>
            )}
            {lastLabel && (
                <text
                    x={pad.left + chartW}
                    y={height - 4}
                    fill="#94A3B8"
                    fontSize="10"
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
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
            <circle cx={lastPt.x} cy={lastPt.y} r="4.2" fill={lineColor} />
            <circle cx={lastPt.x} cy={lastPt.y} r="8" fill="none" stroke={lineColor} strokeWidth="1.4" opacity="0.45" />
        </svg>
    );
});

const InfoCarouselView: React.FC<{
    displayRates: Rate[];
    displaySettings: Settings;
    historyLogs: HistoryLog[];
    lastUpdated: Date;
    hasHydratedRealRates?: boolean;
}> = React.memo(({ displayRates, displaySettings, historyLogs, lastUpdated, hasHydratedRealRates }) => {
    const chartItemsConfig = displaySettings?.chartItems;
    const [currentSlide, setCurrentSlide] = useState(0);
    const [liveRingBuffer, setLiveRingBuffer] = useState<Record<string, HistoryPoint[]>>(loadPersistedRing);
    const [chartEl, setChartEl] = useState<HTMLDivElement | null>(null);
    const [chartSize, setChartSize] = useState<{ w: number; h: number }>({ w: 260, h: 280 });
    const lastRingSigRef = useRef<string>('');
    const lastPersistedRingSigRef = useRef<string>('');
    const lastUpdatedRef = useRef<Date>(lastUpdated);

    useEffect(() => {
        lastUpdatedRef.current = lastUpdated;
    }, [lastUpdated]);

    useEffect(() => {
        if (!chartEl) return;
        let resizeTimer: ReturnType<typeof setTimeout> | null = null;
        const applyMeasure = () => {
            const rect = chartEl.getBoundingClientRect();
            const nextW = Math.max(160, Math.round(rect.width - 10));
            const nextH = Math.max(96, Math.round(rect.height - 8));
            setChartSize((prev) =>
                Math.abs(prev.w - nextW) > 2 || Math.abs(prev.h - nextH) > 2
                    ? { w: nextW, h: nextH }
                    : prev
            );
        };
        applyMeasure();
        if (typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(() => {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(applyMeasure, 150);
        });
        ro.observe(chartEl);
        return () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            ro.disconnect();
        };
    }, [chartEl]);

    // Oturumsuz TV vitrinlerinde dahi gelen gerçek kur değişimlerini render dışındaki güvenli efektte 10 noktalık halkada biriktir.
    // ÖNEMLİ: Gerçek kurlar yüklenmeden önce (defaultRates = 3082 TL, isStale=true) yer tutucu değerleri ASLA grafiğe kaydetme!
    useEffect(() => {
        if (hasHydratedRealRates === false) return;
        const freshRates = displayRates.filter(
            (r) => Boolean(r.name) && r.isVisible !== false && !r.isStale && !isEmptySellValue(r.sell)
        );
        if (freshRates.length === 0) return;

        const ringSig = freshRates
            .map((r) => `${r.name}=${r.sell}`)
            .join('|');
        if (ringSig === lastRingSigRef.current) return;
        lastRingSigRef.current = ringSig;

        const stampMs = lastUpdatedRef.current instanceof Date ? lastUpdatedRef.current.getTime() : 0;
        const nowLabel = stampMs > 0 ? formatTrShortTime(stampMs) : 'Canlı';
        const timer = setTimeout(() => {
            setLiveRingBuffer((prev) => {
                let changed = false;
                const activeNames = new Set(displayRates.map((r) => r.name).filter(Boolean));
                const nextRing: Record<string, HistoryPoint[]> = {};
                for (const [k, v] of Object.entries(prev)) {
                    if (activeNames.has(k)) {
                        nextRing[k] = v;
                    } else {
                        changed = true;
                    }
                }
                for (const r of freshRates) {
                    const sellVal = parseTurkishPrice(r.sell) ?? 0;
                    if (sellVal <= 0) continue;
                    const existing = nextRing[r.name] ?? [];
                    if (existing.length === 0 || existing[existing.length - 1].price !== sellVal) {
                        nextRing[r.name] = [...existing, { price: sellVal, label: nowLabel }].slice(-MAX_CHART_POINTS);
                        changed = true;
                    }
                }
                return changed ? nextRing : prev;
            });
        }, 0);
        return () => clearTimeout(timer);
    }, [displayRates, hasHydratedRealRates]);

    // 7/24 Stabilizasyon (Madde 5): TV flash hafızasını yormamak ve ana iş parçacığını tutmamak için 30 sn gecikmeli + içerik imzalı yazım
    useEffect(() => {
        if (typeof window === 'undefined' || Object.keys(liveRingBuffer).length === 0) return;
        const timer = setTimeout(() => {
            try {
                const serialized = JSON.stringify(liveRingBuffer);
                if (lastPersistedRingSigRef.current === '') {
                    const existing = localStorage.getItem(RING_STORAGE_KEY);
                    if (existing === serialized) {
                        lastPersistedRingSigRef.current = existing;
                        return;
                    }
                }
                if (serialized === lastPersistedRingSigRef.current) return;
                localStorage.setItem(RING_STORAGE_KEY, serialized);
                lastPersistedRingSigRef.current = serialized;
            } catch {
                // ignore quota errors
            }
        }, 30_000);
        return () => clearTimeout(timer);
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

                // 1. Öncelik: Veritabanı history_logs gerçek fiyat geçmişi (son 10 geçerli satış verisi)
                let dbPoints: HistoryPoint[] = historyLogs
                    .filter((log) => log.item_name === rate.name)
                    .map((log) => ({
                        price: parseTurkishPrice(log.new_sell || '') ?? 0,
                        label: formatTrShortTime(log.created_at),
                    }))
                    .filter((pt) => pt.price > 0)
                    .slice(0, MAX_CHART_POINTS)
                    .reverse();

                if (dbPoints.length >= 1 && dbPoints[dbPoints.length - 1].price !== sellNum) {
                    dbPoints = [...dbPoints, { price: sellNum, label: 'Güncel' }].slice(-MAX_CHART_POINTS);
                }

                // 2. Öncelik: Cihazda biriken gerçek canlı kur halkası (son 10 nokta)
                const ringPoints = (liveRingBuffer[rate.name] ?? [])
                    .filter((pt) => pt.price > 0)
                    .slice(-MAX_CHART_POINTS);

                let points: HistoryPoint[] = [];
                let subtitle = 'Canlı Fiyat Grafiği';

                if (dbPoints.length >= 2) {
                    points = dbPoints;
                    subtitle = `Son ${dbPoints.length} Fiyat Hareketi`;
                } else if (ringPoints.length >= 2) {
                    points = ringPoints[ringPoints.length - 1].price === sellNum
                        ? ringPoints
                        : [...ringPoints, { price: sellNum, label: 'Güncel' }].slice(-MAX_CHART_POINTS);
                    subtitle = 'Gün İçi Canlı Trend';
                } else {
                    const flatLabel = ringPoints[0]?.label || 'Canlı';
                    points = [
                        { price: sellNum, label: flatLabel },
                        { price: sellNum, label: 'Güncel' },
                    ];
                    subtitle = 'Sabit Fiyat (Değişim Yok)';
                }

                const minP = Math.min(...points.map((p) => p.price));
                const maxP = Math.max(...points.map((p) => p.price));
                if (Math.abs(maxP - minP) < 1e-6) {
                    subtitle = 'Sabit Fiyat (Değişim Yok)';
                }

                return {
                    title: rate.name,
                    icon: resolveProductIcon(rate.name, rate.type),
                    buyPrice: formatDisplayPrice(rate.buy),
                    currentPrice: formatDisplayPrice(rate.sell),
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

    // 30 sn'de bir grafik slaytları arasında otomatik geçiş (yalnızca >1 slayt varsa).
    // .info-carousel-card contain: layout paint ile izole olduğu için ana tablo, başlık, saat ve alt bar 0 kez etkilenir.
    const slideCount = slides.length;
    useEffect(() => {
        if (slideCount <= 1) return;
        const timer = setInterval(() => {
            setCurrentSlide((prev) => (prev + 1) % slideCount);
        }, 30_000);
        return () => clearInterval(timer);
    }, [slideCount]);

    if (slides.length === 0) return null;

    const safeSlideIndex = currentSlide % slides.length;
    const slide = slides[safeSlideIndex];
    if (!slide) return null;

    return (
        <div className="info-carousel-card" style={{
            containerType: 'inline-size',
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
            {/* Slayt içeriği — DOM düğümü sökülüp takılmadan (ResizeObserver bağlantısı kopmadan) sabit kapsayıcıda güncellenir */}
            <div
                className="carousel-slide-body"
                style={{
                    padding: 'clamp(6px, 1.05vh, 12px)',
                    flex: 1,
                    minHeight: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 'clamp(4px, 0.7vh, 8px)',
                    boxSizing: 'border-box',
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
                    <div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, flex: 1 }}>
                        <span className="carousel-icon-text" style={{ flexShrink: 0 }}>{slide.icon}</span>
                        <div style={{ minWidth: 0 }}>
                            <div className="carousel-title-text" style={{
                                fontFamily: "'Playfair Display', Georgia, serif",
                                fontWeight: 800,
                                color: '#F5D56E',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                            }}>{slide.title}</div>
                            <div className="carousel-subtitle-text" style={{
                                color: '#94A3B8',
                                fontFamily: 'var(--font-mono)',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                            }}>{slide.subtitle}</div>
                        </div>
                    </div>
                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div className="carousel-price-text" style={{
                            fontFamily: 'var(--font-mono)',
                            fontWeight: 800,
                            color: '#4ADE80',
                            whiteSpace: 'nowrap',
                        }}><span style={{ fontFamily: "'Roboto', 'Noto Sans', Arial, sans-serif", marginRight: '1px' }}>₺</span>{slide.currentPrice}</div>
                    </div>
                </div>

                {/* Responsive Full-Panel SVG Trend Chart (Alış/Satış alt kutuları kaldırıldı — grafik tüm paneli doldurur) */}
                <div
                    ref={setChartEl}
                    className="carousel-chart-box"
                    style={{
                        flex: 1,
                        minHeight: 0,
                        background: 'rgba(9, 13, 24, 0.76)',
                        borderRadius: '8px',
                        border: '1px solid rgba(212, 167, 49, 0.16)',
                        padding: '4px',
                        display: 'flex',
                        alignItems: 'stretch',
                        justifyContent: 'stretch',
                        overflow: 'hidden',
                    }}
                >
                    <TrendChartSvg
                        pts={slide.points}
                        changeVal={slide.changeVal}
                        width={chartSize.w}
                        height={chartSize.h}
                    />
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
                            width: i === safeSlideIndex ? '16px' : '6px',
                            height: '5px',
                            borderRadius: '3px',
                            border: 'none',
                            background: i === safeSlideIndex
                                ? 'linear-gradient(90deg, #D4A731, #F5D56E)'
                                : 'rgba(148, 163, 184, 0.32)',
                            cursor: 'pointer',
                            padding: 0,
                        }}
                    />
                ))}
            </div>
        </div>
    );
});

export default React.memo(InfoCarousel);
