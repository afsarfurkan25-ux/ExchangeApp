import React, { Profiler } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Header from '../Display/Header';
import RateTable from '../Display/RateTable';
import Clock from '../Display/Clock';
import InfoCarousel from '../Display/InfoCarousel';
import BottomBar from '../Display/BottomBar';
import {
    ShowcaseCoreContext,
    LiveQuotesContext,
    ShowcaseHistoryContext,
    type ShowcaseCoreValue,
    type LiveQuotesValue,
} from '../../context/ShowcaseContexts';
import type { HistoryLog, Rate, Settings, TickerItem } from '../../context/ExchangeContext';
import { resetServerClockOffsetForTests } from '../../utils/turkeyClock';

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
    });
});
