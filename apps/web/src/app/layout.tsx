import './globals.css';
import AppShell from './layout-shell';

export const metadata = {
  title: 'Yvonne AI - Accounting SaaS',
  description: 'Multi-tenant, voice-enabled AI accounting by Nexalink',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
