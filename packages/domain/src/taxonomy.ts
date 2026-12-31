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

/**
 * Canonical enum registries. Each helper below reads the same JSON so a new
 * backend state cannot reach a screen without an English and Tamil label.
 * Unknown ids deliberately fall back to the raw id rather than a known label,
 * so an unmapped state is never silently mislabelled as a valid one.
 */
export type StatusKind = "booking" | "payment" | "kyc" | "provider";

const enumRegistries = {
  booking: taxonomy.booking_statuses,
  payment: taxonomy.payment_statuses,
  kyc: taxonomy.kyc_statuses,
  provider: taxonomy.provider_statuses,
} as const satisfies Record<StatusKind, readonly EnumDefinition[]>;

export const fuelTypes: readonly EnumDefinition[] = taxonomy.fuel_types;
export const transmissions: readonly EnumDefinition[] = taxonomy.transmissions;
export const cancellationReasons: readonly EnumDefinition[] = taxonomy.cancellation_reasons;
export const kycDocumentTypes: readonly EnumDefinition[] = taxonomy.kyc_document_types;
export const kycRejectionReasons: readonly EnumDefinition[] = taxonomy.kyc_rejection_reasons;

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
  return enumLabel(taxonomy.urgencies, id, locale);
}

export function kycDocumentTypeLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.kyc_document_types, id, locale);
}

export function kycStatusLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.kyc_statuses, id, locale);
}

export function kycUploadStatusLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.kyc_upload_statuses, id, locale);
}

export function kycScanStatusLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.kyc_scan_statuses, id, locale);
}

export function kycRejectionReasonLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.kyc_rejection_reasons, id, locale);
}

export function paymentMethodLabel(id: string | null | undefined, locale: Locale = "en"): string {
  if (!id) return "";
  return enumLabel(taxonomy.payment_methods, id, locale);
}

export function paymentStatusLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.payment_statuses, id, locale);
}

export function paymentFailureReasonLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.payment_failure_reasons, id, locale);
}

export function cancellationReasonLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.cancellation_reasons, id, locale);
}

export function actorRoleLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.actor_roles, id, locale);
}

export function bookingEventTypeLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.booking_event_types, id, locale);
}

/**
 * Known system notes are localised; a free-text note written by a person is
 * returned unchanged because it is not an enum.
 */
export function bookingEventNoteLabel(note: string | null | undefined, locale: Locale = "en"): string {
  if (!note) return "";
  const match = taxonomy.booking_event_notes.find((item) => item.id === note);
  return match ? labelFor(match, locale) : note;
}

export function outboxTopicLabel(id: string, locale: Locale = "en"): string {
  return enumLabel(taxonomy.outbox_topics, id, locale);
}

/**
 * Resolve a status for a known entity kind. The kind is required because ids
 * such as ``cancelled`` and ``pending`` exist in more than one registry with
 * (currently) different wording. An unknown id returns itself.
 */
export function statusLabel(
  kind: StatusKind,
  id: string | null | undefined,
  locale: Locale = "en",
): string {
  if (!id) return "";
  return enumLabel(enumRegistries[kind], id, locale);
}
