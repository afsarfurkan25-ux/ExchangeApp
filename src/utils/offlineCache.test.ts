import { describe, it, expect, beforeEach } from 'vitest';
import { offlineCache } from './offlineCache';
import type { MemberShopPreferences } from './priceGuard';

const samplePrefs: MemberShopPreferences = {
    shopName: 'TEST SARRAFİYE',
    scrollingText: 'Test',
    qrUrl: 'https://www.kurmatik.net',
    displayFontSize: 120,
    priceFontSize: 130,
    bottomBarScale: 115,
    bottomBarFontSize: 110,
    marginType: 'percent',
    marginBuy: 0,
    marginSell: 0,
    rateOverrides: {},
};

describe('offlineCache.removeMemberPrefs', () => {
    beforeEach(async () => {
        localStorage.clear();
        await offlineCache.clearAll();
    });

    it('kaydedilen üye ayarlarını doğru önekli (kurmatik_cache_v2_) anahtardan tamamen siler', async () => {
        const id = 'member-rollback-test';
        await offlineCache.saveMemberPrefs(id, samplePrefs);
        expect(localStorage.getItem(`kurmatik_cache_v2_member_prefs_${id}`)).not.toBeNull();
        expect(await offlineCache.loadMemberPrefs(id)).toMatchObject({ shopName: 'TEST SARRAFİYE', bottomBarScale: 115 });

        await offlineCache.removeMemberPrefs(id);
        expect(localStorage.getItem(`kurmatik_cache_v2_member_prefs_${id}`)).toBeNull();
        expect(await offlineCache.loadMemberPrefs(id)).toBeNull();
    });
});
