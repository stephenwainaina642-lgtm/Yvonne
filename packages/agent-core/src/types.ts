import type { ExecutionClass, Permission } from '@yvonne/permissions';
import type { ZodTypeAny } from 'zod';

export type ToolExecutionStatus = 'SUCCEEDED' | 'FAILED' | 'DENIED' | 'REQUIRES_APPROVAL';

export interface AgentToolContext {
  organizationId: string;
  businessId: string;
  businessName: string;
  userId: string;
  actorType: 'USER' | 'AGENT' | 'SYSTEM' | 'API_TOKEN';
  /** Effective permission grants of the acting user (resolved server-side). */
  grants: readonly string[];
  baseCurrency: string;
  channel: 'TEXT' | 'VOICE';
  today: string; // YYYY-MM-DD
  sessionId?: string;
  runId?: string;
}

export interface AgentToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  code?: string;
  approvalRequestId?: string;
}

export interface ApprovalDraft {
  actionType: string;
  title: string;
  description: string;
  reason?: string;
  amount?: string;
  currency?: string;
  payload: Record<string, unknown>;
  evidence?: Record<string, unknown>;
}

export interface AgentToolDefinition<TArgs = any> {
  name: string;
  description: string;
  executionClass: ExecutionClass;
  /** Approval action type; defaults to the tool name. */
  actionType?: string;
  permission: Permission | string;
  parameters: ZodTypeAny;
  /** Performs the action. Read tools never mutate; write tools are guarded by the runtime. */
  execute(args: TArgs, ctx: AgentToolContext): Promise<AgentToolResult>;
  /** Build the human approval request when human approval is required. */
  describeApproval?(args: TArgs, ctx: AgentToolContext): Omit<ApprovalDraft, 'actionType' | 'payload'> & {
    payload?: Record<string, unknown>;
  };
  /** Render a grounded, human-readable answer from successful tool data. */
  formatResult?(data: unknown, ctx: AgentToolContext): string;
}

export interface ToolExecutionRecord {
  toolName: string;
  executionClass: ExecutionClass;
  input: Record<string, unknown>;
  output: unknown;
  status: ToolExecutionStatus;
  error?: string;
  durationMs: number;
  autoApproved?: boolean;
}

export interface AgentRuntimeHooks {
  createApprovalRequest(request: ApprovalDraft): Promise<{ id: string; status: string }>;
  simulatePolicy?(actionType: string, amount?: string): 'AUTO' | 'REQUIRES_APPROVAL' | Promise<'AUTO' | 'REQUIRES_APPROVAL'>;
  recordToolExecution?(record: ToolExecutionRecord): Promise<void>;
}

export interface ExecutedTool {
  toolName: string;
  executionClass: ExecutionClass;
  input: Record<string, unknown>;
  result: AgentToolResult;
}

export interface AgentChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export type AgentEngine = 'llm' | 'deterministic';

export interface RunAgentParams {
  /** Language model. When omitted (or `fallbackOnly`), the deterministic engine answers. */
  model?: unknown;
  system: string;
  messages: AgentChatMessage[];
  tools: AgentToolDefinition[];
  ctx: AgentToolContext;
  hooks: AgentRuntimeHooks;
  maxSteps?: number;
  /** Prefer the deterministic engine (e.g. VOICE fallback or AI disabled). */
  deterministicOnly?: boolean;
  onToolExecuted?: (execution: ExecutedTool) => void;
}

export interface AgentStepUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface RunAgentResult {
  reply: string;
  engine: AgentEngine;
  modelId?: string;
  steps: number;
  usage?: AgentStepUsage;
  toolExecutions: ExecutedTool[];
  approvalRequestId?: string | null;
  /** Human-readable note when the LLM failed and the deterministic engine answered instead. */
  degradedReason?: string;
}
