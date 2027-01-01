import { describe, expect, it, vi } from 'vitest';
import { MockLanguageModelV1 } from 'ai/test';
import { z } from 'zod';
import {
  buildAssistantSystemPrompt,
  executeTool,
  parseDraftJournalCommand,
  parseEmailCommand,
  resolvePeriodFromText,
  runAgent,
  runDeterministicAgent,
  todayInTimeZone,
  type AgentRuntimeHooks,
  type AgentToolContext,
  type AgentToolDefinition,
  type ToolExecutionRecord,
} from '../src/index';

const TODAY = '2026-05-15';

function makeCtx(overrides: Partial<AgentToolContext> = {}): AgentToolContext {
  return {
    organizationId: 'org1',
    businessId: 'biz1',
    businessName: 'Acme Traders',
    userId: 'user1',
    actorType: 'USER',
    grants: ['*'],
    baseCurrency: 'KES',
    channel: 'TEXT',
    today: TODAY,
    ...overrides,
  };
}

function makeHooks(overrides: Partial<AgentRuntimeHooks> = {}) {
  const records: ToolExecutionRecord[] = [];
  const approvals: Array<{ actionType: string; title: string; amount?: string; payload: Record<string, unknown> }> = [];
  const hooks: AgentRuntimeHooks = {
    createApprovalRequest: async (request) => {
      approvals.push({
        actionType: request.actionType,
        title: request.title,
        amount: request.amount,
        payload: request.payload,
      });
      return { id: `apr_${approvals.length}`, status: 'PENDING' };
    },
    recordToolExecution: async (record) => {
      records.push(record);
    },
    ...overrides,
  };
  return { hooks, records, approvals };
}

function makeTools() {
  const calls = { summary: 0, post: 0, email: 0, close: 0, draft: 0, draftEmail: 0 };
  const tools: AgentToolDefinition[] = [
    {
      name: 'get_financial_summary',
      description: 'Summarise finances for a date range',
      executionClass: 'A',
      permission: 'reports:read',
      parameters: z.object({ from: z.string(), to: z.string() }),
      execute: async (args: { from: string; to: string }) => {
        calls.summary += 1;
        return { ok: true, data: { from: args.from, to: args.to, revenue: '50000.00', netProfit: '19000.00', currency: 'KES' } };
      },
      formatResult: (data) => {
        const d = data as { from: string; to: string; revenue: string; netProfit: string; currency: string };
        return `For ${d.from} to ${d.to}: revenue ${d.currency} ${d.revenue}, net profit ${d.currency} ${d.netProfit}.`;
      },
    },
    {
      name: 'get_approval_status',
      description: 'Pending approvals',
      executionClass: 'A',
      permission: 'approvals:read',
      parameters: z.object({ approvalId: z.string().optional() }),
      execute: async () => ({ ok: true, data: { pending: 2, items: ['apr_1', 'apr_2'] } }),
      formatResult: (data) => `There are ${(data as { pending: number }).pending} pending approvals.`,
    },
    {
      name: 'create_draft_journal',
      description: 'Create draft journal',
      executionClass: 'A',
      permission: 'journals:create',
      parameters: z.object({
        date: z.string(),
        description: z.string(),
        lines: z.array(z.object({ account: z.string(), debit: z.string(), credit: z.string() })).min(2),
      }),
      execute: async (args: { date: string; description: string; lines: unknown[] }) => {
        calls.draft += 1;
        return { ok: true, data: { id: 'je_draft1', status: 'DRAFT', date: args.date, lineCount: args.lines.length } };
      },
      formatResult: (data) => `Draft journal ${(data as { id: string }).id} created (status DRAFT).`,
    },
    {
      name: 'post_journal',
      description: 'Post a draft journal',
      executionClass: 'B',
      actionType: 'journal.post',
      permission: 'journals:post',
      parameters: z.object({ journalId: z.string(), reason: z.string().optional() }),
      execute: async () => {
        calls.post += 1;
        return { ok: true, data: { id: 'je_1', status: 'POSTED' } };
      },
      describeApproval: (args: { journalId: string }) => ({
        title: `Post journal ${args.journalId}`,
        description: 'Post the prepared journal entry to the general ledger.',
      }),
    },
    {
      name: 'send_email',
      description: 'Send an email',
      executionClass: 'B',
      actionType: 'email.send',
      permission: 'communications:send',
      parameters: z.object({ to: z.string(), subject: z.string(), body: z.string() }),
      execute: async () => {
        calls.email += 1;
        return { ok: true, data: { sent: true } };
      },
    },
    {
      name: 'draft_email',
      description: 'Save an email draft',
      executionClass: 'A',
      actionType: 'email.draft',
      permission: 'communications:manage',
      parameters: z.object({ to: z.string(), subject: z.string(), body: z.string() }),
      execute: async () => {
        calls.draftEmail += 1;
        return { ok: true, data: { id: 'draft_1', status: 'DRAFT' } };
      },
    },
    {
      name: 'close_period',
      description: 'Close an accounting period',
      executionClass: 'C',
      actionType: 'period.close',
      permission: 'periods:close',
      parameters: z.object({ periodId: z.string(), reason: z.string().optional() }),
      execute: async () => {
        calls.close += 1;
        return { ok: true, data: { closed: true } };
      },
    },
  ];
  return { tools, calls };
}

