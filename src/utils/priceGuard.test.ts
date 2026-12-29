import { describe, it, expect } from 'vitest';
import {
    parseTurkishPrice,
    formatDisplayPrice,
    validateRateRow,
    validateRateList,
    validateTickerItemValue,
    calculateMarginedPrice,
    applyMemberIsolationToRates,
    applyZeroMarginHasOnsOverlay,
    detectSuspiciousPriceDrops,
    DEFAULT_QR_URL,
    normalizeQrUrl,
    isDefaultQrUrl,
    roundHalfUp,
    clampDisplayFontSize,
    clampPriceFontSize,
    clampBottomBarScale,
    clampBottomBarFontSize,
    DEFAULT_PRICE_FONT_SIZE,
    DEFAULT_BOTTOM_BAR_SCALE,
    DEFAULT_BOTTOM_BAR_FONT_SIZE,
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

    it('Satış fiyatı boş / null bırakıldığında (yalnızca alışlı ürün) kayda izin verir, bozuk metni yine reddeder', () => {
        const emptySell = validateRateRow({ name: '18 Ayar', buy: '3900', sell: '' });
        expect(emptySell.valid).toBe(true);
        expect(emptySell.formattedBuy).toBe('3900.00');
        expect(emptySell.formattedSell).toBe('');

        const nullSell = validateRateRow({ name: '14 Ayar', buy: '3300,50', sell: null });
        expect(nullSell.valid).toBe(true);
        expect(nullSell.formattedBuy).toBe('3300.50');
        expect(nullSell.formattedSell).toBe('');

        expect(validateRateRow({ name: '18 Ayar', buy: '3900', sell: 'abc' }).valid).toBe(false);
        expect(validateRateRow({ name: '18 Ayar', buy: '3900', sell: '3800' }).valid).toBe(false);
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

    it('STRESS-08 & Madde 7: Kuyumcu binlik nokta gösterimini (97.500 -> 97500) doğru okur, .00 ondalıklarını kaldırır ve >%50 ani fiyat düşüşünü yakalar', () => {
        expect(parseTurkishPrice('97.500')).toBe(97500);
        expect(parseTurkishPrice('5.950')).toBe(5950);
        expect(parseTurkishPrice('100.500')).toBe(100500);
        expect(parseTurkishPrice('51.75')).toBe(51.75);
        expect(formatDisplayPrice('97500.00')).toBe('97.500');
        expect(formatDisplayPrice('5950.00')).toBe('5.950');
        expect(formatDisplayPrice('34.25')).toBe('34,25');

        const prev: Rate[] = [
            { id: 1, name: 'Tam Altın', buy: '50500.00', sell: '51500.00', type: 'gold' },
        ];
        const dotInput: Rate[] = [
            { id: 1, name: 'Tam Altın', buy: '50.500', sell: '51.500', type: 'gold' },
        ];
        const warnings1 = detectSuspiciousPriceDrops(dotInput, prev);
        expect(warnings1.length).toBe(0);

        const missingZero: Rate[] = [
            { id: 1, name: 'Tam Altın', buy: '5050', sell: '5150', type: 'gold' },
        ];
        const warnings2 = detectSuspiciousPriceDrops(missingZero, prev);
        expect(warnings2.length).toBe(1);
        expect(warnings2[0]).toContain('%50');

        // Dövizde virgül yerine noktalı 3 hane ("34.125" -> 34125 TL) yazım hatasında >5x sıçrama uyarısı
        const prevFx: Rate[] = [
            { id: 2, name: 'Amerikan Doları', buy: '34.10', sell: '34.50', type: 'currency' },
        ];
        const accidentalThousandFx: Rate[] = [
            { id: 2, name: 'Amerikan Doları', buy: '34.125', sell: '34.500', type: 'currency' },
        ];
        const spikeWarnings = detectSuspiciousPriceDrops(accidentalThousandFx, prevFx);
        expect(spikeWarnings.length).toBe(1);
        expect(spikeWarnings[0]).toContain('5 kattan fazla');

        // Alt bantta 0 değeri pozitif sayı kuralıyla reddedilmeli
        expect(validateTickerItemValue({ name: 'Gram Altın', value: '0' }).valid).toBe(false);
    });

    it('HAS ALTIN ve ONS kurlarına üye marjı olsa bile kesinlikle %0 marj uygulanır, manuel perakende ürünler korunur', () => {
        const baseRates: Rate[] = [
            { id: 1, name: '24 Ayar (Has) Gram', buy: '5900.00', sell: '6250.00', type: 'gold', isManual: true, liveSymbol: 'HAS', isVisible: true },
            { id: 2, name: 'HAS ALTIN', buy: '5800.00', sell: '5810.00', type: 'gold', isManual: false, liveSymbol: 'HAS', isVisible: true },
            { id: 3, name: 'ONS', buy: '3500.00', sell: '3505.00', type: 'gold', isManual: false, liveSymbol: 'ONS', isVisible: true },
            { id: 4, name: 'Çeyrek Altın', buy: '9750.00', sell: '10150.00', type: 'gold', isManual: true, liveSymbol: 'CEYREK', isVisible: true },
        ];

        const memberPrefs: MemberShopPreferences = {
            shopName: 'TEST SARRAFİYE',
            scrollingText: '',
            qrUrl: '',
            displayFontSize: 100,
            marginType: 'percent',
            marginBuy: 2,
            marginSell: 3,
            rateOverrides: {},
        };

        const liveQuotes = [
            { symbol: 'HAS', bid: 5973.54, ask: 5974.33, change_pct: 0.2, is_stale: false },
            { symbol: 'ONS', bid: 3615.22, ask: 3615.72, change_pct: -0.08, is_stale: false },
        ];

        const memberAdjusted = applyMemberIsolationToRates(baseRates, memberPrefs);
        const finalDisplay = applyZeroMarginHasOnsOverlay(memberAdjusted, liveQuotes, false);

        // Manuel perakende "24 Ayar (Has) Gram" canlı HAS verisiyle ezilmez (üye marjını korur)
        expect(finalDisplay[0].buy).toBe('5782.00');
        expect(finalDisplay[0].sell).toBe('6437.50');

        // HAS ALTIN ve ONS kesinlikle %0 marj ile birebir canlı piyasa alış/satış değerini alır
        expect(finalDisplay[1].buy).toBe('5973.54');
        expect(finalDisplay[1].sell).toBe('5974.33');
        expect(finalDisplay[1].change).toBe('0.20');

        expect(finalDisplay[2].buy).toBe('3615.22');
        expect(finalDisplay[2].sell).toBe('3615.72');
        expect(finalDisplay[2].change).toBe('-0.08');
    });

    it('Alt bant USD ve EURO için alış-satış aralığını (51,00 - 51,75) doğrular ve ters makası (52 - 51) reddeder', () => {
        const okUsd = validateTickerItemValue({ name: 'USD/TRY', value: '51,00 - 51,75' });
        expect(okUsd.valid).toBe(true);
        expect(okUsd.formattedValue).toBe('51.00 - 51.75');

        const invertedEur = validateTickerItemValue({ name: 'EUR/TRY', value: '55,50 - 55,10' });
        expect(invertedEur.valid).toBe(false);
    });

    it('QR Kod adresi boş bırakıldığında tüm kullanıcılar için varsayılan https://www.kurmatik.net döner; manuel girilen özel linkleri (şemasız alan adı dahil) korur ve zararlı şemaları engeller', () => {
        expect(normalizeQrUrl('')).toBe(DEFAULT_QR_URL);
        expect(normalizeQrUrl(null)).toBe(DEFAULT_QR_URL);
        expect(normalizeQrUrl('www.kurmatik.net')).toBe('https://www.kurmatik.net');
        expect(isDefaultQrUrl('www.kurmatik.net')).toBe(true);
        expect(normalizeQrUrl('www.instagram.com/dukkanadi')).toBe('https://www.instagram.com/dukkanadi');
        expect(normalizeQrUrl('https://instagram.com/dukkanadi')).toBe('https://instagram.com/dukkanadi');
        expect(isDefaultQrUrl('https://instagram.com/dukkanadi')).toBe(false);
        expect(normalizeQrUrl('javascript:alert(1)')).toBe(DEFAULT_QR_URL);
    });

    it('IEEE-754 sınır değerlerinde roundHalfUp (35.855 -> 35.86), boş ürün adı engeli ve displayFontSize (70..220) kısıtlaması sıfır hatayla çalışır', () => {
        expect(roundHalfUp(35.855, 2)).toBe(35.86);
        expect(roundHalfUp(1.005, 2)).toBe(1.01);
        expect(roundHalfUp(97500.004, 2)).toBe(97500);
        expect(validateRateRow({ name: '', buy: '5900', sell: '6200' }).valid).toBe(false);
        expect(validateRateRow({ name: '   ', buy: '5900', sell: '6200' }).valid).toBe(false);
        expect(clampDisplayFontSize(50)).toBe(70);
        expect(clampDisplayFontSize(200)).toBe(200);
        expect(clampDisplayFontSize(250)).toBe(220);
        expect(clampDisplayFontSize(105)).toBe(105);
        expect(clampDisplayFontSize(null)).toBe(100);
        expect(clampDisplayFontSize('')).toBe(100);
        expect(clampPriceFontSize(undefined)).toBe(DEFAULT_PRICE_FONT_SIZE);
        expect(clampPriceFontSize(null)).toBe(DEFAULT_PRICE_FONT_SIZE);
        expect(clampPriceFontSize('')).toBe(DEFAULT_PRICE_FONT_SIZE);
        expect(clampPriceFontSize(40)).toBe(70);
        expect(clampPriceFontSize(220)).toBe(160);
        expect(clampPriceFontSize(145)).toBe(145);
        expect(clampBottomBarScale(undefined)).toBe(DEFAULT_BOTTOM_BAR_SCALE);
        expect(clampBottomBarScale(null)).toBe(DEFAULT_BOTTOM_BAR_SCALE);
        expect(clampBottomBarScale('')).toBe(DEFAULT_BOTTOM_BAR_SCALE);
        expect(clampBottomBarScale(50)).toBe(70);
        expect(clampBottomBarScale(250)).toBe(200);
        expect(clampBottomBarScale(135)).toBe(135);
        expect(clampBottomBarFontSize(undefined)).toBe(DEFAULT_BOTTOM_BAR_FONT_SIZE);
        expect(clampBottomBarFontSize(null)).toBe(DEFAULT_BOTTOM_BAR_FONT_SIZE);
        expect(clampBottomBarFontSize('')).toBe(DEFAULT_BOTTOM_BAR_FONT_SIZE);
        expect(clampBottomBarFontSize(50)).toBe(70);
        expect(clampBottomBarFontSize(250)).toBe(200);
        expect(clampBottomBarFontSize(140)).toBe(140);
    });
});
