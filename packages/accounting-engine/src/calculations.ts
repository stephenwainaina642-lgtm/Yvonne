import { Decimal, dec, roundLedger, type DecimalInput } from '@yvonne/shared';

export interface CalculatedLine {
  quantity: Decimal;
  unitPrice: Decimal;
  taxRate: Decimal;
  netAmount: Decimal;
  taxAmount: Decimal;
  grossAmount: Decimal;
}

export interface DocumentTotals {
  lines: CalculatedLine[];
  subtotal: Decimal;
  taxAmount: Decimal;
  total: Decimal;
}

/** Calculate deterministic line and document totals from quantity, price and tax rate (%). */
export function calculateDocumentTotals(
  lines: Array<{
    quantity: DecimalInput;
    unitPrice: DecimalInput;
    taxRate?: DecimalInput;
  }>,
): DocumentTotals {
  const calculated: CalculatedLine[] = lines.map((line) => {
    const quantity = dec(line.quantity);
    const unitPrice = dec(line.unitPrice);
    const taxRate = dec(line.taxRate ?? 0);
    const netAmount = roundLedger(quantity.times(unitPrice));
    const taxAmount = roundLedger(netAmount.times(taxRate).dividedBy(100));
    const grossAmount = roundLedger(netAmount.plus(taxAmount));
    return { quantity, unitPrice, taxRate, netAmount, taxAmount, grossAmount };
  });

  const subtotal = calculated.reduce((acc, l) => acc.plus(l.netAmount), new Decimal(0));
  const taxAmount = calculated.reduce((acc, l) => acc.plus(l.taxAmount), new Decimal(0));
  const total = calculated.reduce((acc, l) => acc.plus(l.grossAmount), new Decimal(0));

  return {
    lines: calculated,
    subtotal: roundLedger(subtotal),
    taxAmount: roundLedger(taxAmount),
    total: roundLedger(total),
  };
}

/**
 * Compute the FX gain or loss when a foreign-currency invoice/bill is settled.
 * Returns a positive number for a gain and a negative number for a loss.
 */
export function calculateFxGainLoss(params: {
  /** Base-currency carrying amount of the AR/AP balance being settled. */
  carryingBase: DecimalInput;
  /** Base-currency value of the consideration paid/received. */
  settlementBase: DecimalInput;
  /** 'AR' for a receivable, 'AP' for a payable. */
  side: 'AR' | 'AP';
}): Decimal {
  const carrying = dec(params.carryingBase);
  const settlement = dec(params.settlementBase);
  // Receivable: receiving more base than carrying = gain.
  // Payable: paying less base than carrying = gain.
  const result = params.side === 'AR' ? settlement.minus(carrying) : carrying.minus(settlement);
  return roundLedger(result);
}
