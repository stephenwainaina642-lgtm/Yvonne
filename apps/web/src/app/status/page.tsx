'use client';
import { useEffect, useState } from 'react';
import { getBaseUrl } from '../../lib/api';

export default function StatusPage() {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch(`${getBaseUrl().replace(/\/api\/v1\/?$/, '')}/api/v1/system/status`)
      .then(async (r) => { const b = await r.json(); if (!r.ok) throw new Error(b?.error?.message || 'Failed'); setData(b.data); })
      .catch((e) => setError(e.message));
  }, []);
  const rows = data ? Object.entries(data) : [];
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">System Status</h1>
      <p className="text-sm text-gray-600 mb-4">Configuration status (booleans only; no secrets). Live provider verification requires real credentials/environment.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Component</th><th className="p-2">Configured</th></tr></thead>
          <tbody>{rows.map(([k,v]) => (<tr key={k} className="border-t"><td className="p-2 font-mono">{k}</td><td className="p-2">{v ? 'Yes' : 'No'}</td></tr>))}</tbody>
        </table>
        {rows.length===0 && !error && <p className="p-4 text-gray-500">Loading...</p>}
      </div>
    </div>
  );
}
