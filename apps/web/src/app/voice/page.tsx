'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  VOICE_LANGUAGES,
  VOICE_OPTIONS,
  VOICE_STATE_LABELS,
  reduceVoiceState,
  type VoiceEvent,
  type VoiceState,
} from '@yvonne/voice';
import { apiGet, apiPost } from '../../lib/api';

interface TranscriptLine {
  role: 'user' | 'assistant' | 'system';
  text: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognition(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

interface VoiceToolsResponse {
  tools: string[];
  languages: Array<{ code: string; label: string; enabled: boolean }>;
  voices: Array<{ id: string; label: string }>;
  fallbackEnabled: boolean;
  realtimeConfigured: boolean;
}

export default function Voice() {
  const [state, dispatch] = useReducer(reduceVoiceState, 'DISCONNECTED' as VoiceState);
  const [language, setLanguage] = useState('en');
  const [voice, setVoice] = useState('marin');
  const [transcript, setTranscript] = useState<TranscriptLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'realtime' | 'fallback' | null>(null);

  const activeRef = useRef(false);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const emit = useCallback((event: VoiceEvent) => dispatch(event), []);
  const append = useCallback((line: TranscriptLine) => setTranscript((prev) => [...prev, line]), []);

  const cleanupMedia = useCallback(() => {
    activeRef.current = false;
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
  }, []);

  const stop = useCallback(() => {
    cleanupMedia();
    setMode(null);
    emit('DISCONNECT');
  }, [cleanupMedia, emit]);

  useEffect(() => {
    return () => cleanupMedia();
  }, [cleanupMedia]);

  useEffect(() => {
    apiGet<VoiceToolsResponse>('/voice/tools').catch(() => undefined);
  }, []);

  const runFallbackTurn = useCallback(
    async (text: string) => {
      if (!activeRef.current || !text.trim()) return;
      append({ role: 'user', text: text.trim() });
      emit('THINKING');
      try {
        const res = await apiPost<{
          reply: string;
          approvalRequestId: string | null;
        }>('/assistant/turn', { message: text.trim() });
        append({ role: 'assistant', text: res.data.reply });
        if (res.data.approvalRequestId) {
          emit('APPROVAL_REQUESTED');
          append({ role: 'system', text: 'This action requires human approval before it can be executed.' });
          emit('APPROVAL_RESOLVED');
        }
        if (!activeRef.current) return;
        emit('SPEAKING_STARTED');
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          const utterance = new SpeechSynthesisUtterance(res.data.reply);
          utterance.lang = language === 'sw' ? 'sw-TZ' : 'en-US';
          await new Promise<void>((resolve) => {
            utterance.onend = () => resolve();
            utterance.onerror = () => resolve();
            window.speechSynthesis.speak(utterance);
          });
        }
        emit('SPEAKING_ENDED');
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Voice turn failed');
        emit('ERROR');
      }
    },
    [append, emit, language],
  );

  const startFallback = useCallback(() => {
    const Ctor = getSpeechRecognition();
    if (!Ctor) {
      setError('Browser speech recognition is unavailable. Configure OpenAI Realtime for voice input.');
      emit('ERROR');
      return;
    }
    activeRef.current = true;
    setMode('fallback');
    emit('CONNECT');
    emit('CONNECTED');

    const recognition = new Ctor();
    recognition.lang = language === 'sw' ? 'sw-TZ' : 'en-US';
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const text = event.results[0]?.[0]?.transcript ?? '';
      void runFallbackTurn(text);
    };
    recognition.onerror = (event) => {
      if (event.error !== 'no-speech' && event.error !== 'aborted') {
        setError(`Microphone recognition error: ${event.error}`);
        emit('ERROR');
      }
    };
    recognition.onend = () => {
      if (activeRef.current) {
        try {
          recognition.start();
        } catch {
          // Browser may throttle restarts; user can press Start again.
        }
      }
    };
    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      setError('Could not start microphone recognition');
      emit('ERROR');
    }
  }, [emit, language, runFallbackTurn]);

  const startRealtime = useCallback(async () => {
    emit('CONNECT');
    setError(null);
    try {
      const res = await apiPost<{ ephemeralKey: string; realtimeSessionId: string | null }>('/voice/realtime-session', {
        language,
        voice,
        style: 'professional',
      });
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      activeRef.current = true;
      setMode('realtime');

      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      const channel = pc.createDataChannel('yvonne-events');
      channel.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as { type?: string; text?: string };
          if (msg.type === 'transcript' && msg.text) {
            append({ role: 'assistant', text: msg.text });
          } else if (msg.type === 'approval') {
            emit('APPROVAL_REQUESTED');
            append({ role: 'system', text: 'An action requires human approval.' });
            emit('APPROVAL_RESOLVED');
          }
        } catch {
          // Ignore non-JSON data-channel frames.
        }
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') emit('CONNECTED');
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          if (activeRef.current) {
            setError('Realtime connection lost');
            emit('ERROR');
          }
        }
      };
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const answerRes = await fetch(`https://api.openai.com/v1/realtime?model=${encodeURIComponent('gpt-realtime')}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${res.data.ephemeralKey}`,
          'Content-Type': 'application/sdp',
        },
        body: offer.sdp ?? '',
      });
      if (!answerRes.ok) {
        throw new Error(`Realtime SDP negotiation failed (${answerRes.status})`);
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: await answerRes.text() });
    } catch (e) {
      cleanupMedia();
      const message = e instanceof Error ? e.message : 'Could not start realtime voice';
      setError(message);
      emit('ERROR');
    }
  }, [append, cleanupMedia, emit, language, voice]);

  async function start() {
    setError(null);
    try {
      await apiPost('/voice/sessions', { language, voice, provider: 'realtime', mode: 'interactive' });
    } catch {
      // Session record is best-effort; real conversation flow still proceeds.
    }
    try {
      const tools = await apiGet<VoiceToolsResponse>('/voice/tools');
      if (tools.data.realtimeConfigured) {
        await startRealtime();
        return;
      }
    } catch {
      // Fall through to browser speech fallback.
    }
    if (getSpeechRecognition()) startFallback();
    else setError('No voice backend configured: set OPENAI_API_KEY or use a browser with SpeechRecognition.');
  }

  const isActive = state !== 'DISCONNECTED' && state !== 'ERROR';

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="text-2xl font-bold mb-4">Voice Workspace</h1>
      <div className="p-4 border rounded-lg space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <span className="text-sm text-gray-500">State</span>
            <div className="text-lg font-semibold" data-testid="voice-state">{VOICE_STATE_LABELS[state]}</div>
          </div>
          {mode && <span className="text-sm text-gray-500">Mode: {mode}</span>}
        </div>
        <div className="flex gap-3">
          <label className="text-sm">
            Language
            <select
              value={language}
              disabled={isActive}
              onChange={(e) => setLanguage(e.target.value)}
              className="ml-2 border rounded px-2 py-1"
            >
              {VOICE_LANGUAGES.filter((l) => l.enabled).map((l) => (
                <option key={l.code} value={l.code}>{l.nativeLabel} ({l.label})</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            Voice
            <select
              value={voice}
              disabled={isActive}
              onChange={(e) => setVoice(e.target.value)}
              className="ml-2 border rounded px-2 py-1"
            >
              {VOICE_OPTIONS.map((v) => (
                <option key={v.id} value={v.id}>{v.label}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex gap-2">
          {!isActive ? (
            <button onClick={start} className="px-4 py-2 bg-blue-600 text-white rounded-md">Start listening</button>
          ) : (
            <button onClick={stop} className="px-4 py-2 bg-red-600 text-white rounded-md">Disconnect</button>
          )}
        </div>
        {error && <p className="text-red-600 text-sm">{error}</p>}
        {state === 'WAITING_FOR_APPROVAL' && (
          <p className="text-amber-700 text-sm">Waiting for human approval — see the Approvals section.</p>
        )}
        <div>
          <h2 className="font-semibold mb-2">Transcript</h2>
          <div className="border rounded p-3 space-y-2 min-h-40">
            {transcript.length === 0 && <p className="text-gray-500">No transcript yet.</p>}
            {transcript.map((line, i) => (
              <div key={i} className={`text-sm ${line.role === 'user' ? 'font-medium' : ''}`}>
                <span className="text-gray-500 mr-2">{line.role.toUpperCase()}:</span>{line.text}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
