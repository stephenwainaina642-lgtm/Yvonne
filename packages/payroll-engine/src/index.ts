import { Decimal, dec, roundLedger, type DecimalInput } from '@yvonne/shared';

export interface PayslipInput {
  employeeId: string;
  employeeName: string;
  baseSalary: DecimalInput;
  additions?: DecimalInput;
  deductions?: DecimalInput;
}

export interface PayslipCalculation {
  employeeId: string;
  employeeName: string;
  baseSalary: Decimal;
  additions: Decimal;
  grossPay: Decimal;
  deductions: Decimal;
  netPay: Decimal;
}

export interface PayrollRunCalculation {
  payslips: PayslipCalculation[];
  grossTotal: Decimal;
  deductionsTotal: Decimal;
  netTotal: Decimal;
}

/**
 * A pluggable statutory deduction rule. Statutory tables (e.g. PAYE bands or
 * social-security contributions) must be supplied by a validated jurisdiction
 * module or by explicit business configuration — Yvonne never invents them.
 */
export interface DeductionRule {
  code: string;
  name: string;
  calculate(params: { grossPay: Decimal; employeeId: string }): Decimal;
}

export function calculatePayslip(input: PayslipInput): PayslipCalculation {
  const baseSalary = roundLedger(input.baseSalary);
  const additions = roundLedger(input.additions ?? 0);
  const deductions = roundLedger(input.deductions ?? 0);
  if (baseSalary.lt(0) || additions.lt(0) || deductions.lt(0)) {
    throw new Error('Payslip amounts cannot be negative');
  }
  const grossPay = roundLedger(baseSalary.plus(additions));
  const netPay = roundLedger(grossPay.minus(deductions));
  if (netPay.lt(0)) {
    throw new Error('Total deductions cannot exceed gross pay');
  }
  return {
    employeeId: input.employeeId,
    employeeName: input.employeeName,
    baseSalary,
    additions,
    grossPay,
    deductions,
    netPay,
  };
}

export function calculatePayrollRun(inputs: PayslipInput[]): PayrollRunCalculation {
  const payslips = inputs.map(calculatePayslip);
  const grossTotal = roundLedger(payslips.reduce((acc, p) => acc.plus(p.grossPay), new Decimal(0)));
  const deductionsTotal = roundLedger(payslips.reduce((acc, p) => acc.plus(p.deductions), new Decimal(0)));
  const netTotal = roundLedger(payslips.reduce((acc, p) => acc.plus(p.netPay), new Decimal(0)));
  return { payslips, grossTotal, deductionsTotal, netTotal };
}

/** Apply configured deduction rules to a gross pay amount. */
export function applyDeductionRules(
  grossPay: DecimalInput,
  employeeId: string,
  rules: DeductionRule[],
): Array<{ code: string; name: string; amount: Decimal }> {
  const gross = dec(grossPay);
  return rules.map((rule) => ({
    code: rule.code,
    name: rule.name,
    amount: roundLedger(rule.calculate({ grossPay: gross, employeeId })),
  }));
}

/** Format a payslip number deterministically, e.g. PAY-2026-01-0007. */
export function formatPayslipNumber(runNumber: string, sequence: number): string {
  return `${runNumber}-${String(sequence).padStart(4, '0')}`;
}
