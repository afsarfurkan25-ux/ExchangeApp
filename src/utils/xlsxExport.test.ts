import { describe, expect, it } from 'vitest';
import { buildXlsxBytes } from './xlsxExport';

function parseStoredZipEntries(bytes: Uint8Array): Map<string, string> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const decoder = new TextDecoder('utf-8');
    const files = new Map<string, string>();
    let offset = 0;
    while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
        const method = view.getUint16(offset + 8, true);
        const compSize = view.getUint32(offset + 18, true);
        const nameLen = view.getUint16(offset + 26, true);
        const extraLen = view.getUint16(offset + 28, true);
        expect(method).toBe(0);
        const nameStart = offset + 30;
        const dataStart = nameStart + nameLen + extraLen;
        const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
        const content = decoder.decode(bytes.subarray(dataStart, dataStart + compSize));
        files.set(name, content);
        offset = dataStart + compSize;
    }

    // Central directory and EOCD verification
    let cdCount = 0;
    while (offset + 46 <= bytes.length && view.getUint32(offset, true) === 0x02014b50) {
        const nameLen = view.getUint16(offset + 28, true);
        const extraLen = view.getUint16(offset + 30, true);
        const commentLen = view.getUint16(offset + 32, true);
        cdCount += 1;
        offset += 46 + nameLen + extraLen + commentLen;
    }
    expect(cdCount).toBe(files.size);
    expect(view.getUint32(offset, true)).toBe(0x06054b50);
    expect(view.getUint16(offset + 10, true)).toBe(files.size);
    return files;
}

describe('xlsxExport (sıfır bağımlılıklı OOXML .xlsx üretici)', () => {
    it('geçerli ZIP/OOXML yapısı, Türkçe karakterler, sayısal hücreler ve XML kaçışları üretir', () => {
        const bytes = buildXlsxBytes(
            'Geçmiş / Listeleme: 2026',
            ['Tarih', 'Ürün Adı', 'Alış', 'Fark'],
            [
                ['28.12.2026', 'Çeyrek Altın & "Yeni" <Ş>', 9700.5, -25.25],
                ['27.12.2026', '=CMD|\' /C calc\'!A0', 5450, 0],
            ],
            [12, 24, 13, 13]
        );

        const entries = parseStoredZipEntries(bytes);
        expect(entries.has('[Content_Types].xml')).toBe(true);
        expect(entries.has('_rels/.rels')).toBe(true);
        expect(entries.has('xl/workbook.xml')).toBe(true);
        expect(entries.has('xl/_rels/workbook.xml.rels')).toBe(true);
        expect(entries.has('xl/styles.xml')).toBe(true);
        expect(entries.has('xl/worksheets/sheet1.xml')).toBe(true);

        const workbook = entries.get('xl/workbook.xml')!;
        expect(workbook).toContain('Geçmiş   Listeleme  2026');

        const sheet = entries.get('xl/worksheets/sheet1.xml')!;
        expect(sheet).toContain('Çeyrek Altın &amp; &quot;Yeni&quot; &lt;Ş&gt;');
        expect(sheet).toContain('<c r="C2" s="2" t="n"><v>9700.5</v></c>');
        expect(sheet).toContain('<c r="D2" s="2" t="n"><v>-25.25</v></c>');
        // Formül enjeksiyonu riski olan metin yalnızca inlineStr olarak yazılır, <f> etiketi asla oluşmaz
        expect(sheet).toContain('t="inlineStr"><is><t>=CMD|&apos; /C calc&apos;!A0</t></is>');
        expect(sheet).not.toContain('<f>');
        expect(sheet).toContain('<autoFilter ref="A1:D3"/>');
    });
});
