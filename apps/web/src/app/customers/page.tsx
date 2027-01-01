'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

export default function CustomersPage() {
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);

  async function load() {
    try { const r = await apiGet<any[]>('/sales/customers'); setItems(Array.isArray(r.data) ? r.data : []); }
    catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setError(null);
    try {
      await apiPost('/sales/customers', { name, email: email || undefined, phone: phone || undefined });
      setName(''); setEmail(''); setPhone('');
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setSaving(false); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Customers</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <form onSubmit={create} className="border rounded bg-white p-4 mb-4 grid gap-3 md:grid-cols-4">
        <input className="border rounded px-3 py-2" placeholder="Name *" value={name} onChange={(e) => setName(e.target.value)} required />
        <input className="border rounded px-3 py-2" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input className="border rounded px-3 py-2" placeholder="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Add customer'}</button>
      </form>
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Email</th><th className="p-2">Phone</th></tr></thead>
          <tbody>{items.map((c:any)=>(<tr key={c.id} className="border-t"><td className="p-2">{c.name}</td><td className="p-2">{c.email ?? '-'}</td><td className="p-2">{c.phone ?? '-'}</td></tr>))}</tbody>
        </table>
        {items.length===0 && !error && <p className="p-4 text-gray-500">No customers.</p>}
      </div>
    </div>
  );
}
