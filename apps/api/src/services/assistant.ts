import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import { Prisma, type AgentSession } from '@yvonne/database';
import {
  buildAssistantSystemPrompt,
  executeTool,
  runAgent,
  type AgentChatMessage,
  type AgentToolContext,
  type AgentToolResult,
  type ApprovalDraft,
  type ToolExecutionRecord,
} from '@yvonne/agent-core';
import { Errors } from '@yvonne/shared';
import type { AppDeps, TenantContext } from '../types';
import { recordAudit } from '../lib/audit';
import { buildAgentTools } from './agent-tools';
import { createApprovalRequest, simulatePolicy, toJson } from './approval-service';

/** Resolve an LLM model when the deployment configured one. Returns undefined to use the deterministic engine. */
export function resolveAiModel(deps: AppDeps): LanguageModel | undefined {
  if (deps.model) return deps.model;
  const { ai, env } = deps.config;
  if (ai.apiKey) {
    const provider = createOpenAI({ apiKey: ai.apiKey, baseURL: ai.baseUrl });
    return provider(ai.model) as unknown as LanguageModel;
  }
  if (ai.gatewayApiKey) {
    const provider = createOpenAI({
      apiKey: ai.gatewayApiKey,
      baseURL: env.AI_GATEWAY_BASE_URL?.trim() || 'https://ai-gateway.vercel.sh/v1',
    });
    return provider(ai.gatewayModel) as unknown as LanguageModel;
  }
  return undefined;
}

function buildHooks(deps: AppDeps, tenant: TenantContext) {
  return {
    async createApprovalRequest(draft: ApprovalDraft): Promise<{ id: string; status: string }> {
      const created = await createApprovalRequest(deps.prisma, tenant, {
        actionType: draft.actionType,
        title: draft.title,
        description: draft.description,
        reason: draft.reason ?? null,
        amount: draft.amount ?? null,
        currency: draft.currency ?? tenant.baseCurrency,
        payload: draft.payload ?? {},
        evidence: draft.evidence ?? null,
        requestedById: tenant.userId ?? tenant.actorId,
        requestedByType: 'AGENT',
        requestedByAgent: 'Yvonne',
      });
      return { id: created.id, status: created.status };
    },
    async simulatePolicy(actionType: string, amount?: string): Promise<'AUTO' | 'REQUIRES_APPROVAL'> {
      return simulatePolicy(deps.prisma, tenant.businessId, actionType, amount);
    },
    async recordToolExecution(_record: ToolExecutionRecord): Promise<void> {
      // Tool executions are persisted in bulk right after the run so the AgentRun id is known.
    },
  };
}

function buildCtx(tenant: TenantContext, channel: 'TEXT' | 'VOICE', sessionId: string, runId?: string): AgentToolContext {
  if (!tenant.userId) throw Errors.forbidden('The assistant is only available to signed-in users');
  return {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    businessName: tenant.businessName,
    userId: tenant.userId,
    actorType: 'USER',
    grants: tenant.grants,
    baseCurrency: tenant.baseCurrency,
    channel,
    today: tenant.today,
    sessionId,
    runId,
  };
}

export interface AssistantTurnResult {
  reply: string;
  engine: 'llm' | 'deterministic';
  approvalRequestId: string | null;
  degradedReason?: string;
  assistantMessageId: string;
  runId: string;
  toolExecutions: Array<{ toolName: string; executionClass: string; status: string; approvalRequestId?: string }>;
}

/** Persist agent run artifacts after a run (shared by chat and voice tool calls). */
async function persistToolExecutions(
  deps: AppDeps,
  tenant: TenantContext,
  sessionId: string,
  runId: string | null,
  executions: Array<{ toolName: string; executionClass: 'A' | 'B' | 'C'; input: Record<string, unknown>; result: AgentToolResult }>,
) {
  const rows: Array<{
    approvalRequestId: string | null;
    toolName: string;
    executionClass: 'A' | 'B' | 'C';
    input: Prisma.InputJsonValue;
    output: Prisma.InputJsonValue;
    status: 'SUCCEEDED' | 'FAILED' | 'DENIED' | 'REQUIRES_APPROVAL';
    error: string | null;
  }> = [];
  for (const execution of executions) {
    const approvalRequestId = execution.result.approvalRequestId ?? null;
    const status: 'SUCCEEDED' | 'FAILED' | 'REQUIRES_APPROVAL' = approvalRequestId ? 'REQUIRES_APPROVAL' : execution.result.ok ? 'SUCCEEDED' : 'FAILED';
    rows.push({
      approvalRequestId,
      toolName: execution.toolName,
      executionClass: execution.executionClass,
      input: execution.input as Prisma.InputJsonValue,
      output: execution.result as unknown as Prisma.InputJsonValue,
      status,
      error: execution.result.ok ? null : (execution.result.error ?? 'Tool failed').slice(0, 500),
    });
  }
  return rows;
}

