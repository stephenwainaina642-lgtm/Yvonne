'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

export default function AuditPage() {
  const [logs, setLogs] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { apiGet<any[]>('/audit/logs?limit=100').then((r) => setLogs(Array.isArray(r.data) ? r.data : [])).catch((e) => setError(e.message)); }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Audit Log</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Time</th><th className="p-2">Action</th><th className="p-2">Entity</th><th className="p-2">Actor</th></tr></thead>
          <tbody>{logs.map((l:any)=>(<tr key={l.id} className="border-t"><td className="p-2">{new Date(l.createdAt).toLocaleString()}</td><td className="p-2 font-mono text-xs">{l.action}</td><td className="p-2">{l.entityType}{l.entityId ? ` ${String(l.entityId).slice(0,8)}` : ''}</td><td className="p-2">{l.actorType}{l.actorId ? ` ${String(l.actorId).slice(0,8)}` : ''}</td></tr>))}</tbody>
        </table>
        {logs.length===0 && !error && <p className="p-4 text-gray-500">No audit events.</p>}
      </div>
    </div>
  );
}
