'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

export default function BankingPage() {
  const [accounts, setAccounts] = useState<any[]>([]);
  const [glAccounts, setGlAccounts] = useState<any[]>([]);
  const [txns, setTxns] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [bankName, setBankName] = useState('');
  const [masked, setMasked] = useState('');
  const [currency, setCurrency] = useState('KES');
  const [glAccountId, setGlAccountId] = useState('');
  const [importAccountId, setImportAccountId] = useState('');
  const [importJson, setImportJson] = useState('[{"date":"2027-01-01","description":"Sample","amount":1000,"reference":"REF1"}]');

  async function load() {
    try {
      const [a, t, g] = await Promise.all([apiGet<any[]>('/banking/accounts'), apiGet<any[]>('/banking/transactions'), apiGet<any>('/businesses/accounts')]);
      setAccounts(Array.isArray(a.data) ? a.data : []);
      setTxns(Array.isArray(t.data) ? t.data : []);
      const all = Array.isArray(g.data) ? g.data : (g.data as any)?.accounts ?? [];
      const cash = all.filter((x:any)=>x.type==='ASSET');
      setGlAccounts(cash);
      if (!glAccountId && cash[0]?.id) setGlAccountId(cash[0].id);
      if (!importAccountId && (Array.isArray(a.data) ? a.data[0]?.id : undefined)) setImportAccountId(a.data[0].id);
    } catch (e:any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      await apiPost('/banking/accounts', { name, bankName, accountNumberMasked: masked, currency, glAccountId, openingBalance: 0 });
      setName(''); setBankName(''); setMasked('');
      await load();
    } catch (e:any) { setError(e.message); } finally { setSaving(false); }
  }

  async function setTxnStatus(id: string, status: string) {
    setSaving(true); setError(null);
    try { await fetch((await import('../../lib/api')).getBaseUrl() + `/banking/transactions/${id}`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json', ...(typeof window !== 'undefined' && localStorage.getItem('yvonne_csrf') ? { 'x-csrf-token': localStorage.getItem('yvonne_csrf') as string } : {}), ...(typeof window !== 'undefined' && localStorage.getItem('yvonne_session') ? { Authorization: `Bearer ${localStorage.getItem('yvonne_session')}` } : {}) }, body: JSON.stringify({ status }) }).then(async (r)=>{ const b=await r.json().catch(()=>({})); if(!r.ok) throw new Error(b?.error?.message || 'Update failed'); }); await load(); }
    catch (e:any) { setError(e.message); } finally { setSaving(false); }
  }

  async function importRows(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      const rows = JSON.parse(importJson);
      await apiPost(`/banking/accounts/${importAccountId}/import`, { rows });
      await load();
    } catch (e:any) { setError(e.message); } finally { setSaving(false); }
  }

  async function matchJournal(id: string) {
    const journalId = window.prompt('Journal entry ID to match (leave blank to clear):');
    if (journalId === null) return;
    setSaving(true); setError(null);
    try {
      const body = { matchedJournalEntryId: journalId.trim() || null, status: journalId.trim() ? 'MATCHED' : 'UNMATCHED' };
      await fetch((await import('../../lib/api')).getBaseUrl() + `/banking/transactions/${id}`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json', ...(typeof window !== 'undefined' && localStorage.getItem('yvonne_csrf') ? { 'x-csrf-token': localStorage.getItem('yvonne_csrf') as string } : {}), ...(typeof window !== 'undefined' && localStorage.getItem('yvonne_session') ? { Authorization: `Bearer ${localStorage.getItem('yvonne_session')}` } : {}) }, body: JSON.stringify(body) }).then(async (r)=>{ const b=await r.json().catch(()=>({})); if(!r.ok) throw new Error(b?.error?.message || 'Update failed'); });
      await load();
    } catch (e:any) { setError(e.message); } finally { setSaving(false); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Banking</h1>
      <p className="text-sm text-gray-600 mb-4">Bank accounts and imported transactions. No balances/transactions are fabricated; reconciliation UI is not yet implemented.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <h2 className="font-semibold mb-2">Add bank account</h2>
      <form onSubmit={create} className="border rounded bg-white p-4 mb-6 grid gap-3 md:grid-cols-3">
        <input className="border rounded px-3 py-2" placeholder="Account name *" value={name} onChange={(e)=>setName(e.target.value)} required />
        <input className="border rounded px-3 py-2" placeholder="Bank name *" value={bankName} onChange={(e)=>setBankName(e.target.value)} required />
        <input className="border rounded px-3 py-2" placeholder="Masked number (e.g. ****1234) *" value={masked} onChange={(e)=>setMasked(e.target.value)} required />
        <input className="border rounded px-3 py-2" placeholder="Currency" value={currency} onChange={(e)=>setCurrency(e.target.value)} />
        <label className="text-sm md:col-span-2">GL account (asset)<select className="border rounded px-3 py-2 w-full" value={glAccountId} onChange={(e)=>setGlAccountId(e.target.value)} required><option value="">Select GL account</option>{glAccounts.map((a:any)=><option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}</select></label>
        <div className="md:col-span-3"><button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Add bank account'}</button></div>
      </form>

      <h2 className="font-semibold mb-2">Import transactions (JSON rows)</h2>
      <form onSubmit={importRows} className="border rounded bg-white p-4 mb-6 grid gap-3">
        <label className="text-sm">Bank account<select className="border rounded px-3 py-2 w-full" value={importAccountId} onChange={(e)=>setImportAccountId(e.target.value)} required><option value="">Select bank account</option>{accounts.map((a:any)=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="text-sm">Rows JSON<textarea className="border rounded px-3 py-2 w-full min-h-28 font-mono text-xs" value={importJson} onChange={(e)=>setImportJson(e.target.value)} /></label>
        <div><button disabled={saving || !importAccountId} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Importing…' : 'Import'}</button></div>
      </form>

      <h2 className="font-semibold mb-2">Accounts</h2>
      <div className="border rounded bg-white overflow-hidden mb-6"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Bank</th><th className="p-2">Currency</th><th className="p-2">Active</th></tr></thead>
        <tbody>{accounts.map((a:any)=>(<tr key={a.id} className="border-t"><td className="p-2">{a.name}</td><td className="p-2">{a.bankName}</td><td className="p-2">{a.currency}</td><td className="p-2">{a.isActive ? 'Yes' : 'No'}</td></tr>))}</tbody></table>{accounts.length===0 && <p className="p-4 text-gray-500">No bank accounts.</p>}</div>
      <h2 className="font-semibold mb-2">Recent transactions</h2>
      <div className="border rounded bg-white overflow-hidden"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Date</th><th className="p-2">Account</th><th className="p-2">Description</th><th className="p-2">Amount</th><th className="p-2">Status</th><th className="p-2">Action</th></tr></thead>
        <tbody>{txns.map((t:any)=>(<tr key={t.id} className="border-t"><td className="p-2">{String(t.date).slice(0,10)}</td><td className="p-2">{t.bankAccount?.name ?? '-'}</td><td className="p-2">{t.description}</td><td className="p-2">{String(t.amount)} {t.currency}</td><td className="p-2">{t.status}{t.matchedJournalEntryId ? ` (JE ${String(t.matchedJournalEntryId).slice(0,8)})` : ''}</td><td className="p-2 flex gap-2">{t.status !== 'MATCHED' && <button disabled={saving} onClick={()=>void setTxnStatus(t.id,'MATCHED')} className="px-2 py-1 border rounded text-xs">Match</button>}{t.status !== 'RECONCILED' && <button disabled={saving} onClick={()=>void setTxnStatus(t.id,'RECONCILED')} className="px-2 py-1 border rounded text-xs">Reconcile</button>}<button disabled={saving} onClick={()=>void matchJournal(t.id)} className="px-2 py-1 border rounded text-xs">Match JE</button></td></tr>))}</tbody></table>{txns.length===0 && <p className="p-4 text-gray-500">No bank transactions.</p>}</div>
    </div>
  );
}
