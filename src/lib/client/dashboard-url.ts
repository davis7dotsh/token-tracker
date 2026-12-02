import type { UsageQuery } from '../shared/domain';

export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) =>
      | { readonly value: Output }
      | { readonly issues: readonly { readonly path?: readonly PropertyKey[]; readonly message: string }[] };
    readonly types?: { readonly input: Input; readonly output: Output };
  };
}

export const filterKeys = ['harnesses', 'providers', 'models', 'devices', 'projects'] as const;
export const breakdownGroups = ['harnesses', 'models', 'providers', 'devices', 'projects'] as const;
export const chartGroups = ['harnesses', 'providers', 'models', 'projects'] as const;
export type ChartGrouping = (typeof chartGroups)[number];
const rangeValues = ['today', '7d', '30d', '90d', '6m'] as const;
export type DashboardRange = (typeof rangeValues)[number];
export const defaultDashboardRange: DashboardRange = '7d';
export const dashboardRanges = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: '6m', label: '6 months' },
] as const satisfies readonly { value: DashboardRange; label: string }[];

const literal = <const Value extends string>(value: unknown, values: readonly Value[], fallback: Value) =>
  values.find((entry) => entry === value) ?? fallback;
const text = (value: unknown) => (typeof value === 'string' ? value : '');

export const decodeFilter = (value: string) => {
  if (value === '') return undefined;
  if (value === 'none') return [];
  if (value.startsWith('[')) {
    try {
      const decoded: unknown = JSON.parse(value);
      if (!Array.isArray(decoded) || !decoded.every((item) => typeof item === 'string')) return undefined;
      return [...new Set(decoded)];
    } catch {
      return undefined;
    }
  }
  return [
    ...new Set(
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
};

export const encodeFilter = (values: readonly string[] | undefined) => {
  if (values === undefined) return '';
  if (!values.length) return 'none';
  const unique = [...new Set(values)];
  return unique.some(
    (value) =>
      value === '' || value.includes(',') || value === 'none' || value.startsWith('[') || value !== value.trim(),
  )
    ? JSON.stringify(unique)
    : unique.join(',');
};

// An empty hidden list encodes to no param. A param that is present but
// empty is instead an explicit "hide nothing" link: the page's URL cleanup
// rewrites it to `none` so it survives reloads rather than falling back to
// this browser's stored list.
export const encodeHidden = (values: readonly string[] | undefined) => (values?.length ? encodeFilter(values) : '');
const decodeHidden = (value: string) => {
  const values = decodeFilter(value);
  return values?.length ? values : undefined;
};

const validateDashboardParams = (input: unknown, range: DashboardRange = defaultDashboardRange) => {
  const value = typeof input === 'object' && input !== null ? input : {};
  const field = (key: string) => (key in value ? Reflect.get(value, key) : undefined);
  const page = field('page');
  return {
    range: literal(field('range'), rangeValues, range),
    harnesses: text(field('harnesses')),
    providers: text(field('providers')),
    models: text(field('models')),
    devices: text(field('devices')),
    projects: text(field('projects')),
    excludedProjects: text(field('excludedProjects')),
    metric: literal(field('metric'), ['tokens', 'cost'], 'tokens'),
    breakdown: literal(field('breakdown'), breakdownGroups, 'models'),
    chartBy: literal(field('chartBy'), chartGroups, 'models'),
    expanded: field('expanded') === true,
    search: text(field('search')),
    sort: literal(field('sort'), ['tokens', 'lastActiveAt'], 'lastActiveAt'),
    page: typeof page === 'number' && Number.isSafeInteger(page) && page >= 1 ? page : 1,
  };
};
type DashboardUrlState = ReturnType<typeof validateDashboardParams>;

// Runed only needs Standard Schema's synchronous validation interface. Keep
// URL parsing independent of the server's Effect schema/runtime bundle.
// Its defaults are omitted from the URL, so the browser's chosen default must
// be used by the schema while other selections stay explicit in shared links.
// Hidden projects always default to none: the dashboard writes this browser's
// stored list into the URL on mount, so shared links carry it explicitly.
export const dashboardUrlSchemaFor = (range: DashboardRange): StandardSchemaV1<unknown, DashboardUrlState> => ({
  '~standard': {
    version: 1 as const,
    vendor: 'token-tracker',
    validate: (input: unknown) =>
      typeof input !== 'object' || input === null || Array.isArray(input)
        ? { issues: [{ path: [], message: 'Expected object' }] }
        : { value: validateDashboardParams(input, range) },
  },
});
export const dashboardUrlSchema = dashboardUrlSchemaFor(defaultDashboardRange);

const defaultRangeKey = 'token-tracker-default-range';
export const readDefaultRange = (): DashboardRange => {
  if (typeof window === 'undefined') return defaultDashboardRange;
  try {
    const stored = localStorage.getItem(defaultRangeKey);
    return rangeValues.find((range) => range === stored) ?? defaultDashboardRange;
  } catch {
    return defaultDashboardRange;
  }
};
export const saveDefaultRange = (range: DashboardRange) => {
  try {
    localStorage.setItem(defaultRangeKey, range);
  } catch {
    /* The dashboard keeps its built-in default. */
  }
};

const hiddenProjectsKey = 'token-tracker-hidden-projects';
export const readHiddenProjects = (): readonly string[] => {
  if (typeof window === 'undefined') return [];
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(hiddenProjectsKey) ?? '[]');
    return Array.isArray(stored) && stored.every((item) => typeof item === 'string') ? [...new Set(stored)] : [];
  } catch {
    return [];
  }
};
export const saveHiddenProjects = (projects: readonly string[]) => {
  try {
    localStorage.setItem(hiddenProjectsKey, JSON.stringify([...new Set(projects)]));
  } catch {
    /* Hidden projects remain in the current URL. */
  }
};

export const usageQueryFromParams = (params: DashboardUrlState, timezone: string): UsageQuery => {
  const harnesses = decodeFilter(params.harnesses);
  const providers = decodeFilter(params.providers);
  const models = decodeFilter(params.models);
  const devices = decodeFilter(params.devices);
  const projects = decodeFilter(params.projects);
  const excludedProjects = decodeHidden(params.excludedProjects);
  return {
    range: params.range,
    timezone,
    ...(harnesses !== undefined ? { harnesses } : {}),
    ...(providers !== undefined ? { providers } : {}),
    ...(models !== undefined ? { models } : {}),
    ...(devices !== undefined ? { devices } : {}),
    ...(projects !== undefined ? { projects } : {}),
    ...(excludedProjects !== undefined ? { excludedProjects } : {}),
  };
};

export const normalizedDashboardParams = (params: DashboardUrlState) => ({
  range: params.range,
  harnesses: encodeFilter(decodeFilter(params.harnesses)),
  providers: encodeFilter(decodeFilter(params.providers)),
  models: encodeFilter(decodeFilter(params.models)),
  devices: encodeFilter(decodeFilter(params.devices)),
  projects: encodeFilter(decodeFilter(params.projects)),
  // Preserve an explicit `none`; encoding it to '' would drop the param and
  // let a reload fall back to the stored hidden list.
  excludedProjects: params.excludedProjects === 'none' ? 'none' : encodeHidden(decodeHidden(params.excludedProjects)),
  metric: params.metric,
  breakdown: params.breakdown,
  chartBy: params.chartBy,
  expanded: params.expanded,
  search: params.search,
  sort: params.sort,
  page: params.page,
});
