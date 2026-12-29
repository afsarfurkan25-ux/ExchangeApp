import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
    ExchangeContext,
    type ExchangeContextType,
    type Member,
    type Rate,
    type Settings,
} from '../../context/ExchangeContext';
import type { MemberShopPreferences } from '../../utils/priceGuard';
import Dashboard from '../Admin/Dashboard';
import UserPanel from '../User/UserPanel';
import { NotificationProvider } from '../../context/NotificationContext';

const mockUpdateSettings = vi.fn().mockResolvedValue(true);
const mockUpdateMemberPreferences = vi.fn().mockResolvedValue({ ok: true });

vi.mock('../../supabaseClient', () => ({
    supabase: {
        auth: {
            getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
            signOut: vi.fn().mockResolvedValue({ error: null }),
            onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
        },
        from: vi.fn(() => {
            const chain: Record<string, unknown> = {
                select: () => chain,
                eq: () => chain,
                neq: () => chain,
                or: () => chain,
                in: () => chain,
                order: () => chain,
                limit: () => chain,
                maybeSingle: () => Promise.resolve({ data: null, error: null }),
                single: () => Promise.resolve({ data: null, error: null }),
                update: () => chain,
                upsert: () => chain,
                delete: () => chain,
                insert: () => chain,
                then: (resolve: (v: { data: unknown[]; error: null }) => void) => resolve({ data: [], error: null }),
            };
            return chain;
        }),
        channel: vi.fn(() => ({
            on: vi.fn().mockReturnThis(),
            subscribe: vi.fn().mockReturnThis(),
            send: vi.fn().mockResolvedValue('ok'),
            track: vi.fn().mockResolvedValue('ok'),
            presenceState: vi.fn(() => ({})),
        })),
        removeChannel: vi.fn().mockResolvedValue('ok'),
        getChannels: vi.fn(() => []),
        rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
    },
}));

const globalSettings: Settings = {
    shopName: 'MERKEZ VİTRİN',
    scrollingText: 'Soma Sarraf ve Kuyumcular Derneği Tavsiye edilen perakende satış fiyatlarıdır.',
    infoPanelText: '',
    isApiMode: false,
    margin: 0,
    displayFontSize: 160,
    qrUrl: 'https://www.kurmatik.net',
};

const sampleRates: Rate[] = [
    { id: 1, name: '24 Ayar (Has) Gram', buy: '5950.00', sell: '6300.00', type: 'gold', isVisible: true },
    { id: 2, name: '22 Ayar Bilezik', buy: '5500.00', sell: '5850.00', type: 'gold', isVisible: true },
];

function makeContextValue(
    user: Member,
    prefs: MemberShopPreferences | null,
    overrides: Partial<ExchangeContextType> = {}
): ExchangeContextType {
    const ownShopName = (prefs?.shopName || user.shopName || globalSettings.shopName).trim() || globalSettings.shopName;
    return {
        rates: sampleRates,
        displayRates: sampleRates,
        settings: globalSettings,
        displaySettings: { ...globalSettings, shopName: ownShopName },
        memberPreferences: prefs,
        updateMemberPreferences: mockUpdateMemberPreferences,
        tickerItems: [],
        members: [user],
        liveRates: { has: '6087.00', ons: '3638.70', hasChange: '0.00', onsChange: '0.00' },
        historyLogs: [],
        sessions: [],
        activities: [],
        currentUser: user,
        updateSettings: mockUpdateSettings,
        updateRates: vi.fn().mockResolvedValue(true),
        updateTickerItems: vi.fn().mockResolvedValue(true),
        updateMembers: vi.fn().mockResolvedValue(true),
        setMemberScreenLocked: vi.fn().mockResolvedValue({ ok: true }),
        deleteMembers: vi.fn().mockResolvedValue(true),
        updateMemberPassword: vi.fn().mockResolvedValue(true),
        updateCurrentMemberProfile: vi.fn().mockResolvedValue(true),
        clearHistory: vi.fn().mockResolvedValue(undefined),
        refreshTables: vi.fn().mockResolvedValue(undefined),
        refreshAllData: vi.fn().mockResolvedValue(undefined),
        liveMarketRates: [],
        updateRateMargin: vi.fn().mockResolvedValue(undefined),
        authenticateUser: vi.fn().mockResolvedValue(null),
        logoutUser: vi.fn(),
        lastUpdated: new Date('2026-12-26T00:00:00Z'),
        isOffline: false,
        isStaleOrOffline: false,
        isAuthChecking: false,
        ...overrides,
    };
}

