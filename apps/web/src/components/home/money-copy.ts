/** Money at a glance cards on School Home (Manus CRM gap list item 12, owner 2026-12-15): en/ko/es. */
const en = {
  title: 'Money at a glance',
  paymentsTitle: 'Payments due', pastDue: 'Past due', notDue: 'Not due yet', invoices: '{count} invoices', invoice: '1 invoice', nothingDue: 'Nothing is waiting to be paid.',
  paymentsOpen: 'Open payments',
  salesTitle: 'Today’s front-desk sales', salesLine: '{count} sales', saleLine: '1 sale', noSales: 'No sales at the register yet today.',
  salesOpen: 'Open the register',
  cardsTitle: 'Attendance cards to hand out', cardsLine: '{count} active students have no card', cardLine: '1 active student has no card', cardsNone: 'Every active student has a card.',
  cardsAtLeast: 'At least {count} active students have no card', cardsCheck: 'Open the cards page to check every student.',
  cardsOpen: 'Print cards',
  loading: 'Loading…', unavailable: 'Could not be loaded right now.',
};
export type MoneyKey = keyof typeof en;
const ko: Record<MoneyKey, string> = {
  title: '한눈에 보는 매출',
  paymentsTitle: '받을 금액', pastDue: '연체', notDue: '아직 기한 전', invoices: '청구서 {count}건', invoice: '청구서 1건', nothingDue: '받을 금액이 없습니다.',
  paymentsOpen: '미수금 보기',
  salesTitle: '오늘 데스크 판매', salesLine: '판매 {count}건', saleLine: '판매 1건', noSales: '오늘은 아직 판매가 없습니다.',
  salesOpen: 'POS 열기',
  cardsTitle: '나눠 줄 출석 카드', cardsLine: '카드가 없는 수련생 {count}명', cardLine: '카드가 없는 수련생 1명', cardsNone: '모든 수련생이 카드를 가지고 있습니다.',
  cardsAtLeast: '카드가 없는 수련생 최소 {count}명', cardsCheck: '카드 페이지에서 모든 수련생을 확인하세요.',
  cardsOpen: '카드 인쇄',
  loading: '불러오는 중…', unavailable: '지금은 불러올 수 없습니다.',
};
const es: Record<MoneyKey, string> = {
  title: 'Dinero de un vistazo',
  paymentsTitle: 'Pagos pendientes', pastDue: 'Vencidos', notDue: 'Aún no vencen', invoices: '{count} facturas', invoice: '1 factura', nothingDue: 'No hay nada pendiente de pago.',
  paymentsOpen: 'Ver pagos pendientes',
  salesTitle: 'Ventas de hoy en recepción', salesLine: '{count} ventas', saleLine: '1 venta', noSales: 'Todavía no hay ventas hoy.',
  salesOpen: 'Abrir la caja',
  cardsTitle: 'Tarjetas de asistencia por entregar', cardsLine: '{count} alumnos activos sin tarjeta', cardLine: '1 alumno activo sin tarjeta', cardsNone: 'Todos los alumnos activos tienen tarjeta.',
  cardsAtLeast: 'Al menos {count} alumnos activos sin tarjeta', cardsCheck: 'Abra la página de tarjetas para revisar a todos los alumnos.',
  cardsOpen: 'Imprimir tarjetas',
  loading: 'Cargando…', unavailable: 'No se pudo cargar ahora.',
};
const TABLES: Record<string, Record<MoneyKey, string>> = { en, ko, es };
export function moneyText(language: string, key: MoneyKey, vars: Record<string, string | number> = {}): string {
  const table = TABLES[language.slice(0, 2)] ?? en;
  return (table[key] ?? en[key]).replace(/\{(\w+)\}/g, (whole, name: string) => (vars[name] !== undefined ? String(vars[name]) : whole));
}
