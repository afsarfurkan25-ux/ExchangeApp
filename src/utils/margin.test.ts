import { describe, it, expect } from 'vitest';
// @ts-expect-error ingestion module imported for test verification
import { applyMargin } from '../../ingestion/src/margin.js';

describe('Margin Calculation (applyMargin)', () => {
    it('applies percentage margin correctly to bid and ask', () => {
        const quote = { bid: 3000, ask: 3100 };
        const margin = { type: 'percent', buy: 1, sell: 1 };
        const result = applyMargin(quote, margin);

        expect(result).not.toBeNull();
        // buy: 3000 * (1 - 0.01) = 2970
        expect(result?.buy).toBe(2970);
        // sell: 3100 * (1 + 0.01) = 3131
        expect(result?.sell).toBe(3131);
    });

    it('applies fixed amount margin correctly', () => {
        const quote = { bid: 3000, ask: 3100 };
        const margin = { type: 'amount', buy: 50, sell: 50 };
        const result = applyMargin(quote, margin);

        expect(result).not.toBeNull();
        // buy: 3000 - 50 = 2950
        expect(result?.buy).toBe(2950);
        // sell: 3100 + 50 = 3150
        expect(result?.sell).toBe(3150);
    });

    it('returns null if buy margin causes buy to exceed sell', () => {
        const quote = { bid: 3000, ask: 3100 };
        // negative buy margin moves buy up: 3000 - (-200) = 3200 > sell (3100)
        const margin = { type: 'amount', buy: -200, sell: 0 };
        const result = applyMargin(quote, margin);

        expect(result).toBeNull();
    });

    it('returns null if margin pushes price below zero', () => {
        const quote = { bid: 10, ask: 20 };
        const margin = { type: 'amount', buy: 15, sell: 5 };
        const result = applyMargin(quote, margin);

        expect(result).toBeNull();
    });
});
