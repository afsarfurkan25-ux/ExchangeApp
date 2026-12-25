import { describe, it, expect } from 'vitest';
// @ts-expect-error ESM ingestion module imported for verification
import { normalizeRow, normalizeBatch } from '../../ingestion/src/normalize.js';
// @ts-expect-error ESM ingestion module imported for verification
import { Registry } from '../../ingestion/src/registry.js';
// @ts-expect-error ESM ingestion module imported for verification
import { applyCalibrationMarkup, parseTrNumber, salvageTruncgilPayload } from '../../ingestion/src/sources/kapalicarsiHasOns.js';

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

    it('Truncgil v3 today.json akışı 6917. baytta yarım kesilse bile USD, ons ve gram-has-altin kotalarını eksiksiz kurtarır', () => {
        const truncatedJson = [
            '{"Update_Date":"2026-12-24 23:15:01",',
            '"USD":{"Buying":"51,10","Type":"Currency","Selling":"51,65","Change":"%0,25"},',
            '"EUR":{"Buying":"54,80","Type":"Currency","Selling":"55,20","Change":"%-0,10"},',
            '"ons":{"Buying":"3.642,10","Type":"Gold","Selling":"3.643,50","Change":"%0,42"},',
            '"gram-has-altin":{"Buying":"6.018,40","Type":"Gold","Selling":"6.024,90","Change":"%0,68"},',
            '"gumus":{"Buying":"62,15","Type":"Gold","Selling":"63,4', // <-- tam 6917. baytta kesilmiş bozuk kuyruk!
        ].join('');

        const salvaged = salvageTruncgilPayload(truncatedJson);
        expect(salvaged).not.toBeNull();
        expect(salvaged.USD.Selling).toBe('51,65');
        expect(salvaged.ons.Selling).toBe('3.643,50');
        expect(salvaged['gram-has-altin'].Buying).toBe('6.018,40');
        expect(salvaged['gram-has-altin'].Selling).toBe('6.024,90');
    });

    it('parseTrNumber virgüllü, noktalı ve binlik nokta gruplu Türkçe tam sayıları hatasız ayrıştırır', () => {
        expect(parseTrNumber('6.018,40')).toBe(6018.4);
        expect(parseTrNumber('51,65')).toBe(51.65);
        expect(parseTrNumber('3645.45')).toBe(3645.45);
        expect(parseTrNumber('6.025')).toBe(6025);
        expect(parseTrNumber('109.980')).toBe(109980);
    });

    it('applyCalibrationMarkup Harem Altın kalibrasyon yüzdesini uygular ve ters makas (bid > ask) oluşumunu engeller', () => {
        const matched = applyCalibrationMarkup(6034.43, 6035.52, 0.2708, 0.8473);
        expect(matched.bid).toBe(6050.77);
        expect(matched.ask).toBe(6086.66);

        // Sıfır marjda fiyatı korur
        const raw = applyCalibrationMarkup(3636.14, 3636.65, 0, 0);
        expect(raw).toEqual({ bid: 3636.14, ask: 3636.65 });

        // Alış marjı aşırı yükselirse ters makas (bid > ask) asla üretmez
        const clamped = applyCalibrationMarkup(6000, 6010, 5, 0);
        expect(clamped.bid).toBeLessThanOrEqual(clamped.ask);

        // v3/v4 HAS (0.995 milyem) yedeğinden 1000 milyem normalizasyonu + aynı kalibrasyon -> birebir aynı Harem fiyatı
        const normalizedBid = Number((6004.26 / 0.995).toFixed(2));
        const normalizedAsk = Number((6005.34 / 0.995).toFixed(2));
        const fromFallback = applyCalibrationMarkup(normalizedBid, normalizedAsk, 0.2708, 0.8473);
        expect(fromFallback.bid).toBe(6050.77);
        expect(fromFallback.ask).toBe(6086.66);
    });
});
