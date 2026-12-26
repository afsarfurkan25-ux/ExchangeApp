import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
    ExchangeContext,
    type ExchangeContextType,
    type Member,
    type Settings,
} from '../../context/ExchangeContext';
import WebOtaReleaseCard, { type AppReleaseRow } from '../Admin/WebOtaReleaseCard';

const mockRpc = vi.fn().mockResolvedValue({ data: null, error: null });
const mockReleases: AppReleaseRow[] = [
    {
        id: 2,
        version_name: '1.3.47',
        version_code: 51,
        min_native_version_code: 50,
        bundle_url: 'https://kurmatik.net/indir/web-releases/v1.3.47/web-bundle.zip',
        sha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        size_bytes: 390144,
        file_count: 10,
        slot: 'green',
        channel: 'staged',
        release_notes: 'Hibrit Web OTA aday sürümü',
        published_by: null,
        created_at: '2026-12-26T01:00:00Z',
        published_at: null,
    },
    {
        id: 1,
        version_name: '1.3.46',
        version_code: 50,
        min_native_version_code: 50,
        bundle_url: 'https://kurmatik.net/indir/web-releases/v1.3.46/web-bundle.zip',
        sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        size_bytes: 383166,
        file_count: 10,
        slot: 'blue',
        channel: 'public',
        release_notes: 'SAĞLAM HALİ',
        published_by: 'admin',
        created_at: '2026-12-26T00:00:00Z',
        published_at: '2026-12-26T00:00:00Z',
    },
    {
        id: 0,
        version_name: '1.3.45',
        version_code: 49,
        min_native_version_code: 49,
        bundle_url: 'https://kurmatik.net/indir/web-releases/v1.3.45/web-bundle.zip',
        sha256: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        size_bytes: 380000,
        file_count: 10,
        slot: 'green',
        channel: 'archived',
        release_notes: 'Önceki sürüm',
        published_by: 'admin',
        created_at: '2026-12-25T20:00:00Z',
        published_at: '2026-12-25T20:00:00Z',
    },
];

vi.mock('../../supabaseClient', () => ({
    supabase: {
        from: vi.fn(() => {
            const chain: Record<string, unknown> = {
                select: () => chain,
                order: () => chain,
                limit: () => Promise.resolve({ data: mockReleases, error: null }),
            };
            return chain;
        }),
        rpc: (...args: unknown[]) => mockRpc(...args),
        channel: vi.fn(() => {
            const ch = {
                on: () => ch,
                subscribe: () => ch,
            };
            return ch;
        }),
        removeChannel: vi.fn().mockResolvedValue('ok'),
    },
}));

const baseSettings: Settings = {
    shopName: 'KURMATİK',
    scrollingText: '',
    infoPanelText: '',
    isApiMode: false,
    margin: 0,
    displayFontSize: 160,
};

function makeCtx(role: Member['role']): ExchangeContextType {
    const user: Member = {
        id: `u-${role}`,
        name: `Test ${role}`,
        username: role.toLowerCase(),
        password: '',
        role,
        status: 'Aktif',
    };
    return {
        rates: [],
        displayRates: [],
        settings: baseSettings,
        displaySettings: baseSettings,
        memberPreferences: null,
        updateMemberPreferences: vi.fn().mockResolvedValue({ ok: true }),
        tickerItems: [],
        members: [user],
        liveRates: { has: '0', ons: '0', hasChange: '0', onsChange: '0' },
        historyLogs: [],
        sessions: [],
        activities: [],
        currentUser: user,
        updateSettings: vi.fn().mockResolvedValue(true),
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
    };
}

describe('WebOtaReleaseCard (Admin onaylı Blue-Green OTA)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(window, 'confirm').mockReturnValue(true);
    });

    it('Yönetici ve Üye rolleri Admin OTA kartını kesinlikle göremez', () => {
        const yView = render(
            <ExchangeContext.Provider value={makeCtx('Yönetici')}>
                <WebOtaReleaseCard />
            </ExchangeContext.Provider>
        );
        expect(screen.queryByTestId('web-ota-release-card')).toBeNull();
        yView.unmount();

        render(
            <ExchangeContext.Provider value={makeCtx('Üye')}>
                <WebOtaReleaseCard />
            </ExchangeContext.Provider>
        );
        expect(screen.queryByTestId('web-ota-release-card')).toBeNull();
    });

    it('Admin sürümü görüntüler, Kullanıcılara Gönder ve Eskiye Dön RPC çağrılarını doğru tetikler', async () => {
        render(
            <ExchangeContext.Provider value={makeCtx('Admin')}>
                <WebOtaReleaseCard />
            </ExchangeContext.Provider>
        );

        expect(await screen.findByText('v1.3.46')).toBeInTheDocument();
        expect(screen.getByText('v1.3.47', { selector: 'strong' })).toBeInTheDocument();
        expect(screen.getByText('v1.3.45')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Kullanıcılara Gönder' }));
        await waitFor(() => {
            expect(mockRpc).toHaveBeenCalledWith('promote_app_release', { p_release_id: 2 });
        });

        fireEvent.click(screen.getByRole('button', { name: 'Eskiye Dön' }));
        await waitFor(() => {
            expect(mockRpc).toHaveBeenCalledWith('rollback_app_release', { p_target_release_id: 0 });
        });
    });
});
