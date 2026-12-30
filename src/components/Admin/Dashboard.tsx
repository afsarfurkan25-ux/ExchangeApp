import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useExchange } from '../../hooks/useExchange';
import type { TickerItem, Rate, Member } from '../../context/ExchangeContext';
import UserTracking from './UserTracking';
import KarHesaplama from './KarHesaplama';
import Announcements from './Announcements';
import PriceAlerts from './PriceAlerts';
import LiveMarketMargins from './LiveMarketMargins';
import NotificationBell from '../Shared/NotificationBell';
import ProfileModal from '../Shared/ProfileModal';
import AppUpdateModal from '../Shared/AppUpdateModal';
import DeviceInstallModal from '../Shared/DeviceInstallModal';
import TvDiagnosticsPanel from '../Shared/TvDiagnosticsPanel';
import PublicReleaseBanner from '../Shared/PublicReleaseBanner';
import WebOtaReleaseCard, { StagedReleaseBadge } from './WebOtaReleaseCard';
import { useAppUpdater } from '../../hooks/useAppUpdater';

import { Zap } from 'lucide-react';
import './Members.css';
import './History.css';
import DOMPurify from 'dompurify';

import HistoryPanel from './HistoryPanel';
import MemberManagement from './MemberManagement';
import RateManagement from './RateManagement';
import {
    validateRateList,
    validateTickerItemValue,
    parseTurkishPrice,
    detectSuspiciousPriceDrops,
    isEmptySellValue,
    formatRatesForEditor,
    DEFAULT_RIGHT_PANEL_WIDTH,
    DEFAULT_PRODUCT_COL_WIDTH,
    DEFAULT_PRICE_FONT_SIZE,
    DEFAULT_BOTTOM_BAR_SCALE,
    DEFAULT_BOTTOM_BAR_FONT_SIZE,
    clampRightPanelWidth,
    clampProductColWidth,
    clampDisplayFontSize,
    clampPriceFontSize,
    clampBottomBarScale,
    clampBottomBarFontSize,
} from '../../utils/priceGuard';

