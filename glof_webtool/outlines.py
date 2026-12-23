"""Saved outlines: a small SQLite database plus GeoJSON and GeoPackage export."""

import json
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

import geopandas as gpd
from shapely.geometry import shape

from . import geometry, settings

DATABASE = settings.DATA / "outlines.sqlite"
SMALLEST_KM2 = 0.001

SATELLITE_NAMES = {
    "S2": "SENTINEL_2", "S1": "SENTINEL_1", "L9": "LANDSAT_9", "L8": "LANDSAT_8",
    "L7": "LANDSAT_7", "L5": "LANDSAT_5", "L4": "LANDSAT_4", "MSS": "LANDSAT_MSS", "AST": "ASTER",
}


def _connect():
    connection = sqlite3.connect(DATABASE)
    connection.row_factory = sqlite3.Row
    return closing(connection)


def prepare():
    with _connect() as db, db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS outlines(
              id INTEGER PRIMARY KEY,
              site_kind TEXT, site_id TEXT, site_name TEXT, site_region TEXT,
              lake_file TEXT,
              site_lon REAL, site_lat REAL, radius_km REAL,
              label TEXT, date TEXT, time TEXT, timestamp_ms INTEGER,
              satellite TEXT, image_id TEXT,
              source TEXT, edited INTEGER, ndwi REAL, nir REAL, notes TEXT,
              area_km2 REAL, lon REAL, lat REAL, geometry TEXT, created TEXT)""")


def _read(where="", values=()):
    with _connect() as db:
        rows = db.execute(f"SELECT * FROM outlines {where} ORDER BY site_id, timestamp_ms",
                          values).fetchall()
    return [{**row, "geometry": json.loads(row["geometry"])} for row in map(dict, rows)]


def is_near(site, lon, lat):
    """An outline belongs to a site if it has the same ID and was made at this place.

    Two lake files can both count their lakes 1, 2, 3 ... Small shifts are allowed,
    because the position moves a little when a lake polygon is corrected.
    """
    return geometry.distance_km(site["lon"], site["lat"], lon, lat) <= max(1, site["radius_km"])


def of_site(site):
    rows = _read("WHERE site_kind = ? AND site_id = ?", (site["kind"], site["id"]))
    return [r for r in rows if is_near(site, r["site_lon"], r["site_lat"])]


def everything():
    return _read()


def sites():
    """Every site with saved outlines and how many it has, latest first."""
    with _connect() as db:
        return [dict(r) for r in db.execute("""
            SELECT site_kind AS kind, site_id AS id, site_name AS name, site_lon AS lon,
                   site_lat AS lat, radius_km, COUNT(*) AS n
            FROM outlines GROUP BY kind, id, lon, lat ORDER BY MAX(created) DESC""")]


def save(site, scene, outline, replace=False):
    """Store one outline. Returns (record, None) or (None, the outline in the way)."""
    polygon = geometry.polygons_only(shape(outline["geometry"]))
    area = geometry.area_km2(polygon) if polygon else 0
    if area < SMALLEST_KM2:
        raise ValueError("The outline is too small. Is the polygon finished?")

    taken = datetime.fromtimestamp(scene["ts"] / 1000, timezone.utc)
    same = [r for r in of_site(site)
            if r["label"] == outline["label"] and r["date"] == f"{taken:%Y-%m-%d}"]
    if same and not replace:
        return None, same[0]

    # Thresholds only say something about outlines that were made with them.
    used_ndwi = outline["source"] != "manual"
    centre = polygon.centroid
    record = {
        "site_kind": site["kind"], "site_id": site["id"], "site_name": site["name"],
        "site_region": site["region"],
        "lake_file": site["file"], "site_lon": site["lon"], "site_lat": site["lat"],
        "radius_km": site["radius_km"],
        "label": outline["label"], "date": f"{taken:%Y-%m-%d}", "time": f"{taken:%H:%M:%S}",
        "timestamp_ms": scene["ts"], "satellite": scene["sat"],
        "image_id": ";".join(scene["ids"]),
        "source": outline["source"], "edited": int(outline["edited"]),
        "ndwi": outline.get("ndwi") if used_ndwi else None,
        "nir": outline.get("nir") if used_ndwi else None,
        "notes": outline.get("notes", "").strip(),
        "area_km2": round(area, 5), "lon": round(centre.x, 6), "lat": round(centre.y, 6),
        "geometry": json.dumps(geometry.to_geojson(polygon, 7)),
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    with _connect() as db, db:      # one transaction: replace fully or not at all
        db.executemany("DELETE FROM outlines WHERE id = ?", [(r["id"],) for r in same])
        cursor = db.execute(
            f"INSERT INTO outlines({', '.join(record)}) "
            f"VALUES({', '.join(':' + k for k in record)})", record)
    return {"id": cursor.lastrowid, "area_km2": record["area_km2"]}, None


def delete(outline_id):
    with _connect() as db, db:
        return db.execute("DELETE FROM outlines WHERE id = ?", (outline_id,)).rowcount > 0


# ----------------------------------------------------------------- export
def _properties(row):
    return {
        "lake_id": row["site_id"], "Name": row["site_name"], "Region": row["site_region"],
        "Label": row["label"], "Date": row["date"], "Time": row["time"],
        "Area_km2": row["area_km2"],
        "Satellite": SATELLITE_NAMES.get(row["satellite"], row["satellite"]),
        "ImagePath": row["image_id"].split(";")[0], "ImageCount": row["image_id"].count(";") + 1,
        "AllImages": row["image_id"], "Source": row["source"],
        "Edited": bool(row["edited"]), "NDWI_threshold": row["ndwi"], "NIR_ceiling": row["nir"],
        "Notes": row["notes"], "LakeFile": row["lake_file"], "system:time_start": row["timestamp_ms"],
    }


def _table(rows):
    """Attributes of all rows; lake_id becomes a number if every ID is one (but not 007)."""
    table = [_properties(row) for row in rows]
    if all(p["lake_id"].isdecimal() and str(int(p["lake_id"])) == p["lake_id"] for p in table):
        for p in table:
            p["lake_id"] = int(p["lake_id"])
    return table


def to_geojson(rows, name):
    features = [{"type": "Feature", "id": str(i), "properties": p, "geometry": row["geometry"]}
                for i, (p, row) in enumerate(zip(_table(rows), rows))]
    return json.dumps({"type": "FeatureCollection", "name": name, "features": features},
                      indent=1, ensure_ascii=False).encode("utf-8")


def to_geopackage(rows):
    table = gpd.GeoDataFrame(_table(rows), crs="EPSG:4326",
                             geometry=[shape(r["geometry"]) for r in rows])
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "outlines.gpkg"
        table.to_file(path, layer="outlines", driver="GPKG")
        return path.read_bytes()
