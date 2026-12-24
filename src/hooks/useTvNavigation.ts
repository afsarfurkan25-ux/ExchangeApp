import { useEffect } from 'react';

function isElementVisible(el: HTMLElement): boolean {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    // Ekran dışındaki (off-screen çekmece) öğeleri getComputedStyle ağacını yürümeden önce hızlıca ele
    if (
        rect.right <= 0 ||
        rect.bottom <= 0 ||
        rect.left >= window.innerWidth ||
        rect.top >= window.innerHeight
    ) {
        return false;
    }
    let cur: HTMLElement | null = el;
    while (cur && cur !== document.body) {
        const style = window.getComputedStyle(cur);
        if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            (style.opacity !== '' && parseFloat(style.opacity) === 0) ||
            style.pointerEvents === 'none'
        ) {
            return false;
        }
        cur = cur.parentElement;
    }
    return true;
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

function isEditableElement(el: HTMLElement | null): boolean {
    if (!el) return false;
    const tag = el.tagName.toLowerCase();
    const inputType = tag === 'input' ? (el as HTMLInputElement).type : '';
    return (
        Boolean(el.isContentEditable) ||
        tag === 'textarea' ||
        tag === 'select' ||
        (tag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'range'].includes(inputType))
    );
}

/**
 * Enables Android TV & Kiosk D-Pad Remote Navigation (Arrow keys, OK/Enter, Back/Escape).
 */
export function useTvNavigation(): void {
    useEffect(() => {
        let lastBlurred: HTMLElement | null = null;

        const handleAndroidBack = (): 'handled' | 'at_root' => {
            const active = document.activeElement as HTMLElement | null;

            // 1. Odak bir metin kutusundaysa önce odaktan çık ve D-Pad gezintisine dön
            if (active && isEditableElement(active)) {
                lastBlurred = active;
                active.blur();
                return 'handled';
            }

            // 2. Açık bir modal/diyalog varsa kapat
            const modals = Array.from(
                document.querySelectorAll<HTMLElement>('[aria-modal="true"], [role="dialog"]')
            ).filter(isElementVisible);
            if (modals.length > 0) {
                const beforeCount = modals.length;
                const topModal = modals[modals.length - 1];
                const escEvent = new KeyboardEvent('keydown', {
                    key: 'Escape',
                    code: 'Escape',
                    bubbles: true,
                    cancelable: true,
                });
                const notCancelled = window.dispatchEvent(escEvent);
                const afterModals = Array.from(
                    document.querySelectorAll<HTMLElement>('[aria-modal="true"], [role="dialog"]')
                ).filter(isElementVisible);
                // Escape dinleyicisi olmayan diyaloglarda yalnızca modal sayısı azalmadıysa arka plan tıklamasını tetikle
                if (notCancelled && afterModals.length >= beforeCount && document.body.contains(topModal) && isElementVisible(topModal)) {
                    topModal.click();
                }
                return 'handled';
            }

            // 3. Açık bildirim açılır menüsü veya mobil/tablet yan çekmeceleri varsa kapat
            const notifDropdown = document.querySelector<HTMLElement>('.notif-dropdown');
            if (notifDropdown && isElementVisible(notifDropdown)) {
                document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
                return 'handled';
            }

            const infoOverlay = document.querySelector<HTMLElement>('.info-panel-overlay.open');
            if (infoOverlay && isElementVisible(infoOverlay)) {
                infoOverlay.click();
                return 'handled';
            }

            const adminBackdrop = document.querySelector<HTMLElement>('.adm-sidebar-backdrop');
            if (adminBackdrop && isElementVisible(adminBackdrop)) {
                adminBackdrop.click();
                return 'handled';
            }

            // 4. Alt rotalardaysa (/login, /register, /panel, /admin) vitrin ana ekranına dön
            const rawHash = window.location.hash || '';
            const cleanPath = rawHash.replace(/^#/, '').split('?')[0] || '/';
            if (cleanPath === '/register') {
                window.location.hash = '#/login';
                return 'handled';
            }
            if (cleanPath !== '/') {
                window.location.hash = '#/';
                return 'handled';
            }

            // 5. Zaten vitrin ana ekranında
            return 'at_root';
        };

        window.__kurmatikHandleBack = handleAndroidBack;

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

            const active = document.activeElement as HTMLElement | null;
            const tag = active?.tagName.toLowerCase();
            const inputType = tag === 'input' ? (active as HTMLInputElement).type : '';

            // Range kaydırıcısında Sol/Sağ değeri değiştirir ama Yukarı/Aşağı ile çıkılabilmelidir
            if (tag === 'input' && inputType === 'range' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                return;
            }

            const isTextInput = isEditableElement(active);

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

                const openModals = Array.from(
                    document.querySelectorAll<HTMLElement>('[aria-modal="true"], [role="dialog"]')
                ).filter(isElementVisible);

                const rateScroll = openModals.length === 0
                    ? document.querySelector<HTMLElement>('.rate-table-scroll')
                    : null;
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
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            if (window.__kurmatikHandleBack === handleAndroidBack) {
                delete window.__kurmatikHandleBack;
            }
        };
    }, []);
}
