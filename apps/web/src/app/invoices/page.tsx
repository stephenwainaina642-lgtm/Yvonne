'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

type Invoice = { id: string; invoiceNumber?: string | null; status: string; issueDate?: string; dueDate?: string; total?: string | number; currency?: string; customer?: { name?: string } };

export default function InvoicesPage() {
  const [items, setItems] = useState<Invoice[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { apiGet<Invoice[]>('/sales/invoices').then((r) => setItems(Array.isArray(r.data) ? r.data : [])).catch((e) => setError(e.message)); }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Invoices</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left"><tr><th className="p-2">Number</th><th className="p-2">Customer</th><th className="p-2">Status</th><th className="p-2">Due</th><th className="p-2">Total</th></tr></thead>
          <tbody>{items.map((inv) => (<tr key={inv.id} className="border-t"><td className="p-2 font-mono">{inv.invoiceNumber ?? inv.id.slice(0, 8)}</td><td className="p-2">{inv.customer?.name ?? '-'}</td><td className="p-2">{inv.status}</td><td className="p-2">{inv.dueDate ? String(inv.dueDate).slice(0, 10) : '-'}</td><td className="p-2">{inv.total ?? ''} {inv.currency ?? ''}</td></tr>))}</tbody>
        </table>
        {items.length === 0 && !error && <p className="p-4 text-gray-500">No invoices.</p>}
      </div>
    </div>
  );
}
