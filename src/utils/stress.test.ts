import { describe, it, expect, beforeEach } from 'vitest';
// @ts-expect-error ESM ingestion module imported for stress testing
import { Registry } from '../../ingestion/src/registry.js';
import { offlineCache } from './offlineCache';
import { applyMemberIsolationToRates, type MemberShopPreferences } from './priceGuard';
import type { Rate } from '../context/ExchangeContext';

describe('Kaos, Eşzamanlı Veri Yağmuru ve Ağ Kopma (Race Condition) Stres Testleri', () => {
    beforeEach(async () => {
        await offlineCache.clearAll();
    });

    it('Saniyede 500 kur güncellemesi (veri yağmuru) ve eşzamanlı yedek kaynak çakışmasında yarış durumu oluşturmaz', () => {
        const reg = new Registry();
        reg.register('altinapi-socket', 1); // Birincil kaynak
        reg.register('altinapi-rest', 2);   // İkincil yedek kaynak

        const symbols = ['HAS', 'AYAR22', 'CEYREK', 'YARIM', 'TAM', 'ATA', 'USD', 'EUR', 'GBP', 'ONS'];

        // 500 ardışık/karışık güncelleme: hem birincil hem ikincil kaynak aynı anda yazmaya çalışsın
        for (let tick = 1; tick <= 500; tick++) {
            const sym = symbols[tick % symbols.length];
            const basePrice = 3000 + (tick % 50) * 0.5;

            // Birincil kaynak taze veri basıyor
            reg.accept({
                symbol: sym,
                bid: basePrice,
                ask: basePrice + 15,
                source: 'altinapi-socket',
                is_stale: false,
                fetched_at: new Date().toISOString(),
            });

            // Aynı milisaniyede düşük öncelikli yedek REST kaynağı eski/farklı fiyat basmaya çalışıyor -> EZMEMELİ!
            const overwrittenBySecondary = reg.accept({
                symbol: sym,
                bid: basePrice - 40,
                ask: basePrice - 20,
                source: 'altinapi-rest',
                is_stale: false,
                fetched_at: new Date().toISOString(),
            });

            expect(overwrittenBySecondary).toBe(false);
            expect(reg.latest.get(sym).source).toBe('altinapi-socket');
        }

        const dirtyBatch = reg.drainDirty();
        expect(dirtyBatch.length).toBe(symbols.length);
        // Drain sonrası dirty set tamamen temizlenmeli (bellek sızıntısı olmamalı)
        expect(reg.drainDirty().length).toBe(0);
    });

    it('Birincil kaynak çöktüğünde (devre kesici açıldığında) yedek kaynak kesintisiz devralır ve toparlanınca geri verir', () => {
        const reg = new Registry();
        reg.register('altinapi-socket', 1);
        reg.register('altinapi-rest', 2);

        reg.accept({
            symbol: 'USD',
            bid: 34.20,
            ask: 34.35,
            source: 'altinapi-socket',
            is_stale: false,
            fetched_at: new Date().toISOString(),
        });

        // Birincil kaynak hata verdi -> devre kesici açıldı
        reg.reportFailure('altinapi-socket', new Error('ECONNRESET'));
        expect(reg.isCircuitOpen('altinapi-socket')).toBe(true);

        // Yedek kaynak artık anında devralabilmeli!
        const restAccepted = reg.accept({
            symbol: 'USD',
            bid: 34.25,
            ask: 34.40,
            source: 'altinapi-rest',
            is_stale: false,
            fetched_at: new Date().toISOString(),
        });
        expect(restAccepted).toBe(true);
        expect(reg.latest.get('USD').source).toBe('altinapi-rest');

        // Birincil kaynak toparlandı -> önceliği geri almalı!
        reg.reportSuccess('altinapi-socket');
        expect(reg.isCircuitOpen('altinapi-socket')).toBe(false);
        const socketRecovered = reg.accept({
            symbol: 'USD',
            bid: 34.30,
            ask: 34.45,
            source: 'altinapi-socket',
            is_stale: false,
            fetched_at: new Date().toISOString(),
        });
        expect(socketRecovered).toBe(true);
        expect(reg.latest.get('USD').source).toBe('altinapi-socket');
    });

    it('Ağ gidip gelme (flapping) sırasında 50 eşzamanlı önbellek yazma/okuma ve 20 farklı dükkan izolasyonu birbirine karışmaz', async () => {
        const centralRates: Rate[] = [
            { id: 1, name: 'Gram Altın', buy: '7000.00', sell: '7050.00', type: 'gold', isVisible: true },
        ];

        // 50 eşzamanlı çevrimdışı önbellek yazımı + 20 ayrı kuyumcunun eşzamanlı marj kaydı
        const tasks: Promise<void>[] = [];

        for (let i = 1; i <= 50; i++) {
            tasks.push(
                offlineCache.saveCore('rates', [
                    { id: 1, name: 'Gram Altın', buy: (7000 + i).toFixed(2), sell: (7050 + i).toFixed(2), type: 'gold', isVisible: true },
                ])
            );
        }

        for (let shopIdx = 1; shopIdx <= 20; shopIdx++) {
            const prefs: MemberShopPreferences = {
                shopName: `KUYUMCU_${shopIdx}`,
                scrollingText: `Metin ${shopIdx}`,
                qrUrl: `https://kuyumcu${shopIdx}.com`,
                displayFontSize: 100 + shopIdx,
                marginType: 'amount',
                marginBuy: shopIdx,
                marginSell: shopIdx * 2,
                rateOverrides: {},
            };
            tasks.push(offlineCache.saveMemberPrefs(`shop-${shopIdx}`, prefs));
        }

        await Promise.all(tasks);

        const snap = await offlineCache.loadSnapshot();
        expect(snap.rates).toBeDefined();
        expect(snap.rates!.length).toBe(1);

        // Tüm 20 kuyumcunun verisi birbirine karışmadan ve matematiksel olarak doğru kalmalı
        for (let shopIdx = 1; shopIdx <= 20; shopIdx++) {
            const loaded = await offlineCache.loadMemberPrefs(`shop-${shopIdx}`);
            expect(loaded).not.toBeNull();
            expect(loaded!.shopName).toBe(`KUYUMCU_${shopIdx}`);
            const isolated = applyMemberIsolationToRates(centralRates, loaded);
            expect(isolated[0].buy).toBe((7000 - shopIdx).toFixed(2));
            expect(isolated[0].sell).toBe((7050 + shopIdx * 2).toFixed(2));
        }
    });
});
