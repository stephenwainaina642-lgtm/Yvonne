'use client';
import { useState } from 'react';
import { apiGet } from '../../lib/api';

export default function ReportsPage() {
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);

  async function load(name: string, path: string) {
    setLoading(name); setError(null);
    try { const r = await apiGet<any>(path); setResult({ name, data: r.data }); }
    catch (e: any) { setError(e.message); }
    finally { setLoading(null); }
  }

  const reports = [
    ['Trial balance', '/businesses/reports/trial-balance'],
    ['Profit & loss', '/businesses/reports/profit-and-loss'],
    ['Balance sheet', '/businesses/reports/balance-sheet'],
    ['Cash flow', '/businesses/reports/cash-flow'],
    ['Aged receivables', '/businesses/reports/aging/receivables'],
    ['Aged payables', '/businesses/reports/aging/payables'],
  ] as const;

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Reports</h1>
      <p className="text-sm text-gray-600 mb-4">Reports are computed from posted ledger data. No figures are fabricated.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="flex flex-wrap gap-2 mb-4">
        {reports.map(([name, path]) => (
          <button key={name} disabled={loading !== null} onClick={() => void load(name, path)} className="px-3 py-2 border rounded bg-white text-sm disabled:opacity-50">{loading === name ? 'Loading…' : name}</button>
        ))}
      </div>
      {result && <div className="border rounded bg-white p-4 overflow-auto"><div className="font-semibold mb-2">{result.name}</div><pre className="text-xs whitespace-pre-wrap">{JSON.stringify(result.data, null, 2)}</pre></div>}
    </div>
  );
}