const Dashboard: React.FC = () => {
    const navigate = useNavigate();
    const context = useExchange();
    const { settings, updateSettings, memberPreferences, updateMemberPreferences, rates, updateRates, tickerItems, updateTickerItems, members, updateMembers, setMemberScreenLocked, deleteMembers, updateMemberPassword, historyLogs, clearHistory, logoutUser, currentUser, refreshTables, liveMarketRates, refreshAllData } = context;
    const ownShopName = (memberPreferences?.shopName || currentUser?.shopName || settings.shopName).trim() || settings.shopName;
    const ownDisplayFontSize = clampDisplayFontSize(memberPreferences?.displayFontSize ?? settings.displayFontSize ?? 100);
    const ownPriceFontSize = clampPriceFontSize(memberPreferences?.priceFontSize ?? settings.priceFontSize ?? DEFAULT_PRICE_FONT_SIZE);
    const ownBottomBarScale = clampBottomBarScale(memberPreferences?.bottomBarScale ?? settings.bottomBarScale ?? DEFAULT_BOTTOM_BAR_SCALE);
    const ownBottomBarFontSize = clampBottomBarFontSize(memberPreferences?.bottomBarFontSize ?? settings.bottomBarFontSize ?? DEFAULT_BOTTOM_BAR_FONT_SIZE);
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
    const refreshTimersRef = React.useRef<ReturnType<typeof setTimeout>[]>([]);

    useEffect(() => {
        const timers = refreshTimersRef.current;
        return () => {
            timers.forEach(clearTimeout);
        };
    }, []);

    const handleGetUpdates = async () => {
        await triggerGetUpdates(refreshAllData, () => {
            setSettingsDirty(false);
            setRatesDirty(false);
            setTickerDirty(false);
            setMembersDirty(false);
        });
    };

    const [localShopName, setLocalShopName] = useState(ownShopName);
    const [localTicker, setLocalTicker] = useState(settings.scrollingText);
    const [localQrUrl, setLocalQrUrl] = useState(settings.qrUrl || "");
    const [localIsApiMode, setLocalIsApiMode] = useState<boolean>(Boolean(settings.isApiMode));
    const [localMargin, setLocalMargin] = useState<string>(String(settings.margin ?? 0));
    const [localRates, setLocalRates] = useState(() => formatRatesForEditor(rates));
    const [localChartItems, setLocalChartItems] = useState<string[]>(() => {
        const eligibleNames = rates
            .filter((r) => r.isVisible !== false && !isEmptySellValue(r.sell))
            .map((r) => r.name.trim())
            .filter(Boolean);
        const eligibleSet = new Set(eligibleNames);
        if (Array.isArray(settings.chartItems) && settings.chartItems.length > 0) {
            const matched = settings.chartItems.map((n) => n.trim()).filter((n) => eligibleSet.has(n));
            if (matched.length > 0) return matched;
        }
        return eligibleNames;
    });
    const [localTickerItems, setLocalTickerItems] = useState(tickerItems);
    const [localMembers, setLocalMembers] = useState(members);
    const [settingsDirty, setSettingsDirty] = useState(false);
    const [ratesDirty, setRatesDirty] = useState(false);
    const [tickerDirty, setTickerDirty] = useState(false);
    const [membersDirty, setMembersDirty] = useState(false);
    const [activeTab, setActiveTab] = useState<'home' | 'rates' | 'members' | 'history' | 'user_tracking' | 'kar_hesaplama' | 'announcements' | 'diagnostics'>('home');
    const [isSidebarOpen, setIsSidebarOpen] = useState(() => typeof window === 'undefined' || window.innerWidth > 768);

    const [dropdownOpen, setDropdownOpen] = useState(false);
    const [showProfileModal, setShowProfileModal] = useState(false);
    const [showDeviceInstallModal, setShowDeviceInstallModal] = useState(false);

    const [bulkPercentage, setBulkPercentage] = useState<string>('0');
    const [percentAnim, setPercentAnim] = useState(false);
    const [updateOverlayAnim, setUpdateOverlayAnim] = useState(false);

    const animatePercent = () => {
        setPercentAnim(true);
        refreshTimersRef.current.push(setTimeout(() => setPercentAnim(false), 150));
    };

    const handlePercentIncrease = () => {
        setBulkPercentage(prev => {
            let val = parseInt(prev || '0');
            if (val < 100) { val++; animatePercent(); }
            return val.toString();
        });
    };

    const handlePercentDecrease = () => {
        setBulkPercentage(prev => {
            let val = parseInt(prev || '0');
            if (val > -100) { val--; animatePercent(); }
            return val.toString();
        });
    };

    const handlePercentReset = () => {
        setBulkPercentage('0');
        animatePercent();
    };

    const [bulkBuyAmount, setBulkBuyAmount] = useState<number>(0);
    const [bulkSellAmount, setBulkSellAmount] = useState<number>(0);
    const [buyAnim, setBuyAnim] = useState(false);
    const [sellAnim, setSellAnim] = useState(false);
    const [buyOverlayAnim, setBuyOverlayAnim] = useState(false);
    const [sellOverlayAnim, setSellOverlayAnim] = useState(false);

    const animateBuy = () => { setBuyAnim(true); refreshTimersRef.current.push(setTimeout(() => setBuyAnim(false), 150)); };
    const animateSell = () => { setSellAnim(true); refreshTimersRef.current.push(setTimeout(() => setSellAnim(false), 150)); };




    const [localFontSize, setLocalFontSize] = useState(ownDisplayFontSize);
    const [localPriceFontSize, setLocalPriceFontSize] = useState<number>(ownPriceFontSize);
    const [localRightPanelWidth, setLocalRightPanelWidth] = useState<number>(
        clampRightPanelWidth(settings.rightPanelWidth ?? DEFAULT_RIGHT_PANEL_WIDTH)
    );
    const [localProductColWidth, setLocalProductColWidth] = useState<number>(
        clampProductColWidth(settings.productColWidth ?? DEFAULT_PRODUCT_COL_WIDTH)
    );
    const [localBottomBarScale, setLocalBottomBarScale] = useState<number>(ownBottomBarScale);
    const [localBottomBarFontSize, setLocalBottomBarFontSize] = useState<number>(ownBottomBarFontSize);

    const error: string | null = null; // proxy kaldırıldı, hata kaynağı yok



    // Save Popup State
    const [showSavePopup, setShowSavePopup] = useState(false);
    const [savePopupSummary, setSavePopupSummary] = useState('');

    // Member Selection State
    const [selectedMemberIds, setSelectedMemberIds] = useState<Set<string>>(new Set());

    // Member Filters
    const [memberSearch, setMemberSearch] = useState('');
    const [memberRoleFilter, setMemberRoleFilter] = useState('');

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

    const getRoleBadge = (role: string) => {
        const colors: Record<string, { bg: string; text: string; border: string }> = {
            'Admin': { bg: 'rgba(239, 68, 68, 0.15)', text: '#F87171', border: 'rgba(239, 68, 68, 0.3)' },
            'Yönetici': { bg: 'rgba(96, 165, 250, 0.15)', text: '#60A5FA', border: 'rgba(96, 165, 250, 0.3)' },
            'Üye': { bg: 'rgba(156, 163, 175, 0.15)', text: '#9CA3AF', border: 'rgba(156, 163, 175, 0.3)' },
        };
        return colors[role] || colors['Üye'];
    };

    const roleBadge = getRoleBadge(currentUser?.role || 'Admin');

    const parsePrice = (priceStr: string | number) => {
        if (typeof priceStr === 'number') return Number.isFinite(priceStr) ? priceStr : 0;
        const parsed = parseTurkishPrice(String(priceStr));
        return parsed !== null ? parsed : 0;
    };


    // Piyasa verisi artık live_rates tablosundan realtime geliyor;
    // eskiden localhost proxy'sine üç ayrı istek atılıyordu.
    const validLiveTimestamps = liveMarketRates
        .map(l => Date.parse(l.updated_at))
        .filter(Number.isFinite);
    const lastHomeUpdate = validLiveTimestamps.length > 0
        ? new Date(Math.max(...validLiveTimestamps))
        : null;

    // Yönetim panelinin ihtiyaç duyduğu tablolar; panel açıldığında veya sekmeye girildiğinde
    useEffect(() => {
        refreshTables(['members', 'history_logs']);
    }, [refreshTables]);

    useEffect(() => {
        if (activeTab === 'members') {
            refreshTables(['members']);
        } else if (activeTab === 'history') {
            refreshTables(['history_logs']);
        }
    }, [activeTab, refreshTables]);

    // Sync local editable states cleanly when context references update (preserving unsaved dirty edits — BUG-01)
    const [prevMembers, setPrevMembers] = useState(members);
    if (prevMembers !== members) {
        setPrevMembers(members);
        if (!membersDirty) {
            setLocalMembers(members);
        }
    }

    const [prevOwnShopName, setPrevOwnShopName] = useState(ownShopName);
    if (prevOwnShopName !== ownShopName) {
        setPrevOwnShopName(ownShopName);
        if (!settingsDirty) {
            setLocalShopName(ownShopName);
        }
    }

    const [prevOwnPriceFontSize, setPrevOwnPriceFontSize] = useState(ownPriceFontSize);
    if (prevOwnPriceFontSize !== ownPriceFontSize) {
        setPrevOwnPriceFontSize(ownPriceFontSize);
        if (!settingsDirty) {
            setLocalPriceFontSize(ownPriceFontSize);
        }
    }

    const [prevOwnDisplayFontSize, setPrevOwnDisplayFontSize] = useState(ownDisplayFontSize);
    if (prevOwnDisplayFontSize !== ownDisplayFontSize) {
        setPrevOwnDisplayFontSize(ownDisplayFontSize);
        if (!settingsDirty) {
            setLocalFontSize(ownDisplayFontSize);
        }
    }

    const [prevOwnBottomBarScale, setPrevOwnBottomBarScale] = useState(ownBottomBarScale);
    if (prevOwnBottomBarScale !== ownBottomBarScale) {
        setPrevOwnBottomBarScale(ownBottomBarScale);
        if (!tickerDirty) {
            setLocalBottomBarScale(ownBottomBarScale);
        }
    }

    const [prevOwnBottomBarFontSize, setPrevOwnBottomBarFontSize] = useState(ownBottomBarFontSize);
    if (prevOwnBottomBarFontSize !== ownBottomBarFontSize) {
        setPrevOwnBottomBarFontSize(ownBottomBarFontSize);
        if (!tickerDirty) {
            setLocalBottomBarFontSize(ownBottomBarFontSize);
        }
    }

    const [prevSettings, setPrevSettings] = useState(settings);
    if (prevSettings !== settings) {
        setPrevSettings(settings);
        if (!settingsDirty) {
            setLocalTicker(settings.scrollingText);
            setLocalQrUrl(settings.qrUrl || "");
            setLocalRightPanelWidth(clampRightPanelWidth(settings.rightPanelWidth ?? DEFAULT_RIGHT_PANEL_WIDTH));
            setLocalProductColWidth(clampProductColWidth(settings.productColWidth ?? DEFAULT_PRODUCT_COL_WIDTH));
            setLocalIsApiMode(Boolean(settings.isApiMode));
            setLocalMargin(String(settings.margin ?? 0));
            const eligibleNames = rates
                .filter((r) => r.isVisible !== false && !isEmptySellValue(r.sell))
                .map((r) => r.name.trim())
                .filter(Boolean);
            const eligibleSet = new Set(eligibleNames);
            if (Array.isArray(settings.chartItems) && settings.chartItems.length > 0) {
                const matched = settings.chartItems.map((n) => n.trim()).filter((n) => eligibleSet.has(n));
                setLocalChartItems(matched.length > 0 ? matched : eligibleNames);
            } else {
                setLocalChartItems(eligibleNames);
            }
        }
    }

    const [prevRates, setPrevRates] = useState(rates);
    if (prevRates !== rates) {
        setPrevRates(rates);
        if (!ratesDirty) {
            setLocalRates(formatRatesForEditor(rates));
            if (!settingsDirty) {
                const eligibleNames = rates
                    .filter((r) => r.isVisible !== false && !isEmptySellValue(r.sell))
                    .map((r) => r.name.trim())
                    .filter(Boolean);
                const eligibleSet = new Set(eligibleNames);
                if (Array.isArray(settings.chartItems) && settings.chartItems.length > 0) {
                    const matched = settings.chartItems.map((n) => n.trim()).filter((n) => eligibleSet.has(n));
                    setLocalChartItems(matched.length > 0 ? matched : eligibleNames);
                } else {
                    setLocalChartItems(eligibleNames);
                }
            }
        }
    }

    const [prevTickerItems, setPrevTickerItems] = useState(tickerItems);
    if (prevTickerItems !== tickerItems) {
        setPrevTickerItems(tickerItems);
        if (!tickerDirty) {
            setLocalTickerItems(tickerItems);
        }
    }

    const renderHome = () => {
        return (
            <>
                <LiveMarketMargins />
                <PriceAlerts liveRates={liveMarketRates} lastUpdate={lastHomeUpdate} error={error} />
            </>
        );
    };



    const saveCalculatedRates = async (ratesToSave: Rate[], source: 'manuel' | 'toplu' = 'manuel'): Promise<boolean> => {
        const calculatedRates = ratesToSave.map(newRate => {
            const oldRate = rates.find(r => r.id === newRate.id);
            let change = '0.00';

            if (oldRate) {
                if (!isEmptySellValue(newRate.sell) && !isEmptySellValue(oldRate.sell)) {
                    const oldSell = parsePrice(oldRate.sell);
                    const newSell = parsePrice(newRate.sell);
                    if (oldSell !== newSell && oldSell !== 0) {
                        const diff = ((newSell - oldSell) / oldSell) * 100;
                        change = diff.toFixed(2);
                    } else {
                        change = oldRate.change || '0.00';
                    }
                } else {
                    const oldBuy = parsePrice(oldRate.buy);
                    const newBuy = parsePrice(newRate.buy);
                    if (oldBuy !== newBuy && oldBuy !== 0) {
                        const diff = ((newBuy - oldBuy) / oldBuy) * 100;
                        change = diff.toFixed(2);
                    } else if (isEmptySellValue(newRate.sell) !== isEmptySellValue(oldRate.sell)) {
                        change = '0.00';
                    } else {
                        change = oldRate.change || '0.00';
                    }
                }
            } else if (newRate.change) {
                change = newRate.change;
            }

            return { ...newRate, change };
        });

        const check = validateRateList(calculatedRates);
        if (!check.valid) {
            alert('Fiyat Güvenlik Koruması — İşlem Durduruldu:\n\n• ' + check.errors.join('\n• '));
            return false;
        }

        const dropWarnings = detectSuspiciousPriceDrops(calculatedRates, rates);
        if (dropWarnings.length > 0) {
            const confirmed = window.confirm(
                '⚠️ ŞÜPHELİ FİYAT / BİNLİK NOKTA UYARISI:\n\n• ' +
                dropWarnings.join('\n• ') +
                '\n\nBu fiyatları gerçekten vitrine yayınlamak istediğinize emin misiniz?'
            );
            if (!confirmed) return false;
        }

        setLocalRates(formatRatesForEditor(check.sanitized));
        const ok = await updateRates(check.sanitized, source);
        if (ok) {
            setRatesDirty(false);
        }
        return ok;
    };

    const handleBuySave = async () => {
        if (bulkBuyAmount === 0) return;
        const amount = bulkBuyAmount;
        const newRates = localRates.map(rate => ({
            ...rate,
            buy: (parsePrice(rate.buy) + amount).toFixed(2),
            isManual: true,
        }));
        const ok = await saveCalculatedRates(newRates, 'toplu');
        if (!ok) return;
        setBulkBuyAmount(0);
        setBuyOverlayAnim(true);
        refreshTimersRef.current.push(setTimeout(() => setBuyOverlayAnim(false), 1500));
    };

    const handleSellSave = async () => {
        if (bulkSellAmount === 0) return;
        const amount = bulkSellAmount;
        const newRates = localRates.map(rate => (
            isEmptySellValue(rate.sell)
                ? rate
                : {
                    ...rate,
                    sell: (parsePrice(rate.sell) + amount).toFixed(2),
                    isManual: true,
                }
        ));
        const ok = await saveCalculatedRates(newRates, 'toplu');
        if (!ok) return;
        setBulkSellAmount(0);
        setSellOverlayAnim(true);
        refreshTimersRef.current.push(setTimeout(() => setSellOverlayAnim(false), 1500));
    };

    const handleBulkUpdate = async () => {
        const percentVal = parseTurkishPrice(bulkPercentage) ?? NaN;
        if (isNaN(percentVal) || percentVal === 0) {
            alert('Lütfen 0\'dan farklı bir yüzde giriniz.');
            return;
        }

        const operation = percentVal > 0 ? 'increase' : 'decrease';
        const percent = Math.abs(percentVal);

        if (!window.confirm(`Tüm fiyatları %${percent} oranında ${operation === 'increase' ? 'artırmak' : 'azaltmak'} istediğinize emin misiniz?`)) {
            return;
        }

        const newRates = localRates.map(rate => {
            const formatPrice = (priceNum: number) => {
                return priceNum.toFixed(2); // Keep 2 decimal places standard
            };

            const currentBuy = parsePrice(rate.buy);
            const hasSell = !isEmptySellValue(rate.sell);
            const currentSell = hasSell ? parsePrice(rate.sell) : 0;

            let newBuy = currentBuy;
            let newSell = currentSell;

            const factor = percent / 100;

            if (operation === 'increase') {
                newBuy += currentBuy * factor;
                if (hasSell) newSell += currentSell * factor;
            } else {
                newBuy -= currentBuy * factor;
                if (hasSell) newSell -= currentSell * factor;
            }

            return {
                ...rate,
                buy: formatPrice(newBuy),
                sell: hasSell ? formatPrice(newSell) : '',
                isManual: true,
            };
        });

        const ok = await saveCalculatedRates(newRates, 'toplu');
        if (!ok) return;
        setUpdateOverlayAnim(true);
        refreshTimersRef.current.push(setTimeout(() => setUpdateOverlayAnim(false), 1500));
    };

    const handleSaveSettings = async () => {
        const parsedMargin = Number(String(localMargin).replace(',', '.'));
        if (!Number.isFinite(parsedMargin) || parsedMargin <= -100 || parsedMargin >= 100) {
            alert('Merkez genel marj değeri -100 ile +100 arasında geçerli bir sayı olmalıdır.');
            return;
        }

        // 0. Alt bant verilerini kur güncellemesinden (ve zil sesinden) ÖNCE doğrula ki hatalı girdi yarım kayıt bırakmasın
        for (const item of localTickerItems) {
            if (!item.name || !item.name.trim()) {
                alert('Alt bant ürün adı boş bırakılamaz.');
                return;
            }
            const tCheck = validateTickerItemValue(item);
            if (!tCheck.valid) {
                alert(tCheck.error || `"${item.name}" alt bant değeri geçersiz (${item.value}).`);
                return;
            }
        }

        // 1. Önce kurların matematiksel geçerliliğini doğrula ve kaydet
        const ratesOk = await saveCalculatedRates(localRates);
        if (!ratesOk) return;

        // Yalnızca Fiyat Yönetimi tablosunda gerçekten mevcut ve satış fiyatı olan ürünlerin grafik barına kaydedilmesine izin ver
        const validFiyatYonetimiSet = new Set(
            localRates
                .filter((r) => r.isVisible !== false && !isEmptySellValue(r.sell))
                .map((r) => r.name.trim())
                .filter(Boolean)
        );
        const sanitizedChartItems = localChartItems
            .map((n) => n.trim())
            .filter((n) => validFiyatYonetimiSet.has(n));
        const effectiveChartItemsToSave = sanitizedChartItems.length > 0
            ? sanitizedChartItems
            : Array.from(validFiyatYonetimiSet);

        const cleanShopName = localShopName.trim() || ownShopName;

        // 2. Merkez ayarları kaydet (mağaza adı ve TÜM büyüklük ayarları kullanıcıya özel olduğu için global değerler korunur)
        const settingsOk = await updateSettings({
            ...settings,
            shopName: settings.shopName,
            scrollingText: localTicker,
            qrUrl: localQrUrl,
            displayFontSize: settings.displayFontSize,
            rightPanelWidth: clampRightPanelWidth(localRightPanelWidth),
            productColWidth: clampProductColWidth(localProductColWidth),
            bottomBarScale: settings.bottomBarScale,
            bottomBarFontSize: settings.bottomBarFontSize,
            isApiMode: localIsApiMode,
            margin: parsedMargin,
            chartItems: effectiveChartItemsToSave,
        });
        if (!settingsOk) {
            alert('Genel ayarlar veritabanına kaydedilemedi.');
            return;
        }

        // 2b. Kullanıcının (Admin / Yönetici) kendi mağaza adını ve tüm büyüklük ayarlarını izole olarak kaydet
        const cleanDisplayFontSize = clampDisplayFontSize(localFontSize);
        const cleanPriceFontSize = clampPriceFontSize(localPriceFontSize);
        const cleanBarScale = clampBottomBarScale(localBottomBarScale);
        const cleanBarFont = clampBottomBarFontSize(localBottomBarFontSize);
        const shopNameChanged =
            cleanShopName !== ownShopName ||
            cleanShopName !== (memberPreferences?.shopName || '').trim() ||
            cleanShopName !== (currentUser?.shopName || '').trim();
        const displayFontChanged = cleanDisplayFontSize !== ownDisplayFontSize;
        const priceFontChanged = cleanPriceFontSize !== clampPriceFontSize(memberPreferences?.priceFontSize ?? DEFAULT_PRICE_FONT_SIZE);
        const barScaleChanged = cleanBarScale !== ownBottomBarScale || memberPreferences?.bottomBarScale !== undefined;
        const barFontChanged = cleanBarFont !== ownBottomBarFontSize || memberPreferences?.bottomBarFontSize !== undefined;
        if (currentUser && (shopNameChanged || displayFontChanged || priceFontChanged || barScaleChanged || barFontChanged)) {
            const prefRes = await updateMemberPreferences({
                shopName: cleanShopName,
                ...(displayFontChanged ? { displayFontSize: cleanDisplayFontSize } : {}),
                priceFontSize: cleanPriceFontSize,
                ...(barScaleChanged ? { bottomBarScale: cleanBarScale } : {}),
                ...(barFontChanged ? { bottomBarFontSize: cleanBarFont } : {}),
            });
            if (!prefRes.ok) {
                alert('Kullanıcı ayarları kaydedilemedi: ' + (prefRes.error || 'Yetki hatası'));
                return;
            }
        }
        setLocalShopName(cleanShopName);
        setLocalFontSize(cleanDisplayFontSize);
        setLocalPriceFontSize(cleanPriceFontSize);
        setLocalBottomBarScale(cleanBarScale);
        setLocalBottomBarFontSize(cleanBarFont);
        setSettingsDirty(false);

        if (currentUser?.id) {
            const userKey = `userPanelSettings_${currentUser.id}`;
            const userSettings = {
                shopName: cleanShopName,
                scrollingText: localTicker,
                qrUrl: localQrUrl
            };
            localStorage.setItem(userKey, JSON.stringify(userSettings));
        }

        // 3. Alt bant verilerini kaydet ve sonucu bekle
        const tickerOk = await updateTickerItems(localTickerItems);
        if (!tickerOk) return;
        setTickerDirty(false);

        // 4. Yalnızca üyelerde bekleyen değişiklik varsa üyeleri kaydet
        if (membersDirty) {
            const membersOk = await updateMembers(localMembers);
            if (!membersOk) return;
            setMembersDirty(false);
        }

        // Populate summary and show popup
        setSavePopupSummary(
            `<div style="display:flex;justify-content:space-between">
                <span>📅 Tarih / Saat</span>
                <strong style="color:#e2e8f0">${new Date().toLocaleString('tr-TR')}</strong>
             </div>`
        );
        setShowSavePopup(true);
    };

    const handleSaveMembersOnly = async () => {
        const membersOk = await updateMembers(localMembers);
        if (!membersOk) return;
        setMembersDirty(false);
        setSavePopupSummary(
            `<div style="display:flex;justify-content:space-between">
                <span>👥 Üye Yönetimi</span>
                <strong style="color:#4ADE80">${localMembers.length} üye kaydı güncellendi</strong>
             </div>`
        );
        setShowSavePopup(true);
    };

    const handleSaveTickerOnly = async () => {
        const tickerOk = await updateTickerItems(localTickerItems);
        if (!tickerOk) return;
        const cleanBarScale = clampBottomBarScale(localBottomBarScale);
        const cleanBarFont = clampBottomBarFontSize(localBottomBarFontSize);
        // Alt bant yükseklik ve ürün yazı boyutu her kullanıcıya özel kaydedilir (diğer kullanıcıları etkilemez)
        const prefRes = await updateMemberPreferences({
            bottomBarScale: cleanBarScale,
            bottomBarFontSize: cleanBarFont,
        });
        if (!prefRes.ok) {
            alert('Alt bant verileri kaydedildi ancak kişisel alt bant boyutu kaydedilemedi: ' + (prefRes.error || 'Yetki hatası'));
            return;
        }
        setLocalBottomBarScale(cleanBarScale);
        setLocalBottomBarFontSize(cleanBarFont);
        setTickerDirty(false);
        setSavePopupSummary(
            `<div style="display:flex;justify-content:space-between">
                <span>📉 Alt Bant Verileri & Kişisel Boyut</span>
                <strong style="color:#4ADE80">${localTickerItems.length} kayıt • Y:%${cleanBarScale} / W:%${cleanBarFont}</strong>
             </div>`
        );
        setShowSavePopup(true);
    };



    const handleSaveChartItemsOnly = async () => {
        const eligibleSet = new Set(
            localRates
                .filter((r) => r.isVisible !== false && !isEmptySellValue(r.sell))
                .map((r) => r.name.trim())
                .filter(Boolean)
        );
        const validSelected = localChartItems.map((n) => n.trim()).filter((n) => eligibleSet.has(n));
        if (validSelected.length === 0) {
            alert('Lütfen sağ grafik alanında gösterilecek (görünür ve satış fiyatı girilmiş) en az 1 Fiyat Yönetimi ürünü seçin.');
            return;
        }
        const ok = await updateSettings({
            ...settings,
            chartItems: validSelected,
            rightPanelWidth: clampRightPanelWidth(localRightPanelWidth),
            productColWidth: clampProductColWidth(localProductColWidth),
            bottomBarScale: settings.bottomBarScale,
            bottomBarFontSize: settings.bottomBarFontSize,
        });
        if (!ok) {
            alert('Grafik barı seçimi veritabanına kaydedilemedi.');
            return;
        }
        setLocalChartItems(validSelected);
        const hasOtherUnsavedSettings =
            localShopName.trim() !== ownShopName ||
            localTicker !== settings.scrollingText ||
            (localQrUrl || '') !== (settings.qrUrl || '') ||
            localFontSize !== ownDisplayFontSize ||
            localPriceFontSize !== ownPriceFontSize ||
            localIsApiMode !== Boolean(settings.isApiMode) ||
            String(localMargin) !== String(settings.margin ?? 0);
        if (!hasOtherUnsavedSettings) {
            setSettingsDirty(false);
        }
        setSavePopupSummary(
            `<div style="display:flex;justify-content:space-between">
                <span>📊 Sağ Grafik Barı</span>
                <strong style="color:#4ADE80">${validSelected.length === 1 ? `${DOMPurify.sanitize(validSelected[0])} sabitlendi` : `${validSelected.length} ürün seçildi`}</strong>
             </div>`
        );
        setShowSavePopup(true);
    };

    const handleToggleChartItem = (productName: string) => {
        const clean = productName.trim();
        if (!clean) return;
        setLocalChartItems((prev) =>
            prev.includes(clean) ? prev.filter((n) => n !== clean) : [...prev, clean]
        );
        setSettingsDirty(true);
    };

    const handleRateChange = (index: number, field: 'buy' | 'sell' | 'name', value: string) => {
        const oldName = localRates[index]?.name?.trim();
        const newRates = [...localRates];
        newRates[index] = {
            ...newRates[index],
            [field]: value,
            // Elle fiyat değiştirildiğinde otomasyonun üzerine yazmaması için satırı kilitle
            ...(field === 'buy' || field === 'sell' ? { isManual: true } : {}),
        };
        setLocalRates(newRates);
        if (field === 'name' && oldName && value.trim() && oldName !== value.trim()) {
            setLocalChartItems((prev) => prev.map((n) => (n === oldName ? value.trim() : n)));
            setSettingsDirty(true);
        }
        setRatesDirty(true);
    };

    // --- Item Reordering Logic ---
    const moveRate = (index: number, direction: 'up' | 'down') => {
        if ((direction === 'up' && index === 0) || (direction === 'down' && index === localRates.length - 1)) return;

        const newRates = [...localRates];
        const targetIndex = direction === 'up' ? index - 1 : index + 1;

        // Swap
        [newRates[index], newRates[targetIndex]] = [newRates[targetIndex], newRates[index]];

        setLocalRates(newRates);
        setRatesDirty(true);
    };

    const moveTicker = (index: number, direction: 'left' | 'right') => {
        if ((direction === 'left' && index === 0) || (direction === 'right' && index === localTickerItems.length - 1)) return;

        const newItems = [...localTickerItems];
        const targetIndex = direction === 'left' ? index - 1 : index + 1;

        // Swap
        [newItems[index], newItems[targetIndex]] = [newItems[targetIndex], newItems[index]];

        setLocalTickerItems(newItems);
        setTickerDirty(true);
    };

    const handleTickerChange = (index: number, field: string, value: string | boolean) => {
        const newItems = [...localTickerItems];
        const current = newItems[index];
        if (!current) return;
        // Yalnızca fiyat değeri elle değiştirildiğinde canlı kur bağını kopar; isim veya görünürlük düzenlemesinde liveSymbol korunsun
        const updatedItem: TickerItem = {
            ...current,
            [field]: value,
            ...(field === 'value' ? { liveSymbol: null } : {}),
        };

        // Auto-calculate direction and percentage if value changes (ID eşleşmeli + Türkçe binlik/ondalık uyumlu — BUG-02)
        if (field === 'value') {
            const rawNew = String(value);
            const firstNewPart = rawNew.includes('|')
                ? rawNew.split('|')[0]
                : (rawNew.includes(' - ') ? rawNew.split(' - ')[0] : rawNew);
            const newVal = parseTurkishPrice(firstNewPart);
            const baseItem = (current.id !== undefined
                ? tickerItems.find((t) => t.id === current.id)
                : undefined) ?? tickerItems[index];
            const rawBase = baseItem ? String(baseItem.value) : '';
            const firstBasePart = rawBase.includes('|')
                ? rawBase.split('|')[0]
                : (rawBase.includes(' - ') ? rawBase.split(' - ')[0] : rawBase);
            const baseVal = baseItem ? parseTurkishPrice(firstBasePart) : null;

            if (newVal !== null && baseVal !== null && baseVal !== 0) {
                const diff = newVal - baseVal;
                const percent = (diff / baseVal) * 100;
                updatedItem.isUp = diff >= 0;
                updatedItem.change = (diff >= 0 ? '+' : '') + percent.toFixed(2) + '%';
            } else if (!baseItem) {
                updatedItem.change = '0.00%';
                updatedItem.isUp = true;
            }
        }

        newItems[index] = updatedItem;
        setLocalTickerItems(newItems);
        setTickerDirty(true);
    };



    const handleAddRate = () => {
        const newRate: Rate = {
            name: 'Yeni Ürün',
            buy: '100.00',
            sell: '105.00',
            type: 'gold',
            change: '0.00',
            isVisible: true,
        };
        setLocalRates([...localRates, newRate]);
        setRatesDirty(true);
    };

    const handleDeleteRate = (index: number) => {
        if (window.confirm('Bu ürünü silmek istediğinize emin misiniz?')) {
            const removedName = localRates[index]?.name?.trim();
            const newRates = localRates.filter((_, i) => i !== index);
            setLocalRates(newRates);
            if (removedName) {
                setLocalChartItems((prev) => prev.filter((n) => n !== removedName));
                setSettingsDirty(true);
            }
            setRatesDirty(true);
        }
    };

    const handleToggleRateVisibility = (index: number) => {
        const newRates = [...localRates];
        newRates[index] = { ...newRates[index], isVisible: !newRates[index].isVisible };
        setLocalRates(newRates);
        setRatesDirty(true);
    };

    // Ticker Management Handlers
    const handleAddTickerItem = () => {
        const newItem: TickerItem = {
            name: 'Yeni Veri',
            value: '100.00',
            change: '0.00%',
            isUp: true,
            isVisible: true,
        };
        setLocalTickerItems([...localTickerItems, newItem]);
        setTickerDirty(true);
    };

    const handleDeleteTickerItem = (index: number) => {
        const newItems = localTickerItems.filter((_, i) => i !== index);
        setLocalTickerItems(newItems);
        setTickerDirty(true);
    };

    const handleToggleTickerItemVisibility = (index: number) => {
        const newItems = [...localTickerItems];
        newItems[index] = { ...newItems[index], isVisible: !newItems[index].isVisible };
        setLocalTickerItems(newItems);
        setTickerDirty(true);
    };



    const handleMemberChange = (index: number, field: string, value: string) => {
        const target = localMembers[index];
        if (!target || target.username.toLowerCase() === 'admin' || target.role === 'Admin' || target.id === currentUser?.id) {
            return;
        }

        const newMembers = [...localMembers];
        newMembers[index] = { ...newMembers[index], [field]: value };
        setLocalMembers(newMembers);
        setMembersDirty(true);
    };



    const handleDeleteMember = async (index: number) => {
        const memberToDelete = localMembers[index];
        if (!memberToDelete) return;
        if (memberToDelete.role === 'Admin' || memberToDelete.username.toLowerCase() === 'admin') {
            alert('Admin kullanıcısı silinemez!');
            return;
        }

        if (window.confirm(`${memberToDelete.name} (@${memberToDelete.username}) adlı üyeyi kalıcı olarak silmek istediğinize emin misiniz?`)) {
            const res = await deleteMembers([memberToDelete.id]);
            if (!res.ok) {
                alert('Üye silinirken hata oluştu: ' + (res.error || 'Bilinmeyen hata'));
                return;
            }

            setLocalMembers(prev => prev.filter((m) => m.id !== memberToDelete.id));
            setSelectedMemberIds(prev => {
                if (!prev.has(memberToDelete.id)) return prev;
                const next = new Set(prev);
                next.delete(memberToDelete.id);
                return next;
            });
        }
    };

    const handleLogout = async () => {
        if (!window.confirm('Oturumu kapatmak istediğinize emin misiniz?')) {
            return;
        }
        await logoutUser();
        navigate('/login');
    };

    const toggleSelectMember = (id: string) => {
        setSelectedMemberIds(prev => {
            const newSet = new Set(prev);
            if (newSet.has(id)) newSet.delete(id);
            else newSet.add(id);
            return newSet;
        });
    };

    const handleSelectAll = (selectableMembers: Member[]) => {
        const selectableIds = selectableMembers.map(m => m.id);
        const allSelected = selectableIds.length > 0 && selectableIds.every(id => selectedMemberIds.has(id));
        setSelectedMemberIds(prev => {
            const next = new Set(prev);
            if (allSelected) {
                selectableIds.forEach(id => next.delete(id));
            } else {
                selectableIds.forEach(id => next.add(id));
            }
            return next;
        });
    };

    const handleBulkDelete = async () => {
        const count = selectedMemberIds.size;
        if (count === 0) return;

        const adminSelected = localMembers.some(m => selectedMemberIds.has(m.id) && (m.role === 'Admin' || m.username.toLowerCase() === 'admin'));
        if (adminSelected) {
            alert('Admin kullanıcısı toplu silme işlemiyle silinemez. Lütfen seçiminizi kontrol edin.');
            return;
        }

        if (window.confirm(`${count} seçili üyeyi kalıcı olarak silmek istediğinize emin misiniz?`)) {
            const selectedArray = Array.from(selectedMemberIds);
            const res = await deleteMembers(selectedArray);
            if (!res.ok) {
                alert('Toplu silme sırasında hata oluştu: ' + (res.error || 'Bilinmeyen hata'));
                return;
            }

            setLocalMembers(prev => prev.filter(m => !selectedMemberIds.has(m.id)));
            setSelectedMemberIds(new Set());
            alert('Seçili üyeler veritabanı ve kimlik doğrulama sisteminden başarıyla silindi.');
        }
    };

    const getRoleColor = (role: string) => {
        switch (role) {
            case 'Admin': return { bg: 'rgba(239, 68, 68, 0.15)', text: '#F87171', border: 'rgba(239, 68, 68, 0.3)' };
            case 'Yönetici': return { bg: 'rgba(96, 165, 250, 0.15)', text: '#60A5FA', border: 'rgba(96, 165, 250, 0.3)' };
            default: return { bg: 'rgba(156, 163, 175, 0.15)', text: '#9CA3AF', border: 'rgba(156, 163, 175, 0.3)' };
        }
    };

    const getInitials = (name: string) => {
        if (!name.trim()) return '?';
        const parts = name.trim().split(' ');
        return parts.length >= 2 ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase() : name[0].toUpperCase();
    };

    const renderRateManagement = () => (
        <RateManagement
            localShopName={localShopName}
            setLocalShopName={setLocalShopName}
            localTicker={localTicker}
            setLocalTicker={setLocalTicker}
            localQrUrl={localQrUrl}
            setLocalQrUrl={setLocalQrUrl}
            localIsApiMode={localIsApiMode}
            setLocalIsApiMode={setLocalIsApiMode}
            localMargin={localMargin}
            setLocalMargin={setLocalMargin}
            markSettingsDirty={() => setSettingsDirty(true)}
            markRatesDirty={() => setRatesDirty(true)}
            handleSaveSettings={handleSaveSettings}
            localFontSize={localFontSize}
            setLocalFontSize={setLocalFontSize}
            localPriceFontSize={localPriceFontSize}
            setLocalPriceFontSize={setLocalPriceFontSize}
            localRates={localRates}
            setLocalRates={setLocalRates}
            handleRateChange={handleRateChange}
            handleAddRate={handleAddRate}
            handleDeleteRate={handleDeleteRate}
            handleToggleRateVisibility={handleToggleRateVisibility}
            moveRate={moveRate}
            bulkBuyAmount={bulkBuyAmount}
            setBulkBuyAmount={setBulkBuyAmount}
            bulkSellAmount={bulkSellAmount}
            setBulkSellAmount={setBulkSellAmount}
            buyAnim={buyAnim}
            sellAnim={sellAnim}
            buyOverlayAnim={buyOverlayAnim}
            sellOverlayAnim={sellOverlayAnim}
            animateBuy={animateBuy}
            animateSell={animateSell}
            handleBuySave={handleBuySave}
            handleSellSave={handleSellSave}
            bulkPercentage={bulkPercentage}
            setBulkPercentage={setBulkPercentage}
            percentAnim={percentAnim}
            updateOverlayAnim={updateOverlayAnim}
            handlePercentIncrease={handlePercentIncrease}
            handlePercentDecrease={handlePercentDecrease}
            handlePercentReset={handlePercentReset}
            handleBulkUpdate={handleBulkUpdate}
            localTickerItems={localTickerItems}
            handleTickerChange={handleTickerChange}
            handleAddTickerItem={handleAddTickerItem}
            handleDeleteTickerItem={handleDeleteTickerItem}
            handleToggleTickerItemVisibility={handleToggleTickerItemVisibility}
            moveTicker={moveTicker}
            handleSaveTickerOnly={handleSaveTickerOnly}
            localChartItems={localChartItems}
            setLocalChartItems={(items) => {
                setLocalChartItems(items);
                setSettingsDirty(true);
            }}
            handleToggleChartItem={handleToggleChartItem}
            handleSaveChartItemsOnly={handleSaveChartItemsOnly}
            localRightPanelWidth={localRightPanelWidth}
            setLocalRightPanelWidth={(val) => {
                setLocalRightPanelWidth(clampRightPanelWidth(val));
                setSettingsDirty(true);
            }}
            localProductColWidth={localProductColWidth}
            setLocalProductColWidth={(val) => {
                setLocalProductColWidth(clampProductColWidth(val));
                setSettingsDirty(true);
            }}
            localBottomBarScale={localBottomBarScale}
            setLocalBottomBarScale={(val) => {
                setLocalBottomBarScale(clampBottomBarScale(val));
                setTickerDirty(true);
            }}
            localBottomBarFontSize={localBottomBarFontSize}
            setLocalBottomBarFontSize={(val) => {
                setLocalBottomBarFontSize(clampBottomBarFontSize(val));
                setTickerDirty(true);
            }}
        />
    );

    const handleSelectTab = (tab: typeof activeTab) => {
        setActiveTab(tab);
        if (typeof window !== 'undefined' && window.innerWidth <= 768) {
            setIsSidebarOpen(false);
        }
    };

    return (
        <div className="adm-root" style={{
            display: 'flex',
            minHeight: '100vh',
            background: '#0a0e1a',
            color: '#C8D4E8',
            fontFamily: "'DM Sans', sans-serif"
        }}>
            {isSidebarOpen && (
                <div
                    className="adm-sidebar-backdrop"
                    onClick={() => setIsSidebarOpen(false)}
                />
            )}
            {/* Sidebar */}
            <aside
                className={`adm-sidebar ${isSidebarOpen ? 'is-open' : ''}`}
                onMouseEnter={() => { if (typeof window === 'undefined' || window.innerWidth > 768) setIsSidebarOpen(true); }}
                onMouseLeave={() => { if (typeof window === 'undefined' || window.innerWidth > 768) setIsSidebarOpen(false); }}
                style={{
                    width: isSidebarOpen ? '260px' : '80px',
                    background: 'rgba(20, 28, 50, 0.95)',
                    borderRight: '1px solid rgba(212, 167, 49, 0.2)',
                    display: 'flex',
                    flexDirection: 'column',
                    transition: 'all 0.3s ease',
                    position: 'fixed',
                    height: '100vh',
                    zIndex: 100,
                    boxShadow: isSidebarOpen ? '10px 0 30px rgba(0,0,0,0.5)' : 'none'
                }}
            >
                <div style={{ padding: '24px', textAlign: 'center', borderBottom: '1px solid rgba(212, 167, 49, 0.1)' }}>
                    <h2 style={{
                        fontFamily: "'Playfair Display', serif",
                        fontSize: isSidebarOpen ? '24px' : '12px',
                        color: '#F5D56E',
                        margin: 0,
                        whiteSpace: 'nowrap'
                    }}>
                        {isSidebarOpen ? 'KURMATİK' : 'K'}
                    </h2>
                </div>

                <nav style={{ padding: '20px 10px', flex: 1 }}>
                    <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <li>
                            <button
                                type="button"
                                onClick={() => navigate('/')}
                                style={{
                                    width: '100%',
                                    padding: '12px 16px',
                                    background: 'transparent',
                                    border: 'none',
                                    borderLeft: '3px solid transparent',
                                    color: '#8B97B8',
                                    textAlign: 'left',
                                    cursor: 'pointer',
                                    borderRadius: '0 6px 6px 0',
                                    transition: 'all 0.3s',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '12px',
                                    overflow: 'hidden',
                                    textDecoration: 'none',
                                    fontSize: '14px',
                                    fontWeight: 500,
                                    boxSizing: 'border-box',
                                }}
                                onMouseEnter={(e) => e.currentTarget.style.color = '#F5D56E'}
                                onMouseLeave={(e) => e.currentTarget.style.color = '#8B97B8'}
                            >
                                <div style={{ minWidth: '20px', textAlign: 'center', fontWeight: 'bold' }}>🏠</div>
                                {isSidebarOpen && <span style={{ whiteSpace: 'nowrap' }}>Ana Sayfa</span>}
                            </button>
                        </li>
                        <SidebarItem
                            label="Piyasa Canlı"
                            tab="home"
                            activeTab={activeTab}
                            onClick={() => handleSelectTab('home')}
                            isOpen={isSidebarOpen}
                        />
                        <li style={{ borderBottom: '1px solid rgba(212, 167, 49, 0.1)', margin: '4px 16px' }}></li>
                        <SidebarItem
                            label="Kur Güncelleme"
                            tab="rates"
                            activeTab={activeTab}
                            onClick={() => handleSelectTab('rates')}
                            isOpen={isSidebarOpen}
                        />
                        {(currentUser?.role === 'Admin' || currentUser?.role === 'Yönetici') && (
                            <SidebarItem
                                label="Duyurular"
                                tab="announcements"
                                activeTab={activeTab}
                                onClick={() => handleSelectTab('announcements')}
                                isOpen={isSidebarOpen}
                            />
                        )}
                        <SidebarItem
                            label="Üyeler"
                            tab="members"
                            activeTab={activeTab}
                            onClick={() => handleSelectTab('members')}
                            isOpen={isSidebarOpen}
                        />
                        <SidebarItem
                            label="Geçmiş Listeleme"
                            tab="history"
                            activeTab={activeTab}
                            onClick={() => handleSelectTab('history')}
                            isOpen={isSidebarOpen}
                        />
                        <li style={{ borderBottom: '1px solid rgba(212, 167, 49, 0.1)', margin: '4px 16px' }}></li>
                        <SidebarItem
                            label="Anlık Kullanıcı Takibi"
                            tab="user_tracking"
                            activeTab={activeTab}
                            onClick={() => handleSelectTab('user_tracking')}
                            isOpen={isSidebarOpen}
                        />
                        <SidebarItem
                            label="Kar Hesaplama"
                            tab="kar_hesaplama"
                            activeTab={activeTab}
                            onClick={() => handleSelectTab('kar_hesaplama')}
                            isOpen={isSidebarOpen}
                        />
                        <SidebarItem
                            label="TV Kara Kutu & Tanı"
                            tab="diagnostics"
                            activeTab={activeTab}
                            onClick={() => handleSelectTab('diagnostics')}
                            isOpen={isSidebarOpen}
                        />

                    </ul>
                </nav>

                <div style={{ padding: '20px', borderTop: '1px solid rgba(212, 167, 49, 0.1)' }}>
                    {isSidebarOpen && (
                        <button onClick={handleLogout} style={{
                            width: '100%',
                            background: '#EF4444',
                            color: '#fff',
                            border: 'none',
                            padding: '10px',
                            borderRadius: '6px',
                            fontWeight: 600,
                            cursor: 'pointer'
                        }}>Çıkış Yap</button>
                    )}
                </div>
            </aside>

            {/* Main Content */}
            <main className="adm-main" style={{
                flex: 1,
                marginLeft: isSidebarOpen ? '260px' : '80px', // STRESS-11: Açılan sol menünün tabloları örtmesini engelle
                padding: '40px',
                transition: 'margin-left 0.3s ease',
                minWidth: 0
            }}>
                <header className="adm-header" style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '40px',
                    borderBottom: '1px solid rgba(212, 167, 49, 0.2)',
                    paddingBottom: '20px'
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                        <button
                            type="button"
                            className="adm-mobile-menu-btn"
                            onClick={() => setIsSidebarOpen((v) => !v)}
                            aria-label="Menüyü Aç/Kapat"
                            style={{
                                display: 'none',
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: '40px',
                                height: '40px',
                                borderRadius: '10px',
                                background: 'rgba(212, 167, 49, 0.12)',
                                border: '1px solid rgba(212, 167, 49, 0.3)',
                                color: '#F5D56E',
                                fontSize: '20px',
                                cursor: 'pointer',
                                flexShrink: 0,
                            }}
                        >
                            ☰
                        </button>
                        <div style={{ minWidth: 0 }}>
                        <h1 className="adm-title" style={{
                            fontFamily: "'Playfair Display', serif",
                            fontSize: '32px',
                            fontWeight: 700,
                            color: '#F5D56E',
                            margin: 0
                        }}>
                            {activeTab === 'home' && 'Piyasa Canlı'}
                            {activeTab === 'rates' && 'Kur Güncelleme'}
                            {activeTab === 'members' && 'Üye Yönetimi'}
                            {activeTab === 'history' && 'İşlem Geçmişi'}
                            {activeTab === 'user_tracking' && 'Anlık Kullanıcı Takibi'}
                            {activeTab === 'kar_hesaplama' && 'Kar Hesaplama'}
                            {activeTab === 'announcements' && 'Duyuru ve Bildirim Yönetimi'}
                            {activeTab === 'diagnostics' && 'TV Kara Kutu & Donanım Tanı'}

                        </h1>
                        <p style={{ color: '#8B97B8', fontSize: '14px', marginTop: '4px' }}>Kurmatik.net Yönetim Sistemi</p>
                        </div>
                    </div>
                    <div className="adm-header-actions" style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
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

                        <button
                            type="button"
                            onClick={() => navigate('/')}
                            style={{
                                color: '#F5D56E',
                                textDecoration: 'none',
                                fontSize: '14px',
                                fontWeight: 600,
                                padding: '8px 16px',
                                background: 'rgba(212, 167, 49, 0.1)',
                                border: '1px solid rgba(212, 167, 49, 0.2)',
                                borderRadius: '10px',
                                cursor: 'pointer',
                                transition: 'all 0.3s'
                            }}
                            onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(212, 167, 49, 0.2)'; }}
                            onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(212, 167, 49, 0.1)'; }}
                        >Sistem Ekranını Aç &rarr;</button>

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
                                    <div style={{ fontSize: '14px', fontWeight: 600, color: '#C8D4E8' }}>{currentUser?.name || 'Yönetici'}</div>
                                    <span style={{
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        color: roleBadge.text,
                                        background: roleBadge.bg,
                                        padding: '2px 8px',
                                        borderRadius: '6px',
                                        border: `1px solid ${roleBadge.border}`,
                                    }}>{currentUser?.role || 'Admin'}</span>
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
                                    <div style={{ padding: '8px 12px', borderBottom: '1px solid rgba(255,255,255,0.05)', marginBottom: '4px' }}>
                                        <div style={{ color: '#fff', fontSize: '14px', fontWeight: 600 }}>{currentUser?.name}</div>
                                        <div style={{ color: '#8B97B8', fontSize: '12px' }}>{currentUser?.username ? `@${currentUser.username}` : ''}</div>
                                    </div>
                                    <button
                                        onClick={() => { setShowProfileModal(true); setDropdownOpen(false); }}
                                        style={{
                                            display: 'flex', alignItems: 'center', gap: '10px', width: '100%',
                                            padding: '10px 12px', border: 'none', borderRadius: '8px',
                                            cursor: 'pointer', transition: 'all 0.2s',
                                            fontSize: '13px', fontWeight: 600, textAlign: 'left',
                                            color: '#C8D4E8', background: 'transparent'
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
                                            display: 'flex', alignItems: 'center', gap: '10px', width: '100%',
                                            padding: '10px 12px', border: 'none', borderRadius: '8px',
                                            cursor: 'pointer', transition: 'all 0.2s',
                                            fontSize: '13px', fontWeight: 600, textAlign: 'left',
                                            color: '#F87171', background: 'transparent'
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

                <div className="adm-content" style={{ padding: '0 10px' }}>
                    <PublicReleaseBanner />
                    {activeTab !== 'home' && (
                        <StagedReleaseBadge onOpen={() => handleSelectTab('home')} />
                    )}
                    {activeTab === 'home' && (
                        <>
                            <WebOtaReleaseCard />
                            {renderHome()}
                        </>
                    )}
                    {activeTab === 'rates' && renderRateManagement()}
                    {activeTab === 'members' && (
                        <MemberManagement
                            localMembers={localMembers}
                            setLocalMembers={setLocalMembers}
                            currentUserId={currentUser?.id}
                            currentUserRole={currentUser?.role}
                            onToggleScreenLock={setMemberScreenLocked}
                            selectedMemberIds={selectedMemberIds}
                            memberSearch={memberSearch}
                            setMemberSearch={setMemberSearch}
                            memberRoleFilter={memberRoleFilter}
                            setMemberRoleFilter={setMemberRoleFilter}
                            handleBulkDelete={handleBulkDelete}
                            handleMemberChange={handleMemberChange}
                            handleDeleteMember={handleDeleteMember}
                            handleSaveSettings={handleSaveSettings}
                            handleSaveMembers={handleSaveMembersOnly}
                            toggleSelectMember={toggleSelectMember}
                            handleSelectAll={handleSelectAll}
                            getRoleColor={getRoleColor}
                            getInitials={getInitials}
                            updateMemberPassword={updateMemberPassword}
                            onMembersSynced={() => {
                                refreshTables(['members']);
                            }}
                        />
                    )}
                    {activeTab === 'user_tracking' && (
                        <UserTracking />
                    )}
                    {activeTab === 'kar_hesaplama' && (
                        <KarHesaplama />
                    )}
                    {activeTab === 'announcements' && (
                        <Announcements />
                    )}

                    {activeTab === 'history' && (
                        <HistoryPanel
                            historyLogs={historyLogs}
                            rates={rates}
                            tickerItems={tickerItems}
                            canClear={true}
                            clearHistory={clearHistory}
                            onRefresh={() => refreshTables(['history_logs'])}
                        />
                    )}
                    {activeTab === 'diagnostics' && (
                        <TvDiagnosticsPanel showFleetOverview={true} />
                    )}
                </div>
            </main >

            {/* Custom Save Popup */}
            {showSavePopup && (
                <div
                    id="save-popup-overlay"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Kayıt Onayı"
                    onClick={() => setShowSavePopup(false)}
                    style={{
                        position: 'fixed',
                        top: 0,
                        right: 0,
                        bottom: 0,
                        left: 0,
                        background: 'rgba(5, 8, 18, 0.88)',
                        zIndex: 9999,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: 1, // Controlled purely sequentially right now
                        transition: 'opacity 0.3s',
                    }}
                >
                    <div
                        id="save-popup"
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            background: 'linear-gradient(145deg,#0f1825,#0c1220)',
                            border: '1px solid rgba(212,175,55,0.35)',
                            borderRadius: '24px',
                            padding: '48px 52px',
                            textAlign: 'center',
                            boxShadow: '0 30px 80px rgba(0,0,0,0.6), 0 0 0 1px rgba(212,175,55,0.08)',
                            transform: 'scale(1) translateY(0)',
                            transition: 'transform 0.35s cubic-bezier(0.34,1.56,0.64,1)',
                            maxWidth: '420px',
                            width: '90%',
                            position: 'relative',
                            overflow: 'hidden',
                        }}
                    >
                        {/* Arka plan parıltı */}
                        <div style={{
                            position: 'absolute',
                            top: '-60px',
                            left: '50%',
                            transform: 'translateX(-50%)',
                            width: '280px',
                            height: '180px',
                            background: 'radial-gradient(ellipse,rgba(212,175,55,0.12) 0%,transparent 70%)',
                            pointerEvents: 'none',
                        }}></div>

                        {/* Check ikonu */}
                        <div style={{
                            width: '80px',
                            height: '80px',
                            borderRadius: '50%',
                            background: 'linear-gradient(135deg,rgba(16,185,129,0.15),rgba(16,185,129,0.05))',
                            border: '2px solid rgba(16,185,129,0.4)',
                            margin: '0 auto 24px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: '36px',
                            color: '#10b981',
                            animation: 'sp-checkPop 0.5s cubic-bezier(0.34,1.56,0.64,1) 0.1s both',
                        }}>✓</div>

                        {/* Başlık */}
                        <div style={{
                            fontSize: '22px',
                            fontWeight: 700,
                            color: '#D4AF37',
                            letterSpacing: '1px',
                            marginBottom: '10px',
                        }}>Kaydedildi!</div>

                        {/* Açıklama */}
                        <div style={{
                            fontSize: '13px',
                            color: '#64748b',
                            lineHeight: 1.7,
                            marginBottom: '24px',
                        }}>Tüm değişiklikler başarıyla kaydedildi.</div>

                        {/* Ayırıcı */}
                        <div style={{
                            width: '50px',
                            height: '2px',
                            background: 'linear-gradient(90deg,transparent,#D4AF37,transparent)',
                            margin: '0 auto 20px',
                        }}></div>

                        {/* Özet */}
                        <div
                            id="save-summary"
                            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(savePopupSummary) }}
                            style={{
                                background: 'rgba(212,175,55,0.05)',
                                border: '1px solid rgba(212,175,55,0.12)',
                                borderRadius: '12px',
                                padding: '14px 18px',
                                marginBottom: '28px',
                                textAlign: 'left',
                                fontSize: '12px',
                                color: '#94a3b8',
                                lineHeight: 2.2,
                            }}
                        ></div>

                        {/* Kapat butonu */}
                        <button
                            onClick={() => setShowSavePopup(false)}
                            style={{
                                background: 'linear-gradient(135deg,#c9a227,#e8c547)',
                                color: '#000',
                                border: 'none',
                                borderRadius: '12px',
                                padding: '13px 0',
                                width: '100%',
                                fontSize: '14px',
                                fontWeight: 700,
                                cursor: 'pointer',
                                boxShadow: '0 4px 20px rgba(212,175,55,0.35)',
                                transition: 'all 0.2s',
                            }}
                            onMouseOver={(e) => {
                                e.currentTarget.style.transform = 'translateY(-1px)';
                                e.currentTarget.style.boxShadow = '0 6px 25px rgba(212,175,55,0.5)';
                            }}
                            onMouseOut={(e) => {
                                e.currentTarget.style.transform = '';
                                e.currentTarget.style.boxShadow = '0 4px 20px rgba(212,175,55,0.35)';
                            }}
                        >
                            Tamam
                        </button>
                    </div>
                    <style dangerouslySetInnerHTML={{
                        __html: `
                        @keyframes sp-checkPop {
                            0%   { transform: scale(0) rotate(-15deg); opacity: 0; }
                            60%  { transform: scale(1.2) rotate(5deg); }
                            100% { transform: scale(1)   rotate(0deg); opacity: 1; }
                        }
                    `}} />
                </div>
            )}

            {/* Profile Modal */}
            <ProfileModal
                isOpen={showProfileModal}
                onClose={() => setShowProfileModal(false)}
            />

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
        </div>
    );
};

