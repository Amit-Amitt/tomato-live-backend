export type Coordinates = { lat: number; lng: number };
export type RiderLocation = Coordinates & { riderId: string; timestamp: string };
export type NearbyRider = RiderLocation & {
  distanceKm: number;
  capacity: number;
  availableCapacity: number;
};
