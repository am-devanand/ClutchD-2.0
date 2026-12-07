import { useEffect, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import MapView, {
  Marker,
  type LatLng,
  type MapPressEvent,
  type MarkerDragStartEndEvent,
} from "react-native-maps";

import { colors, radius, spacing } from "@clutchd/mobile-core/theme";
import { AppText, Card } from "@clutchd/mobile-core/ui";

import { nativeMapAvailable, resolveGoogleMapsKey } from "../lib/maps.ts";
import { COIMBATORE_CENTRE, type LatLon } from "../lib/service-area.ts";

/** Build-time key. Empty when the owner has not configured Android Maps. */
export const GOOGLE_MAPS_KEY = resolveGoogleMapsKey(
  process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY,
);

export interface LocationPickerProps {
  point: LatLon;
  onPick: (point: LatLon) => void;
  unavailableLabel: string;
  mapLabel: string;
  markerLabel: string;
}

/**
 * Native map with a draggable pin.
 *
 * iOS uses Apple Maps (no key). Android uses Google Maps and is only mounted
 * when a real key is present; otherwise the parent's address search and
 * current-location buttons remain, so the customer is never blocked and the
 * app never mounts a map that cannot render.
 */
export function LocationPicker({
  point,
  onPick,
  unavailableLabel,
  mapLabel,
  markerLabel,
}: LocationPickerProps) {
  const mapRef = useRef<MapView | null>(null);
  const available = nativeMapAvailable(Platform.OS, GOOGLE_MAPS_KEY);

  useEffect(() => {
    if (!available) return;
    mapRef.current?.animateToRegion(
      {
        latitude: point.lat,
        longitude: point.lon,
        latitudeDelta: 0.02,
        longitudeDelta: 0.02,
      },
      250,
    );
  }, [available, point.lat, point.lon]);

  if (!available) {
    return (
      <Card style={styles.notice}>
        <AppText variant="bodyStrong">{unavailableLabel}</AppText>
      </Card>
    );
  }

  const handlePress = (event: MapPressEvent) => {
    const coordinate = event.nativeEvent.coordinate;
    if (coordinate) onPick({ lat: coordinate.latitude, lon: coordinate.longitude });
  };

  const handleDragEnd = (event: MarkerDragStartEndEvent) => {
    const coordinate: LatLng = event.nativeEvent.coordinate;
    onPick({ lat: coordinate.latitude, lon: coordinate.longitude });
  };

  return (
    <View style={styles.mapWrap}>
      <MapView
        ref={mapRef}
        style={styles.map}
        initialRegion={{
          latitude: point.lat || COIMBATORE_CENTRE.lat,
          longitude: point.lon || COIMBATORE_CENTRE.lon,
          latitudeDelta: 0.02,
          longitudeDelta: 0.02,
        }}
        onPress={handlePress}
        accessibilityLabel={mapLabel}
      >
        <Marker
          coordinate={{ latitude: point.lat, longitude: point.lon }}
          draggable
          onDragEnd={handleDragEnd}
          pinColor={colors.electric}
          accessibilityLabel={markerLabel}
        />
      </MapView>
    </View>
  );
}

const styles = StyleSheet.create({
  mapWrap: {
    height: 240,
    borderRadius: radius.lg,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  map: {
    flex: 1,
  },
  notice: {
    gap: spacing.xs,
  },
});
