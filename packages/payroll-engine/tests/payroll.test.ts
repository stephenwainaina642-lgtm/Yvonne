import { describe, expect, it } from 'vitest';
import { dec } from '@yvonne/shared';
import { applyDeductionRules, calculatePayrollRun, calculatePayslip, formatPayslipNumber } from '../src/index';

describe('@yvonne/payroll-engine', () => {
  it('calculates a payslip with decimal precision', () => {
    const slip = calculatePayslip({
      employeeId: 'emp1',
      employeeName: 'Jane Doe',
      baseSalary: '80000',
      additions: '5000.50',
      deductions: '12000.25',
    });
    expect(slip.grossPay.toFixed(2)).toBe('85000.50');
    expect(slip.netPay.toFixed(2)).toBe('73000.25');
  });

  it('rejects negative inputs and deductions exceeding gross pay', () => {
    expect(() =>
      calculatePayslip({ employeeId: 'e', employeeName: 'X', baseSalary: '-1' }),
    ).toThrow(/negative/i);
    expect(() =>
      calculatePayslip({ employeeId: 'e', employeeName: 'X', baseSalary: '1000', deductions: '1000.01' }),
    ).toThrow(/cannot exceed/i);
  });

  it('aggregates a payroll run and ensures totals reconcile', () => {
    const run = calculatePayrollRun([
      { employeeId: 'e1', employeeName: 'A', baseSalary: '50000', additions: '1000', deductions: '6000' },
      { employeeId: 'e2', employeeName: 'B', baseSalary: '70000', deductions: '9000.50' },
    ]);
    expect(run.grossTotal.toFixed(2)).toBe('121000.00');
    expect(run.deductionsTotal.toFixed(2)).toBe('15000.50');
    expect(run.netTotal.toFixed(2)).toBe('105999.50');
    expect(run.grossTotal.minus(run.deductionsTotal).eq(run.netTotal)).toBe(true);
  });

  it('applies explicit, validated deduction rules only (no invented statutory tables)', () => {
    const applied = applyDeductionRules('50000', 'e1', [
      { code: 'PENSION', name: 'Pension', calculate: ({ grossPay }) => grossPay.times('0.05') },
      { code: 'LEVY', name: 'Levy', calculate: () => dec('100') },
    ]);
    expect(applied[0]?.amount.toFixed(2)).toBe('2500.00');
    expect(applied[1]?.amount.toFixed(2)).toBe('100.00');
    expect(formatPayslipNumber('PAY-2026-01', 7)).toBe('PAY-2026-01-0007');
  });
});
