import { hasPermission, type ExecutionClass } from '@yvonne/permissions';
import type {
  AgentRuntimeHooks,
  AgentToolContext,
  AgentToolDefinition,
  AgentToolResult,
  ApprovalDraft,
  ExecutedTool,
} from './types';

export interface ExecuteToolOptions<TArgs = unknown> {
  tool: AgentToolDefinition<TArgs>;
  rawArgs: unknown;
  ctx: AgentToolContext;
  hooks: AgentRuntimeHooks;
  /** When true, execute even though the class would normally require approval (NOT used for agent self-approval). */
  skipApprovalGate?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : 'Unexpected tool error';
}

/**
 * Central tool gate. Enforces, in order:
 *   1. Permission check against the acting user's server-resolved grants.
 *   2. Argument validation with the tool's Zod schema.
 *   3. Execution-class gating:
 *        A → execute immediately (draft/read-only).
 *        B → execute only if an active policy auto-approves (simulatePolicy === 'AUTO'); otherwise create an approval request.
 *        C → ALWAYS create a human approval request.
 *   4. Auditing every call via hooks.recordToolExecution.
 *
 * An agent can never approve its own action: the runtime has no code path that
 * marks an approval request as approved.
 */
export async function executeTool<TArgs = unknown>(options: ExecuteToolOptions<TArgs>): Promise<AgentToolResult> {
  const { tool, ctx, hooks } = options;
  const rawArgs = asRecord(options.rawArgs);
  const executionClass: ExecutionClass = tool.executionClass;
  const actionType = tool.actionType ?? tool.name;
  const started = Date.now();

  const record = async (
    result: AgentToolResult,
    status: 'SUCCEEDED' | 'FAILED' | 'DENIED' | 'REQUIRES_APPROVAL',
    autoApproved?: boolean,
  ) => {
    try {
      await hooks.recordToolExecution?.({
        toolName: tool.name,
        executionClass,
        input: rawArgs,
        output: result,
        status,
        error: result.ok ? undefined : result.error,
        durationMs: Date.now() - started,
        autoApproved,
      });
    } catch {
      // Recording failures must not change the tool outcome; the caller audits separately.
    }
  };

  try {
    if (!hasPermission(ctx.grants, tool.permission)) {
      const result: AgentToolResult = {
        ok: false,
        code: 'PERMISSION_DENIED',
        error: `Your role does not include the "${tool.permission}" permission required for this action.`,
      };
      await record(result, 'DENIED');
      return result;
    }

    const parsed = tool.parameters.safeParse(rawArgs);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((i: { path: Array<string | number>; message: string }) => `${i.path.join('.') || 'input'}: ${i.message}`)
        .slice(0, 5)
        .join('; ');
      const result: AgentToolResult = {
        ok: false,
        code: 'VALIDATION_ERROR',
        error: `Invalid arguments for ${tool.name}: ${details}`,
      };
      await record(result, 'FAILED');
      return result;
    }
    const args = parsed.data as TArgs;

    let approvedAutomatically = false;
    if (!options.skipApprovalGate && executionClass !== 'A') {
      if (executionClass === 'C') {
        const approval = await createApproval(tool, args, actionType, ctx, hooks);
        const result: AgentToolResult = {
          ok: true,
          approvalRequestId: approval.id,
          data: {
            status: 'awaiting_human_approval',
            approvalRequestId: approval.id,
            message: `This action (class C) requires human approval. Approval request ${approval.id} was submitted and is pending.`,
          },
        };
        await record(result, 'REQUIRES_APPROVAL');
        return result;
      }
      // Class B: policy-controlled.
      const decided = hooks.simulatePolicy ? await hooks.simulatePolicy(actionType, extractAmount(args)) : 'REQUIRES_APPROVAL';
      if (decided !== 'AUTO') {
        const approval = await createApproval(tool, args, actionType, ctx, hooks);
        const result: AgentToolResult = {
          ok: true,
          approvalRequestId: approval.id,
          data: {
            status: 'awaiting_human_approval',
            approvalRequestId: approval.id,
            message: `This action needs approval under the current policy. Approval request ${approval.id} was submitted and is pending.`,
          },
        };
        await record(result, 'REQUIRES_APPROVAL');
        return result;
      }
      approvedAutomatically = true;
    }

    const result = await tool.execute(args, ctx);
    await record(result, result.ok ? 'SUCCEEDED' : 'FAILED', approvedAutomatically);
    return result;
  } catch (error) {
    const result: AgentToolResult = { ok: false, code: 'TOOL_ERROR', error: errorMessage(error) };
    await record(result, 'FAILED');
    return result;
  }
}

function extractAmount(args: unknown): string | undefined {
  const record = asRecord(args);
  const candidate = record.amount ?? record.total ?? record.value;
  if (typeof candidate === 'string' || typeof candidate === 'number') return String(candidate);
  return undefined;
}

async function createApproval<TArgs>(
  tool: AgentToolDefinition<TArgs>,
  args: TArgs,
  actionType: string,
  ctx: AgentToolContext,
  hooks: AgentRuntimeHooks,
): Promise<{ id: string; status: string }> {
  const argsRecord = asRecord(args);
  const described = tool.describeApproval?.(args, ctx);
  const request: ApprovalDraft = {
    actionType,
    title: described?.title ?? `Approve: ${tool.name.replace(/_/g, ' ')}`,
    description:
      described?.description ??
      `Yvonne (AI assistant) requested "${tool.name}" on behalf of the user. Review the details before approving.`,
    reason: described?.reason,
    amount: described?.amount ?? extractAmount(args),
    currency: described?.currency ?? ctx.baseCurrency,
    payload: described?.payload ?? argsRecord,
    evidence: described?.evidence,
  };
  return hooks.createApprovalRequest(request);
}

export function findTool(tools: AgentToolDefinition[], name: string): AgentToolDefinition | undefined {
  return tools.find((t) => t.name === name);
}

export function toExecuted(tool: AgentToolDefinition, input: unknown, result: AgentToolResult): ExecutedTool {
  return {
    toolName: tool.name,
    executionClass: tool.executionClass,
    input: asRecord(input),
    result,
  };
}
