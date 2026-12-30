import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { ExchangeContext, ExchangeProvider, type ExchangeContextType, type Rate, type Settings, type TickerItem, type Member } from '../../context/ExchangeContext';
import { useExchange } from '../../hooks/useExchange';
import { NotificationProvider } from '../../context/NotificationContext';
import RateTable from '../Display/RateTable';
import InfoCarousel from '../Display/InfoCarousel';
import Header from '../Display/Header';
import Clock from '../Display/Clock';
import BottomBar from '../Display/BottomBar';
import Login from '../Admin/Login';
import Register from '../Admin/Register';
import UserPanel from '../User/UserPanel';
import Dashboard from '../Admin/Dashboard';
import HistoryPanel from '../Admin/HistoryPanel';
import { WidgetErrorBoundary } from '../Shared/ErrorBoundary';
import { useTvNavigation } from '../../hooks/useTvNavigation';
import { recordServerEpochSample, resetServerClockOffsetForTests } from '../../utils/turkeyClock';
import { offlineCache } from '../../utils/offlineCache';
import { resetBlackboxStateForTests } from '../../utils/tvBlackbox';

// Supabase ağ isteklerini izole et (gerçek veritabanına dokunmadan çökmezlik ve güvenlik testi)
const mockRpc = vi.fn();
const mockGetSession = vi.fn().mockResolvedValue({ data: { session: null }, error: null });
const mockSignOut = vi.fn().mockResolvedValue({ error: null });
const mockSignInWithPassword = vi.fn().mockResolvedValue({ data: { user: null, session: null }, error: null });
const mockSignUp = vi.fn().mockResolvedValue({ data: { user: null }, error: null });
const mockMembersInsert = vi.fn();
const mockMemberLookupRow = { current: null as Record<string, unknown> | null };
const mockRatesRows = { current: null as Record<string, unknown>[] | null };
const mockTickerRows = { current: null as Record<string, unknown>[] | null };
const mockMemberSettingsResult = { current: { data: [{ member_id: '1' }] as unknown[], error: null as { code?: string; message?: string } | null } };

vi.mock('../../supabaseClient', () => {
    const makeChain = (table?: string) => {
        const chain: Record<string, unknown> = {
            select: () => chain,
            eq: () => chain,
            neq: () => chain,
            or: () => chain,
            in: () => chain,
            order: () => chain,
            limit: () => {
                if (table === 'members' && mockMemberLookupRow.current) {
                    return Promise.resolve({ data: [mockMemberLookupRow.current], error: null });
                }
                return chain;
            },
            maybeSingle: () => {
                if (table === 'members' && mockMemberLookupRow.current) {
                    return Promise.resolve({ data: mockMemberLookupRow.current, error: null });
                }
                return Promise.resolve({ data: null, error: null });
            },
            single: () => Promise.resolve({ data: null, error: null }),
            insert: (...args: unknown[]) => {
                if (table === 'members') mockMembersInsert(...args);
                return { select: () => ({ single: () => Promise.resolve({ data: null, error: null }) }), then: (cb: (v: { error: null }) => void) => cb({ error: null }) };
            },
            update: () => chain,
            upsert: () => chain,
            delete: () => chain,
            then: (resolve: (val: { data: unknown[]; error: { code?: string; message?: string } | null }) => void) => {
                if (table === 'member_settings') {
                    return resolve(mockMemberSettingsResult.current);
                }
                if (table === 'rates' && mockRatesRows.current) {
                    return resolve({ data: mockRatesRows.current, error: null });
                }
                if (table === 'ticker_items' && mockTickerRows.current) {
                    return resolve({ data: mockTickerRows.current, error: null });
                }
                return resolve({ data: [{ id: 1 }], error: null });
            },
        };
        return chain;
    };
    return {
        supabaseUrl: 'https://test.supabase.co',
        supabaseKey: 'test-anon-key',
        createEphemeralAuthClient: () => ({
            auth: {
                signUp: () => Promise.resolve({ data: { user: { id: 'ephemeral-auth-uuid-1' }, session: null }, error: null }),
            },
        }),
        supabase: {
            from: (table: string) => makeChain(table),
            rpc: (...args: unknown[]) => mockRpc(...args),
            channel: () => ({
                on: function (this: unknown) { return this; },
                subscribe: function (this: unknown) { return this; },
                send: () => Promise.resolve('ok'),
            }),
            removeChannel: () => Promise.resolve('ok'),
            auth: {
                getSession: (...args: unknown[]) => mockGetSession(...args),
                onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
                signInWithPassword: (...args: unknown[]) => mockSignInWithPassword(...args),
                signUp: (...args: unknown[]) => mockSignUp(...args),
                signOut: (...args: unknown[]) => mockSignOut(...args),
                resetPasswordForEmail: () => Promise.resolve({ data: {}, error: null }),
                updateUser: () => Promise.resolve({ data: {}, error: null }),
            },
        },
    };
});

function createMockContext(overrides: Partial<ExchangeContextType> = {}): ExchangeContextType {
    const baseSettings: Settings = {
        shopName: 'MERKEZ SARRAFİYE',
        scrollingText: 'Test Kayan Yazı',
        infoPanelText: 'Bilgi',
        isApiMode: true,
        margin: 0,
        displayFontSize: 100,
        qrUrl: 'https://kurmatik.net',
    };

        const baseRates: Rate[] = [
        { id: 1, name: 'Gram Altın', buy: '3076.00', sell: '3082.00', type: 'gold', change: '+1.20', isVisible: true, isStale: false },
        { id: 2, name: '22 Ayar Bilezik', buy: '2820.00', sell: '2950.00', type: 'gold', change: '+0.85', isVisible: true, isStale: false },
        { id: 21, name: '14 Ayar', buy: '3300.00', sell: '', type: 'gold', change: '0.00', isVisible: true, isStale: false },
        { id: 22, name: '1 Gram', buy: '5450.00', sell: '5800.00', type: 'gold', change: '-0.10', isVisible: true, isStale: false },
        { id: 3, name: 'Çeyrek Altın', buy: '5050.00', sell: '5150.00', type: 'gold', change: '-0.40', isVisible: true, isStale: false },
        { id: 4, name: 'Amerikan Doları', buy: '34.25', sell: '34.35', type: 'currency', change: '+0.15', isVisible: true, isStale: false },
        { id: 5, name: 'Euro', buy: '36.80', sell: '36.95', type: 'currency', change: '-0.10', isVisible: true, isStale: false },
    ];

    const baseTicker: TickerItem[] = [
        { id: 1, name: 'USD/TRY', value: '34.35', change: '+0.15%', isUp: true, isVisible: true },
    ];

    return {
        rates: baseRates,
        displayRates: baseRates,
        settings: baseSettings,
        displaySettings: baseSettings,
        memberPreferences: null,
        updateMemberPreferences: vi.fn().mockResolvedValue({ ok: true }),
        tickerItems: baseTicker,
        members: [],
        liveMarketRates: [],
        updateRateMargin: vi.fn().mockResolvedValue(true),
        liveRates: { has: '3082.00', ons: '2650.00', hasChange: '1.20', onsChange: '0.45' },
        historyLogs: [],
        sessions: [],
        activities: [],
        currentUser: null,
        updateSettings: vi.fn().mockResolvedValue(true),
        updateRates: vi.fn().mockResolvedValue(true),
        updateTickerItems: vi.fn().mockResolvedValue(true),
        updateMembers: vi.fn().mockResolvedValue(true),
        setMemberScreenLocked: vi.fn().mockResolvedValue({ ok: true }),
        deleteMembers: vi.fn().mockResolvedValue({ ok: true }),
        updateMemberPassword: vi.fn().mockResolvedValue(true),
        updateCurrentMemberProfile: vi.fn().mockResolvedValue(true),
        clearHistory: vi.fn().mockResolvedValue(undefined),
        refreshTables: vi.fn().mockResolvedValue(undefined),
        refreshAllData: vi.fn().mockResolvedValue(undefined),
        authenticateUser: vi.fn().mockResolvedValue({ success: false, error: 'Kullanıcı adı veya şifre hatalı!' }),
        logoutUser: vi.fn().mockResolvedValue(undefined),
        lastUpdated: new Date('2026-11-16T09:00:00Z'),
        isOffline: false,
        isStaleOrOffline: false,
        isAuthChecking: false,
        ...overrides,
    };
}

function renderWithProviders(ui: React.ReactElement, ctx: ExchangeContextType) {
    return render(
        <ExchangeContext.Provider value={ctx}>
            <NotificationProvider>
                <MemoryRouter>{ui}</MemoryRouter>
            </NotificationProvider>
        </ExchangeContext.Provider>
    );
}

