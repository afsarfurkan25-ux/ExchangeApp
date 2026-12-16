import React, { useState, useEffect } from 'react';
import { useExchange } from '../../hooks/useExchange';
import type { Rate, TickerItem } from '../../context/ExchangeContext';
import { parseTurkishPrice, detectSuspiciousPriceDrops } from '../../utils/priceGuard';
import KarHesaplama from '../Admin/KarHesaplama';
import NotificationBell from '../Shared/NotificationBell';
import Announcements from '../Admin/Announcements';
import PriceAlerts from '../Admin/PriceAlerts';
import ProfileModal from '../Shared/ProfileModal';
import AppUpdateModal from '../Shared/AppUpdateModal';
import DeviceInstallModal from '../Shared/DeviceInstallModal';
import { useAppUpdater } from '../../hooks/useAppUpdater';


import { useNavigate, Link } from 'react-router-dom';

const UserPanel: React.FC = () => {
    const navigate = useNavigate();
    const {
        rates,
        displayRates,
        settings,
        updateSettings,
        displaySettings,
        memberPreferences,
        updateMemberPreferences,
        currentUser,
        liveRates,
        logoutUser,
        lastUpdated,
        updateRates,
        updateTickerItems,
        tickerItems,
        historyLogs,
        refreshTables,
        liveMarketRates,
        refreshAllData,
    } = useExchange();
    const {
        platform: updaterPlatform,
        isBusy: isUpdaterBusy,
        buttonLabel: updateBtnLabel,
        buttonTone: updateBtnTone,
        updaterStatus,
        showInstallModal,
        needsAutoStartPermission,
        requestAutoStartPermission,
        closeInstallModal,
        triggerGetUpdates,
        confirmInstallUpdate,
    } = useAppUpdater();

    const handleGetUpdates = async () => {
        await triggerGetUpdates(refreshAllData, () => {
            setHasChanges(false);
            setSettingsDirty(false);
            setLocalShopName(displaySettings.shopName);
            setLocalScrollingText(displaySettings.scrollingText);
            setLocalQrUrl(displaySettings.qrUrl || '');
            setLocalFontSize(displaySettings.displayFontSize || 100);
        });
    };

    const canEdit = currentUser?.role === 'Admin' || currentUser?.role === 'Yönetici';
    const effectiveSourceRates = canEdit ? rates : displayRates;

    const [localRates, setLocalRates] = useState<Rate[]>(effectiveSourceRates);
    const [hasChanges, setHasChanges] = useState(false);
    const [settingsDirty, setSettingsDirty] = useState(false);
    const [dropdownOpen, setDropdownOpen] = useState(false);
    const [activeView, setActiveView] = useState<'dashboard' | 'settings' | 'history' | 'kar_hesaplama' | 'piyasa_canli'>('dashboard');
    const [localShopName, setLocalShopName] = useState(displaySettings.shopName);
    const [localScrollingText, setLocalScrollingText] = useState(displaySettings.scrollingText);
    const [localQrUrl, setLocalQrUrl] = useState(displaySettings.qrUrl || '');
    const [localFontSize, setLocalFontSize] = useState<number>(displaySettings.displayFontSize || 100);
    const [localMarginType, setLocalMarginType] = useState<'percent' | 'amount'>(memberPreferences?.marginType || 'percent');
    const [localMarginBuy, setLocalMarginBuy] = useState<string>(String(memberPreferences?.marginBuy ?? 0));
    const [localMarginSell, setLocalMarginSell] = useState<string>(String(memberPreferences?.marginSell ?? 0));
    const [localTickerItems, setLocalTickerItems] = useState(tickerItems);
    const [showAnnouncementsPopup, setShowAnnouncementsPopup] = useState(false);

    // Piyasa verisi live_rates tablosundan realtime geliyor
    const validMarketTimestamps = liveMarketRates
        .map(l => Date.parse(l.updated_at))
        .filter(Number.isFinite);
    const lastMarketUpdate = validMarketTimestamps.length > 0
        ? new Date(Math.max(...validMarketTimestamps))
        : null;

    const [activeRightTab, setActiveRightTab] = useState<'currency' | 'ticker'>('currency');
    const [showProfileModal, setShowProfileModal] = useState(false);
    const [showDeviceInstallModal, setShowDeviceInstallModal] = useState(false);

    const [prevEffectiveRates, setPrevEffectiveRates] = useState(effectiveSourceRates);
    if (prevEffectiveRates !== effectiveSourceRates) {
        setPrevEffectiveRates(effectiveSourceRates);
        if (!hasChanges) {
            setLocalRates(effectiveSourceRates);
        }
    }

    const [prevTicker, setPrevTicker] = useState(tickerItems);
    if (prevTicker !== tickerItems) {
        setPrevTicker(tickerItems);
        if (!hasChanges) {
            setLocalTickerItems(tickerItems);
        }
    }

    // Bu panelin ihtiyaç duyduğu tek ek tablo: işlem geçmişi
    useEffect(() => {
        refreshTables(['history_logs']);
    }, [refreshTables]);

    // Sync isolated shop settings when displaySettings / memberPreferences load (preserving unsaved dirty edits — BUG-01)
    const [prevDispSettings, setPrevDispSettings] = useState(displaySettings);
    if (prevDispSettings !== displaySettings) {
        setPrevDispSettings(displaySettings);
        if (!settingsDirty) {
            setLocalShopName(displaySettings.shopName);
            setLocalScrollingText(displaySettings.scrollingText);
            setLocalQrUrl(displaySettings.qrUrl || '');
            setLocalFontSize(displaySettings.displayFontSize || 100);
        }
    }

    const [prevMemberPrefs, setPrevMemberPrefs] = useState(memberPreferences);
    if (prevMemberPrefs !== memberPreferences) {
        setPrevMemberPrefs(memberPreferences);
        if (memberPreferences && !settingsDirty) {
            setLocalMarginType(memberPreferences.marginType || 'percent');
            setLocalMarginBuy(String(memberPreferences.marginBuy ?? 0));
            setLocalMarginSell(String(memberPreferences.marginSell ?? 0));
        }
    }

    // Close dropdown when clicking outside (clear timeout to prevent leaked document listener)
    useEffect(() => {
        const handleClick = () => setDropdownOpen(false);
        if (dropdownOpen) {
            const t = setTimeout(() => document.addEventListener('click', handleClick), 0);
            return () => {
                clearTimeout(t);
                document.removeEventListener('click', handleClick);
            };
        }
    }, [dropdownOpen]);

    const goldRates = localRates.filter(r => r.type === 'gold');
    const currencyRates = localRates.filter(r => r.type === 'currency');

    const handleGoldRateChange = (filteredIndex: number, field: 'buy' | 'sell' | 'name', value: string) => {
        const goldItem = goldRates[filteredIndex];
        const globalIndex = localRates.findIndex(r => r === goldItem);
        if (globalIndex !== -1) {
            const newRates = [...localRates];
            newRates[globalIndex] = {
                ...newRates[globalIndex],
                [field]: value,
                ...(field === 'buy' || field === 'sell' ? { isManual: true } : {}),
            };
            setLocalRates(newRates);
            setHasChanges(true);
        }
    };

    const handleCurrencyRateChange = (filteredIndex: number, field: 'buy' | 'sell' | 'name', value: string) => {
        const currItem = currencyRates[filteredIndex];
        const globalIndex = localRates.findIndex(r => r === currItem);
        if (globalIndex !== -1) {
            const newRates = [...localRates];
            newRates[globalIndex] = {
                ...newRates[globalIndex],
                [field]: value,
                ...(field === 'buy' || field === 'sell' ? { isManual: true } : {}),
            };
            setLocalRates(newRates);
            setHasChanges(true);
        }
    };

    const handleTickerChange = (index: number, field: string, value: string | boolean) => {
        const newItems = [...localTickerItems];
        const updatedItem: TickerItem = { ...newItems[index], [field]: value, liveSymbol: null };

        if (field === 'value') {
            const newVal = parseTurkishPrice(String(value));
            const baseVal = tickerItems[index] ? parseTurkishPrice(tickerItems[index].value) : null;

            if (newVal !== null && baseVal !== null && baseVal !== 0) {
                const diff = newVal - baseVal;
                const percent = (diff / baseVal) * 100;
                updatedItem.isUp = diff >= 0;
                updatedItem.change = (diff >= 0 ? '+' : '') + percent.toFixed(2) + '%';
            }
        }

        newItems[index] = updatedItem;
        setLocalTickerItems(newItems);
        setHasChanges(true);
    };

    // --- Item Reordering Logic ---
    const moveCurrencyRate = (index: number, direction: 'up' | 'down') => {
        if ((direction === 'up' && index === 0) || (direction === 'down' && index === currencyRates.length - 1)) return;

        const currentCurrencies = [...currencyRates];
        const targetIndex = direction === 'up' ? index - 1 : index + 1;

        // Swap
        [currentCurrencies[index], currentCurrencies[targetIndex]] = [currentCurrencies[targetIndex], currentCurrencies[index]];

        // Reconstruct localRates
        const newLocalRates = [...goldRates, ...currentCurrencies];
        setLocalRates(newLocalRates);
        setHasChanges(true);
    };

    const moveTickerItem = (index: number, direction: 'left' | 'right') => {
        if ((direction === 'left' && index === 0) || (direction === 'right' && index === localTickerItems.length - 1)) return;

        const newItems = [...localTickerItems];
        const targetIndex = direction === 'left' ? index - 1 : index + 1;

        // Swap
        [newItems[index], newItems[targetIndex]] = [newItems[targetIndex], newItems[index]];

        setLocalTickerItems(newItems);
        setHasChanges(true);
    };

    const handleAddRate = (type: 'gold' | 'currency') => {
        const newRate: Rate = {
            name: type === 'gold' ? 'Yeni Altın' : 'Yeni Döviz',
            buy: '100.00',
            sell: '105.00',
            type: type,
            isVisible: true,
        };
        setLocalRates([...localRates, newRate]);
        setHasChanges(true);
    };

    const handleDeleteRate = (index: number, type: 'gold' | 'currency') => {
        if (window.confirm('Bu ürünü silmek istediğinize emin misiniz?')) {
            let targetItem: Rate;
            if (type === 'gold') {
                targetItem = goldRates[index];
            } else {
                targetItem = currencyRates[index];
            }

            if (targetItem) {
                const newRates = localRates.filter(r => r !== targetItem);
                setLocalRates(newRates);
                setHasChanges(true);
            }
        }
    };

    const handleToggleRateVisibility = (index: number, type: 'gold' | 'currency') => {
        let targetItem: Rate;
        if (type === 'gold') {
            targetItem = goldRates[index];
        } else {
            targetItem = currencyRates[index];
        }

        const globalIndex = localRates.findIndex(r => r === targetItem);
        if (globalIndex !== -1) {
            const newRates = [...localRates];
            newRates[globalIndex] = { ...newRates[globalIndex], isVisible: !newRates[globalIndex].isVisible };
            setLocalRates(newRates);
            setHasChanges(true);
        }
    };

    const handleAddTickerItem = () => {
        const newItem: TickerItem = {
            name: 'Yeni Veri',
            value: '100.00',
            change: '0.00%',
            isUp: true,
            isVisible: true,
        };
        setLocalTickerItems([...localTickerItems, newItem]);
        setHasChanges(true);
    };

    const handleDeleteTickerItem = (index: number) => {
        if (window.confirm('Bu veriyi silmek istediğinize emin misiniz?')) {
            const newItems = localTickerItems.filter((_, i) => i !== index);
            setLocalTickerItems(newItems);
            setHasChanges(true);
        }
    };

    const handleToggleTickerVisibility = (index: number) => {
        const newItems = [...localTickerItems];
        newItems[index] = { ...newItems[index], isVisible: !newItems[index].isVisible };
        setLocalTickerItems(newItems);
        setHasChanges(true);
    };

    const handleSaveRates = async () => {
        if (!canEdit) return;
        const dropWarnings = detectSuspiciousPriceDrops(localRates, rates);
        if (dropWarnings.length > 0) {
            const confirmed = window.confirm(
                '⚠️ ŞÜPHELİ FİYAT / BİNLİK NOKTA UYARISI:\n\n• ' +
                dropWarnings.join('\n• ') +
                '\n\nBu fiyatları gerçekten vitrine yayınlamak istediğinize emin misiniz?'
            );
            if (!confirmed) return;
        }
        const ok = await updateRates(localRates);
        if (ok) {
            const tickerOk = await updateTickerItems(localTickerItems);
            if (!tickerOk) return;
            setHasChanges(false);
            alert('Merkez kurlar ve alt bant verileri başarıyla güncellendi!');
        }
    };

    const handleSaveSettings = async () => {
        if (!currentUser?.name) return;

        const clampedFont = Math.max(70, Math.min(150, Number(localFontSize) || 100));

        // Admin veya Yönetici /panel üzerinden genel ayar kaydettiğinde merkez ayarları güncelle (BUG-07)
        if (canEdit) {
            const ok = await updateSettings({
                ...settings,
                shopName: localShopName.trim() || settings.shopName,
                scrollingText: localScrollingText,
                qrUrl: localQrUrl.trim(),
                displayFontSize: clampedFont,
            });
            if (!ok) {
                alert('Merkez genel ayarlar kaydedilemedi.');
                return;
            }
            setSettingsDirty(false);
            alert('Merkez vitrin ayarları başarıyla güncellendi!');
            return;
        }

        const mBuy = Number(String(localMarginBuy).replace(',', '.'));
        const mSell = Number(String(localMarginSell).replace(',', '.'));
        if (!Number.isFinite(mBuy) || !Number.isFinite(mSell)) {
            alert('Dükkan alış ve satış marjı geçerli bir sayı olmalıdır!');
            return;
        }

        // YALNIZCA bu üyenin kendi ekranını ve izole ayarlarını günceller.
        // Merkez kurlara ve diğer dükkanların ekranlarına ASLA dokunmaz!
        const result = await updateMemberPreferences({
            shopName: localShopName.trim() || `${currentUser.name.toUpperCase()} SARRAFİYE`,
            scrollingText: localScrollingText,
            qrUrl: localQrUrl.trim(),
            displayFontSize: clampedFont,
            marginType: localMarginType,
            marginBuy: mBuy,
            marginSell: mSell,
        });

        if (!result.ok) {
            alert('Fiyat / Marj Güvenlik Koruması:\n' + (result.error || 'Ayarlar kaydedilemedi.'));
            return;
        }

        setSettingsDirty(false);
        alert('Dükkanınıza özel vitrin ve marj ayarları başarıyla kaydedildi! (Diğer dükkanlar ve merkez fiyatlar etkilenmez)');
    };

    const handleLogout = async () => {
        if (!window.confirm('Oturumu kapatmak istediğinize emin misiniz?')) {
            return;
        }
        await logoutUser();
        navigate('/login');
    };

    const getRoleBadge = (role: string) => {
        const colors: Record<string, { bg: string; text: string; border: string }> = {
            'Admin': { bg: 'rgba(239, 68, 68, 0.15)', text: '#F87171', border: 'rgba(239, 68, 68, 0.3)' },
            'Yönetici': { bg: 'rgba(96, 165, 250, 0.15)', text: '#60A5FA', border: 'rgba(96, 165, 250, 0.3)' },
            'Üye': { bg: 'rgba(156, 163, 175, 0.15)', text: '#9CA3AF', border: 'rgba(156, 163, 175, 0.3)' },
        };
        return colors[role] || colors['Üye'];
    };

    const formatDate = (date: Date) => {
        const d = new Date(date);
        const day = d.getDate().toString().padStart(2, '0');
        const month = (d.getMonth() + 1).toString().padStart(2, '0');
        const year = d.getFullYear();
        const hours = d.getHours().toString().padStart(2, '0');
        const minutes = d.getMinutes().toString().padStart(2, '0');
        return `${day}.${month}.${year} — ${hours}:${minutes}`;
    };

    const roleBadge = getRoleBadge(currentUser?.role || 'Üye');

    const editableInputStyle: React.CSSProperties = {
        background: 'rgba(255, 255, 255, 0.04)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        borderRadius: '8px',
        color: 'inherit',
        padding: '6px 10px',
        fontSize: '14px',
        fontWeight: 600,
        width: '100px',
        outline: 'none',
        textAlign: 'right',
        transition: 'border-color 0.3s',
    };

    const dropdownItemStyle: React.CSSProperties = {
        width: '100%',
        padding: '12px 18px',
        background: 'transparent',
        border: 'none',
        color: '#C8D4E8',
        textAlign: 'left',
        cursor: 'pointer',
        fontSize: '13px',
        fontWeight: 500,
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        transition: 'background 0.2s',
        borderRadius: '6px',
    };

    const viewTitles: Record<string, string> = {
        'dashboard': '📊 Kur Paneli',
        'settings': '⚙️ Genel Ayarlar',
        'history': '📜 Geçmiş Listeleme',
        'kar_hesaplama': '🍀 Kar Hesaplama',
        'piyasa_canli': '⚡ Piyasa Canlı',
    };

    const panelThStyle: React.CSSProperties = {
        padding: '14px 16px',
        textAlign: 'left',
        color: '#5A6480',
        fontSize: '12px',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.5px',
        borderBottom: '1px solid rgba(255,255,255,0.05)',
    };

    const panelTdStyle: React.CSSProperties = {
        padding: '10px 16px',
        fontSize: '14px',
        color: '#C8D4E8',
        fontWeight: 500,
        verticalAlign: 'middle',
    };

    return (
        <div className="up-root" style={{
            minHeight: '100vh',
            background: '#0a0e1a',
            color: '#C8D4E8',
            fontFamily: "'DM Sans', sans-serif",
        }}>
            {/* Top Bar */}
            <header className="up-header" style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '16px 32px',
                background: 'rgba(20, 28, 50, 0.95)',
                borderBottom: '1px solid rgba(212, 167, 49, 0.2)',
                position: 'sticky',
                top: 0,
                zIndex: 100,
                backdropFilter: 'blur(10px)',
            }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                    <div style={{
                        width: '40px',
                        height: '40px',
                        borderRadius: '10px',
                        background: 'linear-gradient(135deg, #D4A731, #8B6914)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontFamily: "'Playfair Display', serif",
                        fontWeight: 900,
                        fontSize: '22px',
                        color: '#0a0e1a'
                    }}>K</div>
                    <div>
                        <h1 style={{
                            fontFamily: "'Playfair Display', serif",
                            fontSize: '20px',
                            fontWeight: 700,
                            color: '#F5D56E',
                            margin: 0
                        }}>{displaySettings.shopName}</h1>
                        <p style={{ color: '#5A6480', fontSize: '12px', margin: 0 }}>Kullanıcı Paneli</p>
                    </div>
                </div>

                <div className="up-header-actions" style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    {updaterPlatform === 'android' && needsAutoStartPermission && (
                        <button
                            type="button"
                            onClick={requestAutoStartPermission}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '6px',
                                padding: '8px 12px',
                                background: 'rgba(245, 158, 11, 0.16)',
                                border: '1px solid rgba(245, 158, 11, 0.45)',
                                borderRadius: '10px',
                                color: '#FBBF24',
                                fontSize: '12px',
                                fontWeight: 700,
                                cursor: 'pointer',
                            }}
                            title="Android 10+ TV'de elektrik kesintisi sonrası vitrinin otomatik açılması için izin ver"
                        >
                            ⚡ Oto-Açılış İzni
                        </button>
                    )}
                    {updaterPlatform === 'web' && (
                        <button
                            type="button"
                            onClick={() => setShowDeviceInstallModal(true)}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '6px',
                                padding: '8px 12px',
                                background: 'rgba(212, 167, 49, 0.12)',
                                border: '1px solid rgba(212, 167, 49, 0.35)',
                                borderRadius: '10px',
                                color: '#F5D56E',
                                fontSize: '12.5px',
                                fontWeight: 700,
                                cursor: 'pointer',
                            }}
                            title="Android TV (.APK) ve Windows PC (.EXE) vitrin uygulamalarını indir"
                        >
                            📺 TV / PC Kur
                        </button>
                    )}
                    {/* Güncellemeleri Al Butonu (Veri + PC EXE / Android TV APK Yazılım Güncelleyici) */}
                    <button
                        type="button"
                        onClick={handleGetUpdates}
                        disabled={isUpdaterBusy}
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '8px 14px',
                            background:
                                updateBtnTone === 'ready'
                                    ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.28), rgba(212, 167, 49, 0.22))'
                                    : updateBtnTone === 'success'
                                        ? 'rgba(16, 185, 129, 0.15)'
                                        : updateBtnTone === 'warning'
                                            ? 'rgba(245, 158, 11, 0.15)'
                                            : 'linear-gradient(135deg, rgba(212, 167, 49, 0.15), rgba(212, 167, 49, 0.05))',
                            border:
                                updateBtnTone === 'ready' || updateBtnTone === 'success'
                                    ? '1px solid rgba(16, 185, 129, 0.45)'
                                    : updateBtnTone === 'warning'
                                        ? '1px solid rgba(245, 158, 11, 0.4)'
                                        : '1px solid rgba(212, 167, 49, 0.3)',
                            borderRadius: '10px',
                            color:
                                updateBtnTone === 'ready' || updateBtnTone === 'success'
                                    ? '#34D399'
                                    : updateBtnTone === 'warning'
                                        ? '#FBBF24'
                                        : '#F5D56E',
                            fontSize: '13px',
                            fontWeight: 600,
                            cursor: isUpdaterBusy ? 'wait' : 'pointer',
                            transition: 'all 0.3s ease',
                            opacity: isUpdaterBusy ? 0.8 : 1,
                        }}
                        title="Sunucudaki en güncel fiyat, ayar ve uygulama yazılım güncellemesini denetle"
                    >
                        <span style={{
                            display: 'inline-block',
                            transition: 'transform 0.5s',
                            transform: isUpdaterBusy ? 'rotate(360deg)' : 'none'
                        }}>{updateBtnTone === 'ready' ? '🚀' : '🔄'}</span>
                        <span>{updateBtnLabel}</span>
                    </button>

                    {/* Ana Sayfa Link */}
                    <Link to="/" style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '8px 18px',
                        background: 'rgba(212, 167, 49, 0.1)',
                        border: '1px solid rgba(212, 167, 49, 0.2)',
                        borderRadius: '10px',
                        color: '#F5D56E',
                        textDecoration: 'none',
                        fontSize: '13px',
                        fontWeight: 600,
                        transition: 'all 0.3s',
                    }}>
                        🏠 Ana Sayfa
                    </Link>

                    <NotificationBell />

                    {/* User info with dropdown */}
                    <div style={{ position: 'relative' }}>
                        <button
                            onClick={(e) => { e.stopPropagation(); setDropdownOpen(!dropdownOpen); }}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '12px',
                                background: dropdownOpen ? 'rgba(212, 167, 49, 0.08)' : 'transparent',
                                border: dropdownOpen ? '1px solid rgba(212, 167, 49, 0.2)' : '1px solid transparent',
                                borderRadius: '12px',
                                padding: '6px 14px',
                                cursor: 'pointer',
                                transition: 'all 0.3s',
                            }}
                        >
                            <div style={{
                                width: '36px',
                                height: '36px',
                                borderRadius: '10px',
                                background: `linear-gradient(135deg, ${roleBadge.bg}, ${roleBadge.border})`,
                                border: `1px solid ${roleBadge.border}`,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '14px',
                                fontWeight: 800,
                                color: roleBadge.text,
                            }}>
                                {currentUser?.name ? currentUser.name[0].toUpperCase() : '?'}
                            </div>
                            <div style={{ textAlign: 'left' }}>
                                <div style={{ fontSize: '14px', fontWeight: 600, color: '#C8D4E8' }}>{currentUser?.name || 'Kullanıcı'}</div>
                                <span style={{
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    color: roleBadge.text,
                                    background: roleBadge.bg,
                                    padding: '2px 8px',
                                    borderRadius: '6px',
                                    border: `1px solid ${roleBadge.border}`,
                                }}>{currentUser?.role}</span>
                            </div>
                            <span style={{
                                color: '#5A6480',
                                fontSize: '12px',
                                transition: 'transform 0.3s',
                                transform: dropdownOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                            }}>▼</span>
                        </button>

                        {/* Dropdown Menu */}
                        {dropdownOpen && (
                            <div style={{
                                position: 'absolute',
                                top: '100%',
                                right: 0,
                                marginTop: '8px',
                                background: '#11182d',
                                border: '1px solid rgba(212, 167, 49, 0.28)',
                                borderRadius: '14px',
                                padding: '8px',
                                minWidth: '220px',
                                boxShadow: '0 16px 48px rgba(0,0,0,0.75)',
                                animation: 'fadeIn 0.2s ease',
                                zIndex: 400,
                            }}>
                                <button
                                    onClick={() => { setActiveView('dashboard'); setDropdownOpen(false); }}
                                    style={{
                                        ...dropdownItemStyle,
                                        color: activeView === 'dashboard' ? '#F5D56E' : '#C8D4E8',
                                        background: activeView === 'dashboard' ? 'rgba(212, 167, 49, 0.1)' : 'transparent',
                                    }}
                                    onMouseEnter={(e) => { if (activeView !== 'dashboard') e.currentTarget.style.background = 'rgba(255,255,255,0.04)'; }}
                                    onMouseLeave={(e) => { if (activeView !== 'dashboard') e.currentTarget.style.background = 'transparent'; }}
                                >
                                    <span>📊</span> Kur Paneli
                                </button>
                                <button
                                    onClick={() => { setActiveView('settings'); setDropdownOpen(false); }}
                                    style={{
                                        ...dropdownItemStyle,
                                        color: activeView === 'settings' ? '#F5D56E' : '#C8D4E8',
                                        background: activeView === 'settings' ? 'rgba(212, 167, 49, 0.1)' : 'transparent',
                                    }}
                                    onMouseEnter={(e) => { if (activeView !== 'settings') e.currentTarget.style.background = 'rgba(255,255,255,0.04)'; }}
                                    onMouseLeave={(e) => { if (activeView !== 'settings') e.currentTarget.style.background = 'transparent'; }}
                                >
                                    <span>⚙️</span> Genel Ayarlar
                                </button>
                                <button
                                    onClick={() => { setActiveView('history'); setDropdownOpen(false); }}
                                    style={{
                                        ...dropdownItemStyle,
                                        color: activeView === 'history' ? '#F5D56E' : '#C8D4E8',
                                        background: activeView === 'history' ? 'rgba(212, 167, 49, 0.1)' : 'transparent',
                                    }}
                                    onMouseEnter={(e) => { if (activeView !== 'history') e.currentTarget.style.background = 'rgba(255,255,255,0.04)'; }}
                                    onMouseLeave={(e) => { if (activeView !== 'history') e.currentTarget.style.background = 'transparent'; }}
                                >
                                    <span>📜</span> Geçmiş Listeleme
                                </button>

                                {(currentUser?.role === 'Admin' || currentUser?.role === 'Yönetici') && (
                                    <>
                                        <div style={{ height: '1px', background: 'rgba(212, 167, 49, 0.1)', margin: '4px 8px' }} />
                                        <button
                                            onClick={() => { setShowAnnouncementsPopup(true); setDropdownOpen(false); }}
                                            style={{
                                                ...dropdownItemStyle,
                                                color: '#C8D4E8',
                                                background: 'transparent',
                                            }}
                                            onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.04)'; }}
                                            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                        >
                                            <span>📢</span> Duyurular
                                        </button>
                                    </>
                                )}

                                <button
                                    onClick={() => { setActiveView('kar_hesaplama'); setDropdownOpen(false); }}
                                    style={{
                                        ...dropdownItemStyle,
                                        color: activeView === 'kar_hesaplama' ? '#F5D56E' : '#C8D4E8',
                                        background: activeView === 'kar_hesaplama' ? 'rgba(212, 167, 49, 0.1)' : 'transparent',
                                    }}
                                    onMouseEnter={(e) => { if (activeView !== 'kar_hesaplama') e.currentTarget.style.background = 'rgba(255,255,255,0.04)'; }}
                                    onMouseLeave={(e) => { if (activeView !== 'kar_hesaplama') e.currentTarget.style.background = 'transparent'; }}
                                >
                                    <span>🍀</span> Kar Hesaplama
                                </button>
                                <button
                                    onClick={() => { setActiveView('piyasa_canli'); setDropdownOpen(false); }}
                                    style={{
                                        ...dropdownItemStyle,
                                        color: activeView === 'piyasa_canli' ? '#F5D56E' : '#C8D4E8',
                                        background: activeView === 'piyasa_canli' ? 'rgba(212, 167, 49, 0.1)' : 'transparent',
                                    }}
                                    onMouseEnter={(e) => { if (activeView !== 'piyasa_canli') e.currentTarget.style.background = 'rgba(255,255,255,0.04)'; }}
                                    onMouseLeave={(e) => { if (activeView !== 'piyasa_canli') e.currentTarget.style.background = 'transparent'; }}
                                >
                                    <span>⚡</span> Piyasa Canlı
                                </button>
                                <button
                                    onClick={() => { setShowProfileModal(true); setDropdownOpen(false); }}
                                    style={{
                                        ...dropdownItemStyle,
                                        color: '#C8D4E8',
                                    }}
                                    onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.04)'; }}
                                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                >
                                    <span>👤</span> Üye Bilgileri
                                </button>

                                <div style={{ height: '1px', background: 'rgba(212, 167, 49, 0.1)', margin: '6px 8px' }} />

                                <button
                                    onClick={handleLogout}
                                    style={{
                                        ...dropdownItemStyle,
                                        color: '#F87171',
                                    }}
                                    onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(239, 68, 68, 0.1)'; }}
                                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                >
                                    <span>🚪</span> Çıkış Yap
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </header>

            {/* Active View Indicator */}
            {
                activeView !== 'dashboard' && (
                    <div className="up-subbar" style={{
                        padding: '12px 32px',
                        background: 'rgba(212, 167, 49, 0.04)',
                        borderBottom: '1px solid rgba(212, 167, 49, 0.1)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                    }}>
                        <button
                            onClick={() => setActiveView('dashboard')}
                            style={{
                                background: 'none', border: 'none', color: '#5A6480',
                                cursor: 'pointer', fontSize: '13px', padding: 0,
                            }}
                        >← Ana Panel</button>
                        <span style={{ color: '#3A4060' }}>|</span>
                        <span style={{ color: '#F5D56E', fontSize: '13px', fontWeight: 600 }}>
                            {viewTitles[activeView]}
                        </span>
                    </div>
                )
            }

            {/* Main Content */}
            <main className="up-main" style={{ padding: '32px', maxWidth: '1200px', margin: '0 auto' }}>

                {/* ═══════════════════════════ DASHBOARD VIEW ═══════════════════════════ */}
                {activeView === 'dashboard' && (
                    <>
                        {/* Welcome Banner */}
                        <div className="up-welcome" style={{
                            background: 'linear-gradient(135deg, rgba(212, 167, 49, 0.1), rgba(212, 167, 49, 0.02))',
                            border: '1px solid rgba(212, 167, 49, 0.2)',
                            borderRadius: '16px',
                            padding: '28px 32px',
                            marginBottom: '28px',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                        }}>
                            <div>
                                <h2 style={{
                                    fontFamily: "'Playfair Display', serif",
                                    fontSize: '24px',
                                    fontWeight: 700,
                                    color: '#F5D56E',
                                    margin: '0 0 6px 0'
                                }}>Hoş Geldiniz, {currentUser?.name?.split(' ')[0] || 'Kullanıcı'}!</h2>
                                <p style={{ color: '#5A6480', fontSize: '14px', margin: 0 }}>
                                    {canEdit
                                        ? 'Kurları güncelleyebilir ve döviz fiyatlarını takip edebilirsiniz.'
                                        : 'Güncel kur ve döviz fiyatlarını buradan takip edebilirsiniz.'}
                                </p>
                            </div>
                            <div className="up-welcome-meta" style={{ textAlign: 'right' }}>
                                <div style={{ fontSize: '12px', color: '#5A6480', marginBottom: '4px' }}>Son Güncelleme</div>
                                <div style={{ fontSize: '14px', color: '#F5D56E', fontWeight: 600 }}>{formatDate(lastUpdated)}</div>
                            </div>
                        </div>

                        {/* Live Rates Summary */}
                        <div className="up-summary-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '16px', marginBottom: '28px' }}>
                            <div style={{
                                background: 'rgba(20, 28, 50, 0.8)',
                                border: '1px solid rgba(212, 167, 49, 0.1)',
                                borderRadius: '14px',
                                padding: '24px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '16px',
                            }}>
                                <div style={{
                                    width: '50px', height: '50px', borderRadius: '12px',
                                    background: 'rgba(245, 213, 110, 0.1)',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    fontSize: '24px'
                                }}>🥇</div>
                                <div>
                                    <div style={{ fontSize: '12px', color: '#5A6480', textTransform: 'uppercase', letterSpacing: '1px' }}>HAS ALTIN</div>
                                    <div style={{ fontSize: '26px', fontWeight: 800, color: '#F5D56E' }}>{liveRates.has}</div>
                                </div>
                            </div>
                            <div style={{
                                background: 'rgba(20, 28, 50, 0.8)',
                                border: '1px solid rgba(212, 167, 49, 0.1)',
                                borderRadius: '14px',
                                padding: '24px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '16px',
                            }}>
                                <div style={{
                                    width: '50px', height: '50px', borderRadius: '12px',
                                    background: 'rgba(96, 165, 250, 0.1)',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    fontSize: '24px'
                                }}>💎</div>
                                <div>
                                    <div style={{ fontSize: '12px', color: '#5A6480', textTransform: 'uppercase', letterSpacing: '1px' }}>ONS</div>
                                    <div style={{ fontSize: '26px', fontWeight: 800, color: '#60A5FA' }}>{liveRates.ons}</div>
                                </div>
                            </div>
                        </div>

                        {/* Edit Info Banner */}
                        {canEdit && (
                            <div style={{
                                background: 'rgba(96, 165, 250, 0.08)',
                                border: '1px solid rgba(96, 165, 250, 0.2)',
                                borderRadius: '12px',
                                padding: '14px 20px',
                                marginBottom: '24px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '10px',
                                color: '#60A5FA',
                                fontSize: '13px',
                                fontWeight: 600,
                            }}>
                                <span style={{ fontSize: '16px' }}>✏️</span>
                                Düzenleme yetkiniz aktif — Alış/Satış değerlerini doğrudan düzenleyebilirsiniz.
                            </div>
                        )}

                        {/* Rate Tables */}
                        <div className="up-tables-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
                            {/* Gold Rates */}
                            <div style={{
                                background: 'rgba(20, 28, 50, 0.8)',
                                border: '1px solid rgba(212, 167, 49, 0.1)',
                                borderRadius: '14px',
                                overflow: 'hidden',
                                minWidth: 0,
                            }}>
                                <div style={{
                                    padding: '18px 24px',
                                    background: 'rgba(0,0,0,0.3)',
                                    borderBottom: '1px solid rgba(212, 167, 49, 0.15)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: '10px'
                                }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                        <span style={{ fontSize: '18px' }}>🥇</span>
                                        <h3 style={{ color: '#F5D56E', fontSize: '15px', fontWeight: 700, margin: 0, letterSpacing: '1px' }}>ALTIN / GÜMÜŞ</h3>
                                    </div>
                                    {canEdit && (
                                        <button onClick={() => handleAddRate('gold')} style={{
                                            background: 'rgba(212, 167, 49, 0.1)',
                                            border: '1px solid rgba(212, 167, 49, 0.3)',
                                            color: '#F5D56E',
                                            padding: '6px 14px',
                                            borderRadius: '8px',
                                            cursor: 'pointer',
                                            fontWeight: 600,
                                            fontSize: '12px',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '6px'
                                        }}>
                                            <span>+</span> Yeni Ekle
                                        </button>
                                    )}
                                </div>
                                <div className="up-table-scroll" style={{ overflowX: 'auto' }}>
                                <table className="up-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                                    <thead>
                                        <tr>
                                            <th style={panelThStyle}>Ürün</th>
                                            <th style={panelThStyle}>Alış ₺</th>
                                            <th style={panelThStyle}>Satış ₺</th>
                                            {canEdit && <th style={{ ...panelThStyle, width: '60px', textAlign: 'center' }}>Görünür</th>}
                                            {canEdit && <th style={{ ...panelThStyle, width: '40px' }}></th>}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {goldRates.map((r, i) => (
                                            <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                                                <td style={{ ...panelTdStyle, color: '#C8D4E8', fontWeight: 600, minWidth: '170px' }}>
                                                    {canEdit ? (
                                                        <input type="text" style={{ ...editableInputStyle, width: '100%', minWidth: '170px', textAlign: 'left' }} value={r.name}
                                                            onChange={(e) => handleGoldRateChange(i, 'name', e.target.value)}
                                                            onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                                            onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'} />
                                                    ) : (
                                                        r.name
                                                    )}
                                                </td>
                                                <td style={panelTdStyle}>
                                                    {canEdit ? (
                                                        <input type="text" style={{ ...editableInputStyle, color: '#4ADE80' }} value={r.buy}
                                                            onChange={(e) => handleGoldRateChange(i, 'buy', e.target.value)}
                                                            onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                                            onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'} />
                                                    ) : (
                                                        <span style={{ color: '#4ADE80', fontWeight: 600 }}>{r.buy}</span>
                                                    )}
                                                </td>
                                                <td style={panelTdStyle}>
                                                    {canEdit ? (
                                                        <input type="text" style={{ ...editableInputStyle, color: '#F87171' }} value={r.sell}
                                                            onChange={(e) => handleGoldRateChange(i, 'sell', e.target.value)}
                                                            onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                                            onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'} />
                                                    ) : (
                                                        <span style={{ color: '#F87171', fontWeight: 600 }}>{r.sell}</span>
                                                    )}
                                                </td>
                                                {canEdit && (
                                                    <>
                                                        <td style={{ ...panelTdStyle, textAlign: 'center' }}>
                                                            <input
                                                                type="checkbox"
                                                                checked={r.isVisible !== false}
                                                                onChange={() => handleToggleRateVisibility(i, 'gold')}
                                                                style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#D4A731' }}
                                                            />
                                                        </td>
                                                        <td style={{ ...panelTdStyle, textAlign: 'center' }}>
                                                            <button
                                                                onClick={() => handleDeleteRate(i, 'gold')}
                                                                style={{
                                                                    background: 'rgba(239, 68, 68, 0.1)',
                                                                    border: '1px solid rgba(239, 68, 68, 0.25)',
                                                                    color: '#F87171',
                                                                    width: '32px',
                                                                    height: '32px',
                                                                    borderRadius: '8px',
                                                                    cursor: 'pointer',
                                                                    display: 'flex',
                                                                    alignItems: 'center',
                                                                    justifyContent: 'center',
                                                                    fontSize: '14px'
                                                                }}
                                                                title="Sil"
                                                            >
                                                                🗑
                                                            </button>
                                                        </td>
                                                    </>
                                                )}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                </div>
                            </div>

                            {/* Currency / Ticker Tabbed Panel */}
                            <div style={{
                                background: 'rgba(20, 28, 50, 0.8)',
                                border: '1px solid rgba(212, 167, 49, 0.1)',
                                borderRadius: '14px',
                                overflow: 'hidden',
                                display: 'flex',
                                flexDirection: 'column',
                                minWidth: 0,
                            }}>
                                {/* Tab Header */}
                                <div style={{
                                    display: 'flex',
                                    borderBottom: '1px solid rgba(212, 167, 49, 0.15)',
                                }}>
                                    <button
                                        onClick={() => setActiveRightTab('currency')}
                                        style={{
                                            flex: 1,
                                            padding: '18px 0',
                                            background: activeRightTab === 'currency' ? 'rgba(96, 165, 250, 0.1)' : 'rgba(0,0,0,0.2)',
                                            border: 'none',
                                            borderBottom: activeRightTab === 'currency' ? '2px solid #60A5FA' : '2px solid transparent',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '10px',
                                            cursor: 'pointer',
                                            transition: 'all 0.3s',
                                        }}
                                    >
                                        <span style={{ fontSize: '18px' }}>💱</span>
                                        <h3 style={{
                                            color: activeRightTab === 'currency' ? '#60A5FA' : '#5A6480',
                                            fontSize: '14px', fontWeight: 700, margin: 0, letterSpacing: '1px'
                                        }}>DÖVİZ</h3>
                                    </button>
                                    <button
                                        onClick={() => setActiveRightTab('ticker')}
                                        style={{
                                            flex: 1,
                                            padding: '18px 0',
                                            background: activeRightTab === 'ticker' ? 'rgba(74, 222, 128, 0.1)' : 'rgba(0,0,0,0.2)',
                                            border: 'none',
                                            borderBottom: activeRightTab === 'ticker' ? '2px solid #4ADE80' : '2px solid transparent',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '10px',
                                            cursor: 'pointer',
                                            transition: 'all 0.3s',
                                        }}
                                    >
                                        <span style={{ fontSize: '18px' }}>📉</span>
                                        <h3 style={{
                                            color: activeRightTab === 'ticker' ? '#4ADE80' : '#5A6480',
                                            fontSize: '14px', fontWeight: 700, margin: 0, letterSpacing: '1px'
                                        }}>ALT BANT</h3>
                                    </button>
                                </div>

                                {/* Table Content */}
                                <div className="up-table-scroll" style={{ flex: 1, overflowY: 'auto', overflowX: 'auto' }}>
                                    {activeRightTab === 'currency' && (
                                        <div style={{
                                            padding: '18px 24px 0',
                                            background: 'rgba(0,0,0,0.3)',
                                            borderBottom: '1px solid rgba(212, 167, 49, 0.15)',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'flex-end',
                                            gap: '10px'
                                        }}>
                                            {canEdit && (
                                                <button onClick={() => handleAddRate('currency')} style={{
                                                    background: 'rgba(96, 165, 250, 0.1)',
                                                    border: '1px solid rgba(96, 165, 250, 0.3)',
                                                    color: '#60A5FA',
                                                    padding: '6px 14px',
                                                    borderRadius: '8px',
                                                    cursor: 'pointer',
                                                    fontWeight: 600,
                                                    fontSize: '12px',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '6px',
                                                    marginBottom: '18px'
                                                }}>
                                                    <span>+</span> Yeni Ekle
                                                </button>
                                            )}
                                        </div>
                                    )}
                                    {activeRightTab === 'ticker' && (
                                        <div style={{
                                            padding: '18px 24px 0',
                                            background: 'rgba(0,0,0,0.3)',
                                            borderBottom: '1px solid rgba(212, 167, 49, 0.15)',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'flex-end',
                                            gap: '10px'
                                        }}>
                                            {canEdit && (
                                                <button onClick={handleAddTickerItem} style={{
                                                    background: 'rgba(74, 222, 128, 0.1)',
                                                    border: '1px solid rgba(74, 222, 128, 0.3)',
                                                    color: '#4ADE80',
                                                    padding: '6px 14px',
                                                    borderRadius: '8px',
                                                    cursor: 'pointer',
                                                    fontWeight: 600,
                                                    fontSize: '12px',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '6px',
                                                    marginBottom: '18px'
                                                }}>
                                                    <span>+</span> Yeni Ekle
                                                </button>
                                            )}
                                        </div>
                                    )}

                                    <table className="up-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                                        <thead>
                                            <tr>
                                                <th style={{ ...panelThStyle, width: '40px' }}></th>
                                                <th style={panelThStyle}>{activeRightTab === 'currency' ? 'Döviz' : 'Başlık'}</th>
                                                <th style={panelThStyle}>{activeRightTab === 'currency' ? 'Alış ₺' : 'Değer'}</th>
                                                <th style={panelThStyle}>{activeRightTab === 'currency' ? 'Satış ₺' : 'Değişim'}</th>
                                                {canEdit && <th style={{ ...panelThStyle, width: '60px', textAlign: 'center' }}>Görünür</th>}
                                                {canEdit && <th style={{ ...panelThStyle, width: '40px' }}></th>}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {activeRightTab === 'currency' ? (
                                                // Currency Rows
                                                currencyRates.map((r, i) => (
                                                    <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                                                        <td style={{ padding: '8px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                                            {canEdit && (
                                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'center' }}>
                                                                    <button
                                                                        onClick={() => moveCurrencyRate(i, 'up')}
                                                                        disabled={i === 0}
                                                                        style={{
                                                                            background: 'transparent',
                                                                            border: 'none',
                                                                            color: i === 0 ? '#333' : '#60A5FA',
                                                                            cursor: i === 0 ? 'default' : 'pointer',
                                                                            fontSize: '12px',
                                                                            padding: '2px',
                                                                            lineHeight: 1
                                                                        }}
                                                                    >▲</button>
                                                                    <button
                                                                        onClick={() => moveCurrencyRate(i, 'down')}
                                                                        disabled={i === currencyRates.length - 1}
                                                                        style={{
                                                                            background: 'transparent',
                                                                            border: 'none',
                                                                            color: i === currencyRates.length - 1 ? '#333' : '#60A5FA',
                                                                            cursor: i === currencyRates.length - 1 ? 'default' : 'pointer',
                                                                            fontSize: '12px',
                                                                            padding: '2px',
                                                                            lineHeight: 1
                                                                        }}
                                                                    >▼</button>
                                                                </div>
                                                            )}
                                                        </td>
                                                        <td style={{ ...panelTdStyle, color: '#C8D4E8', fontWeight: 600, minWidth: '170px' }}>
                                                            {canEdit ? (
                                                                <input type="text" style={{ ...editableInputStyle, width: '100%', minWidth: '170px', textAlign: 'left' }} value={r.name}
                                                                    onChange={(e) => handleCurrencyRateChange(i, 'name', e.target.value)}
                                                                    onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                                                    onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'} />
                                                            ) : (
                                                                r.name
                                                            )}
                                                        </td>
                                                        <td style={panelTdStyle}>
                                                            {canEdit ? (
                                                                <input type="text" style={{ ...editableInputStyle, color: '#4ADE80' }} value={r.buy}
                                                                    onChange={(e) => handleCurrencyRateChange(i, 'buy', e.target.value)}
                                                                    onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                                                    onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'} />
                                                            ) : (
                                                                <span style={{ color: '#4ADE80', fontWeight: 600 }}>{r.buy}</span>
                                                            )}
                                                        </td>
                                                        <td style={panelTdStyle}>
                                                            {canEdit ? (
                                                                <input type="text" style={{ ...editableInputStyle, color: '#F87171' }} value={r.sell}
                                                                    onChange={(e) => handleCurrencyRateChange(i, 'sell', e.target.value)}
                                                                    onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                                                    onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'} />
                                                            ) : (
                                                                <span style={{ color: '#F87171', fontWeight: 600 }}>{r.sell}</span>
                                                            )}
                                                        </td>
                                                        {canEdit && (
                                                            <>
                                                                <td style={{ ...panelTdStyle, textAlign: 'center' }}>
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={r.isVisible !== false}
                                                                        onChange={() => handleToggleRateVisibility(i, 'currency')}
                                                                        style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#D4A731' }}
                                                                    />
                                                                </td>
                                                                <td style={{ ...panelTdStyle, textAlign: 'center' }}>
                                                                    <button
                                                                        onClick={() => handleDeleteRate(i, 'currency')}
                                                                        style={{
                                                                            background: 'rgba(239, 68, 68, 0.1)',
                                                                            border: '1px solid rgba(239, 68, 68, 0.25)',
                                                                            color: '#F87171',
                                                                            width: '32px',
                                                                            height: '32px',
                                                                            borderRadius: '8px',
                                                                            cursor: 'pointer',
                                                                            display: 'flex',
                                                                            alignItems: 'center',
                                                                            justifyContent: 'center',
                                                                            fontSize: '14px'
                                                                        }}
                                                                        title="Sil"
                                                                    >
                                                                        🗑
                                                                    </button>
                                                                </td>
                                                            </>
                                                        )}
                                                    </tr>
                                                ))
                                            ) : (
                                                // Ticker Rows
                                                localTickerItems.map((item, index) => (
                                                    <tr key={index} style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                                                        <td style={{ padding: '8px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                                            {canEdit && (
                                                                <div style={{ display: 'flex', gap: '4px', justifyContent: 'center' }}>
                                                                    <button
                                                                        onClick={() => moveTickerItem(index, 'left')}
                                                                        disabled={index === 0}
                                                                        style={{
                                                                            background: 'transparent',
                                                                            border: 'none',
                                                                            color: index === 0 ? '#333' : '#60A5FA',
                                                                            cursor: index === 0 ? 'default' : 'pointer',
                                                                            fontSize: '16px',
                                                                            padding: '2px',
                                                                            lineHeight: 1
                                                                        }}
                                                                        title="Sola (Öne) Taşı"
                                                                    >◄</button>
                                                                    <button
                                                                        onClick={() => moveTickerItem(index, 'right')}
                                                                        disabled={index === localTickerItems.length - 1}
                                                                        style={{
                                                                            background: 'transparent',
                                                                            border: 'none',
                                                                            color: index === localTickerItems.length - 1 ? '#333' : '#60A5FA',
                                                                            cursor: index === localTickerItems.length - 1 ? 'default' : 'pointer',
                                                                            fontSize: '16px',
                                                                            padding: '2px',
                                                                            lineHeight: 1
                                                                        }}
                                                                        title="Sağa (Arkaya) Taşı"
                                                                    >►</button>
                                                                </div>
                                                            )}
                                                        </td>
                                                        <td style={{ ...panelTdStyle, minWidth: '170px' }}>
                                                            {canEdit ? (
                                                                <input type="text" style={{ ...editableInputStyle, width: '100%', minWidth: '170px', textAlign: 'left' }} value={item.name}
                                                                    onChange={(e) => handleTickerChange(index, 'name', e.target.value)}
                                                                    onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                                                    onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'} />
                                                            ) : (
                                                                <span style={{ color: '#C8D4E8', fontWeight: 600 }}>{item.name}</span>
                                                            )}
                                                        </td>
                                                        <td style={panelTdStyle}>
                                                            {canEdit ? (
                                                                <input type="text" style={{ ...editableInputStyle }} value={item.value}
                                                                    onChange={(e) => handleTickerChange(index, 'value', e.target.value)}
                                                                    onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                                                    onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'} />
                                                            ) : (
                                                                <span style={{ color: '#F5D56E', fontWeight: 600 }}>{item.value}</span>
                                                            )}
                                                        </td>
                                                        <td style={panelTdStyle}>
                                                            {canEdit ? (
                                                                <select
                                                                    value={item.isUp ? 'up' : 'down'}
                                                                    onChange={(e) => handleTickerChange(index, 'isUp', e.target.value === 'up')}
                                                                    style={{
                                                                        ...editableInputStyle,
                                                                        width: 'auto',
                                                                        padding: '6px 8px',
                                                                        color: item.isUp ? '#4ADE80' : '#F87171',
                                                                        fontWeight: 700,
                                                                        background: 'rgba(255, 255, 255, 0.04)',
                                                                        border: '1px solid rgba(255, 255, 255, 0.08)',
                                                                        borderRadius: '8px',
                                                                        appearance: 'none',
                                                                        cursor: 'pointer',
                                                                    }}
                                                                >
                                                                    <option value="up" style={{ background: '#0a0e1a' }}>Yukarı (▲)</option>
                                                                    <option value="down" style={{ background: '#0a0e1a' }}>Aşağı (▼)</option>
                                                                </select>
                                                            ) : (
                                                                <span style={{
                                                                    color: item.isUp ? '#4ADE80' : '#F87171',
                                                                    fontWeight: 600,
                                                                    fontSize: '13px'
                                                                }}>
                                                                    {item.change}
                                                                </span>
                                                            )}
                                                        </td>
                                                        {canEdit && (
                                                            <>
                                                                <td style={{ ...panelTdStyle, textAlign: 'center' }}>
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={item.isVisible !== false}
                                                                        onChange={() => handleToggleTickerVisibility(index)}
                                                                        style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#D4A731' }}
                                                                    />
                                                                </td>
                                                                <td style={{ ...panelTdStyle, textAlign: 'center' }}>
                                                                    <button
                                                                        onClick={() => handleDeleteTickerItem(index)}
                                                                        style={{
                                                                            background: 'rgba(239, 68, 68, 0.1)',
                                                                            border: '1px solid rgba(239, 68, 68, 0.25)',
                                                                            color: '#F87171',
                                                                            width: '32px',
                                                                            height: '32px',
                                                                            borderRadius: '8px',
                                                                            cursor: 'pointer',
                                                                            display: 'flex',
                                                                            alignItems: 'center',
                                                                            justifyContent: 'center',
                                                                            fontSize: '14px'
                                                                        }}
                                                                        title="Sil"
                                                                    >
                                                                        🗑
                                                                    </button>
                                                                </td>
                                                            </>
                                                        )}
                                                    </tr>
                                                ))
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>

                        {/* Save Button */}
                        {canEdit && hasChanges && (
                            <div style={{ marginTop: '24px', display: 'flex', justifyContent: 'flex-end' }}>
                                <button onClick={handleSaveRates} style={{
                                    background: 'linear-gradient(135deg, #D4A731, #8B6914)',
                                    color: '#0a0e1a', padding: '14px 32px', borderRadius: '12px',
                                    border: 'none', fontWeight: 700, fontSize: '14px', cursor: 'pointer',
                                    boxShadow: '0 4px 20px rgba(212, 167, 49, 0.3)',
                                    display: 'flex', alignItems: 'center', gap: '8px', transition: 'all 0.3s',
                                }}
                                    onMouseEnter={(e) => (e.currentTarget.style.filter = 'brightness(1.1)')}
                                    onMouseLeave={(e) => (e.currentTarget.style.filter = 'none')}
                                >
                                    💾 KURLARI GÜNCELLE
                                </button>
                            </div>
                        )}
                    </>
                )}

                {/* ═══════════════════════════ SETTINGS VIEW ═══════════════════════════ */}
                {activeView === 'settings' && (
                    <div>
                        <h2 style={{
                            fontFamily: "'Playfair Display', serif",
                            fontSize: '26px', fontWeight: 700, color: '#F5D56E',
                            marginBottom: '28px',
                        }}>⚙️ Genel Ayarlar</h2>

                        <div className="up-settings-card" style={{
                            background: 'rgba(20, 28, 50, 0.8)',
                            border: '1px solid rgba(212, 167, 49, 0.1)',
                            borderRadius: '14px',
                            padding: '32px',
                        }}>
                            <div style={{ marginBottom: '24px' }}>
                                <label style={{
                                    display: 'block', color: '#8B97B8', fontSize: '13px',
                                    marginBottom: '8px', fontWeight: 600, textTransform: 'uppercase',
                                    letterSpacing: '1px',
                                }}>DÜKKAN İSMİ</label>
                                <input
                                    type="text"
                                    value={localShopName}
                                    onChange={(e) => { setLocalShopName(e.target.value); setSettingsDirty(true); }}
                                    style={{
                                        width: '100%',
                                        padding: '14px 18px',
                                        background: 'rgba(255, 255, 255, 0.04)',
                                        border: '1px solid rgba(255, 255, 255, 0.08)',
                                        borderRadius: '10px',
                                        color: '#C8D4E8',
                                        fontSize: '15px',
                                        fontWeight: 600,
                                        outline: 'none',
                                        transition: 'border-color 0.3s',
                                        boxSizing: 'border-box',
                                    }}
                                    onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                    onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'}
                                />
                            </div>

                            <div style={{ marginBottom: '24px' }}>
                                <label style={{
                                    display: 'block', color: '#8B97B8', fontSize: '13px',
                                    marginBottom: '8px', fontWeight: 600, textTransform: 'uppercase',
                                    letterSpacing: '1px',
                                }}>Bilgilendirme</label>
                                <textarea
                                    value={localScrollingText}
                                    onChange={(e) => { setLocalScrollingText(e.target.value); setSettingsDirty(true); }}
                                    style={{
                                        width: '100%',
                                        padding: '14px 18px',
                                        background: 'rgba(255, 255, 255, 0.04)',
                                        border: '1px solid rgba(255, 255, 255, 0.08)',
                                        borderRadius: '10px',
                                        color: '#C8D4E8',
                                        fontSize: '14px',
                                        outline: 'none',
                                        minHeight: '100px',
                                        resize: 'vertical',
                                        fontFamily: "'DM Sans', sans-serif",
                                        transition: 'border-color 0.3s',
                                        boxSizing: 'border-box',
                                    }}
                                    onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                    onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'}
                                />
                            </div>

                            <div style={{ marginBottom: '24px' }}>
                                <label style={{
                                    display: 'block', color: '#8B97B8', fontSize: '13px',
                                    marginBottom: '8px', fontWeight: 600, textTransform: 'uppercase',
                                    letterSpacing: '1px',
                                }}>QR KOD LİNKİ (Bizi Takip Edin)</label>
                                <input
                                    type="text"
                                    value={localQrUrl}
                                    onChange={(e) => { setLocalQrUrl(e.target.value); setSettingsDirty(true); }}
                                    placeholder="Örn: https://instagram.com/dukkanadi"
                                    style={{
                                        width: '100%',
                                        padding: '14px 18px',
                                        background: 'rgba(255, 255, 255, 0.04)',
                                        border: '1px solid rgba(255, 255, 255, 0.08)',
                                        borderRadius: '10px',
                                        color: '#C8D4E8',
                                        fontSize: '15px',
                                        fontWeight: 600,
                                        outline: 'none',
                                        transition: 'border-color 0.3s',
                                        boxSizing: 'border-box',
                                    }}
                                    onFocus={(e) => e.target.style.borderColor = '#D4A731'}
                                    onBlur={(e) => e.target.style.borderColor = 'rgba(255, 255, 255, 0.08)'}
                                />
                            </div>

                            {/* TV Ekranı Yazı Boyutu Ölçeği */}
                            <div style={{ marginBottom: '24px' }}>
                                <label style={{
                                    display: 'block', color: '#8B97B8', fontSize: '13px',
                                    marginBottom: '8px', fontWeight: 600, textTransform: 'uppercase',
                                    letterSpacing: '1px',
                                }}>TV VİTRİN YAZI BOYUTU ÖLÇEĞİ (%{localFontSize})</label>
                                <input
                                    type="range"
                                    min={80}
                                    max={140}
                                    step={5}
                                    value={localFontSize}
                                    onChange={(e) => { setLocalFontSize(Number(e.target.value)); setSettingsDirty(true); }}
                                    style={{ width: '100%', accentColor: '#D4A731', cursor: 'pointer' }}
                                />
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#5A6480', marginTop: '4px' }}>
                                    <span>%80 (Kompakt)</span>
                                    <span>%100 (Standart)</span>
                                    <span>%140 (Büyük TV)</span>
                                </div>
                            </div>

                            {/* İzole Dükkan Marj Ayarları (Sadece Üye Ekranına Özel) */}
                            {!canEdit && (
                                <div style={{
                                    marginBottom: '28px',
                                    padding: '20px',
                                    borderRadius: '12px',
                                    background: 'rgba(212, 167, 49, 0.06)',
                                    border: '1px solid rgba(212, 167, 49, 0.22)',
                                }}>
                                    <div style={{ fontSize: '14px', fontWeight: 700, color: '#F5D56E', marginBottom: '6px' }}>
                                        🛡️ Dükkanınıza Özel Fiyat Marjı (İzole Vitrin Modu)
                                    </div>
                                    <p style={{ fontSize: '12px', color: '#8B97B8', margin: '0 0 16px 0', lineHeight: 1.5 }}>
                                        Buradan gireceğiniz marj <strong>yalnızca kendi dükkanınızın vitrin/TV ekranına</strong> uygulanır. Ana dernek fiyatlarını veya diğer kuyumcuların panosunu kesinlikle değiştirmez. Alış &gt; Satış ve sıfır/negatif değer koruması devrededir.
                                    </p>
                                    <div className="up-margin-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 140px', gap: '12px' }}>
                                        <div>
                                            <label style={{ display: 'block', color: '#60A5FA', fontSize: '11px', fontWeight: 700, marginBottom: '6px' }}>
                                                ALIŞ MARJI (Merkez Alış − Değer)
                                            </label>
                                            <input
                                                type="number"
                                                step={localMarginType === 'percent' ? '0.1' : '1'}
                                                value={localMarginBuy}
                                                onChange={(e) => { setLocalMarginBuy(e.target.value); setSettingsDirty(true); }}
                                                style={{
                                                    width: '100%', padding: '10px 12px', borderRadius: '8px',
                                                    background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(96,165,250,0.3)',
                                                    color: '#fff', fontSize: '14px', fontWeight: 600, boxSizing: 'border-box',
                                                }}
                                            />
                                        </div>
                                        <div>
                                            <label style={{ display: 'block', color: '#F5D56E', fontSize: '11px', fontWeight: 700, marginBottom: '6px' }}>
                                                SATIŞ MARJI (Merkez Satış + Değer)
                                            </label>
                                            <input
                                                type="number"
                                                step={localMarginType === 'percent' ? '0.1' : '1'}
                                                value={localMarginSell}
                                                onChange={(e) => { setLocalMarginSell(e.target.value); setSettingsDirty(true); }}
                                                style={{
                                                    width: '100%', padding: '10px 12px', borderRadius: '8px',
                                                    background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(212,167,49,0.3)',
                                                    color: '#fff', fontSize: '14px', fontWeight: 600, boxSizing: 'border-box',
                                                }}
                                            />
                                        </div>
                                        <div>
                                            <label style={{ display: 'block', color: '#8B97B8', fontSize: '11px', fontWeight: 700, marginBottom: '6px' }}>
                                                BİRİM
                                            </label>
                                            <select
                                                value={localMarginType}
                                                onChange={(e) => { setLocalMarginType(e.target.value as 'percent' | 'amount'); setSettingsDirty(true); }}
                                                style={{
                                                    width: '100%', padding: '10px 12px', borderRadius: '8px',
                                                    background: '#0a0e1a', border: '1px solid rgba(255,255,255,0.15)',
                                                    color: '#F5D56E', fontSize: '14px', fontWeight: 700, cursor: 'pointer',
                                                }}
                                            >
                                                <option value="percent">Yüzde (%)</option>
                                                <option value="amount">Sabit (TL)</option>
                                            </select>
                                        </div>
                                    </div>
                                </div>
                            )}

                            <button onClick={handleSaveSettings} style={{
                                background: 'linear-gradient(135deg, #D4A731, #8B6914)',
                                color: '#0a0e1a', padding: '14px 32px', borderRadius: '10px',
                                border: 'none', fontWeight: 700, fontSize: '14px', cursor: 'pointer',
                                boxShadow: '0 4px 20px rgba(212, 167, 49, 0.3)',
                                display: 'flex', alignItems: 'center', gap: '8px', transition: 'all 0.3s',
                            }}
                                onMouseEnter={(e) => (e.currentTarget.style.filter = 'brightness(1.1)')}
                                onMouseLeave={(e) => (e.currentTarget.style.filter = 'none')}
                            >
                                💾 AYARLARI KAYDET
                            </button>
                        </div>
                    </div>
                )}

                {/* ═══════════════════════════ HISTORY VIEW ═══════════════════════════ */}
                {activeView === 'history' && (
                    <div>
                        <h2 style={{
                            fontFamily: "'Playfair Display', serif",
                            fontSize: '26px', fontWeight: 700, color: '#F5D56E',
                            marginBottom: '28px',
                        }}>📜 Geçmiş Listeleme</h2>

                        {historyLogs.length === 0 ? (
                            <div style={{
                                background: 'rgba(20, 28, 50, 0.8)',
                                border: '1px solid rgba(212, 167, 49, 0.1)',
                                borderRadius: '14px',
                                padding: '48px',
                                textAlign: 'center',
                                color: '#5A6480',
                            }}>
                                <div style={{ fontSize: '48px', marginBottom: '16px' }}>📭</div>
                                <p style={{ fontSize: '16px', fontWeight: 600 }}>Henüz kayıtlı geçmiş yok</p>
                                <p style={{ fontSize: '13px' }}>Kur güncellemeleri yapıldıkça burada listelenecektir.</p>
                            </div>
                        ) : (
                            <div style={{
                                background: 'rgba(20, 28, 50, 0.8)',
                                border: '1px solid rgba(212, 167, 49, 0.1)',
                                borderRadius: '14px',
                                overflow: 'hidden'
                            }}>
                                <div style={{ overflowX: 'auto' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                                        <thead>
                                            <tr style={{ background: 'rgba(0,0,0,0.2)' }}>
                                                <th style={historyThStyle}>Tarih</th>
                                                <th style={historyThStyle}>Ürün</th>
                                                <th style={historyThStyle}>Tür</th>
                                                <th style={historyThStyle}>Eski Fiyat (Alış/Satış)</th>
                                                <th style={historyThStyle}>Yeni Fiyat (Alış/Satış)</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {historyLogs.map(log => (
                                                <tr key={log.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                                                    <td style={historyTdStyle}>
                                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                                            <span style={{ color: '#F5D56E', fontWeight: 600 }}>{new Date(log.created_at).toLocaleDateString('tr-TR')}</span>
                                                            <span style={{ color: '#8B97B8', fontSize: '11px' }}>{new Date(log.created_at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}</span>
                                                        </div>
                                                    </td>
                                                    <td style={{ ...historyTdStyle, fontWeight: 700, color: '#E2E8F0' }}>{log.item_name}</td>
                                                    <td style={{ ...historyTdStyle, color: log.item_type === 'gold' ? '#F5D56E' : log.item_type === 'currency' ? '#60A5FA' : '#A78BFA' }}>
                                                        {log.item_type === 'gold' ? '🥇 Altın' : log.item_type === 'currency' ? '💱 Döviz' : '📊 Alt Bant'}
                                                    </td>
                                                    <td style={historyTdStyle}>
                                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                                            {log.item_type !== 'ticker' && <span style={{ color: '#9CA3AF' }}>A: <span style={{ textDecoration: 'line-through' }}>{log.old_buy || '-'}</span></span>}
                                                            {log.item_type !== 'ticker' && <span style={{ color: '#9CA3AF' }}>S: <span style={{ textDecoration: 'line-through' }}>{log.old_sell || '-'}</span></span>}
                                                            {log.item_type === 'ticker' && <span style={{ color: '#9CA3AF' }}>Değer: <span style={{ textDecoration: 'line-through' }}>{log.old_buy || '-'}</span></span>}
                                                        </div>
                                                    </td>
                                                    <td style={historyTdStyle}>
                                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                                            {log.item_type !== 'ticker' && <span style={{ color: '#4ADE80' }}>A: {log.new_buy || '-'}</span>}
                                                            {log.item_type !== 'ticker' && <span style={{ color: '#F87171' }}>S: {log.new_sell || '-'}</span>}
                                                            {log.item_type === 'ticker' && <span style={{ color: '#4ADE80' }}>Değer: {log.new_buy || '-'}</span>}
                                                        </div>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* ═══════════════════════════ KAR HESAPLAMA VIEW ═══════════════════════════ */}
                {activeView === 'kar_hesaplama' && (
                    <div style={{ padding: '0 10px' }}>
                        <KarHesaplama />
                    </div>
                )}

                {/* ═══════════════════════════ PIYASA CANLI VIEW ═══════════════════════════ */}
                {activeView === 'piyasa_canli' && (
                    <div style={{ padding: '0 10px' }}>
                        <PriceAlerts liveRates={liveMarketRates} lastUpdate={lastMarketUpdate} error={null} />
                    </div>
                )}



                {/* Footer */}
                <div style={{
                    marginTop: '32px', textAlign: 'center', padding: '16px',
                    color: '#3A4060', fontSize: '12px', letterSpacing: '2px',
                    textTransform: 'uppercase',
                }}>
                    FİYATLAR BİLGİ AMAÇLIDIR • {displaySettings.shopName}
                </div>
            </main>

            {/* User Profile Modal */}
            <ProfileModal isOpen={showProfileModal} onClose={() => setShowProfileModal(false)} />

            {/* PC EXE / Android TV APK Yazılım Güncelleme Onay Penceresi */}
            <AppUpdateModal
                isOpen={showInstallModal}
                platform={updaterPlatform}
                status={updaterStatus}
                onConfirmInstall={confirmInstallUpdate}
                onClose={closeInstallModal}
            />

            <DeviceInstallModal
                isOpen={showDeviceInstallModal}
                onClose={() => setShowDeviceInstallModal(false)}
            />

            {/* Announcements Popup */}
            {showAnnouncementsPopup && (
                <div style={{
                    position: 'fixed',
                    top: 0, left: 0, right: 0, bottom: 0,
                    background: 'rgba(5, 8, 15, 0.85)',
                    backdropFilter: 'blur(10px)',
                    zIndex: 9999,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '24px',
                    animation: 'fadeIn 0.2s ease'
                }}>
                    <div style={{
                        background: '#0B0F19',
                        border: '1px solid rgba(212, 167, 49, 0.2)',
                        borderRadius: '16px',
                        width: '100%',
                        maxWidth: '1200px',
                        height: '90vh',
                        display: 'flex',
                        flexDirection: 'column',
                        boxShadow: '0 24px 60px rgba(0,0,0,0.8)',
                        overflow: 'hidden'
                    }}>
                        <div style={{
                            padding: '16px 24px',
                            borderBottom: '1px solid rgba(255,255,255,0.05)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            background: '#0F172A'
                        }}>
                            <div className="up-header-actions" style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                <span style={{ fontSize: '20px' }}>📢</span>
                                <h2 style={{ margin: 0, fontSize: '18px', color: '#D4A731', fontWeight: 700, letterSpacing: '1px' }}>
                                    DUYURU YÖNETİMİ
                                </h2>
                            </div>
                            <button
                                onClick={() => setShowAnnouncementsPopup(false)}
                                style={{
                                    background: 'rgba(239, 68, 68, 0.1)',
                                    border: '1px solid rgba(239, 68, 68, 0.2)',
                                    color: '#ef4444',
                                    width: '32px',
                                    height: '32px',
                                    borderRadius: '8px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    cursor: 'pointer',
                                    fontSize: '16px',
                                    transition: 'all 0.2s'
                                }}
                                onMouseEnter={e => e.currentTarget.style.background = 'rgba(239, 68, 68, 0.2)'}
                                onMouseLeave={e => e.currentTarget.style.background = 'rgba(239, 68, 68, 0.1)'}
                            >
                                ✕
                            </button>
                        </div>
                        <div style={{ flex: 1, overflowY: 'auto', background: '#080b13' }}>
                            <Announcements />
                        </div>
                    </div>
                </div>
            )}
        </div >
    );
};



const historyThStyle: React.CSSProperties = {
    textAlign: 'left', padding: '8px 12px', fontSize: '11px',
    fontWeight: 700, color: '#5A6480', textTransform: 'uppercase',
    letterSpacing: '1px', borderBottom: '1px solid rgba(255,255,255,0.06)',
};

const historyTdStyle: React.CSSProperties = {
    padding: '10px 12px', fontSize: '13px', color: '#8B97B8',
};

export default UserPanel;
