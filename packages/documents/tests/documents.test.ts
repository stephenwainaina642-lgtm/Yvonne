import { describe, expect, it } from 'vitest';
import {
  computeChecksum,
  getExtractionStatus,
  parseBankStatementCsv,
  parseCsv,
  validateUpload,
} from '../src/index';

const buf = (s: string) => Buffer.from(s, 'utf8');

describe('upload validation', () => {
  it('accepts valid PDF, PNG, JPEG and CSV content with matching declared types', () => {
    const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
    expect(validateUpload({ fileName: 'invoice.pdf', mimeType: 'application/pdf', sizeBytes: pdf.length, buffer: pdf })).toEqual({
      ok: true,
      detectedMime: 'application/pdf',
    });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]);
    expect(validateUpload({ fileName: 'scan.png', mimeType: 'image/png', sizeBytes: png.length, buffer: png }).ok).toBe(true);
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('rest')]);
    expect(validateUpload({ fileName: 'scan.jpg', mimeType: 'image/jpeg', sizeBytes: jpg.length, buffer: jpg }).ok).toBe(true);
    const csv = buf('date,description,amount\n2026-01-01,Coffee,-250\n');
    expect(validateUpload({ fileName: 'statement.csv', mimeType: 'text/csv', sizeBytes: csv.length, buffer: csv })).toEqual({
      ok: true,
      detectedMime: 'text/csv',
    });
  });

  it('rejects executables, archives, HTML, SVG and mismatched types', () => {
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.from('binary')]);
    expect(validateUpload({ fileName: 'photo.pdf', mimeType: 'application/pdf', sizeBytes: exe.length, buffer: exe })).toMatchObject({ ok: false, code: 'MALWARE_SUSPECTED' });

    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('stuff')]);
    expect(validateUpload({ fileName: 'doc.pdf', mimeType: 'application/pdf', sizeBytes: zip.length, buffer: zip })).toMatchObject({ ok: false, code: 'MALWARE_SUSPECTED' });

    const html = buf('<!DOCTYPE html><html><script>alert(1)</script></html>');
    expect(validateUpload({ fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: html.length, buffer: html })).toMatchObject({ ok: false, code: 'MALWARE_SUSPECTED' });

    const svg = buf('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(validateUpload({ fileName: 'logo.png', mimeType: 'image/png', sizeBytes: svg.length, buffer: svg }).ok).toBe(false);

    const csv = buf('a,b\n1,2\n');
    expect(validateUpload({ fileName: 'statement.csv', mimeType: 'application/pdf', sizeBytes: csv.length, buffer: csv })).toMatchObject({ ok: false, code: 'TYPE_MISMATCH' });

    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('x')]);
    expect(validateUpload({ fileName: 'photo.pdf', mimeType: 'application/pdf', sizeBytes: png.length, buffer: png })).toMatchObject({ ok: false, code: 'TYPE_MISMATCH' });

    expect(validateUpload({ fileName: 'empty.pdf', mimeType: 'application/pdf', sizeBytes: 0, buffer: Buffer.alloc(0) })).toMatchObject({ ok: false, code: 'EMPTY_FILE' });

    const big = buf('x'.repeat(20));
    expect(validateUpload({ fileName: 'big.txt', mimeType: 'text/plain', sizeBytes: 11 * 1024 * 1024, buffer: big })).toMatchObject({ ok: false, code: 'FILE_TOO_LARGE' });

    expect(validateUpload({ fileName: 'script.bat', mimeType: 'text/plain', sizeBytes: 4, buffer: buf('echo') })).toMatchObject({ ok: false, code: 'MALWARE_SUSPECTED' });
  });

  it('computes a stable SHA-256 checksum', () => {
    expect(computeChecksum(buf('hello'))).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  });
});

describe('CSV parsing', () => {
  it('handles quoted fields, escaped quotes, CRLF and BOM', () => {
    const parsed = parseCsv('\uFEFFname,note\r\n"Acme, Ltd","He said ""hello"""\r\n\r\nPlain,row\n');
    expect(parsed.rows).toEqual([
      ['name', 'note'],
      ['Acme, Ltd', 'He said "hello"'],
      ['Plain', 'row'],
    ]);
    expect(parseCsv('a\n1\n2\n3', { maxRows: 2 }).truncated).toBe(true);
  });
});

describe('bank statement CSV parsing', () => {
  it('parses a signed amount column and generates deterministic external ids', () => {
    const csv = [
      'Date,Description,Reference,Amount',
      '2026-01-05,Customer payment INV-1001,TXN-1,15000.50',
      '05/01/2026,Office rent,"RENT-01","(12,000.00)"',
      '2026-01-07,"Bank charges, monthly",, -350.25',
    ].join('\n');
    const result = parseBankStatementCsv(csv);
    expect(result.errors).toEqual([]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toMatchObject({ description: 'Customer payment INV-1001', reference: 'TXN-1', amount: '15000.5000', externalId: 'ref:TXN-1' });
    expect(result.rows[0]?.date.toISOString().slice(0, 10)).toBe('2026-01-05');
    expect(result.rows[1]?.amount).toBe('-12000.0000');
    expect(result.rows[1]?.date.toISOString().slice(0, 10)).toBe('2026-01-05');
    expect(result.rows[2]?.amount).toBe('-350.2500');
    expect(result.rows[2]?.externalId.startsWith('hash:')).toBe(true);
    // Same content produces the same external id (dedupe on re-import).
    const again = parseBankStatementCsv(csv);
    expect(again.rows[2]?.externalId).toBe(result.rows[2]?.externalId);
  });

  it('parses separate debit and credit columns', () => {
    const csv = [
      'Date,Narration,Debit,Credit',
      '2026-02-01,Customer deposit,,25000',
      '2026-02-02,Supplier payment,9000.00,',
    ].join('\n');
    const result = parseBankStatementCsv(csv);
    expect(result.columns.debitCredit).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.rows.map((r) => r.amount)).toEqual(['25000.0000', '-9000.0000']);
  });

  it('reports unsupported headers and row-level errors without silently dropping them', () => {
    expect(parseBankStatementCsv('foo,bar\n1,2').errors[0]?.message).toContain('Unsupported CSV columns');
    const csv = [
      'date,description,amount',
      'not-a-date,Bad date,100',
      '2026-01-01,,50',
      '2026-01-02,Zero amount,0',
      '2026-01-03,Both columns,not-a-number',
      '2026-01-04,Good row,42.5',
    ].join('\n');
    const result = parseBankStatementCsv(csv);
    expect(result.rows).toHaveLength(1);
    expect(result.errors).toHaveLength(4);
    expect(result.errors.map((e) => e.row)).toEqual([2, 3, 4, 5]);
  });

  it('reports extraction provider status honestly', () => {
    expect(getExtractionStatus({}).configured).toBe(false);
    expect(getExtractionStatus({ DOCUMENT_EXTRACTION_PROVIDER: 'x', DOCUMENT_EXTRACTION_API_KEY: 'k' }).configured).toBe(true);
  });
});
