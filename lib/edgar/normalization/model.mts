import type { Observation } from '../schema.mts';
import type { Metric } from './registry.mts';
export type Source = { taxonomy: 'us-gaap'; concept: string; unit: string; observation: Observation };
export type Period = { kind: 'annual' | 'quarter' | 'ytd' | 'instant' | 'ttm'; start: string | null; end: string; fiscalYearEnd: string | null; fiscalLabel?: string | null; quarter: number | null };
export type Selection = { metric: Metric; period: Period; scope: 'consolidated' | 'parent' | 'per-share'; methodologyVersion: string; asOf: string; status: 'reported' | 'derived' | 'missing' | 'conflicted' | 'noncomparable'; value: number | null; unit: string; reason: string; sources: Source[]; history?: Source[]; operands?: Selection[] };
