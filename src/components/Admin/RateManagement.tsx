import React, { useRef } from 'react';
import type { Rate, TickerItem } from '../../context/ExchangeContext';
import {
    isEmptySellValue,
    isStaticUsdOrEurTickerItem,
    splitTickerBuySellValue,
    joinTickerBuySellValue,
    DEFAULT_RIGHT_PANEL_WIDTH,
    DEFAULT_PRODUCT_COL_WIDTH,
    DEFAULT_PRICE_FONT_SIZE,
    DEFAULT_BOTTOM_BAR_SCALE,
    DEFAULT_BOTTOM_BAR_FONT_SIZE,
    DEFAULT_QR_URL,
    clampDisplayFontSize,
    clampPriceFontSize,
    clampBottomBarScale,
    clampBottomBarFontSize,
} from '../../utils/priceGuard';
import { playPriceUpdateChime } from '../../utils/soundChime';

// ─── Shared styles ─────────────────────────────────────────────────────────
const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '12px 16px',
    background: 'rgba(255, 255, 255, 0.03)',
    border: '1px solid rgba(255, 255, 255, 0.1)',
    borderRadius: '8px',
    color: '#fff',
    outline: 'none',
    fontSize: '14px',
    transition: 'all 0.3s',
};

const sectionStyle: React.CSSProperties = {
    background: 'rgba(20, 28, 50, 0.92)',
    borderRadius: '16px',
    border: '1px solid rgba(212, 167, 49, 0.15)',
    padding: '28px',
    minWidth: 0,
    maxWidth: '100%',
    boxSizing: 'border-box',
};

const sectionTitleStyle: React.CSSProperties = {
    fontSize: '18px',
    fontWeight: 700,
    color: '#F5D56E',
    marginBottom: '20px',
    letterSpacing: '0.05em',
};

const sectionHeaderStyle: React.CSSProperties = {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '20px',
};

const addButtonStyle: React.CSSProperties = {
    background: 'linear-gradient(135deg, #D4A731, #8B6914)',
    color: '#0a0e1a',
    padding: '10px 20px',
    borderRadius: '8px',
    border: 'none',
    fontWeight: 700,
    fontSize: '14px',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    cursor: 'pointer',
};

const thStyle: React.CSSProperties = {
    padding: '12px',
    textAlign: 'left',
    fontSize: '13px',
    fontWeight: 700,
    letterSpacing: '0.08em',
    color: '#5A6480',
    borderBottom: '1px solid rgba(255,255,255,0.05)',
    whiteSpace: 'nowrap',
};

const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: '13px',
    fontWeight: 600,
    color: '#5A6480',
    marginBottom: '8px',
    letterSpacing: '0.08em',
};

const saveButtonStyle: React.CSSProperties = {
    background: 'linear-gradient(135deg, #D4A731, #8B6914)',
    color: '#0a0e1a',
    padding: '12px 24px',
    borderRadius: '8px',
    border: 'none',
    fontWeight: 700,
    fontSize: '14px',
    cursor: 'pointer',
    alignSelf: 'flex-start',
    marginTop: '10px',
};

// ─── Props ──────────────────────────────────────────────────────────────────
interface RateManagementProps {
    // Settings
    localShopName: string;
    setLocalShopName: (v: string) => void;
    localTicker: string;
    setLocalTicker: (v: string) => void;
    localQrUrl: string;
    setLocalQrUrl: (v: string) => void;
    localIsApiMode: boolean;
    setLocalIsApiMode: (v: boolean) => void;
    localMargin: string;
    setLocalMargin: (v: string) => void;
    markSettingsDirty: () => void;
    markRatesDirty: () => void;
    handleSaveSettings: () => void;

    // Font size
    localFontSize: number;
    setLocalFontSize: (v: number) => void;
    localPriceFontSize?: number;
    setLocalPriceFontSize?: (v: number) => void;

    // Rates
    localRates: Rate[];
    setLocalRates: React.Dispatch<React.SetStateAction<Rate[]>>;
    handleRateChange: (index: number, field: 'buy' | 'sell' | 'name', value: string) => void;
    handleAddRate: () => void;
    handleDeleteRate: (index: number) => void;
    handleToggleRateVisibility: (index: number) => void;
    moveRate: (index: number, direction: 'up' | 'down') => void;

    // Bulk adjustments
    bulkBuyAmount: number;
    setBulkBuyAmount: React.Dispatch<React.SetStateAction<number>>;
    bulkSellAmount: number;
    setBulkSellAmount: React.Dispatch<React.SetStateAction<number>>;
    buyAnim: boolean;
    sellAnim: boolean;
    buyOverlayAnim: boolean;
    sellOverlayAnim: boolean;
    animateBuy: () => void;
    animateSell: () => void;
    handleBuySave: () => void;
    handleSellSave: () => void;

    // Percent bulk
    bulkPercentage: string;
    setBulkPercentage: React.Dispatch<React.SetStateAction<string>>;
    percentAnim: boolean;
    updateOverlayAnim: boolean;
    handlePercentIncrease: () => void;
    handlePercentDecrease: () => void;
    handlePercentReset: () => void;
    handleBulkUpdate: () => void;

    // Ticker items
    localTickerItems: TickerItem[];
    handleTickerChange: (index: number, field: string, value: string | boolean) => void;
    handleAddTickerItem: () => void;
    handleDeleteTickerItem: (index: number) => void;
    handleToggleTickerItemVisibility: (index: number) => void;
    moveTicker: (index: number, direction: 'left' | 'right') => void;
    handleSaveTickerOnly?: () => void;

    // Right Chart Bar (Sağ Grafik Alanı — yalnızca Fiyat Yönetimi ürünleri)
    localChartItems?: string[];
    setLocalChartItems?: (items: string[]) => void;
    handleToggleChartItem?: (productName: string) => void;
    handleSaveChartItemsOnly?: () => void;
    localRightPanelWidth?: number;
    setLocalRightPanelWidth?: (val: number) => void;
    localProductColWidth?: number;
    setLocalProductColWidth?: (val: number) => void;
    localBottomBarScale?: number;
    setLocalBottomBarScale?: (val: number) => void;
    localBottomBarFontSize?: number;
    setLocalBottomBarFontSize?: (val: number) => void;
}

