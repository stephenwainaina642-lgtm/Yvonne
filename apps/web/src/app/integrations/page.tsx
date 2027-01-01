'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

type Integration = { id: string; provider: string; name: string; status: string; createdAt: string };

export default function IntegrationsPage() {
  const [items, setItems] = useState<Integration[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { apiGet<Integration[]>('/integrations').then((r) => setItems(Array.isArray(r.data) ? r.data : [])).catch((e) => setError(e.message)); }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Integrations</h1>
      <p className="text-sm text-gray-600 mb-4">Connected systems (nexaPOS, banking, email). Manage mappings via API; live sync requires real provider credentials.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="space-y-2">
        {items.map((i) => (
          <div key={i.id} className="border rounded bg-white p-3 flex items-center justify-between">
            <div><div className="font-medium">{i.name}</div><div className="text-sm text-gray-600">{i.provider}</div></div>
            <div className="text-sm">{i.status}</div>
          </div>
        ))}
        {items.length === 0 && !error && <p className="text-gray-500">No integrations configured.</p>}
      </div>
    </div>
  );
}
