import type { Rate } from '../context/ExchangeContext';

export const DEFAULT_RIGHT_PANEL_WIDTH = 25;
export const DEFAULT_PRODUCT_COL_WIDTH = 36;
export const DEFAULT_BOTTOM_BAR_SCALE = 100;
export const DEFAULT_BOTTOM_BAR_FONT_SIZE = 100;
export const DEFAULT_QR_URL = 'https://www.kurmatik.net';

export function normalizeQrUrl(raw: string | null | undefined, fallbackToDefault = true): string {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) {
        return fallbackToDefault ? DEFAULT_QR_URL : '';
    }
    if (/\s/.test(trimmed)) {
        return fallbackToDefault ? DEFAULT_QR_URL : '';
    }
    if (/^https?:\/\/[^\s]+$/i.test(trimmed)) {
        return trimmed;
    }
    // javascript:, data:, vbscript: gibi zararlı şemaları kesin engelle (SEC-09)
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
        return fallbackToDefault ? DEFAULT_QR_URL : '';
    }
    // Şemasız alan adı girilmişse (örn. "www.kurmatik.net" veya "instagram.com/dukkan") otomatik https:// ekle
    if (/^[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,}(\/[^\s]*)?$/.test(trimmed)) {
        return `https://${trimmed}`;
    }
    return fallbackToDefault ? DEFAULT_QR_URL : '';
}

export function isDefaultQrUrl(raw: string | null | undefined): boolean {
    const norm = normalizeQrUrl(raw, true).replace(/\/+$/, '').toLowerCase();
    return norm === 'https://www.kurmatik.net' || norm === 'https://kurmatik.net' || norm === 'http://www.kurmatik.net' || norm === 'http://kurmatik.net';
}

