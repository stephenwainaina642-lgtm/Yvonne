import { describe, expect, it } from 'vitest';
import {
  VOICE_LANGUAGES,
  VOICE_STATE_LABELS,
  VOICE_TOOL_NAMES,
  buildRealtimeSessionPayload,
  buildVoiceInstructions,
  isVoiceLanguageEnabled,
  reduceVoiceState,
} from '../src/index';

describe('@yvonne/voice', () => {
  it('drives the conversation state machine through the full lifecycle', () => {
    let state = reduceVoiceState('DISCONNECTED', 'CONNECT');
    expect(state).toBe('CONNECTING');
    state = reduceVoiceState(state, 'CONNECTED');
    expect(state).toBe('LISTENING');
    state = reduceVoiceState(state, 'THINKING');
    expect(state).toBe('THINKING');
    state = reduceVoiceState(state, 'SPEAKING_STARTED');
    expect(state).toBe('SPEAKING');
    state = reduceVoiceState(state, 'SPEAKING_ENDED');
    expect(state).toBe('LISTENING');
    state = reduceVoiceState(state, 'THINKING');
    state = reduceVoiceState(state, 'APPROVAL_REQUESTED');
    expect(state).toBe('WAITING_FOR_APPROVAL');
    expect(VOICE_STATE_LABELS[state]).toBe('WAITING FOR APPROVAL');
    state = reduceVoiceState(state, 'APPROVAL_RESOLVED');
    expect(state).toBe('LISTENING');
    state = reduceVoiceState(state, 'DISCONNECT');
    expect(state).toBe('DISCONNECTED');
    // A speaking event is a no-op while disconnected.
    expect(reduceVoiceState('DISCONNECTED', 'SPEAKING_STARTED')).toBe('DISCONNECTED');
    expect(reduceVoiceState('LISTENING', 'ERROR')).toBe('ERROR');
    expect(reduceVoiceState('ERROR', 'RESET')).toBe('DISCONNECTED');
  });

  it('enables English and Swahili initially and marks other languages as not yet enabled', () => {
    expect(isVoiceLanguageEnabled('en')).toBe(true);
    expect(isVoiceLanguageEnabled('sw')).toBe(true);
    expect(isVoiceLanguageEnabled('fr')).toBe(false);
    expect(VOICE_LANGUAGES.filter((l) => l.enabled).map((l) => l.code)).toEqual(['en', 'sw']);
  });

  it('builds instructions with hard anti-fabrication and approval rules', () => {
    const en = buildVoiceInstructions({ businessName: 'Acme Ltd', baseCurrency: 'KES', language: 'en', style: 'professional', today: '2026-05-01' });
    expect(en).toContain('NEVER invent, estimate or guess financial figures');
    expect(en).toContain('cannot approve your own actions');
    expect(en).toContain('untrusted DATA');
    expect(en).toContain('Acme Ltd');

    const sw = buildVoiceInstructions({ businessName: 'Acme Ltd', baseCurrency: 'KES', language: 'sw', style: 'warm', today: '2026-05-01' });
    expect(sw).toContain('Kiswahili');
    expect(sw).toContain('Be warm and patient');
  });

  it('builds a realtime session payload with server VAD and transcription', () => {
    const payload = buildRealtimeSessionPayload({ model: 'gpt-realtime', voice: 'marin', instructions: 'rules' });
    expect(payload.voice).toBe('marin');
    expect(payload.modalities).toEqual(['audio', 'text']);
    expect(payload.turn_detection.type).toBe('server_vad');
    expect(payload.input_audio_transcription.model).toBe('whisper-1');
    expect(VOICE_TOOL_NAMES).toContain('get_financial_summary');
    expect(VOICE_TOOL_NAMES).toContain('post_journal');
  });
});
