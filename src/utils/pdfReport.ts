/**
 * Sıfır bağımlılıklı, %100 Türkçe karakter (ÇĞİÖŞÜçğıöşü + ₺) uyumlu gerçek A4 PDF üretici.
 * - Yüksek çözünürlüklü A4 Canvas (1240×1754, 150 DPI) üzerinde sistem fontlarıyla temiz
 *   Gelirler / Giderler / Oranlar bölümlerini çizer, JPEG olarak paketleyip geçerli
 *   PDF 1.4 belgesi üretir.
 * - Harici ağır kütüphane (jsPDF/pdfmake/font gömme) eklemeden Web OTA boyutunu küçük tutar.
 */

export interface PdfReportItem {
    ad: string;
    kategori: string;
    tutar: number;
}

export interface KarPdfReportInput {
    shopName: string;
    periodLabel: string;
    dateFrom: string;
    dateTo: string;
    generatedAt: string;
    gelirler: PdfReportItem[];
    giderler: PdfReportItem[];
    toplamGelir: number;
    toplamGider: number;
    netKar: number;
    karMarji: number;
}

const A4_W_PT = 595.28;
const A4_H_PT = 841.89;
const PAGE_W = 1240;
const PAGE_H = 1754;
const MARGIN = 68;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BOTTOM_LIMIT = PAGE_H - 90;

function formatTL(val: number): string {
    return '₺' + Number(val || 0).toLocaleString('tr-TR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
}

function formatDateTr(iso: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? `${m[3]}.${m[2]}.${m[1]}` : (iso || '—');
}

function formatPct(val: number): string {
    if (!Number.isFinite(val)) return '%0,00';
    return '%' + val.toLocaleString('tr-TR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
    const clean = String(text || '—');
    if (ctx.measureText(clean).width <= maxW) return clean;
    let trimmed = clean;
    while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxW) {
        trimmed = trimmed.slice(0, -1);
    }
    return `${trimmed}…`;
}

function roundRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
): void {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
        out.set(c, offset);
        offset += c.length;
    }
    return out;
}

/**
 * Verilen JPEG sayfalarını geçerli bir PDF 1.4 belgesi olarak paketler.
 */
