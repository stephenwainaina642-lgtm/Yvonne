'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

type Account = { id: string; code: string; name: string; type: string; subtype?: string | null; isActive: boolean; normalBalance: string };

const TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'] as const;

export default function AccountsPage() {
  const [items, setItems] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [type, setType] = useState<(typeof TYPES)[number]>('ASSET');
  const [saving, setSaving] = useState(false);

  async function load() {
    try { const r = await apiGet<Account[]>('/businesses/accounts'); setItems(Array.isArray(r.data) ? r.data : []); }
    catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      await apiPost('/businesses/accounts', { code, name, type });
      setCode(''); setName(''); setType('ASSET');
      await load();
    } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Chart of Accounts</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <form onSubmit={create} className="border rounded bg-white p-4 mb-4 grid gap-3 md:grid-cols-4">
        <input className="border rounded px-3 py-2" placeholder="Code *" value={code} onChange={(e) => setCode(e.target.value)} required />
        <input className="border rounded px-3 py-2" placeholder="Name *" value={name} onChange={(e) => setName(e.target.value)} required />
        <select className="border rounded px-3 py-2" value={type} onChange={(e) => setType(e.target.value as any)}>{TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select>
        <button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Add account'}</button>
      </form>
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left"><tr><th className="p-2">Code</th><th className="p-2">Name</th><th className="p-2">Type</th><th className="p-2">Normal</th><th className="p-2">Status</th></tr></thead>
          <tbody>{items.map((a) => (<tr key={a.id} className="border-t"><td className="p-2 font-mono">{a.code}</td><td className="p-2">{a.name}</td><td className="p-2">{a.type}{a.subtype ? ` / ${a.subtype}` : ''}</td><td className="p-2">{a.normalBalance}</td><td className="p-2">{a.isActive ? 'Active' : 'Inactive'}</td></tr>))}</tbody>
        </table>
        {items.length === 0 && !error && <p className="p-4 text-gray-500">No accounts loaded.</p>}
      </div>
    </div>
  );
}
