import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ExchangeContext, type ExchangeContextType, type Rate, type Settings, type TickerItem, type Member } from '../../context/ExchangeContext';
import { NotificationProvider } from '../../context/NotificationContext';
import RateTable from '../Display/RateTable';
import InfoCarousel from '../Display/InfoCarousel';
import Header from '../Display/Header';
import Clock from '../Display/Clock';
import Login from '../Admin/Login';
import UserPanel from '../User/UserPanel';
import Dashboard from '../Admin/Dashboard';

// Supabase ağ isteklerini izole et (gerçek veritabanına dokunmadan çökmezlik testi)
vi.mock('../../supabaseClient', () => {
    const chain = {
        select: () => chain,
        eq: () => chain,
        neq: () => chain,
        or: () => chain,
        in: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
        single: () => Promise.resolve({ data: null, error: null }),
        insert: () => ({ select: () => ({ single: () => Promise.resolve({ data: null, error: null }) }), then: (cb: (v: { error: null }) => void) => cb({ error: null }) }),
        update: () => chain,
        upsert: () => Promise.resolve({ error: null }),
        delete: () => chain,
        then: (resolve: (val: { data: never[]; error: null }) => void) => resolve({ data: [], error: null }),
    };
    return {
        supabase: {
            from: () => chain,
            channel: () => ({
                on: function (this: unknown) { return this; },
                subscribe: function (this: unknown) { return this; },
                send: () => Promise.resolve('ok'),
            }),
            removeChannel: () => Promise.resolve('ok'),
            auth: {
                signInWithPassword: () => Promise.resolve({ data: { user: null, session: null }, error: null }),
                signUp: () => Promise.resolve({ data: { user: null }, error: null }),
                signOut: () => Promise.resolve({ error: null }),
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
        updateSettings: vi.fn(),
        updateRates: vi.fn().mockResolvedValue(true),
        updateTickerItems: vi.fn(),
        updateMembers: vi.fn(),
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

        expect(screen.getByText('MERKEZ SARRAFİYE')).toBeInTheDocument();
        expect(screen.getByText(/Piyasa Kapalı \/ Çevrimdışı/i)).toBeInTheDocument();
        expect(screen.getByText('ÇEVRİMDIŞI — ÖNBELLEK')).toBeInTheDocument();
        expect(screen.getByText('Gram Altın')).toBeInTheDocument();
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
            // Sabah 08:00:00 dükkan açılışı
            vi.setSystemTime(new Date(2026, 11, 11, 8, 0, 0));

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

            // Akşam 20:00:00 kapanış anında saat, slayt ve son fiyatlar sıfır hatayla ekranda olmalı
            expect(screen.getByText('20:00:00')).toBeInTheDocument();
            expect(screen.getByText('3124.00')).toBeInTheDocument();
            expect(screen.getByText('CANLI')).toBeInTheDocument();

            view.unmount();
        } finally {
            vi.useRealTimers();
        }
    });
});
