import type { Metadata } from 'next';
import { HON_DEMO_LANGUAGES, type HonDemoLanguage } from '@hon/contracts';
import { HonDemoPage } from '../../components/hon-demo/demo-page';

export const metadata: Metadata = { title: 'Book a HON OS demo', referrer: 'strict-origin-when-cross-origin', robots: { index: false, follow: false } };

export default async function DemoPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const lang = (await searchParams).lang;
  const language: HonDemoLanguage = typeof lang === 'string' && (HON_DEMO_LANGUAGES as readonly string[]).includes(lang) ? lang as HonDemoLanguage : 'en';
  return <HonDemoPage language={language}/>;
}
