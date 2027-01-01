'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

interface DashboardData {
  business: string;
  currency: string;
  monthToDate: number;
  receivables: number;
  payables: number;
}

export default function Dashboard() {
  const router = useRouter();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      setLoading(true);
      setError(null);
      try {
        // Call the dashboard API endpoint via the API client
        const res = await fetch('/api/v1/reports/dashboard', {
          credentials: 'include',
        });
        if (res.ok) {
          const json = await res.json();
          setData(json.data);
        } else {
          setError('Failed to load dashboard data');
        }
      } catch {
        setError('Failed to load dashboard data');
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  if (loading) return <div>Loading...</div>;
  if (error) return <div className="text-red-600">{error}</div>;
  if (!data) return null;

  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Dashboard</h1>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="p-4 bg-white dark:bg-gray-800 rounded-lg shadow">
          <div className="text-sm text-gray-500">Business</div>
          <div className="text-2xl font-semibold">{data.business}</div>
        </div>
        <div className="p-4 bg-white dark:bg-gray-800 rounded-lg shadow">
          <div className="text-sm text-gray-500">Currency</div>
          <div className="text-2xl font-semibold">{data.currency}</div>
        </div>
        <div className="p-4 bg-white dark:bg-gray-800 rounded-lg shadow">
          <div className="text-sm text-gray-500">Month to Date</div>
          <div className="text-2xl font-semibold">{data.monthToDate}</div>
        </div>
        <div className="p-4 bg-white dark:bg-gray-800 rounded-lg shadow">
          <div className="text-sm text-gray-500">Receivables</div>
          <div className="text-2xl font-semibold">{data.receivables}</div>
        </div>
      </div>
    </div>
  );
}