function toFiniteNumberOrNull(val: unknown): number | null {
    if (val === null || val === undefined) return null;
    if (typeof val === 'string' && val.trim() === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
}

export function clampRightPanelWidth(val: unknown): number {
    const n = toFiniteNumberOrNull(val);
    if (n === null) return DEFAULT_RIGHT_PANEL_WIDTH;
    return Math.min(38, Math.max(15, Math.round(n * 2) / 2));
}

export function clampProductColWidth(val: unknown): number {
    const n = toFiniteNumberOrNull(val);
    if (n === null) return DEFAULT_PRODUCT_COL_WIDTH;
    return Math.min(55, Math.max(26, Math.round(n * 2) / 2));
}

export function clampBottomBarScale(val: unknown): number {
    const n = toFiniteNumberOrNull(val);
    if (n === null) return DEFAULT_BOTTOM_BAR_SCALE;
    return Math.min(200, Math.max(70, Math.round(n)));
}

export function clampBottomBarFontSize(val: unknown): number {
    const n = toFiniteNumberOrNull(val);
    if (n === null) return DEFAULT_BOTTOM_BAR_FONT_SIZE;
    return Math.min(200, Math.max(70, Math.round(n)));
}

export const DEFAULT_PRICE_FONT_SIZE = 125;

export function clampDisplayFontSize(val: unknown): number {
    const n = toFiniteNumberOrNull(val);
    if (n === null) return 100;
    return Math.min(220, Math.max(70, Math.round(n)));
}

export function clampPriceFontSize(val: unknown): number {
    const n = toFiniteNumberOrNull(val);
    if (n === null) return DEFAULT_PRICE_FONT_SIZE;
    return Math.min(160, Math.max(70, Math.round(n)));
}

export interface MemberRateOverride {
    customBuy?: string | null;
    customSell?: string | null;
    isVisible?: boolean;
}

export interface MemberShopPreferences {
    shopName: string;
    scrollingText: string;
    qrUrl: string;
    displayFontSize: number;
    priceFontSize?: number;
    bottomBarScale?: number;
    bottomBarFontSize?: number;
    marginType: 'percent' | 'amount';
    marginBuy: number;
    marginSell: number;
    rateOverrides: Record<string, MemberRateOverride>;
}

export function isEmptySellValue(val: string | number | null | undefined): boolean {
    if (val === null || val === undefined) return true;
    const str = String(val).trim();
    return str === '' || str === '-' || str === '—';
}

export function isStaticUsdOrEurTickerItem(item: { name?: string | null; liveSymbol?: string | null }): boolean {
    const upperSym = (item.liveSymbol || '').trim().toUpperCase();
    if (upperSym === 'USD' || upperSym === 'EUR') return true;
    const cleanedName = (item.name || '')
        .trim()
        .toLocaleUpperCase('tr-TR')
        .replace(/[/_().-]/g, ' ');
    return /\b(USD|EUR|EURO|DOLAR|DOLARI)\b/.test(cleanedName);
}

/**
 * Alt bant USD / EURO alış-satış metnini ("51.00 - 51.75" veya "51,00 / 51,75")
 * düzenleme kutuları için { buy, sell } parçalarına ayırır.
 */
export function splitTickerBuySellValue(rawVal: string | null | undefined): { buy: string; sell: string } {
    const raw = String(rawVal ?? '');
    if (raw.includes('|')) {
        const [b = '', s = ''] = raw.split('|');
        return { buy: b.trim(), sell: s.trim() };
    }
    const dashMatch = raw.match(/^(.*?)\s+[-/]\s+(.*)$/) || raw.match(/^([^-/]+)[-/]([^-/]*)$/);
    if (dashMatch) {
        return { buy: dashMatch[1].trim(), sell: dashMatch[2].trim() };
    }
    return { buy: raw.trim(), sell: '' };
}

export function joinTickerBuySellValue(buy: string, sell: string): string {
    const b = buy.trim();
    const s = sell.trim();
    if (!b && !s) return '';
    if (b && !s) return `${b} | `;
    return `${b} - ${s}`;
}

export function validateTickerItemValue(
    item: { name?: string | null; value?: string | null; liveSymbol?: string | null }
): { valid: boolean; formattedValue?: string; error?: string } {
    const label = item.name?.trim() || 'Alt bant öğesi';
    const raw = String(item.value ?? '').trim();

    if (isStaticUsdOrEurTickerItem(item)) {
        const { buy, sell } = splitTickerBuySellValue(raw);
        const buyNum = parseTurkishPrice(buy);
        if (buyNum === null || buyNum <= 0) {
            return { valid: false, error: `"${label}" alış fiyatı geçerli bir pozitif sayı olmalıdır (${buy || 'boş'}).` };
        }
        const rBuy = roundHalfUp(buyNum, 2);
        if (rBuy <= 0) {
            return { valid: false, error: `"${label}" alış fiyatı en az 0.01 olmalıdır.` };
        }

        if (!sell || sell === '-' || sell === '—') {
            return { valid: true, formattedValue: rBuy.toFixed(2) };
        }

        const sellNum = parseTurkishPrice(sell);
        if (sellNum === null || sellNum <= 0) {
            return { valid: false, error: `"${label}" satış fiyatı geçerli bir pozitif sayı olmalıdır (${sell}).` };
        }
        const rSell = roundHalfUp(sellNum, 2);
        if (rSell <= 0) {
            return { valid: false, error: `"${label}" satış fiyatı en az 0.01 olmalıdır.` };
        }
        if (buyNum > sellNum || rBuy > rSell) {
            return {
                valid: false,
                error: `"${label}" alış fiyatı (${rBuy.toFixed(2)}) satış fiyatından (${rSell.toFixed(2)}) büyük olamaz!`,
            };
        }
        return {
            valid: true,
            formattedValue: `${rBuy.toFixed(2)} - ${rSell.toFixed(2)}`,
        };
    }

    const single = parseTurkishPrice(raw);
    if (single === null || single <= 0) {
        return { valid: false, error: `"${label}" alt bant değeri geçerli bir pozitif sayı olmalıdır (${raw}).` };
    }
    return { valid: true, formattedValue: raw };
}

/**
 * Safely parses Turkish ("3.076,50" or "34,25") and standard ("3076.50" or "1,234.56") price inputs.
 * Rejects internal spaces ("34.25 34.35"), double-dot/comma typos ("3076..50", "34,,25"),
 * malformed thousand groups ("1.23.45"), NaN, Infinity, or non-numeric strings.
 */
export function parseTurkishPrice(val: string | number | null | undefined): number | null {
    if (val === null || val === undefined) return null;
    if (typeof val === 'number') {
        return Number.isFinite(val) ? val : null;
    }

    // Yalnızca baş/sondaki para birimi ve boşlukları temizle; rakamlar arasındaki boşluğu ("34.25 34.35") birleştirme!
    let str = String(val).trim().replace(/^[₺$€£%\s]+|[₺$€£%\s]+$/g, '');
    if (!str || str === '-' || str === '—') return null;
    if (/\s/.test(str)) return null;

    const lastDot = str.lastIndexOf('.');
    const lastComma = str.lastIndexOf(',');

    if (lastDot !== -1 && lastComma !== -1) {
        if (lastComma > lastDot) {
            // Turkish format: 1.234,56 -> binlik noktalar tam 3'erli grup olmalı
            if (!/^[+-]?\d{1,3}(\.\d{3})+(,\d+)?$/.test(str)) return null;
            str = str.replace(/\./g, '').replace(',', '.');
        } else {
            // US format: 1,234.56 -> binlik virgüller tam 3'erli grup olmalı
            if (!/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(str)) return null;
            str = str.replace(/,/g, '');
        }
    } else if (lastComma !== -1) {
        const commaCount = (str.match(/,/g) || []).length;
        if (commaCount === 1) {
            str = str.replace(',', '.');
        } else {
            if (!/^[+-]?\d{1,3}(,\d{3})+$/.test(str)) return null;
            str = str.replace(/,/g, '');
        }
    } else if (lastDot !== -1) {
        const dotCount = (str.match(/\./g) || []).length;
        if (dotCount === 1) {
            // Kuyumcu binlik nokta gösterimi: "5.950", "97.500", "100.500" -> noktadan sonra tam 3 rakam (ve başta 0. yok)
            if (/^[+-]?[1-9]\d{0,2}\.\d{3}$/.test(str)) {
                str = str.replace('.', '');
            }
        } else if (dotCount > 1) {
            if (!/^[+-]?\d{1,3}(\.\d{3})+$/.test(str)) return null;
            str = str.replace(/\./g, '');
        }
    }

    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(str)) {
        return null;
    }

    const parsed = Number(str);
    return Number.isFinite(parsed) ? parsed : null;
}

