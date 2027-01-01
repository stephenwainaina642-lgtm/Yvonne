import { Prisma, SYSTEM_ACCOUNTS } from '@yvonne/database';
import { calculatePayrollRun, type PayslipInput } from '@yvonne/payroll-engine';
import { Errors, dec } from '@yvonne/shared';
import { recordAudit } from '../lib/audit';
import type { AppDeps, TenantContext } from '../types';
import { createJournalEntry, findSystemAccount } from './accounting';
import { nextDocumentNumber } from './numbering';
import { toJson } from './approval-service';

type Tx = Prisma.TransactionClient;

export interface CreatePayrollRunInput {
  periodStart: string;
  periodEnd: string;
  payDate: string;
  employeeIds?: string[];
  adjustments?: Array<{ employeeId: string; additions: string; deductions: string }>;
  notes?: string;
}

export async function createPayrollRunRecord(tx: Tx, tenant: TenantContext, input: CreatePayrollRunInput) {
  const where = {
    businessId: tenant.businessId,
    isActive: true,
    ...(input.employeeIds && input.employeeIds.length > 0 ? { id: { in: input.employeeIds } } : {}),
  };
  const employees = await tx.employee.findMany({ where, orderBy: { employeeNumber: 'asc' } });
  if (employees.length === 0) throw Errors.unprocessable('No active employees are available for this payroll run', 'NO_EMPLOYEES');
  if (input.employeeIds && input.employeeIds.length > 0) {
    const found = new Set(employees.map((e) => e.id));
    const missing = input.employeeIds.filter((id) => !found.has(id));
    if (missing.length > 0) throw Errors.unprocessable(`Some selected employees are not active in this business: ${missing.join(', ')}`, 'EMPLOYEE_NOT_FOUND');
  }
  const foreign = employees.find((e) => e.currency !== tenant.baseCurrency);
  if (foreign) {
    throw Errors.unprocessable(
      `Employee ${foreign.firstName} ${foreign.lastName} is paid in ${foreign.currency} but this business reports in ${tenant.baseCurrency}. Multi-currency payroll is not supported yet.`,
      'PAYROLL_CURRENCY_MISMATCH',
    );
  }
  const adjustmentMap = new Map((input.adjustments ?? []).map((a) => [a.employeeId, a]));
  const payslipInputs: PayslipInput[] = employees.map((e) => {
    const adj = adjustmentMap.get(e.id);
    return {
      employeeId: e.id,
      employeeName: `${e.firstName} ${e.lastName}`,
      baseSalary: e.baseSalary.toString(),
      additions: adj?.additions ?? '0',
      deductions: adj?.deductions ?? '0',
    };
  });
  const calculation = calculatePayrollRun(payslipInputs);
  const runNumber = await nextDocumentNumber(tx, tenant.businessId, 'payroll_run');
  const run = await tx.payrollRun.create({
    data: {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      runNumber,
      periodStart: new Date(`${input.periodStart}T00:00:00.000Z`),
      periodEnd: new Date(`${input.periodEnd}T00:00:00.000Z`),
      payDate: new Date(`${input.payDate}T00:00:00.000Z`),
      currency: tenant.baseCurrency,
      status: 'DRAFT',
      grossTotal: calculation.grossTotal.toFixed(4),
      deductionsTotal: calculation.deductionsTotal.toFixed(4),
      netTotal: calculation.netTotal.toFixed(4),
      notes: input.notes ?? null,
      createdById: tenant.userId ?? tenant.actorId,
      payslips: {
        create: calculation.payslips.map((p) => ({
          businessId: tenant.businessId,
          employeeId: p.employeeId,
          grossPay: p.grossPay.toFixed(4),
          totalDeductions: p.deductions.toFixed(4),
          netPay: p.netPay.toFixed(4),
          currency: tenant.baseCurrency,
          breakdown: toJson({
            employeeName: p.employeeName,
            baseSalary: p.baseSalary.toFixed(4),
            additions: p.additions.toFixed(4),
            deductions: p.deductions.toFixed(4),
          }),
        })),
      },
    },
    include: { payslips: true },
  });
  await recordAudit(tx, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: tenant.actorType,
    actorId: tenant.actorId,
    action: 'payroll.created',
    entityType: 'PayrollRun',
    entityId: run.id,
    after: { runNumber, status: 'DRAFT', grossTotal: run.grossTotal.toString(), netTotal: run.netTotal.toString(), employees: employees.length },
  });
  return run;
}

