/**
 * Sıfır bağımlılıklı, Chrome 61+ uyumlu gerçek OOXML (.xlsx) Excel dosyası üretici.
 * - Harici kütüphane (SheetJS vb.) eklemeden Web OTA boyutunu küçük tutar (<4 KB).
 * - Tüm metin hücreleri t="inlineStr" olarak yazıldığı için Excel formül enjeksiyonu
 *   (CSV/DDE injection) riski yoktur.
 * - Sayısal hücreler t="n" olarak yazıldığı için Excel içinde toplama/filtreleme/sıralama çalışır.
 * - Türkçe karakterler (ÇĞİÖŞÜçğıöşü) UTF-8 ile eksiksiz korunur.
 */

export type XlsxCellValue = string | number | null | undefined;

const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function encodeUtf8(text: string): Uint8Array {
    return new TextEncoder().encode(text);
}

function escapeXml(value: string): string {
    let out = '';
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        // XML 1.0 için geçersiz kontrol karakterlerini temizle
        if (
            code === 0x09 ||
            code === 0x0a ||
            code === 0x0d ||
            (code >= 0x20 && code !== 0x7f)
        ) {
            const ch = value[i];
            if (ch === '&') out += '&amp;';
            else if (ch === '<') out += '&lt;';
            else if (ch === '>') out += '&gt;';
            else if (ch === '"') out += '&quot;';
            else if (ch === "'") out += '&apos;';
            else out += ch;
        }
    }
    return out;
}

function sanitizeSheetName(name: string): string {
    const cleaned = (name || 'Sayfa1')
        .replace(/[:\\/?*[\]]/g, ' ')
        .trim()
        .slice(0, 31);
    return cleaned || 'Sayfa1';
}

function colIndexToLetter(index: number): string {
    let n = index + 1;
    let out = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}

function writeU16(view: DataView, offset: number, val: number): void {
    view.setUint16(offset, val & 0xffff, true);
}

function writeU32(view: DataView, offset: number, val: number): void {
    view.setUint32(offset, val >>> 0, true);
}

interface ZipEntry {
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    offset: number;
}

function buildStoredZip(files: Array<{ name: string; content: string }>): Uint8Array {
    const entries: ZipEntry[] = [];
    const chunks: Uint8Array[] = [];
    let offset = 0;

    // DOS sabit tarih: 2026-01-01 00:00:00 (Excel deterministik çıktı)
    const dosTime = 0x0000;
    const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

    for (const file of files) {
        const nameBytes = encodeUtf8(file.name);
        const data = encodeUtf8(file.content);
        const crc = crc32(data);
        const header = new Uint8Array(30 + nameBytes.length);
        const hv = new DataView(header.buffer);

        writeU32(hv, 0, 0x04034b50); // Local file header signature
        writeU16(hv, 4, 20);         // Version needed to extract (2.0)
        writeU16(hv, 6, 0x0800);     // UTF-8 filename flag
        writeU16(hv, 8, 0);          // Compression method: STORE
        writeU16(hv, 10, dosTime);
        writeU16(hv, 12, dosDate);
        writeU32(hv, 14, crc);
        writeU32(hv, 18, data.length);
        writeU32(hv, 22, data.length);
        writeU16(hv, 26, nameBytes.length);
        writeU16(hv, 28, 0);
        header.set(nameBytes, 30);

        entries.push({ nameBytes, data, crc, offset });
        chunks.push(header, data);
        offset += header.length + data.length;
    }

    const centralStart = offset;
    let centralSize = 0;

    for (const entry of entries) {
        const cd = new Uint8Array(46 + entry.nameBytes.length);
        const cv = new DataView(cd.buffer);
        writeU32(cv, 0, 0x02014b50); // Central directory header signature
        writeU16(cv, 4, 20);         // Version made by
        writeU16(cv, 6, 20);         // Version needed
        writeU16(cv, 8, 0x0800);     // UTF-8 flag
        writeU16(cv, 10, 0);         // STORE
        writeU16(cv, 12, dosTime);
        writeU16(cv, 14, dosDate);
        writeU32(cv, 16, entry.crc);
        writeU32(cv, 20, entry.data.length);
        writeU32(cv, 24, entry.data.length);
        writeU16(cv, 28, entry.nameBytes.length);
        writeU16(cv, 30, 0);
        writeU16(cv, 32, 0);
        writeU16(cv, 34, 0);
        writeU16(cv, 36, 0);
        writeU32(cv, 38, 0);
        writeU32(cv, 42, entry.offset);
        cd.set(entry.nameBytes, 46);

        chunks.push(cd);
        centralSize += cd.length;
        offset += cd.length;
    }

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    writeU32(ev, 0, 0x06054b50); // End of central directory signature
    writeU16(ev, 4, 0);
    writeU16(ev, 6, 0);
    writeU16(ev, 8, entries.length);
    writeU16(ev, 10, entries.length);
    writeU32(ev, 12, centralSize);
    writeU32(ev, 16, centralStart);
    writeU16(ev, 20, 0);
    chunks.push(eocd);
    offset += eocd.length;

    const out = new Uint8Array(offset);
    let pos = 0;
    for (const chunk of chunks) {
        out.set(chunk, pos);
        pos += chunk.length;
    }
    return out;
}