export function roundHalfUp(num: number, decimals = 2): number {
    if (!Number.isFinite(num) || num === 0) return 0;
    const factor = 10 ** decimals;
    const scaled = Number((Math.abs(num) * factor).toPrecision(15));
    return Math.sign(num) * (Math.round(scaled) / factor);
}

export function formatSafePrice(num: number, decimals = 2): string {
    if (!Number.isFinite(num) || num <= 0) {
        throw new Error(`Geçersiz fiyat değeri: ${num}`);
    }
    const rounded = roundHalfUp(num, decimals);
    if (rounded <= 0) {
        throw new Error(`Yuvarlama sonrası sıfır fiyat: ${num}`);
    }
    return rounded.toFixed(decimals);
}

/**
 * Vitrin ve Fiyat Yönetimi için Türkçe binlik noktalı fiyat formatlayıcı:
 * - Tam sayılarda sağdaki .00 kısmını tamamen kaldırır ve binlik nokta koyar ("97500.00" -> "97.500", "5950.00" -> "5.950")
 * - Kuruşlu değerlerde virgüllü kuruşu korur ("34.25" -> "34,25", "6024.51" -> "6.024,51")
 */
export function formatDisplayPrice(val: string | number | null | undefined): string {
    if (isEmptySellValue(val)) return '';
    const num = parseTurkishPrice(val);
    if (num === null || !Number.isFinite(num) || num <= 0) {
        return String(val ?? '').trim();
    }
    const rounded = roundHalfUp(num, 2);
    const [intPart, decPart] = rounded.toFixed(2).split('.');
    const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return decPart === '00' ? groupedInt : `${groupedInt},${decPart}`;
}

export function formatRatesForEditor(list: Rate[]): Rate[] {
    return list.map((r) => ({
        ...r,
        buy: formatDisplayPrice(r.buy),
        sell: isEmptySellValue(r.sell) ? '' : formatDisplayPrice(r.sell),
    }));
}

