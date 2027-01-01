'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

export default function BillingPage() {
  const [plans, setPlans] = useState<any[]>([]);
  const [sub, setSub] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([apiGet<any[]>('/billing/plans'), apiGet<any>('/billing/subscription').catch(() => ({ data: null }))])
      .then(([p, s]) => { setPlans(Array.isArray(p.data) ? p.data : []); setSub(s.data); })
      .catch((e) => setError(e.message));
  }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Billing</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <h2 className="font-semibold mb-2">Current subscription</h2>
      <div className="border rounded bg-white p-4 mb-6">{sub ? <div className="text-sm"><div>Plan: {sub.plan?.name ?? sub.planId}</div><div>Status: {sub.status}</div><div>Period: {String(sub.currentPeriodStart ?? '').slice(0,10)} - {String(sub.currentPeriodEnd ?? '').slice(0,10)}</div></div> : <p className="text-gray-500 text-sm">No subscription loaded.</p>}</div>
      <h2 className="font-semibold mb-2">Plans</h2>
      <div className="grid gap-3 md:grid-cols-2">{plans.map((p:any)=>(<div key={p.id} className="border rounded bg-white p-4"><div className="font-medium">{p.name}</div><div className="text-sm text-gray-600">{p.priceMonthly} {p.currency}/month</div></div>))}{plans.length===0 && <p className="text-gray-500 text-sm">No plans.</p>}</div>
    </div>
  );
}
