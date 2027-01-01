export type AccountTypeValue = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';
export type NormalBalanceValue = 'DEBIT' | 'CREDIT';

export interface CoaTemplateAccount {
  code: string;
  name: string;
  type: AccountTypeValue;
  normalBalance: NormalBalanceValue;
  subtype?: string;
  isSystem?: boolean;
}

/**
 * Default chart of accounts used for new businesses. Codes are stable and
 * referenced by deterministic posting services. Businesses can add custom
 * accounts; system accounts cannot be deactivated.
 */
export const DEFAULT_CHART_OF_ACCOUNTS: CoaTemplateAccount[] = [
  { code: '1000', name: 'Cash on Hand', type: 'ASSET', normalBalance: 'DEBIT', subtype: 'CASH', isSystem: true },
  { code: '1010', name: 'Bank — Operating', type: 'ASSET', normalBalance: 'DEBIT', subtype: 'BANK', isSystem: true },
  { code: '1100', name: 'Accounts Receivable', type: 'ASSET', normalBalance: 'DEBIT', subtype: 'AR', isSystem: true },
  { code: '1200', name: 'Input VAT / Tax Recoverable', type: 'ASSET', normalBalance: 'DEBIT', subtype: 'TAX_RECOVERABLE', isSystem: true },
  { code: '1300', name: 'Prepayments', type: 'ASSET', normalBalance: 'DEBIT', subtype: 'PREPAYMENT' },
  { code: '1400', name: 'Inventory', type: 'ASSET', normalBalance: 'DEBIT', subtype: 'INVENTORY' },
  { code: '1500', name: 'Fixed Assets — Cost', type: 'ASSET', normalBalance: 'DEBIT', subtype: 'FIXED_ASSET' },
  { code: '1510', name: 'Accumulated Depreciation', type: 'ASSET', normalBalance: 'CREDIT', subtype: 'FIXED_ASSET_CONTRA' },
  { code: '2000', name: 'Accounts Payable', type: 'LIABILITY', normalBalance: 'CREDIT', subtype: 'AP', isSystem: true },
  { code: '2100', name: 'VAT Payable', type: 'LIABILITY', normalBalance: 'CREDIT', subtype: 'TAX_PAYABLE', isSystem: true },
  { code: '2200', name: 'Payroll Deductions Payable', type: 'LIABILITY', normalBalance: 'CREDIT', subtype: 'PAYROLL_PAYABLE', isSystem: true },
  { code: '2300', name: 'Accruals', type: 'LIABILITY', normalBalance: 'CREDIT', subtype: 'ACCRUAL' },
  { code: '2400', name: 'Loans & Borrowings', type: 'LIABILITY', normalBalance: 'CREDIT', subtype: 'LOAN' },
  { code: '3000', name: "Owner's Equity / Share Capital", type: 'EQUITY', normalBalance: 'CREDIT', subtype: 'EQUITY' },
  { code: '3100', name: 'Retained Earnings', type: 'EQUITY', normalBalance: 'CREDIT', subtype: 'RETAINED_EARNINGS' },
  { code: '4000', name: 'Sales Revenue', type: 'INCOME', normalBalance: 'CREDIT', subtype: 'REVENUE', isSystem: true },
  { code: '4100', name: 'Service Revenue', type: 'INCOME', normalBalance: 'CREDIT', subtype: 'REVENUE' },
  { code: '4200', name: 'Other Income', type: 'INCOME', normalBalance: 'CREDIT', subtype: 'OTHER_INCOME' },
  { code: '5000', name: 'Cost of Goods Sold', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'COST_OF_SALES' },
  { code: '6000', name: 'Rent Expense', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'OPERATING_EXPENSE' },
  { code: '6010', name: 'Utilities Expense', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'OPERATING_EXPENSE' },
  { code: '6020', name: 'Transport & Fuel', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'OPERATING_EXPENSE' },
  { code: '6030', name: 'Professional Fees', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'OPERATING_EXPENSE' },
  { code: '6040', name: 'Marketing & Advertising', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'OPERATING_EXPENSE' },
  { code: '6050', name: 'Office & Administrative', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'OPERATING_EXPENSE' },
  { code: '6060', name: 'Repairs & Maintenance', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'OPERATING_EXPENSE' },
  { code: '6070', name: 'Bank Charges', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'OPERATING_EXPENSE', isSystem: true },
  { code: '6080', name: 'Depreciation Expense', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'DEPRECIATION' },
  { code: '6090', name: 'Salaries & Wages', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'PAYROLL', isSystem: true },
  { code: '6200', name: 'Uncategorized Expense', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'OPERATING_EXPENSE', isSystem: true },
  { code: '6300', name: 'Income Tax Expense', type: 'EXPENSE', normalBalance: 'DEBIT', subtype: 'TAX_EXPENSE' },
];

/** Stable system account codes used by posting services. */
export const SYSTEM_ACCOUNTS = {
  CASH: '1000',
  BANK: '1010',
  AR: '1100',
  INPUT_VAT: '1200',
  FIXED_ASSETS: '1500',
  AP: '2000',
  VAT_PAYABLE: '2100',
  PAYROLL_PAYABLE: '2200',
  SALES_REVENUE: '4000',
  OTHER_INCOME: '4200',
  SALARIES_EXPENSE: '6090',
  UNCATEGORIZED_EXPENSE: '6200',
  BANK_CHARGES: '6070',
} as const;
