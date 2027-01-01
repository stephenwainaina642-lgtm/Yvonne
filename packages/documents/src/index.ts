import { createHash } from 'node:crypto';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

export type DetectedMime =
  | 'application/pdf'
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'text/csv'
  | 'text/plain';

const EXTENSION_MIME: Record<string, DetectedMime> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
};

const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.bat', '.cmd', '.com', '.msi', '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse',
  '.scr', '.pif', '.jar', '.sh', '.php', '.py', '.rb', '.pl', '.html', '.htm', '.svg', '.docm',
  '.xlsm', '.zip', '.rar', '.7z', '.iso', '.lnk', '.reg',
]);

const HIGH_RISK_MIME = new Set([
  'application/x-msdownload',
  'application/x-dosexec',
  'application/x-sh',
  'application/x-httpd-php',
  'text/html',
  'image/svg+xml',
  'application/javascript',
  'text/javascript',
  'application/zip',
  'application/x-zip-compressed',
]);

export interface UploadValidationInput {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  buffer: Buffer;
}

export type UploadValidationResult =
  | { ok: true; detectedMime: DetectedMime }
  | { ok: false; code: 'FILE_TOO_LARGE' | 'UNSUPPORTED_TYPE' | 'TYPE_MISMATCH' | 'MALWARE_SUSPECTED' | 'EMPTY_FILE'; reason: string };

function startsWith(buffer: Buffer, signature: number[]): boolean {
  if (buffer.length < signature.length) return false;
  return signature.every((byte, i) => buffer[i] === byte);
}

function looksLikeText(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  for (const byte of sample) {
    if (byte === 0) return false;
  }
  return true;
}

function detectBinaryType(buffer: Buffer): DetectedMime | 'executable' | 'archive' | 'binary' {
  if (startsWith(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'; // %PDF-
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (startsWith(buffer, [0x4d, 0x5a])) return 'executable'; // MZ
  if (startsWith(buffer, [0x7f, 0x45, 0x4c, 0x46])) return 'executable'; // ELF
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) return 'archive'; // ZIP
  if (startsWith(buffer, [0xca, 0xfe, 0xba, 0xbe])) return 'executable'; // Mach-O fat / Java class
  if (startsWith(buffer, [0xcf, 0xfa, 0xed, 0xfe])) return 'executable'; // Mach-O 64
  return 'binary';
}

/**
 * First-line upload validation: size, allowed type, magic-byte verification
 * and rejection of executable/HTML/SVG content. This is a preventive signature
 * check, NOT a replacement for an anti-malware scanning engine.
 */
export function validateUpload(input: UploadValidationInput): UploadValidationResult {
  if (input.sizeBytes <= 0 || input.buffer.length === 0) {
    return { ok: false, code: 'EMPTY_FILE', reason: 'The uploaded file is empty' };
  }
  if (input.sizeBytes > MAX_UPLOAD_BYTES || input.buffer.length > MAX_UPLOAD_BYTES) {
    return { ok: false, code: 'FILE_TOO_LARGE', reason: 'Files larger than 10 MB are not accepted' };
  }

  const lowerName = input.fileName.toLowerCase();
  const dot = lowerName.lastIndexOf('.');
  const extension = dot >= 0 ? lowerName.slice(dot) : '';
  if (BLOCKED_EXTENSIONS.has(extension)) {
    return { ok: false, code: 'MALWARE_SUSPECTED', reason: `File type "${extension}" is not allowed` };
  }
  const declared = input.mimeType.split(';')[0]!.trim().toLowerCase();
  if (HIGH_RISK_MIME.has(declared)) {
    return { ok: false, code: 'MALWARE_SUSPECTED', reason: `Content type "${declared}" is not allowed` };
  }

  const expectedFromExt = EXTENSION_MIME[extension];
  const sniffed = detectBinaryType(input.buffer);

  if (sniffed === 'executable' || sniffed === 'archive') {
    return {
      ok: false,
      code: 'MALWARE_SUSPECTED',
      reason: 'File content matches an executable or archive signature',
    };
  }

  if (sniffed === 'binary') {
    if (!looksLikeText(input.buffer)) {
      return { ok: false, code: 'UNSUPPORTED_TYPE', reason: 'Binary files of this type are not accepted' };
    }
  }

  // Determine the real type of text files: CSV vs plain text.
  let detected: DetectedMime | null = sniffed === 'binary' ? null : sniffed;
  if (!detected) {
    const textHead = input.buffer.subarray(0, 2048).toString('utf8').trimStart().toLowerCase();
    if (
      textHead.startsWith('<!doctype html') ||
      textHead.startsWith('<html') ||
      textHead.startsWith('<script') ||
      textHead.startsWith('<?php') ||
      textHead.startsWith('<svg')
    ) {
      return { ok: false, code: 'MALWARE_SUSPECTED', reason: 'HTML, script and SVG content is not allowed' };
    }
    if (extension === '.csv' || declared === 'text/csv') detected = 'text/csv';
    else detected = 'text/plain';
  }

  const allowed: DetectedMime[] = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/csv', 'text/plain'];
  if (!allowed.includes(detected)) {
    return { ok: false, code: 'UNSUPPORTED_TYPE', reason: `Unsupported content type "${detected}"` };
  }

  // Declared MIME type must be compatible with the detected content.
  const declaredCompatible =
    declared === detected ||
    (detected === 'text/csv' && (declared === 'application/vnd.ms-excel' || declared === 'text/plain')) ||
    (detected === 'text/plain' && declared === 'text/csv' && extension !== '.csv');
  if (!declaredCompatible) {
    return {
      ok: false,
      code: 'TYPE_MISMATCH',
      reason: `Declared type "${declared}" does not match detected content "${detected}"`,
    };
  }
  if (expectedFromExt && expectedFromExt !== detected) {
    return {
      ok: false,
      code: 'TYPE_MISMATCH',
      reason: `File extension indicates "${expectedFromExt}" but content is "${detected}"`,
    };
  }

  return { ok: true, detectedMime: detected };
}

export function computeChecksum(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

// ───────────────────────────── CSV parsing ──────────────────────────────────

export interface CsvParseResult {
  rows: string[][];
  truncated: boolean;
}

/** RFC-4180-style CSV parser supporting quoted fields, escaped quotes and CRLF. */
export function parseCsv(text: string, options: { maxRows?: number } = {}): CsvParseResult {
  const maxRows = options.maxRows ?? 20_000;
  const input = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  let truncated = false;

  const pushRow = () => {
    row.push(field);
    field = '';
    if (row.length === 1 && row[0]!.trim() === '') {
      row = [];
      return;
    }
    if (rows.length < maxRows) rows.push(row);
    else truncated = true;
    row = [];
  };

  while (i < input.length) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }
    if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      pushRow();
      i += 1;
      continue;
    }
    if (ch === '\n') {
      pushRow();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field.length > 0 || row.length > 0) pushRow();
  return { rows, truncated };
}

