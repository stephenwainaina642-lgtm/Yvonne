'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

export default function TaxPage() {
  const [rates, setRates] = useState<any[]>([]);
  const [returns_, setReturns] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [code, setCode] = useState('VAT16');
  const [name, setName] = useState('VAT 16%');
  const [rate, setRate] = useState('0.16');
  const [taxType, setTaxType] = useState('VAT');
  async function load() {
    try {
      const [r1, r2, r3] = await Promise.all([apiGet<any[]>('/tax/rates'), apiGet<any[]>('/tax/returns'), apiGet<any[]>('/tax/compliance-tasks').catch(()=>({data:[]} as any))]);
      setRates(Array.isArray(r1.data) ? r1.data : []); setReturns(Array.isArray(r2.data) ? r2.data : []); setTasks(Array.isArray(r3.data) ? r3.data : []);
    } catch (e:any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);

  async function createRate(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      await (await import('../../lib/api')).apiPost('/tax/rates', { jurisdictionCode: 'KE', code, name, rate, taxType, effectiveFrom: '2027-01-01' });
      await load();
    } catch (e:any) { setError(e.message); } finally { setSaving(false); }
  }
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Tax</h1>
      <p className="text-sm text-gray-600 mb-4">Kenya tax modules (VAT/PAYE) are initial and should be reviewed before filing. No figures are fabricated.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <h2 className="font-semibold mb-2">Add tax rate</h2>
      <form onSubmit={createRate} className="border rounded bg-white p-4 mb-4 grid gap-3 md:grid-cols-5">
        <input className="border rounded px-3 py-2" value={code} onChange={(e)=>setCode(e.target.value)} placeholder="Code" required />
        <input className="border rounded px-3 py-2" value={name} onChange={(e)=>setName(e.target.value)} placeholder="Name" required />
        <input className="border rounded px-3 py-2" value={rate} onChange={(e)=>setRate(e.target.value)} placeholder="Rate (e.g. 0.16)" required />
        <input className="border rounded px-3 py-2" value={taxType} onChange={(e)=>setTaxType(e.target.value)} placeholder="Type" required />
        <button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Add rate'}</button>
      </form>
      <h2 className="font-semibold mb-2">Tax rates</h2>
      <div className="border rounded bg-white mb-6 overflow-hidden"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Type</th><th className="p-2">Rate</th><th className="p-2">Active</th></tr></thead><tbody>{rates.map((r:any)=>(<tr key={r.id} className="border-t"><td className="p-2">{r.name}</td><td className="p-2">{r.type}</td><td className="p-2">{String(r.rate)}</td><td className="p-2">{r.isActive ? 'Yes' : 'No'}</td></tr>))}</tbody></table>{rates.length===0 && <p className="p-4 text-gray-500">No tax rates.</p>}</div>
      <h2 className="font-semibold mb-2">Tax returns</h2>
      <div className="border rounded bg-white mb-6 overflow-hidden"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Type</th><th className="p-2">Period</th><th className="p-2">Status</th></tr></thead><tbody>{returns_.map((r:any)=>(<tr key={r.id} className="border-t"><td className="p-2">{r.type}</td><td className="p-2">{String(r.periodStart ?? '').slice(0,10)} - {String(r.periodEnd ?? '').slice(0,10)}</td><td className="p-2">{r.status}</td></tr>))}</tbody></table>{returns_.length===0 && <p className="p-4 text-gray-500">No tax returns.</p>}</div>
      <h2 className="font-semibold mb-2">Compliance tasks</h2>
      <div className="border rounded bg-white overflow-hidden"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Title</th><th className="p-2">Due</th><th className="p-2">Status</th></tr></thead><tbody>{tasks.map((t:any)=>(<tr key={t.id} className="border-t"><td className="p-2">{t.title ?? t.name ?? t.type ?? '-'}</td><td className="p-2">{t.dueDate ? String(t.dueDate).slice(0,10) : '-'}</td><td className="p-2">{t.status ?? '-'}</td></tr>))}</tbody></table>{tasks.length===0 && <p className="p-4 text-gray-500">No compliance tasks.</p>}</div>
    </div>
  );
}
