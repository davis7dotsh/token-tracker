import { expect, test } from 'bun:test';
import { decodeFilter, encodeHidden } from '../../src/lib/client/dashboard-url';
import { filtersOf, splitOf } from '../../src/lib/client/workbench-url';
import {
  applyWorkbenchPatch,
  defaultWorkbenchParams,
  parseWorkbenchUrl,
  serializeWorkbenchSearch,
} from '../../src/lib/ui/workbench/url';

test('literal filter strings survive Effect UI URL parsing and serialization verbatim', () => {
  for (const text of ['true', 'false', '[]', '{}', '[1]', '{"x": 1}', '["none","model,with,commas"]']) {
    const sp = new URLSearchParams();
    sp.set('models', text);
    sp.set('projects', text);
    const parsed = parseWorkbenchUrl(`?${sp.toString()}`);
    expect(parsed.models).toBe(text);
    expect(parsed.projects).toBe(text);
    const roundTripped = new URLSearchParams(serializeWorkbenchSearch(parsed));
    expect(roundTripped.get('models')).toBe(text);
    expect(roundTripped.get('projects')).toBe(text);
  }
});

test('parseWorkbenchUrl validates enums and page numbers with safe fallbacks', () => {
  const valid = parseWorkbenchUrl(
    '?range=30d&day=2026-10-03&split=projects&metric=cost&chart=line&sort=tokens&order=asc&page=3',
  );
  expect(valid).toMatchObject({
    range: '30d',
    day: '2026-10-03',
    split: 'projects',
    metric: 'cost',
    chart: 'line',
    sort: 'tokens',
    order: 'asc',
    page: 3,
    hasSplit: true,
    hasExcludedProjects: false,
  });

  const invalid = parseWorkbenchUrl('?range=999d&split=invalid&metric=nope&chart=pie&sort=bogus&order=sideways&page=0');
  expect(invalid).toMatchObject({
    ...defaultWorkbenchParams,
    hasSplit: true,
    hasExcludedProjects: false,
  });
});

test('explicit default split=models is preserved alongside legacy chartBy or breakdown params', () => {
  const parsed = parseWorkbenchUrl('?split=models&chartBy=projects');
  expect(parsed.split).toBe('models');
  expect(parsed.chartBy).toBe('projects');
  expect(parsed.hasSplit).toBe(true);
  expect(serializeWorkbenchSearch(parsed)).toBe('?split=models&chartBy=projects');

  const patched = applyWorkbenchPatch(parsed, { metric: 'cost' });
  expect(serializeWorkbenchSearch(patched)).toBe('?split=models&chartBy=projects&metric=cost');

  const switchedBack = applyWorkbenchPatch(parseWorkbenchUrl('?chartBy=projects'), { split: 'models' });
  expect(serializeWorkbenchSearch(switchedBack)).toBe('?split=models&chartBy=projects');

  const plainDefault = applyWorkbenchPatch(parseWorkbenchUrl('?split=projects'), { split: 'models' });
  expect(serializeWorkbenchSearch(plainDefault)).toBe('');
});

test('JSON-encoded hidden projects and explicit empty excludedProjects round-trip accurately', () => {
  const excludedProjects = encodeHidden(['github.com/ben/spike', 'name,with,commas']);
  expect(excludedProjects.startsWith('[')).toBe(true);
  const sp = new URLSearchParams({ excludedProjects });
  const parsed = parseWorkbenchUrl(`?${sp.toString()}`);
  expect(parsed.excludedProjects).toBe(excludedProjects);
  expect(parsed.hasExcludedProjects).toBe(true);
  expect(decodeFilter(parsed.excludedProjects)).toEqual(['github.com/ben/spike', 'name,with,commas']);
  expect(filtersOf(parseWorkbenchUrl('?models=claude-opus-4-6,gpt-5'))).toEqual({
    models: ['claude-opus-4-6', 'gpt-5'],
  });
  expect(
    splitOf(parseWorkbenchUrl('?split=models&chartBy=projects'), new URLSearchParams('?split=models&chartBy=projects')),
  ).toBe('models');

  const explicitNone = parseWorkbenchUrl('?excludedProjects=');
  expect(explicitNone.hasExcludedProjects).toBe(true);
  expect(explicitNone.excludedProjects).toBe('');
  expect(serializeWorkbenchSearch(explicitNone)).toBe('?excludedProjects=');
});

test('unrelated repeated URL parameters survive workbench control updates', () => {
  const parsed = parseWorkbenchUrl('?tag=a&tag=b&metric=tokens');
  const updated = applyWorkbenchPatch(parsed, { metric: 'cost' });
  expect(serializeWorkbenchSearch(updated)).toBe('?tag=a&tag=b&metric=cost');
  const reset = applyWorkbenchPatch(updated, { metric: 'tokens' });
  expect(serializeWorkbenchSearch(reset)).toBe('?tag=a&tag=b');
});