/**
 * Approve a payroll run (human approval already recorded) and post its journal:
 *   Dr Salaries & Wages        gross
 *   Cr Payroll Deductions Payable  deductions (if any)
 *   Cr Bank                     net
 */
export async function postApprovedPayrollRun(
  deps: Pick<AppDeps, 'prisma'>,
  tenant: TenantContext,
  payrollRunId: string,
  approvalRequestId?: string,
) {
  return deps.prisma.$transaction(async (tx) => {
    const run = await tx.payrollRun.findFirst({ where: { id: payrollRunId, businessId: tenant.businessId }, include: { payslips: true } });
    if (!run) throw Errors.notFound('Payroll run');
    if (run.status === 'POSTED') return run;
    if (run.payslips.length === 0) throw Errors.unprocessable('Payroll run has no payslips', 'EMPTY_PAYROLL_RUN');

    const salaryExpense = await findSystemAccount(tx, tenant.businessId, SYSTEM_ACCOUNTS.SALARIES_EXPENSE);
    const deductionsPayable = await findSystemAccount(tx, tenant.businessId, SYSTEM_ACCOUNTS.PAYROLL_PAYABLE);
    const bank = await findSystemAccount(tx, tenant.businessId, SYSTEM_ACCOUNTS.BANK);

    const gross = dec(run.grossTotal);
    const deductions = dec(run.deductionsTotal);
    const net = dec(run.netTotal);
    const lines = [
      { accountId: salaryExpense.id, description: `Payroll ${run.runNumber} - gross wages`, debit: gross.toFixed(4), credit: '0' },
      ...(deductions.gt(0)
        ? [{ accountId: deductionsPayable.id, description: `Payroll ${run.runNumber} - statutory/employee deductions`, debit: '0', credit: deductions.toFixed(4) }]
        : []),
      { accountId: bank.id, description: `Payroll ${run.runNumber} - net pay`, debit: '0', credit: net.toFixed(4) },
    ];

    const journal = await createJournalEntry(tx, {
      tenant,
      date: run.payDate.toISOString().slice(0, 10),
      description: `Payroll ${run.runNumber} for ${run.periodStart.toISOString().slice(0, 10)} to ${run.periodEnd.toISOString().slice(0, 10)}`.slice(0, 500),
      reference: run.runNumber,
      currency: run.currency,
      exchangeRate: '1',
      lines,
      source: 'PAYROLL',
      sourceType: 'PayrollRun',
      sourceId: run.id,
      posted: true,
      idempotencyKey: `payroll:${run.id}`,
      actorId: tenant.actorId,
    });
    const now = new Date();
    const updated = await tx.payrollRun.update({
      where: { id: run.id },
      data: {
        status: 'POSTED',
        approvedById: tenant.actorId,
        approvedAt: now,
        postedAt: now,
        journalEntryId: journal.id,
      },
      include: { payslips: true },
    });
    await recordAudit(tx, {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      actorType: tenant.actorType,
      actorId: tenant.actorId,
      action: 'payroll.posted',
      entityType: 'PayrollRun',
      entityId: run.id,
      before: { status: run.status },
      after: { status: 'POSTED', journalEntryId: journal.id, approvalRequestId: approvalRequestId ?? null },
      metadata: { journalEntryId: journal.id },
    });
    return updated;
  });
}
