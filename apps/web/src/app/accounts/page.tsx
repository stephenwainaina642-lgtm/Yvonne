'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

type Account = { id: string; code: string; name: string; type: string; subtype?: string | null; isActive: boolean; normalBalance: string };

export default function AccountsPage() {
  const [items, setItems] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { apiGet<Account[]>('/businesses/accounts').then((r) => setItems(r.data)).catch((e) => setError(e.message)); }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Chart of Accounts</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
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
