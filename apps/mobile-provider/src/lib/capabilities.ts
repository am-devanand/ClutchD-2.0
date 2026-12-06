import type { ProviderKind } from "@clutchd/contracts";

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
