export type EmailClassificationValue =
  | 'INVOICE'
  | 'STATEMENT'
  | 'REMITTANCE'
  | 'QUERY'
  | 'OTHER'
  | 'UNCLASSIFIED';

export interface EmailClassificationResult {
  classification: EmailClassificationValue;
  confidence: number;
  requiresAction: boolean;
  signals: string[];
}

interface Rule {
  classification: EmailClassificationValue;
  requiresAction: boolean;
  patterns: Array<{ label: string; weight: number; re: RegExp }>;
}

const RULES: Rule[] = [
  {
    classification: 'INVOICE',
    requiresAction: true,
    patterns: [
      { label: 'invoice keyword', weight: 3, re: /\binvoice\b/i },
      { label: 'tax invoice', weight: 3, re: /\btax invoice\b/i },
      { label: 'invoice number', weight: 2, re: /\binv[-_\s#]*\d{2,}/i },
      { label: 'amount due', weight: 2, re: /\b(amount due|total due|balance due|payable before)\b/i },
      { label: 'attachment mention', weight: 1, re: /\b(attached|attachment|pdf)\b/i },
    ],
  },
  {
    classification: 'STATEMENT',
    requiresAction: false,
    patterns: [
      { label: 'statement keyword', weight: 3, re: /\b(account statement|statement of account|monthly statement)\b/i },
      { label: 'closing balance', weight: 2, re: /\bclosing balance\b/i },
      { label: 'period covered', weight: 1, re: /\b(statement period|for the period)\b/i },
    ],
  },
  {
    classification: 'REMITTANCE',
    requiresAction: true,
    patterns: [
      { label: 'remittance keyword', weight: 3, re: /\bremittance\b/i },
      { label: 'payment advice', weight: 3, re: /\bpayment advice\b/i },
      { label: 'proof of payment', weight: 2, re: /\b(payment confirmation|proof of payment|paid on|payment sent)\b/i },
    ],
  },
  {
    classification: 'QUERY',
    requiresAction: true,
    patterns: [
      { label: 'question mark', weight: 2, re: /[?]\s*$/m },
      { label: 'query phrasing', weight: 2, re: /\b(could you|can you please|please advise|clarify|query|outstanding balance|when will)\b/i },
      { label: 'overdue mention', weight: 2, re: /\b(overdue|past due|reminder|follow up|follow-up)\b/i },
    ],
  },
];

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
}

/**
 * Deterministic, explainable email classification based on transparent keyword
 * rules. Returns the matched signals so a human can audit the classification.
 * Confidence is a bounded heuristic score, not a statistical probability.
 */
export function classifyEmailContent(input: {
  subject: string;
  bodyText?: string | null;
  hasAttachments?: boolean;
}): EmailClassificationResult {
  const subject = normalizeText(input.subject);
  const body = normalizeText(input.bodyText ?? '').slice(0, 5000);
  const text = `${subject}\n${body}`;

  let best: { rule: Rule; score: number; signals: string[] } | null = null;
  for (const rule of RULES) {
    let score = 0;
    const signals: string[] = [];
    for (const p of rule.patterns) {
      if (p.re.test(text)) {
        score += p.weight;
        signals.push(p.label);
      }
    }
    // Subject matches carry more signal than body matches.
    for (const p of rule.patterns) {
      if (p.re.test(subject)) score += 1;
    }
    if (score > 0 && (!best || score > best.score)) best = { rule, score, signals };
  }

  if (!best || best.score < 4) {
    return {
      classification: 'OTHER',
      confidence: 0.3,
      requiresAction: false,
      signals: best ? best.signals : [],
    };
  }

  const confidence = Math.min(0.95, 0.45 + best.score * 0.06);
  const requiresAction =
    best.rule.requiresAction || (input.hasAttachments === true && best.rule.classification === 'INVOICE');
  return {
    classification: best.rule.classification,
    confidence: Number(confidence.toFixed(2)),
    requiresAction,
    signals: best.signals,
  };
}
