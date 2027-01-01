import { generateText, tool, type LanguageModel, type ToolSet } from 'ai';
import { formatDateOnly, parseDateOnly } from '@yvonne/shared';
import {
  defaultMonthToDate,
  defaultYearToDate,
  parseDraftJournalCommand,
  parseEmailCommand,
  resolvePeriodFromText,
  type PeriodRange,
} from './deterministic';
import { executeTool, toExecuted } from './execute';
import type {
  AgentChatMessage,
  AgentRuntimeHooks,
  AgentToolContext,
  AgentToolDefinition,
  AgentToolResult,
  ExecutedTool,
  RunAgentParams,
  RunAgentResult,
} from './types';

// ───────────────────────────────── Helpers ──────────────────────────────────

function lastUserMessage(messages: AgentChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === 'user') return messages[i]!.content;
  }
  return '';
}

function compactJson(value: unknown, max = 1400): string {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function renderToolResult(tool: AgentToolDefinition | undefined, result: AgentToolResult, ctx: AgentToolContext): string {
  if (!result.ok) {
    return `I couldn't complete that request: ${result.error ?? 'unknown error'}`;
  }
  const data = result.data as Record<string, unknown> | undefined;
  if (data && data.status === 'awaiting_human_approval' && typeof data.message === 'string') {
    return data.message;
  }
  if (tool?.formatResult) {
    try {
      return tool.formatResult(result.data, ctx);
    } catch {
      // fall through to generic rendering
    }
  }
  return `Result from ${tool?.name ?? 'tool'}:\n${compactJson(result.data)}`;
}

const HELP_TEXT = [
  'I can answer directly from your recorded books in command mode. Try:',
  '• “Summarise my finances this month” / “Muhtasari wa fedha mwezi huu”',
  '• “Show profit and loss this quarter” or “Show the balance sheet”',
  '• “What is my cash position?”',
  '• “Show outstanding invoices” / “Show outstanding bills”',
  '• “Show my expense breakdown this month” / “Trial balance”',
  '• “Show pending approvals”',
  '• “Search transactions for <text>”',
  '• “Draft journal: debit 1000 1500; credit 4000 1500; description Cash sale”',
  '• “Draft email to accounts@example.com subject Statement body Please find attached…”',
  '• “Post journal <id>” (submits an approval request when policy requires it)',
  '',
  'Free-form conversation needs an AI model configured on the server (AI_API_KEY or AI_GATEWAY_API_KEY). Without it I only use these grounded commands and never guess figures.',
].join('\n');

// ─────────────────────────── Deterministic engine ────────────────────────────

interface Route {
  name: string;
  match: (text: string) => boolean;
  buildArgs: (text: string, ctx: AgentToolContext) => Record<string, unknown> | null;
}

function periodOr(text: string, today: string, fallback: (today: string) => PeriodRange): PeriodRange {
  return resolvePeriodFromText(text, today) ?? fallback(today);
}

const ROUTES: Route[] = [
  {
    name: 'create_draft_journal',
    match: (t) => /\b(draft|create|prepare|andika)\b[\s\S]{0,30}\bjournal\b/i.test(t),
    buildArgs: (t, ctx) => {
      const parsed = parseDraftJournalCommand(t);
      if (!parsed) return null;
      return {
        date: parsed.date ?? ctx.today,
        description: parsed.description,
        reference: parsed.reference,
        lines: parsed.lines.map((l) => ({
          account: l.account,
          debit: l.side === 'debit' ? l.amount : '0',
          credit: l.side === 'credit' ? l.amount : '0',
        })),
      };
    },
  },
  {
    name: 'post_journal',
    match: (t) => /\bpost\b[\s\S]{0,20}\bjournal\b/i.test(t),
    buildArgs: (t) => {
      const m = /\bjournal\s+(?:id\s+)?([A-Za-z0-9_-]{6,64})/i.exec(t);
      if (!m) return null;
      return { journalId: m[1]!, reason: 'Requested via assistant command' };
    },
  },
  {
    name: 'close_period',
    match: (t) => /\bclose\b[\s\S]{0,20}\bperiod\b/i.test(t),
    buildArgs: (t) => {
      const m = /\bperiod\s+(?:id\s+)?([A-Za-z0-9_-]{6,64})/i.exec(t);
      if (!m) return null;
      return { periodId: m[1]!, reason: 'Period close requested via assistant command' };
    },
  },
  {
    name: 'approve_payroll_run',
    match: (t) => /\bapprove\b[\s\S]{0,25}\bpayroll\b/i.test(t),
    buildArgs: (t) => {
      const m = /\bpayroll(?:\s+run)?\s+(?:id\s+)?([A-Za-z0-9_-]{6,64})/i.exec(t);
      if (!m) return null;
      return { payrollRunId: m[1]!, reason: 'Payroll approval requested via assistant command' };
    },
  },
  {
    name: 'draft_email',
    match: (t) => /\bdraft\b[\s\S]{0,15}\bemail\b/i.test(t),
    buildArgs: (t) => {
      const parsed = parseEmailCommand(t);
      return parsed ? { ...parsed } : null;
    },
  },
  {
    name: 'send_email',
    match: (t) => /\bsend\b[\s\S]{0,15}\bemail\b/i.test(t),
    buildArgs: (t) => {
      const parsed = parseEmailCommand(t);
      return parsed ? { ...parsed, reason: 'Email send requested via assistant command' } : null;
    },
  },
  {
    name: 'get_profit_and_loss',
    match: (t) => /\b(profit (and|&) loss|p&l|income statement|statement of profit|faida)\b/i.test(t),
    buildArgs: (t, ctx) => ({ ...periodOr(t, ctx.today, defaultMonthToDate) }),
  },
  {
    name: 'get_balance_sheet',
    match: (t) => /\b(balance sheet|mizania)\b/i.test(t),
    buildArgs: (t, ctx) => ({ asOf: ctx.today }),
  },
  {
    name: 'get_cash_position',
    match: (t) => /\b(cash (position|balance)|bank balances?|how much cash|fedha taslimu|fedha)\b/i.test(t),
    buildArgs: () => ({}),
  },
  {
    name: 'get_expense_breakdown',
    match: (t) => /\b(expense breakdown|expenses? breakdown|where (is|did) (the )?money go|top expenses|spending|matumizi)\b/i.test(t),
    buildArgs: (t, ctx) => ({ ...periodOr(t, ctx.today, defaultMonthToDate) }),
  },
  {
    name: 'get_trial_balance',
    match: (t) => /\btrial balance\b/i.test(t),
    buildArgs: (t, ctx) => {
      const p = resolvePeriodFromText(t, ctx.today);
      return p ? { from: p.from, to: p.to } : {};
    },
  },
  {
    name: 'get_outstanding_invoices',
    match: (t) =>
      /\b(outstanding|unpaid|overdue|open|aged)\b[\s\S]{0,20}\b(invoices?|receivables?)\b/i.test(t) ||
      /\b(who owes|receivables? aging|wadeni)\b/i.test(t),
    buildArgs: (_t, ctx) => ({ asOf: ctx.today }),
  },
  {
    name: 'get_outstanding_bills',
    match: (t) =>
      /\b(outstanding|unpaid|overdue|open|aged)\b[\s\S]{0,20}\b(bills?|payables?)\b/i.test(t) ||
      /\b(what do we owe|supplier balances?|payables? aging)\b/i.test(t),
    buildArgs: (_t, ctx) => ({ asOf: ctx.today }),
  },
  {
    name: 'get_approval_status',
    match: (t) => /\b(pending|awaiting|open)?\s*approvals?\b/i.test(t),
    buildArgs: (t) => {
      const m = /\bapproval\s+(?:id\s+)?([A-Za-z0-9_-]{8,64})/i.exec(t);
      return m ? { approvalId: m[1]! } : {};
    },
  },
  {
    name: 'search_transactions',
    match: (t) => /\b(search|find|look up|show)\b[\s\S]{0,20}\btransactions?\b/i.test(t),
    buildArgs: (t, ctx) => {
      const q = /\btransactions?\s+(?:for|matching|with|about|containing)?\s*(.*)$/i.exec(t)?.[1]?.trim();
      const period = resolvePeriodFromText(t, ctx.today);
      const args: Record<string, unknown> = { limit: 10 };
      if (q) {
        const cleaned = q.replace(/\b(this|last) (month|quarter|year)\b/gi, '').trim();
        if (cleaned) args.query = cleaned.slice(0, 100);
      }
      if (period) {
        args.from = period.from;
        args.to = period.to;
      }
      return args;
    },
  },
  {
    name: 'get_financial_summary',
    match: (t) =>
      /\b(summar(y|ise|ize)|financial (summary|overview)|overview|how (is|are) (the )?(business|books|finances)|how are we doing|muhtasari)\b/i.test(t),
    buildArgs: (t, ctx) => ({ ...periodOr(t, ctx.today, defaultMonthToDate) }),
  },
];

export interface DeterministicRunOutput {
  reply: string;
  toolExecutions: ExecutedTool[];
  approvalRequestId: string | null;
  matched: boolean;
}

/**
 * Route a natural-language request through a fixed set of grounded intents.
 * Every answer is generated from a real tool result; when no intent matches
 * the assistant says so and shows the supported command list.
 */
export async function runDeterministicAgent(params: {
  text: string;
  tools: AgentToolDefinition[];
  ctx: AgentToolContext;
  hooks: AgentRuntimeHooks;
  onToolExecuted?: (execution: ExecutedTool) => void;
}): Promise<DeterministicRunOutput> {
  const { text, tools, ctx, hooks } = params;
  const trimmed = text.trim();
  const toolExecutions: ExecutedTool[] = [];
  let approvalRequestId: string | null = null;

  const invoke = async (name: string, args: Record<string, unknown>): Promise<AgentToolResult | null> => {
    const definition = tools.find((t) => t.name === name);
    if (!definition) return null;
    const result = await executeTool({ tool: definition, rawArgs: args, ctx, hooks });
    toolExecutions.push(toExecuted(definition, args, result));
    params.onToolExecuted?.(toolExecutions[toolExecutions.length - 1]!);
    if (result.approvalRequestId) approvalRequestId = result.approvalRequestId;
    return result;
  };

  // Greeting / help only (short messages) — keeps "hi, summarise..." routed to the summary intent.
  if (/^(hi|hello|hey|habari|jambo|mambo|good (morning|afternoon|evening)|help|msaada)\b[\s!,.?]*$/i.test(trimmed)) {
    return { reply: HELP_TEXT, toolExecutions, approvalRequestId, matched: true };
  }

  for (const route of ROUTES) {
    if (!route.match(trimmed)) continue;
    const definition = tools.find((t) => t.name === route.name);
    if (!definition) continue;
    const args = route.buildArgs(trimmed, ctx);
    if (args === null) {
      if (route.name === 'create_draft_journal') {
        return {
          reply:
            'To draft a journal in command mode, use: "Draft journal: debit <account code or name> <amount>; credit <account code or name> <amount>; description <text>". I will create a DRAFT journal only — it still has to be posted separately.',
          toolExecutions,
          approvalRequestId,
          matched: true,
        };
      }
      return {
        reply:
          'I understood the request but need an identifier to continue (for example "Post journal <id>", "Close period <id>" or "Approve payroll run <id>").',
        toolExecutions,
        approvalRequestId,
        matched: true,
      };
    }
    const result = await invoke(route.name, args);
    if (!result) continue;
    return {
      reply: renderToolResult(definition, result, ctx),
      toolExecutions,
      approvalRequestId,
      matched: true,
    };
  }

  return { reply: HELP_TEXT, toolExecutions, approvalRequestId, matched: false };
}

// ─────────────────────────────── LLM engine ──────────────────────────────────

function createModelTools(params: RunAgentParams, sink: ExecutedTool[]): ToolSet {
  const entries = params.tools.map((definition) => {
    const wrapped = tool({
      description: definition.description,
      parameters: definition.parameters,
      execute: async (args: unknown) => {
        const result = await executeTool({
          tool: definition,
          rawArgs: args,
          ctx: params.ctx,
          hooks: params.hooks,
        });
        const executed = toExecuted(definition, args, result);
        sink.push(executed);
        params.onToolExecuted?.(executed);
        return result as unknown as Record<string, unknown>;
      },
    });
    return [definition.name, wrapped] as const;
  });
  return Object.fromEntries(entries) as unknown as ToolSet;
}

function summarizeExecutions(executions: ExecutedTool[], ctx: AgentToolContext): string {
  if (executions.length === 0) return '';
  const lines = executions.map((e) => {
    const tool = e.toolName;
    const r = e.result;
    if (!r.ok) return `• ${tool}: failed — ${r.error ?? 'unknown error'}`;
    const data = r.data as Record<string, unknown> | undefined;
    if (data && data.status === 'awaiting_human_approval' && typeof data.message === 'string') return `• ${data.message}`;
    if (tool === 'post_journal' || tool === 'close_period' || tool === 'approve_payroll_run') {
      return `• ${tool}: ${compactJson(r.data, 300)}`;
    }
    return `• ${tool}: completed`;
  });
  return `Completed actions:\n${lines.join('\n')}`;
}

/**
 * Run one assistant turn. Uses the configured language model when supplied;
 * otherwise (or on model failure) answers through the deterministic grounded
 * command router. Never fabricates financial figures.
 */
export async function runAgent(params: RunAgentParams): Promise<RunAgentResult> {
  const text = lastUserMessage(params.messages);

  if (!params.model || params.deterministicOnly) {
    const out = await runDeterministicAgent({
      text,
      tools: params.tools,
      ctx: params.ctx,
      hooks: params.hooks,
      onToolExecuted: params.onToolExecuted,
    });
    return {
      reply: out.reply,
      engine: 'deterministic',
      steps: 1,
      toolExecutions: out.toolExecutions,
      approvalRequestId: out.approvalRequestId,
    };
  }

  const executions: ExecutedTool[] = [];
  try {
    const modelTools = createModelTools(params, executions);
    const result = await generateText({
      model: params.model as LanguageModel,
      system: params.system,
      messages: params.messages,
      tools: modelTools,
      maxSteps: params.maxSteps ?? 6,
      temperature: 0.2,
    });
    const usage = result.usage as { promptTokens?: number; completionTokens?: number } | undefined;
    let reply = result.text.trim();
    if (!reply) {
      reply = summarizeExecutions(executions, params.ctx) || 'I processed your request but have no further details to add.';
    }
    const firstApproval = executions.find((e) => e.result.approvalRequestId)?.result.approvalRequestId ?? null;
    return {
      reply,
      engine: 'llm',
      modelId: (params.model as { modelId?: string }).modelId,
      steps: result.steps?.length ?? 1,
      usage: usage
        ? {
            inputTokens: usage.promptTokens,
            outputTokens: usage.completionTokens,
          }
        : undefined,
      toolExecutions: executions,
      approvalRequestId: firstApproval,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 300) : 'Model call failed';
    const out = await runDeterministicAgent({
      text,
      tools: params.tools,
      ctx: params.ctx,
      hooks: params.hooks,
      onToolExecuted: params.onToolExecuted,
    });
    const notice = `\n\n(The AI model call failed — ${reason}. I answered with the deterministic grounded command router instead.)`;
    return {
      reply: out.reply + (out.matched ? notice : ''),
      engine: 'deterministic',
      steps: 1,
      toolExecutions: [...executions, ...out.toolExecutions],
      approvalRequestId: out.approvalRequestId,
      degradedReason: reason,
    };
  }
}

export function todayInTimeZone(timeZone: string, now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const value = `${pick('year')}-${pick('month')}-${pick('day')}`;
    parseDateOnly(value); // validates
    return value;
  } catch {
    return formatDateOnly(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())));
  }
}
