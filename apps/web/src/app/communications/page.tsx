'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

type EmailAccount = { id: string; provider: string; emailAddress: string; status: string; lastSyncedAt?: string | null };
type Draft = { id: string; subject: string; draftStatus: string; toAddresses: string[]; createdAt: string };

export default function CommunicationsPage() {
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function load() {
    try {
      const [a, d] = await Promise.all([apiGet<EmailAccount[]>('/communications/email-accounts'), apiGet<Draft[]>('/communications/drafts')]);
      setAccounts(Array.isArray(a.data) ? a.data : []);
      setDrafts(Array.isArray(d.data) ? d.data : []);
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed to load'); }
  }
  useEffect(() => { void load(); }, []);

  async function sync(id: string) {
    setBusy(id); setError(null);
    try { await apiPost(`/communications/email-accounts/${id}/sync`, {}); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Sync failed'); }
    finally { setBusy(null); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Communications</h1>
      <p className="text-sm text-gray-600 mb-4">Gmail/Outlook accounts, drafts, and inbox sync. Sending is approval-gated.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <h2 className="font-semibold mb-2">Email accounts</h2>
      <div className="space-y-2 mb-6">
        {accounts.map((a) => (
          <div key={a.id} className="border rounded bg-white p-3 flex items-center justify-between">
            <div><div className="font-medium">{a.emailAddress}</div><div className="text-sm text-gray-600">{a.provider} · {a.status}{a.lastSyncedAt ? ` · synced ${new Date(a.lastSyncedAt).toLocaleString()}` : ''}</div></div>
            <button disabled={busy === a.id} onClick={() => void sync(a.id)} className="px-3 py-1.5 border rounded text-sm disabled:opacity-50">{busy === a.id ? 'Syncing…' : 'Sync'}</button>
          </div>
        ))}
        {accounts.length === 0 && <p className="text-gray-500 text-sm">No email accounts connected.</p>}
      </div>
      <h2 className="font-semibold mb-2">Drafts</h2>
      <div className="space-y-2">
        {drafts.map((d) => (
          <div key={d.id} className="border rounded bg-white p-3"><div className="font-medium">{d.subject}</div><div className="text-sm text-gray-600">To: {d.toAddresses.join(', ')} · {d.draftStatus}</div></div>
        ))}
        {drafts.length === 0 && <p className="text-gray-500 text-sm">No drafts.</p>}
      </div>
    </div>
  );
}
