'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

type Journal = { id: string; entryNumber?: string | null; date: string; description: string; status: string; totalDebit?: string | number; totalCredit?: string | number; currency?: string };
type Account = { id: string; code: string; name: string; type: string };

type Period = { id: string; name: string; status: string; startDate: string; endDate: string };

export default function JournalsPage() {
  const [items, setItems] = useState<Journal[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState('');
  const [debitAccountId, setDebitAccountId] = useState('');
  const [creditAccountId, setCreditAccountId] = useState('');
  const [amount, setAmount] = useState('0');

  async function load() {
    try {
      const [j, a, p] = await Promise.all([
        apiGet<{ journals: Journal[] } | Journal[]>('/businesses/journals'),
        apiGet<any>('/businesses/accounts'),
        apiGet<any>('/businesses/periods').catch(() => ({ data: { periods: [] } })),
      ]);
      const d = j.data as any;
      setItems(Array.isArray(d) ? d : d.journals ?? []);
      const ad = a.data as any;
      const accs = Array.isArray(ad) ? ad : ad.accounts ?? [];
      setAccounts(accs);
      if (!debitAccountId && accs[0]?.id) setDebitAccountId(accs[0].id);
      if (!creditAccountId && accs[1]?.id) setCreditAccountId(accs[1].id);
      const pd = p.data as any;
      setPeriods(Array.isArray(pd) ? pd : pd?.periods ?? []);
    } catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      await apiPost('/businesses/journals', {
        date,
        description,
        lines: [
          { accountId: debitAccountId, debit: amount, credit: 0 },
          { accountId: creditAccountId, debit: 0, credit: amount },
        ],
      });
      setDescription(''); setAmount('0');
      await load();
    } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  async function postJournal(id: string) {
    setBusy(id); setError(null);
    try { await apiPost(`/businesses/journals/${id}/post`, {}); await load(); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  }

  async function closePeriod(id: string) {
    setBusy(id); setError(null);
    try { await apiPost(`/businesses/periods/${id}/close`, {}); await load(); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  }

  async function reopenPeriod(id: string) {
    setBusy(id); setError(null);
    try { await apiPost(`/businesses/periods/${id}/reopen`, {}); await load(); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Journals</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}

      <h2 className="font-semibold mb-2">Accounting periods</h2>
      <div className="border rounded bg-white overflow-hidden mb-6">
        <table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Range</th><th className="p-2">Status</th><th className="p-2">Action</th></tr></thead>
          <tbody>{periods.map((p)=>(<tr key={p.id} className="border-t"><td className="p-2">{p.name}</td><td className="p-2">{String(p.startDate).slice(0,10)} - {String(p.endDate).slice(0,10)}</td><td className="p-2">{p.status}</td><td className="p-2 flex gap-2">{p.status === 'OPEN' && <button disabled={busy===p.id} onClick={()=>void closePeriod(p.id)} className="px-2 py-1 border rounded text-xs">Close</button>}{p.status === 'CLOSED' && <button disabled={busy===p.id} onClick={()=>void reopenPeriod(p.id)} className="px-2 py-1 border rounded text-xs">Reopen</button>}</td></tr>))}</tbody>
        </table>
        {periods.length === 0 && <p className="p-4 text-gray-500">No periods.</p>}
      </div>
      <form onSubmit={create} className="border rounded bg-white p-4 mb-4 grid gap-3 md:grid-cols-2">
        <label className="text-sm">Date<input type="date" className="border rounded px-3 py-2 w-full" value={date} onChange={(e)=>setDate(e.target.value)} required /></label>
        <label className="text-sm">Description<input className="border rounded px-3 py-2 w-full" value={description} onChange={(e)=>setDescription(e.target.value)} required placeholder="e.g. Office supplies" /></label>
        <label className="text-sm">Debit account<select className="border rounded px-3 py-2 w-full" value={debitAccountId} onChange={(e)=>setDebitAccountId(e.target.value)} required><option value="">Select account</option>{accounts.map((a)=><option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}</select></label>
        <label className="text-sm">Credit account<select className="border rounded px-3 py-2 w-full" value={creditAccountId} onChange={(e)=>setCreditAccountId(e.target.value)} required><option value="">Select account</option>{accounts.map((a)=><option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}</select></label>
        <label className="text-sm">Amount<input className="border rounded px-3 py-2 w-full" value={amount} onChange={(e)=>setAmount(e.target.value)} required /></label>
        <div className="flex items-end"><button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Create draft journal'}</button></div>
      </form>
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left"><tr><th className="p-2">No.</th><th className="p-2">Date</th><th className="p-2">Description</th><th className="p-2">Status</th><th className="p-2">Total</th><th className="p-2">Action</th></tr></thead>
          <tbody>{items.map((j) => (<tr key={j.id} className="border-t"><td className="p-2 font-mono">{j.entryNumber ?? j.id.slice(0, 8)}</td><td className="p-2">{String(j.date).slice(0, 10)}</td><td className="p-2">{j.description}</td><td className="p-2">{j.status}</td><td className="p-2">{j.totalDebit ?? ''} {j.currency ?? ''}</td><td className="p-2">{j.status === 'DRAFT' && <button disabled={busy===j.id} onClick={() => void postJournal(j.id)} className="px-2 py-1 border rounded text-xs disabled:opacity-50">{busy===j.id ? 'Posting…' : 'Post'}</button>}</td></tr>))}</tbody>
        </table>
        {items.length === 0 && !error && <p className="p-4 text-gray-500">No journal entries.</p>}
      </div>
    </div>
  );
}
