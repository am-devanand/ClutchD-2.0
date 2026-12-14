import type { ProviderKind } from "@clutchd/contracts";
import { expertiseOptions, getService } from "@clutchd/domain";

export interface CapabilityOption {
  kind: ProviderKind;
  labelKey:
    | "capability.mechanic"
    | "capability.virtual_garage"
    | "capability.physical_garage";
  bodyKey:
    | "capability.mechanicBody"
    | "capability.virtual_garageBody"
    | "capability.physical_garageBody";
  recommended: boolean;
}

/** Virtual Garage is the first provider workflow, so it leads the list. */
export const capabilityOptions: readonly CapabilityOption[] = [
  {
    kind: "virtual_garage",
    labelKey: "capability.virtual_garage",
    bodyKey: "capability.virtual_garageBody",
    recommended: true,
  },
  {
    kind: "mechanic",
    labelKey: "capability.mechanic",
    bodyKey: "capability.mechanicBody",
    recommended: false,
  },
  {
    kind: "physical_garage",
    labelKey: "capability.physical_garage",
    bodyKey: "capability.physical_garageBody",
    recommended: false,
  },
];

export const COIMBATORE_CENTRE = { lat: 11.0168, lon: 76.9558 } as const;

/**
 * Expertise implied by the selected canonical services.
 *
 * The taxonomy owns the mapping, so the app never keeps a second table. The
 * API derives the same union from the submitted services, which keeps the two
 * sides of the wire in agreement without a client-side rule.
 */
export function expertiseForServices(serviceIds: readonly string[]): string[] {
  const derived = new Set<string>();
  for (const serviceId of serviceIds) {
    const expertise = getService(serviceId)?.expertise;
    if (expertise) derived.add(expertise);
  }
  return [...derived].sort();
}

/**
 * Expertise to send when editing an existing provider.
 *
 * The saved expertise is preserved. A provider may declare expertise that its
 * services do not imply (the existing V1 rule), so an edit must not silently
 * remove dispatch eligibility the owner never chose to remove.
 */
export function expertiseForUpdate(
  existingExpertise: readonly string[],
  serviceIds: readonly string[],
): string[] {
  return [
    ...new Set([...existingExpertise, ...expertiseForServices(serviceIds)]),
  ].sort();
}

/** True only for an id that exists in the canonical taxonomy. */
export function isKnownService(serviceId: string): boolean {
  return getService(serviceId) !== null;
}

const KNOWN_EXPERTISE: ReadonlySet<string> = new Set(
  expertiseOptions.map((item) => item.id),
);

export function isKnownExpertise(expertiseId: string): boolean {
  return KNOWN_EXPERTISE.has(expertiseId);
}

/** Canonical ids present in `values` that the taxonomy does not know. */
export function unknownServiceIds(serviceIds: readonly string[]): string[] {
  return serviceIds.filter((serviceId) => !isKnownService(serviceId));
}

export function unknownExpertiseIds(expertiseIds: readonly string[]): string[] {
  return expertiseIds.filter((expertiseId) => !isKnownExpertise(expertiseId));
}
