import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import NewYear2027Popup from '../Display/NewYear2027Popup';

describe('NewYear2027Popup', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        window.localStorage.clear();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('01.01.2027 ilk açılışta mesajı gösterir, 15 sn sonra kapanır ve tekrar açılışta çıkmaz', () => {
        vi.setSystemTime(new Date('2027-01-01T05:30:00.000Z')); // 08:30 TSİ

        const { unmount } = render(<NewYear2027Popup />);
        expect(screen.getByText(/HOŞGELDİN 2027/i)).toBeInTheDocument();
        expect(screen.getByText(/MUTLU YILLAR/i)).toBeInTheDocument();
        expect(screen.getByText(/Soma Kuyumcular Derneği/i)).toBeInTheDocument();
        expect(window.localStorage.getItem('kurmatik_ny_2027_seen_v1')).toBe('1');

        act(() => {
            vi.advanceTimersByTime(15_000 + 400);
        });
        expect(screen.queryByText(/HOŞGELDİN 2027/i)).toBeNull();
        unmount();

        // Aynı cihazda tekrar açıldığında bir daha çıkmamalı
        render(<NewYear2027Popup />);
        expect(screen.queryByText(/HOŞGELDİN 2027/i)).toBeNull();
    });

    it('02.01.2027 ve sonrasında hiç açılmaz (sıfır etki)', () => {
        vi.setSystemTime(new Date('2027-01-02T05:30:00.000Z'));
        const { container } = render(<NewYear2027Popup />);
        expect(container.firstChild).toBeNull();
    });

    it('31.12.2026 veya 1970 saatli TV açılışında erken göstermez', () => {
        vi.setSystemTime(new Date('2026-12-31T20:00:00.000Z')); // 23:00 TSİ
        const { container } = render(<NewYear2027Popup />);
        expect(container.firstChild).toBeNull();
    });
});
