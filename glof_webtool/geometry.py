"""Small geometry helpers. All coordinates are longitude/latitude (WGS84)."""

import json

import numpy as np
import shapely
from pyproj import Geod, Transformer
from shapely.geometry import MultiPolygon, Point, Polygon, shape  # noqa: F401 (shape: used in scenes.py)
from shapely.ops import transform

GEOD = Geod(ellps="WGS84")


def polygons_only(geometry):
    """Valid 2D (multi)polygon, or None if nothing polygonal is left."""
    if geometry is None or geometry.is_empty:
        return None
    geometry = shapely.force_2d(geometry)
    if geometry.is_valid and isinstance(geometry, (Polygon, MultiPolygon)):
        return geometry
    # Repair every part on its own and join them. Repairing a multipolygon as a
    # whole would turn a part inside another part into a hole.
    parts = []
    for part in shapely.get_parts(geometry):
        repaired = part if part.is_valid else shapely.make_valid(part)
        parts += [p for p in shapely.get_parts(repaired) if isinstance(p, Polygon)]
    joined = shapely.union_all(parts)
    return None if joined.is_empty else joined


def area_km2(geometry):
    """Area on the ellipsoid; holes are subtracted."""
    def ring_area(ring):
        return abs(GEOD.polygon_area_perimeter(*np.asarray(ring.coords).T)[0])

    parts = geometry.geoms if isinstance(geometry, MultiPolygon) else [geometry]
    return sum(ring_area(p.exterior) - sum(map(ring_area, p.interiors))
               for p in parts) / 1e6


def distance_km(lon1, lat1, lon2, lat2):
    return GEOD.inv(lon1, lat1, lon2, lat2)[2] / 1000


def buffer_m(geometry, metres):
    """Buffer in metres, using a map projection centred on the geometry."""
    centre = geometry.centroid
    local = f"+proj=aeqd +lat_0={centre.y} +lon_0={centre.x} +datum=WGS84 +units=m"
    to_local = Transformer.from_crs("EPSG:4326", local, always_xy=True).transform
    to_lonlat = Transformer.from_crs(local, "EPSG:4326", always_xy=True).transform
    return transform(to_lonlat, transform(to_local, geometry).buffer(metres))


def circle(lon, lat, radius_km):
    return buffer_m(Point(lon, lat), radius_km * 1000)


def to_geojson(geometry, decimals=6):
    """GeoJSON geometry as a dictionary; 6 decimals are about 0.1 m."""
    rounded = shapely.transform(geometry, lambda xy: np.round(xy, decimals))
    return json.loads(shapely.to_geojson(rounded))
