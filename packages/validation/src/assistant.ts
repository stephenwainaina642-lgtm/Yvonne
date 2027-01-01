import { z } from 'zod';
import { idSchema } from './common';

export const createAgentSessionSchema = z.object({
  title: z.string().trim().min(1).max(140).optional(),
  channel: z.enum(['TEXT', 'VOICE']).default('TEXT'),
});

export const assistantMessageSchema = z.object({
  content: z.string().trim().min(1).max(8000),
  channel: z.enum(['TEXT', 'VOICE']).default('TEXT'),
});

export const voiceSessionSchema = z.object({
  language: z.enum(['en', 'sw', 'fr', 'es', 'de', 'ar', 'pt']).default('en'),
  voice: z.string().trim().min(2).max(40).optional(),
  style: z.enum(['professional', 'warm', 'concise']).default('professional'),
});

export const voiceToolCallSchema = z.object({
  toolName: z.string().trim().min(1).max(80),
  arguments: z.record(z.unknown()).default({}),
  sessionId: idSchema.optional(),
});

export const emailDraftSchema = z.object({
  to: z.string().trim().email().max(254),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10000),
  replyToMessageId: idSchema.optional(),
});
