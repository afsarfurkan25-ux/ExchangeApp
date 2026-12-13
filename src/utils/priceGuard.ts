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
        if (dotCount > 1) {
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

function roundHalfUp(num: number, decimals = 2): number {
    const factor = 10 ** decimals;
    return Math.round((num + Number.EPSILON) * factor) / factor;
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
 * STRESS-08: Kuyumcunun Türkçe binlik nokta alışkanlığıyla "51.500" yazıp 51,50 TL yayınlamasını
 * veya eksik sıfır ("51500" yerine "5150") nedeniyle >%50 ani fiyat çöküşünü yakalar.
 */
export function detectSuspiciousPriceDrops(
    nextRates: Array<Pick<Rate, 'id' | 'name' | 'buy' | 'sell'>>,
    prevRates: Array<Pick<Rate, 'id' | 'name' | 'buy' | 'sell'>> = []
): string[] {
    const warnings: string[] = [];
    const singleThousandDotRe = /^\d{1,3}\.\d{3}$/;

    for (const row of nextRates) {
        const label = row.name?.trim() || 'İsimsiz Ürün';
        const rawBuy = String(row.buy ?? '').trim();
        const rawSell = String(row.sell ?? '').trim();
        const prev = prevRates.find((p) => (row.id !== undefined && p.id === row.id) || p.name === row.name);

        if (singleThousandDotRe.test(rawBuy) || singleThousandDotRe.test(rawSell)) {
            const sample = singleThousandDotRe.test(rawSell) ? rawSell : rawBuy;
            const parsed = parseTurkishPrice(sample);
            warnings.push(
                `"${label}" satırında "${sample}" girdiniz — tek nokta ondalık ayracı sayıldığı için ${parsed?.toFixed(2) ?? sample} TL olarak okunur (binlik fiyat için "${sample.replace('.', '')}" yazın).`
            );
            continue;
        }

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
 * - Rejects NaN, Infinity, <= 0 (including sub-cent "0.004" rounding to "0.00")
 * - Rejects buy > sell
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

    const roundedBuy = roundHalfUp(buyNum, 2);
    const roundedSell = roundHalfUp(sellNum, 2);

    if (roundedBuy <= 0 || roundedSell <= 0) {
        return { valid: false, error: `"${label}" fiyatı en az 0.01 olmalıdır.` };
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
        const baseSell = parseTurkishPrice(rate.sell);
        if (baseBuy === null || baseSell === null || baseBuy <= 0 || baseSell <= 0) {
            return { ...rate, isVisible };
        }

        // 1. Üye özel alış/satış fiyatı girdiyse doğrula; merkez kur kaymasıyla ters makasa düştüyse bayat işaretle
        if (override?.customBuy || override?.customSell) {
            const cBuy = override.customBuy ? parseTurkishPrice(override.customBuy) : baseBuy;
            const cSell = override.customSell ? parseTurkishPrice(override.customSell) : baseSell;
            if (cBuy !== null && cSell !== null) {
                const rBuy = roundHalfUp(cBuy, 2);
                const rSell = roundHalfUp(cSell, 2);
                if (rBuy > 0 && rSell > 0 && rBuy <= rSell) {
                    return {
                        ...rate,
                        buy: rBuy.toFixed(2),
                        sell: rSell.toFixed(2),
                        isVisible,
                    };
                }
            }
            return { ...rate, isVisible, isStale: true };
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
                    return {
                        ...rate,
                        buy: rBuy.toFixed(2),
                        sell: rSell.toFixed(2),
                        isVisible,
                    };
                }
            }
            return { ...rate, isVisible, isStale: true };
        }

        return { ...rate, isVisible };
    });
}
