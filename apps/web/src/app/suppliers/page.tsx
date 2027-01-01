'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

export default function SuppliersPage() {
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { apiGet<any[]>('/purchases/suppliers').then((r) => setItems(Array.isArray(r.data) ? r.data : [])).catch((e) => setError(e.message)); }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Suppliers</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Email</th><th className="p-2">Phone</th></tr></thead>
          <tbody>{items.map((s:any)=>(<tr key={s.id} className="border-t"><td className="p-2">{s.name}</td><td className="p-2">{s.email ?? '-'}</td><td className="p-2">{s.phone ?? '-'}</td></tr>))}</tbody>
        </table>
        {items.length===0 && !error && <p className="p-4 text-gray-500">No suppliers.</p>}
      </div>
    </div>
  );
}
