export type Locale = "en" | "ta";

export interface LocalizedLabel {
  en: string;
  ta: string;
}

export interface PaiseRange {
  /** Inclusive lower bound, in paise. */
  min: number;
  /** Inclusive upper bound, in paise. */
  max: number;
}

export interface IssueTagDefinition {
  id: string;
  label: LocalizedLabel;
  /** Matching expertise id, or null when the issue is intentionally unfiltered. */
  expertise: string | null;
  urgency: "low" | "medium" | "high" | "critical";
  estimate_paise: PaiseRange;
}

export interface ExpertiseDefinition {
  id: string;
  label: LocalizedLabel;
}

export interface ServiceDefinition {
  id: string;
  label: LocalizedLabel;
  expertise: string | null;
}

export interface ServiceCategoryDefinition {
  id: string;
  label: LocalizedLabel;
  services: ServiceDefinition[];
}

export interface EnumDefinition {
  id: string;
  label: LocalizedLabel;
}

export interface Taxonomy {
  $schema_version: number;
  description: string;
  default_locale: Locale;
  supported_locales: Locale[];
  provider_kinds: EnumDefinition[];
  provider_statuses: EnumDefinition[];
  booking_statuses: EnumDefinition[];
  fuel_types: EnumDefinition[];
  transmissions: EnumDefinition[];
  urgencies: EnumDefinition[];
  kyc_document_types: EnumDefinition[];
  kyc_statuses: EnumDefinition[];
  kyc_upload_statuses: EnumDefinition[];
  kyc_scan_statuses: EnumDefinition[];
  kyc_rejection_reasons: EnumDefinition[];
  payment_methods: EnumDefinition[];
  payment_statuses: EnumDefinition[];
  payment_failure_reasons: EnumDefinition[];
  cancellation_reasons: EnumDefinition[];
  actor_roles: EnumDefinition[];
  booking_event_types: EnumDefinition[];
  booking_event_notes: EnumDefinition[];
  outbox_topics: EnumDefinition[];
  expertise: ExpertiseDefinition[];
  issue_tags: IssueTagDefinition[];
  service_categories: ServiceCategoryDefinition[];
}
