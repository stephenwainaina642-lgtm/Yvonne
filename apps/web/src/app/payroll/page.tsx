'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';

export default function PayrollPage() {
  const [employees, setEmployees] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [periodStart, setPeriodStart] = useState(new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0,10));
  const [periodEnd, setPeriodEnd] = useState(new Date().toISOString().slice(0,10));
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0,10));
  const [empNo, setEmpNo] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [position, setPosition] = useState('');
  const [salary, setSalary] = useState('0');

  async function load() {
    try {
      const [e, r] = await Promise.all([apiGet<any[]>('/payroll/employees'), apiGet<any[]>('/payroll/runs')]);
      setEmployees(Array.isArray(e.data) ? e.data : []);
      setRuns(Array.isArray(r.data) ? r.data : []);
    } catch (e: any) { setError(e.message); }
  }
  useEffect(() => { void load(); }, []);

  async function createRun(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try { await apiPost('/payroll/runs', { periodStart, periodEnd, payDate }); await load(); }
    catch (err:any) { setError(err.message); } finally { setSaving(false); }
  }
  async function approveRun(id: string) {
    setSaving(true); setError(null);
    try { await apiPost(`/payroll/runs/${id}/approve`, {}); await load(); }
    catch (err:any) { setError(err.message); } finally { setSaving(false); }
  }

  async function createEmployee(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError(null);
    try {
      await apiPost('/payroll/employees', { employeeNumber: empNo, firstName, lastName, position, hireDate: new Date().toISOString().slice(0,10), baseSalary: Number(salary), payFrequency: 'MONTHLY' });
      setEmpNo(''); setFirstName(''); setLastName(''); setPosition(''); setSalary('0');
      await load();
    } catch (err:any) { setError(err.message); } finally { setSaving(false); }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Payroll</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <h2 className="font-semibold mb-2">Add employee</h2>
      <form onSubmit={createEmployee} className="border rounded bg-white p-4 mb-4 grid gap-3 md:grid-cols-5">
        <input className="border rounded px-3 py-2" placeholder="Employee no. *" value={empNo} onChange={(e)=>setEmpNo(e.target.value)} required />
        <input className="border rounded px-3 py-2" placeholder="First name *" value={firstName} onChange={(e)=>setFirstName(e.target.value)} required />
        <input className="border rounded px-3 py-2" placeholder="Last name *" value={lastName} onChange={(e)=>setLastName(e.target.value)} required />
        <input className="border rounded px-3 py-2" placeholder="Position *" value={position} onChange={(e)=>setPosition(e.target.value)} required />
        <div className="flex gap-2"><input className="border rounded px-3 py-2 w-full" placeholder="Base salary" value={salary} onChange={(e)=>setSalary(e.target.value)} required /><button disabled={saving} className="px-3 py-2 bg-blue-600 text-white rounded">Add</button></div>
      </form>
      <h2 className="font-semibold mb-2">Employees</h2>
      <div className="border rounded bg-white mb-6 overflow-hidden"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Status</th><th className="p-2">Base salary</th></tr></thead><tbody>{employees.map((e:any)=>(<tr key={e.id} className="border-t"><td className="p-2">{e.firstName} {e.lastName}</td><td className="p-2">{e.status}</td><td className="p-2">{e.baseSalary ?? ''}</td></tr>))}</tbody></table>{employees.length===0 && <p className="p-4 text-gray-500">No employees.</p>}</div>

      <h2 className="font-semibold mb-2">Create payroll run</h2>
      <form onSubmit={createRun} className="border rounded bg-white p-4 mb-4 grid gap-3 md:grid-cols-4">
        <label className="text-sm">Period start<input type="date" className="border rounded px-3 py-2 w-full" value={periodStart} onChange={(e)=>setPeriodStart(e.target.value)} required /></label>
        <label className="text-sm">Period end<input type="date" className="border rounded px-3 py-2 w-full" value={periodEnd} onChange={(e)=>setPeriodEnd(e.target.value)} required /></label>
        <label className="text-sm">Pay date<input type="date" className="border rounded px-3 py-2 w-full" value={payDate} onChange={(e)=>setPayDate(e.target.value)} required /></label>
        <div className="flex items-end"><button disabled={saving} className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">{saving ? 'Saving…' : 'Create run'}</button></div>
      </form>

      <h2 className="font-semibold mb-2">Payroll runs</h2>
      <div className="border rounded bg-white overflow-hidden"><table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Period</th><th className="p-2">Status</th><th className="p-2">Gross</th><th className="p-2">Action</th></tr></thead><tbody>{runs.map((r:any)=>(<tr key={r.id} className="border-t"><td className="p-2">{String(r.periodStart ?? '').slice(0,10)} - {String(r.periodEnd ?? '').slice(0,10)}</td><td className="p-2">{r.status}</td><td className="p-2">{r.grossTotal ?? ''}</td><td className="p-2">{r.status === 'DRAFT' && <button disabled={saving} onClick={()=>void approveRun(r.id)} className="px-2 py-1 border rounded text-xs">Request approval</button>}</td></tr>))}</tbody></table>{runs.length===0 && <p className="p-4 text-gray-500">No payroll runs.</p>}</div>
    </div>
  );
}