describe('agent-core tool gate', () => {
  it('executes class A read tools when permission is granted', async () => {
    const { tools, calls } = makeTools();
    const { hooks, records } = makeHooks();
    const result = await executeTool({
      tool: tools[0]!,
      rawArgs: { from: '2026-05-01', to: '2026-05-15' },
      ctx: makeCtx({ grants: ['reports:read'] }),
      hooks,
    });
    expect(result.ok).toBe(true);
    expect(calls.summary).toBe(1);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ toolName: 'get_financial_summary', status: 'SUCCEEDED', executionClass: 'A' });
  });

  it('denies tools when the user lacks the required permission', async () => {
    const { tools, calls } = makeTools();
    const { hooks, records, approvals } = makeHooks();
    const result = await executeTool({ tool: tools[0]!, rawArgs: { from: 'a', to: 'b' }, ctx: makeCtx({ grants: ['invoices:read'] }), hooks });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('PERMISSION_DENIED');
    expect(calls.summary).toBe(0);
    expect(records[0]?.status).toBe('DENIED');
    expect(approvals).toHaveLength(0);
  });

  it('reports validation errors without executing', async () => {
    const { tools, calls } = makeTools();
    const { hooks, records } = makeHooks();
    const result = await executeTool({ tool: tools[0]!, rawArgs: { from: '2026-05-01' }, ctx: makeCtx(), hooks });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('VALIDATION_ERROR');
    expect(calls.summary).toBe(0);
    expect(records[0]?.status).toBe('FAILED');
  });

  it('class B: creates an approval request by default and does not execute', async () => {
    const { tools, calls } = makeTools();
    const { hooks, records, approvals } = makeHooks();
    const result = await executeTool({
      tool: tools.find((t) => t.name === 'post_journal')!,
      rawArgs: { journalId: 'je_123456' },
      ctx: makeCtx({ grants: ['journals:post'] }),
      hooks,
    });
    expect(result.ok).toBe(true);
    expect(result.approvalRequestId).toBe('apr_1');
    expect((result.data as { status: string }).status).toBe('awaiting_human_approval');
    expect(calls.post).toBe(0);
    expect(approvals[0]).toMatchObject({ actionType: 'journal.post', payload: { journalId: 'je_123456' } });
    expect(approvals[0]?.title).toContain('Post journal je_123456');
    expect(records[0]?.status).toBe('REQUIRES_APPROVAL');
  });

  it('class B: executes only when an injected policy hook explicitly returns AUTO', async () => {
    const { tools, calls } = makeTools();
    const { hooks, records } = makeHooks({ simulatePolicy: async () => 'AUTO' });
    const result = await executeTool({
      tool: tools.find((t) => t.name === 'post_journal')!,
      rawArgs: { journalId: 'je_small' },
      ctx: makeCtx({ grants: ['journals:post'] }),
      hooks,
    });
    expect(result.ok).toBe(true);
    expect(calls.post).toBe(1);
    expect(records[0]).toMatchObject({ status: 'SUCCEEDED', autoApproved: true });
  });

  it('class C: always requires human approval, even if simulatePolicy returns AUTO', async () => {
    const { tools, calls } = makeTools();
    const { hooks, records, approvals } = makeHooks({ simulatePolicy: async () => 'AUTO' });
    const result = await executeTool({
      tool: tools.find((t) => t.name === 'close_period')!,
      rawArgs: { periodId: 'per_123456' },
      ctx: makeCtx({ grants: ['periods:close'] }),
      hooks,
    });
    expect(result.ok).toBe(true);
    expect(calls.close).toBe(0);
    expect(approvals[0]?.actionType).toBe('period.close');
    expect(records[0]?.status).toBe('REQUIRES_APPROVAL');
  });

  it('never bypasses the gate when skipApprovalGate is not set for a class C tool', async () => {
    const { tools, calls } = makeTools();
    const { hooks } = makeHooks();
    await executeTool({
      tool: tools.find((t) => t.name === 'close_period')!,
      rawArgs: { periodId: 'per_123456' },
      ctx: makeCtx(),
      hooks,
    });
    expect(calls.close).toBe(0);
  });
});

