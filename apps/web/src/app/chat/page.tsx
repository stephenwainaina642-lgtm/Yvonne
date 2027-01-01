'use client';

import { useState } from 'react';
import { apiPost } from '../../lib/api';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}


export default function Chat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    setMessages((prev) => [...prev, { role: 'user', content: text }]);
    setInput('');
    try {
      const res = await apiPost<{ reply: string; engine: string; approvalRequestId: string | null; runId: string }>('/assistant/turn', { message: text });
      setMessages((prev) => [...prev, { role: 'assistant', content: res.data.reply }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="text-2xl font-bold mb-4">Yvonne Assistant</h1>
      <div className="border rounded-lg p-4 space-y-3 min-h-64">
        {messages.length === 0 && <p className="text-gray-500">Ask Yvonne anything about your business.</p>}
        {messages.map((m, i) => (
          <div key={i} className={`p-2 rounded-md ${m.role === 'user' ? 'bg-blue-100 dark:bg-blue-900' : 'bg-gray-100 dark:bg-gray-800'}`}>
            {m.content}
          </div>
        ))}
      </div>
      <div className="mt-4 flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
          placeholder="Type a message..."
          className="flex-1 px-3 py-2 border rounded-md"
        />
        <button onClick={send} disabled={busy || !input.trim()} className="px-4 py-2 bg-blue-600 text-white rounded-md disabled:opacity-50">
          Send
        </button>
      </div>
      {error && <p className="text-red-600 text-sm mt-2">{error}</p>}
    </div>
  );
}
