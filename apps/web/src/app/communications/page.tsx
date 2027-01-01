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
  const [accountId, setAccountId] = useState('');
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);

  async function load() {
    try {
      const [a, d] = await Promise.all([apiGet<EmailAccount[]>('/communications/email-accounts'), apiGet<Draft[]>('/communications/drafts')]);
      const accs = Array.isArray(a.data) ? a.data : [];
      setAccounts(accs);
      setDrafts(Array.isArray(d.data) ? d.data : []);
      if (!accountId && accs[0]?.id) setAccountId(accs[0].id);
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed to load'); }
  }
  useEffect(() => { void load(); }, []);

  async function sync(id: string) {
    setBusy(id); setError(null);
    try { await apiPost(`/communications/email-accounts/${id}/sync`, {}); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Sync failed'); }
    finally { setBusy(null); }
  }

  async function createDraft(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      await apiPost('/communications/drafts', { emailAccountId: accountId, toAddresses: [to], subject, bodyText: body });
      setTo(''); setSubject(''); setBody('');
      await load();
    } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  async function sendDraft(id: string) {
    setBusy(id); setError(null);
    try { await apiPost(`/communications/messages/${id}/send`, {}); await load(); }
    catch (e: any) { setError(e.message); } finally { setBusy(null); }
  }

  async function classifyDraft(id: string) {
    setBusy(id); setError(null);
    try { await apiPost(`/communications/messages/${id}/classify`, {}); await load(); }
    catch (e: any) { setError(e.message); } finally { setBusy(null); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Communications</h1>
      <p className="text-sm text-gray-600 mb-4">Gmail/Outlook accounts, drafts, and inbox sync. Sending is approval-gated.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="flex items-center justify-between mb-2">
        <h2 className="font-semibold">Email accounts</h2>
        <div className="flex gap-2">
          <button onClick={async () => { try { const r = await apiGet<{url:string}>(`/communications/oauth/gmail/start`); window.location.href = (r.data as any).url; } catch(e:any){ setError(e.message);} }} className="px-3 py-1.5 border rounded text-sm">Connect Gmail</button>
          <button onClick={async () => { try { const r = await apiGet<{url:string}>(`/communications/oauth/outlook/start`); window.location.href = (r.data as any).url; } catch(e:any){ setError(e.message);} }} className="px-3 py-1.5 border rounded text-sm">Connect Outlook</button>
        </div>
      </div>
      <div className="space-y-2 mb-6">
        {accounts.map((a) => (
          <div key={a.id} className="border rounded bg-white p-3 flex items-center justify-between">
            <div><div className="font-medium">{a.emailAddress}</div><div className="text-sm text-gray-600">{a.provider} · {a.status}{a.lastSyncedAt ? ` · synced ${new Date(a.lastSyncedAt).toLocaleString()}` : ''}</div></div>
            <button disabled={busy === a.id} onClick={() => void sync(a.id)} className="px-3 py-1.5 border rounded text-sm disabled:opacity-50">{busy === a.id ? 'Syncing…' : 'Sync'}</button>
          </div>
        ))}
        {accounts.length === 0 && <p className="text-gray-500 text-sm">No email accounts connected.</p>}
      </div>

      <h2 className="font-semibold mb-2">Compose draft</h2>
      <form onSubmit={createDraft} className="border rounded bg-white p-4 mb-6 grid gap-3">
        <label className="text-sm">From account<select className="border rounded px-3 py-2 w-full" value={accountId} onChange={(e)=>setAccountId(e.target.value)} required><option value="">Select account</option>{accounts.map((a)=><option key={a.id} value={a.id}>{a.emailAddress} ({a.provider})</option>)}</select></label>
        <input className="border rounded px-3 py-2" placeholder="To (email)" value={to} onChange={(e)=>setTo(e.target.value)} required />
        <input className="border rounded px-3 py-2" placeholder="Subject" value={subject} onChange={(e)=>setSubject(e.target.value)} required />
        <textarea className="border rounded px-3 py-2 min-h-28" placeholder="Message body" value={body} onChange={(e)=>setBody(e.target.value)} required />
        <div><button disabled={saving || !accountId} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Save draft'}</button></div>
      </form>

      <h2 className="font-semibold mb-2">Drafts</h2>
      <div className="space-y-2">
        {drafts.map((d) => (
          <div key={d.id} className="border rounded bg-white p-3 flex items-center justify-between gap-4">
            <div><div className="font-medium">{d.subject}</div><div className="text-sm text-gray-600">To: {d.toAddresses.join(', ')} · {d.draftStatus}</div></div>
            <div className="flex gap-2">
              <button disabled={busy===d.id} onClick={() => void classifyDraft(d.id)} className="px-2 py-1 border rounded text-xs">Classify</button>
              <button disabled={busy===d.id} onClick={() => void sendDraft(d.id)} className="px-2 py-1 border rounded text-xs">Send</button>
            </div>
          </div>
        ))}
        {drafts.length === 0 && <p className="text-gray-500 text-sm">No drafts.</p>}
      </div>
    </div>
  );
}
