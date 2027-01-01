'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

type Integration = { id: string; provider: string; name: string; status: string; createdAt: string };

export default function IntegrationsPage() {
  const [items, setItems] = useState<Integration[]>([]);
  const [selected, setSelected] = useState('');
  const [mappings, setMappings] = useState<any[]>([]);
  const [eventType, setEventType] = useState('sale.completed');
  const [mappingJson, setMappingJson] = useState('{\n  "revenueAccountId": "",\n  "taxAccountId": "",\n  "paymentAccounts": { "cash": "" },\n  "autoPost": false\n}');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [newProvider, setNewProvider] = useState('NEXAPOS');
  const [newName, setNewName] = useState('');

  async function load() {
    try {
      const r = await apiGet<Integration[]>('/integrations');
      const list = Array.isArray(r.data) ? r.data : [];
      setItems(list);
      if (!selected && list[0]?.id) setSelected(list[0].id);
    } catch (e: any) { setError(e.message); }
  }
  async function loadMappings(id: string) {
    if (!id) return;
    try { const r = await apiGet<any[]>(`/integrations/${id}/mappings`); setMappings(Array.isArray(r.data) ? r.data : []); }
    catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { void loadMappings(selected); }, [selected]);

  async function createIntegration(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      await apiPost('/integrations', { provider: newProvider, name: newName || newProvider, status: 'INACTIVE' });
      setNewName('');
      await load();
    } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  async function saveMapping(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      const mapping = JSON.parse(mappingJson);
      await apiPost(`/integrations/${selected}/mappings`, { eventType, mapping, isActive: true });
      await loadMappings(selected);
    } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Integrations</h1>
      <p className="text-sm text-gray-600 mb-4">Connected systems (nexaPOS, banking, email). Configure posting mappings per integration. Live sync requires real provider credentials.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <form onSubmit={createIntegration} className="border rounded bg-white p-4 mb-4 flex gap-3 flex-wrap items-end">
        <label className="text-sm">Provider<select className="border rounded px-3 py-2" value={newProvider} onChange={(e)=>setNewProvider(e.target.value)}>{['NEXAPOS','GMAIL','OUTLOOK','BANK_FEED','MPESA','STRIPE','OTHER'].map((p)=><option key={p} value={p}>{p}</option>)}</select></label>
        <label className="text-sm">Name<input className="border rounded px-3 py-2" value={newName} onChange={(e)=>setNewName(e.target.value)} placeholder="Integration name" /></label>
        <button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">Add integration</button>
      </form>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <h2 className="font-semibold mb-2">Connections</h2>
          <div className="space-y-2">
            {items.map((i) => (
              <button key={i.id} onClick={() => setSelected(i.id)} className={`w-full text-left border rounded bg-white p-3 ${selected===i.id ? 'border-blue-500' : ''}`}>
                <div className="font-medium">{i.name}</div><div className="text-sm text-gray-600">{i.provider} · {i.status}</div>
              </button>
            ))}
            {items.length === 0 && <p className="text-gray-500">No integrations configured.</p>}
          </div>
        </div>
        <div>
          <h2 className="font-semibold mb-2">Accounting mappings</h2>
          {selected ? (
            <>
              <form onSubmit={saveMapping} className="border rounded bg-white p-4 mb-4 grid gap-3">
                <label className="text-sm">Event type<input className="border rounded px-3 py-2 w-full" value={eventType} onChange={(e)=>setEventType(e.target.value)} /></label>
                <label className="text-sm">Mapping JSON<textarea className="border rounded px-3 py-2 w-full min-h-40 font-mono text-xs" value={mappingJson} onChange={(e)=>setMappingJson(e.target.value)} /></label>
                <div><button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Save mapping'}</button></div>
              </form>
              <div className="space-y-2">
                {mappings.map((m:any) => (
                  <div key={m.id} className="border rounded bg-white p-3">
                    <div className="font-medium">{m.eventType}</div>
                    <pre className="text-xs whitespace-pre-wrap text-gray-600 mt-1">{JSON.stringify(m.mapping, null, 2)}</pre>
                  </div>
                ))}
                {mappings.length === 0 && <p className="text-gray-500 text-sm">No mappings for this integration.</p>}
              </div>
            </>
          ) : <p className="text-gray-500 text-sm">Select an integration.</p>}
        </div>
      </div>
    </div>
  );
}
