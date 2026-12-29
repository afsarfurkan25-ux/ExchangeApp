import type { Rate, TickerItem, Settings, LiveMarketRate } from '../context/ExchangeContext';
import type { MemberShopPreferences } from './priceGuard';

const DB_NAME = 'KurmatikOfflineDB';
const DB_VERSION = 1;
const STORE_NAME = 'kiosk_cache';
const LS_PREFIX = 'kurmatik_cache_v2_';
const IDB_TIMEOUT_MS = 4000;

export interface CachedKioskSnapshot {
    rates?: Rate[];
    tickerItems?: TickerItem[];
    settings?: Settings;
    liveMarketRates?: LiveMarketRate[];
    lastSyncedAt?: string;
}

// Tekil IndexedDB bağlantı havuzu (günde 28.800 open/close sızıntısını ve onblocked/onabort kilitlenmesini önler)
let sharedDbPromise: Promise<IDBDatabase | null> | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
    return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                resolve(fallback);
            }
        }, ms);
        promise.then(
            (val) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(val);
                }
            },
            () => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(fallback);
                }
            }
        );
    });
}

function getIdb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (sharedDbPromise) return sharedDbPromise;

    let openTimedOut = false;
    const openTask = new Promise<IDBDatabase | null>((resolve) => {
        try {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME);
                }
            };
            req.onsuccess = () => {
                const db = req.result;
                if (openTimedOut) {
                    try { db.close(); } catch { /* ignore */ }
                    return;
                }
                db.onversionchange = () => {
                    try { db.close(); } catch { /* ignore */ }
                    sharedDbPromise = null;
                };
                db.onclose = () => {
                    sharedDbPromise = null;
                };
                resolve(db);
            };
            req.onerror = () => {
                sharedDbPromise = null;
                resolve(null);
            };
            req.onblocked = () => {
                sharedDbPromise = null;
                resolve(null);
            };
        } catch {
            sharedDbPromise = null;
            resolve(null);
        }
    });

    sharedDbPromise = withTimeout(openTask, IDB_TIMEOUT_MS, null).then((db) => {
        if (!db) {
            openTimedOut = true;
            sharedDbPromise = null;
        }
        return db;
    });
    return sharedDbPromise;
}

async function idbSet<T>(key: string, value: T): Promise<void> {
    const db = await getIdb();
    if (!db) return;
    const writeTask = new Promise<void>((resolve) => {
        try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put(value, key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
        } catch {
            sharedDbPromise = null;
            resolve();
        }
    });
    await withTimeout(writeTask, IDB_TIMEOUT_MS, undefined);
}

async function idbGet<T>(key: string): Promise<T | null> {
    const db = await getIdb();
    if (!db) return null;
    const readTask = new Promise<T | null>((resolve) => {
        try {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).get(key);
            req.onsuccess = () => resolve((req.result as T) ?? null);
            req.onerror = () => resolve(null);
            tx.onabort = () => resolve(null);
        } catch {
            sharedDbPromise = null;
            resolve(null);
        }
    });
    return withTimeout(readTask, IDB_TIMEOUT_MS, null);
}

async function idbDelete(key: string): Promise<void> {
    const db = await getIdb();
    if (!db) return;
    const deleteTask = new Promise<void>((resolve) => {
        try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).delete(key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
        } catch {
            sharedDbPromise = null;
            resolve();
        }
    });
    await withTimeout(deleteTask, IDB_TIMEOUT_MS, undefined);
}

const memoryFallback = new Map<string, string>();
const trackedElectronKeys = new Set<string>(['rates', 'tickerItems', 'settings', 'liveMarketRates', 'lastSyncedAt']);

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

function lsRemove(key: string): void {
    memoryFallback.delete(LS_PREFIX + key);
    try {
        const st = getSafeStorage();
        if (st) st.removeItem(LS_PREFIX + key);
    } catch {
        // ignore restricted storage access
    }
}

export const offlineCache = {
    async saveCore<K extends keyof CachedKioskSnapshot>(key: K, value: NonNullable<CachedKioskSnapshot[K]>): Promise<void> {
        trackedElectronKeys.add(key);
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

        const fromIdb = await idbGet<CachedKioskSnapshot[K]>(key);
        if (fromIdb !== null && fromIdb !== undefined) {
            return fromIdb;
        }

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
        trackedElectronKeys.add(key);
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

    async removeMemberPrefs(memberId: string): Promise<void> {
        const key = `member_prefs_${memberId}`;
        trackedElectronKeys.delete(key);
        lsRemove(key);
        await idbDelete(key);
        if (typeof window !== 'undefined' && window.electronAPI) {
            try {
                await window.electronAPI.storeSet(key, null);
            } catch {
                // ignore
            }
        }
    },

    async clearAll(): Promise<void> {
        memoryFallback.clear();
        try {
            const st = getSafeStorage();
            if (st) {
                // Oturum ve kimlik anahtarlarına (currentUser, sb-*) dokunmadan YALNIZCA önbellek anahtarlarını temizle
                const keysToRemove: string[] = [];
                for (let i = 0; i < st.length; i++) {
                    const k = st.key(i);
                    if (k && k.startsWith(LS_PREFIX)) {
                        keysToRemove.push(k);
                    }
                }
                keysToRemove.forEach((k) => st.removeItem(k));
            }
        } catch {
            // ignore
        }

        if (typeof window !== 'undefined' && window.electronAPI) {
            for (const k of trackedElectronKeys) {
                try {
                    await window.electronAPI.storeSet(k, null);
                } catch {
                    // ignore
                }
            }
        }

        const db = await getIdb();
        if (db) {
            const clearTask = new Promise<void>((resolve) => {
                try {
                    const tx = db.transaction(STORE_NAME, 'readwrite');
                    tx.objectStore(STORE_NAME).clear();
                    tx.oncomplete = () => resolve();
                    tx.onerror = () => resolve();
                    tx.onabort = () => resolve();
                } catch {
                    resolve();
                }
            });
            await withTimeout(clearTask, IDB_TIMEOUT_MS, undefined);
        }
    },
};
