'use client';
import { useEffect, useState } from 'react';
import { apiGet, getBaseUrl } from '../../lib/api';

function authHeaders(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  const token = localStorage.getItem('yvonne_session');
  const csrf = localStorage.getItem('yvonne_csrf');
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(csrf ? { 'x-csrf-token': csrf } : {}),
  };
}

export default function DocumentsPage() {
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [type, setType] = useState('OTHER');
  const [saving, setSaving] = useState(false);

  async function load() {
    try { const r = await apiGet<any[]>('/documents'); setItems(Array.isArray(r.data) ? r.data : []); }
    catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setSaving(true); setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('type', type);
      const res = await fetch(`${getBaseUrl()}/documents`, { method: 'POST', headers: { ...authHeaders() }, body: form, credentials: 'include' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error?.message || 'Upload failed');
      setFile(null);
      await load();
    } catch (err: any) { setError(err.message); } finally { setSaving(false); }
  }

  async function review(id: string, status: string) {
    setSaving(true); setError(null);
    try {
      const res = await fetch(`${getBaseUrl()}/documents/${id}/review`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify({ status }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error?.message || 'Review failed');
      await load();
    } catch (err: any) { setError(err.message); } finally { setSaving(false); }
  }

  async function extract(id: string) {
    setSaving(true); setError(null);
    try {
      const res = await fetch(`${getBaseUrl()}/documents/${id}/extract`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: '{}' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error?.message || 'Extraction failed');
      await load();
    } catch (err: any) { setError(err.message); } finally { setSaving(false); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Documents</h1>
      <p className="text-sm text-gray-600 mb-4">Upload and list document metadata. Files are stored locally on the API server; extraction/OCR is not claimed without a configured provider.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <form onSubmit={upload} className="border rounded bg-white p-4 mb-4 flex gap-3 flex-wrap items-end">
        <label className="text-sm">Type<select className="border rounded px-3 py-2" value={type} onChange={(e)=>setType(e.target.value)}>{['SUPPLIER_INVOICE','RECEIPT','BANK_STATEMENT','CUSTOMER_INVOICE','PURCHASE_ORDER','CREDIT_NOTE','PAYROLL','SUPPLIER_STATEMENT','OTHER'].map((t)=><option key={t} value={t}>{t}</option>)}</select></label>
        <label className="text-sm">File<input type="file" className="border rounded px-3 py-2" onChange={(e)=>setFile(e.target.files?.[0] ?? null)} /></label>
        <button disabled={saving || !file} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Uploading…' : 'Upload'}</button>
      </form>
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Type</th><th className="p-2">Status</th><th className="p-2">Size</th><th className="p-2">Created</th><th className="p-2">Actions</th></tr></thead>
          <tbody>{items.map((d:any)=>(<tr key={d.id} className="border-t"><td className="p-2"><a className="text-blue-700 underline" href={`${getBaseUrl()}/documents/${d.id}/content`} target="_blank" rel="noreferrer">{d.fileName}</a></td><td className="p-2">{d.type}</td><td className="p-2">{d.status}</td><td className="p-2">{d.sizeBytes}</td><td className="p-2">{new Date(d.createdAt).toLocaleString()}</td><td className="p-2 flex gap-2"><button disabled={saving} onClick={()=>void extract(d.id)} className="px-2 py-1 border rounded text-xs">Extract</button><button disabled={saving} onClick={()=>void review(d.id,'VERIFIED')} className="px-2 py-1 border rounded text-xs">Verify</button></td></tr>))}</tbody>
        </table>
        {items.length === 0 && !error && <p className="p-4 text-gray-500">No documents.</p>}
      </div>
    </div>
  );
}
