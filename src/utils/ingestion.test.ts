import { describe, it, expect } from 'vitest';
// @ts-expect-error ESM ingestion module imported for verification
import { normalizeRow, normalizeBatch } from '../../ingestion/src/normalize.js';
// @ts-expect-error ESM ingestion module imported for verification
import { Registry } from '../../ingestion/src/registry.js';

describe('Ingestion Veri Doğrulama, Anomali Engelleme ve Bayatlık (Stale) Koruması', () => {
    it('Geçerli ham piyasa verisini doğru kanonik sembole dönüştürür', () => {
        const res = normalizeRow(
            {
                symbol: 'ALTIN',
                bid: '7050.25',
                ask: '7080.50',
                close: '7000.00',
                timestamp_utc: '2026-11-16T08:00:00Z',
                snapshot_mode: false,
            },
            'altinapi-socket'
        );

        expect(res.ok).toBe(true);
        expect(res.quote.symbol).toBe('HAS');
        expect(res.quote.bid).toBe(7050.25);
        expect(res.quote.ask).toBe(7080.50);
        expect(res.quote.is_stale).toBe(false);
    });

    it('Bozuk kotaları (bid > ask, negatif, aşırı makas, sahte tarih, DS_ kopyası) kesinlikle reddeder', () => {
        const nowTs = '2026-11-16T08:00:00Z';
        const batch = [
            { symbol: 'USDTRY', bid: 45, ask: 44, timestamp_utc: nowTs },       // bid > ask
            { symbol: 'EURTRY', bid: 0, ask: 50, timestamp_utc: nowTs },        // sıfır
            { symbol: 'EURTRY', bid: 0.00001, ask: 0.00002, timestamp_utc: nowTs }, // alt-eşik toz değer (STRESS-08)
            { symbol: 'toString', bid: 34, ask: 35, timestamp_utc: nowTs },     // Object.prototype zinciri (STRESS-08)
            { symbol: 'GBPTRY', bid: 30, ask: 55, timestamp_utc: nowTs },       // %45 makas > %5
            { symbol: 'CEYREK_YENI', bid: 5000, ask: 5050, timestamp_utc: '0001-01-01T00:00:00Z' }, // sahte tarih
            { symbol: 'DS_ALTIN', bid: 7000, ask: 7020, timestamp_utc: nowTs }, // DS_ kopyası
        ];

        const { accepted, rejected } = normalizeBatch(batch, 'altinapi-rest');
        expect(accepted.length).toBe(0);
        // DS_ kopyası ve haritada olmayan 'toString' sessizce elenir, diğer 5 anomali raporlanır
        expect(rejected.length).toBe(5);
    });

    it('Registry aşırı fiyat sıçramasını (>%15 flash-crash) reddeder ve bayatlayan veriyi otomatik işaretler', () => {
        const reg = new Registry();
        reg.register('altinapi-socket', 1);
        reg.register('altinapi-rest', 2);

        const baseQuote = {
            symbol: 'HAS',
            bid: 7000,
            ask: 7050,
            source: 'altinapi-socket',
            is_stale: false,
            fetched_at: new Date().toISOString(),
        };

        expect(reg.accept(baseQuote)).toBe(true);

        // %30'luk ani hatalı sıçrama reddedilmeli
        const spikeQuote = { ...baseQuote, bid: 9100, ask: 9200 };
        expect(reg.accept(spikeQuote)).toBe(false);
        expect(reg.latest.get('HAS').ask).toBe(7050);

        // Bayatlama süresini aştığında otomatik is_stale=true işaretlenmeli
        const futureTime = Date.now() + 120_000;
        const markedCount = reg.markAgedQuotesStale(futureTime);
        expect(markedCount).toBe(1);
        expect(reg.latest.get('HAS').is_stale).toBe(true);

        // Hafta sonu / tatil sonrası bayat veri üzerinde 3 ardışık tutarlı kota geldiğinde kilitlenmeden yeni tabanı kabul etmeli
        const mondayOpen = { ...baseQuote, bid: 8300, ask: 8350, is_stale: false };
        expect(reg.accept(mondayOpen)).toBe(false);
        expect(reg.accept(mondayOpen)).toBe(false);
        expect(reg.accept(mondayOpen)).toBe(true);
        expect(reg.latest.get('HAS').ask).toBe(8350);
        expect(reg.latest.get('HAS').is_stale).toBe(false);
    });
});
