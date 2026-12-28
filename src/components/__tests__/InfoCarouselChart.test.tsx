import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import InfoCarousel from '../Display/InfoCarousel';
import {
    ShowcaseCoreContext,
    ShowcaseHistoryContext,
    type ShowcaseCoreValue,
} from '../../context/ShowcaseContexts';
import type { HistoryLog, Rate, Settings } from '../../context/ExchangeContext';

const baseSettings: Settings = {
    shopName: 'KURMATİK',
    scrollingText: 'Test',
    infoPanelText: '',
    isApiMode: false,
    margin: 0,
    displayFontSize: 160,
};

const singleRate: Rate[] = [
    { id: 1, name: '24 Ayar (Has) Gram', buy: '5950.00', sell: '6300.00', type: 'gold', isVisible: true },
];

function makeCore(rates: Rate[] = singleRate): ShowcaseCoreValue {
    return {
        displayRates: rates,
        displaySettings: baseSettings,
        tickerItems: [],
        currentUser: null,
        isOffline: false,
        isStaleOrOffline: false,
        lastUpdated: new Date('2026-12-26T01:30:00Z'),
        settings: baseSettings,
        updateSettings: async () => true,
        refreshTables: async () => {},
    };
}

describe('InfoCarousel grafik sadeleştirme (2 referans çizgisi, düz çizgi ve v1 temizliği)', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('eski kurmatik_tv_chart_ring_v1 verisini siler, 2 referans çizgisi ve düz yatay eğri çizer', () => {
        localStorage.setItem(
            'kurmatik_tv_chart_ring_v1',
            JSON.stringify({ '24 Ayar (Has) Gram': [{ price: 5000, label: '01:00' }, { price: 7000, label: '02:00' }] })
        );

        const { container } = render(
            <ShowcaseCoreContext.Provider value={makeCore()}>
                <ShowcaseHistoryContext.Provider value={[]}>
                    <InfoCarousel />
                </ShowcaseHistoryContext.Provider>
            </ShowcaseCoreContext.Provider>
        );

        expect(localStorage.getItem('kurmatik_tv_chart_ring_v1')).toBeNull();
        expect(screen.getByText('Sabit Fiyat (Değişim Yok)')).toBeInTheDocument();

        const svgLines = container.querySelectorAll('.carousel-chart-box svg line');
        expect(svgLines.length).toBe(2);

        const strokePath = container.querySelector('.carousel-chart-box svg path[fill="none"]');
        expect(strokePath).not.toBeNull();
        const d = strokePath!.getAttribute('d') || '';
        const match = d.match(/^M\s+([\d.]+)\s+([\d.]+)\s+L\s+([\d.]+)\s+([\d.]+)$/);
        expect(match).not.toBeNull();
        expect(match![2]).toBe(match![4]); // Düz yatay çizgi (y1 === y2)
        expect(strokePath!.getAttribute('stroke')).toBe('#F5D56E');
    });

    it('fiyat değiştiğinde (6200 -> 6300) altta eski fiyat (6.200), üstte yeni fiyat (6.300) ile 2 referans çizgisi çizer', () => {
        const logs: HistoryLog[] = [
            { id: '2', item_name: '24 Ayar (Has) Gram', item_type: 'gold', new_buy: '5950.00', new_sell: '6300.00', created_at: '2026-12-26T01:20:00Z' },
            { id: '1', item_name: '24 Ayar (Has) Gram', item_type: 'gold', new_buy: '5900.00', new_sell: '6200.00', created_at: '2026-12-26T01:00:00Z' },
        ];

        const { container } = render(
            <ShowcaseCoreContext.Provider value={makeCore()}>
                <ShowcaseHistoryContext.Provider value={logs}>
                    <InfoCarousel />
                </ShowcaseHistoryContext.Provider>
            </ShowcaseCoreContext.Provider>
        );

        const svgLines = container.querySelectorAll('.carousel-chart-box svg line');
        expect(svgLines.length).toBe(2);

        const y1Bottom = Number(svgLines[0].getAttribute('y1'));
        const y1Top = Number(svgLines[1].getAttribute('y1'));
        expect(y1Bottom).toBeGreaterThan(y1Top);

        const tickTexts = Array.from(container.querySelectorAll('.carousel-chart-box svg g text')).map((t) => t.textContent?.trim());
        expect(tickTexts).toEqual(['6.200', '6.300']);

        const strokePath = container.querySelector('.carousel-chart-box svg path[fill="none"]');
        expect(strokePath!.getAttribute('stroke')).toBe('#22C55E');
    });

    it('soğuk açılışta defaultRates (3082 TL, isStale=true / hasHydratedRealRates=false) grafiğe asla zikzak olarak girmez', async () => {
        localStorage.setItem('kurmatik_tv_chart_ring_v2', JSON.stringify({ '24 Ayar (Has) Gram': [{ price: 3082, label: '04:00' }] }));
        const placeholderRates: Rate[] = [
            { id: 1, name: '24 Ayar (Has) Gram', buy: '3076.00', sell: '3082.00', type: 'gold', isVisible: true, isStale: true },
        ];
        const { rerender, container } = render(
            <ShowcaseCoreContext.Provider value={{ ...makeCore(placeholderRates), hasHydratedRealRates: false }}>
                <ShowcaseHistoryContext.Provider value={[]}>
                    <InfoCarousel />
                </ShowcaseHistoryContext.Provider>
            </ShowcaseCoreContext.Provider>
        );
        expect(localStorage.getItem('kurmatik_tv_chart_ring_v2')).toBeNull();
        await new Promise((r) => setTimeout(r, 20));

        rerender(
            <ShowcaseCoreContext.Provider value={{ ...makeCore(singleRate), hasHydratedRealRates: true }}>
                <ShowcaseHistoryContext.Provider value={[]}>
                    <InfoCarousel />
                </ShowcaseHistoryContext.Provider>
            </ShowcaseCoreContext.Provider>
        );
        await new Promise((r) => setTimeout(r, 20));

        expect(screen.getByText('Sabit Fiyat (Değişim Yok)')).toBeInTheDocument();
        const tickTexts = Array.from(container.querySelectorAll('.carousel-chart-box svg g text')).map((t) => t.textContent?.trim());
        expect(tickTexts).toEqual(['6.300', '6.300']);
        expect(container.querySelector('.carousel-chart-box svg path[fill="none"]')?.getAttribute('stroke')).toBe('#F5D56E');
    });

    it('history_logs içinde 20 kayıt olsa bile grafiği son 10 geçerli satış verisiyle sınırlar (boş satış satırını atlar)', () => {
        const logs: HistoryLog[] = [
            { id: 'blank', item_name: '24 Ayar (Has) Gram', item_type: 'gold', new_buy: '5999.00', new_sell: '', created_at: '2026-12-26T02:00:00Z' },
            ...Array.from({ length: 20 }, (_, i) => {
                const idx = 20 - i; // en yeniden en eskiye (desc)
                const price = 6100 + idx * 10; // son (en yeni) 10 kayıt: 6210..6300
                return {
                    id: `log-${idx}`,
                    item_name: '24 Ayar (Has) Gram',
                    item_type: 'gold' as const,
                    new_buy: '5900.00',
                    new_sell: `${price}.00`,
                    created_at: new Date(Date.UTC(2026, 11, 26, 1, idx, 0)).toISOString(),
                };
            }),
        ];

        const { container } = render(
            <ShowcaseCoreContext.Provider value={makeCore()}>
                <ShowcaseHistoryContext.Provider value={logs}>
                    <InfoCarousel />
                </ShowcaseHistoryContext.Provider>
            </ShowcaseCoreContext.Provider>
        );

        expect(screen.getByText('Son 10 Fiyat Hareketi')).toBeInTheDocument();
        const tickTexts = Array.from(container.querySelectorAll('.carousel-chart-box svg g text')).map((t) => t.textContent?.trim());
        expect(tickTexts).toEqual(['6.210', '6.300']);
        const d = container.querySelector('.carousel-chart-box svg path[fill="none"]')?.getAttribute('d') || '';
        const curveSegments = d.match(/C\s/g) ?? [];
        expect(curveSegments.length).toBe(9); // 10 nokta = 9 eğri segmenti
    });

    it('eski 24 noktalı kurmatik_tv_chart_ring_v3 önbelleğini son 10 noktaya kırpar', () => {
        const ring24 = Array.from({ length: 24 }, (_, i) => ({
            price: 6000 + (i + 1) * 10, // son 10 kayıt: 6150..6240
            label: `0${i % 10}:00`,
        }));
        localStorage.setItem('kurmatik_tv_chart_ring_v3', JSON.stringify({ '24 Ayar (Has) Gram': ring24 }));

        const { container } = render(
            <ShowcaseCoreContext.Provider value={makeCore([{ id: 1, name: '24 Ayar (Has) Gram', buy: '5950.00', sell: '6240.00', type: 'gold', isVisible: true }])}>
                <ShowcaseHistoryContext.Provider value={[]}>
                    <InfoCarousel />
                </ShowcaseHistoryContext.Provider>
            </ShowcaseCoreContext.Provider>
        );

        const tickTexts = Array.from(container.querySelectorAll('.carousel-chart-box svg g text')).map((t) => t.textContent?.trim());
        expect(tickTexts).toEqual(['6.150', '6.240']);
        const d = container.querySelector('.carousel-chart-box svg path[fill="none"]')?.getAttribute('d') || '';
        const curveSegments = d.match(/C\s/g) ?? [];
        expect(curveSegments.length).toBe(9);
    });

    it('30 sn aralıkla slaytlar arasında geçiş yapar ve içerik aynıysa localStorage yazımını tekrarlamaz', () => {
        vi.useFakeTimers();
        const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
        try {
            const twoRates: Rate[] = [
                { id: 1, name: '24 Ayar (Has) Gram', buy: '5950.00', sell: '6300.00', type: 'gold', isVisible: true },
                { id: 2, name: 'Çeyrek Altın', buy: '9850.00', sell: '10250.00', type: 'gold', isVisible: true },
            ];
            const { rerender } = render(
                <ShowcaseCoreContext.Provider value={makeCore(twoRates)}>
                    <ShowcaseHistoryContext.Provider value={[]}>
                        <InfoCarousel />
                    </ShowcaseHistoryContext.Provider>
                </ShowcaseCoreContext.Provider>
            );

            act(() => {
                vi.advanceTimersByTime(20);
            });
            expect(screen.getByText('24 Ayar (Has) Gram')).toBeInTheDocument();

            act(() => {
                vi.advanceTimersByTime(30_500);
            });
            expect(screen.getByText('Çeyrek Altın')).toBeInTheDocument();
            const writesAfterFirst = setItemSpy.mock.calls.filter(([k]) => k === 'kurmatik_tv_chart_ring_v3').length;
            expect(writesAfterFirst).toBe(1);

            // 30 sn daha geçsin: ilk slayta döner, lastUpdated değişse de flash yazım artmaz
            rerender(
                <ShowcaseCoreContext.Provider value={{ ...makeCore(twoRates), lastUpdated: new Date('2026-12-26T02:30:00Z') }}>
                    <ShowcaseHistoryContext.Provider value={[]}>
                        <InfoCarousel />
                    </ShowcaseHistoryContext.Provider>
                </ShowcaseCoreContext.Provider>
            );
            act(() => {
                vi.advanceTimersByTime(30_000);
            });
            expect(screen.getByText('24 Ayar (Has) Gram')).toBeInTheDocument();
            const writesAfterIdle = setItemSpy.mock.calls.filter(([k]) => k === 'kurmatik_tv_chart_ring_v3').length;
            expect(writesAfterIdle).toBe(1);
        } finally {
            setItemSpy.mockRestore();
            vi.useRealTimers();
        }
    });
});
