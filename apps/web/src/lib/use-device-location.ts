"use client";

/**
 * The React hook around `location.ts`. Kept separate so the pure helpers can be
 * unit tested with `node --test` without pulling in React.
 */

import { useCallback, useState } from "react";
import { requestDeviceLocation, type Coords, type GeolocationState } from "./location";

export interface UseDeviceLocation {
  state: GeolocationState;
  coords: Coords | null;
  /** Ask for the device position. Returns the coordinates or null on failure. */
  locate: () => Promise<Coords | null>;
  reset: () => void;
}

export function useDeviceLocation(): UseDeviceLocation {
  const [state, setState] = useState<GeolocationState>("idle");
  const [coords, setCoords] = useState<Coords | null>(null);

  const locate = useCallback(async () => {
    setState("locating");
    const result = await requestDeviceLocation();
    if (result.ok) {
      setCoords(result.coords);
      setState("granted");
      return result.coords;
    }
    setState(result.state);
    return null;
  }, []);

  const reset = useCallback(() => {
    setState("idle");
    setCoords(null);
  }, []);

  return { state, coords, locate, reset };
}
