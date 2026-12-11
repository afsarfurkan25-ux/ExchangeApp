import type { Rate } from '../context/ExchangeContext';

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
    marginType: 'percent' | 'amount';
    marginBuy: number;
    marginSell: number;
    rateOverrides: Record<string, MemberRateOverride>;
}

/**
 * Safely parses Turkish ("3.076,50" or "34,25") and standard ("3076.50") price inputs.
 * Returns null if input is empty, NaN, Infinite, or non-numeric.
 */
export function parseTurkishPrice(val: string | number | null | undefined): number | null {
    if (val === null || val === undefined) return null;
    if (typeof val === 'number') {
        return Number.isFinite(val) ? val : null;
    }

    let str = String(val).trim().replace(/[₺$€£%\s]/g, '');
    if (!str || str === '-' || str === '—') return null;

    const lastDot = str.lastIndexOf('.');
    const lastComma = str.lastIndexOf(',');

    if (lastDot !== -1 && lastComma !== -1) {
        if (lastComma > lastDot) {
            // Turkish format: 1.234,56 -> 1234.56
            str = str.replace(/\./g, '').replace(',', '.');
        } else {
            // US format: 1,234.56 -> 1234.56
            str = str.replace(/,/g, '');
        }
    } else if (lastComma !== -1) {
        // Only comma(s) present: treat single comma as decimal separator
        const commaCount = (str.match(/,/g) || []).length;
        if (commaCount === 1) {
            str = str.replace(',', '.');
        } else {
            str = str.replace(/,/g, '');
        }
    } else if (lastDot !== -1) {
        // Multiple dots like "1.234.567" -> thousands separators
        const dotCount = (str.match(/\./g) || []).length;
        if (dotCount > 1) {
            str = str.replace(/\./g, '');
        }
    }

    // Reject if non-numeric characters remain (e.g. "300abc")
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(str)) {
        return null;
    }

    const parsed = Number(str);
    return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Formats a finite positive price cleanly to string (2 decimals for >= 100, up to 4 for FX if needed, default 2).
 */
export function formatSafePrice(num: number, decimals = 2): string {
    if (!Number.isFinite(num) || num <= 0) {
        throw new Error(`Geçersiz fiyat değeri: ${num}`);
    }
    return num.toFixed(decimals);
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
 * Zero-error mathematical guard for a single rate row:
 * - Rejects NaN, Infinity, <= 0
 * - Rejects buy > sell (prevents selling below buy price!)
 */
export function validateRateRow(rate: { name: string; buy: string | number; sell: string | number }): RateValidationResult {
    const label = rate.name?.trim() || 'İsimsiz Ürün';
    const buyNum = parseTurkishPrice(rate.buy);
    const sellNum = parseTurkishPrice(rate.sell);

    if (buyNum === null || !Number.isFinite(buyNum)) {
        return { valid: false, error: `"${label}" için alış fiyatı geçerli bir sayı değil (${rate.buy}).` };
    }
    if (sellNum === null || !Number.isFinite(sellNum)) {
        return { valid: false, error: `"${label}" için satış fiyatı geçerli bir sayı değil (${rate.sell}).` };
    }
    if (buyNum <= 0) {
        return { valid: false, error: `"${label}" alış fiyatı sıfır veya negatif olamaz (${buyNum}).` };
    }
    if (sellNum <= 0) {
        return { valid: false, error: `"${label}" satış fiyatı sıfır veya negatif olamaz (${sellNum}).` };
    }
    if (buyNum > sellNum) {
        return {
            valid: false,
            error: `"${label}" için alış fiyatı (${buyNum.toFixed(2)}) satış fiyatından (${sellNum.toFixed(2)}) büyük olamaz!`,
        };
    }

    return {
        valid: true,
        buyNum,
        sellNum,
        formattedBuy: buyNum.toFixed(2),
        formattedSell: sellNum.toFixed(2),
    };
}

/**
 * Validates an entire list of rates before saving or broadcasting.
 */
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

/**
 * Validates a margin configuration against a live market quote (bid/ask).
 * Formula:
 *   buy  = bid - buyMargin
 *   sell = ask + sellMargin
 */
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
    if (buy > sell) {
        return {
            valid: false,
            error: `Girilen marj alış fiyatını (${buy.toFixed(2)}) satış fiyatının (${sell.toFixed(2)}) üzerine çıkarıyor!`,
        };
    }

    const decimals = Math.abs(ask) < 100 ? 4 : 2;
    const factor = 10 ** decimals;
    return {
        valid: true,
        buy: Math.round(buy * factor) / factor,
        sell: Math.round(sell * factor) / factor,
    };
}

/**
 * Applies a member's isolated shop margin and per-product overrides onto central rates
 * without mutating central rates. Guarantees no NaN, no <= 0, and no buy > sell!
 */
export function applyMemberIsolationToRates(baseRates: Rate[], prefs: MemberShopPreferences | null): Rate[] {
    if (!prefs) return baseRates;

    const hasShopMargin = (Number(prefs.marginBuy) || 0) !== 0 || (Number(prefs.marginSell) || 0) !== 0;
    const overrides = prefs.rateOverrides || {};

    return baseRates.map((rate) => {
        const override = overrides[rate.name];
        const isVisible = override?.isVisible !== undefined ? override.isVisible : rate.isVisible;

        const baseBuy = parseTurkishPrice(rate.buy);
        const baseSell = parseTurkishPrice(rate.sell);
        if (baseBuy === null || baseSell === null || baseBuy <= 0 || baseSell <= 0) {
            return { ...rate, isVisible };
        }

        // 1. Check if member set explicit custom buy/sell for their own shop screen
        if (override?.customBuy || override?.customSell) {
            const cBuy = override.customBuy ? parseTurkishPrice(override.customBuy) : baseBuy;
            const cSell = override.customSell ? parseTurkishPrice(override.customSell) : baseSell;
            if (cBuy !== null && cSell !== null && cBuy > 0 && cSell > 0 && cBuy <= cSell) {
                return {
                    ...rate,
                    buy: cBuy.toFixed(2),
                    sell: cSell.toFixed(2),
                    isVisible,
                };
            }
        }

        // 2. Otherwise apply shop-wide margin if configured
        if (hasShopMargin) {
            const calc = calculateMarginedPrice(
                baseBuy,
                baseSell,
                prefs.marginType || 'percent',
                Number(prefs.marginBuy) || 0,
                Number(prefs.marginSell) || 0
            );
            if (calc.valid && calc.buy !== undefined && calc.sell !== undefined) {
                return {
                    ...rate,
                    buy: calc.buy.toFixed(2),
                    sell: calc.sell.toFixed(2),
                    isVisible,
                };
            }
        }

        return { ...rate, isVisible };
    });
}
