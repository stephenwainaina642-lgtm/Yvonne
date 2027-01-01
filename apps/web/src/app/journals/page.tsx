'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

type Journal = { id: string; entryNumber?: string | null; date: string; description: string; status: string; totalDebit?: string | number; totalCredit?: string | number; currency?: string };

export default function JournalsPage() {
  const [items, setItems] = useState<Journal[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { apiGet<{ journals: Journal[] } | Journal[]>('/businesses/journals').then((r) => { const d = r.data as any; setItems(Array.isArray(d) ? d : d.journals ?? []); }).catch((e) => setError(e.message)); }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Journals</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left"><tr><th className="p-2">No.</th><th className="p-2">Date</th><th className="p-2">Description</th><th className="p-2">Status</th><th className="p-2">Total</th></tr></thead>
          <tbody>{items.map((j) => (<tr key={j.id} className="border-t"><td className="p-2 font-mono">{j.entryNumber ?? j.id.slice(0, 8)}</td><td className="p-2">{String(j.date).slice(0, 10)}</td><td className="p-2">{j.description}</td><td className="p-2">{j.status}</td><td className="p-2">{j.totalDebit ?? ''} {j.currency ?? ''}</td></tr>))}</tbody>
        </table>
        {items.length === 0 && !error && <p className="p-4 text-gray-500">No journal entries.</p>}
      </div>
    </div>
  );
}
