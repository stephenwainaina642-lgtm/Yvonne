import { Decimal, dec, roundLedger, type DecimalInput } from '@yvonne/shared';

export interface AgingItem {
  id: string;
  reference: string;
  partyId?: string | null;
  partyName: string;
  /** Due date of the invoice or bill. */
  dueDate: Date | string;
  /** Total amount in base currency. */
  total: DecimalInput;
  /** Amount already paid in base currency. */
  paid: DecimalInput;
}

export interface AgingRow {
  id: string;
  reference: string;
  partyId: string | null;
  partyName: string;
  dueDate: Date;
  total: Decimal;
  paid: Decimal;
  outstanding: Decimal;
  daysOverdue: number;
  bucket: string;
}

export interface AgingBucket {
  label: string;
  minDays: number;
  maxDays: number | null;
  total: Decimal;
}

export interface AgingReport {
  asOf: Date;
  buckets: AgingBucket[];
  rows: AgingRow[];
  totalOutstanding: Decimal;
}

const DAY_MS = 86_400_000;

function startOfDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function toDate(value: Date | string): Date {
  const d = value instanceof Date ? value : new Date(value);
  return startOfDay(d);
}

/**
 * Aging analysis for receivables or payables (base currency).
 * Default buckets: Current, 1–30, 31–60, 61–90, 90+ days overdue.
 */
export function computeAging(
  items: AgingItem[],
  asOf: Date | string = new Date(),
  options: { boundaries?: number[] } = {},
): AgingReport {
  const asOfDate = startOfDay(toDate(asOf));
  const boundaries = options.boundaries ?? [30, 60, 90];
  const sorted = [...boundaries].sort((a, b) => a - b);

  const bucketDefs: Array<{ label: string; minDays: number; maxDays: number | null }> = [
    { label: 'Current', minDays: -Infinity, maxDays: 0 },
  ];
  let prev = 1;
  for (const b of sorted) {
    bucketDefs.push({ label: `${prev}-${b} days`, minDays: prev, maxDays: b });
    prev = b + 1;
  }
  bucketDefs.push({ label: `${prev}+ days`, minDays: prev, maxDays: null });

  const rows: AgingRow[] = [];
  const bucketTotals = new Map<string, Decimal>();
  for (const def of bucketDefs) bucketTotals.set(def.label, new Decimal(0));

  for (const item of items) {
    const total = roundLedger(dec(item.total));
    const paid = roundLedger(dec(item.paid));
    const outstanding = roundLedger(total.minus(paid));
    if (outstanding.lte(0)) continue;

    const due = toDate(item.dueDate);
    const daysOverdue = Math.floor((asOfDate.getTime() - due.getTime()) / DAY_MS);
    const bucket =
      bucketDefs.find((b) => daysOverdue >= b.minDays && (b.maxDays === null || daysOverdue <= b.maxDays)) ??
      bucketDefs[bucketDefs.length - 1]!;

    rows.push({
      id: item.id,
      reference: item.reference,
      partyId: item.partyId ?? null,
      partyName: item.partyName,
      dueDate: due,
      total,
      paid,
      outstanding,
      daysOverdue,
      bucket: bucket.label,
    });
    bucketTotals.set(bucket.label, bucketTotals.get(bucket.label)!.plus(outstanding));
  }

  rows.sort((a, b) => b.daysOverdue - a.daysOverdue || b.outstanding.cmp(a.outstanding));

  const buckets: AgingBucket[] = bucketDefs.map((def) => ({
    label: def.label,
    minDays: def.minDays === -Infinity ? 0 : def.minDays,
    maxDays: def.maxDays,
    total: roundLedger(bucketTotals.get(def.label) ?? 0),
  }));

  const totalOutstanding = rows.reduce((acc, r) => acc.plus(r.outstanding), new Decimal(0));

  return { asOf: asOfDate, buckets, rows, totalOutstanding: roundLedger(totalOutstanding) };
}