// ──────────────────────── Bank statement CSV parsing ─────────────────────────

export interface ParsedBankTransaction {
  date: Date;
  description: string;
  reference: string | null;
  amount: string; // signed, 4 dp
  externalId: string;
}

export interface BankStatementParseError {
  row: number;
  message: string;
}

export interface BankStatementParseResult {
  rows: ParsedBankTransaction[];
  errors: BankStatementParseError[];
  columns: { date: boolean; description: boolean; amount: boolean; debitCredit: boolean };
}

const HEADER_ALIASES = {
  date: ['transaction date', 'date', 'posted date', 'value date', 'booking date', 'txn date'],
  description: ['description', 'details', 'narration', 'particulars', 'memo', 'transaction details', 'transaction description'],
  amount: ['amount', 'transaction amount', 'value'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'money out', 'dr', 'debit amount'],
  credit: ['credit', 'deposit', 'deposits', 'money in', 'cr', 'credit amount'],
  reference: ['reference', 'ref', 'transaction id', 'transaction reference', 'cheque no', 'cheque number', 'receipt no'],
};

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseStatementDate(raw: string): Date | null {
  const value = raw.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else {
    match = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(value);
    if (!match) return null;
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (m > 12 && d <= 12) {
      // Likely MM/DD/YYYY when the second number cannot be a month.
      [d, m] = [m, d];
    }
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date;
}

/** Parse a number formatted with optional currency symbols, thousands separators or parentheses. */
function parseStatementAmount(raw: string, options: { allowSign?: boolean } = {}): number | null {
  let value = raw.trim();
  if (value === '') return null;
  let negative = false;
  if (value.startsWith('(') && value.endsWith(')')) {
    negative = true;
    value = value.slice(1, -1);
  }
  value = value.replace(/[^\d.,+-]/g, '');
  // Handle both 1,234.56 and 1.234,56 styles.
  if (value.includes(',') && value.includes('.')) {
    if (value.lastIndexOf(',') > value.lastIndexOf('.')) {
      value = value.replace(/\./g, '').replace(',', '.');
    } else {
      value = value.replace(/,/g, '');
    }
  } else if (value.includes(',')) {
    const parts = value.split(',');
    if (parts.length === 2 && parts[1]!.length === 2) value = parts.join('.');
    else value = value.replace(/,/g, '');
  }
  if (value.startsWith('-')) {
    negative = true;
    value = value.slice(1);
  } else if (value.startsWith('+')) {
    value = value.slice(1);
  }
  if (!/^\d+(\.\d{1,4})?$/.test(value)) return null;
  if (negative && options.allowSign === false) return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return options.allowSign === false ? num : negative ? -num : num;
}

function makeExternalId(date: Date, description: string, reference: string | null, amount: string): string {
  if (reference) return `ref:${reference}`;
  const hash = createHash('sha256')
    .update(`${date.toISOString().slice(0, 10)}|${description}|${amount}`)
    .digest('hex')
    .slice(0, 32);
  return `hash:${hash}`;
}

/**
 * Parse a bank statement CSV into normalized transactions.
 * Supports a single signed `Amount` column or separate `Debit` and `Credit` columns.
 */
export function parseBankStatementCsv(text: string, options: { maxRows?: number } = {}): BankStatementParseResult {
  const { rows } = parseCsv(text, { maxRows: options.maxRows ?? 10_000 });
  if (rows.length === 0) {
    return { rows: [], errors: [{ row: 0, message: 'The CSV file is empty' }], columns: { date: false, description: false, amount: false, debitCredit: false } };
  }

  const header = rows[0]!.map(normalizeHeader);
  const findCol = (aliases: string[]) => {
    for (const alias of aliases) {
      const idx = header.indexOf(alias);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const dateCol = findCol(HEADER_ALIASES.date);
  const descCol = findCol(HEADER_ALIASES.description);
  const amountCol = findCol(HEADER_ALIASES.amount);
  const debitCol = findCol(HEADER_ALIASES.debit);
  const creditCol = findCol(HEADER_ALIASES.credit);
  const refCol = findCol(HEADER_ALIASES.reference);

  const columns = {
    date: dateCol >= 0,
    description: descCol >= 0,
    amount: amountCol >= 0,
    debitCredit: debitCol >= 0 && creditCol >= 0,
  };

  if (dateCol < 0 || descCol < 0 || (amountCol < 0 && !columns.debitCredit)) {
    return {
      rows: [],
      errors: [
        {
          row: 1,
          message:
            'Unsupported CSV columns. Include a date column, a description column, and either an amount column or debit and credit columns.',
        },
      ],
      columns,
    };
  }

  const parsed: ParsedBankTransaction[] = [];
  const errors: BankStatementParseError[] = [];

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i]!;
    const rowNumber = i + 1;
    const rawDate = (row[dateCol] ?? '').trim();
    const description = (row[descCol] ?? '').trim();
    if (!rawDate && !description) continue;

    const date = parseStatementDate(rawDate);
    if (!date) {
      errors.push({ row: rowNumber, message: `Invalid or missing date "${rawDate}"` });
      continue;
    }
    if (!description) {
      errors.push({ row: rowNumber, message: 'Missing transaction description' });
      continue;
    }

    let signedAmount: number | null = null;
    if (amountCol >= 0 && (row[amountCol] ?? '').trim() !== '') {
      signedAmount = parseStatementAmount(row[amountCol] ?? '', { allowSign: true });
    } else if (columns.debitCredit) {
      const debitRaw = (row[debitCol] ?? '').trim();
      const creditRaw = (row[creditCol] ?? '').trim();
      if (debitRaw !== '' && creditRaw !== '') {
        errors.push({ row: rowNumber, message: 'Row has both a debit and a credit value' });
        continue;
      }
      if (debitRaw !== '') {
        const val = parseStatementAmount(debitRaw, { allowSign: false });
        signedAmount = val === null ? null : -val;
      } else if (creditRaw !== '') {
        signedAmount = parseStatementAmount(creditRaw, { allowSign: false });
      }
    }

    if (signedAmount === null) {
      errors.push({ row: rowNumber, message: 'Missing or invalid amount' });
      continue;
    }
    if (signedAmount === 0) {
      errors.push({ row: rowNumber, message: 'Zero-amount transactions are skipped' });
      continue;
    }

    const amount = signedAmount.toFixed(4);
    const reference = refCol >= 0 ? (row[refCol] ?? '').trim() || null : null;
    parsed.push({
      date,
      description,
      reference,
      amount,
      externalId: makeExternalId(date, description, reference, amount),
    });
  }

  return { rows: parsed, errors, columns };
}

// ───────────────────────── Document extraction hooks ─────────────────────────

export interface DocumentExtractionStatus {
  configured: boolean;
  provider: string | null;
  reason: string;
}

/**
 * OCR / invoice extraction requires an external document-intelligence provider.
 * Text-based CSV bank statements are parsed deterministically in this package;
 * PDFs and images need a configured extraction provider and human review.
 */
export function getExtractionStatus(env: Record<string, string | undefined> = process.env): DocumentExtractionStatus {
  if (env.DOCUMENT_EXTRACTION_PROVIDER && env.DOCUMENT_EXTRACTION_API_KEY) {
    return {
      configured: true,
      provider: env.DOCUMENT_EXTRACTION_PROVIDER,
      reason: 'Extraction provider configured — extracted fields still require validation before posting.',
    };
  }
  return {
    configured: false,
    provider: null,
    reason:
      'No OCR / document extraction provider is configured. Uploaded PDFs and images are stored securely for human review; automatic field extraction is disabled.',
  };
}