/**
 * STRESS-08: Eksik sıfır ("51500" yerine "5150") nedeniyle >%50 ani fiyat çöküşünü yakalar.
 * Not: "97.500" şeklindeki tekil binlik noktalar artık parseTurkishPrice tarafından doğrudan 97500 olarak okunur.
 */
export function detectSuspiciousPriceDrops(
    nextRates: Array<Pick<Rate, 'id' | 'name' | 'buy' | 'sell'>>,
    prevRates: Array<Pick<Rate, 'id' | 'name' | 'buy' | 'sell'>> = []
): string[] {
    const warnings: string[] = [];

    for (const row of nextRates) {
        const label = row.name?.trim() || 'İsimsiz Ürün';
        const rawBuy = String(row.buy ?? '').trim();
        const rawSell = String(row.sell ?? '').trim();
        const prev = prevRates.find((p) => (row.id !== undefined && p.id === row.id) || p.name === row.name);

        if (prev) {
            const oldSell = parseTurkishPrice(prev.sell);
            const newSell = parseTurkishPrice(rawSell);
            const oldBuy = parseTurkishPrice(prev.buy);
            const newBuy = parseTurkishPrice(rawBuy);
            if (oldSell !== null && newSell !== null && oldSell >= 10 && newSell < oldSell * 0.5) {
                warnings.push(
                    `"${label}" satış fiyatı ${oldSell.toFixed(2)} TL değerinden ${newSell.toFixed(2)} TL değerine (%50'den fazla) düşüyor!`
                );
            } else if (oldBuy !== null && newBuy !== null && oldBuy >= 10 && newBuy < oldBuy * 0.5) {
                warnings.push(
                    `"${label}" alış fiyatı ${oldBuy.toFixed(2)} TL değerinden ${newBuy.toFixed(2)} TL değerine (%50'den fazla) düşüyor!`
                );
            } else if (oldSell !== null && newSell !== null && oldSell >= 1 && newSell > oldSell * 5) {
                warnings.push(
                    `"${label}" satış fiyatı ${oldSell.toFixed(2)} TL değerinden ${newSell.toFixed(2)} TL değerine (5 kattan fazla) sıçrıyor!`
                );
            } else if (oldBuy !== null && newBuy !== null && oldBuy >= 1 && newBuy > oldBuy * 5) {
                warnings.push(
                    `"${label}" alış fiyatı ${oldBuy.toFixed(2)} TL değerinden ${newBuy.toFixed(2)} TL değerine (5 kattan fazla) sıçrıyor!`
                );
            }
        }
    }

    return warnings;
}

export interface RateValidationResult {
    valid: boolean;
    buyNum?: number;
    sellNum?: number;
    formattedBuy?: string;
    formattedSell?: string;
    error?: string;
}

/**
 * Zero-error mathematical guard for a single rate row (pre- AND post-rounding):
 * - Rejects NaN, Infinity, <= 0 on buy (including sub-cent "0.004" rounding to "0.00")
 * - Allows sell to be empty / null (e.g. 18K / 14K scrap buy-only items); when sell IS provided, enforces > 0 and buy <= sell
 */
