import React, { Profiler } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Header from '../Display/Header';
import RateTable from '../Display/RateTable';
import Clock from '../Display/Clock';
import InfoCarousel from '../Display/InfoCarousel';
import BottomBar from '../Display/BottomBar';
import Ticker from '../Display/Ticker';
import { WidgetErrorBoundary } from '../Shared/ErrorBoundary';
import { TvDiagnosticsModal } from '../Shared/TvDiagnosticsPanel';
import { RealtimeClient, type RealtimeChannel } from '@supabase/realtime-js';
import {
    MAX_BLACKBOX_EVENTS,
    buildPresenceDeviceInfo,
    clearBlackboxDiagnostics,
    forceEvictTopicChannels,
    getDiagnosticsReport,
    installGlobalBlackboxListeners,
    recordBlackboxEvent,
    resetBlackboxStateForTests,
    safeDisposeRealtimeChannel,
    syncShowcaseSnapshotToNativeShield,
} from '../../utils/tvBlackbox';
import { applyZeroMarginHasOnsOverlay } from '../../utils/priceGuard';
import {
    ShowcaseCoreContext,
    LiveQuotesContext,
    ShowcaseHistoryContext,
    type ShowcaseCoreValue,
    type LiveQuotesValue,
} from '../../context/ShowcaseContexts';
import type { HistoryLog, Rate, Settings, TickerItem } from '../../context/ExchangeContext';
import {
    formatTurkeyDateDots,
    formatTurkeyTimeHMS,
    getServerClockOffsetMs,
    getSyncedNowMs,
    recordServerEpochSample,
    resetServerClockOffsetForTests,
    sanitizePersistedClockOffsetMs,
    subscribeClockSync,
} from '../../utils/turkeyClock';

const baseSettings: Settings = {
    shopName: 'COSKUN',
    scrollingText: 'Soma Sarraf ve Kuyumcular Derneği Tavsiye edilen perakende satış fiyatlarıdır.',
    infoPanelText: '',
    rightPanelWidth: 25,
    productColWidth: 36,
    isApiMode: false,
    margin: 0,
    displayFontSize: 160,
    qrUrl: 'https://kurmatik.net/kur',
};

const baseRates: Rate[] = [
    { id: 1, name: '24 Ayar (Has) Gram', buy: '5950.00', sell: '6200.00', type: 'gold', isVisible: true },
    { id: 2, name: '22 Ayar Bilezik', buy: '5500.00', sell: '5850.00', type: 'gold', isVisible: true },
    { id: 3, name: '18 Ayar', buy: '3900.00', sell: '', type: 'gold', isVisible: true },
    { id: 4, name: '14 Ayar', buy: '3300.00', sell: '', type: 'gold', isVisible: true },
    { id: 5, name: '1 Gram', buy: '5500.00', sell: '5850.00', type: 'gold', isVisible: true },
    { id: 6, name: 'Çeyrek Altın', buy: '9800.00', sell: '10200.00', type: 'gold', isVisible: true },
    { id: 7, name: 'Gremse (2.5)', buy: '97500.00', sell: '100500.00', type: 'gold', isVisible: true },
];

const baseTickers: TickerItem[] = [
    { id: 1, name: 'USD/TRY', value: '51.00 - 51.75', change: '0.00%', isUp: true, isVisible: true, liveSymbol: 'USD' },
    { id: 2, name: 'EUR/TRY', value: '55.00 - 55.25', change: '0.00%', isUp: true, isVisible: true, liveSymbol: 'EUR' },
];

function makeCore(overrides: Partial<ShowcaseCoreValue> = {}): ShowcaseCoreValue {
    return {
        displayRates: baseRates,
        displaySettings: baseSettings,
        tickerItems: baseTickers,
        currentUser: null,
        isOffline: false,
        isStaleOrOffline: false,
        lastUpdated: new Date('2026-12-24T09:00:00Z'),
        settings: baseSettings,
        updateSettings: vi.fn().mockResolvedValue(true),
        refreshTables: vi.fn().mockResolvedValue(undefined),
        ...overrides,
    };
}

function makeLive(hasAsk: string, onsAsk: string): LiveQuotesValue {
    return {
        liveRates: {
            has: hasAsk,
            ons: onsAsk,
            hasChange: '0.00',
            onsChange: '0.00',
        },
        liveMarketRates: [
            {
                symbol: 'HAS',
                bid: Number(hasAsk) - 1,
                ask: Number(hasAsk),
                change_pct: 0,
                category: 'gold',
                source: 'test',
                is_stale: false,
                fetched_at: '2026-12-24T09:00:00Z',
                updated_at: '2026-12-24T09:00:00Z',
            },
            {
                symbol: 'ONS',
                bid: Number(onsAsk) - 0.5,
                ask: Number(onsAsk),
                change_pct: 0,
                category: 'gold',
                source: 'test',
                is_stale: false,
                fetched_at: '2026-12-24T09:00:00Z',
                updated_at: '2026-12-24T09:00:00Z',
            },
        ],
    };
}