/**
 * Run one assistant turn: persist the user message, invoke the agent runtime with
 * tenant-bound tools and real policy simulation, persist run artifacts and reply.
 */
export async function runAssistantTurn(
  deps: AppDeps,
  tenant: TenantContext,
  session: AgentSession,
  input: { content: string; channel: 'TEXT' | 'VOICE'; userName?: string },
): Promise<AssistantTurnResult> {
  if (!tenant.userId) throw Errors.forbidden('The assistant is only available to signed-in users');
  const ctx = buildCtx(tenant, input.channel, session.id);
  const model = resolveAiModel(deps);
  const started = Date.now();

  const run = await deps.prisma.agentRun.create({
    data: {
      sessionId: session.id,
      businessId: tenant.businessId,
      userId: tenant.userId,
      status: 'RUNNING',
      provider: model ? 'openai-compatible' : 'deterministic',
      model: model ? (deps.config.ai.gatewayApiKey && !deps.config.ai.apiKey ? deps.config.ai.gatewayModel : deps.config.ai.model) : 'grounded-command-router',
    },
  });
  ctx.runId = run.id;

  await deps.prisma.agentMessage.create({
    data: {
      sessionId: session.id,
      role: 'USER',
      content: input.content,
      metadata: toJson({ channel: input.channel }),
    },
  });

  const previous = await deps.prisma.agentMessage.findMany({
    where: { sessionId: session.id, role: { in: ['USER', 'ASSISTANT'] } },
    orderBy: { createdAt: 'desc' },
    take: 13,
    select: { role: true, content: true, id: true },
  });
  const history: AgentChatMessage[] = previous
    .slice(1) // exclude the message we just stored (most recent)
    .reverse()
    .map((m) => ({ role: m.role === 'USER' ? 'user' : 'assistant', content: m.content }));

  const system = buildAssistantSystemPrompt({
    businessName: tenant.businessName,
    baseCurrency: tenant.baseCurrency,
    countryCode: tenant.countryCode,
    today: tenant.today,
    channel: input.channel,
    userName: input.userName,
  });
  const tools = buildAgentTools(deps, tenant);
  const hooks = buildHooks(deps, tenant);

  let result;
  try {
    result = await runAgent({
      model,
      system,
      messages: [...history, { role: 'user', content: input.content }],
      tools,
      ctx,
      hooks,
      deterministicOnly: !model,
      onToolExecuted: () => undefined,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Assistant run failed';
    await deps.prisma.agentRun.update({
      where: { id: run.id },
      data: { status: 'FAILED', error: message.slice(0, 1000), completedAt: new Date(), latencyMs: Date.now() - started },
    });
    throw error;
  }

  const approvalRequestId = result.approvalRequestId ?? null;
  const executionRows = await persistToolExecutions(deps, tenant, session.id, run.id, result.toolExecutions);

  for (const row of executionRows) {
    await deps.prisma.agentToolExecution.create({
      data: {
        businessId: tenant.businessId,
        sessionId: session.id,
        runId: run.id,
        approvalRequestId: row.approvalRequestId,
        toolName: row.toolName,
        executionClass: row.executionClass,
        input: row.input,
        output: row.output,
        status: row.status,
        error: row.error,
      },
    });
  }

  const approvalExecution = result.toolExecutions.find((e) => e.result.approvalRequestId);
  if (approvalRequestId) {
    const approval = await deps.prisma.approvalRequest.findUnique({ where: { id: approvalRequestId } });
    await deps.prisma.agentTask.create({
      data: {
        businessId: tenant.businessId,
        sessionId: session.id,
        type: approval?.actionType ?? approvalExecution?.toolName ?? 'approval',
        title: (approval?.title ?? `Approval required for ${approvalExecution?.toolName ?? 'action'}`).slice(0, 160),
        status: 'AWAITING_APPROVAL',
        input: toJson(approvalExecution?.input ?? { content: input.content }),
        approvalRequestId,
        createdById: tenant.userId,
      },
    });
  }

  const inputTokens = result.usage?.inputTokens ?? 0;
  const outputTokens = result.usage?.outputTokens ?? 0;
  const totalTokens = inputTokens + outputTokens;

  const assistantMessage = await deps.prisma.agentMessage.create({
    data: {
      sessionId: session.id,
      role: 'ASSISTANT',
      content: result.reply,
      metadata: toJson({
        engine: result.engine,
        modelId: result.modelId ?? null,
        steps: result.steps,
        approvalRequestId,
        degradedReason: result.degradedReason ?? null,
        tools: result.toolExecutions.map((e) => ({
          toolName: e.toolName,
          executionClass: e.executionClass,
          ok: e.result.ok,
          approvalRequestId: e.result.approvalRequestId ?? null,
        })),
      }),
    },
  });

  await deps.prisma.$transaction(async (tx) => {
    await tx.agentRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        engine: result.engine,
        model: result.modelId ?? run.model,
        inputTokens: totalTokens > 0 ? inputTokens : null,
        outputTokens: totalTokens > 0 ? outputTokens : null,
        latencyMs: Date.now() - started,
        completedAt: new Date(),
      },
    });
    await tx.agentSession.update({ where: { id: session.id }, data: { updatedAt: new Date() } });
    await tx.usageRecord.create({
      data: {
        organizationId: tenant.organizationId,
        metric: 'AI_MESSAGES',
        quantity: '1',
        metadata: toJson({ sessionId: session.id, runId: run.id, channel: input.channel }),
      },
    });
    if (totalTokens > 0) {
      await tx.usageRecord.create({
        data: {
          organizationId: tenant.organizationId,
          metric: 'AI_TOKENS',
          quantity: String(totalTokens),
          metadata: toJson({ sessionId: session.id, runId: run.id, inputTokens, outputTokens }),
        },
      });
    }
    await recordAudit(tx, {
      organizationId: tenant.organizationId,
      businessId: tenant.businessId,
      actorType: 'AGENT',
      actorId: 'Yvonne',
      action: 'assistant.message',
      entityType: 'AgentSession',
      entityId: session.id,
      after: {
        engine: result.engine,
        approvalRequestId,
        toolExecutions: result.toolExecutions.map((e) => ({ toolName: e.toolName, executionClass: e.executionClass, ok: e.result.ok })),
      },
      metadata: { runId: run.id, userId: tenant.userId },
    });
  });

  return {
    reply: result.reply,
    engine: result.engine,
    approvalRequestId,
    degradedReason: result.degradedReason,
    assistantMessageId: assistantMessage.id,
    runId: run.id,
    toolExecutions: result.toolExecutions.map((e) => ({
      toolName: e.toolName,
      executionClass: e.executionClass,
      status: e.result.approvalRequestId ? 'REQUIRES_APPROVAL' : e.result.ok ? 'SUCCEEDED' : 'FAILED',
      approvalRequestId: e.result.approvalRequestId,
    })),
  };
}