export function validateRateRow(rate: { name: string; buy: string | number; sell?: string | number | null }): RateValidationResult {
    const trimmedName = typeof rate.name === 'string' ? rate.name.trim() : '';
    if (!trimmedName) {
        return { valid: false, error: 'Ürün adı boş bırakılamaz.' };
    }
    const label = trimmedName;
    const buyNum = parseTurkishPrice(rate.buy);

    if (buyNum === null || !Number.isFinite(buyNum)) {
        return { valid: false, error: `"${label}" için alış fiyatı geçerli bir sayı değil (${rate.buy}).` };
    }
    if (buyNum <= 0) {
        return { valid: false, error: `"${label}" alış fiyatı sıfır veya negatif olamaz (${buyNum}).` };
    }

    const roundedBuy = roundHalfUp(buyNum, 2);
    if (roundedBuy <= 0) {
        return { valid: false, error: `"${label}" alış fiyatı en az 0.01 olmalıdır.` };
    }

    // Satış fiyatı boş / null bırakılmışsa (yalnızca alış fiyatı olan ürünler)
    if (isEmptySellValue(rate.sell)) {
        return {
            valid: true,
            buyNum: roundedBuy,
            sellNum: undefined,
            formattedBuy: roundedBuy.toFixed(2),
            formattedSell: '',
        };
    }

    const sellNum = parseTurkishPrice(rate.sell);
    if (sellNum === null || !Number.isFinite(sellNum)) {
        return { valid: false, error: `"${label}" için satış fiyatı geçerli bir sayı değil veya boş bırakılmalıdır (${rate.sell}).` };
    }
    if (sellNum <= 0) {
        return { valid: false, error: `"${label}" satış fiyatı sıfır veya negatif olamaz (${sellNum}).` };
    }

    const roundedSell = roundHalfUp(sellNum, 2);
    if (roundedSell <= 0) {
        return { valid: false, error: `"${label}" satış fiyatı en az 0.01 olmalıdır.` };
    }
    if (buyNum > sellNum || roundedBuy > roundedSell) {
        return {
            valid: false,
            error: `"${label}" için alış fiyatı (${roundedBuy.toFixed(2)}) satış fiyatından (${roundedSell.toFixed(2)}) büyük olamaz!`,
        };
    }

    return {
        valid: true,
        buyNum: roundedBuy,
        sellNum: roundedSell,
        formattedBuy: roundedBuy.toFixed(2),
        formattedSell: roundedSell.toFixed(2),
    };
}

export function validateRateList(rates: Rate[]): { valid: boolean; sanitized: Rate[]; errors: string[] } {
    const errors: string[] = [];
    const sanitized: Rate[] = [];

    for (const r of rates) {
        if (!r.name || !r.name.trim()) {
            errors.push('Ürün adı boş bırakılamaz.');
            continue;
        }
        const check = validateRateRow(r);
        if (!check.valid) {
            errors.push(check.error!);
        } else {
            sanitized.push({
                ...r,
                name: r.name.trim(),
                buy: check.formattedBuy!,
                sell: check.formattedSell!,
            });
        }
    }

    return {
        valid: errors.length === 0,
        sanitized: errors.length === 0 ? sanitized : rates,
        errors,
    };
}

export function calculateMarginedPrice(
    bid: number,
    ask: number,
    marginType: 'percent' | 'amount',
    marginBuy: number,
    marginSell: number
): { valid: boolean; buy?: number; sell?: number; error?: string } {
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) {
        return { valid: false, error: 'Ham piyasa kotası geçersiz.' };
    }
    if (!Number.isFinite(marginBuy) || !Number.isFinite(marginSell)) {
        return { valid: false, error: 'Marj değerleri sayısal olmalıdır.' };
    }

    const buy = marginType === 'amount'
        ? bid - marginBuy
        : bid * (1 - marginBuy / 100);
    const sell = marginType === 'amount'
        ? ask + marginSell
        : ask * (1 + marginSell / 100);

    if (!Number.isFinite(buy) || !Number.isFinite(sell) || buy <= 0 || sell <= 0) {
        return { valid: false, error: 'Girilen marj fiyatı sıfır veya negatif değere düşürüyor!' };
    }

    const decimals = Math.abs(ask) < 100 ? 4 : 2;
    const roundedBuy = roundHalfUp(buy, decimals);
    const roundedSell = roundHalfUp(sell, decimals);

    if (roundedBuy <= 0 || roundedSell <= 0) {
        return { valid: false, error: 'Girilen marj yuvarlama sonrası fiyatı sıfırlıyor!' };
    }
    if (buy > sell || roundedBuy > roundedSell) {
        return {
            valid: false,
            error: `Girilen marj alış fiyatını (${roundedBuy.toFixed(2)}) satış fiyatının (${roundedSell.toFixed(2)}) üzerine çıkarıyor!`,
        };
    }

    return {
        valid: true,
        buy: roundedBuy,
        sell: roundedSell,
    };
}

