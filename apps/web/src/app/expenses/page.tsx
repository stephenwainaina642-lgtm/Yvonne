'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

type Expense = { id: string; date: string; description: string; amount: string | number; status: string; currency?: string; paymentMethod?: string };

export default function ExpensesPage() {
  const [items, setItems] = useState<Expense[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('0');
  const [categoryAccountId, setCategoryAccountId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CASH');

  async function load() {
    try {
      const [e, a, s] = await Promise.all([apiGet<Expense[]>('/expenses'), apiGet<any>('/businesses/accounts'), apiGet<any>('/purchases/suppliers')]);
      setItems(Array.isArray(e.data) ? e.data : []);
      const accs = Array.isArray(a.data) ? a.data : (a.data as any)?.accounts ?? [];
      const expenseAccs = accs.filter((x: any) => x.type === 'EXPENSE');
      setAccounts(expenseAccs);
      const supps = Array.isArray(s.data) ? s.data : (s.data as any)?.suppliers ?? [];
      setSuppliers(supps);
      if (!categoryAccountId && expenseAccs[0]?.id) setCategoryAccountId(expenseAccs[0].id);
    } catch (err: any) { setError(err.message); }
  }
  useEffect(() => { void load(); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      await apiPost('/expenses', {
        date,
        description,
        amount,
        categoryAccountId,
        supplierId: supplierId || undefined,
        paymentMethod,
        submit: false,
      });
      setDescription(''); setAmount('0');
      await load();
    } catch (err: any) { setError(err.message); } finally { setSaving(false); }
  }

  async function submit(id: string) {
    setSaving(true); setError(null);
    try { await apiPost(`/expenses/${id}/submit`, {}); await load(); }
    catch (err: any) { setError(err.message); } finally { setSaving(false); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Expenses</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <form onSubmit={create} className="border rounded bg-white p-4 mb-4 grid gap-3 md:grid-cols-3">
        <label className="text-sm">Date<input type="date" className="border rounded px-3 py-2 w-full" value={date} onChange={(e)=>setDate(e.target.value)} required /></label>
        <label className="text-sm">Description<input className="border rounded px-3 py-2 w-full" value={description} onChange={(e)=>setDescription(e.target.value)} required /></label>
        <label className="text-sm">Amount<input className="border rounded px-3 py-2 w-full" value={amount} onChange={(e)=>setAmount(e.target.value)} required /></label>
        <label className="text-sm">Category account<select className="border rounded px-3 py-2 w-full" value={categoryAccountId} onChange={(e)=>setCategoryAccountId(e.target.value)} required><option value="">Select expense account</option>{accounts.map((a:any)=><option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}</select></label>
        <label className="text-sm">Supplier (optional)<select className="border rounded px-3 py-2 w-full" value={supplierId} onChange={(e)=>setSupplierId(e.target.value)}><option value="">None</option>{suppliers.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="text-sm">Payment method<select className="border rounded px-3 py-2 w-full" value={paymentMethod} onChange={(e)=>setPaymentMethod(e.target.value)}>{['CASH','BANK_TRANSFER','MOBILE_MONEY','CARD','CHEQUE','OTHER'].map((m)=><option key={m} value={m}>{m}</option>)}</select></label>
        <div className="md:col-span-3"><button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Create draft expense'}</button></div>
      </form>
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Date</th><th className="p-2">Description</th><th className="p-2">Amount</th><th className="p-2">Status</th><th className="p-2">Action</th></tr></thead>
          <tbody>{items.map((x) => (<tr key={x.id} className="border-t"><td className="p-2">{String(x.date).slice(0,10)}</td><td className="p-2">{x.description}</td><td className="p-2">{x.amount} {x.currency ?? ''}</td><td className="p-2">{x.status}</td><td className="p-2">{x.status === 'DRAFT' && <button onClick={() => void submit(x.id)} className="px-2 py-1 border rounded text-xs">Submit</button>}</td></tr>))}</tbody>
        </table>
        {items.length === 0 && !error && <p className="p-4 text-gray-500">No expenses.</p>}
      </div>
    </div>
  );
}