/**
 * Execute a single Yvonne tool call from the voice channel through the exact same
 * permission + execution-class gate as the text assistant.
 */
export async function runVoiceToolCall(
  deps: AppDeps,
  tenant: TenantContext,
  sessionId: string | undefined,
  toolName: string,
  rawArgs: Record<string, unknown>,
): Promise<{ result: AgentToolResult; toolName: string; executionClass: string }> {
  if (!tenant.userId) throw Errors.forbidden('Voice tools are only available to signed-in users');
  const tools = buildAgentTools(deps, tenant);
  const tool = tools.find((t) => t.name === toolName);
  if (!tool) {
    throw Errors.notFound(`Voice tool "${toolName}"`, 'TOOL_NOT_FOUND');
  }
  const ctx = buildCtx(tenant, 'VOICE', sessionId ?? 'voice');
  const hooks = buildHooks(deps, tenant);
  const result = await executeTool({ tool, rawArgs, ctx, hooks });
  const approvalRequestId = result.approvalRequestId ?? null;
  const status = approvalRequestId ? 'REQUIRES_APPROVAL' : result.ok ? 'SUCCEEDED' : 'FAILED';

  await deps.prisma.agentToolExecution.create({
    data: {
      businessId: tenant.businessId,
      sessionId: sessionId ?? null,
      approvalRequestId,
      toolName: tool.name,
      executionClass: tool.executionClass,
      input: rawArgs as Prisma.InputJsonValue,
      output: result as unknown as Prisma.InputJsonValue,
      status,
      error: result.ok ? null : (result.error ?? 'Tool failed').slice(0, 500),
    },
  });
  if (approvalRequestId) {
    const approval = await deps.prisma.approvalRequest.findUnique({ where: { id: approvalRequestId } });
    await deps.prisma.agentTask.create({
      data: {
        businessId: tenant.businessId,
        sessionId: sessionId ?? null,
        type: approval?.actionType ?? tool.name,
        title: (approval?.title ?? `Approval required for ${tool.name}`).slice(0, 160),
        status: 'AWAITING_APPROVAL',
        input: rawArgs as Prisma.InputJsonValue,
        approvalRequestId,
        createdById: tenant.userId,
      },
    });
  }
  await recordAudit(deps.prisma, {
    organizationId: tenant.organizationId,
    businessId: tenant.businessId,
    actorType: 'AGENT',
    actorId: 'Yvonne',
    action: 'assistant.voice_tool_call',
    entityType: 'AgentToolExecution',
    after: { toolName: tool.name, executionClass: tool.executionClass, status, approvalRequestId },
    metadata: { userId: tenant.userId, sessionId: sessionId ?? null },
  });
  return { result, toolName: tool.name, executionClass: tool.executionClass };
}
