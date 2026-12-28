import React, { useState, useEffect, useMemo, useRef } from 'react';
import type { HistoryLog } from '../../context/ExchangeContext';
import { supabase } from '../../supabaseClient';
import { parseTurkishPrice, splitTickerBuySellValue } from '../../utils/priceGuard';
import { downloadXlsxFile, type XlsxCellValue } from '../../utils/xlsxExport';
import './History.css';

export type HistoryPeriod = 'daily' | 'weekly' | 'monthly' | 'all';

interface HistoryPanelProps {
    historyLogs: HistoryLog[];
    canClear?: boolean;
    clearHistory?: () => Promise<void>;
    onRefresh?: () => Promise<void> | void;
}

const TURKEY_OFFSET_MS = 3 * 3600_000;
const DAY_MS = 24 * 3600_000;
const PAGE_SIZE = 12;

/**
 * Verilen ISO zaman damgasını Türkiye sabit UTC+3 dilimine göre "YYYY-MM-DD" anahtarına çevirir.
 * Gece 00:00 - 03:00 arasındaki kayıtların yanlış güne düşmesini kesin olarak önler.
 */
function toTurkeyDateKey(isoOrEpoch: string | number): string {
    const ms = typeof isoOrEpoch === 'number' ? isoOrEpoch : Date.parse(isoOrEpoch);
    if (!Number.isFinite(ms)) return '';
    const tr = new Date(ms + TURKEY_OFFSET_MS);
    const y = tr.getUTCFullYear();
    const m = String(tr.getUTCMonth() + 1).padStart(2, '0');
    const d = String(tr.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function formatTurkeyDateTime(iso: string): { dateStr: string; timeStr: string } {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return { dateStr: '—', timeStr: '—' };
    const tr = new Date(ms + TURKEY_OFFSET_MS);
    const d = String(tr.getUTCDate()).padStart(2, '0');
    const m = String(tr.getUTCMonth() + 1).padStart(2, '0');
    const y = tr.getUTCFullYear();
    const hh = String(tr.getUTCHours()).padStart(2, '0');
    const mm = String(tr.getUTCMinutes()).padStart(2, '0');
    const ss = String(tr.getUTCSeconds()).padStart(2, '0');
    return { dateStr: `${d}.${m}.${y}`, timeStr: `${hh}:${mm}:${ss}` };
}

function getTurkeyStartOfTodayEpoch(referenceMs: number): number {
    const trNow = new Date(referenceMs + TURKEY_OFFSET_MS);
    const trMidnightUtc = Date.UTC(trNow.getUTCFullYear(), trNow.getUTCMonth(), trNow.getUTCDate(), 0, 0, 0, 0);
    return trMidnightUtc - TURKEY_OFFSET_MS;
}

function parseTurkeyDateBoundary(dateKey: string, endOfDay: boolean): number | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const d = Number(m[3]);
    const utcMs = endOfDay
        ? Date.UTC(y, mo, d, 23, 59, 59, 999)
        : Date.UTC(y, mo, d, 0, 0, 0, 0);
    return utcMs - TURKEY_OFFSET_MS;
}

function getSourcePlainLabel(source?: string): string {
    if (source === 'toplu') return 'Toplu Güncelleme';
    if (source === 'api_otomatik') return 'Canlı API';
    return 'Manuel Güncelleme';
}

function getGroupPlainLabel(log: HistoryLog): string {
    if (log.item_type === 'ticker') return 'Alt Bant';
    if (log.item_group === 'altin') return 'Altın';
    if (log.item_group === 'doviz') return 'Döviz';
    return 'Gümüş';
}

function roundDiff2(diff: number): number {
    return Math.round(diff * 100) / 100;
}

const EXCEL_PAGE_SIZE = 1000;
const EXCEL_MAX_ROWS = 5000;

function getBatchKey(log: HistoryLog, fallbackIdx = 0): string {
    return log.batch_id || (log.created_at ? log.created_at.substring(0, 19) : String(fallbackIdx));
}

function getSourceMeta(source?: string) {
    if (source === 'toplu') return { label: '📦 Toplu Güncelleme', color: '#f59e0b' };
    if (source === 'api_otomatik') return { label: '🤖 Canlı API', color: '#60a5fa' };
    return { label: '✏️ Manuel Güncelleme', color: '#10b981' };
}

const HistoryPanel: React.FC<HistoryPanelProps> = ({
    historyLogs,
    canClear = true,
    clearHistory,
    onRefresh,
}) => {
    const [period, setPeriod] = useState<HistoryPeriod>('daily');
    const [startDate, setStartDate] = useState<string>('');
    const [endDate, setEndDate] = useState<string>('');
    const [search, setSearch] = useState<string>('');
    const [typeFilter, setTypeFilter] = useState<string>('');
    const [sourceFilter, setSourceFilter] = useState<string>('');
    const [page, setPage] = useState<number>(0);
    const [manualToggledIds, setManualToggledIds] = useState<Record<string, boolean>>({});
    const [expandAll, setExpandAll] = useState<boolean>(false);
    const [freshBatchId, setFreshBatchId] = useState<string | null>(null);
    const [clockRefMs, setClockRefMs] = useState<number>(() => Date.now());
    const [prevTopBatchId, setPrevTopBatchId] = useState<string | null>(() =>
        historyLogs[0] ? getBatchKey(historyLogs[0], 0) : null
    );
    const [isExporting, setIsExporting] = useState<boolean>(false);
    const [exportMsg, setExportMsg] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);
    const [selectedLogIds, setSelectedLogIds] = useState<Set<string>>(() => new Set());
    const exportInFlightRef = useRef(false);
    const mountedRef = useRef(true);

    const toggleLogSelection = (id: string) => {
        setSelectedLogIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
        setExportMsg(null);
    };

    const toggleGroupSelection = (group: HistoryLog[]) => {
        setSelectedLogIds((prev) => {
            const next = new Set(prev);
            const allSelected = group.length > 0 && group.every((item) => next.has(item.id));
            if (allSelected) {
                group.forEach((item) => next.delete(item.id));
            } else {
                group.forEach((item) => next.add(item.id));
            }
            return next;
        });
        setExportMsg(null);
    };

    const validSelectedRows = useMemo(
        () => historyLogs.filter((log) => selectedLogIds.has(log.id)),
        [historyLogs, selectedLogIds]
    );
    const selectedCount = validSelectedRows.length;

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        const timer = setInterval(() => setClockRefMs(Date.now()), 60_000);
        return () => clearInterval(timer);
    }, []);

    const hasCustomRange = Boolean(startDate || endDate);
    const isInvalidRange = Boolean(startDate && endDate && startDate > endDate);

    // Yeni bir anlık güncelleme geldiğinde en üstteki grubu otomatik vurgula ve 1. sayfada göster
    const currentTopBatchId = historyLogs[0] ? getBatchKey(historyLogs[0], 0) : null;
    if (currentTopBatchId !== prevTopBatchId) {
        setPrevTopBatchId(currentTopBatchId);
        if (currentTopBatchId) {
            setFreshBatchId(currentTopBatchId);
            setPage(0);
        }
    }

    // Tüm kayıtları tek geçişte grupla ve zaman eşiklerini hesapla
    const { allGroups, periodCounts, filteredGroups, totalFilteredItems, refTodayStartMs } = useMemo(() => {
        const latestLogMs = historyLogs[0] ? Date.parse(historyLogs[0].created_at) : NaN;
        const refNowMs = Number.isFinite(latestLogMs) && latestLogMs > 0
            ? Math.max(latestLogMs, clockRefMs)
            : clockRefMs;

        const todayStartMs = getTurkeyStartOfTodayEpoch(refNowMs);
        const weekStartMs = todayStartMs - 6 * DAY_MS;   // Son 7 gün (bugün dahil)
        const monthStartMs = todayStartMs - 29 * DAY_MS; // Son 30 gün (bugün dahil)
        const rangeStartMs = startDate ? parseTurkeyDateBoundary(startDate, false) : null;
        const rangeEndMs = endDate ? parseTurkeyDateBoundary(endDate, true) : null;

        // Önce arama, tür ve kaynak filtrelerini uygula ki sekme sayaçları (Günlük/Haftalık/Aylık) gerçek eşleşmeyi göstersin
        const searchNorm = search.trim().toLocaleLowerCase('tr-TR');

        const baseMatched = historyLogs.filter((log) => {
            if (searchNorm) {
                const nameMatch = (log.item_name || '').toLocaleLowerCase('tr-TR').includes(searchNorm);
                const userMatch = (log.user_name || '').toLocaleLowerCase('tr-TR').includes(searchNorm);
                if (!nameMatch && !userMatch) return false;
            }
            if (typeFilter) {
                if (typeFilter === 'ticker') {
                    if (log.item_type !== 'ticker') return false;
                } else if (log.item_group !== typeFilter) {
                    return false;
                }
            }
            if (sourceFilter && log.source !== sourceFilter) {
                return false;
            }
            return true;
        });

        const groupMap = new Map<string, HistoryLog[]>();
        baseMatched.forEach((log, idx) => {
            const key = getBatchKey(log, idx);
            const bucket = groupMap.get(key);
            if (bucket) {
                bucket.push(log);
            } else {
                groupMap.set(key, [log]);
            }
        });

        const sortedAllGroups = Array.from(groupMap.values()).sort(
            (a, b) => Date.parse(b[0].created_at) - Date.parse(a[0].created_at)
        );

        let dailyCount = 0;
        let weeklyCount = 0;
        let monthlyCount = 0;

        for (const grp of sortedAllGroups) {
            const ts = Date.parse(grp[0].created_at);
            if (!Number.isFinite(ts)) continue;
            if (ts >= todayStartMs) dailyCount += 1;
            if (ts >= weekStartMs) weeklyCount += 1;
            if (ts >= monthStartMs) monthlyCount += 1;
        }

        const periodFiltered = sortedAllGroups.filter((grp) => {
            const first = grp[0];
            if (!first) return false;
            const ts = Date.parse(first.created_at);
            if (hasCustomRange) {
                if (isInvalidRange) return false;
                if (!Number.isFinite(ts)) return false;
                if (rangeStartMs !== null && ts < rangeStartMs) return false;
                if (rangeEndMs !== null && ts > rangeEndMs) return false;
                return true;
            }
            if (!Number.isFinite(ts)) return period === 'all';
            if (period === 'daily') return ts >= todayStartMs;
            if (period === 'weekly') return ts >= weekStartMs;
            if (period === 'monthly') return ts >= monthStartMs;
            return true;
        });

        // Eğer kullanıcı varsayılan "Günlük" sekmesindeyken bugün henüz hiç kayıt yoksa otomatik görünür kalması için kontrol
        const itemTotal = periodFiltered.reduce((acc, g) => acc + g.length, 0);

        return {
            allGroups: sortedAllGroups,
            periodCounts: {
                daily: dailyCount,
                weekly: weeklyCount,
                monthly: monthlyCount,
                all: sortedAllGroups.length,
            },
            filteredGroups: periodFiltered,
            totalFilteredItems: itemTotal,
            refTodayStartMs: todayStartMs,
        };
    }, [historyLogs, search, typeFilter, sourceFilter, period, startDate, endDate, hasCustomRange, isInvalidRange, clockRefMs]);

    const handleExportExcel = async () => {
        if (exportInFlightRef.current) return;
        const usingManualSelection = validSelectedRows.length > 0;
        if (!usingManualSelection && isInvalidRange) {
            setExportMsg({ kind: 'err', text: 'Başlangıç tarihi bitiş tarihinden büyük olamaz.' });
            return;
        }

        exportInFlightRef.current = true;
        setIsExporting(true);
        setExportMsg(null);

        try {
            let finalRows: HistoryLog[] = [];
            let fileTag: string = period;
            let usedFallback = false;
            let truncated = false;

            if (usingManualSelection) {
                finalRows = [...validSelectedRows].sort(
                    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
                );
                fileTag = `secili-${finalRows.length}-kayit-${toTurkeyDateKey(Date.now())}`;
            } else {
                let exportStartMs: number | null = null;
                let exportEndMs: number | null = null;

                if (hasCustomRange) {
                    exportStartMs = startDate ? parseTurkeyDateBoundary(startDate, false) : null;
                    exportEndMs = endDate ? parseTurkeyDateBoundary(endDate, true) : null;
                    if (startDate && endDate) fileTag = `${startDate}_${endDate}`;
                    else if (startDate) fileTag = `${startDate}_sonrasi`;
                    else if (endDate) fileTag = `${endDate}_oncesi`;
                } else {
                    const todayKey = toTurkeyDateKey(refTodayStartMs);
                    if (period === 'daily') {
                        exportStartMs = refTodayStartMs;
                        exportEndMs = refTodayStartMs + DAY_MS - 1;
                        fileTag = `gunluk-${todayKey}`;
                    } else if (period === 'weekly') {
                        exportStartMs = refTodayStartMs - 6 * DAY_MS;
                        exportEndMs = refTodayStartMs + DAY_MS - 1;
                        fileTag = `haftalik-${toTurkeyDateKey(exportStartMs)}_${todayKey}`;
                    } else if (period === 'monthly') {
                        exportStartMs = refTodayStartMs - 29 * DAY_MS;
                        exportEndMs = refTodayStartMs + DAY_MS - 1;
                        fileTag = `aylik-${toTurkeyDateKey(exportStartMs)}_${todayKey}`;
                    } else {
                        fileTag = `tumu-${todayKey}`;
                    }
                }

                // Ekrandaki 500 satır limitine takılmamak için Supabase'den doğrudan seçilen tarih aralığını çek
                let fetchedRows: HistoryLog[] = [];
                let pageOffset = 0;
                while (pageOffset < EXCEL_MAX_ROWS) {
                    try {
                        let query = supabase
                            .from('history_logs')
                            .select('*')
                            .order('created_at', { ascending: false })
                            .order('id', { ascending: false });

                        if (exportStartMs !== null) {
                            query = query.gte('created_at', new Date(exportStartMs).toISOString());
                        }
                        if (exportEndMs !== null) {
                            query = query.lte('created_at', new Date(exportEndMs).toISOString());
                        }
                        if (typeFilter === 'ticker') {
                            query = query.eq('item_type', 'ticker');
                        } else if (typeFilter) {
                            query = query.eq('item_group', typeFilter);
                        }
                        if (sourceFilter) {
                            query = query.eq('source', sourceFilter);
                        }

                        const { data, error } = await query.range(pageOffset, pageOffset + EXCEL_PAGE_SIZE - 1);
                        if (error) throw error;
                        const batch = (data ?? []) as HistoryLog[];
                        fetchedRows = fetchedRows.concat(batch);
                        if (batch.length < EXCEL_PAGE_SIZE) break;
                        pageOffset += EXCEL_PAGE_SIZE;
                        if (pageOffset >= EXCEL_MAX_ROWS) {
                            // 5001. satırın gerçekten var olup olmadığını kontrol et (off-by-one uyarı hatasını önle)
                            const { data: extraRow } = await query.range(EXCEL_MAX_ROWS, EXCEL_MAX_ROWS);
                            if (Array.isArray(extraRow) && extraRow.length > 0) {
                                truncated = true;
                            }
                            break;
                        }
                    } catch {
                        usedFallback = true;
                        if (fetchedRows.length === 0) {
                            fetchedRows = historyLogs;
                        }
                        break;
                    }
                }

                const searchNorm = search.trim().toLocaleLowerCase('tr-TR');
                finalRows = fetchedRows.filter((log) => {
                    const ts = Date.parse(log.created_at);
                    if (exportStartMs !== null && (!Number.isFinite(ts) || ts < exportStartMs)) return false;
                    if (exportEndMs !== null && (!Number.isFinite(ts) || ts > exportEndMs)) return false;
                    if (searchNorm) {
                        const nameMatch = (log.item_name || '').toLocaleLowerCase('tr-TR').includes(searchNorm);
                        const userMatch = (log.user_name || '').toLocaleLowerCase('tr-TR').includes(searchNorm);
                        if (!nameMatch && !userMatch) return false;
                    }
                    if (typeFilter) {
                        if (typeFilter === 'ticker') {
                            if (log.item_type !== 'ticker') return false;
                        } else if (log.item_group !== typeFilter) {
                            return false;
                        }
                    }
                    if (sourceFilter && log.source !== sourceFilter) return false;
                    return true;
                });
            }

            if (finalRows.length === 0) {
                if (mountedRef.current) {
                    setExportMsg({ kind: 'warn', text: 'Seçilen tarih aralığında dışa aktarılacak kayıt bulunamadı.' });
                }
                return;
            }

            const headers = [
                'Tarih',
                'Saat',
                'Paket No',
                'Kaynak',
                'Güncelleyen',
                'Ürün Adı',
                'Tür',
                'Eski Alış',
                'Eski Satış',
                'Yeni Alış',
                'Yeni Satış',
                'Fark (Alış)',
                'Fark (Satış)',
            ];

            const sheetRows: XlsxCellValue[][] = finalRows.map((item, idx) => {
                const { dateStr, timeStr } = formatTurkeyDateTime(item.created_at);
                const isTicker = item.item_type === 'ticker';
                const oldPrimaryRaw = isTicker ? splitTickerBuySellValue(item.old_buy).buy : item.old_buy;
                const newPrimaryRaw = isTicker ? splitTickerBuySellValue(item.new_buy).buy : item.new_buy;
                const oldBuyNum = parseTurkishPrice(oldPrimaryRaw);
                const newBuyNum = parseTurkishPrice(newPrimaryRaw);
                const oldSellNum = isTicker ? null : parseTurkishPrice(item.old_sell);
                const newSellNum = isTicker ? null : parseTurkishPrice(item.new_sell);

                const oldBuyCell: XlsxCellValue = isTicker
                    ? (item.old_buy || '')
                    : (oldBuyNum !== null ? oldBuyNum : (item.old_buy || ''));
                const newBuyCell: XlsxCellValue = isTicker
                    ? (item.new_buy || '')
                    : (newBuyNum !== null ? newBuyNum : (item.new_buy || ''));
                const oldSellCell: XlsxCellValue = isTicker
                    ? ''
                    : (oldSellNum !== null ? oldSellNum : (item.old_sell || ''));
                const newSellCell: XlsxCellValue = isTicker
                    ? ''
                    : (newSellNum !== null ? newSellNum : (item.new_sell || ''));
                const diffBuyCell: XlsxCellValue = (oldBuyNum !== null && newBuyNum !== null)
                    ? roundDiff2(newBuyNum - oldBuyNum)
                    : '';
                const diffSellCell: XlsxCellValue = (!isTicker && oldSellNum !== null && newSellNum !== null)
                    ? roundDiff2(newSellNum - oldSellNum)
                    : '';

                return [
                    dateStr,
                    timeStr,
                    getBatchKey(item, idx).slice(0, 12),
                    getSourcePlainLabel(item.source),
                    item.user_name || 'Sistem',
                    item.item_name || '',
                    getGroupPlainLabel(item),
                    oldBuyCell,
                    oldSellCell,
                    newBuyCell,
                    newSellCell,
                    diffBuyCell,
                    diffSellCell,
                ];
            });

            if (typeof window !== 'undefined' && window.KurmatikAndroidUpdater) {
                if (mountedRef.current) {
                    setExportMsg({ kind: 'warn', text: 'Android TV uygulamasında dosya indirme desteklenmiyor. Excel çıktısı için Web veya PC uygulamasını kullanın.' });
                }
                return;
            }

            const filename = `kurmatik-gecmis-${fileTag}.xlsx`;
            downloadXlsxFile(
                filename,
                'Geçmiş Listeleme',
                headers,
                sheetRows,
                [12, 10, 14, 18, 18, 24, 11, 13, 13, 13, 13, 13, 13]
            );

            if (mountedRef.current) {
                if (truncated) {
                    setExportMsg({ kind: 'warn', text: `${finalRows.length} kayıt indirildi (ilk ${EXCEL_MAX_ROWS} kayıt sınırı).` });
                } else if (usedFallback) {
                    setExportMsg({ kind: 'warn', text: `Sunucuya ulaşılamadı; yüklü ${finalRows.length} kayıt indirildi.` });
                } else {
                    setExportMsg({ kind: 'ok', text: `${finalRows.length} kayıt Excel (.xlsx) olarak indirildi.` });
                }
            }
        } catch (err) {
            console.error('Excel dışa aktarma hatası:', err);
            if (mountedRef.current) {
                setExportMsg({ kind: 'err', text: 'Excel dosyası oluşturulamadı.' });
            }
        } finally {
            exportInFlightRef.current = false;
            if (mountedRef.current) {
                setIsExporting(false);
            }
        }
    };

    const totalPages = Math.max(1, Math.ceil(filteredGroups.length / PAGE_SIZE));
    const safePage = Math.min(page, totalPages - 1);
    const visibleGroups = filteredGroups.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

    const formatDiff = (d: number) => {
        if (Math.abs(d) < 0.001) return '—';
        return (d > 0 ? '+' : '') + d.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    };

    const formatDateTr = (key: string) => key.split('-').reverse().join('.');
    const periodLabel = hasCustomRange
        ? startDate && endDate
            ? `Özel Aralık (${formatDateTr(startDate)} – ${formatDateTr(endDate)})`
            : startDate
                ? `${formatDateTr(startDate)} ve Sonrası`
                : `${formatDateTr(endDate)} ve Öncesi`
        : period === 'daily'
            ? 'Bugün (Günlük)'
            : period === 'weekly'
                ? 'Son 7 Gün (Haftalık)'
                : period === 'monthly'
                    ? 'Son 30 Gün (Aylık)'
                    : 'Tüm Zamanlar';

    const latestTimeLabel = historyLogs[0]
        ? formatTurkeyDateTime(historyLogs[0].created_at).timeStr
        : '—';

    return (
        <div className="history-page">
            {/* İSTATİSTİKLER */}
            <div className="history-stats-row">
                <div className="history-stat-chip" style={{ borderColor: 'rgba(212,175,55,0.24)' }}>
                    <div className="h-sc-icon">📋</div>
                    <div>
                        <div className="h-sc-val" style={{ color: '#F5D56E' }}>{filteredGroups.length}</div>
                        <div className="h-sc-label">{periodLabel} Güncelleme</div>
                    </div>
                </div>
                <div className="history-stat-chip" style={{ borderColor: 'rgba(16,185,129,0.24)' }}>
                    <div className="h-sc-icon">📝</div>
                    <div>
                        <div className="h-sc-val" style={{ color: '#10b981' }}>{totalFilteredItems}</div>
                        <div className="h-sc-label">Değişen Fiyat Satırı</div>
                    </div>
                </div>
                <div className="history-stat-chip" style={{ borderColor: 'rgba(59,130,246,0.24)' }}>
                    <div className="h-sc-icon">📊</div>
                    <div>
                        <div className="h-sc-val" style={{ color: '#60a5fa' }}>
                            {periodCounts.daily} / {periodCounts.weekly} / {periodCounts.monthly}
                        </div>
                        <div className="h-sc-label">Gün / Hafta / Ay</div>
                    </div>
                </div>
                <div className="history-stat-chip" style={{ borderColor: 'rgba(139,92,246,0.24)' }}>
                    <div className="h-sc-icon">⏱</div>
                    <div>
                        <div className="h-sc-val" style={{ color: '#a78bfa' }}>{latestTimeLabel}</div>
                        <div className="h-sc-label">Son Değişiklik Saati</div>
                    </div>
                </div>
            </div>

            {/* GÜNLÜK / HAFTALIK / AYLIK / TÜMÜ SEKME ÇUBUĞU */}
            <div className="history-period-toolbar">
                <div className="history-period-tabs" role="tablist" aria-label="Dönem Filtresi">
                    {([
                        { id: 'daily', label: 'Günlük', count: periodCounts.daily },
                        { id: 'weekly', label: 'Haftalık', count: periodCounts.weekly },
                        { id: 'monthly', label: 'Aylık', count: periodCounts.monthly },
                        { id: 'all', label: 'Tümü', count: periodCounts.all },
                    ] as const).map((tab) => {
                        const isActive = !hasCustomRange && period === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                role="tab"
                                aria-selected={isActive}
                                className={`history-period-tab ${isActive ? 'active' : ''}`}
                                onClick={() => {
                                    setStartDate('');
                                    setEndDate('');
                                    setExportMsg(null);
                                    setPeriod(tab.id);
                                    setPage(0);
                                }}
                            >
                                <span>{tab.label}</span>
                                <span className="history-period-badge">{tab.count}</span>
                            </button>
                        );
                    })}
                </div>

                <div className="history-toolbar-right">
                    <div className="history-live-pill" title="Kur değişiklikleri sayfa yenilemeden anlık olarak bu listeye düşer">
                        <span className="history-live-dot" />
                        <span>Canlı Akış Aktif</span>
                    </div>

                    {filteredGroups.length > 0 && (
                        <button
                            type="button"
                            className="history-action-btn"
                            onClick={() => {
                                const next = !expandAll;
                                setExpandAll(next);
                                setManualToggledIds({});
                            }}
                        >
                            {expandAll ? '▲ Tümünü Daralt' : '▼ Tümünü Aç'}
                        </button>
                    )}

                    {onRefresh && (
                        <button
                            type="button"
                            className="history-action-btn"
                            onClick={() => onRefresh()}
                            title="Geçmiş kayıtlarını sunucudan tazele"
                        >
                            🔄 Yenile
                        </button>
                    )}

                    {selectedCount > 0 && (
                        <button
                            type="button"
                            className="history-action-btn"
                            onClick={() => {
                                setSelectedLogIds(new Set());
                                setExportMsg(null);
                            }}
                            title="İşaretlenen satırları temizle"
                        >
                            ✕ Seçimi Temizle ({selectedCount})
                        </button>
                    )}

                    <button
                        type="button"
                        className="history-excel-btn"
                        disabled={isExporting || (selectedCount === 0 && isInvalidRange)}
                        onClick={() => { void handleExportExcel(); }}
                        title={selectedCount > 0
                            ? 'İşaretlenen kayıtları Excel (.xlsx) olarak indir'
                            : 'Seçili tarih aralığını veya aktif sekmeyi Excel (.xlsx) olarak indir'}
                    >
                        {isExporting
                            ? '⏳ Hazırlanıyor...'
                            : selectedCount > 0
                                ? `📊 Seçilenleri İndir (${selectedCount})`
                                : '📊 Excel İndir'}
                    </button>

                    {canClear && clearHistory && historyLogs.length > 0 && (
                        <button
                            type="button"
                            onClick={async () => {
                                if (window.confirm('Tüm geçmiş kayıtları silmek istediğinize emin misiniz?')) {
                                    await clearHistory();
                                }
                            }}
                            style={{
                                background: 'rgba(239, 68, 68, 0.1)',
                                border: '1px solid rgba(239, 68, 68, 0.28)',
                                color: '#f87171',
                                padding: '7px 14px',
                                borderRadius: '9px',
                                cursor: 'pointer',
                                fontSize: '12.5px',
                                fontWeight: 700,
                            }}
                        >
                            🗑 Temizle
                        </button>
                    )}
                </div>
            </div>

            {/* ARAMA + TÜR + KAYNAK + ÖZEL TARİH FİLTRE ÇUBUĞU */}
            <div className="history-filter-bar">
                <div className="h-search-wrap">
                    <span className="h-search-ic">🔍</span>
                    <input
                        className="h-search-input"
                        type="text"
                        placeholder="Ürün adı veya güncelleyen kullanıcı ara..."
                        value={search}
                        onChange={(e) => { setSearch(e.target.value); setPage(0); }}
                    />
                </div>

                <select
                    className="h-filter-sel"
                    value={typeFilter}
                    onChange={(e) => { setTypeFilter(e.target.value); setPage(0); }}
                >
                    <option value="">Tüm Türler</option>
                    <option value="altin">🥇 Altın</option>
                    <option value="doviz">💱 Döviz</option>
                    <option value="gumus">🥈 Gümüş</option>
                    <option value="ticker">📊 Alt Bant</option>
                </select>

                <select
                    className="h-filter-sel"
                    value={sourceFilter}
                    onChange={(e) => { setSourceFilter(e.target.value); setPage(0); }}
                >
                    <option value="">Tüm Kaynaklar</option>
                    <option value="manuel">✏️ Manuel</option>
                    <option value="toplu">📦 Toplu Güncelleme</option>
                    <option value="api_otomatik">🤖 Canlı API</option>
                </select>

                <div className="h-date-range">
                    <label className="h-date-field">
                        <span className="h-date-lbl">Başlangıç</span>
                        <input
                            className="h-filter-date"
                            type="date"
                            aria-label="Başlangıç tarihi"
                            value={startDate}
                            max={endDate || undefined}
                            title="Başlangıç tarihi (dahil)"
                            onChange={(e) => {
                                setStartDate(e.target.value);
                                setExportMsg(null);
                                setPage(0);
                            }}
                        />
                    </label>
                    <span className="h-date-sep" aria-hidden="true">–</span>
                    <label className="h-date-field">
                        <span className="h-date-lbl">Bitiş</span>
                        <input
                            className="h-filter-date"
                            type="date"
                            aria-label="Bitiş tarihi"
                            value={endDate}
                            min={startDate || undefined}
                            title="Bitiş tarihi (dahil)"
                            onChange={(e) => {
                                setEndDate(e.target.value);
                                setExportMsg(null);
                                setPage(0);
                            }}
                        />
                    </label>
                </div>

                {(search || typeFilter || sourceFilter || hasCustomRange) && (
                    <button
                        type="button"
                        className="history-action-btn"
                        onClick={() => {
                            setSearch('');
                            setTypeFilter('');
                            setSourceFilter('');
                            setStartDate('');
                            setEndDate('');
                            setExportMsg(null);
                            setPage(0);
                        }}
                    >
                        ✕ Filtreyi Sıfırla
                    </button>
                )}
            </div>

            {isInvalidRange && (
                <div className="history-export-msg err" role="alert">
                    Başlangıç tarihi bitiş tarihinden büyük olamaz.
                </div>
            )}
            {!isInvalidRange && exportMsg && (
                <div className={`history-export-msg ${exportMsg.kind}`} role="status">
                    {exportMsg.text}
                </div>
            )}

            {/* AKORDİYON LİSTESİ */}
            <div className="accordion-list">
                {visibleGroups.length === 0 ? (
                    <div className="placeholder" style={{
                        textAlign: 'center',
                        padding: '56px 20px',
                        background: '#0c1120',
                        borderRadius: '15px',
                        border: '1px solid rgba(255,255,255,0.06)',
                    }}>
                        <div style={{ fontSize: '42px', marginBottom: '12px', opacity: 0.45 }}>📭</div>
                        <div style={{ fontSize: '15px', fontWeight: 700, color: '#cbd5e1', marginBottom: '6px' }}>
                            {periodLabel} için kayıt bulunamadı
                        </div>
                        {period === 'daily' && allGroups.length > 0 ? (
                            <div style={{ marginTop: '12px' }}>
                                <button
                                    type="button"
                                    className="history-action-btn"
                                    style={{ borderColor: 'rgba(212, 167, 49, 0.45)', color: '#F5D56E' }}
                                    onClick={() => {
                                        setPeriod(periodCounts.weekly > 0 ? 'weekly' : periodCounts.monthly > 0 ? 'monthly' : 'all');
                                        setPage(0);
                                    }}
                                >
                                    📅 {periodCounts.weekly > 0
                                        ? `Haftalık Kayıtları Göster (${periodCounts.weekly})`
                                        : periodCounts.monthly > 0
                                            ? `Aylık Kayıtları Göster (${periodCounts.monthly})`
                                            : `Tüm Kayıtları Göster (${periodCounts.all})`}
                                </button>
                            </div>
                        ) : (
                            <div style={{ fontSize: '13px', color: '#64748b' }}>
                                Fiyat değişikliği yapıldığı anda sayfa yenilemeden otomatik olarak buraya düşer.
                            </div>
                        )}
                    </div>
                ) : (
                    visibleGroups.map((group, gIdx) => {
                        const first = group[0];
                        if (!first) return null;
                        const batchId = getBatchKey(first, gIdx);
                        // En güncel (ilk sıradaki) kart varsayılan açık gelir; kullanıcı tıkladığında anında açılır/kapanır
                        const defaultOpen = expandAll || (safePage === 0 && gIdx === 0);
                        const isOpen = manualToggledIds[batchId] !== undefined
                            ? manualToggledIds[batchId]
                            : defaultOpen;

                        const { dateStr, timeStr } = formatTurkeyDateTime(first.created_at);
                        const srcMeta = getSourceMeta(first.source);
                        const altinS = group.filter((r) => r.item_group === 'altin').length;
                        const dovizS = group.filter((r) => r.item_group === 'doviz').length;
                        const gumusS = group.filter((r) => r.item_group === 'gumus').length;
                        const tickerS = group.filter((r) => r.item_type === 'ticker').length;
                        const seqNum = filteredGroups.length - (safePage * PAGE_SIZE + gIdx);
                        const groupSelectedCount = group.filter((r) => selectedLogIds.has(r.id)).length;
                        const isGroupAllSelected = group.length > 0 && groupSelectedCount === group.length;
                        const isGroupPartial = groupSelectedCount > 0 && !isGroupAllSelected;

                        return (
                            <div
                                key={batchId}
                                className={`acc-card ${isOpen ? 'open' : ''} ${freshBatchId === batchId ? 'fresh-pulse' : ''}`}
                            >
                                <div
                                    className="acc-header"
                                    onClick={() => {
                                        setManualToggledIds((prev) => ({
                                            ...prev,
                                            [batchId]: !isOpen,
                                        }));
                                    }}
                                >
                                    <div className="acc-left">
                                        <div className="acc-num">#{String(seqNum).padStart(2, '0')}</div>
                                        <div className="acc-meta">
                                            <div className="acc-date">📅 {dateStr} — {timeStr}</div>
                                            <div className="acc-source">
                                                <span style={{ color: srcMeta.color, fontWeight: 700 }}>{srcMeta.label}</span>
                                                <span>·</span>
                                                <span style={{ color: '#94a3b8', fontWeight: 600 }}>{first.user_name || 'Sistem'}</span>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="acc-right">
                                        <div className="acc-pills">
                                            {altinS > 0 && <span className="pill pill-altin">{altinS} Altın</span>}
                                            {dovizS > 0 && <span className="pill pill-doviz">{dovizS} Döviz</span>}
                                            {gumusS > 0 && <span className="pill pill-gumus">{gumusS} Gümüş</span>}
                                            {tickerS > 0 && <span className="pill pill-doviz">{tickerS} Alt Bant</span>}
                                        </div>
                                        <div style={{ textAlign: 'center', minWidth: '48px' }}>
                                            <div className="acc-count">{group.length}</div>
                                            <div className="acc-count-label">Ürün</div>
                                        </div>
                                        <label
                                            className="h-select-box-wrap"
                                            title="Bu paketteki tüm satırları Excel çıktısı için seç/kaldır"
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            <input
                                                type="checkbox"
                                                className="h-select-checkbox"
                                                aria-label={`#${String(seqNum).padStart(2, '0')} paketini seç`}
                                                checked={isGroupAllSelected}
                                                ref={(el) => {
                                                    if (el) el.indeterminate = isGroupPartial;
                                                }}
                                                onChange={() => toggleGroupSelection(group)}
                                            />
                                        </label>
                                    </div>

                                    <div className="acc-chevron">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                            <polyline points="6 9 12 15 18 9" />
                                        </svg>
                                    </div>
                                </div>

                                <div className="acc-body-grid">
                                    <div className="acc-body-clip">
                                        {isOpen && (
                                            <div className="acc-body-inner">
                                                <div className="inner-head">
                                                    <div className="ith">Ürün Adı</div>
                                                    <div className="ith">Tür</div>
                                                    <div className="ith tr">Eski Fiyat (A/S)</div>
                                                    <div className="ith tr">Yeni Fiyat (A/S)</div>
                                                    <div className="ith tc">Fark</div>
                                                    <div className="ith tc">Seç</div>
                                                </div>
                                                {group.map((item) => {
                                                    const oldPrimary = item.item_type === 'ticker'
                                                        ? splitTickerBuySellValue(item.old_buy).buy
                                                        : item.old_buy;
                                                    const newPrimary = item.item_type === 'ticker'
                                                        ? splitTickerBuySellValue(item.new_buy).buy
                                                        : item.new_buy;
                                                    const parsedOldBuy = parseTurkishPrice(oldPrimary);
                                                    const parsedNewBuy = parseTurkishPrice(newPrimary);
                                                    const diffBuy = (parsedNewBuy !== null && parsedOldBuy !== null)
                                                        ? (parsedNewBuy - parsedOldBuy)
                                                        : 0;
                                                    const parsedNewSell = parseTurkishPrice(item.new_sell);
                                                    const parsedOldSell = parseTurkishPrice(item.old_sell);
                                                    const hasBothSells = parsedNewSell !== null && parsedOldSell !== null;
                                                    const diffSell = hasBothSells ? (parsedNewSell - parsedOldSell) : 0;

                                                    return (
                                                        <div key={item.id} className="inner-row">
                                                            <div className="itd">
                                                                <div className="product-name">{item.item_name}</div>
                                                            </div>
                                                            <div className="itd">
                                                                <span className={`pill ${item.item_group === 'altin' ? 'pill-altin' : item.item_group === 'doviz' ? 'pill-doviz' : 'pill-gumus'}`}>
                                                                    {item.item_type === 'ticker'
                                                                        ? '📊 Alt Bant'
                                                                        : item.item_group === 'altin'
                                                                            ? '🥇 Altın'
                                                                            : item.item_group === 'doviz'
                                                                                ? '💱 Döviz'
                                                                                : '🥈 Gümüş'}
                                                                </span>
                                                            </div>
                                                            <div className="itd tr">
                                                                <div className="fiyat-cell">
                                                                    <div className="fiyat-row">
                                                                        <span className="fiyat-lbl">A</span>
                                                                        <span className="fiyat-val fiyat-eski">{item.old_buy || '—'}</span>
                                                                    </div>
                                                                    {item.item_type !== 'ticker' && (
                                                                        <div className="fiyat-row">
                                                                            <span className="fiyat-lbl">S</span>
                                                                            <span className="fiyat-val fiyat-eski">{item.old_sell || '—'}</span>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            <div className="itd tr">
                                                                <div className="fiyat-cell">
                                                                    <div className="fiyat-row">
                                                                        <span className="fiyat-lbl">A</span>
                                                                        <span className="fiyat-val fiyat-yeni" style={{ color: diffBuy > 0 ? '#10b981' : diffBuy < 0 ? '#ef4444' : '#cbd5e1' }}>
                                                                            {item.new_buy || '—'}
                                                                        </span>
                                                                    </div>
                                                                    {item.item_type !== 'ticker' && (
                                                                        <div className="fiyat-row">
                                                                            <span className="fiyat-lbl">S</span>
                                                                            <span className="fiyat-val fiyat-yeni" style={{ color: hasBothSells && diffSell > 0 ? '#10b981' : hasBothSells && diffSell < 0 ? '#ef4444' : '#cbd5e1' }}>
                                                                                {item.new_sell || '—'}
                                                                            </span>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            <div className="itd tc">
                                                                <div className="degisim-cell">
                                                                    <span style={{ color: diffBuy > 0 ? '#10b981' : diffBuy < 0 ? '#ef4444' : '#64748b' }}>
                                                                        {formatDiff(diffBuy)}
                                                                    </span>
                                                                    {item.item_type !== 'ticker' && (
                                                                        <span style={{ color: diffSell > 0 ? '#10b981' : diffSell < 0 ? '#ef4444' : '#64748b' }}>
                                                                            {formatDiff(diffSell)}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            <div className="itd tc">
                                                                <label
                                                                    className="h-select-box-wrap"
                                                                    title="Excel çıktısına dahil etmek için seç"
                                                                >
                                                                    <input
                                                                        type="checkbox"
                                                                        className="h-select-checkbox"
                                                                        aria-label={`${item.item_name} kaydını seç`}
                                                                        checked={selectedLogIds.has(item.id)}
                                                                        onChange={() => toggleLogSelection(item.id)}
                                                                    />
                                                                </label>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                                <div className="acc-footer">
                                                    <span>{group.length} ürün fiyatı değişti</span>
                                                    <span>{dateStr} {timeStr} · {srcMeta.label}</span>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        );
                    })
                )}
            </div>

            {/* AKILLI SAYFALAMA */}
            {totalPages > 1 && (
                <div className="history-pagination" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px', marginTop: '18px', flexWrap: 'wrap' }}>
                    <button
                        type="button"
                        disabled={safePage === 0}
                        onClick={() => setPage((prev) => Math.max(0, prev - 1))}
                        className="history-action-btn"
                        style={{ opacity: safePage === 0 ? 0.45 : 1, cursor: safePage === 0 ? 'default' : 'pointer' }}
                    >
                        ← Önceki
                    </button>
                    <span style={{ fontSize: '13px', fontWeight: 700, color: '#F5D56E', padding: '0 10px' }}>
                        Sayfa {safePage + 1} / {totalPages}
                    </span>
                    <button
                        type="button"
                        disabled={safePage >= totalPages - 1}
                        onClick={() => setPage((prev) => Math.min(totalPages - 1, prev + 1))}
                        className="history-action-btn"
                        style={{ opacity: safePage >= totalPages - 1 ? 0.45 : 1, cursor: safePage >= totalPages - 1 ? 'default' : 'pointer' }}
                    >
                        Sonraki →
                    </button>
                </div>
            )}
        </div>
    );
};

export default HistoryPanel;
