'use client';

import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

type Approval = {
  id: string;
  actionType: string;
  status: string;
  reason?: string | null;
  createdAt: string;
  requestedByType?: string;
  requestedById?: string;
  payload?: unknown;
};

export default function ApprovalsPage() {
  const [items, setItems] = useState<Approval[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function load() {
    try {
      setError(null);
      const res = await apiGet<Approval[]>('/approvals?limit=100');
      setItems(res.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load approvals');
    }
  }

  useEffect(() => { void load(); }, []);

  async function decide(id: string, decision: 'APPROVED' | 'REJECTED') {
    try {
      setBusy(id + decision);
      await apiPost(`/approvals/${id}/decide`, { decision });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Decision failed');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-2xl font-bold">Approvals</h1>
        <button onClick={() => void load()} className="px-3 py-2 border rounded">Refresh</button>
      </div>
      <p className="text-sm text-gray-600 mb-4">Class B/C actions wait here. The requester cannot approve their own request.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="space-y-3">
        {items.length === 0 && <p className="text-gray-500">No approval requests.</p>}
        {items.map((a) => (
          <div key={a.id} className="border rounded p-4 bg-white">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="font-medium">{a.actionType}</div>
                <div className="text-sm text-gray-600">Status: {a.status} · {new Date(a.createdAt).toLocaleString()}</div>
                {a.reason && <div className="text-sm text-gray-700 mt-1">{a.reason}</div>}
              </div>
              {a.status === 'PENDING' && (
                <div className="flex gap-2">
                  <button disabled={busy !== null} onClick={() => void decide(a.id, 'APPROVED')} className="px-3 py-1.5 bg-green-600 text-white rounded disabled:opacity-50">Approve</button>
                  <button disabled={busy !== null} onClick={() => void decide(a.id, 'REJECTED')} className="px-3 py-1.5 bg-red-600 text-white rounded disabled:opacity-50">Reject</button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
