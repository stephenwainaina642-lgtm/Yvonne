import type { Prisma } from '@yvonne/database';

type Tx = Prisma.TransactionClient;

export const DOCUMENT_PREFIXES: Record<string, string> = {
  journal: 'JE',
  invoice: 'INV',
  credit_note: 'CN',
  customer_payment: 'PAY',
  bill: 'BILL',
  debit_note: 'DN',
  supplier_payment: 'SPAY',
  expense: 'EXP',
  payroll_run: 'PR',
  employee: 'EMP',
};

/**
 * Atomically increment a per-business document sequence and return the formatted number,
 * e.g. `INV-00042`. Must run inside a transaction so rolled-back documents do not consume numbers.
 */
export async function nextDocumentNumber(
  tx: Tx,
  businessId: string,
  key: string,
  prefix?: string,
): Promise<string> {
  const resolvedPrefix = prefix ?? DOCUMENT_PREFIXES[key] ?? key.slice(0, 4).toUpperCase();
  const width = key === 'employee' ? 4 : 5;
  const updated = await tx.numberSequence.updateMany({
    where: { businessId, key },
    data: { nextValue: { increment: 1 } },
  });
  let value: number;
  if (updated.count === 0) {
    const created = await tx.numberSequence.create({ data: { businessId, key, nextValue: 2 } });
    value = created.nextValue - 1;
  } else {
    const seq = await tx.numberSequence.findUniqueOrThrow({ where: { businessId_key: { businessId, key } } });
    value = seq.nextValue - 1;
  }
  return `${resolvedPrefix}-${String(value).padStart(width, '0')}`;
}
