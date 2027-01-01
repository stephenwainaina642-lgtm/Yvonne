'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

export default function PayrollPage() {
  const [employees, setEmployees] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([apiGet<any[]>('/payroll/employees'), apiGet<any[]>('/payroll/runs')])
      .then(([e, r]) => { setEmployees(Array.isArray(e.data) ? e.data : []); setRuns(Array.isArray(r.data) ? r.data : []); })
      .catch((e) => setError(e.message));
  }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Payroll</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <h2 className="font-semibold mb-2">Employees</h2>
      <div className="border rounded bg-white mb-6 overflow-hidden"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Status</th><th className="p-2">Base salary</th></tr></thead><tbody>{employees.map((e:any)=>(<tr key={e.id} className="border-t"><td className="p-2">{e.firstName} {e.lastName}</td><td className="p-2">{e.status}</td><td className="p-2">{e.baseSalary ?? ''}</td></tr>))}</tbody></table>{employees.length===0 && <p className="p-4 text-gray-500">No employees.</p>}</div>
      <h2 className="font-semibold mb-2">Payroll runs</h2>
      <div className="border rounded bg-white overflow-hidden"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Period</th><th className="p-2">Status</th><th className="p-2">Gross</th></tr></thead><tbody>{runs.map((r:any)=>(<tr key={r.id} className="border-t"><td className="p-2">{String(r.periodStart ?? '').slice(0,10)} - {String(r.periodEnd ?? '').slice(0,10)}</td><td className="p-2">{r.status}</td><td className="p-2">{r.grossTotal ?? ''}</td></tr>))}</tbody></table>{runs.length===0 && <p className="p-4 text-gray-500">No payroll runs.</p>}</div>
    </div>
  );
}
