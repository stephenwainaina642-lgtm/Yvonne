'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

type Bill = { id: string; billNumber?: string | null; status: string; issueDate?: string; dueDate?: string; total?: string | number; currency?: string; supplier?: { name?: string } };

export default function BillsPage() {
  const [items, setItems] = useState<Bill[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { apiGet<Bill[]>('/purchases/bills').then((r) => setItems(Array.isArray(r.data) ? r.data : [])).catch((e) => setError(e.message)); }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Bills</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left"><tr><th className="p-2">Number</th><th className="p-2">Supplier</th><th className="p-2">Status</th><th className="p-2">Due</th><th className="p-2">Total</th></tr></thead>
          <tbody>{items.map((b) => (<tr key={b.id} className="border-t"><td className="p-2 font-mono">{b.billNumber ?? b.id.slice(0, 8)}</td><td className="p-2">{b.supplier?.name ?? '-'}</td><td className="p-2">{b.status}</td><td className="p-2">{b.dueDate ? String(b.dueDate).slice(0, 10) : '-'}</td><td className="p-2">{b.total ?? ''} {b.currency ?? ''}</td></tr>))}</tbody>
        </table>
        {items.length === 0 && !error && <p className="p-4 text-gray-500">No bills.</p>}
      </div>
    </div>
  );
}
