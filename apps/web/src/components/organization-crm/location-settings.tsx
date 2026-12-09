'use client';
import React, { useState } from 'react';
import type { OrganizationCrm } from '@hon/contracts';
import { SchoolDemoDataSettings } from '../school-demo-data/school-demo-data';
import type { DemoDataApi } from '../school-demo-data/http';
import { schoolShellHref, SCHOOL_SHELL_NAV } from '../school-shell/catalog';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
type Location = OrganizationCrm['locations'][number];

/** The location shown first: the one this page was opened through when it is in the group, otherwise the first location. */
export function initialSettingsLocation(locations: readonly Location[], current: string | null): string | null {
  return locations.find((l) => l.schoolId === current)?.schoolId ?? locations[0]?.schoolId ?? null;
}

/**
 * Organization CRM > Settings (owner 2026-12-09): one location is always picked, and its settings open right here, so the
 * group owner never has to choose a school in School CRM first. Starts with demo data; every read and command goes to the
 * picked location's own path and the server checks access there again. Switching location starts that location's panel fresh.
 */
export function OrganizationLocationSettings({ t, organizationId, locations, initialSchoolId, demoApi }: {
  t: T; organizationId: string; locations: readonly Location[]; initialSchoolId: string | null; demoApi?: DemoDataApi;
}): React.ReactElement {
  const [picked, setPicked] = useState<string | null>(() => initialSettingsLocation(locations, initialSchoolId));
  const schoolId = locations.some((l) => l.schoolId === picked) ? picked : initialSettingsLocation(locations, null);
  const location = locations.find((l) => l.schoolId === schoolId) ?? null;
  const settingsRoute = SCHOOL_SHELL_NAV.find((i) => i.key === 'settings')?.routes[0] ?? null;
  if (!location) return <p className={styles.intro} role="status" data-testid="organization-settings-none">{t('setNoLocations')}</p>;
  const scope = { organizationId, schoolId: location.schoolId };
  return <div className={styles.panel} data-testid="organization-settings">
    <p className={styles.intro}>{t('setIntro')}</p>
    <fieldset className={styles.tabs} data-testid="organization-settings-locations">
      <legend>{t('setLocation')}</legend>
      {locations.map((l) => <button key={l.schoolId} type="button" className={styles.tab} aria-pressed={l.schoolId === location.schoolId}
        onClick={() => setPicked(l.schoolId)}>{l.name}</button>)}
    </fieldset>
    <SchoolDemoDataSettings key={location.schoolId} scope={scope} {...(demoApi ? { api: demoApi } : {})}/>
    {/* The School CRM shell opens on the location named in the link (server-verified), whatever school was chosen before. */}
    {settingsRoute ? <p><a href={schoolShellHref({ ...settingsRoute, scoped: true }, scope)}>{t('setOpenSchool', { location: location.name })}</a></p> : null}
  </div>;
}
