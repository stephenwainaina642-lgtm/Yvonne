'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

export default function DocumentsPage() {
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { apiGet<any[]>('/documents').then((r) => setItems(Array.isArray(r.data) ? r.data : [])).catch((e) => setError(e.message)); }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Documents</h1>
      <p className="text-sm text-gray-600 mb-4">Document metadata list (read-only). File upload/extraction UI is not yet implemented; no OCR/extraction is claimed without a configured provider.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Type</th><th className="p-2">Status</th><th className="p-2">Size</th><th className="p-2">Created</th></tr></thead>
          <tbody>{items.map((d:any)=>(<tr key={d.id} className="border-t"><td className="p-2">{d.fileName}</td><td className="p-2">{d.type}</td><td className="p-2">{d.status}</td><td className="p-2">{d.sizeBytes}</td><td className="p-2">{new Date(d.createdAt).toLocaleString()}</td></tr>))}</tbody>
        </table>
        {items.length === 0 && !error && <p className="p-4 text-gray-500">No documents.</p>}
      </div>
    </div>
  );
}