function makePrefs(shopName: string): MemberShopPreferences {
    return {
        shopName,
        scrollingText: globalSettings.scrollingText,
        qrUrl: 'https://www.kurmatik.net',
        displayFontSize: 160,
        marginType: 'percent',
        marginBuy: 0,
        marginSell: 0,
        rateOverrides: {},
    };
}

describe('Admin / Yönetici / Üye mağaza adı izolasyonu', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        vi.spyOn(window, 'alert').mockImplementation(() => {});
    });

    it('Yönetici kuyumcu1 ve kuyumcu2 kendi mağaza adlarını görür; biri kaydettiğinde global settings.shopName ezilmez', async () => {
        const yonetici1: Member = {
            id: 'u-y1',
            name: 'Kuyumcu Bir',
            username: 'kuyumcu1',
            password: '',
            role: 'Yönetici',
            status: 'Aktif',
            shopName: 'KUYUMCU 1',
        };
        const view1 = render(
            <MemoryRouter>
                <ExchangeContext.Provider value={makeContextValue(yonetici1, makePrefs('KUYUMCU 1'))}>
                    <NotificationProvider>
                        <Dashboard />
                    </NotificationProvider>
                </ExchangeContext.Provider>
            </MemoryRouter>
        );
        fireEvent.click(screen.getByText('Kur Güncelleme'));
        const input1 = await screen.findByDisplayValue('KUYUMCU 1');
        expect(input1).toBeInTheDocument();
        view1.unmount();

        const yonetici2: Member = {
            id: 'u-y2',
            name: 'Kuyumcu İki',
            username: 'kuyumcu2',
            password: '',
            role: 'Yönetici',
            status: 'Aktif',
            shopName: 'KUYUMCU 2',
        };
        render(
            <MemoryRouter>
                <ExchangeContext.Provider value={makeContextValue(yonetici2, makePrefs('KUYUMCU 2'))}>
                    <NotificationProvider>
                        <Dashboard />
                    </NotificationProvider>
                </ExchangeContext.Provider>
            </MemoryRouter>
        );
        fireEvent.click(screen.getByText('Kur Güncelleme'));
        const input2 = await screen.findByDisplayValue('KUYUMCU 2');
        fireEvent.change(input2, { target: { value: 'KUYUMCU 2 SARRAFİYE' } });
        fireEvent.click(screen.getByRole('button', { name: 'AYARLARI KAYDET' }));

        await waitFor(() => {
            expect(mockUpdateSettings).toHaveBeenCalledTimes(1);
            expect(mockUpdateMemberPreferences).toHaveBeenCalledWith({ shopName: 'KUYUMCU 2 SARRAFİYE', priceFontSize: 125 });
        });
        expect(mockUpdateSettings.mock.calls[0][0].shopName).toBe('MERKEZ VİTRİN');
        expect(JSON.parse(localStorage.getItem('userPanelSettings_u-y2') || '{}').shopName).toBe('KUYUMCU 2 SARRAFİYE');
    }, 15_000);

    it('Admin rolü de Dashboard üzerinden kendi mağaza adını izole kaydeder, global settings.shopName değişmez', async () => {
        const adminUser: Member = {
            id: 'u-admin',
            name: 'Merkez Admin',
            username: 'admin',
            password: '',
            role: 'Admin',
            status: 'Aktif',
            shopName: 'ADMIN ÖZEL KUYUMCU',
        };
        render(
            <MemoryRouter>
                <ExchangeContext.Provider value={makeContextValue(adminUser, makePrefs('ADMIN ÖZEL KUYUMCU'))}>
                    <NotificationProvider>
                        <Dashboard />
                    </NotificationProvider>
                </ExchangeContext.Provider>
            </MemoryRouter>
        );
        fireEvent.click(screen.getByText('Kur Güncelleme'));
        const input = await screen.findByDisplayValue('ADMIN ÖZEL KUYUMCU');
        fireEvent.change(input, { target: { value: 'ADMIN YENİ İSİM' } });
        fireEvent.click(screen.getByRole('button', { name: 'AYARLARI KAYDET' }));

        await waitFor(() => {
            expect(mockUpdateSettings).toHaveBeenCalledTimes(1);
            expect(mockUpdateMemberPreferences).toHaveBeenCalledWith({ shopName: 'ADMIN YENİ İSİM', priceFontSize: 125 });
        });
        expect(mockUpdateSettings.mock.calls[0][0].shopName).toBe('MERKEZ VİTRİN');
    }, 15_000);

    it('Yönetici /panel (UserPanel) üzerinden mağaza adı kaydettiğinde global settings.shopName korunur ve updateMemberPreferences çağrılır', async () => {
        const yonetici2: Member = {
            id: 'u-y2',
            name: 'Kuyumcu İki',
            username: 'kuyumcu2',
            password: '',
            role: 'Yönetici',
            status: 'Aktif',
            shopName: 'KUYUMCU 2',
        };
        render(
            <MemoryRouter>
                <ExchangeContext.Provider value={makeContextValue(yonetici2, makePrefs('KUYUMCU 2'))}>
                    <NotificationProvider>
                        <UserPanel />
                    </NotificationProvider>
                </ExchangeContext.Provider>
            </MemoryRouter>
        );

        fireEvent.click(screen.getByRole('button', { name: /Kuyumcu İki/i }));
        fireEvent.click(screen.getByRole('button', { name: /Genel Ayarlar/i }));

        const shopInput = await screen.findByDisplayValue('KUYUMCU 2');
        fireEvent.change(shopInput, { target: { value: 'KUYUMCU 2 PANEL' } });
        fireEvent.click(screen.getByRole('button', { name: /Fiyat boyutunu büyüt/i }));

        const saveBtn = screen.getByRole('button', { name: /AYARLARI KAYDET/i });
        fireEvent.click(saveBtn);

        await waitFor(() => {
            expect(mockUpdateSettings).toHaveBeenCalledTimes(1);
            expect(mockUpdateMemberPreferences).toHaveBeenCalledWith({ shopName: 'KUYUMCU 2 PANEL', priceFontSize: 130 });
        });
        expect(mockUpdateSettings.mock.calls[0][0].shopName).toBe('MERKEZ VİTRİN');
    }, 15_000);

    it('Yönetici /panel üzerinden tüm büyüklük ayarlarını (ürün adı, fiyat, alt bant yükseklik ve yazı) değiştirdiğinde yalnızca kendine özel kaydedilir', async () => {
        const yonetici: Member = {
            id: 'u-y3',
            name: 'Kuyumcu Üç',
            username: 'kuyumcu3',
            password: '',
            role: 'Yönetici',
            status: 'Aktif',
            shopName: 'KUYUMCU 3',
        };
        render(
            <MemoryRouter>
                <ExchangeContext.Provider value={makeContextValue(yonetici, makePrefs('KUYUMCU 3'))}>
                    <NotificationProvider>
                        <UserPanel />
                    </NotificationProvider>
                </ExchangeContext.Provider>
            </MemoryRouter>
        );

        fireEvent.click(screen.getByRole('button', { name: /Kuyumcu Üç/i }));
        fireEvent.click(screen.getByRole('button', { name: /Genel Ayarlar/i }));

        fireEvent.click(await screen.findByRole('button', { name: /^Yazı boyutunu büyüt$/i })); // 160 -> 165
        fireEvent.click(screen.getByRole('button', { name: /^Fiyat boyutunu büyüt$/i })); // 125 -> 130
        fireEvent.click(screen.getByRole('button', { name: /^Alt bant yüksekliğini artır$/i })); // 100 -> 105
        fireEvent.click(screen.getByRole('button', { name: /^Alt bant yazı boyutunu büyüt$/i })); // 100 -> 105

        fireEvent.click(screen.getByRole('button', { name: /AYARLARI KAYDET/i }));

        await waitFor(() => {
            expect(mockUpdateSettings).toHaveBeenCalledTimes(1);
            expect(mockUpdateMemberPreferences).toHaveBeenCalledWith({
                shopName: 'KUYUMCU 3',
                displayFontSize: 165,
                priceFontSize: 130,
                bottomBarScale: 105,
                bottomBarFontSize: 105,
            });
        });
        // Merkez global displayFontSize kesinlikle ezilmemeli!
        expect(mockUpdateSettings.mock.calls[0][0].displayFontSize).toBe(160);
    }, 15_000);
});