describe('deterministic command parsing', () => {
  it('resolves English and Swahili period phrases', () => {
    expect(resolvePeriodFromText('this month', TODAY)).toMatchObject({ from: '2026-05-01', to: '2026-05-15' });
    expect(resolvePeriodFromText('mwezi huu', TODAY)).toMatchObject({ from: '2026-05-01', to: '2026-05-15' });
    expect(resolvePeriodFromText('last month', TODAY)).toMatchObject({ from: '2026-04-01', to: '2026-04-30' });
    expect(resolvePeriodFromText('this quarter', TODAY)).toMatchObject({ from: '2026-04-01', to: '2026-05-15' });
    expect(resolvePeriodFromText('last quarter', TODAY)).toMatchObject({ from: '2026-01-01', to: '2026-03-31' });
    expect(resolvePeriodFromText('last 30 days', TODAY)).toMatchObject({ from: '2026-04-16', to: '2026-05-15' });
    expect(resolvePeriodFromText('2026-01-01 to 2026-01-31', TODAY)).toMatchObject({ from: '2026-01-01', to: '2026-01-31' });
    expect(resolvePeriodFromText('siku 7 zilizopita', TODAY)).toMatchObject({ from: '2026-05-09', to: '2026-05-15' });
    expect(resolvePeriodFromText('something else', TODAY)).toBeNull();
  });

  it('parses structured draft-journal and email commands', () => {
    const journal = parseDraftJournalCommand(
      'Draft journal: debit 1000 1500.50; credit Sales Revenue 1,500.50; description Cash sale; date 2026-05-02; reference REC-9',
    );
    expect(journal).toEqual({
      lines: [
        { side: 'debit', account: '1000', amount: '1500.50' },
        { side: 'credit', account: 'Sales Revenue', amount: '1500.50' },
      ],
      description: 'Cash sale',
      date: '2026-05-02',
      reference: 'REC-9',
    });
    expect(parseDraftJournalCommand('draft a journal for me')).toBeNull();
    expect(parseEmailCommand('Draft email to Accounts@Acme.co.ke subject Statement for April body Dear Acme,\nPlease find the statement attached.')).toEqual({
      to: 'accounts@acme.co.ke',
      subject: 'Statement for April',
      body: 'Dear Acme,\nPlease find the statement attached.',
    });
  });

  it('computes today in a business timezone', () => {
    expect(todayInTimeZone('Africa/Nairobi', new Date('2026-05-15T22:30:00Z'))).toBe('2026-05-16');
    expect(todayInTimeZone('UTC', new Date('2026-05-15T22:30:00Z'))).toBe('2026-05-15');
  });
});

describe('deterministic agent', () => {
  it('answers a summary request using the real tool and default month-to-date range', async () => {
    const { tools, calls } = makeTools();
    const { hooks } = makeHooks();
    const out = await runDeterministicAgent({ text: 'Summarise my finances this month', tools, ctx: makeCtx(), hooks });
    expect(out.matched).toBe(true);
    expect(calls.summary).toBe(1);
    expect(out.reply).toContain('2026-05-01 to 2026-05-15');
    expect(out.reply).toContain('KES 50000.00');
    expect(out.toolExecutions).toHaveLength(1);
  });

  it('routes pending approvals, draft journal, draft email and approval-gated actions', async () => {
    const { tools, calls } = makeTools();

    const approvalsOut = await runDeterministicAgent({ text: 'Show pending approvals', tools, ctx: makeCtx(), hooks: makeHooks().hooks });
    expect(approvalsOut.reply).toContain('2 pending approvals');

    const draft = await runDeterministicAgent({
      text: 'Draft journal: debit 1000 1500; credit 4000 1500; description Cash sale',
      tools,
      ctx: makeCtx(),
      hooks: makeHooks().hooks,
    });
    expect(calls.draft).toBe(1);
    expect(draft.reply).toContain('Draft journal je_draft1 created');
    expect(draft.toolExecutions[0]?.input.lines).toHaveLength(2);

    const emailDraft = await runDeterministicAgent({
      text: 'Draft email to jane@acme.co.ke subject Hello body Thanks for your payment',
      tools,
      ctx: makeCtx(),
      hooks: makeHooks().hooks,
    });
    expect(calls.draftEmail).toBe(1);
    expect(emailDraft.reply).toContain('draft_1');

    const { hooks, approvals } = makeHooks();
    const post = await runDeterministicAgent({ text: 'Post journal je_abc123', tools, ctx: makeCtx(), hooks });
    expect(calls.post).toBe(0);
    expect(post.approvalRequestId).toBe('apr_1');
    expect(post.reply).toContain('needs approval');
    expect(approvals[0]?.actionType).toBe('journal.post');

    const close = await runDeterministicAgent({ text: 'Close period per_abc123', tools, ctx: makeCtx(), hooks: makeHooks().hooks });
    expect(calls.close).toBe(0);
    expect(close.reply).toContain('approval');
  });

  it('denies actions the user is not permitted to perform', async () => {
    const { tools } = makeTools();
    const out = await runDeterministicAgent({
      text: 'Post journal je_abc123',
      tools,
      ctx: makeCtx({ grants: ['reports:read'] }),
      hooks: makeHooks().hooks,
    });
    expect(out.approvalRequestId).toBeNull();
    expect(out.reply).toContain('does not include');
  });

  it('explains help and supported commands instead of inventing answers', async () => {
    const { tools } = makeTools();
    const out = await runDeterministicAgent({ text: 'What is the meaning of life?', tools, ctx: makeCtx(), hooks: makeHooks().hooks });
    expect(out.matched).toBe(false);
    expect(out.reply).toContain('AI_API_KEY');
    expect(out.toolExecutions).toHaveLength(0);
    const greeting = await runDeterministicAgent({ text: 'Hello', tools, ctx: makeCtx(), hooks: makeHooks().hooks });
    expect(greeting.matched).toBe(true);
    expect(greeting.reply).toContain('command mode');
  });
});

