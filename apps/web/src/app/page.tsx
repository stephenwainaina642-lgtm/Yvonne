'use client';

import Link from 'next/link';
import { Button } from '@/components/ui';

export default function Landing() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-gray-900 dark:to-gray-950">
      <div className="max-w-4xl mx-auto px-4 py-24">
        <h1 className="text-5xl font-bold tracking-tight mb-4">
          Yvonne AI
        </h1>
        <p className="text-xl text-gray-600 dark:text-gray-300 mb-8">
          Multi-tenant, voice-enabled AI accounting and financial operations platform by Nexalink
        </p>
        <div className="flex gap-4">
          <Link href="/login">
            <Button>Sign In</Button>
          </Link>
          <Link href="/register">
            <Button variant="secondary">Create Account</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
