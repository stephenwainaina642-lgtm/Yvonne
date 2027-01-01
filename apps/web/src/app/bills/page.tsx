'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

type Bill = { id: string; billNumber?: string | null; status: string; issueDate?: string; dueDate?: string; total?: string | number; currency?: string; supplier?: { name?: string } };
type Supplier = { id: string; name: string };
type Account = { id: string; code: string; name: string; type: string };

export default function BillsPage() {
  const [items, setItems] = useState<Bill[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [issueDate, setIssueDate] = useState(new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState(new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10));
  const [accountId, setAccountId] = useState('');
  const [description, setDescription] = useState('Expense');
  const [quantity, setQuantity] = useState('1');
  const [unitPrice, setUnitPrice] = useState('0');

  async function load() {
    try {
      const [bills, supp, acc] = await Promise.all([
        apiGet<Bill[]>('/purchases/bills'),
        apiGet<any>('/purchases/suppliers'),
        apiGet<any>('/businesses/accounts'),
      ]);
      setItems(Array.isArray(bills.data) ? bills.data : []);
      const s = (supp.data as any);
      setSuppliers(Array.isArray(s) ? s : s?.suppliers ?? []);
      const a = (acc.data as any);
      const accs = Array.isArray(a) ? a : a?.accounts ?? [];
      const expense = accs.filter((x: Account) => x.type === 'EXPENSE' || x.type === 'ASSET');
      setAccounts(expense);
      const sList = Array.isArray(s) ? s : s?.suppliers ?? [];
      if (!supplierId && sList[0]?.id) setSupplierId(sList[0].id);
      if (!accountId && expense[0]?.id) setAccountId(expense[0].id);
    } catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      await apiPost('/purchases/bills', {
        supplierId,
        issueDate,
        dueDate,
        saveAsDraft: true,
        lines: [{ accountId, description, quantity, unitPrice, taxRate: '0' }],
      });
      setDescription('Expense'); setQuantity('1'); setUnitPrice('0');
      await load();
    } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  async function enterBillAction(id: string) {
    setSaving(true); setError(null);
    try { await apiPost(`/purchases/bills/${id}/enter`, {}); await load(); }
    catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  async function voidBill(id: string) {
    const reason = window.prompt('Reason for voiding this bill?');
    if (!reason) return;
    setSaving(true); setError(null);
    try { await apiPost(`/purchases/bills/${id}/void`, { reason }); await load(); }
    catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  async function recordPayment(id: string) {
    const amount = window.prompt('Payment amount?');
    if (!amount) return;
    setSaving(true); setError(null);
    try {
      await apiPost(`/purchases/bills/${id}/payments`, { amount, date: new Date().toISOString().slice(0, 10), method: 'BANK_TRANSFER' });
      await load();
    } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Bills</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <form onSubmit={create} className="border rounded bg-white p-4 mb-4 grid gap-3 md:grid-cols-3">
        <label className="text-sm">Supplier<select className="border rounded px-3 py-2 w-full" value={supplierId} onChange={(e)=>setSupplierId(e.target.value)} required><option value="">Select supplier</option>{suppliers.map((s)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="text-sm">Issue date<input type="date" className="border rounded px-3 py-2 w-full" value={issueDate} onChange={(e)=>setIssueDate(e.target.value)} required /></label>
        <label className="text-sm">Due date<input type="date" className="border rounded px-3 py-2 w-full" value={dueDate} onChange={(e)=>setDueDate(e.target.value)} required /></label>
        <label className="text-sm">Expense/asset account<select className="border rounded px-3 py-2 w-full" value={accountId} onChange={(e)=>setAccountId(e.target.value)} required><option value="">Select account</option>{accounts.map((a)=><option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}</select></label>
        <label className="text-sm">Description<input className="border rounded px-3 py-2 w-full" value={description} onChange={(e)=>setDescription(e.target.value)} required /></label>
        <label className="text-sm">Qty / Unit price<div className="flex gap-2"><input className="border rounded px-3 py-2 w-full" value={quantity} onChange={(e)=>setQuantity(e.target.value)} /><input className="border rounded px-3 py-2 w-full" value={unitPrice} onChange={(e)=>setUnitPrice(e.target.value)} /></div></label>
        <div className="md:col-span-3"><button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Create draft bill'}</button></div>
      </form>
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left"><tr><th className="p-2">Number</th><th className="p-2">Supplier</th><th className="p-2">Status</th><th className="p-2">Due</th><th className="p-2">Total</th><th className="p-2">Actions</th></tr></thead>
          <tbody>{items.map((b) => (<tr key={b.id} className="border-t"><td className="p-2 font-mono">{b.billNumber ?? b.id.slice(0, 8)}</td><td className="p-2">{b.supplier?.name ?? '-'}</td><td className="p-2">{b.status}</td><td className="p-2">{b.dueDate ? String(b.dueDate).slice(0, 10) : '-'}</td><td className="p-2">{b.total ?? ''} {b.currency ?? ''}</td><td className="p-2 flex gap-2">{b.status === 'DRAFT' && <button onClick={() => void enterBillAction(b.id)} className="px-2 py-1 border rounded text-xs">Enter/Post</button>}{(b.status === 'ENTERED' || b.status === 'PARTIALLY_PAID') && <button onClick={() => void recordPayment(b.id)} className="px-2 py-1 border rounded text-xs">Pay</button>}{b.status !== 'VOID' && <button onClick={() => void voidBill(b.id)} className="px-2 py-1 border rounded text-xs text-red-700">Void</button>}</td></tr>))}</tbody>
        </table>
        {items.length === 0 && !error && <p className="p-4 text-gray-500">No bills.</p>}
      </div>
    </div>
  );
}
