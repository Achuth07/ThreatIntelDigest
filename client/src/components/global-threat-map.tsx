import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ComposableMap, Geographies, Geography, Marker, ZoomableGroup } from 'react-simple-maps';
import { Minus, Plus } from 'lucide-react';
import { Panel } from '@/components/dashboard/panel';
import { RankedTable } from '@/components/dashboard/ranked-table';
import { Skeleton } from '@/components/ui/skeleton';

// GeoJSON for the world map
const geoUrl = 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json';

interface MapPoint {
  name: string;
  coordinates: [number, number]; // [lon, lat]
  type: string;
  country: string;
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
function countryName(code: string) {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code || 'Unknown';
  }
}

function countByCountry(points: MapPoint[]) {
  const counts = new Map<string, number>();
  for (const { country } of points) counts.set(countryName(country), (counts.get(countryName(country)) ?? 0) + 1);
  return [...counts].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

export function GlobalThreatMap() {
  const [view, setView] = useState<{ coordinates: [number, number]; zoom: number }>({ coordinates: [10, 8], zoom: MIN_ZOOM });
  const { data, isLoading } = useQuery<MapPoint[]>({
    queryKey: ['/api/map-data'],
    refetchInterval: 1000 * 60 * 60,
    staleTime: 1000 * 60 * 30,
  });
  const points = data ?? [];
  const countries = useMemo(() => countByCountry(data ?? []).slice(0, 7), [data]);
  const zoomBy = (factor: number) => setView((v) => ({ ...v, zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor)) }));

  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Panel
        title="Botnet command servers"
        description={`Where ${points.length ? points.length.toLocaleString('en-US') : 'the latest'} recently reported command and control (C2) servers are hosted. Hosting location does not show who runs them.`}
        className="xl:col-span-2"
        action={
          <div className="flex shrink-0 gap-1">
            {[{ label: 'Zoom out', Icon: Minus, factor: 1 / 1.5, off: view.zoom <= MIN_ZOOM }, { label: 'Zoom in', Icon: Plus, factor: 1.5, off: view.zoom >= MAX_ZOOM }].map(({ label, Icon, factor, off }) => (
              <button key={label} type="button" aria-label={label} disabled={off} onClick={() => zoomBy(factor)}
                className="flex h-9 w-9 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-40">
                <Icon className="h-4 w-4" aria-hidden="true" />
              </button>
            ))}
          </div>
        }
      >
        {isLoading ? <Skeleton className="aspect-[2/1] w-full" /> : (
          <div className="relative overflow-hidden rounded-lg bg-background" role="img" aria-label={`World map of botnet command servers. Most are in ${countries.slice(0, 3).map((c) => c.name).join(', ') || 'no listed country'}.`}>
            <ComposableMap projection="geoEqualEarth" projectionConfig={{ scale: 158 }} width={860} height={430} style={{ width: '100%', height: 'auto', display: 'block' }}>
              {/* The wheel and touch scroll the page; the buttons zoom, and a mouse drag pans. */}
              <ZoomableGroup
                center={view.coordinates}
                zoom={view.zoom}
                minZoom={MIN_ZOOM}
                maxZoom={MAX_ZOOM}
                filterZoomEvent={((event: Event) => event.type === 'mousedown') as any}
                onMoveEnd={(position: any) => setView({ coordinates: position.coordinates, zoom: position.zoom })}
              >
                <Geographies geography={geoUrl}>
                  {({ geographies }) => geographies.map((geo) => (
                    <Geography key={geo.rsmKey} geography={geo} tabIndex={-1} fill="var(--tone-700)" stroke="var(--tone-600)" strokeWidth={0.5}
                      style={{ default: { outline: 'none' }, hover: { outline: 'none' }, pressed: { outline: 'none' } }} />
                  ))}
                </Geographies>
                {points.map((point, index) => (
                  <Marker key={index} coordinates={point.coordinates}>
                    <circle r={3.5 / Math.sqrt(view.zoom)} fill="var(--destructive)" fillOpacity={0.65} stroke="var(--card)" strokeWidth={0.5} />
                    <title>{`${point.name} (${countryName(point.country)})`}</title>
                  </Marker>
                ))}
              </ZoomableGroup>
            </ComposableMap>
            {!points.length && (
              <p className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">Map data is not available right now.</p>
            )}
          </div>
        )}
      </Panel>
      <Panel title="Top hosting countries" description="Servers on the map, by country.">
        <RankedTable nameLabel="Country" columns={[{ label: 'Servers' }]} rows={countries.map((c) => ({ key: c.name, name: c.name, values: [c.value] }))} empty="No data yet." />
      </Panel>
    </div>
  );
}
