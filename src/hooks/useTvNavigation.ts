import { useEffect } from 'react';

function isElementVisible(el: HTMLElement): boolean {
    let cur: HTMLElement | null = el;
    while (cur && cur !== document.body) {
        const style = window.getComputedStyle(cur);
        if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            Number(style.opacity) === 0 ||
            style.pointerEvents === 'none'
        ) {
            return false;
        }
        cur = cur.parentElement;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    // Ekran dışındaki (off-screen çekmece) öğelere odak kaçmasını engelle
    return (
        rect.right > 0 &&
        rect.bottom > 0 &&
        rect.left < window.innerWidth &&
        rect.top < window.innerHeight
    );
}

function getFocusableElements(): HTMLElement[] {
    const selector = [
        'button:not([disabled]):not([tabindex="-1"])',
        'a[href]:not([tabindex="-1"])',
        'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
        'select:not([disabled]):not([tabindex="-1"])',
        'textarea:not([disabled]):not([tabindex="-1"])',
        '[tabindex="0"]',
        '[data-tv-focusable="true"]',
    ].join(', ');

    // Açık bir modal varsa odağı yalnızca modal içinde tut (arka plana kaçmasını engelle)
    const modals = Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"], [role="dialog"]')).filter(isElementVisible);
    const scopeRoot: ParentNode = modals.length > 0 ? modals[modals.length - 1] : document;

    return Array.from(scopeRoot.querySelectorAll<HTMLElement>(selector)).filter(isElementVisible);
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
        let lastBlurred: HTMLElement | null = null;

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

            const active = document.activeElement as HTMLElement | null;
            const tag = active?.tagName.toLowerCase();
            const inputType = tag === 'input' ? (active as HTMLInputElement).type : '';

            // Range kaydırıcısında Sol/Sağ değeri değiştirir ama Yukarı/Aşağı ile çıkılabilmelidir
            if (tag === 'input' && inputType === 'range' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                return;
            }

            const isTextInput =
                Boolean(active?.isContentEditable) ||
                tag === 'textarea' ||
                tag === 'select' ||
                (tag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'range'].includes(inputType));

            if (e.key === 'Escape' && isTextInput && active) {
                e.preventDefault();
                e.stopPropagation();
                lastBlurred = active;
                active.blur();
                return;
            }

            if (isTextInput) return;

            if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                const focusables = getFocusableElements();
                if (focusables.length === 0) return;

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

                const originEl =
                    active && active !== document.body && focusables.includes(active)
                        ? active
                        : lastBlurred && document.body.contains(lastBlurred)
                            ? lastBlurred
                            : null;
                lastBlurred = null;

                if (!originEl) {
                    e.preventDefault();
                    focusables[0].focus({ preventScroll: false });
                    return;
                }

                const next = findNextSpatialTarget(originEl, focusables, e.key);
                if (next) {
                    e.preventDefault();
                    next.focus({ preventScroll: false });
                    next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
                } else {
                    const idx = focusables.indexOf(originEl);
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