function buildCellXml(colIdx: number, rowNumber: number, value: XlsxCellValue, styleIndex: number): string {
    const ref = `${colIndexToLetter(colIdx)}${rowNumber}`;
    if (value === null || value === undefined || value === '') {
        return `<c r="${ref}" s="${styleIndex}"/>`;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return `<c r="${ref}" s="${styleIndex}" t="n"><v>${value}</v></c>`;
    }
    const text = escapeXml(String(value));
    const preserve = /^\s|\s$/.test(String(value)) ? ' xml:space="preserve"' : '';
    return `<c r="${ref}" s="${styleIndex}" t="inlineStr"><is><t${preserve}>${text}</t></is></c>`;
}

export function buildXlsxBytes(
    sheetName: string,
    headers: string[],
    rows: XlsxCellValue[][],
    columnWidths?: number[]
): Uint8Array {
    const safeSheet = escapeXml(sanitizeSheetName(sheetName));
    const colCount = Math.max(1, headers.length);
    const lastColLetter = colIndexToLetter(colCount - 1);
    const lastRowNumber = Math.max(1, rows.length + 1);

    const colsXml = columnWidths && columnWidths.length > 0
        ? `<cols>${headers.map((_, i) => {
            const w = Math.max(8, Math.min(60, columnWidths[i] ?? 16));
            return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
        }).join('')}</cols>`
        : '';

    const headerCells = headers
        .map((h, cIdx) => buildCellXml(cIdx, 1, h, 1))
        .join('');

    const bodyRowsXml = rows.map((row, rIdx) => {
        const rowNum = rIdx + 2;
        const cells = headers.map((_, cIdx) => {
            const v = row[cIdx];
            const style = typeof v === 'number' && Number.isFinite(v) ? 2 : 0;
            return buildCellXml(cIdx, rowNum, v, style);
        }).join('');
        return `<row r="${rowNum}">${cells}</row>`;
    }).join('');

    const sheetXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        `<dimension ref="A1:${lastColLetter}${lastRowNumber}"/>` +
        '<sheetViews><sheetView workbookViewId="0">' +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '</sheetView></sheetViews>' +
        '<sheetFormatPr defaultRowHeight="20"/>' +
        colsXml +
        '<sheetData>' +
        `<row r="1" ht="24" customHeight="1">${headerCells}</row>` +
        bodyRowsXml +
        '</sheetData>' +
        `<autoFilter ref="A1:${lastColLetter}${lastRowNumber}"/>` +
        '</worksheet>';

    const stylesXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>' +
        '<fonts count="2">' +
        '<font><sz val="11"/><color rgb="FF111827"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="11"/><color rgb="FFF5D56E"/><name val="Calibri"/></font>' +
        '</fonts>' +
        '<fills count="3">' +
        '<fill><patternFill patternType="none"/></fill>' +
        '<fill><patternFill patternType="gray125"/></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FF141C32"/><bgColor indexed="64"/></patternFill></fill>' +
        '</fills>' +
        '<borders count="2">' +
        '<border><left/><right/><top/><bottom/><diagonal/></border>' +
        '<border>' +
        '<left style="thin"><color rgb="FFD4A731"/></left>' +
        '<right style="thin"><color rgb="FFD4A731"/></right>' +
        '<top style="thin"><color rgb="FFD4A731"/></top>' +
        '<bottom style="thin"><color rgb="FFD4A731"/></bottom>' +
        '<diagonal/>' +
        '</border>' +
        '</borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="3">' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="center"/></xf>' +
        '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right"/></xf>' +
        '</cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
        '</styleSheet>';

    const contentTypesXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>';

    const rootRelsXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>';

    const workbookXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets><sheet name="${safeSheet}" sheetId="1" r:id="rId1"/></sheets>` +
        '</workbook>';

    const workbookRelsXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>';

    return buildStoredZip([
        { name: '[Content_Types].xml', content: contentTypesXml },
        { name: '_rels/.rels', content: rootRelsXml },
        { name: 'xl/workbook.xml', content: workbookXml },
        { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
        { name: 'xl/styles.xml', content: stylesXml },
        { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
    ]);
}

export function downloadXlsxFile(
    filename: string,
    sheetName: string,
    headers: string[],
    rows: XlsxCellValue[][],
    columnWidths?: number[]
): void {
    const safeName = filename.toLowerCase().endsWith('.xlsx') ? filename : `${filename}.xlsx`;
    const bytes = buildXlsxBytes(sheetName, headers, rows, columnWidths);
    const buffer = (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) as ArrayBuffer;
    const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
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
