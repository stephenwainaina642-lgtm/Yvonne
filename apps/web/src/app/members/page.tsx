'use client';
import { useEffect, useState } from 'react';
import { apiGet } from '../../lib/api';

export default function MembersPage() {
  const [orgs, setOrgs] = useState<any[]>([]);
  const [members, setMembers] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      try {
        const o = await apiGet<any[]>('/organizations');
        const list = Array.isArray(o.data) ? o.data : [];
        setOrgs(list);
        const orgId = list[0]?.id;
        if (orgId) {
          const m = await apiGet<any[]>(`/organizations/${orgId}/members`);
          setMembers(Array.isArray(m.data) ? m.data : []);
        }
      } catch (e: any) { setError(e.message); }
    })();
  }, []);
  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Members</h1>
      {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
      <p className="text-sm text-gray-600 mb-4">Organization: {orgs[0]?.name ?? '—'}</p>
      <div className="border rounded bg-white overflow-hidden">
        <table className="w-full text-sm"><thead className="bg-gray-50 text-left"><tr><th className="p-2">Name</th><th className="p-2">Email</th><th className="p-2">Roles</th></tr></thead>
          <tbody>{members.map((m:any)=>(<tr key={m.id} className="border-t"><td className="p-2">{m.user?.name ?? m.name ?? '-'}</td><td className="p-2">{m.user?.email ?? m.email ?? '-'}</td><td className="p-2">{(m.roles ?? []).map((r:any)=>r.role?.name ?? r.name ?? r).join(', ')}</td></tr>))}</tbody>
        </table>
        {members.length===0 && !error && <p className="p-4 text-gray-500">No members loaded.</p>}
      </div>
    </div>
  );
}
