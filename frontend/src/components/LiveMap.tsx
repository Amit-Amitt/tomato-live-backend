import { CircleMarker, MapContainer, Popup, TileLayer } from 'react-leaflet';
import type { Coordinate } from '../lib/api';
import { Empty } from './ui';

export function LiveMap({
  restaurant,
  delivery,
  rider,
}: {
  restaurant?: Coordinate | null;
  delivery?: Coordinate | null;
  rider?: Coordinate | null;
}) {
  const center = rider ?? restaurant ?? delivery;
  if (!center)
    return (
      <Empty
        title="No authorized location yet"
        detail="Open an accessible order with a fresh rider location to see live movement."
      />
    );
  return (
    <div className="h-[320px] overflow-hidden rounded-2xl border border-slate-200">
      <MapContainer
        key={`${center.lat.toFixed(2)}:${center.lng.toFixed(2)}`}
        center={[center.lat, center.lng]}
        zoom={13}
        scrollWheelZoom={false}
        className="h-full w-full"
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {restaurant && (
          <CircleMarker
            center={[restaurant.lat, restaurant.lng]}
            radius={9}
            pathOptions={{ color: '#192532', fillColor: '#192532', fillOpacity: 1 }}
          >
            <Popup>Restaurant</Popup>
          </CircleMarker>
        )}
        {delivery && (
          <CircleMarker
            center={[delivery.lat, delivery.lng]}
            radius={9}
            pathOptions={{ color: '#e49d34', fillColor: '#e49d34', fillOpacity: 1 }}
          >
            <Popup>Delivery</Popup>
          </CircleMarker>
        )}
        {rider && (
          <CircleMarker
            center={[rider.lat, rider.lng]}
            radius={11}
            pathOptions={{ color: '#db3934', fillColor: '#db3934', fillOpacity: 1 }}
          >
            <Popup>Fresh rider location</Popup>
          </CircleMarker>
        )}
      </MapContainer>
    </div>
  );
}