export function wrapJpegsInPdf(
    pages: Array<{ jpegBytes: Uint8Array; widthPx: number; heightPx: number }>
): Uint8Array {
    if (pages.length === 0) {
        throw new Error('PDF oluşturmak için en az 1 sayfa gereklidir.');
    }

    const enc = new TextEncoder();
    const parts: Uint8Array[] = [];
    const offsets: number[] = [0]; // obj 0 (free)
    let cursor = 0;

    const push = (chunk: Uint8Array | string) => {
        const bytes = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
        parts.push(bytes);
        cursor += bytes.length;
    };

    const startObj = (id: number) => {
        offsets[id] = cursor;
        push(`${id} 0 obj\n`);
    };

    const endObj = () => push('\nendobj\n');

    push('%PDF-1.4\n');
    push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    // Obj 1: Catalog, Obj 2: Pages
    const pageObjIds: number[] = [];
    let nextId = 3;
    const pageEntries = pages.map((page) => {
        const imgId = nextId++;
        const contentId = nextId++;
        const pageId = nextId++;
        pageObjIds.push(pageId);
        return { page, imgId, contentId, pageId };
    });

    startObj(1);
    push('<< /Type /Catalog /Pages 2 0 R >>');
    endObj();

    startObj(2);
    push(`<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`);
    endObj();

    for (const { page, imgId, contentId, pageId } of pageEntries) {
        startObj(imgId);
        push(
            `<< /Type /XObject /Subtype /Image /Width ${page.widthPx} /Height ${page.heightPx}` +
            ` /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBytes.length} >>\nstream\n`
        );
        push(page.jpegBytes);
        push('\nendstream');
        endObj();

        const streamContent = `q\n${A4_W_PT.toFixed(2)} 0 0 ${A4_H_PT.toFixed(2)} 0 0 cm\n/Im0 Do\nQ\n`;
        const streamBytes = enc.encode(streamContent);
        startObj(contentId);
        push(`<< /Length ${streamBytes.length} >>\nstream\n`);
        push(streamBytes);
        push('endstream');
        endObj();

        startObj(pageId);
        push(
            `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_W_PT.toFixed(2)} ${A4_H_PT.toFixed(2)}]` +
            ` /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`
        );
        endObj();
    }

    const totalObjs = nextId;
    const xrefOffset = cursor;
    push(`xref\n0 ${totalObjs}\n`);
    push('0000000000 65535 f \n');
    for (let i = 1; i < totalObjs; i++) {
        const off = String(offsets[i] || 0).padStart(10, '0');
        push(`${off} 00000 n \n`);
    }
    push(
        `trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
    );

    return concatBytes(parts);
}

function createA4Canvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        throw new Error('Tarayıcı 2D Canvas desteği bulunamadı.');
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    return { canvas, ctx };
}

function drawFooter(ctx: CanvasRenderingContext2D, pageNum: number, generatedAt: string): void {
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(MARGIN, PAGE_H - 64);
    ctx.lineTo(PAGE_W - MARGIN, PAGE_H - 64);
    ctx.stroke();

    ctx.font = '500 18px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = '#64748B';
    ctx.textAlign = 'left';
    ctx.fillText(`Kurmatik.net · Oluşturulma: ${generatedAt}`, MARGIN, PAGE_H - 36);
    ctx.textAlign = 'right';
    ctx.fillText(`Sayfa ${pageNum}`, PAGE_W - MARGIN, PAGE_H - 36);
    ctx.textAlign = 'left';
}

function drawHeader(ctx: CanvasRenderingContext2D, input: KarPdfReportInput, continued: boolean): number {
    const h = continued ? 96 : 158;
    ctx.fillStyle = '#141C32';
    roundRectPath(ctx, MARGIN, 48, CONTENT_W, h, 16);
    ctx.fill();

    // Gold accent stripe
    ctx.fillStyle = '#D4A731';
    ctx.fillRect(MARGIN, 48 + h - 6, CONTENT_W, 6);

    ctx.fillStyle = '#F5D56E';
    ctx.font = '800 32px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(continued ? 'KURMATİK — RAPOR DEVAMI' : 'GELİR / GİDER VE KAR RAPORU', MARGIN + 30, 48 + (continued ? 56 : 62));

    if (!continued) {
        ctx.fillStyle = '#E2E8F0';
        ctx.font = '600 22px "Segoe UI", Arial, sans-serif';
        ctx.fillText(fitText(ctx, input.shopName || 'Kurmatik Exchange', CONTENT_W - 430), MARGIN + 30, 48 + 104);

        ctx.fillStyle = '#94A3B8';
        ctx.font = '500 19px "Segoe UI", Arial, sans-serif';
        ctx.fillText(`Periyot: ${input.periodLabel}   ·   Tarih: ${formatDateTr(input.dateFrom)} – ${formatDateTr(input.dateTo)}`, MARGIN + 30, 48 + 136);

        ctx.textAlign = 'right';
        ctx.fillStyle = '#F5D56E';
        ctx.font = '700 21px "Segoe UI", Arial, sans-serif';
        ctx.fillText('KURMATİK.NET', PAGE_W - MARGIN - 30, 48 + 60);
        ctx.fillStyle = '#CBD5E1';
        ctx.font = '500 17px "Segoe UI", Arial, sans-serif';
        ctx.fillText(input.generatedAt, PAGE_W - MARGIN - 30, 48 + 94);
        ctx.textAlign = 'left';
    }

    return 48 + h + 30;
}

function drawKpiCards(ctx: CanvasRenderingContext2D, y: number, input: KarPdfReportInput): number {
    const gap = 18;
    const cardW = (CONTENT_W - gap * 3) / 4;
    const cardH = 114;
    const giderOrani = input.toplamGelir > 0 ? (input.toplamGider / input.toplamGelir) * 100 : 0;

    const cards = [
        {
            title: 'TOPLAM GELİR',
            value: formatTL(input.toplamGelir),
            sub: `${input.gelirler.length} kalem`,
            accent: '#059669',
            bg: '#ECFDF5',
            border: '#A7F3D0',
        },
        {
            title: 'TOPLAM GİDER',
            value: formatTL(input.toplamGider),
            sub: `${input.giderler.length} kalem · ${formatPct(giderOrani)}`,
            accent: '#DC2626',
            bg: '#FEF2F2',
            border: '#FECACA',
        },
        {
            title: input.netKar >= 0 ? 'NET KAR' : 'NET ZARAR',
            value: formatTL(input.netKar),
            sub: 'Gelir − Gider',
            accent: input.netKar >= 0 ? '#B45309' : '#DC2626',
            bg: input.netKar >= 0 ? '#FFFBEB' : '#FEF2F2',
            border: input.netKar >= 0 ? '#FDE68A' : '#FECACA',
        },
        {
            title: 'KAR MARJI',
            value: input.toplamGelir > 0 ? formatPct(input.karMarji) : '—',
            sub: input.toplamGelir > 0 ? `Gider Payı: ${formatPct(giderOrani)}` : 'Gelir girilmedi',
            accent: '#6D28D9',
            bg: '#F5F3FF',
            border: '#DDD6FE',
        },
    ];

    cards.forEach((card, i) => {
        const x = MARGIN + i * (cardW + gap);
        ctx.fillStyle = card.bg;
        roundRectPath(ctx, x, y, cardW, cardH, 12);
        ctx.fill();
        ctx.strokeStyle = card.border;
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = card.accent;
        ctx.fillRect(x + 1, y + 1, cardW - 2, 6);

        ctx.font = '700 16px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = '#475569';
        ctx.fillText(card.title, x + 18, y + 36);

        ctx.font = '800 25px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = card.accent;
        ctx.fillText(fitText(ctx, card.value, cardW - 36), x + 18, y + 73);

        ctx.font = '600 15px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = '#64748B';
        ctx.fillText(fitText(ctx, card.sub, cardW - 36), x + 18, y + 99);
    });

    return y + cardH + 30;
}

export function buildKarPdfBytes(input: KarPdfReportInput): Uint8Array {
    const jpegPages: Array<{ jpegBytes: Uint8Array; widthPx: number; heightPx: number }> = [];
    let current = createA4Canvas();
    let pageNum = 1;
    let y = drawHeader(current.ctx, input, false);
    y = drawKpiCards(current.ctx, y, input);

    const flushCurrentPage = () => {
        const { canvas, ctx } = current;
        drawFooter(ctx, pageNum, input.generatedAt);
        try {
            jpegPages.push({
                jpegBytes: dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.92)),
                widthPx: canvas.width,
                heightPx: canvas.height,
            });
        } finally {
            // 1 GB RAM'li cihazlarda her sayfanın ~8.7 MB canvas tamponunu anında serbest bırak
            canvas.width = 0;
            canvas.height = 0;
        }
    };

    const startNewPage = () => {
        flushCurrentPage();
        pageNum += 1;
        current = createA4Canvas();
        y = drawHeader(current.ctx, input, true);
    };

    const ensureSpace = (needed: number) => {
        if (y + needed > BOTTOM_LIMIT) {
            startNewPage();
        }
    };

    const renderSectionTable = (
        title: string,
        items: PdfReportItem[],
        total: number,
        shareLabel: string,
        accent: string,
        tintBg: string,
        borderColor: string,
        emptyText: string
    ) => {
        const colNameW = 470;
        const colCatW = 240;
        const colAmtW = 220;
        const rowH = 44;

        const drawTableHeader = () => {
            const { ctx } = current;
            ctx.fillStyle = accent;
            roundRectPath(ctx, MARGIN, y, CONTENT_W, 44, 8);
            ctx.fill();
            ctx.fillStyle = '#FFFFFF';
            ctx.font = '800 20px "Segoe UI", Arial, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(title, MARGIN + 20, y + 29);
            ctx.textAlign = 'right';
            ctx.fillText(`TOPLAM: ${formatTL(total)}`, PAGE_W - MARGIN - 20, y + 29);
            y += 50;

            ctx.fillStyle = '#F1F5F9';
            ctx.fillRect(MARGIN, y, CONTENT_W, 38);
            ctx.strokeStyle = '#CBD5E1';
            ctx.lineWidth = 1.5;
            ctx.strokeRect(MARGIN, y, CONTENT_W, 38);

            ctx.fillStyle = '#334155';
            ctx.font = '700 16px "Segoe UI", Arial, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText('KALEM ADI', MARGIN + 16, y + 25);
            ctx.fillText('KATEGORİ', MARGIN + colNameW + 12, y + 25);
            ctx.textAlign = 'right';
            ctx.fillText('TUTAR (₺)', MARGIN + colNameW + colCatW + colAmtW - 14, y + 25);
            ctx.fillText(shareLabel.toUpperCase(), PAGE_W - MARGIN - 16, y + 25);
            ctx.textAlign = 'left';
            y += 38;
        };

        // Header (50) + colHead (38) + min 1 row (44) + totalRow (46) = 178px
        ensureSpace(178);
        drawTableHeader();

        if (items.length === 0) {
            const { ctx } = current;
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(MARGIN, y, CONTENT_W, rowH);
            ctx.strokeStyle = '#E2E8F0';
            ctx.strokeRect(MARGIN, y, CONTENT_W, rowH);
            ctx.fillStyle = '#94A3B8';
            ctx.font = 'italic 18px "Segoe UI", Arial, sans-serif';
            ctx.fillText(emptyText, MARGIN + 16, y + 28);
            y += rowH;
        } else {
            items.forEach((item, idx) => {
                if (y + rowH > BOTTOM_LIMIT - 48) {
                    startNewPage();
                    drawTableHeader();
                }
                const { ctx } = current;
                ctx.fillStyle = idx % 2 === 0 ? '#FFFFFF' : '#F8FAFC';
                ctx.fillRect(MARGIN, y, CONTENT_W, rowH);
                ctx.strokeStyle = '#E2E8F0';
                ctx.lineWidth = 1;
                ctx.strokeRect(MARGIN, y, CONTENT_W, rowH);

                const share = total > 0 ? ((item.tutar || 0) / total) * 100 : 0;
                ctx.fillStyle = '#0F172A';
                ctx.font = '600 18px "Segoe UI", Arial, sans-serif';
                ctx.textAlign = 'left';
                ctx.fillText(fitText(ctx, item.ad || 'İsimsiz Kalem', colNameW - 28), MARGIN + 16, y + 28);

                ctx.fillStyle = '#475569';
                ctx.font = '500 17px "Segoe UI", Arial, sans-serif';
                ctx.fillText(fitText(ctx, item.kategori || '—', colCatW - 20), MARGIN + colNameW + 12, y + 28);

                ctx.fillStyle = accent;
                ctx.font = '700 18px "Segoe UI", Arial, sans-serif';
                ctx.textAlign = 'right';
                ctx.fillText(formatTL(item.tutar || 0), MARGIN + colNameW + colCatW + colAmtW - 14, y + 28);

                ctx.fillStyle = '#334155';
                ctx.font = '600 17px "Segoe UI", Arial, sans-serif';
                ctx.fillText(formatPct(share), PAGE_W - MARGIN - 16, y + 28);
                ctx.textAlign = 'left';
                y += rowH;
            });
        }

        // Section Total Row
        const { ctx } = current;
        ctx.fillStyle = tintBg;
        ctx.fillRect(MARGIN, y, CONTENT_W, 46);
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = 2;
        ctx.strokeRect(MARGIN, y, CONTENT_W, 46);

        ctx.fillStyle = accent;
        ctx.font = '800 19px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`${title} TOPLAMI`, MARGIN + 16, y + 30);
        ctx.textAlign = 'right';
        ctx.fillText(formatTL(total), MARGIN + colNameW + colCatW + colAmtW - 14, y + 30);
        ctx.fillText(formatPct(total > 0 ? 100 : 0), PAGE_W - MARGIN - 16, y + 30);
        ctx.textAlign = 'left';
        y += 46 + 32;
    };

    // 1. Gelirler
    renderSectionTable(
        '1. GELİR KALEMLERİ',
        input.gelirler,
        input.toplamGelir,
        'Gelir Payı',
        '#059669',
        '#ECFDF5',
        '#6EE7B7',
        'Kayıtlı gelir kalemi bulunmuyor.'
    );

    // 2. Giderler
    renderSectionTable(
        '2. GİDER KALEMLERİ',
        input.giderler,
        input.toplamGider,
        'Gider Payı',
        '#DC2626',
        '#FEF2F2',
        '#FCA5A5',
        'Kayıtlı gider kalemi bulunmuyor.'
    );

    // 3. Oranlar & Özet Analizi
    ensureSpace(340);
    const { ctx } = current;
    const boxH = 310;
    ctx.fillStyle = '#FFFDF5';
    roundRectPath(ctx, MARGIN, y, CONTENT_W, boxH, 14);
    ctx.fill();
    ctx.strokeStyle = '#D4A731';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = '#141C32';
    roundRectPath(ctx, MARGIN, y, CONTENT_W, 48, 12);
    ctx.fill();
    ctx.fillRect(MARGIN, y + 28, CONTENT_W, 20);
    ctx.fillStyle = '#F5D56E';
    ctx.font = '800 20px "Segoe UI", Arial, sans-serif';
    ctx.fillText('3. FİNANSAL ÖZET VE ORANLAR', MARGIN + 22, y + 31);

    const giderOrani = input.toplamGelir > 0 ? (input.toplamGider / input.toplamGelir) * 100 : 0;
    const gelirGiderKat = input.toplamGider > 0 ? input.toplamGelir / input.toplamGider : 0;
    const netLabel = input.netKar >= 0 ? 'Net Kar' : 'Net Zarar';
    const netColor = input.netKar >= 0 ? '#B45309' : '#DC2626';

    const leftX = MARGIN + 26;
    const rightColX = MARGIN + CONTENT_W / 2 + 24;
    const rowStart = y + 84;
    const summaryRows = [
        { k: 'Toplam Gelir', v: formatTL(input.toplamGelir), c: '#059669' },
        { k: 'Toplam Gider', v: formatTL(input.toplamGider), c: '#DC2626' },
        { k: netLabel, v: formatTL(input.netKar), c: netColor },
        { k: 'Net Kar Marjı (Kar ÷ Gelir)', v: formatPct(input.karMarji), c: '#6D28D9' },
    ];
    summaryRows.forEach((sr, i) => {
        const ry = rowStart + i * 48;
        ctx.fillStyle = '#334155';
        ctx.font = '600 18px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(sr.k, leftX, ry);
        ctx.fillStyle = sr.c;
        ctx.font = '800 20px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(sr.v, MARGIN + CONTENT_W / 2 - 22, ry);
        ctx.strokeStyle = '#E5E7EB';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(leftX, ry + 14);
        ctx.lineTo(MARGIN + CONTENT_W / 2 - 22, ry + 14);
        ctx.stroke();
    });

    // Vertical divider
    ctx.strokeStyle = '#E5E7EB';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(MARGIN + CONTENT_W / 2, y + 66);
    ctx.lineTo(MARGIN + CONTENT_W / 2, y + boxH - 24);
    ctx.stroke();

    // Right column: Visual ratio bars
    const barW = CONTENT_W / 2 - 52;
    const maxAmt = Math.max(input.toplamGelir, input.toplamGider, Math.abs(input.netKar), 1);
    const ratioBars = [
        { label: `Gelir (%100 baz)`, pctText: formatTL(input.toplamGelir), frac: input.toplamGelir / maxAmt, color: '#059669' },
        { label: `Gider Oranı (Gider ÷ Gelir)`, pctText: input.toplamGelir > 0 ? formatPct(giderOrani) : '—', frac: input.toplamGider / maxAmt, color: '#DC2626' },
        { label: `Kar Marjı (${netLabel} ÷ Gelir)`, pctText: input.toplamGelir > 0 ? formatPct(input.karMarji) : '—', frac: input.netKar > 0 ? input.netKar / maxAmt : 0, color: netColor },
    ];
    ratioBars.forEach((rb, i) => {
        const by = y + 80 + i * 64;
        ctx.textAlign = 'left';
        ctx.fillStyle = '#334155';
        ctx.font = '600 17px "Segoe UI", Arial, sans-serif';
        ctx.fillText(rb.label, rightColX, by);
        ctx.textAlign = 'right';
        ctx.fillStyle = rb.color;
        ctx.font = '800 17px "Segoe UI", Arial, sans-serif';
        ctx.fillText(rb.pctText, rightColX + barW, by);

        ctx.fillStyle = '#E2E8F0';
        roundRectPath(ctx, rightColX, by + 12, barW, 18, 9);
        ctx.fill();
        if (rb.frac > 0) {
            ctx.fillStyle = rb.color;
            roundRectPath(ctx, rightColX, by + 12, Math.max(12, barW * Math.min(1, rb.frac)), 18, 9);
            ctx.fill();
        }
    });

    ctx.textAlign = 'left';
    ctx.fillStyle = '#475569';
    ctx.font = '700 17px "Segoe UI", Arial, sans-serif';
    const ratioSummary = input.toplamGider > 0
        ? `Gelir / Gider Karşılama Katsayısı: ${gelirGiderKat.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}×`
        : 'Gelir / Gider Karşılama Katsayısı: Gider girilmedi';
    ctx.fillText(ratioSummary, rightColX, y + boxH - 28);

    flushCurrentPage();
    return wrapJpegsInPdf(jpegPages);
}

export function downloadKarPdfReport(filename: string, input: KarPdfReportInput): void {
    const safeName = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`;
    const pdfBytes = buildKarPdfBytes(input);
    const buffer = (pdfBytes.byteOffset === 0 && pdfBytes.byteLength === pdfBytes.buffer.byteLength
        ? pdfBytes.buffer
        : pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength)) as ArrayBuffer;
    const blob = new Blob([buffer], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = safeName;
    link.style.display = 'none';
    document.body.appendChild(link);
    try {
        link.click();
    } finally {
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
}
