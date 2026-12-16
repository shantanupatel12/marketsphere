import './globals.css';
import type { ReactNode } from 'react';

export const metadata = { title: 'MarketSphere — good things, found together', description: 'Discover independent makers and thoughtful finds from the MarketSphere marketplace.' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (<html lang="en"><body>{children}</body></html>);
}