interface SidebarItemProps {
    label: string;
    tab: string;
    activeTab: string;
    onClick: () => void;
    isOpen: boolean;
}

const SidebarItem: React.FC<SidebarItemProps> = ({ label, tab, activeTab, onClick, isOpen }) => {
    const isActive = activeTab === tab;
    return (
        <li>
            <button
                onClick={onClick}
                style={{
                    width: '100%',
                    padding: '12px 16px',
                    background: isActive ? 'linear-gradient(90deg, rgba(212, 167, 49, 0.2), transparent)' : 'transparent',
                    border: 'none',
                    borderLeft: isActive ? '3px solid #D4A731' : '3px solid transparent',
                    color: isActive ? '#F5D56E' : '#8B97B8',
                    textAlign: 'left',
                    cursor: 'pointer',
                    borderRadius: '0 6px 6px 0',
                    transition: 'all 0.3s',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '12px',
                    overflow: 'hidden'
                }}
            >
                <div style={{ minWidth: '20px', textAlign: 'center', fontWeight: 'bold' }}>
                    {tab === 'home' && <Zap size={16} style={{ marginBottom: '-2px' }} />}
                    {tab === 'rates' && '₺'}
                    {tab === 'announcements' && '📢'}
                    {tab === 'members' && '👤'}
                    {tab === 'history' && '📜'}
                    {tab === 'user_tracking' && '📊'}
                    {tab === 'kar_hesaplama' && '💰'}
                    {tab === 'diagnostics' && '🛡️'}
                </div>
                {isOpen && <span style={{ fontWeight: isActive ? 700 : 500, fontSize: '14px', whiteSpace: 'nowrap' }}>{label}</span>}
            </button>
        </li>
    );
};

export default Dashboard;