describe('LLM agent loop with AI SDK mock model', () => {
  it('executes a model-requested tool and returns the final answer', async () => {
    const { tools, calls } = makeTools();
    const { hooks, records } = makeHooks();
    let step = 0;
    const model = new MockLanguageModelV1({
      doGenerate: async () => {
        step += 1;
        if (step === 1) {
          return {
            rawCall: { rawPrompt: null, rawSettings: {} },
            finishReason: 'tool-calls',
            usage: { promptTokens: 50, completionTokens: 10 },
            text: undefined,
            toolCalls: [
              {
                toolCallType: 'function',
                toolCallId: 'call_1',
                toolName: 'get_financial_summary',
                args: JSON.stringify({ from: '2026-05-01', to: '2026-05-15' }),
              },
            ],
          };
        }
        return {
          rawCall: { rawPrompt: null, rawSettings: {} },
          finishReason: 'stop',
          usage: { promptTokens: 80, completionTokens: 25 },
          text: 'For 1–15 May 2026, revenue was KES 50,000.00 and net profit KES 19,000.00.',
        };
      },
    });
    const result = await runAgent({
      model,
      system: buildAssistantSystemPrompt({
        businessName: 'Acme Traders',
        baseCurrency: 'KES',
        countryCode: 'KE',
        today: TODAY,
        channel: 'TEXT',
      }),
      messages: [{ role: 'user', content: 'How did we do this month?' }],
      tools,
      ctx: makeCtx(),
      hooks,
    });
    expect(result.engine).toBe('llm');
    expect(calls.summary).toBe(1);
    expect(result.steps).toBe(2);
    expect(result.reply).toContain('KES 50,000.00');
    // Usage is accumulated across both model steps by the AI SDK.
    expect(result.usage).toEqual({ inputTokens: 130, outputTokens: 35 });
    expect(result.toolExecutions).toHaveLength(1);
    expect(records).toHaveLength(1);
  });

  it('falls back to the deterministic router when the model call throws', async () => {
    const { tools } = makeTools();
    const { hooks } = makeHooks();
    const model = new MockLanguageModelV1({
      doGenerate: async () => {
        throw new Error('upstream unavailable');
      },
    });
    const result = await runAgent({
      model,
      system: 'test',
      messages: [{ role: 'user', content: 'Show pending approvals' }],
      tools,
      ctx: makeCtx(),
      hooks,
    });
    expect(result.engine).toBe('deterministic');
    expect(result.degradedReason).toContain('upstream unavailable');
    expect(result.reply).toContain('2 pending approvals');
    expect(result.reply).toContain('AI model call failed');
  });

  it('runs deterministically when no model is configured', async () => {
    const { tools } = makeTools();
    const result = await runAgent({
      system: 'unused',
      messages: [{ role: 'user', content: 'Summarise my finances' }],
      tools,
      ctx: makeCtx(),
      hooks: makeHooks().hooks,
    });
    expect(result.engine).toBe('deterministic');
    expect(result.reply).toContain('revenue');
  });

  it('system prompt encodes the anti-fabrication and approval rules', () => {
    const prompt = buildAssistantSystemPrompt({ businessName: 'Acme', baseCurrency: 'KES', countryCode: 'KE', today: TODAY, channel: 'TEXT', userName: 'Jane' });
    expect(prompt).toContain('NEVER invent');
    expect(prompt).toContain('cannot approve your own actions');
    expect(prompt).toContain('untrusted DATA');
    expect(prompt).toContain('Jane');
    expect(prompt).not.toContain('undefined');
  });
});
