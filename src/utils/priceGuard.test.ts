import { describe, it, expect } from 'vitest';
import {
    parseTurkishPrice,
    validateRateRow,
    validateRateList,
    calculateMarginedPrice,
    applyMemberIsolationToRates,
    detectSuspiciousPriceDrops,
    type MemberShopPreferences,
} from './priceGuard';
import type { Rate } from '../context/ExchangeContext';

describe('Price Guard — Sıfır Hata Matematiksel Fiyat Koruması', () => {
    it('Türkçe ve uluslararası sayı formatlarını hatasız ayrıştırır', () => {
        expect(parseTurkishPrice('3076.50')).toBe(3076.5);
        expect(parseTurkishPrice('3.076,50')).toBe(3076.5);
        expect(parseTurkishPrice('₺51.500,00')).toBe(51500);
        expect(parseTurkishPrice('43,7339')).toBe(43.7339);
        expect(parseTurkishPrice(2950)).toBe(2950);
    });

    it('NaN, Infinity, boş ve bozuk metinleri kesinlikle reddeder', () => {
        expect(parseTurkishPrice('')).toBeNull();
        expect(parseTurkishPrice('—')).toBeNull();
        expect(parseTurkishPrice('NaN')).toBeNull();
        expect(parseTurkishPrice(NaN)).toBeNull();
        expect(parseTurkishPrice(Infinity)).toBeNull();
        expect(parseTurkishPrice('300abc')).toBeNull();
        expect(parseTurkishPrice(null)).toBeNull();
        // Yanlış yapıştırılan çift sayı, çift nokta/virgül ve hatalı binlik grupları kesin reddedilmeli
        expect(parseTurkishPrice('34.25 34.35')).toBeNull();
        expect(parseTurkishPrice('3076..50')).toBeNull();
        expect(parseTurkishPrice('34,,25')).toBeNull();
        expect(parseTurkishPrice('1.23.45')).toBeNull();
        // Yuvarlama sonrası 0.00 üreten mikro değerler veritabanı trigger'ına gitmeden engellenmeli
        expect(validateRateRow({ name: 'Mikro', buy: '0.004', sell: '1.00' }).valid).toBe(false);
    });

    it('Alış > Satış (buy > sell), sıfır ve negatif fiyatları kesinlikle engeller', () => {
        expect(validateRateRow({ name: 'Çeyrek Altın', buy: '5200', sell: '5150' }).valid).toBe(false);
        expect(validateRateRow({ name: 'Gram Altın', buy: '0', sell: '3100' }).valid).toBe(false);
        expect(validateRateRow({ name: 'Dolar', buy: '-34.20', sell: '34.50' }).valid).toBe(false);
        expect(validateRateRow({ name: 'Euro', buy: 'abc', sell: '37.00' }).valid).toBe(false);

        const ok = validateRateRow({ name: 'Gram Altın', buy: '3.076,00', sell: '3.082,50' });
        expect(ok.valid).toBe(true);
        expect(ok.formattedBuy).toBe('3076.00');
        expect(ok.formattedSell).toBe('3082.50');
    });

    it('Toplu kur listesinde tek bir hatalı satır bile varsa tüm kaydı durdurur', () => {
        const batch: Rate[] = [
            { id: 1, name: 'Gram Altın', buy: '3076.00', sell: '3082.00', type: 'gold' },
            { id: 2, name: 'Çeyrek Altın', buy: '5300.00', sell: '5150.00', type: 'gold' }, // Hatalı: buy > sell
        ];
        const res = validateRateList(batch);
        expect(res.valid).toBe(false);
        expect(res.errors.length).toBe(1);
        expect(res.errors[0]).toContain('Çeyrek Altın');
    });

    it('Marj hesaplamasında makas tersine dönerse veya negatif olursa engeller', () => {
        const good = calculateMarginedPrice(3000, 3050, 'amount', 20, 30);
        expect(good.valid).toBe(true);
        expect(good.buy).toBe(2980);
        expect(good.sell).toBe(3080);

        // Alışı +100 yukarı iterse (buy = 3100 > sell = 3050) -> reddedilmeli
        const inverted = calculateMarginedPrice(3000, 3050, 'amount', -100, 0);
        expect(inverted.valid).toBe(false);

        // Küçük dövizde büyük TL marjı sıfırın altına düşürürse -> reddedilmeli
        const negative = calculateMarginedPrice(34.25, 34.50, 'amount', 40, 1);
        expect(negative.valid).toBe(false);
    });

    it('Kiracı (Multi-Tenant) izolasyonu: Üye marjı yalnızca kendi kopyasını etkiler, merkez kurları bozmaz', () => {
        const centralRates: Rate[] = [
            { id: 1, name: 'Gram Altın', buy: '3000.00', sell: '3100.00', type: 'gold', isVisible: true },
            { id: 2, name: 'Amerikan Doları', buy: '34.00', sell: '35.00', type: 'currency', isVisible: true },
        ];

        const jewelerAPrefs: MemberShopPreferences = {
            shopName: 'ALİ KUYUMCULUK',
            scrollingText: 'Ali Kuyumculuk Özel Vitrin',
            qrUrl: 'https://instagram.com/alikuyumculuk',
            displayFontSize: 115,
            marginType: 'percent',
            marginBuy: 1,  // Alış %1 aşağı -> 2970.00
            marginSell: 2, // Satış %2 yukarı -> 3162.00
            rateOverrides: {},
        };

        const jewelerARates = applyMemberIsolationToRates(centralRates, jewelerAPrefs);

        // Kuyumcu A kendi marjlı fiyatını görür
        expect(jewelerARates[0].buy).toBe('2970.00');
        expect(jewelerARates[0].sell).toBe('3162.00');

        // Merkez kurlar kesinlikle değişmeden kalır!
        expect(centralRates[0].buy).toBe('3000.00');
        expect(centralRates[0].sell).toBe('3100.00');
    });

    it('STRESS-08: Tekil Türkçe binlik noktasını (51.500 -> 51.50 TL tuzağı) ve >%50 ani fiyat düşüşünü yakalar', () => {
        const prev: Rate[] = [
            { id: 1, name: 'Tam Altın', buy: '50500.00', sell: '51500.00', type: 'gold' },
        ];
        const dotTrap: Rate[] = [
            { id: 1, name: 'Tam Altın', buy: '50.500', sell: '51.500', type: 'gold' },
        ];
        const warnings1 = detectSuspiciousPriceDrops(dotTrap, prev);
        expect(warnings1.length).toBe(1);
        expect(warnings1[0]).toContain('51.500');

        const missingZero: Rate[] = [
            { id: 1, name: 'Tam Altın', buy: '5050', sell: '5150', type: 'gold' },
        ];
        const warnings2 = detectSuspiciousPriceDrops(missingZero, prev);
        expect(warnings2.length).toBe(1);
        expect(warnings2[0]).toContain('%50');
    });
});
