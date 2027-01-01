'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

interface VoiceSession {
  id: string;
  provider: string;
  mode: string;
  language: string;
  status: string;
}


export default function Voice() {
  const [sessions, setSessions] = useState<VoiceSession[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      const res = await apiGet<VoiceSession[]>('/voice/sessions');
      setSessions(res.data);
    } catch {
      // Ignore load errors; session list is best-effort.
    }
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  async function createSession() {
    setError(null);
    try {
      await apiPost('/voice/sessions', {});
      await loadSessions();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create voice session');
    }
  }

  async function endSession(id: string) {
    setError(null);
    try {
      await apiPost(`/voice/sessions/${id}/end`, {});
      await loadSessions();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to end voice session');
    }
  }

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="text-2xl font-bold mb-4">Voice Workspace</h1>
      <div className="space-y-4">
        <button onClick={createSession} className="px-4 py-2 bg-blue-600 text-white rounded-md">Start voice session</button>
        {error && <p className="text-red-600 text-sm">{error}</p>}
        <div>
          <h2 className="font-semibold mb-2">Sessions</h2>
          {sessions.length === 0 && <p className="text-gray-500">No voice sessions yet.</p>}
          {sessions.map((s) => (
            <div key={s.id} className="flex items-center justify-between p-2 border rounded-md mb-2">
              <span>{s.id}</span>
              <span className="text-sm text-gray-500">{s.provider}/{s.mode} ({s.language})</span>
              {s.status === 'ACTIVE' && (
                <button onClick={() => endSession(s.id)} className="px-2 py-1 bg-gray-200 rounded-md text-sm">End</button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
