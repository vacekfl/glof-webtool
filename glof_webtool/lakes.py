"""Lake outlines from a GeoPackage (or GeoJSON) that the user opens.

Any file with polygons works. The columns with the lake ID, name and region are
recognised by their usual names and can be changed in the tool. Without an ID
column the row number is used. Areas are always calculated from the polygons.
"""

import re
import shutil
from pathlib import Path

import geopandas as gpd
import pandas as pd
import shapely

from . import geometry, settings

FILE_TYPES = (".gpkg", ".geojson", ".json")

# Usual column names, best first. Upper and lower case do not matter.
KNOWN_COLUMNS = {
    "id": ["comb_id", "lake_id", "lakeid", "id", "gl_id", "glake_id", "objectid"],
    "name": ["name", "lake_name", "lakename", "gl_name"],
    "region": ["region", "lake_region", "basin", "area_name", "country"],
}
NO_NAME = {"", "nan", "none", "null", "noinformation", "unknown"}


class LakeFileError(ValueError):
    """The file cannot be used; the message is shown to the user."""


class LakeFile:
    """The opened file: one polygon per lake ID, in longitude/latitude."""

    def __init__(self, path, name, layer=None, columns=None):
        self.name = name
        layers = self._read(gpd.list_layers, path)
        self.layers = layers.loc[layers["geometry_type"].notna(), "name"].tolist()
        if not self.layers:
            raise LakeFileError(f"{name} contains no layer with geometries.")
        if layer not in self.layers:
            polygons = layers[layers["geometry_type"].fillna("").str.contains("Polygon")]
            layer = polygons["name"].iloc[0] if len(polygons) else self.layers[0]
        self.layer = layer

        table = self._read(gpd.read_file, path, layer=layer)
        if table.crs is None:
            raise LakeFileError(f"Layer {layer} has no coordinate system. "
                                "Set one in your GIS and open the file again.")
        table = table.to_crs("EPSG:4326")
        table.geometry = [geometry.polygons_only(g) for g in table.geometry]
        table = table[table.geometry.notna()]
        if table.empty:
            raise LakeFileError(f"{name} contains no polygons.")

        self.all_columns = [c for c in table.columns if c != table.geometry.name]
        self.columns = self._choose_columns(columns)
        self.lakes = self._build(table)

    def _read(self, function, *values, **options):
        try:
            return function(*values, **options)
        except Exception as error:
            print(f"{self.name}: {error}")
            raise LakeFileError(f"{self.name} could not be read. Is it a complete GeoPackage or "
                                "GeoJSON file?") from error

    def _choose_columns(self, wanted):
        """Columns chosen by the user where given, otherwise the usual names."""
        by_lower_name = {str(c).lower(): c for c in reversed(self.all_columns)}
        chosen = {}
        for role, usual_names in KNOWN_COLUMNS.items():
            if wanted is not None and role in wanted:
                chosen[role] = wanted[role] if wanted[role] in self.all_columns else None
            else:
                chosen[role] = next((by_lower_name[n] for n in usual_names
                                     if n in by_lower_name), None)
        return chosen

    def _build(self, table):
        def column(role):
            name = self.columns[role]
            if name is None:
                return [""] * len(table)
            return [_as_text(v) for v in table[name]]

        rows = pd.DataFrame({
            "id": [text or f"row{i + 1}" for i, text in zip(table.index, column("id"))]
                  if self.columns["id"] else [str(i + 1) for i in table.index],
            "name": ["" if n.lower() in NO_NAME else n for n in column("name")],
            "region": column("region"),
            "geometry": list(table.geometry),
        })
        lakes = {}
        # Several polygons with the same ID belong to one lake.
        for lake_id, group in rows.groupby("id", sort=False):
            shape = group["geometry"].iloc[0] if len(group) == 1 \
                else geometry.polygons_only(shapely.union_all(list(group["geometry"])))
            point = shape.representative_point()
            lakes[lake_id] = {
                "id": lake_id, "name": group["name"].iloc[0],
                "region": group["region"].iloc[0],
                "area_km2": round(geometry.area_km2(shape), 3),
                "lon": round(point.x, 5), "lat": round(point.y, 5),
                "geometry": shape,
            }
        return lakes

    def summary(self):
        """Everything the page needs, without the detailed polygons."""
        return {
            "file": self.name, "layer": self.layer, "layers": self.layers,
            "columns": self.columns, "all_columns": self.all_columns,
            "lakes": [{k: v for k, v in lake.items() if k != "geometry"}
                      for lake in self.lakes.values()],
        }


def _as_text(value):
    """IDs such as 652 and 652.0 both become '652'."""
    if pd.isna(value):
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value).strip()


# ------------------------------------------------------ the file that is open
current = None


def open_file(path, name, layer=None, columns=None):
    """Open a file and remember it for the next start."""
    global current
    opened = LakeFile(path, name, layer, columns)   # raises before anything changes
    stored = settings.LAKES / ("lakes" + Path(name).suffix.lower())
    if Path(path) != stored:
        for old in settings.LAKES.glob("lakes.*"):
            old.unlink()
        shutil.move(path, stored)
    settings.save(lake_file={"name": name, "stored": stored.name,
                             "layer": opened.layer, "columns": opened.columns})
    current = opened
    return opened


def reopen(layer=None, columns=None):
    """Open the remembered file again, optionally with another layer or columns."""
    remembered = settings.load().get("lake_file")
    if not remembered:
        return None
    if layer is None and columns is None:
        layer, columns = remembered["layer"], remembered["columns"]
    return open_file(settings.LAKES / remembered["stored"], remembered["name"],
                     layer or remembered["layer"], columns)


def close():
    global current
    current = None
    settings.save(lake_file=None)
    for old in settings.LAKES.glob("lakes.*"):
        old.unlink()


def safe_name(name):
    """File name without folders or unusual characters; checks the file type."""
    name = re.sub(r"[^\w .()-]", "_", Path(name.replace("\\", "/")).name)
    if Path(name).suffix.lower() not in FILE_TYPES:
        raise LakeFileError("Please choose a GeoPackage (.gpkg) or GeoJSON (.geojson) file.")
    return name
