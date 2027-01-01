import { Prisma, SYSTEM_ACCOUNTS } from '@yvonne/database';
import { computeDraftReturn, getJurisdictionProfile, type ReturnComputation } from '@yvonne/tax-engine';
import { Errors, dec, roundLedger } from '@yvonne/shared';
import { parseDateOnly } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import type { AppDeps, TenantContext } from '../types';
import { toJson } from './approval-service';

type Tx = Prisma.TransactionClient;
type Db = Prisma.TransactionClient | AppDeps['prisma'];

export interface TaxReturnAmounts {
  supported: boolean;
  taxType: string;
  outputVat?: string;
  inputVat?: string;
  netPayable?: string;
  creditCarryForward?: string;
  reason?: string;
  note: string;
}

/**
 * Compute VAT output/input totals from posted ledger lines in the period:
 *   output VAT = credits minus debits on the VAT payable (2100) system account
 *   input VAT  = debits minus credits on the input VAT (1200) system account
 * Only base-currency amounts from POSTED/REVERSED journals are included.
 */
export async function computeVatTotalsFromLedger(
  db: Db,
  businessId: string,
  periodStart: Date,
  periodEnd: Date,
): Promise<{ outputVat: Prisma.Decimal; inputVat: Prisma.Decimal }> {
  const accounts = await db.account.findMany({
    where: { businessId, code: { in: [SYSTEM_ACCOUNTS.VAT_PAYABLE, SYSTEM_ACCOUNTS.INPUT_VAT] } },
    select: { id: true, code: true },
  });
  const vatAccount = accounts.find((a) => a.code === SYSTEM_ACCOUNTS.VAT_PAYABLE);
  const inputAccount = accounts.find((a) => a.code === SYSTEM_ACCOUNTS.INPUT_VAT);
  const ids = [vatAccount?.id, inputAccount?.id].filter((v): v is string => Boolean(v));
  if (ids.length === 0) return { outputVat: new Prisma.Decimal(0), inputVat: new Prisma.Decimal(0) };
  const lines = await db.journalLine.findMany({
    where: {
      businessId,
      accountId: { in: ids },
      journalEntry: {
        businessId,
        status: { in: ['POSTED', 'REVERSED'] },
        date: { gte: periodStart, lte: periodEnd },
      },
    },
    select: { accountId: true, baseDebit: true, baseCredit: true },
  });
  let outputVat = new Prisma.Decimal(0);
  let inputVat = new Prisma.Decimal(0);
  for (const line of lines) {
    if (vatAccount && line.accountId === vatAccount.id) {
      outputVat = outputVat.plus(dec(line.baseCredit)).minus(dec(line.baseDebit));
    } else if (inputAccount && line.accountId === inputAccount.id) {
      inputVat = inputVat.plus(dec(line.baseDebit)).minus(dec(line.baseCredit));
    }
  }
  return { outputVat: roundLedger(outputVat), inputVat: roundLedger(inputVat) };
}

export function amountsForComputation(computation: ReturnComputation): TaxReturnAmounts {
  if (computation.supported) {
    return {
      supported: true,
      taxType: computation.taxType,
      outputVat: computation.summary.outputVat.toFixed(4),
      inputVat: computation.summary.inputVat.toFixed(4),
      netPayable: computation.summary.netPayable.toFixed(4),
      creditCarryForward: computation.summary.creditCarryForward.toFixed(4),
      note: 'Draft VAT computation from posted ledger entries only. Review against your returns before filing. Yvonne does not file returns.',
    };
  }
  return {
    supported: false,
    taxType: computation.taxType,
    reason: computation.reason,
    note: 'No automated computation is available for this tax type. No figures have been estimated.',
  };
}

export interface CreateTaxReturnInput {
  jurisdictionCode: string;
  taxType: string;
  periodStart: string;
  periodEnd: string;
  dueDate?: string;
  notes?: string;
}

export async function createTaxReturnRecord(tx: Tx, tenant: TenantContext, input: CreateTaxReturnInput) {
  const profile = getJurisdictionProfile(input.jurisdictionCode);
  if (!profile) {
    throw Errors.unprocessable(
      `Jurisdiction ${input.jurisdictionCode} is not configured. Configured jurisdictions: ${Object.keys((await import('@yvonne/tax-engine')).JURISDICTIONS).join(', ')}.`,
      'JURISDICTION_NOT_CONFIGURED',
    );
  }
  const start = parseDateOnly(input.periodStart);
  const end = parseDateOnly(input.periodEnd);
  const computed = await computeVatTotalsFromLedger(tx, tenant.businessId, start, end);
  const computation = computeDraftReturn({
    taxType: input.taxType,
    outputVat: computed.outputVat.toFixed(4),
    inputVat: computed.inputVat.toFixed(4),
  });
  const amounts = amountsForComputation(computation);
  const taxReturn = await tx.taxReturn.create({
    data: {
      businessId: tenant.businessId,
      jurisdictionCode: input.jurisdictionCode,
      taxType: input.taxType,
      periodStart: start,
      periodEnd: end,
      dueDate: input.dueDate ? parseDateOnly(input.dueDate) : null,
      status: 'DRAFT',
      amounts: toJson({ ...amounts, jurisdictionValidated: profile.validated }),
      notes: input.notes ?? null,
    },
  });
  await recordAudit(tx, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: tenant.actorType,
    actorId: tenant.actorId,
    action: 'tax.return_drafted',
    entityType: 'TaxReturn',
    entityId: taxReturn.id,
    after: { jurisdictionCode: input.jurisdictionCode, taxType: input.taxType, status: 'DRAFT', amounts },
  });
  return taxReturn;
}
