'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

export default function BankingPage() {
  const [accounts, setAccounts] = useState<any[]>([]);
  const [txns, setTxns] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([apiGet<any[]>('/banking/accounts'), apiGet<any[]>('/banking/transactions')])
      .then(([a, t]) => { setAccounts(Array.isArray(a.data) ? a.data : []); setTxns(Array.isArray(t.data) ? t.data : []); })
      .catch((e) => setError(e.message));
  }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Banking</h1>
      <p className="text-sm text-gray-600 mb-4">Bank accounts and imported transactions (read-only). No balances/transactions are fabricated; reconciliation UI is not yet implemented.</p>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <h2 className="font-semibold mb-2">Accounts</h2>
      <div className="border rounded bg-white overflow-hidden mb-6"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Bank</th><th className="p-2">Currency</th><th className="p-2">Active</th></tr></thead>
        <tbody>{accounts.map((a:any)=>(<tr key={a.id} className="border-t"><td className="p-2">{a.name}</td><td className="p-2">{a.bankName}</td><td className="p-2">{a.currency}</td><td className="p-2">{a.isActive ? 'Yes' : 'No'}</td></tr>))}</tbody></table>{accounts.length===0 && <p className="p-4 text-gray-500">No bank accounts.</p>}</div>
      <h2 className="font-semibold mb-2">Recent transactions</h2>
      <div className="border rounded bg-white overflow-hidden"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Date</th><th className="p-2">Account</th><th className="p-2">Description</th><th className="p-2">Amount</th><th className="p-2">Status</th></tr></thead>
        <tbody>{txns.map((t:any)=>(<tr key={t.id} className="border-t"><td className="p-2">{String(t.date).slice(0,10)}</td><td className="p-2">{t.bankAccount?.name ?? '-'}</td><td className="p-2">{t.description}</td><td className="p-2">{String(t.amount)} {t.currency}</td><td className="p-2">{t.status}</td></tr>))}</tbody></table>{txns.length===0 && <p className="p-4 text-gray-500">No bank transactions.</p>}</div>
    </div>
  );
}
