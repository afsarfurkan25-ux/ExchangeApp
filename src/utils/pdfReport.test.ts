import { describe, expect, it } from 'vitest';
import { wrapJpegsInPdf } from './pdfReport';

describe('pdfReport (sıfır bağımlılıklı A4 PDF 1.4 üretici)', () => {
    it('tek ve çok sayfalı JPEG verilerini geçerli PDF 1.4 yapısı ve xref ofsetleriyle paketler', () => {
        const fakeJpeg1 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
        const fakeJpeg2 = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x08, 0xff, 0xd9]);
        const pdf = wrapJpegsInPdf([
            { jpegBytes: fakeJpeg1, widthPx: 1240, heightPx: 1754 },
            { jpegBytes: fakeJpeg2, widthPx: 1240, heightPx: 1754 },
        ]);

        const text = new TextDecoder('latin1').decode(pdf);
        expect(text.startsWith('%PDF-1.4\n')).toBe(true);
        expect(text).toContain('/Type /Catalog /Pages 2 0 R');
        expect(text).toContain('/Count 2');
        expect(text).toContain('/Subtype /Image /Width 1240 /Height 1754');
        expect(text).toContain('/Filter /DCTDecode');
        expect(text).toContain('xref\n0 9\n');
        expect(text).toContain('trailer\n<< /Size 9 /Root 1 0 R >>');
        expect(text.trimEnd().endsWith('%%EOF')).toBe(true);

        // xref start offset must actually point to "xref\n"
        const match = /startxref\n(\d+)\n%%EOF/.exec(text);
        expect(match).not.toBeNull();
        const xrefPos = Number(match![1]);
        expect(text.slice(xrefPos, xrefPos + 5)).toBe('xref\n');
    });

    it('boş sayfa listesini reddeder', () => {
        expect(() => wrapJpegsInPdf([])).toThrow();
    });
});
