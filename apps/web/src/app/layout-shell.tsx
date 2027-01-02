'use client';

import Link from 'next/link';

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/invoices', label: 'Invoices' },
  { href: '/bills', label: 'Bills' },
  { href: '/expenses', label: 'Expenses' },
  { href: '/customers', label: 'Customers' },
  { href: '/suppliers', label: 'Suppliers' },
  { href: '/journals', label: 'Journals' },
  { href: '/accounts', label: 'Accounts' },
  { href: '/reports', label: 'Reports' },
  { href: '/banking', label: 'Banking' },
  { href: '/documents', label: 'Documents' },
  { href: '/approvals', label: 'Approvals' },
  { href: '/payroll', label: 'Payroll' },
  { href: '/tax', label: 'Tax' },
  { href: '/integrations', label: 'Integrations' },
  { href: '/communications', label: 'Communications' },
  { href: '/members', label: 'Members' },
  { href: '/billing', label: 'Billing' },
  { href: '/audit', label: 'Audit' },
  { href: '/status', label: 'Status' },
];

export default function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <nav className="bg-white dark:bg-gray-800 border-b px-6 py-3">
        <Link href="/" className="text-xl font-bold">Yvonne</Link>
      </nav>
      <div className="flex">
        <aside className="w-48 bg-gray-100 dark:bg-gray-800 border-r p-4 space-y-1">
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="block px-3 py-2 rounded-md hover:bg-gray-200 dark:hover:bg-gray-700"
            >
              {item.label}
            </Link>
          ))}
        </aside>
        <main className="flex-1 p-6">{children}</main>
      </div>
    </div>
  );
}
