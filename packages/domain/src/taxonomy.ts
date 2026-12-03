import taxonomyJson from "../taxonomy.json" with { type: "json" };
import type {
  EnumDefinition,
  ExpertiseDefinition,
  IssueTagDefinition,
  Locale,
  LocalizedLabel,
  PaiseRange,
  ServiceCategoryDefinition,
  ServiceDefinition,
  Taxonomy,
} from "./types.ts";

export const taxonomy = taxonomyJson as Taxonomy;

const issueTagIndex = new Map<string, IssueTagDefinition>(
  taxonomy.issue_tags.map((tag) => [tag.id, tag]),
);

const expertiseIndex = new Map<string, ExpertiseDefinition>(
  taxonomy.expertise.map((item) => [item.id, item]),
);

const serviceIndex = new Map<string, ServiceDefinition & { category_id: string }>();
for (const category of taxonomy.service_categories) {
  for (const service of category.services) {
    serviceIndex.set(service.id, { ...service, category_id: category.id });
  }
}

export const issueTags: readonly IssueTagDefinition[] = taxonomy.issue_tags;
export const expertiseOptions: readonly ExpertiseDefinition[] = taxonomy.expertise;
export const serviceCategories: readonly ServiceCategoryDefinition[] = taxonomy.service_categories;

/** All services flattened, each carrying its category id. */
export function allServices(): Array<ServiceDefinition & { category_id: string }> {
  return [...serviceIndex.values()];
}

export function getIssueTag(id: string | null | undefined): IssueTagDefinition | null {
  if (!id) return null;
  return issueTagIndex.get(id) ?? null;
}

export function getExpertise(id: string | null | undefined): ExpertiseDefinition | null {
  if (!id) return null;
  return expertiseIndex.get(id) ?? null;
}

export function getService(id: string | null | undefined) {
  if (!id) return null;
  return serviceIndex.get(id) ?? null;
}

export function issueTagToExpertise(tag: string | null | undefined): string | null {
  return getIssueTag(tag)?.expertise ?? null;
}

export function estimateForIssue(tag: string | null | undefined): PaiseRange {
  return getIssueTag(tag)?.estimate_paise ?? { min: 50000, max: 500000 };
}

export function labelFor(
  item: { label: LocalizedLabel } | null | undefined,
  locale: Locale = taxonomy.default_locale,
): string {
  if (!item) return "";
  return item.label[locale] ?? item.label.en;
}

export function enumLabel(
  items: readonly EnumDefinition[],
  id: string,
  locale: Locale = taxonomy.default_locale,
): string {
  return labelFor(items.find((item) => item.id === id), locale) || id;
}

export function bookingStatusLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.booking_statuses, id, locale);
}

export function providerKindLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.provider_kinds, id, locale);
}

export function providerStatusLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.provider_statuses, id, locale);
}

export function fuelTypeLabel(id: string | null | undefined, locale: Locale = "en"): string {
  if (!id) return "";
  return enumLabel(taxonomy.fuel_types, id, locale);
}

export function transmissionLabel(id: string | null | undefined, locale: Locale = "en"): string {
  if (!id) return "";
  return enumLabel(taxonomy.transmissions, id, locale);
}

export function urgencyLabel(id: string, locale: Locale = "en"): string {
  const labels: Record<string, LocalizedLabel> = {
    low: { en: "Low urgency", ta: "குறைந்த அவசரம்" },
    medium: { en: "Medium urgency", ta: "நடுத்தர அவசரம்" },
    high: { en: "High urgency", ta: "அதிக அவசரம்" },
    critical: { en: "Critical urgency", ta: "மிக அவசரம்" },
  };
  return labelFor(labels[id] ? { label: labels[id] } : null, locale) || id;
}
