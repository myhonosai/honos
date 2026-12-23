import {
  validateAttendanceReportQuery, validateCampaignRevenueQuery, validateLeadFunnelQuery, verifyLeadFunnelReport, validateSchoolDashboardQuery, validateSchoolReportsQuery, verifyAttendanceReport, verifyCampaignRevenue, verifySchoolDashboard, verifySchoolReportLocations, verifySchoolReports,
  type AttendanceReport, type AttendanceReportQuery, type CampaignRevenueDays, type CampaignRevenueReport, type LeadFunnelDays, type LeadFunnelReport, type SchoolDashboard, type SchoolDashboardRange, type SchoolReportLocations, type SchoolReports,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/** School reports (R1, 0331): one same-origin GET with no key and no command header. The server decides every permission. */
export type ReportsErrorKind = 'SESSION' | 'DENIED' | 'TIMEZONE' | 'TOO_MANY' | 'UNAVAILABLE';
export class ReportsError extends Error { constructor(readonly kind: ReportsErrorKind) { super(kind); } }
export type ReportsScope = Readonly<{ organizationId: string; schoolId: string }>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const RESPONSE_MAX = 1_000_000;
const id = (value: string) => { if (!UUID.test(value)) throw new ReportsError('UNAVAILABLE'); return value.toLowerCase(); };

export function reportsErrorFor(status: number, code: string | null): ReportsError {
  if (status === 403) return new ReportsError('DENIED');
  if (status === 409 && code === 'SCHOOL_TIMEZONE_INVALID') return new ReportsError('TIMEZONE');
  if (status === 422 && code === 'SCHOOL_REPORTS_TOO_MANY_LOCATIONS') return new ReportsError('TOO_MANY');
  return new ReportsError('UNAVAILABLE');
}

async function get<T>(scope: ReportsScope, suffix: string, months: number, signal: AbortSignal, owned: () => boolean,
  verify: (data: unknown, query: { months?: number }) => T): Promise<T> {
  let query: { months?: number };
  try { query = validateSchoolReportsQuery({ months }); } catch { throw new ReportsError('UNAVAILABLE'); }
  return fetchVerified(`/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/reports/monthly${suffix}?months=${query.months}`,
    signal, owned, (data) => verify(data, query));
}

async function fetchVerified<T>(path: string, signal: AbortSignal, owned: () => boolean, verify: (data: unknown) => T): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, { method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      signal, headers: { Accept: 'application/json' } });
  } catch (error) { if (signal.aborted) throw error; throw new ReportsError('UNAVAILABLE'); }
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new ReportsError('SESSION'); }
  let value: unknown = null;
  if (!r.redirected && JSON_TYPE.test(r.headers.get('content-type') ?? '')) {
    const text = await r.text();
    if (text.length > RESPONSE_MAX) throw new ReportsError('UNAVAILABLE');
    try { value = JSON.parse(text) as unknown; } catch { value = null; }
  }
  const code = value && typeof value === 'object' && typeof (value as { code?: unknown }).code === 'string' ? (value as { code: string }).code : null;
  if (r.status !== 200) throw reportsErrorFor(r.status, code);
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data') || !Object.hasOwn(value, 'meta')) throw new Error('shape');
    return verify((value as { data: unknown }).data);
  } catch { throw new ReportsError('UNAVAILABLE'); }
}

export const schoolReportsApi = {
  /** AR1 (0633): the attendance report; week is any day of the week wanted, month is YYYY-MM or ALL (reporting.view here). */
  async attendance(scope: ReportsScope, input: AttendanceReportQuery, signal: AbortSignal, owned: () => boolean): Promise<AttendanceReport> {
    let query: AttendanceReportQuery;
    try { query = validateAttendanceReportQuery(input); } catch { throw new ReportsError('UNAVAILABLE'); }
    const search = new URLSearchParams();
    if (query.week !== undefined) search.set('week', query.week);
    if (query.month !== undefined) search.set('month', query.month);
    const suffix = search.size ? `?${search.toString()}` : '';
    return fetchVerified(`/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/reports/attendance${suffix}`,
      signal, owned, (data) => verifyAttendanceReport(data, scope.schoolId, query));
  },
  /** 0822: lead -> intro -> trial -> member for leads created in the period, by source and by the staff member who booked. */
  async leadFunnel(scope: ReportsScope, days: LeadFunnelDays, signal: AbortSignal, owned: () => boolean): Promise<LeadFunnelReport> {
    let query: { days?: LeadFunnelDays };
    try { query = validateLeadFunnelQuery({ days: String(days) }); } catch { throw new ReportsError('UNAVAILABLE'); }
    return fetchVerified(`/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/reports/lead-funnel?days=${query.days}`,
      signal, owned, (data) => verifyLeadFunnelReport(data, scope.schoolId, query));
  },
  /** CR1 (0765): leads, won, new memberships and money collected per campaign or lead source (reporting.view here). */
  async campaignRevenue(scope: ReportsScope, days: CampaignRevenueDays, signal: AbortSignal, owned: () => boolean): Promise<CampaignRevenueReport> {
    let query: { days?: CampaignRevenueDays };
    try { query = validateCampaignRevenueQuery({ days: String(days) }); } catch { throw new ReportsError('UNAVAILABLE'); }
    return fetchVerified(`/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/reports/campaign-revenue?days=${query.days}`,
      signal, owned, (data) => verifyCampaignRevenue(data, scope.schoolId, query));
  },
  /** R3 (0520): the dashboard for one range in school time (reporting.view here). */
  async dashboard(scope: ReportsScope, range: SchoolDashboardRange, signal: AbortSignal, owned: () => boolean): Promise<SchoolDashboard> {
    let query: { range?: SchoolDashboardRange };
    try { query = validateSchoolDashboardQuery({ range }); } catch { throw new ReportsError('UNAVAILABLE'); }
    return fetchVerified(`/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/reports/dashboard?range=${query.range}`,
      signal, owned, (data) => verifySchoolDashboard(data, scope.schoolId, query));
  },
  /** This school's months (reporting.view here). */
  read(scope: ReportsScope, months: number, signal: AbortSignal, owned: () => boolean): Promise<SchoolReports> {
    return get(scope, '', months, signal, owned, (data, query) => verifySchoolReports(data, scope.schoolId, query));
  },
  /** R2 (0332): every location of this organization where the same person may see reports. */
  locations(scope: ReportsScope, months: number, signal: AbortSignal, owned: () => boolean): Promise<SchoolReportLocations> {
    return get(scope, '/locations', months, signal, owned, (data, query) => verifySchoolReportLocations(data, scope.organizationId, scope.schoolId, query));
  },
};
export type SchoolReportsApi = typeof schoolReportsApi;