describe('UI Bileşenleri Render, Uç Durum ve Çökmezlik (Resilience) Testleri', () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        mockRpc.mockReset();
        mockSignOut.mockClear();
        mockSignInWithPassword.mockReset();
        mockSignInWithPassword.mockResolvedValue({ data: { user: null, session: null }, error: null });
        mockMemberLookupRow.current = null;
        mockRatesRows.current = null;
        mockMemberSettingsResult.current = { data: [{ member_id: '1' }], error: null };
        vi.spyOn(window, 'alert').mockImplementation(() => {});
    });

    it('DisplayScreen (Header + RateTable + Clock) çevrimdışı modda çökmez ve sarı uyarı rozetini gösterir', () => {
        const offlineCtx = createMockContext({
            isOffline: true,
            isStaleOrOffline: true,
        });

        renderWithProviders(
            <>
                <Header shopName={offlineCtx.displaySettings.shopName} />
                <RateTable rates={offlineCtx.displayRates} />
                <Clock />
            </>,
            offlineCtx
        );

        expect(screen.getByText('TEST KAYAN YAZI')).toBeInTheDocument();
        const headerDateEl = screen.getByLabelText('Güncel Tarih');
        expect(headerDateEl).toBeInTheDocument();
        expect(headerDateEl.textContent).toMatch(/^\d{2}\.\d{2}\.\d{4}$/);
        expect(headerDateEl).toHaveStyle({ textShadow: 'none', boxShadow: 'none' });
        expect(screen.getByText(/Piyasa Kapalı \/ Çevrimdışı/i)).toBeInTheDocument();
        expect(screen.getByText('ÇEVRİMDIŞI — ÖNBELLEK')).toBeInTheDocument();
        expect(screen.getByText('Gram Altın')).toBeInTheDocument();
        const ayarRow = screen.getByText('14 Ayar').closest('tr');
        expect(ayarRow).toHaveClass('rt-row-ayar-divider');
        expect(screen.getByText('Amerikan Doları')).toBeInTheDocument();
    });

    it('Clock aşırı uzun QR URL (3000 karakter) verildiğinde dahi RangeError fırlatmadan güvenle render olur', () => {
        const hugeQr = 'https://kurmatik.net/' + 'x'.repeat(3000);
        const ctx = createMockContext({
            displaySettings: {
                ...createMockContext().displaySettings,
                qrUrl: hugeQr,
            },
        });

        expect(() => renderWithProviders(<Clock />, ctx)).not.toThrow();
    });

    it('InfoCarousel aktif slayt açıkken ürün sayısı aniden azalsa bile (indeks taşması) asla çökmez', () => {
        vi.useFakeTimers();
        try {
            const fullCtx = createMockContext();
            const { rerender } = renderWithProviders(<InfoCarousel />, fullCtx);

            // 4. slayta geçiş butonuna tıkla ve 500ms animasyon zamanlayıcısını gerçekten ilerlet!
            const dots = screen.getAllByRole('button');
            expect(dots.length).toBeGreaterThanOrEqual(4);
            fireEvent.click(dots[3]);
            act(() => {
                vi.advanceTimersByTime(600);
            });

            // Ürünlerin 4 tanesi gizlensin, sadece 1 ürün kalsın -> currentSlide=3 iken slides.length=1 taşması çökmemeli!
            const singleRateCtx = createMockContext({
                displayRates: [fullCtx.displayRates[0]],
            });

            expect(() => {
                rerender(
                    <ExchangeContext.Provider value={singleRateCtx}>
                        <NotificationProvider>
                            <MemoryRouter>
                                <InfoCarousel />
                            </MemoryRouter>
                        </NotificationProvider>
                    </ExchangeContext.Provider>
                );
            }).not.toThrow();

            expect(screen.getByText('Gram Altın')).toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Clock UTC+0 TV cihazlarında dahi Türkiye (UTC+3) saatini gösterir ve InfoCarousel özel isimli ürünleri dinamik grafikle çizer', () => {
        vi.useFakeTimers();
        try {
            // 23 Aralık 2026 23:29:11 UTC -> Türkiye'de 24 Aralık Perşembe 02:29:11 olmalı!
            vi.setSystemTime(new Date('2026-12-23T23:29:11.000Z'));

            const customCtx = createMockContext({
                displayRates: [
                    { id: 1, name: '1 Gram', buy: '5450.00', sell: '5800.00', type: 'gold', change: '-15.31', isVisible: true },
                    { id: 2, name: '18 Ayar', buy: '3900.00', sell: '', type: 'gold', change: '0.00', isVisible: true },
                    { id: 3, name: 'Tam (Tek Ata)', buy: '38750.00', sell: '40000.00', type: 'gold', change: '-10.36', isVisible: true },
                ],
            });

            const { container } = renderWithProviders(
                <>
                    <Clock />
                    <InfoCarousel />
                </>,
                customCtx
            );

            expect(screen.getByText('02:29:11')).toBeInTheDocument();
            expect(screen.getByText(/24 Aralık Perşembe/i)).toBeInTheDocument();
            // Satış fiyatı boş olan 18 Ayar atlanmalı, yalnızca 2 slayt nokta butonu ve SVG grafik olmalı
            expect(screen.getByText('1 Gram')).toBeInTheDocument();
            expect(screen.getAllByRole('button')).toHaveLength(2);
            expect(container.querySelector('svg path')).not.toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Sağ Grafik Barı seçimi yalnızca Fiyat Yönetimi ürünlerindeki seçili öğeleri gösterir, liste dışı yabancı öğeleri reddeder', () => {
        const base = createMockContext();
        const filteredCtx = createMockContext({
            displayRates: [
                { id: 1, name: '24 Ayar (Has) Gram', buy: '5900.00', sell: '6250.00', type: 'gold', change: '-11.22', isVisible: true },
                { id: 2, name: 'Çeyrek Altın', buy: '9750.00', sell: '10150.00', type: 'gold', change: '-9.33', isVisible: true },
                { id: 3, name: 'Gremse (2.5)', buy: '109980.00', sell: '111131.00', type: 'gold', change: '+0.92', isVisible: true },
            ],
            displaySettings: {
                ...base.displaySettings,
                // Yalnızca Çeyrek Altın seçilmiş; Fiyat Yönetimi dışındaki 'Liste Dışı Ürün' asla görünmemeli
                chartItems: ['Çeyrek Altın', 'Liste Dışı Ürün'],
            },
        });

        renderWithProviders(<InfoCarousel />, filteredCtx);

        expect(screen.getByText('Çeyrek Altın')).toBeInTheDocument();
        expect(screen.queryByText('24 Ayar (Has) Gram')).toBeNull();
        expect(screen.queryByText('Liste Dışı Ürün')).toBeNull();
        expect(screen.getAllByRole('button')).toHaveLength(1);
    });

    it('Geçmiş Listeleme (HistoryPanel) Günlük / Haftalık / Aylık filtrelerini doğru ayırır ve anlık yeni veri geldiğinde sayfayı yenilemeden en üstte gösterir', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-12-24T12:00:00.000Z'));

            const initialLogs = [
                {
                    id: 'log-today',
                    item_name: 'Çeyrek Altın',
                    item_type: 'gold',
                    old_buy: '9700.00',
                    old_sell: '10100.00',
                    new_buy: '9750.00',
                    new_sell: '10150.00',
                    user_name: 'Coşkun Admin',
                    item_group: 'altin',
                    source: 'manuel',
                    batch_id: 'batch-today',
                    created_at: '2026-12-24T10:30:00.000Z',
                },
                {
                    id: 'log-week',
                    item_name: 'Amerikan Doları',
                    item_type: 'currency',
                    old_buy: '34.10',
                    old_sell: '34.40',
                    new_buy: '34.25',
                    new_sell: '34.55',
                    user_name: 'Coşkun Admin',
                    item_group: 'doviz',
                    source: 'toplu',
                    batch_id: 'batch-week',
                    created_at: '2026-12-20T09:00:00.000Z',
                },
                {
                    id: 'log-month',
                    item_name: '22 Ayar Bilezik',
                    item_type: 'gold',
                    old_buy: '5300.00',
                    old_sell: '5650.00',
                    new_buy: '5450.00',
                    new_sell: '5800.00',
                    user_name: 'Coşkun Admin',
                    item_group: 'altin',
                    source: 'manuel',
                    batch_id: 'batch-month',
                    created_at: '2026-12-05T09:00:00.000Z',
                },
            ];

            const { rerender } = render(<HistoryPanel historyLogs={initialLogs} canClear={false} />);

            // Varsayılan Günlük sekmesinde yalnızca bugünün kaydı açık olarak görünmeli
            expect(screen.getByText('Çeyrek Altın')).toBeInTheDocument();
            expect(screen.queryByText('Amerikan Doları')).toBeNull();

            // Haftalık sekmeye tıklayıp Tümünü Aç dediğimizde 4 gün önceki kayıt da görünmeli, 19 gün önceki görünmemeli
            fireEvent.click(screen.getByRole('tab', { name: /Haftalık/i }));
            fireEvent.click(screen.getByRole('button', { name: /Tümünü Aç/i }));
            expect(screen.getByText('Amerikan Doları')).toBeInTheDocument();
            expect(screen.queryByText('22 Ayar Bilezik')).toBeNull();

            // Aylık sekmeye tıkladığımızda 19 gün önceki kayıt da görünmeli
            fireEvent.click(screen.getByRole('tab', { name: /Aylık/i }));
            expect(screen.getByText('22 Ayar Bilezik')).toBeInTheDocument();

            // Anlık yeni fiyat değişikliği geldiğinde (Realtime) sayfa yenilemeden en üste düşmeli
            const liveIncoming = [
                {
                    id: 'log-live-now',
                    item_name: 'Gremse (2.5)',
                    item_type: 'gold',
                    old_buy: '109000.00',
                    old_sell: '110000.00',
                    new_buy: '109980.00',
                    new_sell: '111131.00',
                    user_name: 'Canlı Piyasa',
                    item_group: 'altin',
                    source: 'api_otomatik',
                    batch_id: 'batch-live-now',
                    created_at: '2026-12-24T12:00:05.000Z',
                },
                ...initialLogs,
            ];
            rerender(<HistoryPanel historyLogs={liveIncoming} canClear={false} />);
            expect(screen.getByText('Gremse (2.5)')).toBeInTheDocument();

            // Tarih aralığı filtresi: yalnızca 2026-12-20 kaydını göstermeli; ters aralık uyarısı ve Excel butonu kilidi çalışmalı
            const startInput = screen.getByLabelText('Başlangıç tarihi');
            const endInput = screen.getByLabelText('Bitiş tarihi');
            fireEvent.change(startInput, { target: { value: '2026-12-19' } });
            fireEvent.change(endInput, { target: { value: '2026-12-21' } });
            expect(screen.getByText('Amerikan Doları')).toBeInTheDocument();
            expect(screen.queryByText('Çeyrek Altın')).toBeNull();
            expect(screen.queryByText('22 Ayar Bilezik')).toBeNull();
            expect(screen.getByRole('button', { name: /Excel İndir/i })).not.toBeDisabled();

            fireEvent.change(startInput, { target: { value: '2026-12-25' } });
            expect(screen.getByRole('alert')).toHaveTextContent('Başlangıç tarihi bitiş tarihinden büyük olamaz.');
            expect(screen.getByRole('button', { name: /Excel İndir/i })).toBeDisabled();

            // Değişim satırı yanındaki boş kutucukla tekil seçim yapıldığında buton Seçilenleri İndir (1) olarak aktifleşmeli
            fireEvent.change(startInput, { target: { value: '' } });
            fireEvent.change(endInput, { target: { value: '' } });
            fireEvent.click(screen.getByRole('tab', { name: /Günlük/i }));
            const rowCheckbox = screen.getByLabelText('Gremse (2.5) kaydını seç');
            expect(rowCheckbox).not.toBeChecked();
            fireEvent.click(rowCheckbox);
            expect(rowCheckbox).toBeChecked();
            expect(screen.getByRole('button', { name: /Seçilenleri İndir \(1\)/i })).not.toBeDisabled();
            fireEvent.click(screen.getByRole('button', { name: /Seçimi Temizle \(1\)/i }));
            expect(rowCheckbox).not.toBeChecked();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Geçmiş Listeleme (HistoryPanel) tam liste fiyat görüntüsünü (değişen + sabit ürünler) geriye dönük doğru yeniden kurar', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-12-30T16:00:00.000Z'));

            const currentRates = [
                { id: 1, name: '24 Ayar (Has) Gram', buy: '5900.00', sell: '6250.00', type: 'gold' as const, change: '0', isVisible: true },
                { id: 2, name: 'Çeyrek Altın', buy: '9800.00', sell: '10200.00', type: 'gold' as const, change: '0', isVisible: true },
                { id: 3, name: 'Yarım Altın', buy: '19500.00', sell: '20300.00', type: 'gold' as const, change: '0', isVisible: true },
            ];
            const currentTickers = [
                { id: 10, name: 'USD/TRY', value: '51.25 - 52.00', change: '0%', isUp: true, isVisible: true },
            ];
            const logs = [
                {
                    id: 'log-b2',
                    item_name: 'Çeyrek Altın',
                    item_type: 'gold',
                    old_buy: '9750.00',
                    old_sell: '10150.00',
                    new_buy: '9800.00',
                    new_sell: '10200.00',
                    user_name: 'kursun kursun',
                    item_group: 'altin',
                    source: 'manuel',
                    batch_id: 'b2',
                    created_at: '2026-12-30T12:33:53.000Z',
                },
                {
                    id: 'log-b1',
                    item_name: '24 Ayar (Has) Gram',
                    item_type: 'gold',
                    old_buy: '5850.00',
                    old_sell: '6200.00',
                    new_buy: '5900.00',
                    new_sell: '6250.00',
                    user_name: 'kursun kursun',
                    item_group: 'altin',
                    source: 'manuel',
                    batch_id: 'b1',
                    created_at: '2026-12-30T08:30:13.000Z',
                },
            ];

            render(<HistoryPanel historyLogs={logs} rates={currentRates} tickerItems={currentTickers} canClear={false} />);

            // #02 (en yeni paket) varsayılan açık: 1 değişen (Çeyrek Altın) + 3 sabit (24 Ayar, Yarım Altın, USD/TRY)
            expect(screen.getByText('Çeyrek Altın')).toBeInTheDocument();
            expect(screen.getByText('24 Ayar (Has) Gram')).toBeInTheDocument();
            expect(screen.getByText('Yarım Altın')).toBeInTheDocument();
            expect(screen.getByText('USD/TRY')).toBeInTheDocument();
            expect(screen.getByText(/1 ürün değişti · 3 ürün sabit \(toplam 4 ürün\)/i)).toBeInTheDocument();

            // Tümünü açıp eski paket (#01) içindeki Çeyrek Altın fiyatının geriye sarılmış (9750.00 / 10150.00) olduğunu doğrula
            fireEvent.click(screen.getByRole('button', { name: /Tümünü Aç/i }));
            expect(screen.getAllByText('9750.00').length).toBeGreaterThanOrEqual(2);
            expect(screen.getAllByText('10150.00').length).toBeGreaterThanOrEqual(2);

            // "Sadece Değişenler" filtresi sabit satırları gizlemeli
            fireEvent.change(screen.getByLabelText('Fiyat Durumu Filtresi'), { target: { value: 'changed' } });
            expect(screen.queryByText('Yarım Altın')).toBeNull();
            expect(screen.queryByText('USD/TRY')).toBeNull();
            expect(screen.getByText('Çeyrek Altın')).toBeInTheDocument();
            expect(screen.getByText('24 Ayar (Has) Gram')).toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Login bileşeni boş formu engeller ve hatalı girişte çökmeden uyarı gösterir', async () => {
        const ctx = createMockContext();
        renderWithProviders(<Login />, ctx);

        const submitBtn = screen.getByRole('button', { name: /GİRİŞ YAP/i });
        fireEvent.click(submitBtn);
        expect(screen.getByText(/Kullanıcı adı ve şifre gereklidir/i)).toBeInTheDocument();

        const inputs = document.querySelectorAll('input');
        fireEvent.change(inputs[0], { target: { value: 'kuyumcu1' } });
        fireEvent.change(inputs[1], { target: { value: 'yanlis123' } });
        fireEvent.click(submitBtn);

        await waitFor(() => {
            expect(ctx.authenticateUser).toHaveBeenCalledWith('kuyumcu1', 'yanlis123', false);
            expect(screen.getByText(/Kullanıcı adı veya şifre hatalı/i)).toBeInTheDocument();
        });
    });

    it('Register (Kayıt Ol) ekranında e-posta zorunlu değildir; boş bırakıldığında sentetik kimlikle kayıt tamamlanır, bozuk e-posta ise yine uyarılır', async () => {
        mockSignUp.mockResolvedValueOnce({
            data: { user: { id: 'new-member-uuid-1' }, session: { access_token: 'tok-1' } },
            error: null,
        });
        mockMembersInsert.mockClear();

        const ctx = createMockContext();
        renderWithProviders(<Register />, ctx);

        fireEvent.change(screen.getByPlaceholderText('Adınız'), { target: { value: 'Ahmet' } });
        fireEvent.change(screen.getByPlaceholderText('Soyadınız'), { target: { value: 'Yılmaz' } });
        fireEvent.change(screen.getByPlaceholderText('Kullanıcı adınız'), { target: { value: 'ahmet_kuyumcu' } });
        fireEvent.change(screen.getByPlaceholderText('Mağazanızın adı'), { target: { value: 'Ahmet Sarrafiye' } });
        const pwInputs = screen.getAllByPlaceholderText('••••••••');
        fireEvent.change(pwInputs[0], { target: { value: 'GucluSifre123!' } });
        fireEvent.change(pwInputs[1], { target: { value: 'GucluSifre123!' } });
        fireEvent.click(screen.getByRole('checkbox'));

        // Bozuk e-posta girilirse uyarır
        const emailInput = screen.getByPlaceholderText(/isteğe bağlı/i);
        fireEvent.change(emailInput, { target: { value: 'gecersiz-mail' } });
        fireEvent.click(screen.getByRole('button', { name: /KAYIT OL/i }));
        expect(screen.getByText(/isteğe bağlıdır; doldurursanız geçerli bir e-posta/i)).toBeInTheDocument();

        // E-posta tamamen boş bırakıldığında kayıt sorunsuz tamamlanır
        fireEvent.change(emailInput, { target: { value: '' } });
        fireEvent.click(screen.getByRole('button', { name: /KAYIT OL/i }));

        await waitFor(() => {
            expect(mockSignUp).toHaveBeenCalledWith(
                expect.objectContaining({
                    email: 'ahmet_kuyumcu@kurmatik.local',
                })
            );
            expect(mockMembersInsert).toHaveBeenCalledWith([
                expect.objectContaining({
                    id: 'new-member-uuid-1',
                    username: 'ahmet_kuyumcu',
                    email: null,
                }),
            ]);
            expect(screen.getByText(/Kayıt başarılı/i)).toBeInTheDocument();
        });
    });

    it('UserPanel (Üye rolü) dükkan ayarlarını kaydettiğinde YALNIZCA izole tercihleri günceller, merkez kurlara dokunmaz', async () => {
        const memberUser: Member = {
            id: 'member-42',
            name: 'Ahmet Kuyumcu',
            username: 'ahmet',
            password: '',
            role: 'Üye',
            status: 'Aktif',
            shopName: 'AHMET SARRAFİYE',
        };

        const ctx = createMockContext({
            currentUser: memberUser,
            displaySettings: {
                ...createMockContext().displaySettings,
                shopName: 'AHMET SARRAFİYE',
            },
        });

        renderWithProviders(<UserPanel />, ctx);

        // Kullanıcı menüsünü aç ve Genel Ayarlar sekmesine geç
        fireEvent.click(screen.getByText('Ahmet Kuyumcu'));
        fireEvent.click(screen.getByText(/Genel Ayarlar/i));

        expect(screen.getByText(/Dükkanınıza Özel Fiyat Marjı/i)).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /AYARLARI KAYDET/i }));

        await waitFor(() => {
            expect(ctx.updateMemberPreferences).toHaveBeenCalledTimes(1);
            // Merkez kurlar ve merkez alt bant kesinlikle çağrılmamalı!
            expect(ctx.updateRates).not.toHaveBeenCalled();
            expect(ctx.updateTickerItems).not.toHaveBeenCalled();
        });
    });

    it('Dashboard (Admin rolü) sorunsuz render olur ve ters makaslı (Alış > Satış) toplu kaydı bloke eder', async () => {
        const adminUser: Member = {
            id: 'admin-1',
            name: 'Merkez Admin',
            username: 'admin',
            password: '',
            role: 'Admin',
            status: 'Aktif',
        };

        // Alış (5500) > Satış (5150) olan hatalı kur verisiyle kaydetme denemesi
        const brokenRates: Rate[] = [
            { id: 1, name: 'Çeyrek Altın', buy: '5500.00', sell: '5150.00', type: 'gold', isVisible: true },
        ];

        const ctx = createMockContext({
            currentUser: adminUser,
            rates: brokenRates,
            displayRates: brokenRates,
        });

        renderWithProviders(<Dashboard />, ctx);

        // Kur Güncelleme sekmesine geç
        fireEvent.click(screen.getByText(/Kur Güncelleme/i));

        const saveButtons = screen.getAllByRole('button', { name: /AYARLARI KAYDET/i });
        fireEvent.click(saveButtons[0]);

        await waitFor(() => {
            // Alış > Satış matematik koruması devreye girmeli ve veritabanı yazımını durdurmalı!
            expect(ctx.updateRates).not.toHaveBeenCalled();
            expect(window.alert).toHaveBeenCalled();
        });
    });

    it('Android TV 08:00 - 20:00 (12 saat kesintisiz vardiya = 43.200 sn) simülasyonunda çökmez, donmaz ve ağ kopmalarından sağ çıkar', () => {
        vi.useFakeTimers();
        try {
            // Sabah 08:00:00 TRT (UTC+3 = 05:00:00 UTC) dükkan açılışı — CI (UTC) ve yerel (TRT) bağımsız
            vi.setSystemTime(new Date(Date.UTC(2026, 11, 11, 5, 0, 0)));

            let ctx = createMockContext();
            const view = render(
                <ExchangeContext.Provider value={ctx}>
                    <MemoryRouter>
                        <Header shopName={ctx.displaySettings.shopName} />
                        <RateTable rates={ctx.displayRates} />
                        <InfoCarousel />
                        <Clock />
                    </MemoryRouter>
                </ExchangeContext.Provider>
            );

            expect(screen.getByText('08:00:00')).toBeInTheDocument();

            // 12 saat = 48 adet 15 dakikalık (900.000 ms) dilim (toplam 43.200 saniyelik saat, slayt ve kur akışı)
            for (let step = 1; step <= 48; step++) {
                const isMiddayOutage = step === 22 || step === 23; // 13:30 - 14:00 arası modem/internet kesintisi
                const updatedRates: Rate[] = ctx.displayRates.map((r, idx) => ({
                    ...r,
                    buy: (3076 + step + idx * 10).toFixed(2),
                    sell: (3085 + step + idx * 10).toFixed(2),
                }));

                ctx = createMockContext({
                    rates: updatedRates,
                    displayRates: updatedRates,
                    isOffline: isMiddayOutage,
                    isStaleOrOffline: isMiddayOutage,
                });

                view.rerender(
                    <ExchangeContext.Provider value={ctx}>
                        <MemoryRouter>
                            <Header shopName={ctx.displaySettings.shopName} />
                            <RateTable rates={ctx.displayRates} />
                            <InfoCarousel />
                            <Clock />
                        </MemoryRouter>
                    </ExchangeContext.Provider>
                );

                act(() => {
                    vi.advanceTimersByTime(15 * 60 * 1000);
                });
            }

            // Akşam 20:00:00 kapanış anında saat, sabit slayt ve son fiyatlar (.00 olmadan binlik noktalı) sıfır hatayla ekranda olmalı
            expect(screen.getByText('20:00:00')).toBeInTheDocument();
            expect(screen.getAllByText('3.124').length).toBeGreaterThanOrEqual(1);
            expect(screen.queryByText('CANLI')).toBeNull();

            view.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it('Dashboard kirli form (dirty-form) koruması: 15 sn arka plan yenilemesi gelse dahi kullanıcının kaydetmediği girdi silinmez (BUG-01)', () => {
        const adminUser: Member = {
            id: 'admin-1',
            name: 'Merkez Admin',
            username: 'admin',
            password: '',
            role: 'Admin',
            status: 'Aktif',
        };
        const initialCtx = createMockContext({ currentUser: adminUser });
        const { rerender } = renderWithProviders(<Dashboard />, initialCtx);

        fireEvent.click(screen.getByText(/Kur Güncelleme/i));

        const shopInput = screen.getByDisplayValue('MERKEZ SARRAFİYE') as HTMLInputElement;
        fireEvent.change(shopInput, { target: { value: 'YENİ SARRAF TASLAK' } });
        expect(shopInput.value).toBe('YENİ SARRAF TASLAK');

        // Arka planda 15 sn polling ile yeni settings referansı gelsin
        const polledCtx = createMockContext({
            currentUser: adminUser,
            settings: { ...initialCtx.settings, shopName: 'SUNUCUDAN GELEN ESKİ İSİM' },
        });
        rerender(
            <ExchangeContext.Provider value={polledCtx}>
                <NotificationProvider>
                    <MemoryRouter><Dashboard /></MemoryRouter>
                </NotificationProvider>
            </ExchangeContext.Provider>
        );

        // Kullanıcının yazmakta olduğu taslak metin KESİNLİKLE ezilmemeli!
        expect((screen.getByDisplayValue('YENİ SARRAF TASLAK') as HTMLInputElement).value).toBe('YENİ SARRAF TASLAK');
    });

    it('RateTable sol üst Ürün başlığında CANLI / MANUEL MOD rozeti göstermez ve Clock QR altyapısı kaldırıldığı için sürekli saati gösterir', () => {
        const manualCtx = createMockContext({
            displaySettings: {
                ...createMockContext().displaySettings,
                isApiMode: false,
                qrUrl: 'https://www.kurmatik.net',
            },
        });

        renderWithProviders(
            <>
                <RateTable rates={manualCtx.displayRates} />
                <Clock />
            </>,
            manualCtx
        );

        expect(screen.queryByText('CANLI')).toBeNull();
        expect(screen.queryByText('MANUEL MOD')).toBeNull();
        expect(screen.queryByText(/Takip Edin/i)).toBeNull();
        expect(document.querySelector('.clock-qr-view')).toBeNull();
        expect(document.querySelector('.clock-digital-time')).not.toBeNull();
    });

    it('Gerçek ExchangeProvider entegrasyon testi: boş şifreli satırda auth bypass açığını (SEC-03) kesin reddeder ve 5 hatalı denemede brute-force kilidi (SEC-06) uygular', async () => {
        // Uzak veritabanında henüz RPC yokmuş gibi PGRST202 döndürerek tablo yedek yolunu ve boş şifre (password: "") korumasını sına
        mockRpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Function not found' } });
        mockMemberLookupRow.current = {
            id: 'victim-admin',
            name: 'Admin',
            username: 'admin',
            password: '', // Boş şifre kalıntısı — eskiden şifre kontrolünü atlıyordu!
            role: 'Admin',
            status: 'Aktif',
        };

        const box = { ctx: null as ExchangeContextType | null };
        const handleCapture = (c: ExchangeContextType) => {
            box.ctx = c;
        };
        const Probe: React.FC<{ onCapture: (c: ExchangeContextType) => void }> = ({ onCapture }) => {
            const ctx = useExchange();
            React.useEffect(() => {
                onCapture(ctx);
            }, [ctx, onCapture]);
            return <div data-testid="probe">{ctx.tickerItems[0]?.value}</div>;
        };

        render(
            <ExchangeProvider>
                <Probe onCapture={handleCapture} />
            </ExchangeProvider>
        );

        // defaultTickerItems Türkçe binlik nokta tuzağı içermemeli ('7076.00' olmalı, '7.076' değil — BUG-02)
        expect(screen.getByTestId('probe').textContent).toBe('7076.00');
        expect(box.ctx).not.toBeNull();

        // 1..5 arası boş şifreli üyeye rastgele şifreyle giriş denemesi KESİNLİKLE reddedilmeli
        for (let i = 1; i <= 5; i++) {
            let res: { success: boolean; error?: string } = { success: true };
            await act(async () => {
                res = await box.ctx!.authenticateUser('admin', 'rastgeleSifre123');
            });
            expect(res.success).toBe(false);
            expect(res.error).toBe('Kullanıcı adı veya şifre hatalı!');
        }

        // 6. ardışık denemede 30 sn brute-force kilidi devreye girmeli (SEC-06)
        let lockedRes: { success: boolean; error?: string } = { success: true };
        await act(async () => {
            lockedRes = await box.ctx!.authenticateUser('admin', 'rastgeleSifre123');
        });
        expect(lockedRes.success).toBe(false);
        expect(lockedRes.error).toMatch(/Çok fazla başarısız giriş denemesi/i);
    });

    it('STRESS-01: "Beni Hatırla" seçilmeden yapılan girişte F5 (sayfa yenileme) oturumu DÜŞÜRMEZ; tarayıcı tamamen kapatılıp açıldığında ise sonlandırır ve çıkış yerel (scope: local) çalışır', async () => {
        const savedAdmin: Member = {
            id: '11111111-1111-1111-1111-111111111111',
            name: 'Merkez Admin',
            username: 'admin',
            password: '',
            role: 'Admin',
            status: 'Aktif',
        };

        // "Beni Hatırla" kapalı (kurmatik_session_persistent yok), ancak aktif sekme açık (kurmatik_tab_alive = '1') ve gerçek JWT mevcut
        localStorage.setItem('currentUser', JSON.stringify(savedAdmin));
        localStorage.setItem('currentSessionId', '22222222-2222-2222-2222-222222222222');
        sessionStorage.setItem('kurmatik_tab_alive', '1');
        mockGetSession.mockResolvedValueOnce({ data: { session: { access_token: 'valid-admin-f5-jwt' } }, error: null });
        mockMemberLookupRow.current = { ...savedAdmin };

        // F5 basıldığında tarayıcının tetiklediği beforeunload olayı oturumu bozmamalı
        window.dispatchEvent(new Event('beforeunload'));

        const box = { ctx: null as ExchangeContextType | null };
        const SessionProbe: React.FC = () => {
            const ctx = useExchange();
            React.useEffect(() => {
                box.ctx = ctx;
            }, [ctx]);
            if (ctx.isAuthChecking) return <div data-testid="auth-state">checking</div>;
            return <div data-testid="auth-state">{ctx.currentUser ? ctx.currentUser.username : 'guest'}</div>;
        };

        const view = render(
            <ExchangeProvider>
                <SessionProbe />
            </ExchangeProvider>
        );

        await waitFor(() => {
            expect(screen.getByTestId('auth-state').textContent).toBe('admin');
        });

        // Çıkış yapıldığında global iptal yerine scope: 'local' ile temiz kapanmalı
        await act(async () => {
            await box.ctx!.logoutUser();
        });
        expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
        expect(screen.getByTestId('auth-state').textContent).toBe('guest');
        view.unmount();

        // Şimdi "Beni Hatırla" kapalıyken tarayıcı tamamen kapatılıp yeniden açılmış olsun (sessionStorage boş)
        localStorage.setItem('currentUser', JSON.stringify(savedAdmin));
        localStorage.setItem('currentSessionId', '22222222-2222-2222-2222-222222222222');
        sessionStorage.clear();

        render(
            <ExchangeProvider>
                <SessionProbe />
            </ExchangeProvider>
        );

        await waitFor(() => {
            expect(screen.getByTestId('auth-state').textContent).toBe('guest');
        });
        expect(localStorage.getItem('currentUser')).toBeNull();
        mockMemberLookupRow.current = null;
    });

    it('SEC-07: DevTools üzerinden localStorage içine sahte Admin oturumu yazılsa dahi geçerli Supabase JWT yoksa çevrimiçi açılışta sahte oturum anında reddedilir', async () => {
        const forgedAdmin: Member = {
            id: '99999999-9999-9999-9999-999999999999',
            name: 'Sahte Korsan Admin',
            username: 'fake_admin',
            password: '',
            role: 'Admin',
            status: 'Aktif',
        };

        localStorage.setItem('currentUser', JSON.stringify(forgedAdmin));
        localStorage.setItem('kurmatik_session_persistent', 'true');
        sessionStorage.setItem('kurmatik_tab_alive', '1');
        mockGetSession.mockResolvedValueOnce({ data: { session: null }, error: null });
        mockMemberLookupRow.current = null;

        const ForgedProbe: React.FC = () => {
            const ctx = useExchange();
            if (ctx.isAuthChecking) return <div data-testid="forged-state">checking</div>;
            return <div data-testid="forged-state">{ctx.currentUser ? ctx.currentUser.role : 'blocked'}</div>;
        };

        render(
            <ExchangeProvider>
                <ForgedProbe />
            </ExchangeProvider>
        );

        await waitFor(() => {
            expect(screen.getByTestId('forged-state').textContent).toBe('blocked');
        });
        expect(localStorage.getItem('currentUser')).toBeNull();
        expect(localStorage.getItem('kurmatik_session_persistent')).toBeNull();
    });

    it('STRESS-02: Şifre değişiminde sync_auth_user_credentials RPC çağrılır, girişte öz-onarım JWT alır ve Hayalet Oturumda 0 satır RLS kaydı reddedilir', async () => {
        const box = { ctx: null as ExchangeContextType | null };
        const Probe: React.FC = () => {
            const ctx = useExchange();
            React.useEffect(() => {
                box.ctx = ctx;
            }, [ctx]);
            return <div data-testid="user-probe">{ctx.currentUser?.username ?? 'none'}</div>;
        };

        render(
            <ExchangeProvider>
                <Probe />
            </ExchangeProvider>
        );

        await waitFor(() => expect(box.ctx).not.toBeNull());

        // 1. Admin şifre güncellediğinde sync_auth_user_credentials RPC çağrılmalı
        mockRpc.mockResolvedValueOnce({ data: true, error: null });
        let pwOk = false;
        await act(async () => {
            pwOk = await box.ctx!.updateMemberPassword('member-99', 'YeniSifre123!', 'eski@kurmatik.local');
        });
        expect(pwOk).toBe(true);
        expect(mockRpc).toHaveBeenCalledWith('sync_auth_user_credentials', {
            p_member_id: 'member-99',
            p_plain_password: 'YeniSifre123!',
            p_old_email: 'eski@kurmatik.local',
        });

        // 2. Üye giriş yaparken ilk signInWithPassword eski şifre yüzünden başarısız olsa dahi öz-onarım sonrası ikinci denemede gerçek JWT almalı
        const memberRow = {
            id: 'member-99',
            name: 'Sado Kuyumcu',
            username: 'sado',
            role: 'Üye',
            status: 'Aktif',
            shop_name: 'SADO SARRAFİYE',
            email: null,
        };
        mockRpc.mockResolvedValue({ data: [memberRow], error: null });
        mockSignInWithPassword
            .mockResolvedValueOnce({ data: { user: null, session: null }, error: { message: 'Invalid login credentials' } })
            .mockResolvedValueOnce({
                data: {
                    user: { id: 'member-99', email: 'sado@kurmatik.local' },
                    session: { access_token: 'healed-jwt-token' },
                },
                error: null,
            });

        let loginRes: { success: boolean; error?: string } = { success: false };
        await act(async () => {
            loginRes = await box.ctx!.authenticateUser('sado', 'YeniSifre123!', false);
        });
        expect(loginRes.success).toBe(true);
        expect(screen.getByTestId('user-probe').textContent).toBe('sado');

        // 3. Eğer member_settings RLS tarafından 0 satır döndürerek sessizce reddedilirse sahte "başarılı" dönmemeli!
        mockMemberSettingsResult.current = { data: [], error: null };
        let prefRes: { ok: boolean; error?: string } = { ok: true };
        await act(async () => {
            prefRes = await box.ctx!.updateMemberPreferences({ shopName: 'HAYALET DÜKKAN' });
        });
        expect(prefRes.ok).toBe(false);
        expect(prefRes.error).toMatch(/Oturum yetkiniz/i);
    });

    it('Sol üst Kurmatik logosuna tıklandığında mobil/dokunmatik kullanıcıları giriş ekranına (/login) yönlendirir', () => {
        const ctx = createMockContext({ currentUser: null });
        render(
            <ExchangeContext.Provider value={ctx}>
                <NotificationProvider>
                    <MemoryRouter initialEntries={['/']}>
                        <Routes>
                            <Route path="/" element={<Header shopName="MERKEZ SARRAFİYE" />} />
                            <Route path="/login" element={<div data-testid="login-route">Sistem Girişi</div>} />
                        </Routes>
                    </MemoryRouter>
                </NotificationProvider>
            </ExchangeContext.Provider>
        );

        const logoBtn = screen.getByRole('button', { name: 'Kullanıcı Girişi' });
        fireEvent.click(logoBtn);
        expect(screen.getByTestId('login-route').textContent).toBe('Sistem Girişi');
    });

    it('Üye silme işlemi (deleteMembers) delete_members_sync RPC ile DB + Auth + Local State katmanlarını paralel temizler ve silinen üyenin zombi girişini engeller', async () => {
        const box: { ctx: ExchangeContextType | null } = { ctx: null };
        const Probe = () => {
            const c = useExchange();
            React.useEffect(() => {
                box.ctx = c;
            }, [c]);
            return <div data-testid="members-count">{c.members.length}</div>;
        };

        localStorage.setItem('currentUser', JSON.stringify({
            id: 'admin-1',
            name: 'Admin',
            username: 'admin',
            password: '',
            role: 'Admin',
            status: 'Aktif',
        }));
        sessionStorage.setItem('kurmatik_tab_alive', '1');
        mockGetSession.mockResolvedValue({ data: { session: { access_token: 'valid-admin-jwt' } }, error: null });
        mockMemberLookupRow.current = {
            id: 'admin-1',
            name: 'Admin',
            username: 'admin',
            role: 'Admin',
            status: 'Aktif',
        };

        try {
            render(
                <ExchangeProvider>
                    <Probe />
                </ExchangeProvider>
            );

            await waitFor(() => expect(box.ctx?.currentUser?.username).toBe('admin'));

            mockRpc.mockResolvedValueOnce({ data: 1, error: null });
            let delRes: { ok: boolean; error?: string } = { ok: false };
            await act(async () => {
                delRes = await box.ctx!.deleteMembers(['deleted-member-77']);
            });
            expect(delRes.ok).toBe(true);
            expect(mockRpc).toHaveBeenCalledWith('delete_members_sync', {
                p_member_ids: ['deleted-member-77'],
            });

            // Silinmiş bir üyenin yetim auth.users oturumu bulunsa dahi public.members kaydı yoksa ASLA geri diriltilmemeli!
            mockMemberLookupRow.current = null;
            mockRpc.mockResolvedValueOnce({ data: [], error: null });
            mockSignInWithPassword.mockResolvedValueOnce({
                data: {
                    user: { id: 'deleted-member-77', email: 'silinen@kurmatik.local' },
                    session: { access_token: 'orphan-jwt' },
                },
                error: null,
            });

            let zombieLogin: { success: boolean; error?: string } = { success: true };
            await act(async () => {
                zombieLogin = await box.ctx!.authenticateUser('silinen', 'EskiSifre123!', false);
            });
            expect(zombieLogin.success).toBe(false);
        } finally {
            mockMemberLookupRow.current = null;
            mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
        }
    });

    it('PC Setup (.exe) içinde "Güncellemeleri Al" butonuna basıldığında hem verileri yeniler hem de yeni sürüm varsa indirip kurulum onayını açar', async () => {
        const checkForUpdatesMock = vi.fn().mockResolvedValue({
            state: 'downloaded',
            version: '1.3.9',
            currentVersion: '1.3.8',
            percent: 100,
        });
        const installUpdateMock = vi.fn().mockResolvedValue(true);

        window.electronAPI = {
            getAppVersion: vi.fn().mockResolvedValue('1.3.8'),
            storeGet: vi.fn().mockResolvedValue(null),
            storeSet: vi.fn().mockResolvedValue(true),
            getUpdaterStatus: vi.fn().mockResolvedValue({ state: 'idle', currentVersion: '1.3.8' }),
            checkForUpdates: checkForUpdatesMock,
            installUpdate: installUpdateMock,
            onUpdaterStatus: vi.fn().mockReturnValue(() => {}),
        };

        try {
            const refreshAllDataMock = vi.fn().mockResolvedValue(undefined);
            const ctx = createMockContext({
                currentUser: {
                    id: 'admin-1',
                    name: 'Admin',
                    username: 'admin',
                    password: '',
                    role: 'Admin',
                    status: 'Aktif',
                },
                refreshAllData: refreshAllDataMock,
            });

            renderWithProviders(<Dashboard />, ctx);

            const updateBtn = screen.getByRole('button', { name: /Güncellemeleri Al/i });
            await act(async () => {
                fireEvent.click(updateBtn);
            });

            expect(refreshAllDataMock).toHaveBeenCalledTimes(1);
            expect(checkForUpdatesMock).toHaveBeenCalledTimes(1);
            expect(await screen.findByText(/Yeni Masaüstü Güncellemesi Hazır!/i)).toBeTruthy();

            const confirmBtn = screen.getByRole('button', { name: /Şimdi Kur & Yeniden Başlat/i });
            await act(async () => {
                fireEvent.click(confirmBtn);
            });
            expect(installUpdateMock).toHaveBeenCalledTimes(1);
        } finally {
            delete window.electronAPI;
        }
    });

    it('Android TV (.apk) içinde "Güncellemeleri Al" butonuna basıldığında TV APK güncelleyicisini çalıştırır ve yeni APK inince kurulum ekranını tetikler', async () => {
        const checkApkMock = vi.fn(() => {
            window.dispatchEvent(new CustomEvent('kurmatik-apk-updater', {
                detail: {
                    state: 'downloaded',
                    version: '1.3.9',
                    currentVersion: '1.3.8',
                    percent: 100,
                },
            }));
        });
        const installApkMock = vi.fn().mockReturnValue(true);

        window.KurmatikAndroidUpdater = {
            getAppInfoJson: () => JSON.stringify({ versionName: '1.3.8', versionCode: 12, canInstall: true }),
            getUpdaterStatusJson: () => JSON.stringify({ state: 'idle', currentVersion: '1.3.8' }),
            checkForUpdates: checkApkMock,
            installDownloadedUpdate: installApkMock,
        };

        try {
            const refreshAllDataMock = vi.fn().mockResolvedValue(undefined);
            const ctx = createMockContext({
                currentUser: {
                    id: 'member-1',
                    name: 'Furkan Afşar',
                    username: 'afsar45',
                    password: '',
                    role: 'Üye',
                    status: 'Aktif',
                    shopName: 'AFŞAR SARRAFİYE',
                },
                refreshAllData: refreshAllDataMock,
            });

            renderWithProviders(<UserPanel />, ctx);

            const updateBtn = screen.getByRole('button', { name: /Güncellemeleri Al/i });
            await act(async () => {
                fireEvent.click(updateBtn);
            });

            expect(refreshAllDataMock).toHaveBeenCalledTimes(1);
            expect(checkApkMock).toHaveBeenCalledWith(false);
            expect(await screen.findByText(/Yeni Android TV Güncellemesi Hazır!/i)).toBeTruthy();

            const tvInstallBtn = screen.getByRole('button', { name: /Şimdi Güncelle \(TV\)/i });
            await act(async () => {
                fireEvent.click(tvInstallBtn);
            });
            expect(installApkMock).toHaveBeenCalledTimes(1);
        } finally {
            delete window.KurmatikAndroidUpdater;
        }
    });

    it('Android TV kumanda GERİ tuşu (__kurmatikHandleBack) sırasıyla girdi odağını, açık modalı ve alt rotaları kapatır; vitrinde ise at_root döner', async () => {
        const TvHarness: React.FC = () => {
            useTvNavigation();
            const [modalOpen, setModalOpen] = React.useState(true);
            return (
                <div>
                    <input data-testid="tv-input" type="text" defaultValue="test" />
                    {modalOpen && (
                        <div
                            role="dialog"
                            aria-modal="true"
                            data-testid="tv-modal"
                            onClick={() => setModalOpen(false)}
                        >
                            Modal İçeriği
                        </div>
                    )}
                </div>
            );
        };

        const origHash = window.location.hash;
        const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
            x: 10,
            y: 10,
            top: 10,
            left: 10,
            right: 210,
            bottom: 110,
            width: 200,
            height: 100,
            toJSON: () => ({}),
        });

        try {
            window.location.hash = '#/panel';
            render(<TvHarness />);

            expect(typeof window.__kurmatikHandleBack).toBe('function');

            // 1. Odak input üzerindeyken GERİ tuşu odağı kaldırır, uygulamadan çıkmaz
            const input = screen.getByTestId('tv-input');
            input.focus();
            expect(document.activeElement).toBe(input);
            expect(window.__kurmatikHandleBack!()).toBe('handled');
            expect(document.activeElement).not.toBe(input);

            // 2. Açık modal varken GERİ tuşu modalı kapatır
            expect(screen.queryByTestId('tv-modal')).toBeTruthy();
            act(() => {
                expect(window.__kurmatikHandleBack!()).toBe('handled');
            });
            expect(screen.queryByTestId('tv-modal')).toBeNull();

            // 3. Alt rotadayken (#/panel) GERİ tuşu vitrine (#/) döndürür
            expect(window.__kurmatikHandleBack!()).toBe('handled');
            expect(window.location.hash).toBe('#/');

            // 4. Vitrin ana ekranındayken (#/) at_root dönerek çift basış çıkış korumasını devreye sokar
            expect(window.__kurmatikHandleBack!()).toBe('at_root');
        } finally {
            rectSpy.mockRestore();
            window.location.hash = origHash;
        }
    });

    it('Android 10+ TV cihazda SYSTEM_ALERT_WINDOW izni kapalıysa panelde Oto-Açılış İzni butonu görünür ve izin verilince kaybolur', async () => {
        const requestAutoStartMock = vi.fn().mockReturnValue(false);
        window.KurmatikAndroidUpdater = {
            getAppInfoJson: () => JSON.stringify({
                versionName: '1.3.10',
                versionCode: 14,
                canInstall: true,
                canAutoStartOnBoot: false,
            }),
            getUpdaterStatusJson: () => JSON.stringify({ state: 'idle', currentVersion: '1.3.10' }),
            checkForUpdates: vi.fn(),
            installDownloadedUpdate: vi.fn().mockReturnValue(true),
            canAutoStartOnBoot: () => false,
            requestAutoStartPermission: requestAutoStartMock,
        };

        try {
            const ctx = createMockContext({
                currentUser: {
                    id: 'member-1',
                    name: 'Furkan Afşar',
                    username: 'afsar45',
                    password: '',
                    role: 'Üye',
                    status: 'Aktif',
                    shopName: 'AFŞAR SARRAFİYE',
                },
            });

            renderWithProviders(<UserPanel />, ctx);

            const autoStartBtn = screen.getByRole('button', { name: /Oto-Açılış İzni/i });
            fireEvent.click(autoStartBtn);
            expect(requestAutoStartMock).toHaveBeenCalledTimes(1);

            await act(async () => {
                window.dispatchEvent(new CustomEvent('kurmatik-autostart-permission', {
                    detail: { granted: true },
                }));
            });

            expect(screen.queryByRole('button', { name: /Oto-Açılış İzni/i })).toBeNull();
        } finally {
            delete window.KurmatikAndroidUpdater;
        }
    });

    it('Kayıt Ol (Register) ekranında web tarayıcısında Android TV & PC Vitrin Uygulamasını İndir butonu görünür, formu göndermeden modalı açar ve doğrudan indirme linklerini verir', () => {
        const ctx = createMockContext({ currentUser: null });
        const view = renderWithProviders(<Register />, ctx);

        const dlBtn = screen.getByRole('button', { name: /Android TV & .*PC Vitrin Uygulamasını İndir/i });
        fireEvent.click(dlBtn);

        expect(screen.getByText(/Android TV & Bilgisayar Kurulumu/i)).toBeInTheDocument();
        expect(screen.queryByText(/gereklidir/i)).toBeNull();

        const tvLink = screen.getByRole('link', { name: /Android TV APK İndir/i });
        const pcLink = screen.getByRole('link', { name: /Windows PC Kurulum İndir/i });
        expect(tvLink.getAttribute('href')).toContain('/indir/Kurmatik-Exchange-TV.apk');
        expect(tvLink.getAttribute('download')).toBe('Kurmatik-Exchange-TV.apk');
        expect(pcLink.getAttribute('href')).toContain('/indir/Kurmatik-Exchange-PC-Setup.exe');
        expect(pcLink.getAttribute('download')).toBe('Kurmatik-Exchange-PC-Setup.exe');
        expect(screen.getAllByRole('button', { name: /Kopyala/i }).length).toBe(2);
        view.unmount();
    });

    it('Self-servis TV / PC Kur butonu yalnızca Web tarayıcısında görünür, QR kodlu kurulum modalını açar ve Android/Electron içinde gizlenir', async () => {
        const ctx = createMockContext({
            currentUser: {
                id: 'member-1',
                name: 'Furkan Afşar',
                username: 'afsar45',
                password: '',
                role: 'Üye',
                status: 'Aktif',
                shopName: 'AFŞAR SARRAFİYE',
            },
        });

        // 1. Web tarayıcısında görünmeli ve modal açılmalı
        const webView = renderWithProviders(<UserPanel />, ctx);
        const installBtn = screen.getByRole('button', { name: /TV \/ PC Kur/i });
        fireEvent.click(installBtn);
        expect(screen.getByText(/Android TV & Bilgisayar Kurulumu/i)).toBeTruthy();
        expect(screen.getAllByText('kurmatik.net/tv').length).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByText('kurmatik.net/pc').length).toBeGreaterThanOrEqual(1);
        webView.unmount();

        // 2. Android TV APK içinde gizlenmeli
        window.KurmatikAndroidUpdater = {
            getAppInfoJson: () => JSON.stringify({ versionName: '1.3.11', versionCode: 15, canInstall: true, canAutoStartOnBoot: true }),
            getUpdaterStatusJson: () => JSON.stringify({ state: 'idle', currentVersion: '1.3.11' }),
            checkForUpdates: vi.fn(),
            installDownloadedUpdate: vi.fn().mockReturnValue(true),
        };
        try {
            const androidView = renderWithProviders(<UserPanel />, ctx);
            expect(screen.queryByRole('button', { name: /TV \/ PC Kur/i })).toBeNull();
            androidView.unmount();
        } finally {
            delete window.KurmatikAndroidUpdater;
        }

        // 3. Electron PC Kiosk içinde gizlenmeli
        window.electronAPI = {
            getAppVersion: async () => '1.3.11',
            storeGet: async () => null,
            storeSet: async () => true,
            checkForUpdates: async () => ({ state: 'up-to-date' }),
        };
        try {
            const electronView = renderWithProviders(<UserPanel />, ctx);
            expect(screen.queryByRole('button', { name: /TV \/ PC Kur/i })).toBeNull();
            electronView.unmount();
        } finally {
            delete window.electronAPI;
        }
    });

    it('Android TV sistem saati saatlerce kaymış olsa dahi JSON serverEpochMs ile Clock ve Header gerçek Türkiye (UTC+3) saatine anında kilitlenir', () => {
        resetServerClockOffsetForTests();
        // Simüle edilen bozuk TV sistem saati: 24 Aralık 2026 07:10:00 UTC (Türkiye'de 10:10 görünecekti)
        const brokenTvUtcMs = Date.UTC(2026, 11, 24, 7, 10, 0);
        // Gerçek sunucu saati: 24 Aralık 2026 11:58:42 UTC (= Türkiye saatiyle 14:58:42)
        const realServerUtcMs = Date.UTC(2026, 11, 24, 11, 58, 42);
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(brokenTvUtcMs);

        try {
            const ctx = createMockContext();
            renderWithProviders(
                <>
                    <Header shopName="COSKUN" />
                    <Clock />
                </>,
                ctx
            );

            // Henüz sunucu yanıtı gelmeden bozuk TV saati (10:10:00)
            expect(screen.getByText('10:10:00')).toBeInTheDocument();

            // CORS-açık /api/live-quotes JSON yanıtından serverEpochMs geldiği anda 1 sn bile beklemeden 14:58:42 olmalı
            act(() => {
                recordServerEpochSample(realServerUtcMs, brokenTvUtcMs);
            });

            expect(screen.getByText('14:58:42')).toBeInTheDocument();
            expect(screen.getByLabelText('Güncel Tarih').textContent).toBe('24.12.2026');
        } finally {
            nowSpy.mockRestore();
            resetServerClockOffsetForTests();
        }
    });

    it('BottomBar alt bandında USD ve EURO alış-satış fiyatıyla sabit render olur ve yanında değişim yüzdesi göstermez', () => {
        const ctx = createMockContext({
            tickerItems: [
                { id: 9, name: 'USD/TRY', value: '51.00 - 51.75', change: '+6.13%', isUp: true, isVisible: true },
                { id: 10, name: 'EUR/TRY', value: '54.50 - 55.25', change: '-1.27%', isUp: false, isVisible: true },
            ],
        });

        const { container } = renderWithProviders(
            <BottomBar hasValue="6024.51" hasChange="1.04" onsValue="3645.45" onsChange="0.75" />,
            ctx
        );

        const staticBlock = container.querySelector('.bottom-bar-live-data');
        expect(staticBlock).toBeTruthy();
        expect(staticBlock?.textContent).toContain('HAS');
        expect(staticBlock?.textContent).toContain('6024.51');
        expect(staticBlock?.textContent).toContain('ONS');
        expect(staticBlock?.textContent).toContain('3645.45');
        expect(staticBlock?.textContent).toContain('USD/TRY');
        expect(staticBlock?.textContent).toContain('51.00 - 51.75');
        expect(staticBlock?.textContent).not.toContain('6.13%');
        expect(staticBlock?.textContent).toContain('EUR/TRY');
        expect(staticBlock?.textContent).toContain('54.50 - 55.25');
        expect(staticBlock?.textContent).not.toContain('1.27%');
        // Kayan yazı (marquee) yuvası açılmamalı
        expect(container.querySelector('.ticker-container')).toBeNull();
        // Alt sağ bilgi metni ve kurmatik.net markası diğerleri gibi parlak altın sarısı (#F5D56E) olmalı
        expect(screen.getByText('FİYATLAR BİLGİ AMAÇLIDIR')).toHaveStyle({ color: 'rgb(245, 213, 110)' });
        expect(screen.getByText('kurmatik.net')).toHaveStyle({ color: 'rgb(245, 213, 110)' });
    });

    it('WidgetErrorBoundary tek bir bileşen hata fırlatsa bile ekranın geri kalanını korur ve koyu zeminde otomatik kendini onarır', () => {
        vi.useFakeTimers();
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        let shouldCrash = true;

        const FlakyWidget: React.FC = () => {
            if (shouldCrash) {
                throw new Error('Simüle edilen geçici grafik çizim hatası');
            }
            return <div data-testid="recovered-widget">Grafik Onarıldı</div>;
        };

        try {
            const { container } = render(
                <div>
                    <div data-testid="surviving-table">Ana Fiyat Tablosu Sağlam</div>
                    <WidgetErrorBoundary name="InfoCarousel">
                        <FlakyWidget />
                    </WidgetErrorBoundary>
                </div>
            );

            // Hata fırlatan widget koyu (#0E1529) kurtarma kutusuna düşerken komşu fiyat tablosu dimdik ayakta kalmalı!
            expect(screen.getByTestId('surviving-table')).toBeInTheDocument();
            expect(container.querySelector('[data-widget-recovery="InfoCarousel"]')).toBeTruthy();

            // Hata ortadan kalktığında 3 saniye içinde sayfa yenilemeden otomatik iyileşmeli
            shouldCrash = false;
            act(() => {
                vi.advanceTimersByTime(3100);
            });
            expect(screen.getByTestId('recovered-widget').textContent).toBe('Grafik Onarıldı');
        } finally {
            errSpy.mockRestore();
            warnSpy.mockRestore();
            vi.useRealTimers();
        }
    });

    it('Dashboard Üyeler sekmesinde Değişiklikleri Kaydet yalnızca updateMembers çağırır; merkez fiyatları (updateRates) gereksiz yeniden kaydetmez', async () => {
        const adminUser: Member = {
            id: 'admin-1',
            name: 'Merkez Admin',
            username: 'admin',
            password: '',
            role: 'Admin',
            status: 'Aktif',
        };
        const memberUser: Member = {
            id: 'member-2',
            name: 'Test Sarraf',
            username: 'testsarraf',
            password: '',
            role: 'Üye',
            status: 'Aktif',
        };
        const updateRatesSpy = vi.fn().mockResolvedValue(true);
        const updateMembersSpy = vi.fn().mockResolvedValue(true);
        const ctx = createMockContext({
            currentUser: adminUser,
            members: [adminUser, memberUser],
            updateRates: updateRatesSpy,
            updateMembers: updateMembersSpy,
        });

        renderWithProviders(<Dashboard />, ctx);
        fireEvent.click(screen.getByText(/^Üyeler$/i));

        const saveMembersBtn = screen.getByRole('button', { name: /Değişiklikleri Kaydet/i });
        await act(async () => {
            fireEvent.click(saveMembersBtn);
        });

        expect(updateMembersSpy).toHaveBeenCalledTimes(1);
        expect(updateRatesSpy).not.toHaveBeenCalled();
    });

    it('Login "Şifremi Unuttum" penceresi Android TV kumandası Geri (Escape) tuşu ve arka plan tıklamasıyla kilitlenmeden kapanır', () => {
        const ctx = createMockContext();
        renderWithProviders(<Login />, ctx);

        fireEvent.click(screen.getByRole('button', { name: /Şifremi unuttum/i }));
        expect(screen.getByRole('dialog')).toBeInTheDocument();

        fireEvent.keyDown(window, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('updateMemberPreferences satış fiyatı boş (18/14 Ayar) satırlarda negatif alış marjını reddeder ve geçerli özel alış fiyatını kabul eder', async () => {
        const savedMember: Member = {
            id: '33333333-3333-3333-3333-333333333333',
            name: 'Test Üye',
            username: 'testuye',
            password: '',
            role: 'Üye',
            status: 'Aktif',
            shopName: 'TEST SARRAFİYE',
        };
        localStorage.setItem('currentUser', JSON.stringify(savedMember));
        localStorage.setItem('kurmatik_session_persistent', 'true');
        sessionStorage.setItem('kurmatik_tab_alive', '1');
        mockGetSession.mockResolvedValueOnce({ data: { session: { access_token: 'valid-member-jwt' } }, error: null });
        mockMemberLookupRow.current = { ...savedMember };
        mockRatesRows.current = [
            { id: 3, name: '18 Ayar', buy: '3900.00', sell: null, type: 'gold', is_visible: true },
        ];
        mockMemberSettingsResult.current = { data: [{ member_id: savedMember.id }], error: null };

        const box = { ctx: null as ExchangeContextType | null };
        const MemberPrefProbe: React.FC = () => {
            const ctx = useExchange();
            React.useEffect(() => {
                box.ctx = ctx;
            }, [ctx]);
            return <div data-testid="pref-user">{ctx.currentUser?.username || 'none'}</div>;
        };

        render(
            <ExchangeProvider>
                <MemberPrefProbe />
            </ExchangeProvider>
        );

        await waitFor(() => {
            expect(screen.getByTestId('pref-user').textContent).toBe('testuye');
        });

        // 1. Aşırı sabit TL alış marjı (ör. 5000 TL) fiyatı negatif yaptığı için reddedilmeli
        let badMarginRes: { ok: boolean; error?: string } = { ok: true };
        await act(async () => {
            badMarginRes = await box.ctx!.updateMemberPreferences({
                marginType: 'amount',
                marginBuy: 5000,
                marginSell: 0,
            });
        });
        expect(badMarginRes.ok).toBe(false);

        // 2. Satışı boş bırakılmış özel satır alış fiyatı (customBuy: '2400.00', customSell tanımsız) sıfır hatayla kabul edilmeli
        let validOverrideRes: { ok: boolean; error?: string } = { ok: false };
        await act(async () => {
            validOverrideRes = await box.ctx!.updateMemberPreferences({
                marginType: 'percent',
                marginBuy: 0,
                marginSell: 0,
                rateOverrides: {
                    '18 Ayar': { customBuy: '2400.00', customSell: '' },
                },
            });
        });
        expect(validOverrideRes.ok).toBe(true);
    });

    it('Clock statik kadran (<radialGradient> + 60 çizgi) ile dönen saniye ibresini iki ayrı <svg> katmanında tutarak Mali TV GPU FBO tükenmesini engeller', () => {
        const ctx = createMockContext();
        const { container } = renderWithProviders(<Clock />, ctx);

        const clockFaceSvgs = container.querySelectorAll('.clock-inner-scale svg');
        expect(clockFaceSvgs.length).toBe(2);
        // 1. SVG yalnızca statik kadran radialGradient içerir, 2. SVG ise yalnızca 3 ibre + merkez noktasını içerir (radialGradient içermez!)
        expect(clockFaceSvgs[0].querySelector('#kurmatikClockFace')).not.toBeNull();
        expect(clockFaceSvgs[1].querySelector('#kurmatikClockFace')).toBeNull();
        expect(clockFaceSvgs[1].querySelectorAll('line').length).toBe(3);
    });

    it('Android TV soğuk/çevrimdışı açılışta kod içi yer tutucu defaultRates (3076 TL) verisini NativeShowcaseShieldView önbelleğine ASLA yazmaz; yalnızca gerçek kurlar geldiğinde senkronlar', async () => {
        await offlineCache.clearAll();
        resetBlackboxStateForTests();
        const syncShieldSpy = vi.fn();
        window.KurmatikAndroidUpdater = {
            getAppInfoJson: () => '{}',
            getUpdaterStatusJson: () => '{"state":"idle"}',
            checkForUpdates: vi.fn(),
            installDownloadedUpdate: vi.fn().mockReturnValue(true),
            syncNativeShowcaseSnapshot: syncShieldSpy,
        };

        try {
            // 1. Soğuk açılışta sunucu henüz yanıt vermemiş / boş dönmüş olsun -> yalnızca kod içi defaultRates (3076.00) bellekte var
            mockRatesRows.current = [];
            const box = { ctx: null as ExchangeContextType | null };
            const ShieldProbe: React.FC = () => {
                const ctx = useExchange();
                React.useEffect(() => {
                    box.ctx = ctx;
                }, [ctx]);
                return <div data-testid="shield-rate">{ctx.displayRates[0]?.buy}</div>;
            };

            render(
                <ExchangeProvider>
                    <ShieldProbe />
                </ExchangeProvider>
            );

            await act(async () => {
                await new Promise((r) => setTimeout(r, 600));
            });
            // Yerel Android kalkanındaki kayıtlı kuyumcu kurları sahte 3076 TL ile KESİNLİKLE ezilmemeli!
            expect(syncShieldSpy).not.toHaveBeenCalled();

            // 2. Gerçek 2026 kurları (6150.00 / 6250.00) sunucudan geldiğinde ise 400ms birleştirmeyle yerel kalkana yazılmalı!
            mockRatesRows.current = [
                {
                    id: 1,
                    name: '24 Ayar (Has) Gram',
                    buy: '6150.00',
                    sell: '6250.00',
                    type: 'gold',
                    is_visible: true,
                    is_stale: false,
                    order_index: 1,
                },
            ];
            await act(async () => {
                await box.ctx!.refreshAllData();
            });
            await waitFor(() => {
                expect(syncShieldSpy).toHaveBeenCalledTimes(1);
            });
            const payload = JSON.parse(syncShieldSpy.mock.calls[0][0] as string) as {
                rates: Array<{ name: string; buy: string; sell: string }>;
            };
            expect(payload.rates[0]).toEqual({
                name: '24 Ayar (Has) Gram',
                buy: '6.150',
                sell: '6.250',
            });
        } finally {
            mockRatesRows.current = null;
            resetBlackboxStateForTests();
            delete window.KurmatikAndroidUpdater;
        }
    });

    it('ExchangeProvider gerçek kurlar ve alt bant (USD/TRY, EUR/TRY) yüklendikten sonra sunucu saati senkronlandığında fiyat değişmese bile NativeShowcaseShieldView clockOffsetMs değerini anında günceller', async () => {
        await offlineCache.clearAll();
        resetServerClockOffsetForTests();
        resetBlackboxStateForTests();
        const syncShieldSpy = vi.fn();
        window.KurmatikAndroidUpdater = {
            getAppInfoJson: () => '{}',
            getUpdaterStatusJson: () => '{"state":"idle"}',
            checkForUpdates: vi.fn(),
            installDownloadedUpdate: vi.fn().mockReturnValue(true),
            syncNativeShowcaseSnapshot: syncShieldSpy,
        };

        try {
            mockRatesRows.current = [
                { id: 4, name: '14 Ayar', buy: '3300.00', sell: '', type: 'gold', is_visible: true, is_stale: false, order_index: 1 },
                { id: 5, name: 'Gram Altın', buy: '6150.00', sell: '6250.00', type: 'gold', is_visible: true, is_stale: false, order_index: 2 },
            ];
            mockTickerRows.current = [
                { id: 4, name: 'USD/TRY', value: '51.00 - 51.75', change: '+0.10%', is_up: true, is_visible: true, live_symbol: 'USD', order_index: 1 },
                { id: 5, name: 'EUR/TRY', value: '55.00 - 55.25', change: '-0.15%', is_up: false, is_visible: true, live_symbol: 'EUR', order_index: 2 },
            ];

            render(
                <ExchangeProvider>
                    <div data-testid="clock-sync-shield-probe">ok</div>
                </ExchangeProvider>
            );

            await waitFor(() => {
                expect(syncShieldSpy).toHaveBeenCalledTimes(1);
            });
            const initialSnap = JSON.parse(syncShieldSpy.mock.calls[0][0] as string) as {
                clockOffsetMs: number;
                bottomQuotes: Array<{ label: string; value: string }>;
                rates: Array<{ name: string; thickDivider?: boolean }>;
            };
            expect(initialSnap.clockOffsetMs).toBe(0);
            expect(initialSnap.bottomQuotes).toEqual([
                { label: 'USD/TRY', value: '51.00 - 51.75' },
                { label: 'EUR/TRY', value: '55.00 - 55.25' },
            ]);
            expect(initialSnap.rates[0].name).toBe('14 Ayar');
            expect(initialSnap.rates[0].thickDivider).toBe(true);

            // Fiyatlar HİÇ değişmeden sunucu saati senkronlansın (+2 saat = +7.200.000 ms fark)
            const localNow = Date.now();
            act(() => {
                recordServerEpochSample(localNow + 7_200_000, localNow);
            });

            await waitFor(() => {
                expect(syncShieldSpy).toHaveBeenCalledTimes(2);
            });
            const syncedSnap = JSON.parse(syncShieldSpy.mock.calls[1][0] as string) as {
                clockOffsetMs: number;
            };
            expect(syncedSnap.clockOffsetMs).toBe(7_200_000);
        } finally {
            mockRatesRows.current = null;
            mockTickerRows.current = null;
            resetServerClockOffsetForTests();
            resetBlackboxStateForTests();
            delete window.KurmatikAndroidUpdater;
        }
    });

    it('Android TV APK güncelleyici aktif % ilerleme akarken 45sn bekçisini uzatır; olay akışı tamamen kesilirse Denetleniyor kilidini çözer', async () => {
        vi.useFakeTimers();
        const checkApkMock = vi.fn(() => {
            window.dispatchEvent(new CustomEvent('kurmatik-apk-updater', {
                detail: {
                    state: 'checking',
                    version: '1.3.41',
                    currentVersion: '1.3.41',
                    percent: 0,
                },
            }));
        });

        window.KurmatikAndroidUpdater = {
            getAppInfoJson: () => JSON.stringify({ versionName: '1.3.41', versionCode: 45, canInstall: true }),
            getUpdaterStatusJson: () => JSON.stringify({ state: 'idle', currentVersion: '1.3.41' }),
            checkForUpdates: checkApkMock,
            installDownloadedUpdate: vi.fn().mockReturnValue(true),
        };

        try {
            const refreshAllDataMock = vi.fn().mockResolvedValue(undefined);
            const ctx = createMockContext({
                currentUser: {
                    id: 'member-1',
                    name: 'Furkan Afşar',
                    username: 'afsar45',
                    password: '',
                    role: 'Üye',
                    status: 'Aktif',
                    shopName: 'AFŞAR SARRAFİYE',
                },
                refreshAllData: refreshAllDataMock,
            });

            renderWithProviders(<UserPanel />, ctx);

            const updateBtn = screen.getByRole('button', { name: /Güncellemeleri Al/i }) as HTMLButtonElement;
            await act(async () => {
                fireEvent.click(updateBtn);
            });

            expect(checkApkMock).toHaveBeenCalledWith(false);
            expect(updateBtn.textContent).toContain('Denetleniyor...');
            expect(updateBtn.disabled).toBe(true);

            // 1. Yavaş Wi-Fi üzerinde 30. ve 60. saniyelerde % ilerleme olayları gelmeye devam ederse
            // bekçi sıfırlanır ve indirme 45. saniyede erken kesilmez!
            await act(async () => {
                vi.advanceTimersByTime(30_000);
                window.dispatchEvent(new CustomEvent('kurmatik-apk-updater', {
                    detail: { state: 'downloading', version: '1.3.42', percent: 40 },
                }));
            });
            expect(updateBtn.textContent).toContain('İndiriliyor %40...');
            expect(updateBtn.disabled).toBe(true);

            await act(async () => {
                vi.advanceTimersByTime(30_000);
            });
            // İlk tıklamadan 60 sn geçti ama son %40 olayından yalnızca 30 sn geçtiği için hala aktif
            expect(updateBtn.textContent).toContain('İndiriliyor %40...');
            expect(updateBtn.disabled).toBe(true);

            // 2. Olay akışı 45 sn boyunca tamamen kesilirse (köprü/ağ takılması) 'Denetleniyor/İndiriliyor'
            // sonsuza dek kilitli kalmaz; 'Güncellemeleri Al' düğmesi yeniden etkinleşir!
            await act(async () => {
                vi.advanceTimersByTime(16_000);
            });
            expect(updateBtn.textContent).toContain('Güncellemeleri Al');
            expect(updateBtn.disabled).toBe(false);
        } finally {
            vi.useRealTimers();
            delete window.KurmatikAndroidUpdater;
        }
    });
});