// ─── Component ──────────────────────────────────────────────────────────────
const RateManagement: React.FC<RateManagementProps> = ({
    localShopName, setLocalShopName,
    localTicker, setLocalTicker,
    localQrUrl, setLocalQrUrl,
    localIsApiMode, setLocalIsApiMode,
    localMargin, setLocalMargin,
    markSettingsDirty, markRatesDirty,
    handleSaveSettings,
    localFontSize, setLocalFontSize,
    localRates, setLocalRates,
    handleRateChange, handleAddRate, handleDeleteRate, handleToggleRateVisibility, moveRate,
    bulkBuyAmount, setBulkBuyAmount,
    bulkSellAmount, setBulkSellAmount,
    buyAnim, sellAnim, buyOverlayAnim, sellOverlayAnim,
    animateBuy, animateSell, handleBuySave, handleSellSave,
    bulkPercentage, percentAnim, updateOverlayAnim,
    handlePercentIncrease, handlePercentDecrease, handlePercentReset, handleBulkUpdate,
    localTickerItems,
    handleTickerChange, handleAddTickerItem, handleDeleteTickerItem,
    handleToggleTickerItemVisibility, moveTicker, handleSaveTickerOnly,
    localChartItems = [],
    setLocalChartItems,
    handleToggleChartItem,
    handleSaveChartItemsOnly,
    localRightPanelWidth = DEFAULT_RIGHT_PANEL_WIDTH,
    setLocalRightPanelWidth,
    localProductColWidth = DEFAULT_PRODUCT_COL_WIDTH,
    setLocalProductColWidth,
    localBottomBarScale = DEFAULT_BOTTOM_BAR_SCALE,
    setLocalBottomBarScale,
    localBottomBarFontSize = DEFAULT_BOTTOM_BAR_FONT_SIZE,
    setLocalBottomBarFontSize,
    localPriceFontSize = DEFAULT_PRICE_FONT_SIZE,
    setLocalPriceFontSize,
}) => {
    const tableContainerRef = useRef<HTMLDivElement>(null);
    const [tableWidth, setTableWidth] = React.useState<number | null>(null);
    const dragCleanupRef = useRef<(() => void) | null>(null);

    React.useEffect(() => {
        return () => {
            dragCleanupRef.current?.();
        };
    }, []);

    const startResize = React.useCallback((e: React.MouseEvent, side: 'left' | 'right') => {
        e.preventDefault();
        dragCleanupRef.current?.();
        const startX = e.clientX;
        const startWidth = tableContainerRef.current?.offsetWidth ?? 800;
        const onMouseMove = (mv: MouseEvent) => {
            if (side === 'right') {
                setTableWidth(Math.max(400, startWidth + (mv.clientX - startX)));
            } else {
                setTableWidth(Math.max(400, startWidth + (startX - mv.clientX)));
            }
        };
        const onMouseUp = () => {
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
            dragCleanupRef.current = null;
        };
        dragCleanupRef.current = onMouseUp;
        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
    }, []);

    return (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '30px', minWidth: 0, maxWidth: '100%' }}>
            {/* Genel Ayarlar */}
            <section className="rm-section" style={sectionStyle}>
                <h2 style={sectionTitleStyle}>Genel Ayarlar</h2>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                    <div>
                        <label style={labelStyle}>DÜKKAN İSMİ</label>
                        <input
                            type="text"
                            style={inputStyle}
                            value={localShopName}
                            onChange={(e) => { setLocalShopName(e.target.value); markSettingsDirty(); }}
                        />
                    </div>
                    <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px', flexWrap: 'wrap' }}>
                            <label style={{ ...labelStyle, marginBottom: 0 }}>QR KOD LİNKİ (Bizi Takip Edin)</label>
                            <button
                                type="button"
                                onClick={() => { setLocalQrUrl(DEFAULT_QR_URL); markSettingsDirty(); }}
                                style={{
                                    background: 'rgba(212, 167, 49, 0.12)',
                                    border: '1px solid rgba(212, 167, 49, 0.3)',
                                    color: '#F5D56E',
                                    borderRadius: '6px',
                                    padding: '3px 10px',
                                    fontSize: '11.5px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                }}
                            >
                                Varsayılan: www.kurmatik.net
                            </button>
                        </div>
                        <input
                            type="text"
                            style={inputStyle}
                            value={localQrUrl}
                            onChange={(e) => { setLocalQrUrl(e.target.value); markSettingsDirty(); }}
                            placeholder="Varsayılan: www.kurmatik.net (veya özel link: https://instagram.com/dukkanadi)"
                        />
                    </div>
                    <div>
                        <label style={labelStyle}>BİLGİLENDİRME</label>
                        <textarea
                            style={{ ...inputStyle, minHeight: '80px', resize: 'vertical' }}
                            value={localTicker}
                            onChange={(e) => { setLocalTicker(e.target.value); markSettingsDirty(); }}
                        />
                    </div>
                    <div style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                        gap: '16px',
                        padding: '16px 20px',
                        borderRadius: '12px',
                        background: 'rgba(212, 167, 49, 0.06)',
                        border: '1px solid rgba(212, 167, 49, 0.2)',
                    }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            <label style={{ ...labelStyle, marginBottom: 0, color: '#F5D56E' }}>
                                CANLI PİYASA OTOMASYONU (API MODU)
                            </label>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', color: '#E2E8F0', fontSize: '14px', fontWeight: 600 }}>
                                <input
                                    type="checkbox"
                                    checked={localIsApiMode}
                                    onChange={(e) => { setLocalIsApiMode(e.target.checked); markSettingsDirty(); }}
                                    style={{ width: '18px', height: '18px', accentColor: '#D4A731', cursor: 'pointer' }}
                                />
                                <span>{localIsApiMode ? 'Aktif — Canlı kurlar otomatik güncellenir' : 'Kapalı — Manuel fiyat modu'}</span>
                            </label>
                        </div>
                        <div>
                            <label style={{ ...labelStyle, color: '#F5D56E' }}>MERKEZ GENEL MARJ (%)</label>
                            <input
                                type="number"
                                step="0.1"
                                style={{ ...inputStyle, padding: '10px 14px' }}
                                value={localMargin}
                                onChange={(e) => { setLocalMargin(e.target.value); markSettingsDirty(); }}
                            />
                        </div>
                    </div>
                    <button onClick={handleSaveSettings} style={saveButtonStyle}>
                        AYARLARI KAYDET
                    </button>
                </div>
            </section>

            {/* Fiyat Yönetimi */}
            <section className="rm-section" style={sectionStyle}>
                <div className="rm-section-header" style={{ ...sectionHeaderStyle, flexWrap: 'wrap', gap: '12px' }}>
                    <h2 style={{ ...sectionTitleStyle, marginBottom: 0 }}>Fiyat Yönetimi</h2>
                    <div className="rm-toolbar-actions" style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                        {/* Font Size Control */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(0,0,0,0.2)', padding: '6px 12px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.05)' }}>
                            <span style={{ color: '#5A6480', fontSize: '13px', fontWeight: 600 }}>Yazı Boyutu:</span>
                            <div style={{ color: '#F5D56E', fontWeight: 700, fontSize: '13px', minWidth: '40px', textAlign: 'center' }}>
                                %{localFontSize}
                            </div>
                            <div style={{ display: 'flex', gap: '4px' }}>
                                <button
                                    type="button"
                                    aria-label="Yazı boyutunu küçült"
                                    onClick={() => {
                                        const newVal = clampDisplayFontSize(localFontSize - 5);
                                        setLocalFontSize(newVal);
                                        markSettingsDirty();
                                    }}
                                    style={{ background: 'rgba(255,255,255,0.05)', color: '#C8D4E8', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '4px', width: '28px', height: '28px', cursor: 'pointer', fontSize: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                >-</button>
                                <button
                                    type="button"
                                    aria-label="Yazı boyutunu büyüt"
                                    onClick={() => {
                                        const newVal = clampDisplayFontSize(localFontSize + 5);
                                        setLocalFontSize(newVal);
                                        markSettingsDirty();
                                    }}
                                    style={{ background: 'rgba(255,255,255,0.05)', color: '#C8D4E8', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '4px', width: '28px', height: '28px', cursor: 'pointer', fontSize: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                >+</button>
                            </div>
                        </div>
                        {/* Alış / Satış Fiyat Boyutu Control (Kullanıcıya Özel) */}
                        {setLocalPriceFontSize && (
                            <div
                                title="Yalnızca Alış ve Satış fiyat rakamlarının büyüklüğünü kullanıcıya özel ayarlar (hücre dışına taşmaz)"
                                style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(212,167,49,0.08)', padding: '6px 12px', borderRadius: '8px', border: '1px solid rgba(212,167,49,0.28)' }}
                            >
                                <span style={{ color: '#F5D56E', fontSize: '13px', fontWeight: 700, whiteSpace: 'nowrap' }}>Fiyat Boyutu:</span>
                                <div style={{ color: '#4ADE80', fontWeight: 800, fontSize: '13px', minWidth: '40px', textAlign: 'center' }}>
                                    %{localPriceFontSize}
                                </div>
                                <div style={{ display: 'flex', gap: '4px' }}>
                                    <button
                                        type="button"
                                        aria-label="Fiyat boyutunu küçült"
                                        onClick={() => {
                                            setLocalPriceFontSize(clampPriceFontSize(localPriceFontSize - 5));
                                            markSettingsDirty();
                                        }}
                                        style={{ background: 'rgba(255,255,255,0.06)', color: '#F5D56E', border: '1px solid rgba(212,167,49,0.35)', borderRadius: '4px', width: '28px', height: '28px', cursor: 'pointer', fontSize: '16px', fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                    >-</button>
                                    <button
                                        type="button"
                                        aria-label="Fiyat boyutunu büyüt"
                                        onClick={() => {
                                            setLocalPriceFontSize(clampPriceFontSize(localPriceFontSize + 5));
                                            markSettingsDirty();
                                        }}
                                        style={{ background: 'rgba(255,255,255,0.06)', color: '#4ADE80', border: '1px solid rgba(74,222,128,0.35)', borderRadius: '4px', width: '28px', height: '28px', cursor: 'pointer', fontSize: '16px', fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                    >+</button>
                                </div>
                            </div>
                        )}
                        <button
                            type="button"
                            onClick={() => playPriceUpdateChime({ force: true })}
                            title="Kur güncellemesi sonrası üyelere çalan bildirim zilini test et"
                            style={{
                                background: 'rgba(16, 185, 129, 0.14)',
                                border: '1px solid rgba(16, 185, 129, 0.35)',
                                color: '#34D399',
                                padding: '9px 14px',
                                borderRadius: '8px',
                                fontWeight: 700,
                                fontSize: '13px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '6px',
                                cursor: 'pointer',
                            }}
                        >
                            🔔 Zil Sesini Test Et
                        </button>
                        <button onClick={handleAddRate} style={addButtonStyle}>
                            <span>+</span> Yeni Ekle
                        </button>
                    </div>
                </div>
                <div
                    ref={tableContainerRef}
                    className="rm-resizable-box"
                    style={{
                        position: 'relative',
                        width: tableWidth ? `${tableWidth}px` : '100%',
                        minWidth: '400px',
                        maxWidth: '100%',
                        margin: '0 auto',
                        boxSizing: 'border-box',
                    }}
                >
                    {/* Sol resize tutacağı */}
                    <div
                        onMouseDown={(e) => startResize(e, 'left')}
                        style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '6px', cursor: 'ew-resize', zIndex: 10, background: 'linear-gradient(to right, rgba(96,165,250,0.4), transparent)', borderRadius: '4px 0 0 4px' }}
                        title="Sola sürükleyerek genişlet"
                    />
                    {/* Sağ resize tutacağı */}
                    <div
                        onMouseDown={(e) => startResize(e, 'right')}
                        style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: '6px', cursor: 'ew-resize', zIndex: 10, background: 'linear-gradient(to left, rgba(96,165,250,0.4), transparent)', borderRadius: '0 4px 4px 0' }}
                        title="Sağa sürükleyerek genişlet"
                    />
                    <div style={{ overflowX: 'auto' }}>
                        <style dangerouslySetInnerHTML={{
                            __html: `
                    .pc-counter-box{position:relative;display:flex;align-items:center;gap:8px;background:#1e293b;padding:8px 14px;border-radius:14px;box-shadow:0 6px 15px rgba(0,0,0,0.4);margin: 0 auto;}
                    .pc-btn{height:30px;border:none;border-radius:8px;font-size:15px;font-weight:bold;cursor:pointer;transition:all 0.2s ease;color:white;padding:0 10px;display:flex;align-items:center;justify-content:center;}
                    .pc-btn-minus{background:#ef4444;width:30px;}
                    .pc-btn-plus{background:#22c55e;width:30px;}
                    .pc-btn-reset{background:#3b82f6;font-size:12px;}
                    .pc-btn-save{width:30px;background:#f97316;color:white;border:none;}
                    .pc-btn-save:hover{background:#ea6c0a;color:white;}
                    .pc-btn:hover{transform:scale(1.1);box-shadow:0 5px 15px rgba(0,0,0,0.4);}
                    .pc-count{font-size:16px;font-weight:bold;color:white;min-width:50px;text-align:center;background:transparent;border:none;outline:none;transition:0.2s;-moz-appearance: textfield;}
                    .pc-count::-webkit-outer-spin-button,.pc-count::-webkit-inner-spin-button{-webkit-appearance:none;margin:0;}
                    .pc-count:focus{color:#facc15;}
                    .pc-percent{font-size:16px;font-weight:bold;min-width:50px;text-align:center;transition:0.2s;}
                    .pc-percent.positive{color:#22c55e;}
                    .pc-percent.negative{color:#ef4444;}
                    .pc-percent.zero{color:white;}
                    .pc-percent.animate{transform:scale(1.3);color:#facc15 !important;}
                    .pc-update-overlay{position:absolute;top:0;right:0;bottom:0;left:0;background:#16a34a;border-radius:20px;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:bold;color:white;opacity:0;pointer-events:none;transition:opacity 0.3s ease;z-index:10;}
                    .pc-update-overlay.active{opacity:1;pointer-events:auto;}
                    `}} />
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead>
                                <tr>
                                    <th style={{ ...thStyle, width: '40px' }}></th>
                                    <th style={{ ...thStyle, color: '#F5D56E' }}>ÜRÜN / DÖVİZ</th>
                                    <th style={{ ...thStyle, color: '#F5D56E', width: '100px' }}>TÜR</th>
                                    <th style={{ ...thStyle, verticalAlign: 'middle', paddingTop: '6px', paddingBottom: '6px' }}>
                                        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '10px', flexWrap: 'nowrap' }}>
                                            <span style={{ whiteSpace: 'nowrap', fontSize: '13px', fontWeight: 700, letterSpacing: '0.05em', color: '#F5D56E', textTransform: 'uppercase', lineHeight: 1 }}>ALIŞ FİYATI</span>
                                            <div className="pc-counter-box">
                                                <button className="pc-btn pc-btn-minus" onClick={() => { setBulkBuyAmount(prev => prev - 1); animateBuy(); }}>−</button>
                                                <div className={`pc-count${buyAnim ? ' animate' : ''}`}>{bulkBuyAmount}</div>
                                                <button className="pc-btn pc-btn-plus" onClick={() => { setBulkBuyAmount(prev => prev + 1); animateBuy(); }}>+</button>
                                                <button className="pc-btn pc-btn-save" onClick={handleBuySave}>✓</button>
                                                <button className="pc-btn pc-btn-reset" onClick={() => { setBulkBuyAmount(0); animateBuy(); }}>Sıfırla</button>
                                                <div className={`pc-update-overlay${buyOverlayAnim ? ' active' : ''}`}>Güncellendi</div>
                                            </div>
                                        </div>
                                    </th>
                                    <th style={{ ...thStyle, verticalAlign: 'middle', paddingTop: '6px', paddingBottom: '6px' }}>
                                        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '10px', flexWrap: 'nowrap' }}>
                                            <span style={{ whiteSpace: 'nowrap', fontSize: '13px', fontWeight: 700, letterSpacing: '0.05em', color: '#F5D56E', textTransform: 'uppercase', lineHeight: 1 }}>SATIŞ FİYATI</span>
                                            <div className="pc-counter-box">
                                                <button className="pc-btn pc-btn-minus" onClick={() => { setBulkSellAmount(prev => prev - 1); animateSell(); }}>−</button>
                                                <div className={`pc-count${sellAnim ? ' animate' : ''}`}>{bulkSellAmount}</div>
                                                <button className="pc-btn pc-btn-plus" onClick={() => { setBulkSellAmount(prev => prev + 1); animateSell(); }}>+</button>
                                                <button className="pc-btn pc-btn-save" onClick={handleSellSave}>✓</button>
                                                <button className="pc-btn pc-btn-reset" onClick={() => { setBulkSellAmount(0); animateSell(); }}>Sıfırla</button>
                                                <div className={`pc-update-overlay${sellOverlayAnim ? ' active' : ''}`}>Güncellendi</div>
                                            </div>
                                            <div className="pc-counter-box">
                                                <button className="pc-btn pc-btn-minus" onClick={handlePercentDecrease}>−</button>
                                                <div className={`pc-percent ${parseInt(bulkPercentage || '0') > 0 ? 'positive' : parseInt(bulkPercentage || '0') < 0 ? 'negative' : 'zero'}${percentAnim ? ' animate' : ''}`}>
                                                    {bulkPercentage || '0'}%
                                                </div>
                                                <button className="pc-btn pc-btn-plus" onClick={handlePercentIncrease}>+</button>
                                                <button className="pc-btn pc-btn-save" onClick={handleBulkUpdate}>✓</button>
                                                <button className="pc-btn pc-btn-reset" onClick={handlePercentReset}>Sıfırla</button>
                                                <div className={`pc-update-overlay${updateOverlayAnim ? ' active' : ''}`}>Güncellendi</div>
                                            </div>
                                        </div>
                                    </th>
                                    <th style={{ ...thStyle, textAlign: 'center', color: '#F5D56E', width: '60px' }}>GÖRÜNÜR</th>
                                    <th style={{ ...thStyle, textAlign: 'center', color: '#F5D56E', width: '64px' }} title="Sağ Grafik Barında Göster">GRAFİK</th>
                                    <th style={{ ...thStyle, width: '40px' }}></th>
                                </tr>
                            </thead>
                            <tbody>
                                {localRates.map((rate, index) => (
                                    <tr key={index}>
                                        <td style={{ padding: '8px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'center' }}>
                                                <button
                                                    onClick={() => moveRate(index, 'up')}
                                                    disabled={index === 0}
                                                    style={{ background: 'transparent', border: 'none', color: index === 0 ? '#333' : '#60A5FA', cursor: index === 0 ? 'default' : 'pointer', fontSize: '12px', padding: '2px', lineHeight: 1 }}
                                                >▲</button>
                                                <button
                                                    onClick={() => moveRate(index, 'down')}
                                                    disabled={index === localRates.length - 1}
                                                    style={{ background: 'transparent', border: 'none', color: index === localRates.length - 1 ? '#333' : '#60A5FA', cursor: index === localRates.length - 1 ? 'default' : 'pointer', fontSize: '12px', padding: '2px', lineHeight: 1 }}
                                                >▼</button>
                                            </div>
                                        </td>
                                        <td style={{ padding: '12px', color: '#C8D4E8', fontWeight: 500 }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                <input
                                                    type="text"
                                                    style={{ ...inputStyle, padding: '8px 12px', width: '100%' }}
                                                    value={rate.name}
                                                    onChange={(e) => handleRateChange(index, 'name', e.target.value)}
                                                />
                                                {localIsApiMode && rate.liveSymbol && rate.isManual && (
                                                    <button
                                                        type="button"
                                                        title="Bu satır elle düzenlendiği için kilitli. Canlı API beslemesine geri bağlamak için tıklayın."
                                                        onClick={() => {
                                                            const next = [...localRates];
                                                            next[index] = { ...next[index], isManual: false };
                                                            setLocalRates(next);
                                                            markRatesDirty();
                                                        }}
                                                        style={{
                                                            flexShrink: 0,
                                                            background: 'rgba(245, 158, 11, 0.14)',
                                                            border: '1px solid rgba(245, 158, 11, 0.38)',
                                                            color: '#FBBF24',
                                                            borderRadius: '6px',
                                                            padding: '5px 8px',
                                                            fontSize: '11px',
                                                            fontWeight: 700,
                                                            cursor: 'pointer',
                                                            whiteSpace: 'nowrap',
                                                        }}
                                                    >
                                                        🔒 Kilidi Aç
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                        <td style={{ padding: '12px' }}>
                                            <select
                                                style={{ ...inputStyle, padding: '8px 12px' }}
                                                value={rate.type}
                                                onChange={(e) => {
                                                    const newRates = [...localRates];
                                                    newRates[index] = { ...newRates[index], type: e.target.value as 'gold' | 'currency' };
                                                    setLocalRates(newRates);
                                                    markRatesDirty();
                                                }}
                                            >
                                                <option value="gold" style={{ background: '#0a0e1a' }}>🥇 Altın</option>
                                                <option value="currency" style={{ background: '#0a0e1a' }}>💱 Döviz</option>
                                            </select>
                                        </td>
                                        <td style={{ padding: '12px' }}>
                                            <input
                                                type="text"
                                                style={{ ...inputStyle, padding: '8px 12px' }}
                                                value={rate.buy}
                                                onChange={(e) => handleRateChange(index, 'buy', e.target.value)}
                                            />
                                        </td>
                                        <td style={{ padding: '12px' }}>
                                            <input
                                                type="text"
                                                style={{ ...inputStyle, padding: '8px 12px' }}
                                                value={rate.sell ?? ''}
                                                placeholder=""
                                                onChange={(e) => handleRateChange(index, 'sell', e.target.value)}
                                            />
                                        </td>
                                        <td style={{ padding: '12px', textAlign: 'center' }}>
                                            <input
                                                type="checkbox"
                                                checked={rate.isVisible !== false}
                                                onChange={() => handleToggleRateVisibility(index)}
                                                style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#D4A731' }}
                                            />
                                        </td>
                                        <td style={{ padding: '12px', textAlign: 'center' }}>
                                            {(() => {
                                                const eligibleForChart = rate.isVisible !== false && !isEmptySellValue(rate.sell) && Boolean(rate.name?.trim());
                                                const checked = eligibleForChart && localChartItems.includes(rate.name.trim());
                                                return (
                                                    <input
                                                        type="checkbox"
                                                        disabled={!eligibleForChart}
                                                        checked={checked}
                                                        onChange={() => handleToggleChartItem?.(rate.name)}
                                                        title={eligibleForChart ? 'Sağ grafik alanında göster' : 'Yalnızca görünür ve satış fiyatı girilmiş ürünler grafik alanında gösterilebilir'}
                                                        style={{
                                                            width: '18px',
                                                            height: '18px',
                                                            cursor: eligibleForChart ? 'pointer' : 'not-allowed',
                                                            opacity: eligibleForChart ? 1 : 0.3,
                                                            accentColor: '#3B82F6',
                                                        }}
                                                    />
                                                );
                                            })()}
                                        </td>
                                        <td style={{ padding: '12px', textAlign: 'center' }}>
                                            <button
                                                onClick={() => handleDeleteRate(index)}
                                                style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.25)', color: '#F87171', width: '32px', height: '32px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                                title="Sil"
                                            >🗑</button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>{/* /resizable wrapper */}
                <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end' }}>
                    <button type="button" onClick={handleSaveSettings} style={saveButtonStyle}>
                        DEĞİŞİKLİKLERİ KAYDET
                    </button>
                </div>
            </section>

            {/* Sağ Grafik Barı Yönetimi — YALNIZCA Fiyat Yönetimi listesindeki ürünlerden seçilir */}
            <section className="rm-section" style={{ ...sectionStyle, marginTop: '20px' }}>
                <div className="rm-section-header" style={{ ...sectionHeaderStyle, flexWrap: 'wrap', gap: '12px' }}>
                    <div>
                        <h2 style={{ ...sectionTitleStyle, marginBottom: '6px' }}>Sağ Grafik Barı Yönetimi</h2>
                        <p style={{ color: '#8B97B8', fontSize: '13px', margin: 0 }}>
                            Vitrinin sağ tarafındaki grafik kutusunda gösterilecek öğeleri seçin. Yalnızca <strong>Fiyat Yönetimi</strong> tablosundaki (satış fiyatı girilmiş) ürünler seçilebilir; tek ürün seçerseniz ekranda sabit kalır, birden fazla seçerseniz sırayla döner.
                        </p>
                    </div>
                    {(() => {
                        const eligibleProducts = localRates
                            .filter((r) => r.isVisible !== false && !isEmptySellValue(r.sell) && Boolean(r.name?.trim()))
                            .map((r) => r.name.trim());
                        const activeSelected = localChartItems.filter((n) => eligibleProducts.includes(n));
                        const pinnedSingle = activeSelected.length === 1 ? activeSelected[0] : '';

                        return (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                                <select
                                    aria-label="Tek ürün sabitle"
                                    value={pinnedSingle}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        if (val) {
                                            setLocalChartItems?.([val]);
                                        } else {
                                            setLocalChartItems?.(eligibleProducts);
                                        }
                                    }}
                                    style={{
                                        ...inputStyle,
                                        width: 'auto',
                                        minWidth: '220px',
                                        padding: '9px 14px',
                                        background: '#0d1326',
                                        border: '1px solid rgba(212, 167, 49, 0.35)',
                                        color: '#F5D56E',
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                    }}
                                >
                                    <option value="" style={{ background: '#0a0e1a', color: '#C8D4E8' }}>
                                        🔄 Çoklu Seçim / Döngü ({activeSelected.length} ürün)
                                    </option>
                                    {eligibleProducts.map((pName) => (
                                        <option key={pName} value={pName} style={{ background: '#0a0e1a', color: '#F5D56E' }}>
                                            📌 Sadece: {pName}
                                        </option>
                                    ))}
                                </select>

                                <button
                                    type="button"
                                    onClick={() => setLocalChartItems?.(eligibleProducts)}
                                    style={{
                                        background: 'rgba(59, 130, 246, 0.14)',
                                        border: '1px solid rgba(59, 130, 246, 0.35)',
                                        color: '#93C5FD',
                                        padding: '9px 14px',
                                        borderRadius: '8px',
                                        fontSize: '13px',
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                    }}
                                >
                                    Tümünü Seç
                                </button>
                            </div>
                        );
                    })()}
                </div>

                {/* Vitrin Tablo Çizgisi & Sağ Panel (Grafik, Mağaza Adı, Saat) Genişlik Ayarları */}
                {(setLocalProductColWidth || setLocalRightPanelWidth) && (
                    <div style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                        gap: '16px',
                        padding: '16px 18px',
                        marginBottom: '18px',
                        borderRadius: '12px',
                        background: 'rgba(13, 19, 38, 0.72)',
                        border: '1px solid rgba(212, 167, 49, 0.25)',
                    }}>
                        {setLocalProductColWidth && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <span style={{ fontSize: '13px', fontWeight: 700, color: '#E2E8F0' }}>
                                        1. Ürün İsim Çizgisi Konumu
                                    </span>
                                    <span style={{ fontSize: '13px', fontWeight: 800, color: '#F5D56E', fontFamily: 'var(--font-mono)' }}>
                                        %{localProductColWidth}
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    min={26}
                                    max={55}
                                    step={0.5}
                                    value={localProductColWidth}
                                    onChange={(e) => setLocalProductColWidth(Number(e.target.value))}
                                    style={{ width: '100%', accentColor: '#D4A731', cursor: 'pointer' }}
                                />
                                <span style={{ fontSize: '11.5px', color: '#94A3B8' }}>
                                    Sola çektikçe Alış ve Satış sütunları sola yaklaşır (Önerilen: %{DEFAULT_PRODUCT_COL_WIDTH}).
                                </span>
                            </div>
                        )}
                        {setLocalRightPanelWidth && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <span style={{ fontSize: '13px', fontWeight: 700, color: '#E2E8F0' }}>
                                        2. Sağ Panel (Grafik & Saat) Genişliği
                                    </span>
                                    <span style={{ fontSize: '13px', fontWeight: 800, color: '#4ADE80', fontFamily: 'var(--font-mono)' }}>
                                        %{localRightPanelWidth}
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    min={15}
                                    max={38}
                                    step={0.5}
                                    value={localRightPanelWidth}
                                    onChange={(e) => setLocalRightPanelWidth(Number(e.target.value))}
                                    style={{ width: '100%', accentColor: '#4ADE80', cursor: 'pointer' }}
                                />
                                <span style={{ fontSize: '11.5px', color: '#94A3B8' }}>
                                    Büyüttükçe sağdaki grafik eğrisi, mağaza kartı ve saat alanı genişler (Önerilen: %{DEFAULT_RIGHT_PANEL_WIDTH}).
                                </span>
                            </div>
                        )}
                    </div>
                )}

                <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                    gap: '10px',
                }}>
                    {localRates.filter((r) => Boolean(r.name?.trim())).map((rate, idx) => {
                        const cleanName = rate.name.trim();
                        const eligible = rate.isVisible !== false && !isEmptySellValue(rate.sell);
                        const isSelected = eligible && localChartItems.includes(cleanName);

                        return (
                            <button
                                key={`${cleanName}-${idx}`}
                                type="button"
                                disabled={!eligible}
                                onClick={() => handleToggleChartItem?.(cleanName)}
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: '10px',
                                    padding: '11px 14px',
                                    borderRadius: '10px',
                                    border: isSelected
                                        ? '1px solid rgba(212, 167, 49, 0.65)'
                                        : '1px solid rgba(255, 255, 255, 0.08)',
                                    background: isSelected
                                        ? 'linear-gradient(135deg, rgba(212, 167, 49, 0.18), rgba(212, 167, 49, 0.06))'
                                        : 'rgba(255, 255, 255, 0.025)',
                                    color: eligible ? (isSelected ? '#F5D56E' : '#C8D4E8') : '#475569',
                                    cursor: eligible ? 'pointer' : 'not-allowed',
                                    opacity: eligible ? 1 : 0.55,
                                    textAlign: 'left',
                                    transition: 'all 0.2s ease',
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0 }}>
                                    <span style={{
                                        width: '18px',
                                        height: '18px',
                                        borderRadius: '5px',
                                        border: isSelected ? '1px solid #F5D56E' : '1px solid rgba(148, 163, 184, 0.4)',
                                        background: isSelected ? '#D4A731' : 'transparent',
                                        color: '#0a0e1a',
                                        fontSize: '12px',
                                        fontWeight: 900,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        flexShrink: 0,
                                    }}>
                                        {isSelected ? '✓' : ''}
                                    </span>
                                    <div style={{ minWidth: 0 }}>
                                        <div style={{
                                            fontSize: '13.5px',
                                            fontWeight: 700,
                                            whiteSpace: 'nowrap',
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                        }}>
                                            {cleanName}
                                        </div>
                                        <div style={{ fontSize: '11px', color: eligible ? '#64748B' : '#64748B' }}>
                                            {!eligible
                                                ? (rate.isVisible === false ? 'Gizli ürün' : 'Satış fiyatı boş')
                                                : `Satış: ₺${rate.sell}`}
                                        </div>
                                    </div>
                                </div>
                            </button>
                        );
                    })}
                </div>

                <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                    <span style={{ fontSize: '12.5px', color: '#94A3B8' }}>
                        {(() => {
                            const eligibleSet = new Set(
                                localRates
                                    .filter((r) => r.isVisible !== false && !isEmptySellValue(r.sell))
                                    .map((r) => r.name.trim())
                            );
                            const count = localChartItems.filter((n) => eligibleSet.has(n)).length;
                            if (count === 1) return '📌 Tek ürün seçili — sağ grafik barında sabit olarak gösterilir.';
                            if (count > 1) return `🔄 ${count} ürün seçili — sağ grafik barında 7 saniyede bir sırayla döner.`;
                            return '⚠️ Henüz ürün seçilmedi — lütfen en az 1 ürün işaretleyin.';
                        })()}
                    </span>
                    <button type="button" onClick={handleSaveChartItemsOnly || handleSaveSettings} style={saveButtonStyle}>
                        GRAFİK SEÇİMİNİ KAYDET
                    </button>
                </div>
            </section>

            {/* Alt Bant Veri Yönetimi */}
            <section className="rm-section" style={{ ...sectionStyle, marginTop: '20px' }}>
                <div className="rm-section-header" style={sectionHeaderStyle}>
                    <h2 style={{ ...sectionTitleStyle, marginBottom: 0 }}>Alt Bant Veri Yönetimi</h2>
                    <button onClick={handleAddTickerItem} style={addButtonStyle}>
                        <span>+</span> Yeni Ekle
                    </button>
                </div>

                {/* Alt Bant Yükseklik & Ürün Yazı Boyutu Ayarları */}
                {(setLocalBottomBarScale || setLocalBottomBarFontSize) && (
                    <div style={{
                        marginBottom: '18px',
                        padding: '16px 18px',
                        borderRadius: '12px',
                        background: 'rgba(13, 19, 38, 0.72)',
                        border: '1px solid rgba(212, 167, 49, 0.25)',
                    }}>
                        <div style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                            gap: '16px',
                        }}>
                            {setLocalBottomBarScale && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                        <span style={{ fontSize: '13px', fontWeight: 700, color: '#E2E8F0' }}>
                                            1. Alt Bant Yüksekliği
                                        </span>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            <button
                                                type="button"
                                                aria-label="Alt bant yüksekliğini azalt"
                                                onClick={() => setLocalBottomBarScale(clampBottomBarScale(localBottomBarScale - 5))}
                                                style={{ background: 'rgba(255,255,255,0.06)', color: '#F5D56E', border: '1px solid rgba(212,167,49,0.35)', borderRadius: '6px', width: '28px', height: '26px', cursor: 'pointer', fontSize: '16px', fontWeight: 800, lineHeight: 1 }}
                                            >-</button>
                                            <span style={{ fontSize: '13px', fontWeight: 800, color: '#F5D56E', fontFamily: 'var(--font-mono)', minWidth: '44px', textAlign: 'center' }}>
                                                %{clampBottomBarScale(localBottomBarScale)}
                                            </span>
                                            <button
                                                type="button"
                                                aria-label="Alt bant yüksekliğini artır"
                                                onClick={() => setLocalBottomBarScale(clampBottomBarScale(localBottomBarScale + 5))}
                                                style={{ background: 'rgba(255,255,255,0.06)', color: '#F5D56E', border: '1px solid rgba(212,167,49,0.35)', borderRadius: '6px', width: '28px', height: '26px', cursor: 'pointer', fontSize: '16px', fontWeight: 800, lineHeight: 1 }}
                                            >+</button>
                                        </div>
                                    </div>
                                    <input
                                        type="range"
                                        min={70}
                                        max={200}
                                        step={5}
                                        aria-label="Alt Bant Yüksekliği"
                                        value={clampBottomBarScale(localBottomBarScale)}
                                        onChange={(e) => setLocalBottomBarScale(Number(e.target.value))}
                                        style={{ width: '100%', accentColor: '#D4A731', cursor: 'pointer' }}
                                    />
                                    <span style={{ fontSize: '11.5px', color: '#94A3B8' }}>
                                        Alt şeridin yüksekliğini ayarlar (Varsayılan: %{DEFAULT_BOTTOM_BAR_SCALE}, dünkü 1080p ≈ %115).
                                    </span>
                                </div>
                            )}

                            {setLocalBottomBarFontSize && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                        <span style={{ fontSize: '13px', fontWeight: 700, color: '#E2E8F0' }}>
                                            2. Alt Bant Ürün Yazı Boyutu
                                        </span>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            <button
                                                type="button"
                                                aria-label="Alt bant yazı boyutunu küçült"
                                                onClick={() => setLocalBottomBarFontSize(clampBottomBarFontSize(localBottomBarFontSize - 5))}
                                                style={{ background: 'rgba(255,255,255,0.06)', color: '#4ADE80', border: '1px solid rgba(74,222,128,0.35)', borderRadius: '6px', width: '28px', height: '26px', cursor: 'pointer', fontSize: '16px', fontWeight: 800, lineHeight: 1 }}
                                            >-</button>
                                            <span style={{ fontSize: '13px', fontWeight: 800, color: '#4ADE80', fontFamily: 'var(--font-mono)', minWidth: '44px', textAlign: 'center' }}>
                                                %{clampBottomBarFontSize(localBottomBarFontSize)}
                                            </span>
                                            <button
                                                type="button"
                                                aria-label="Alt bant yazı boyutunu büyüt"
                                                onClick={() => setLocalBottomBarFontSize(clampBottomBarFontSize(localBottomBarFontSize + 5))}
                                                style={{ background: 'rgba(255,255,255,0.06)', color: '#4ADE80', border: '1px solid rgba(74,222,128,0.35)', borderRadius: '6px', width: '28px', height: '26px', cursor: 'pointer', fontSize: '16px', fontWeight: 800, lineHeight: 1 }}
                                            >+</button>
                                        </div>
                                    </div>
                                    <input
                                        type="range"
                                        min={70}
                                        max={200}
                                        step={5}
                                        aria-label="Alt Bant Ürün Yazı Boyutu"
                                        value={clampBottomBarFontSize(localBottomBarFontSize)}
                                        onChange={(e) => setLocalBottomBarFontSize(Number(e.target.value))}
                                        style={{ width: '100%', accentColor: '#4ADE80', cursor: 'pointer' }}
                                    />
                                    <span style={{ fontSize: '11.5px', color: '#94A3B8' }}>
                                        USD/TRY, EUR/TRY, HAS ve ONS etiket/fiyat yazılarını bağımsız büyütür (Varsayılan: %{DEFAULT_BOTTOM_BAR_FONT_SIZE}).
                                    </span>
                                </div>
                            )}
                        </div>

                        {/* Canlı mini önizleme şeridi */}
                        {(() => {
                            const pH = clampBottomBarScale(localBottomBarScale) / 100;
                            const pF = clampBottomBarFontSize(localBottomBarFontSize) / 100;
                            const sampleLabel = `${Math.round(14 * pF)}px`;
                            const sampleVal = `${Math.round(18 * pF)}px`;
                            return (
                                <div style={{
                                    marginTop: '14px',
                                    paddingTop: `${Math.round(6 * pH)}px`,
                                    paddingBottom: `${Math.round(6 * pH)}px`,
                                    paddingLeft: '14px',
                                    paddingRight: '14px',
                                    minHeight: `${Math.round(44 * pH)}px`,
                                    borderRadius: '8px',
                                    background: 'linear-gradient(135deg, rgba(16, 23, 42, 0.98), rgba(9, 13, 24, 0.99))',
                                    border: '1px solid rgba(212, 167, 49, 0.3)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-around',
                                    overflow: 'hidden',
                                    whiteSpace: 'nowrap',
                                }}>
                                    <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                                        <span style={{ fontSize: sampleLabel, fontWeight: 800, color: '#E5BC4A', marginRight: '6px' }}>USD/TRY</span>
                                        <span style={{ fontSize: sampleVal, fontWeight: 800, color: '#F5D56E', fontFamily: 'var(--font-mono)' }}>51.25 - 52.00</span>
                                    </span>
                                    <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                                        <span style={{ fontSize: sampleLabel, fontWeight: 800, color: '#E5BC4A', marginRight: '6px' }}>EUR/TRY</span>
                                        <span style={{ fontSize: sampleVal, fontWeight: 800, color: '#F5D56E', fontFamily: 'var(--font-mono)' }}>54.50 - 55.25</span>
                                    </span>
                                    <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                                        <span style={{ fontSize: sampleLabel, fontWeight: 800, color: '#E5BC4A', marginRight: '6px' }}>HAS</span>
                                        <span style={{ fontSize: sampleVal, fontWeight: 800, color: '#F5D56E', fontFamily: 'var(--font-mono)' }}>6047.02</span>
                                    </span>
                                    <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                                        <span style={{ fontSize: sampleLabel, fontWeight: 800, color: '#E5BC4A', marginRight: '6px' }}>ONS</span>
                                        <span style={{ fontSize: sampleVal, fontWeight: 800, color: '#F5D56E', fontFamily: 'var(--font-mono)' }}>3610.42</span>
                                    </span>
                                </div>
                            );
                        })()}
                    </div>
                )}
                <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead>
                            <tr>
                                <th style={{ ...thStyle, width: '40px' }}></th>
                                <th style={thStyle}>Ürün Adı</th>
                                <th style={thStyle}>Değer / Alış - Satış</th>
                                <th style={{ ...thStyle, textAlign: 'center', width: '60px' }}>Görünür</th>
                                <th style={{ ...thStyle, width: '40px' }}></th>
                            </tr>
                        </thead>
                        <tbody>
                            {localTickerItems.map((item, index) => {
                                const isUsdEur = isStaticUsdOrEurTickerItem(item);
                                const pair = isUsdEur ? splitTickerBuySellValue(item.value) : null;
                                return (
                                <tr key={index}>
                                    <td style={{ padding: '8px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                        <div style={{ display: 'flex', gap: '8px', justifyContent: 'center' }}>
                                            <button
                                                onClick={() => moveTicker(index, 'left')}
                                                disabled={index === 0}
                                                style={{ background: 'transparent', border: 'none', color: index === 0 ? '#333' : '#60A5FA', cursor: index === 0 ? 'default' : 'pointer', fontSize: '16px', padding: '4px', lineHeight: 1 }}
                                                title="Sola (Öne) Taşı"
                                            >◄</button>
                                            <button
                                                onClick={() => moveTicker(index, 'right')}
                                                disabled={index === localTickerItems.length - 1}
                                                style={{ background: 'transparent', border: 'none', color: index === localTickerItems.length - 1 ? '#333' : '#60A5FA', cursor: index === localTickerItems.length - 1 ? 'default' : 'pointer', fontSize: '16px', padding: '4px', lineHeight: 1 }}
                                                title="Sağa (Arkaya) Taşı"
                                            >►</button>
                                        </div>
                                    </td>
                                    <td style={{ padding: '12px' }}>
                                        <input type="text" style={{ ...inputStyle, padding: '8px 12px' }} value={item.name} onChange={(e) => handleTickerChange(index, 'name', e.target.value)} />
                                    </td>
                                    <td style={{ padding: '12px' }}>
                                        {isUsdEur && pair ? (
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                <input
                                                    type="text"
                                                    aria-label={`${item.name} Alış`}
                                                    placeholder="Alış (örn: 51.00)"
                                                    style={{ ...inputStyle, padding: '8px 10px', borderColor: 'rgba(96, 165, 250, 0.35)' }}
                                                    value={pair.buy}
                                                    onChange={(e) => handleTickerChange(index, 'value', joinTickerBuySellValue(e.target.value, pair.sell))}
                                                />
                                                <span style={{ color: '#8B97B8', fontWeight: 700 }}>-</span>
                                                <input
                                                    type="text"
                                                    aria-label={`${item.name} Satış`}
                                                    placeholder="Satış (örn: 51.75)"
                                                    style={{ ...inputStyle, padding: '8px 10px', borderColor: 'rgba(212, 167, 49, 0.4)' }}
                                                    value={pair.sell}
                                                    onChange={(e) => handleTickerChange(index, 'value', joinTickerBuySellValue(pair.buy, e.target.value))}
                                                />
                                            </div>
                                        ) : (
                                            <input type="text" style={{ ...inputStyle, padding: '8px 12px' }} value={item.value} onChange={(e) => handleTickerChange(index, 'value', e.target.value)} />
                                        )}
                                    </td>
                                    <td style={{ padding: '12px', textAlign: 'center' }}>
                                        <input type="checkbox" checked={item.isVisible !== false} onChange={() => handleToggleTickerItemVisibility(index)} style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#D4A731' }} />
                                    </td>
                                    <td style={{ padding: '12px', textAlign: 'center' }}>
                                        <button
                                            onClick={() => handleDeleteTickerItem(index)}
                                            style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.25)', color: '#F87171', width: '32px', height: '32px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                            title="Sil"
                                        >🗑</button>
                                    </td>
                                </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
                <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end' }}>
                    <button type="button" onClick={handleSaveTickerOnly || handleSaveSettings} style={saveButtonStyle}>
                        ALT BANT VERİLERİNİ KAYDET
                    </button>
                </div>
            </section>
        </div>
    );
};

export default RateManagement;
