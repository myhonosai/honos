import { redirect } from 'next/navigation';
export const dynamic = 'force-dynamic';
/** Old address. Texts from HON lives inside the School CRM menu now. */
export default function TextsFromHonPage(): never { redirect('/staff/settings/texts-from-hon'); }
