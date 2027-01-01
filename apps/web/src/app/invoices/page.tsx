'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

type Invoice = { id: string; invoiceNumber?: string | null; status: string; issueDate?: string; dueDate?: string; total?: string | number; currency?: string; customer?: { name?: string } };
type Customer = { id: string; name: string };
type Account = { id: string; code: string; name: string; type: string };

export default function InvoicesPage() {
  const [items, setItems] = useState<Invoice[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [customerId, setCustomerId] = useState('');
  const [issueDate, setIssueDate] = useState(new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState(new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10));
  const [accountId, setAccountId] = useState('');
  const [description, setDescription] = useState('Service');
  const [quantity, setQuantity] = useState('1');
  const [unitPrice, setUnitPrice] = useState('0');

  async function load() {
    try {
      const [inv, cust, acc] = await Promise.all([
        apiGet<Invoice[]>('/sales/invoices'),
        apiGet<any>('/sales/customers'),
        apiGet<any>('/businesses/accounts'),
      ]);
      setItems(Array.isArray(inv.data) ? inv.data : []);
      const c = (cust.data as any);
      setCustomers(Array.isArray(c) ? c : c?.customers ?? []);
      const a = (acc.data as any);
      const accs = Array.isArray(a) ? a : a?.accounts ?? [];
      setAccounts(accs.filter((x: Account) => x.type === 'INCOME'));
      if (!customerId && (Array.isArray(c) ? c[0]?.id : c?.customers?.[0]?.id)) setCustomerId((Array.isArray(c) ? c[0].id : c.customers[0].id));
      const income = accs.filter((x: Account) => x.type === 'INCOME');
      if (!accountId && income[0]?.id) setAccountId(income[0].id);
    } catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      await apiPost('/sales/invoices', {
        customerId,
        issueDate,
        dueDate,
        saveAsDraft: true,
        lines: [{ accountId, description, quantity, unitPrice, taxRate: '0' }],
      });
      setDescription('Service'); setQuantity('1'); setUnitPrice('0');
      await load();
    } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  async function issueInvoice(id: string) {
    setSaving(true); setError(null);
    try { await apiPost(`/sales/invoices/${id}/issue`, {}); await load(); }
    catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  async function voidInvoice(id: string) {
    const reason = window.prompt('Reason for voiding this invoice?');
    if (!reason) return;
    setSaving(true); setError(null);
    try { await apiPost(`/sales/invoices/${id}/void`, { reason }); await load(); }
    catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  async function recordPayment(id: string) {
    const amount = window.prompt('Payment amount?');
    if (!amount) return;
    setSaving(true); setError(null);
    try {
      await apiPost(`/sales/invoices/${id}/payments`, { amount, date: new Date().toISOString().slice(0, 10), method: 'BANK_TRANSFER' });
      await load();
    } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Invoices</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <form onSubmit={create} className="border rounded bg-white p-4 mb-4 grid gap-3 md:grid-cols-3">
        <label className="text-sm">Customer<select className="border rounded px-3 py-2 w-full" value={customerId} onChange={(e)=>setCustomerId(e.target.value)} required><option value="">Select customer</option>{customers.map((c)=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="text-sm">Issue date<input type="date" className="border rounded px-3 py-2 w-full" value={issueDate} onChange={(e)=>setIssueDate(e.target.value)} required /></label>
        <label className="text-sm">Due date<input type="date" className="border rounded px-3 py-2 w-full" value={dueDate} onChange={(e)=>setDueDate(e.target.value)} required /></label>
        <label className="text-sm">Revenue account<select className="border rounded px-3 py-2 w-full" value={accountId} onChange={(e)=>setAccountId(e.target.value)} required><option value="">Select income account</option>{accounts.map((a)=><option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}</select></label>
        <label className="text-sm">Description<input className="border rounded px-3 py-2 w-full" value={description} onChange={(e)=>setDescription(e.target.value)} required /></label>
        <label className="text-sm">Qty / Unit price<div className="flex gap-2"><input className="border rounded px-3 py-2 w-full" value={quantity} onChange={(e)=>setQuantity(e.target.value)} /><input className="border rounded px-3 py-2 w-full" value={unitPrice} onChange={(e)=>setUnitPrice(e.target.value)} /></div></label>
        <div className="md:col-span-3"><button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Create draft invoice'}</button></div>
      </form>
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left"><tr><th className="p-2">Number</th><th className="p-2">Customer</th><th className="p-2">Status</th><th className="p-2">Due</th><th className="p-2">Total</th><th className="p-2">Actions</th></tr></thead>
          <tbody>{items.map((inv) => (<tr key={inv.id} className="border-t"><td className="p-2 font-mono">{inv.invoiceNumber ?? inv.id.slice(0, 8)}</td><td className="p-2">{inv.customer?.name ?? '-'}</td><td className="p-2">{inv.status}</td><td className="p-2">{inv.dueDate ? String(inv.dueDate).slice(0, 10) : '-'}</td><td className="p-2">{inv.total ?? ''} {inv.currency ?? ''}</td><td className="p-2 flex gap-2">{inv.status === 'DRAFT' && <button onClick={() => void issueInvoice(inv.id)} className="px-2 py-1 border rounded text-xs">Issue</button>}{(inv.status === 'ISSUED' || inv.status === 'PARTIALLY_PAID') && <button onClick={() => void recordPayment(inv.id)} className="px-2 py-1 border rounded text-xs">Pay</button>}{inv.status !== 'VOID' && <button onClick={() => void voidInvoice(inv.id)} className="px-2 py-1 border rounded text-xs text-red-700">Void</button>}</td></tr>))}</tbody>
        </table>
        {items.length === 0 && !error && <p className="p-4 text-gray-500">No invoices.</p>}
      </div>
    </div>
  );
}
