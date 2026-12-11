import { useEffect } from 'react';

function isElementVisible(el: HTMLElement): boolean {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
}

function getFocusableElements(): HTMLElement[] {
    const selector = [
        'button:not([disabled])',
        'a[href]',
        'input:not([disabled]):not([type="hidden"])',
        'select:not([disabled])',
        'textarea:not([disabled])',
        '[tabindex="0"]',
        '[data-tv-focusable="true"]',
    ].join(', ');

    return Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(isElementVisible);
}

function findNextSpatialTarget(
    current: HTMLElement,
    candidates: HTMLElement[],
    direction: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'
): HTMLElement | null {
    const curRect = current.getBoundingClientRect();
    const curCx = curRect.left + curRect.width / 2;
    const curCy = curRect.top + curRect.height / 2;

    let best: HTMLElement | null = null;
    let bestScore = Infinity;

    for (const candidate of candidates) {
        if (candidate === current) continue;
        const rect = candidate.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;

        const dx = cx - curCx;
        const dy = cy - curCy;

        let inDirection = false;
        let primaryDist = 0;
        let orthogonalDist = 0;

        switch (direction) {
            case 'ArrowRight':
                inDirection = dx > 4;
                primaryDist = dx;
                orthogonalDist = Math.abs(dy);
                break;
            case 'ArrowLeft':
                inDirection = dx < -4;
                primaryDist = -dx;
                orthogonalDist = Math.abs(dy);
                break;
            case 'ArrowDown':
                inDirection = dy > 4;
                primaryDist = dy;
                orthogonalDist = Math.abs(dx);
                break;
            case 'ArrowUp':
                inDirection = dy < -4;
                primaryDist = -dy;
                orthogonalDist = Math.abs(dx);
                break;
        }

        if (!inDirection) continue;

        // Weighted Euclidean score favoring aligned elements in D-Pad direction
        const score = primaryDist + orthogonalDist * 2.2;
        if (score < bestScore) {
            bestScore = score;
            best = candidate;
        }
    }

    return best;
}

/**
 * Enables Android TV & Kiosk D-Pad Remote Navigation (Arrow keys, OK/Enter, Back/Escape).
 */
export function useTvNavigation(): void {
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            const active = document.activeElement as HTMLElement | null;
            const tag = active?.tagName.toLowerCase();
            const isTextInput =
                tag === 'textarea' ||
                tag === 'select' ||
                (tag === 'input' && !['checkbox', 'radio', 'button', 'submit'].includes((active as HTMLInputElement).type));

            // Allow Escape to exit focus from inputs on Android TV remotes
            if (e.key === 'Escape' && isTextInput && active) {
                active.blur();
                return;
            }

            // Do not hijack arrow keys while typing inside text/number/select inputs
            if (isTextInput) return;

            if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                const focusables = getFocusableElements();
                if (focusables.length === 0) return;

                // Scroll RateTable smoothly if on display screen and pressing Up/Down when table overflows
                const rateScroll = document.querySelector<HTMLElement>('.rate-table-scroll');
                if (rateScroll && rateScroll.scrollHeight > rateScroll.clientHeight + 8 && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                    const delta = e.key === 'ArrowDown' ? 80 : -80;
                    const canScrollDown = e.key === 'ArrowDown' && rateScroll.scrollTop + rateScroll.clientHeight < rateScroll.scrollHeight - 4;
                    const canScrollUp = e.key === 'ArrowUp' && rateScroll.scrollTop > 4;
                    if (canScrollDown || canScrollUp) {
                        rateScroll.scrollBy({ top: delta, behavior: 'smooth' });
                        e.preventDefault();
                        return;
                    }
                }

                if (!active || active === document.body || !focusables.includes(active)) {
                    e.preventDefault();
                    focusables[0].focus({ preventScroll: false });
                    return;
                }

                const next = findNextSpatialTarget(active, focusables, e.key);
                if (next) {
                    e.preventDefault();
                    next.focus({ preventScroll: false });
                    next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
                } else {
                    // Sequential wrap-around fallback so remote never gets stuck
                    const idx = focusables.indexOf(active);
                    if (idx !== -1) {
                        e.preventDefault();
                        const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
                        const nextIdx = (idx + step + focusables.length) % focusables.length;
                        focusables[nextIdx].focus({ preventScroll: false });
                    }
                }
            } else if (e.key === 'Enter' && active && active.dataset.tvFocusable === 'true') {
                e.preventDefault();
                active.click();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, []);
}
