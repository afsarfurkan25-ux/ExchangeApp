import { describe, it, expect, beforeEach } from 'vitest';
import { offlineCache } from './offlineCache';
import type { Rate, Settings } from '../context/ExchangeContext';
import type { MemberShopPreferences } from './priceGuard';

describe('Offline Cache — 7/24 Kiosk & TV Çevrimdışı Veri Koruma', () => {
    beforeEach(async () => {
        await offlineCache.clearAll();
    });

    it('İnternet kesildiğinde son geçerli kurları ve ayarları eksiksiz geri yükler', async () => {
        const sampleRates: Rate[] = [
            { id: 1, name: '24 Ayar (Has) Gram', buy: '7120.50', sell: '7165.00', type: 'gold', isVisible: true, isStale: false },
        ];
        const sampleSettings: Settings = {
            shopName: 'MERKEZ DERNEK',
            scrollingText: 'Canlı Fiyatlar',
            infoPanelText: 'Dernek',
            isApiMode: true,
            margin: 0,
            displayFontSize: 110,
            qrUrl: 'https://kurmatik.com',
        };
        const syncedAt = '2026-11-16T08:00:00.000Z';

        await offlineCache.saveCore('rates', sampleRates);
        await offlineCache.saveCore('settings', sampleSettings);
        await offlineCache.saveCore('lastSyncedAt', syncedAt);

        const restored = await offlineCache.loadSnapshot();
        expect(restored.rates).toEqual(sampleRates);
        expect(restored.settings).toEqual(sampleSettings);
        expect(restored.lastSyncedAt).toBe(syncedAt);
    });

    it('Farklı kuyumcuların (Üyelerin) dükkan ayarlarını birbirinden tamamen izole saklar', async () => {
        const prefsShop1: MemberShopPreferences = {
            shopName: 'ÖZKAN SARRAFİYE',
            scrollingText: 'Özkan Vitrin',
            qrUrl: 'https://ozkan.com',
            displayFontSize: 105,
            marginType: 'amount',
            marginBuy: 10,
            marginSell: 15,
            rateOverrides: {},
        };

        const prefsShop2: MemberShopPreferences = {
            shopName: 'YILMAZ ALTIN',
            scrollingText: 'Yılmaz Vitrin',
            qrUrl: 'https://yilmaz.com',
            displayFontSize: 120,
            marginType: 'percent',
            marginBuy: 0.5,
            marginSell: 1.0,
            rateOverrides: {},
        };

        await offlineCache.saveMemberPrefs('member-1', prefsShop1);
        await offlineCache.saveMemberPrefs('member-2', prefsShop2);

        const loaded1 = await offlineCache.loadMemberPrefs('member-1');
        const loaded2 = await offlineCache.loadMemberPrefs('member-2');

        expect(loaded1?.shopName).toBe('ÖZKAN SARRAFİYE');
        expect(loaded1?.marginSell).toBe(15);
        expect(loaded2?.shopName).toBe('YILMAZ ALTIN');
        expect(loaded2?.marginSell).toBe(1.0);
    });
});
