import type { Rate, TickerItem, Settings, LiveMarketRate } from '../context/ExchangeContext';
import type { MemberShopPreferences } from './priceGuard';

const DB_NAME = 'KurmatikOfflineDB';
const DB_VERSION = 1;
const STORE_NAME = 'kiosk_cache';
const LS_PREFIX = 'kurmatik_cache_v2_';

export interface CachedKioskSnapshot {
    rates?: Rate[];
    tickerItems?: TickerItem[];
    settings?: Settings;
    liveMarketRates?: LiveMarketRate[];
    lastSyncedAt?: string;
}

function openIdb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
        try {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

async function idbSet<T>(key: string, value: T): Promise<void> {
    const db = await openIdb();
    if (!db) return;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put(value, key);
            tx.oncomplete = () => {
                db.close();
                resolve();
            };
            tx.onerror = () => {
                db.close();
                resolve();
            };
        } catch {
            db.close();
            resolve();
        }
    });
}

async function idbGet<T>(key: string): Promise<T | null> {
    const db = await openIdb();
    if (!db) return null;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).get(key);
            req.onsuccess = () => {
                db.close();
                resolve((req.result as T) ?? null);
            };
            req.onerror = () => {
                db.close();
                resolve(null);
            };
        } catch {
            db.close();
            resolve(null);
        }
    });
}

const memoryFallback = new Map<string, string>();

function getSafeStorage(): Storage | null {
    try {
        if (typeof window !== 'undefined' && window.localStorage && typeof window.localStorage.getItem === 'function') {
            return window.localStorage;
        }
        if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
            return localStorage;
        }
    } catch {
        // ignore restricted storage access
    }
    return null;
}

function lsSet<T>(key: string, value: T): void {
    const serialized = JSON.stringify(value);
    memoryFallback.set(LS_PREFIX + key, serialized);
    try {
        const st = getSafeStorage();
        if (st) st.setItem(LS_PREFIX + key, serialized);
    } catch {
        // Quota or private mode: memoryFallback still holds the snapshot
    }
}

function lsGet<T>(key: string): T | null {
    try {
        const st = getSafeStorage();
        const raw = st ? st.getItem(LS_PREFIX + key) : memoryFallback.get(LS_PREFIX + key) ?? null;
        const effective = raw ?? memoryFallback.get(LS_PREFIX + key) ?? null;
        if (!effective) return null;
        return JSON.parse(effective) as T;
    } catch {
        return null;
    }
}

/**
 * Multi-layer resilient cache (Electron Store + IndexedDB + LocalStorage).
 * Guarantees Kiosk / Android TV / Windows screens NEVER show blank or obsolete dummy prices
 * when internet drops or device reboots offline.
 */
export const offlineCache = {
    async saveCore<K extends keyof CachedKioskSnapshot>(key: K, value: NonNullable<CachedKioskSnapshot[K]>): Promise<void> {
        lsSet(key, value);
        await idbSet(key, value);
        if (typeof window !== 'undefined' && window.electronAPI) {
            try {
                await window.electronAPI.storeSet(key, value);
            } catch {
                // ignore IPC errors
            }
        }
    },

    async loadCore<K extends keyof CachedKioskSnapshot>(key: K): Promise<CachedKioskSnapshot[K] | null> {
        // 1. Try Electron persistent store first on desktop
        if (typeof window !== 'undefined' && window.electronAPI) {
            try {
                const fromElectron = await window.electronAPI.storeGet(key);
                if (fromElectron !== null && fromElectron !== undefined) {
                    return fromElectron as CachedKioskSnapshot[K];
                }
            } catch {
                // fallback to IDB / LS
            }
        }

        // 2. Try IndexedDB
        const fromIdb = await idbGet<CachedKioskSnapshot[K]>(key);
        if (fromIdb !== null && fromIdb !== undefined) {
            return fromIdb;
        }

        // 3. Fallback to LocalStorage
        return lsGet<CachedKioskSnapshot[K]>(key);
    },

    async loadSnapshot(): Promise<CachedKioskSnapshot> {
        const [rates, tickerItems, settings, liveMarketRates, lastSyncedAt] = await Promise.all([
            this.loadCore('rates'),
            this.loadCore('tickerItems'),
            this.loadCore('settings'),
            this.loadCore('liveMarketRates'),
            this.loadCore('lastSyncedAt'),
        ]);
        return {
            rates: rates ?? undefined,
            tickerItems: tickerItems ?? undefined,
            settings: settings ?? undefined,
            liveMarketRates: liveMarketRates ?? undefined,
            lastSyncedAt: lastSyncedAt ?? undefined,
        };
    },

    async saveMemberPrefs(memberId: string, prefs: MemberShopPreferences): Promise<void> {
        const key = `member_prefs_${memberId}`;
        lsSet(key, prefs);
        await idbSet(key, prefs);
        if (typeof window !== 'undefined' && window.electronAPI) {
            try {
                await window.electronAPI.storeSet(key, prefs);
            } catch {
                // ignore
            }
        }
    },

    async loadMemberPrefs(memberId: string): Promise<MemberShopPreferences | null> {
        const key = `member_prefs_${memberId}`;
        if (typeof window !== 'undefined' && window.electronAPI) {
            try {
                const el = await window.electronAPI.storeGet(key);
                if (el) return el as MemberShopPreferences;
            } catch {
                // fallback
            }
        }
        const fromIdb = await idbGet<MemberShopPreferences>(key);
        if (fromIdb) return fromIdb;
        return lsGet<MemberShopPreferences>(key);
    },

    async clearAll(): Promise<void> {
        memoryFallback.clear();
        try {
            const st = getSafeStorage();
            if (st && typeof st.clear === 'function') st.clear();
        } catch {
            // ignore
        }
        const db = await openIdb();
        if (db) {
            await new Promise<void>((resolve) => {
                try {
                    const tx = db.transaction(STORE_NAME, 'readwrite');
                    tx.objectStore(STORE_NAME).clear();
                    tx.oncomplete = () => { db.close(); resolve(); };
                    tx.onerror = () => { db.close(); resolve(); };
                } catch {
                    db.close();
                    resolve();
                }
            });
        }
    },
};