export function applyMemberIsolationToRates(baseRates: Rate[], prefs: MemberShopPreferences | null): Rate[] {
    if (!prefs) return baseRates;

    const hasShopMargin = (Number(prefs.marginBuy) || 0) !== 0 || (Number(prefs.marginSell) || 0) !== 0;
    const overrides = prefs.rateOverrides || {};

    return baseRates.map((rate) => {
        const override = (rate.id !== undefined ? overrides[String(rate.id)] : undefined) ?? overrides[rate.name];
        const isVisible = override?.isVisible !== undefined ? override.isVisible : rate.isVisible;

        const baseBuy = parseTurkishPrice(rate.buy);
        if (baseBuy === null || baseBuy <= 0) {
            return isVisible === rate.isVisible ? rate : { ...rate, isVisible };
        }

        // Satış fiyatı olmayan (yalnızca alış) satırlar için üye alış marjı / özel alış desteği
        if (isEmptySellValue(rate.sell) && !override?.customSell) {
            if (override?.customBuy) {
                const cBuy = parseTurkishPrice(override.customBuy);
                if (cBuy !== null) {
                    const rBuy = roundHalfUp(cBuy, 2);
                    if (rBuy > 0) {
                        const fmtBuy = rBuy.toFixed(2);
                        return rate.buy === fmtBuy && rate.sell === '' && isVisible === rate.isVisible
                            ? rate
                            : { ...rate, buy: fmtBuy, sell: '', isVisible };
                    }
                }
                return rate.sell === '' && isVisible === rate.isVisible && rate.isStale === true
                    ? rate
                    : { ...rate, sell: '', isVisible, isStale: true };
            }
            if ((Number(prefs.marginBuy) || 0) !== 0) {
                const mBuy = Number(prefs.marginBuy) || 0;
                const adjBuy = (prefs.marginType || 'percent') === 'amount'
                    ? baseBuy - mBuy
                    : baseBuy * (1 - mBuy / 100);
                const rBuy = roundHalfUp(adjBuy, 2);
                if (Number.isFinite(adjBuy) && rBuy > 0) {
                    const fmtBuy = rBuy.toFixed(2);
                    return rate.buy === fmtBuy && rate.sell === '' && isVisible === rate.isVisible
                        ? rate
                        : { ...rate, buy: fmtBuy, sell: '', isVisible };
                }
                return rate.sell === '' && isVisible === rate.isVisible && rate.isStale === true
                    ? rate
                    : { ...rate, sell: '', isVisible, isStale: true };
            }
            return rate.sell === '' && isVisible === rate.isVisible ? rate : { ...rate, sell: '', isVisible };
        }

        const baseSell = parseTurkishPrice(rate.sell);
        if (baseSell === null || baseSell <= 0) {
            return isVisible === rate.isVisible ? rate : { ...rate, isVisible };
        }

        // 1. Üye özel alış/satış fiyatı girdiyse doğrula; merkez kur kaymasıyla ters makasa düştüyse bayat işaretle
        if (override?.customBuy || override?.customSell) {
            const cBuy = override.customBuy ? parseTurkishPrice(override.customBuy) : baseBuy;
            const cSell = override.customSell ? parseTurkishPrice(override.customSell) : baseSell;
            if (cBuy !== null && cSell !== null) {
                const rBuy = roundHalfUp(cBuy, 2);
                const rSell = roundHalfUp(cSell, 2);
                if (rBuy > 0 && rSell > 0 && rBuy <= rSell) {
                    const fmtBuy = rBuy.toFixed(2);
                    const fmtSell = rSell.toFixed(2);
                    return rate.buy === fmtBuy && rate.sell === fmtSell && isVisible === rate.isVisible
                        ? rate
                        : {
                            ...rate,
                            buy: fmtBuy,
                            sell: fmtSell,
                            isVisible,
                        };
                }
            }
            return isVisible === rate.isVisible && rate.isStale === true
                ? rate
                : { ...rate, isVisible, isStale: true };
        }

        // 2. Dükkan genel marjını uygula
        if (hasShopMargin) {
            const calc = calculateMarginedPrice(
                baseBuy,
                baseSell,
                prefs.marginType || 'percent',
                Number(prefs.marginBuy) || 0,
                Number(prefs.marginSell) || 0
            );
            if (calc.valid && calc.buy !== undefined && calc.sell !== undefined) {
                const rBuy = roundHalfUp(calc.buy, 2);
                const rSell = roundHalfUp(calc.sell, 2);
                if (rBuy > 0 && rSell > 0 && rBuy <= rSell) {
                    const fmtBuy = rBuy.toFixed(2);
                    const fmtSell = rSell.toFixed(2);
                    return rate.buy === fmtBuy && rate.sell === fmtSell && isVisible === rate.isVisible
                        ? rate
                        : {
                            ...rate,
                            buy: fmtBuy,
                            sell: fmtSell,
                            isVisible,
                        };
                }
            }
            return isVisible === rate.isVisible && rate.isStale === true
                ? rate
                : { ...rate, isVisible, isStale: true };
        }

        return isVisible === rate.isVisible ? rate : { ...rate, isVisible };
    });
}