describe('7/24 (168 Saat = 7 Gün) TV Vitrin Sıfır-Yenileme ve Dayanıklılık Stres Testleri', () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        resetServerClockOffsetForTests();
        resetBlackboxStateForTests();
        delete window.KurmatikAndroidUpdater;
    });

    it('Alt bant HAS/ONS saatlik güncellemeleri ve history_logs kayıtları sırasında Ana Tablo (RateTable), Üst Banner (Header) ve Saat (Clock) SIFIR (0) kez yeniden render olur; gerçek fiyat güncellemesinde ise anında güncellenir', () => {
        let rateTableUpdates = 0;
        let headerUpdates = 0;
        let clockUpdates = 0;
        let bottomBarUpdates = 0;

        const onHeaderRender: React.ProfilerOnRenderCallback = (_id, phase) => {
            if (phase === 'update') headerUpdates++;
        };
        const onRateTableRender: React.ProfilerOnRenderCallback = (_id, phase) => {
            if (phase === 'update') rateTableUpdates++;
        };
        const onClockRender: React.ProfilerOnRenderCallback = (_id, phase) => {
            if (phase === 'update') clockUpdates++;
        };
        const onBottomBarRender: React.ProfilerOnRenderCallback = (_id, phase) => {
            if (phase === 'update') bottomBarUpdates++;
        };

        // DisplayScreenCore gibi izole vitrin kabuğu (yalnızca core değiştiğinde render olur)
        const IsolatedShowcaseShell = React.memo(({ core }: { core: ShowcaseCoreValue }) => (
            <>
                <Profiler id="Header" onRender={onHeaderRender}>
                    <Header />
                </Profiler>
                <Profiler id="RateTable" onRender={onRateTableRender}>
                    <RateTable rates={core.displayRates} />
                </Profiler>
                <Profiler id="Clock" onRender={onClockRender}>
                    <Clock />
                </Profiler>
                <Profiler id="BottomBar" onRender={onBottomBarRender}>
                    <BottomBar />
                </Profiler>
            </>
        ));

        const controllers: {
            pushHourlyLiveQuote?: (next: LiveQuotesValue) => void;
            pushHistoryLog?: (log: HistoryLog) => void;
            pushAdminRateUpdate?: (nextCore: ShowcaseCoreValue) => void;
        } = {};

        const ProductionLikeProviderHarness: React.FC = () => {
            const [coreState, setCoreState] = React.useState<ShowcaseCoreValue>(() => makeCore());
            const [liveState, setLiveState] = React.useState<LiveQuotesValue>(() => makeLive('6000.00', '3630.00'));
            const [historyState, setHistoryState] = React.useState<HistoryLog[]>([]);

            React.useEffect(() => {
                controllers.pushHourlyLiveQuote = setLiveState;
                controllers.pushHistoryLog = (log) => setHistoryState((prev) => [log, ...prev]);
                controllers.pushAdminRateUpdate = setCoreState;
            }, []);

            return (
                <MemoryRouter>
                    <ShowcaseCoreContext.Provider value={coreState}>
                        <LiveQuotesContext.Provider value={liveState}>
                            <ShowcaseHistoryContext.Provider value={historyState}>
                                <IsolatedShowcaseShell core={coreState} />
                            </ShowcaseHistoryContext.Provider>
                        </LiveQuotesContext.Provider>
                    </ShowcaseCoreContext.Provider>
                </MemoryRouter>
            );
        };

        render(<ProductionLikeProviderHarness />);
        expect(screen.getByText('97.500')).toBeInTheDocument();
        expect(screen.getByText('6000.00')).toBeInTheDocument();

        // 24 saat boyunca her saat başı HAS ve ONS değişsin + 24 adet geçmiş kaydı (history_logs) eklensin,
        // ancak Admin tablo kurlarını (coreState) HİÇ değiştirmemiş olsun:
        for (let hour = 1; hour <= 24; hour++) {
            act(() => {
                controllers.pushHourlyLiveQuote?.(makeLive((6000 + hour * 2.5).toFixed(2), (3630 + hour * 1.25).toFixed(2)));
                controllers.pushHistoryLog?.({
                    id: `log-${hour}-1`,
                    item_name: 'Çeyrek Altın',
                    item_type: 'gold',
                    new_buy: '9800.00',
                    new_sell: '10200.00',
                    created_at: new Date(Date.UTC(2026, 11, 24, hour % 24, 0, 0)).toISOString(),
                });
            });
        }

        // Alt banttaki yeni HAS/ONS değeri güncellenmiş olmalı:
        expect(screen.getByText('6060.00')).toBeInTheDocument();
        expect(bottomBarUpdates).toBe(24);

        // KRİTİK KANIT: Ana tablo, üst banner ve saat 24 saatlik alt bant + geçmiş akışında SIFIR (0) kez yeniden render oldu!
        expect(rateTableUpdates).toBe(0);
        expect(headerUpdates).toBe(0);
        expect(clockUpdates).toBe(0);

        // Şimdi Admin gerçek bir fiyat güncellemesi yapsın (Gremse alış 97.500 -> 98.250):
        const updatedRates = baseRates.map((r) =>
            r.name === 'Gremse (2.5)' ? { ...r, buy: '98250.00', sell: '101250.00' } : r
        );
        act(() => {
            controllers.pushAdminRateUpdate?.(makeCore({ displayRates: updatedRates }));
        });

        // Gerçek fiyat değiştiği anda ana tablo anında güncellenmeli!
        expect(screen.getByText('98.250')).toBeInTheDocument();
        expect(screen.getByText('101.250')).toBeInTheDocument();
        expect(rateTableUpdates).toBe(1);
    });

    it('7 Gün (168 Saat = 604.800 sn) kesintisiz 7/24 stres simülasyonunda gece 04:00 zorla sayfa yenilemesi yapmaz, QR modunda saniye çizimini durdurur, gün dönümünde tarihi günceller ve bellek/DOM şişmesi yaratmaz', () => {
        vi.useFakeTimers();
        try {
            // Başlangıç: 24 Aralık 2026 Saat 09:00:00 UTC+3 (06:00:00 UTC)
            vi.setSystemTime(new Date(Date.UTC(2026, 11, 24, 6, 0, 0)));

            let clockInternalRenders = 0;
            const core = makeCore();
            const live = makeLive('6005.00', '3635.00');

            const view = render(
                <MemoryRouter>
                    <ShowcaseCoreContext.Provider value={core}>
                        <LiveQuotesContext.Provider value={live}>
                            <ShowcaseHistoryContext.Provider value={[]}>
                                <Header />
                                <RateTable rates={core.displayRates} />
                                <InfoCarousel />
                                <Profiler id="Clock7d" onRender={(_id, phase) => { if (phase === 'update') clockInternalRenders++; }}>
                                    <Clock />
                                </Profiler>
                                <BottomBar />
                            </ShowcaseHistoryContext.Provider>
                        </LiveQuotesContext.Provider>
                    </ShowcaseCoreContext.Provider>
                </MemoryRouter>
            );

            expect(screen.getByLabelText('Güncel Tarih').textContent).toBe('24.12.2026');
            expect(screen.getByText('09:00:00')).toBeInTheDocument();
            const initialRowCount = document.querySelectorAll('tr.rt-row').length;
            expect(initialRowCount).toBe(7);

            // İlk 30 sn: Saat görünümü aktif -> 30 sn sonundaki geçişte QR moduna geçer
            act(() => {
                vi.advanceTimersByTime(30_000);
            });
            const rendersBeforeQrWindow = clockInternalRenders;

            // Sonraki 25 sn boyunca QR Kod ekranda açıkken saniye ibresi boşuna render üretmemeli (0 render!)
            act(() => {
                vi.advanceTimersByTime(25_000);
            });
            expect(clockInternalRenders).toBe(rendersBeforeQrWindow);

            // 5 sn daha ilerleyip tekrar Saat görünümüne döndüğünde saat anında güncel olmalı (09:01:00)
            act(() => {
                vi.advanceTimersByTime(5_000);
            });
            expect(screen.getByText('09:01:00')).toBeInTheDocument();

            // 1.000 adet ardışık USB kumanda / air-mouse mikroskobik fare hareketi fırtınası
            for (let m = 0; m < 1000; m++) {
                fireEvent.mouseMove(document);
            }

            // 7 Tam Gün (168 saat, 7 adet gece 00:00 ve 7 adet gece 04:00 geçişi) ileri sar!
            // (168 adımlık 1'er saatlik bloklarla toplam 604.740 sn daha ilerlet)
            for (let h = 1; h <= 167; h++) {
                act(() => {
                    vi.advanceTimersByTime(3_600_000);
                });
            }
            act(() => {
                vi.advanceTimersByTime(3_540_000); // Tam 168. saate (31.12.2026 09:00:00) tamamla
            });

            // 7 gün sonunda tarih 31.12.2026, saat 09:00:00 olmalı ve DOM satır sayısı hiç şişmemiş olmalı!
            expect(screen.getByLabelText('Güncel Tarih').textContent).toBe('31.12.2026');
            expect(screen.getByText('09:00:00')).toBeInTheDocument();
            expect(document.querySelectorAll('tr.rt-row').length).toBe(initialRowCount);
            expect(localStorage.getItem('tv_last_nightly_reload')).toBeNull();

            view.unmount();
        } finally {
            vi.useRealTimers();
        }
    }, 15_000);

    it('24 saatlik (200x) Wi-Fi kopma ve removeChannel zaman aşımı fırtınasında GERÇEK @supabase/realtime-js + Phoenix kanallarını joinedOnce çökmesi ve dinleyici/sendBuffer sızıntısı olmadan tahliye eder', async () => {
        class OfflineSimWebSocket {
            public readyState = 0; // CONNECTING -> çevrimdışı kopma simülasyonu
            public binaryType = 'arraybuffer';
            public onopen: (() => void) | null = null;
            public onclose: (() => void) | null = null;
            public onerror: (() => void) | null = null;
            public onmessage: ((ev: unknown) => void) | null = null;
            public send(): void {}
            public close(): void {
                this.readyState = 3;
            }
        }

        const realRt = new RealtimeClient('wss://127.0.0.1:1/realtime/v1', {
            params: { apikey: 'test-anon-key' },
            transport: OfflineSimWebSocket as unknown as typeof WebSocket,
            timeout: 25,
        });

        const clientWrapper = {
            realtime: realRt as unknown as never,
            getChannels: () => realRt.getChannels(),
            // Çevrimdışı kopmada Supabase removeChannel 'timed out' döner ve kanalı havuzda joinedOnce=true bırakır
            removeChannel: vi.fn().mockResolvedValue('timed out' as const),
        };

        const phxSocket = (realRt as unknown as {
            socketAdapter: {
                getSocket: () => {
                    channels: unknown[];
                    sendBuffer: unknown[];
                    stateChangeCallbacks: { open: unknown[]; close: unknown[]; error: unknown[]; message: unknown[] };
                };
            };
        }).socketAdapter.getSocket();

        let previousInstance: RealtimeChannel | null = null;
        let baselineOpenCallbacks = -1;

        for (let cycle = 0; cycle < 200; cycle++) {
            forceEvictTopicChannels(clientWrapper, 'exchange-core');
            const ch = realRt
                .channel('exchange-core')
                .on('postgres_changes', { event: '*', schema: 'public', table: 'rates' }, () => {})
                .on('broadcast', { event: 'data-update' }, () => {});

            // Eski sahte teardown() hatasında 2. döngüden itibaren "tried to join multiple times" fırlatıyordu!
            expect(() => ch.subscribe()).not.toThrow();
            if (previousInstance) {
                expect(ch).not.toBe(previousInstance);
            }
            previousInstance = ch;

            // Phoenix katmanında hem postgres_changes hem broadcast dinleyicisi eksiksiz bağlı olmalı (0 kayıp, 0 birikme!)
            const internalPhxCh = (ch as unknown as {
                channelAdapter: { getChannel: () => { bindings: Array<{ event: string }> } };
                bindings: { broadcast?: unknown[]; postgres_changes?: unknown[] };
            });
            expect(internalPhxCh.bindings.broadcast?.length).toBe(1);
            expect(internalPhxCh.bindings.postgres_changes?.length).toBe(1);
            expect(
                internalPhxCh.channelAdapter.getChannel().bindings.filter((b) => b.event === 'postgres_changes').length
            ).toBe(1);

            if (baselineOpenCallbacks === -1) {
                baselineOpenCallbacks = phxSocket.stateChangeCallbacks.open.length;
            }

            await safeDisposeRealtimeChannel(clientWrapper, ch, 'exchange-core');

            expect(realRt.getChannels().length).toBe(0);
            expect(phxSocket.channels.length).toBe(0);
            expect(phxSocket.sendBuffer.length).toBe(0);
            // Socket bağlantı dinleyicileri 200 döngü sonunda asla büyümemeli!
            expect(phxSocket.stateChangeCallbacks.open.length).toBeLessThanOrEqual(baselineOpenCallbacks);
        }

        await realRt.disconnect();
    });

    it('24 saatlik 500 çökme/bellek/ağ olay fırtınasında Kara Kutu halkası 60 kaydı asla aşmaz, gizli jetonları maskeler ve TV Tanı Penceresinde donanım sağlığını gösterir', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-12-25T08:00:00Z'));
            installGlobalBlackboxListeners();

            for (let i = 0; i < 500; i++) {
                vi.advanceTimersByTime(6_000);
                recordBlackboxEvent(
                    i % 3 === 0 ? 'TRIM_MEMORY' : i % 3 === 1 ? 'SURFACE_ZOMBIE_LOCK' : 'JS_ERROR',
                    `Olay #${i} https://x.supabase.co?apikey=secretKey123&access_token=jwtTok999 Bearer superSecret.jwt.sig`
                );
            }

            const localReport = getDiagnosticsReport('1.3.37');
            expect(localReport.events.length).toBe(MAX_BLACKBOX_EVENTS);
            const serialized = JSON.stringify(localReport.events);
            expect(serialized).not.toContain('secretKey123');
            expect(serialized).not.toContain('jwtTok999');
            expect(serialized).not.toContain('superSecret.jwt.sig');
            expect(serialized).toContain('[REDACTED]');

            // Android TV yerel köprüsü (Mali GPU SAFE_SOFTWARE_1080P + PixelCopy telemetrisi) simülasyonu
            let forcedSafeMode = true;
            window.KurmatikAndroidUpdater = {
                getAppInfoJson: () => JSON.stringify({ versionName: '1.3.37', versionCode: 41, canInstall: true }),
                getUpdaterStatusJson: () => JSON.stringify({ state: 'idle' }),
                checkForUpdates: vi.fn(),
                installDownloadedUpdate: vi.fn().mockReturnValue(true),
                setForceSafeRasterMode: vi.fn((val: boolean) => {
                    forcedSafeMode = val;
                    return true;
                }),
                getDiagnosticsJson: () => JSON.stringify({
                    platform: 'android-tv',
                    appVersion: '1.3.37',
                    versionCode: 41,
                    deviceModel: 'ONVO OV43F250',
                    hardware: 'mstar / maserati',
                    androidVersion: 'Android 11 (API 30)',
                    webViewVersion: 'com.google.android.webview@120.0.6099.230',
                    screenResolution: '1920x1080 @240dpi',
                    isTelevision: true,
                    totalRamMb: 1024,
                    availRamMb: 318,
                    lowMemory: false,
                    isLowRamDevice: true,
                    rasterMode: forcedSafeMode ? 'SAFE_SOFTWARE_1080P' : 'HARDWARE_GL',
                    softwareLayerActive: forcedSafeMode,
                    sessionCrashCount: 1,
                    sessionSurfaceLockCount: 2,
                    sessionRecoveryCount: 3,
                    totalPersistedRecoveries: 3,
                    lastPixelHealth: 'HEALTHY(luma=14..232,fg=612,buckets=14,w=0.04,b=0.00)',
                    lastPixelCheckAtMs: Date.now(),
                    events: [
                        {
                            ts: Date.now(),
                            time: '25.12.2026 11:00:00',
                            type: 'SURFACE_ZOMBIE_LOCK',
                            reason: 'Siyah/olu GPU yuzeyi otomatik onarildi',
                            availRamMb: 318,
                            totalRamMb: 1024,
                            rasterMode: 'SAFE_SOFTWARE_1080P',
                        },
                    ],
                }),
            };

            const onClose = vi.fn();
            render(<TvDiagnosticsModal isOpen={true} onClose={onClose} />);
            expect(screen.getByText('ONVO OV43F250')).toBeInTheDocument();
            expect(screen.getByText('SAFE_SOFTWARE_1080P')).toBeInTheDocument();
            expect(screen.getByText(/318 MB boş \/ 1024 MB toplam/i)).toBeInTheDocument();
            expect(screen.getByText(/Siyah\/olu GPU yuzeyi otomatik onarildi/i)).toBeInTheDocument();

            clearBlackboxDiagnostics();
            resetBlackboxStateForTests();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Mali GPU 0-FPS Koruması: Gece çevrimdışı rozetinde sonsuz animasyon çalıştırmaz, Android TV Ticker 0-FPS sayfalı çalışır, InfoCarousel silinen ürün halkalarını temizler ve Native Shield snapshot mükerrer çağrı yapmaz', () => {
        vi.useFakeTimers();
        try {
            const syncMock = vi.fn();
            window.KurmatikAndroidUpdater = {
                getAppInfoJson: () => '{}',
                getUpdaterStatusJson: () => '{"state":"idle"}',
                checkForUpdates: vi.fn(),
                installDownloadedUpdate: vi.fn().mockReturnValue(true),
                syncNativeShowcaseSnapshot: syncMock,
            };

            // 500 kez aynı kur verisiyle çağrılsa bile Native köprüye yalnızca 1 kez JSON gönderilmeli (0 gereksiz IPC!)
            const live = { has: '6010.00', ons: '3640.00' };
            for (let i = 0; i < 500; i++) {
                syncShowcaseSnapshotToNativeShield(baseRates, baseSettings, live);
            }
            act(() => {
                vi.advanceTimersByTime(500);
            });
            expect(syncMock).toHaveBeenCalledTimes(1);
            const syncedPayload = JSON.parse(syncMock.mock.calls[0][0] as string) as { rates: Array<{ name: string; buy: string }> };
            expect(syncedPayload.rates[0].name).toBe('24 Ayar (Has) Gram');

            // 6 adet özel alt bant öğesiyle Android TV Ticker: sonsuz CSS marquee yerine 4+2 sayfalı 0-FPS modunda çalışmalı
            const sixCustomTickers: TickerItem[] = Array.from({ length: 6 }, (_, idx) => ({
                id: 100 + idx,
                name: `ÖZEL_${idx + 1}`,
                value: `${10 + idx}.50`,
                change: '0.00%',
                isUp: true,
                isVisible: true,
            }));
            const offlineCore = makeCore({
                isOffline: true,
                isStaleOrOffline: true,
                tickerItems: sixCustomTickers,
            });

            const { container, rerender } = render(
                <MemoryRouter>
                    <ShowcaseCoreContext.Provider value={offlineCore}>
                        <LiveQuotesContext.Provider value={makeLive('6010.00', '3640.00')}>
                            <ShowcaseHistoryContext.Provider value={[]}>
                                <Header />
                                <InfoCarousel />
                                <Ticker />
                            </ShowcaseHistoryContext.Provider>
                        </LiveQuotesContext.Provider>
                    </ShowcaseCoreContext.Provider>
                </MemoryRouter>
            );

            const offlineBadge = container.querySelector('.header-offline-badge') as HTMLElement;
            expect(offlineBadge).not.toBeNull();
            expect(offlineBadge.style.animation).toBe('none');

            const tickerContainer = container.querySelector('.ticker-container') as HTMLElement;
            expect(tickerContainer).not.toBeNull();
            expect(tickerContainer.style.animation).toBe('none');
            expect(screen.getByText('ÖZEL_1')).toBeInTheDocument();
            expect(screen.queryByText('ÖZEL_5')).toBeNull();

            act(() => {
                vi.advanceTimersByTime(6_000);
            });
            expect(screen.getByText('ÖZEL_5')).toBeInTheDocument();

            // InfoCarousel: 0ms halka güncellemesi + 30 sn debounced localStorage yazımı sonrası silinmiş ürünler otomatik budanmalı
            act(() => {
                vi.advanceTimersByTime(20);
            });
            act(() => {
                vi.advanceTimersByTime(30_500);
            });
            const reducedCore = makeCore({
                displayRates: [baseRates[0]],
            });
            rerender(
                <MemoryRouter>
                    <ShowcaseCoreContext.Provider value={reducedCore}>
                        <LiveQuotesContext.Provider value={makeLive('6010.00', '3640.00')}>
                            <ShowcaseHistoryContext.Provider value={[]}>
                                <InfoCarousel />
                            </ShowcaseHistoryContext.Provider>
                        </LiveQuotesContext.Provider>
                    </ShowcaseCoreContext.Provider>
                </MemoryRouter>
            );
            act(() => {
                vi.advanceTimersByTime(20);
            });
            act(() => {
                vi.advanceTimersByTime(30_500);
            });
            const ringRaw = localStorage.getItem('kurmatik_tv_chart_ring_v1');
            expect(ringRaw).not.toBeNull();
            const ringObj = JSON.parse(ringRaw!) as Record<string, unknown>;
            expect(Object.keys(ringObj)).toEqual(['24 Ayar (Has) Gram']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('WidgetErrorBoundary çökme anında Auto-Backlight kapanmasını önleyen yüksek kontrastlı altın onarım kartı çizer ve kendini otomatik iyileştirir', () => {
        vi.useFakeTimers();
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            let shouldCrash = true;
            const FlakyWidget: React.FC = () => {
                if (shouldCrash) {
                    throw new Error('Geçici SVG Hesaplama Hatası');
                }
                return <div>SAĞLIKLI BİLEŞEN</div>;
            };

            render(
                <WidgetErrorBoundary name="InfoCarousel">
                    <FlakyWidget />
                </WidgetErrorBoundary>
            );

            expect(screen.getByText(/KURMATİK • InfoCarousel Otomatik Onarılıyor/i)).toBeInTheDocument();
            const rep = getDiagnosticsReport();
            expect(rep.events.some((e) => e.type === 'WIDGET_RECOVERY:InfoCarousel')).toBe(true);

            shouldCrash = false;
            act(() => {
                vi.advanceTimersByTime(3_500);
            });
            expect(screen.getByText('SAĞLIKLI BİLEŞEN')).toBeInTheDocument();
        } finally {
            errSpy.mockRestore();
            warnSpy.mockRestore();
            vi.useRealTimers();
        }
    });

    it('NativeShowcaseShieldView anlık görüntüsüne sunucu clockOffsetMs farkını, alt bant USD/TRY & EUR/TRY alış-satış kotalarını ve 14 Ayar kalın altın ayırıcı işaretini eksiksiz aktarır', () => {
        vi.useFakeTimers();
        try {
            // TV işletim sistemi saati yanlışlıkla 3 saat 20 dakika geride (NTP bozuk TV simülasyonu)
            const brokenTvOsMs = Date.UTC(2026, 11, 25, 5, 10, 0);
            const trueServerMs = Date.UTC(2026, 11, 25, 8, 30, 0); // +12.000.000 ms (+3s 20dk)
            vi.setSystemTime(new Date(brokenTvOsMs));
            recordServerEpochSample(trueServerMs, brokenTvOsMs);
            expect(Math.round(getSyncedNowMs() - Date.now())).toBe(12_000_000);

            const syncMock = vi.fn();
            window.KurmatikAndroidUpdater = {
                getAppInfoJson: () => '{}',
                getUpdaterStatusJson: () => '{"state":"idle"}',
                checkForUpdates: vi.fn(),
                installDownloadedUpdate: vi.fn().mockReturnValue(true),
                syncNativeShowcaseSnapshot: syncMock,
            };

            const mixedRates: Rate[] = [
                { id: 13, name: 'Amerikan Doları', buy: '51.10', sell: '51.80', type: 'currency', isVisible: true, liveSymbol: 'USD' },
                { id: 1, name: '24 Ayar (Has) Gram', buy: '5950.00', sell: '6200.00', type: 'gold', isVisible: true },
                { id: 4, name: '14 Ayar', buy: '3300.00', sell: '', type: 'gold', isVisible: true },
                { id: 5, name: '1 Gram', buy: '5500.00', sell: '5850.00', type: 'gold', isVisible: true },
            ];
            const mixedTickers: TickerItem[] = [
                { id: 1, name: 'Gram Altın', value: '6010.00', change: '+0.40%', isUp: true, isVisible: true, liveSymbol: 'HAS' },
                { id: 4, name: 'USD/TRY', value: '51.00 - 51.75', change: '+0.10%', isUp: true, isVisible: true, liveSymbol: 'USD' },
                { id: 5, name: 'EUR/TRY', value: '55,00 / 55,25', change: '-0.15%', isUp: false, isVisible: true, liveSymbol: 'EUR' },
                { id: 6, name: 'USD Gizli', value: '99.00 - 99.50', change: '0.00%', isUp: true, isVisible: false, liveSymbol: 'USD' },
            ];

            syncShowcaseSnapshotToNativeShield(
                mixedRates,
                baseSettings,
                { has: '6010.00', ons: '3640.00' },
                mixedTickers
            );
            act(() => {
                vi.advanceTimersByTime(450);
            });

            expect(syncMock).toHaveBeenCalledTimes(1);
            const payload = JSON.parse(syncMock.mock.calls[0][0] as string) as {
                clockOffsetMs: number;
                has: string;
                ons: string;
                bottomQuotes: Array<{ label: string; value: string }>;
                rates: Array<{ name: string; buy: string; sell: string; type: string; thickDivider?: boolean }>;
            };

            // 1. Sunucu-senkronlu saat farkı (clockOffsetMs) milisaniye hassasiyetinde iletilmeli
            expect(payload.clockOffsetMs).toBe(12_000_000);

            // 2. Alt bantta yalnızca görünür statik USD/TRY ve EUR/TRY alış-satış öğeleri yer almalı
            expect(payload.has).toBe('6010.00');
            expect(payload.ons).toBe('3640.00');
            expect(payload.bottomQuotes).toEqual([
                { label: 'USD/TRY', value: '51.00 - 51.75' },
                { label: 'EUR/TRY', value: '55,00 - 55,25' },
            ]);

            // 3. Altın satırları döviz satırlarından önce sıralanmalı (RateTable ile birebir) ve
            // yalnızca ardından başka altın satırı gelen "14 Ayar" altında thickDivider=true olmalı!
            expect(payload.rates.map((r) => r.name)).toEqual([
                '24 Ayar (Has) Gram',
                '14 Ayar',
                '1 Gram',
                'Amerikan Doları',
            ]);
            expect(payload.rates[1].name).toBe('14 Ayar');
            expect(payload.rates[1].thickDivider).toBe(true);
            expect(payload.rates[0].thickDivider).toBeUndefined();
            expect(payload.rates[2].thickDivider).toBeUndefined();
            expect(payload.rates[3].thickDivider).toBeUndefined();

            // 4. API modunda (isApiMode=true) liveSymbol eşleşmesiyle canlı döviz alış-satış kotasını yansıtmalı
            syncShowcaseSnapshotToNativeShield(
                mixedRates,
                { ...baseSettings, isApiMode: true },
                { has: '6010.00', ons: '3640.00' },
                mixedTickers
            );
            act(() => {
                vi.advanceTimersByTime(450);
            });
            expect(syncMock).toHaveBeenCalledTimes(2);
            const apiModePayload = JSON.parse(syncMock.mock.calls[1][0] as string) as {
                bottomQuotes: Array<{ label: string; value: string }>;
            };
            expect(apiModePayload.bottomQuotes[0]).toEqual({
                label: 'USD/TRY',
                value: '51.10 - 51.80',
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('RTC sıfırlanmış (1970 / +3s ileri) TV açılışından sonra Android NTP sistem saatini düzelttiğinde 2083 yılı çift-ofset sıçramasını ve geri saat adımında kara kutu kilitlenmesini engeller', async () => {
        vi.useFakeTimers();
        try {
            const boot1970Ms = 5_000; // 1970-01-01T00:00:05Z
            const realServerMs = Date.UTC(2026, 11, 25, 8, 30, 0); // 25.12.2026 11:30:00 TRT
            vi.setSystemTime(new Date(boot1970Ms));

            let clockListenerCalls = 0;
            const unsub = subscribeClockSync(() => {
                clockListenerCalls++;
            });

            // 1. TV henüz NTP almadan 1970 saatindeyken Kurmatik sunucusuyla senkronlanır (+56.9 yıl ofset)
            recordServerEpochSample(realServerMs, boot1970Ms);
            expect(getServerClockOffsetMs()).toBe(realServerMs - boot1970Ms);
            expect(formatTurkeyDateDots(getSyncedNowMs())).toBe('25.12.2026');
            expect(formatTurkeyTimeHMS(getSyncedNowMs())).toBe('11:30:00');

            // 10 saniye gerçek süre geçsin
            vi.advanceTimersByTime(10_000);
            expect(formatTurkeyTimeHMS(getSyncedNowMs())).toBe('11:30:10');

            // 2. KRİTİK SENARYO: Android NetworkTimeUpdateService (NTP) aniden işletim sistemi saatini
            // 1970'ten gerçek 2026-12-25T08:30:10Z zamanına sıçratır!
            const callsBeforeNtpJump = clockListenerCalls;
            vi.setSystemTime(new Date(realServerMs + 10_000));

            // Eski kodda Date.now() + (+56.9 yıl) = 2083 yılına fırlıyordu; şimdi anında 0 ofsete uzlaşmalı!
            expect(formatTurkeyDateDots(getSyncedNowMs())).toBe('25.12.2026');
            expect(formatTurkeyTimeHMS(getSyncedNowMs())).toBe('11:30:10');
            expect(getServerClockOffsetMs()).toBe(0);

            await Promise.resolve();
            expect(clockListenerCalls).toBeGreaterThan(callsBeforeNtpJump);

            // 3. Geriye doğru (-3 saat) NTP düzeltmesinde kara kutu tekilleştirme (dedup) kilitlenmemeli
            const futureDriftedMs = realServerMs + 3 * 3600_000;
            vi.setSystemTime(new Date(futureDriftedMs));
            recordBlackboxEvent('SURFACE_ZOMBIE_LOCK', ' ayni-imza-testi ');
            const countAfterFirst = getDiagnosticsReport().events.length;

            // NTP saati 3 saat geriye (gerçek zamana) çektiğinde yeni olay 3 saat boyunca susturulmamalı!
            vi.setSystemTime(new Date(realServerMs + 20_000));
            recordBlackboxEvent('SURFACE_ZOMBIE_LOCK', ' ayni-imza-testi ');
            expect(getDiagnosticsReport().events.length).toBe(countAfterFirst + 1);

            // 4. Soğuk yeniden başlatma (persisted offset) doğrulaması:
            const preNtpOffset = realServerMs - boot1970Ms;
            // RTC hala 1970 ise ofset korunur:
            expect(sanitizePersistedClockOffsetMs(20_000, preNtpOffset, realServerMs)).toBe(preNtpOffset);
            // NTP saati 2026'ya düzelttiyse eski +56.9 yıllık ofset sıfırlanır:
            expect(sanitizePersistedClockOffsetMs(realServerMs + 60_000, preNtpOffset, realServerMs)).toBe(0);
            expect(sanitizePersistedClockOffsetMs(realServerMs + 60_000, preNtpOffset, 0)).toBe(0);

            unsub();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Native Android TV 7/24 Sabit Ekran Modu: Saat 1 sn yerine dakikada 1 yenilenir (saniye ibresiz), InfoCarousel 24 saat boyunca 0 otomatik slayt döner, değişmeyen satır referansı korunur ve hafif presence özeti kullanılır', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date(Date.UTC(2026, 11, 25, 6, 0, 0))); // 09:00:00 TRT
            const diagSpy = vi.fn(() => '{"events":[]}');
            const summarySpy = vi.fn(() => 'Android TV v1.3.42 (TEST_BOX) • SAFE_SOFTWARE_1080P • RAM 412/1024MB • Kurtarma:0');
            window.KurmatikAndroidUpdater = {
                getAppInfoJson: () => '{}',
                getUpdaterStatusJson: () => '{"state":"idle"}',
                checkForUpdates: vi.fn(),
                installDownloadedUpdate: vi.fn().mockReturnValue(true),
                getDiagnosticsJson: diagSpy,
                getPresenceSummary: summarySpy,
            };

            let clockUpdates = 0;
            let carouselUpdates = 0;
            const noQrSettings: Settings = { ...baseSettings, qrUrl: '' };
            const core = makeCore({ displaySettings: noQrSettings });

            const { container } = render(
                <MemoryRouter>
                    <ShowcaseCoreContext.Provider value={core}>
                        <LiveQuotesContext.Provider value={makeLive('6000.00', '3630.00')}>
                            <ShowcaseHistoryContext.Provider value={[]}>
                                <Profiler id="TvStaticClock" onRender={(_id, phase) => { if (phase === 'update') clockUpdates++; }}>
                                    <Clock />
                                </Profiler>
                                <Profiler id="TvStaticCarousel" onRender={(_id, phase) => { if (phase === 'update') carouselUpdates++; }}>
                                    <InfoCarousel />
                                </Profiler>
                            </ShowcaseHistoryContext.Provider>
                        </LiveQuotesContext.Provider>
                    </ShowcaseCoreContext.Provider>
                </MemoryRouter>
            );

            // Native TV saatte HH:MM göstermeli ve saniye çizgisi (3. <line>) OLMAMALI
            expect(screen.getByText('09:00')).toBeInTheDocument();
            expect(screen.queryByText('09:00:00')).toBeNull();
            const handSvgs = container.querySelectorAll('.clock-inner-scale svg');
            expect(handSvgs[1].querySelectorAll('line').length).toBe(2);

            // İlk mount'taki 0ms canlı halka başlangıç tohumlamasını (1 kere) tamamla; ardından 24 saat boyunca SIFIR (0) ek grafik render'ı olmalı!
            act(() => {
                vi.advanceTimersByTime(50);
            });
            const settledCarouselUpdates = carouselUpdates;

            // 59 saniye boyunca SIFIR (0) saat veya grafik render'ı!
            act(() => {
                vi.advanceTimersByTime(59_000);
            });
            expect(clockUpdates).toBe(0);
            expect(carouselUpdates).toBe(settledCarouselUpdates);

            // Tam dakika dönümünde saat 1 kez güncellenip 09:01 olur, grafik yine 0 kez döner
            act(() => {
                vi.advanceTimersByTime(2_000);
            });
            expect(screen.getByText('09:01')).toBeInTheDocument();
            expect(clockUpdates).toBe(1);
            expect(carouselUpdates).toBe(settledCarouselUpdates);

            // 1 saat boyunca (60 ayrı dakika adımı) grafik HİÇ otomatik slayt döndürmemeli (0 ek render!), saat tam 60 kez güncellenmeli (günde 1.440)
            for (let m = 0; m < 60; m++) {
                act(() => {
                    vi.advanceTimersByTime(60_000);
                });
            }
            expect(screen.getByText('10:01')).toBeInTheDocument();
            expect(clockUpdates).toBe(61);
            expect(carouselUpdates).toBe(settledCarouselUpdates);

            // Değişmeyen satırların nesne referansı korunmalı (RateRow React.memo bozulmaz)
            const mixedRates: Rate[] = [
                { id: 1, name: 'HAS ALTIN', buy: '6000.00', sell: '6005.00', type: 'gold', isVisible: true, liveSymbol: 'HAS' },
                { id: 2, name: 'Çeyrek Altın', buy: '9800.00', sell: '10200.00', type: 'gold', isVisible: true },
            ];
            const afterHasChange = applyZeroMarginHasOnsOverlay(
                mixedRates,
                [{ symbol: 'HAS', bid: 6012, ask: 6018, change_pct: 0.2, is_stale: false }],
                true
            );
            expect(afterHasChange[0]).not.toBe(mixedRates[0]);
            expect(afterHasChange[1]).toBe(mixedRates[1]);

            const identicalOverlay = applyZeroMarginHasOnsOverlay(
                afterHasChange,
                [{ symbol: 'HAS', bid: 6012, ask: 6018, change_pct: 0.2, is_stale: false }],
                true
            );
            expect(identicalOverlay).toBe(afterHasChange);

            // buildPresenceDeviceInfo 90 sn kalp atışlarında ağır JSON parse yerine hafif getPresenceSummary çağırmalı
            const summary = buildPresenceDeviceInfo();
            expect(summary).toContain('TEST_BOX');
            expect(summarySpy).toHaveBeenCalledTimes(1);
            expect(diagSpy).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
});