export function resolveZeroMarginLiveSymbol(
    rate: Pick<Rate, 'name' | 'liveSymbol' | 'isManual'>,
    isApiMode: boolean
): 'HAS' | 'ONS' | null {
    if (rate.isManual) {
        return null;
    }
    const normalizedName = (rate.name || '')
        .trim()
        .toLocaleUpperCase('tr-TR')
        .replace(/\s+/g, ' ');

    if (normalizedName === 'HAS' || normalizedName === 'HAS ALTIN' || normalizedName === 'GRAM HAS ALTIN') {
        return 'HAS';
    }
    if (normalizedName === 'ONS' || normalizedName === 'ONS ALTIN' || normalizedName === 'ALTIN ONS') {
        return 'ONS';
    }

    const sym = (rate.liveSymbol || '').trim().toUpperCase();
    if (isApiMode && (sym === 'HAS' || sym === 'ONS')) {
        return sym;
    }

    return null;
}

/**
 * Yalnızca HAS ALTIN (HAS) ve ONS kurlarını hiçbir marj (%0 / 0 TL) eklemeden
 * doğrudan canlı piyasa kotasıyla günceller; perakende manuel ürünleri korur.
 */
export function applyZeroMarginHasOnsOverlay(
    rates: Rate[],
    liveQuotes: Array<{ symbol: string; bid: number; ask: number; change_pct: number | null; is_stale?: boolean }>,
    isApiMode: boolean
): Rate[] {
    if (!Array.isArray(liveQuotes) || liveQuotes.length === 0) return rates;

    const bySymbol = new Map<string, { bid: number; ask: number; change_pct: number | null; is_stale?: boolean }>();
    for (const q of liveQuotes) {
        const sym = String(q.symbol || '').toUpperCase();
        if ((sym === 'HAS' || sym === 'ONS') && Number.isFinite(q.bid) && Number.isFinite(q.ask) && q.bid > 0 && q.ask >= q.bid) {
            bySymbol.set(sym, q);
        }
    }
    if (bySymbol.size === 0) return rates;

    let changed = false;
    const next = rates.map((rate) => {
        const targetSym = resolveZeroMarginLiveSymbol(rate, isApiMode);
        if (!targetSym) return rate;
        const quote = bySymbol.get(targetSym);
        if (!quote) return rate;

        const rBuy = roundHalfUp(quote.bid, 2);
        const rSell = roundHalfUp(quote.ask, 2);
        if (rBuy <= 0 || rSell < rBuy) return rate;

        const pct = quote.change_pct !== null && quote.change_pct !== undefined && Number.isFinite(Number(quote.change_pct))
            ? Number(quote.change_pct).toFixed(2)
            : (rate.change || '0.00');
        const fmtBuy = rBuy.toFixed(2);
        const fmtSell = rSell.toFixed(2);
        const nextStale = Boolean(quote.is_stale);

        if (
            rate.buy === fmtBuy &&
            rate.sell === fmtSell &&
            (rate.change || '0.00') === pct &&
            Boolean(rate.isStale) === nextStale
        ) {
            return rate;
        }

        changed = true;
        return {
            ...rate,
            buy: fmtBuy,
            sell: fmtSell,
            change: pct,
            isStale: nextStale,
        };
    });
    return changed ? next : rates;
}
