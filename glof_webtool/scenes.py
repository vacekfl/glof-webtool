"""Earth Engine requests: find images of a site, show them, extract water."""

import hashlib
import json
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import ee

from . import geometry, settings

# ------------------------------------------------------------- satellites
# collections: (Earth Engine collection, Landsat tier)
# since:       first year, for the satellites that are searched in short periods
# cloud:       image property with the cloud cover in percent
# rgb:         how the image is shown
# water:       green and near-infrared band and the factor to reflectance;
#              satellites without calibrated reflectance have none
SATELLITES = {
    "S2": {
        "collections": [("COPERNICUS/S2_HARMONIZED", "")],
        "since": 2015,
        "cloud": "CLOUDY_PIXEL_PERCENTAGE", "scale_m": 10,
        "rgb": {"bands": ["B4", "B3", "B2"], "min": 0, "max": 8000, "gamma": 1.5},
        "water": {"green": "B3", "nir": "B8", "divide_by": 10000}},
    "S1": {
        "collections": [("COPERNICUS/S1_GRD", "")],
        "since": 2014, "cloud": None, "scale_m": 10},
    "AST": {
        "collections": [("ASTER/AST_L1T_003", "")],
        "cloud": "CLOUDCOVER", "scale_m": 15,
        "rgb": {"bands": ["B3N", "B02", "B01"], "min": 20, "max": 200, "gamma": 1.3}},
    "MSS": {
        "collections": [(f"LANDSAT/LM0{n}/C02/{tier}", tier)
                        for n in range(1, 6) for tier in ("T1", "T2")],
        "cloud": "CLOUD_COVER", "scale_m": 60},
}
for _number, _bands, _green, _nir in ((9, ["B4", "B3", "B2"], "B3", "B5"),
                                      (8, ["B4", "B3", "B2"], "B3", "B5"),
                                      (7, ["B3", "B2", "B1"], "B2", "B4"),
                                      (5, ["B3", "B2", "B1"], "B2", "B4"),
                                      (4, ["B3", "B2", "B1"], "B2", "B4")):
    _sensor = {9: "LC09", 8: "LC08", 7: "LE07", 5: "LT05", 4: "LT04"}[_number]
    SATELLITES[f"L{_number}"] = {
        "collections": [(f"LANDSAT/{_sensor}/C02/{tier}_TOA", tier) for tier in ("T1", "T2")],
        "cloud": "CLOUD_COVER", "scale_m": 30,
        "rgb": {"bands": _bands, "min": 0, "max": 0.8, "gamma": 1.5},
        "water": {"green": _green, "nir": _nir, "divide_by": 1}}

FIRST_YEAR = 1972          # Landsat 1
SAME_PASS_SECONDS = 60     # neighbouring tiles of one overpass are seconds apart
# Many Sentinel-2 images of 2016-2018 exist twice, with times up to 7 minutes apart.
# Different overpasses are at least 10 minutes apart.
SAME_PASS_SECONDS_S2 = 500
SEARCH_MARGIN_M = 4000     # water is extracted up to this distance around the site
MOST_POLYGONS = 1000
YEARS_PER_REQUEST = 3

_pool = ThreadPoolExecutor(max_workers=12)


def _ee_geometry(shape):
    return ee.Geometry(geometry.to_geojson(shape, 5))


# ------------------------------------------------------------ list of images
def find(site, satellites, filters):
    """All images of the site, oldest first, one entry per overpass."""
    # The convex hull has few corners, which makes the search much faster.
    hull = site["shape"].convex_hull
    jobs = [_pool.submit(_find_in_collection, hull, satellite, collection, tier, filters)
            for satellite in satellites
            for collection, tier in SATELLITES[satellite]["collections"]
            if filters["tier2"] or tier != "T2"]
    images = [image for job in jobs for image in job.result()]
    return _one_per_overpass(images)


def _find_in_collection(hull, satellite, collection, tier, filters):
    # Without the filters that do not concern this satellite, a stored list fits more often.
    unused = {"tier2", "cloud"} if satellite == "S1" else {"tier2", "s1_mode", "s1_months"}
    filters = {k: v for k, v in filters.items() if k not in unused}
    request = [3, geometry.to_geojson(hull, 5), collection, filters]
    key = hashlib.sha1(json.dumps(request, sort_keys=True).encode()).hexdigest()[:20]
    file = settings.CACHE / f"{key}.json"
    if settings.is_fresh(file):
        try:
            return json.loads(file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            pass

    first, last = filters["from_year"], filters["to_year"]
    start = max(first, SATELLITES[satellite].get("since", first))
    spans = [(y, min(y + YEARS_PER_REQUEST - 1, last))
             for y in range(start, last + 1, YEARS_PER_REQUEST)]
    # Only the dense archives gain from asking for several periods at once.
    if satellite not in ("S1", "S2"):
        spans = [(first, last)]
    region = _ee_geometry(hull)
    with ThreadPoolExecutor(max_workers=6) as pool:
        parts = list(pool.map(lambda s: _query(region, satellite, collection, filters, *s), spans))
    images = [{**image, "sat": satellite, "tier": tier} for part in parts for image in part]
    try:
        settings.write_text_safely(file, json.dumps(images))
    except OSError:
        pass          # the next search is slower, nothing else
    return images


def _query(region, satellite, collection, filters, first, last):
    """Properties of the matching images, read in one request."""
    cloud = SATELLITES[satellite]["cloud"]
    images = (ee.ImageCollection(collection).filterBounds(region)
              .filterDate(f"{first}-01-01", f"{last + 1}-01-01"))
    if satellite != "S1" or filters["s1_months"]:
        images = images.filter(ee.Filter.calendarRange(
            filters["from_month"], filters["to_month"], "month"))
    if cloud:
        images = images.filter(ee.Filter.lte(cloud, filters["cloud"]))
    if satellite == "S1" and filters["s1_mode"]:
        images = images.filter(ee.Filter.eq("instrumentMode", filters["s1_mode"]))
    if satellite == "AST":     # night images have no visible bands
        images = images.filter(ee.Filter.listContains("ORIGINAL_BANDS_PRESENT", "B3N"))

    wanted = {"ids": "system:index", "ts": "system:time_start"}
    if cloud:
        wanted["cloud"] = cloud
    if satellite == "S1":
        wanted["mode"] = "instrumentMode"
        wanted["pols"] = "transmitterReceiverPolarisation"
    arrays = {name: images.aggregate_array(p) for name, p in wanted.items()}
    arrays["covering"] = images.filter(
        ee.Filter.contains(leftField=".geo", rightValue=region)).aggregate_array("system:index")
    try:
        found = ee.Dictionary(arrays).getInfo()
    except ee.EEException as error:
        # Earth Engine lists at most 5000 images at once: ask for shorter periods.
        if "5000" in str(error) and last > first:
            middle = (first + last) // 2
            return (_query(region, satellite, collection, filters, first, middle)
                    + _query(region, satellite, collection, filters, middle + 1, last))
        raise
    covering = set(found["covering"])
    return [{
        "ids": [f"{collection}/{index}"],
        "ts": found["ts"][i],
        "cloud": round(found["cloud"][i]) if cloud else None,
        "mode": found["mode"][i] if satellite == "S1" else None,
        "pols": found["pols"][i] if satellite == "S1" else None,
        "covers": index in covering,
    } for i, index in enumerate(found["ids"])]


def _one_per_overpass(images):
    """Merge the tiles of one overpass.

    Neighbouring tiles overlap and Sentinel-2 images are sometimes processed twice,
    so the archive often lists the same picture several times. If one tile covers
    the whole site, that tile is enough. Otherwise all tiles are kept and shown
    together as a mosaic.
    """
    passes = []
    for image in sorted(images, key=lambda i: (i["sat"], i["mode"] or "", i["ts"])):
        last = passes[-1][-1] if passes else None
        limit = SAME_PASS_SECONDS_S2 if image["sat"] == "S2" else SAME_PASS_SECONDS
        if (last and last["sat"] == image["sat"] and last["mode"] == image["mode"]
                and image["ts"] - last["ts"] <= limit * 1000):
            passes[-1].append(image)
        else:
            passes.append([image])
    merged = []
    for tiles in passes:
        covering = [t for t in tiles if t["covers"]]
        if covering:           # best tier, then the latest processing
            tiles = [max(covering, key=lambda t: (t["tier"] != "T2", t["ids"][0]))]
        first = min(tiles, key=lambda t: t["ts"])
        clouds = [t["cloud"] for t in tiles if t["cloud"] is not None]
        merged.append({
            "ids": [t["ids"][0] for t in tiles], "ts": first["ts"], "sat": first["sat"],
            "cloud": max(clouds) if clouds else None, "mode": first["mode"],
            "pols": first["pols"], "tier": max(t["tier"] for t in tiles),
            "partial": not covering})
    return sorted(merged, key=lambda i: i["ts"])


# --------------------------------------------------------------- one image
def _image(ids):
    """The image, or the mosaic if an overpass consists of several tiles."""
    for image_id in ids:
        collection = image_id.rpartition("/")[0]
        if not re.fullmatch(r"[\w/]+", image_id) or not any(
                collection == c for s in SATELLITES.values() for c, _ in s["collections"]):
            raise ValueError(f"Unknown image {image_id}")
    images = [ee.Image(i) for i in ids]
    return images[0] if len(images) == 1 else ee.ImageCollection(images).mosaic()


def _water_index(ids, satellite):
    """NDWI (green - nir) / (green + nir) and the near-infrared reflectance."""
    bands = SATELLITES[satellite].get("water")
    if not bands:
        raise ValueError("Water can only be extracted from Sentinel-2 and Landsat 4-9 "
                         "images. Please draw the outline by hand.")
    image = _image(ids)
    green = image.select(bands["green"]).divide(bands["divide_by"])
    nir = image.select(bands["nir"]).divide(bands["divide_by"])
    return green.subtract(nir).divide(green.add(nir)), nir


def tile_url(ids, satellite, layer, polarisations=()):
    """Address of the map tiles of an image; valid for a few hours."""
    if layer == "ndwi":
        image, _ = _water_index(ids, satellite)
        look = {"min": -0.5, "max": 1, "palette": ["red", "yellow", "green", "cyan", "blue"]}
    elif satellite == "S1":
        # Sentinel-1 records HH in the polar regions and VV elsewhere.
        band = next(b for b in ("HH", "VV", *polarisations) if b in polarisations)
        image, look = _image(ids), {"bands": [band], "min": -25, "max": 0}
    elif satellite == "MSS":
        # Landsat 1-3 and 4-5 number the same bands differently.
        old = re.search(r"/LM0[123]/", ids[0])
        image = _image(ids)
        look = {"bands": ["B6", "B5", "B4"] if old else ["B3", "B2", "B1"],
                "min": 15, "max": 180, "gamma": 1.2}
    else:
        image, look = _image(ids), SATELLITES[satellite]["rgb"]
    return image.getMapId(look)["tile_fetcher"].url_format


def extract_water(site, ids, satellite, lowest_ndwi, highest_nir, smallest_km2):
    """Water polygons around the site, largest first.

    Returns GeoJSON features and whether smaller polygons were left out.
    """
    index, nir = _water_index(ids, satellite)
    scale = SATELLITES[satellite]["scale_m"]
    region = _ee_geometry(geometry.buffer_m(site["shape"].simplify(0.0003), SEARCH_MARGIN_M)
                          .simplify(0.0003))
    green_band = ee.Image(ids[0]).select(SATELLITES[satellite]["water"]["green"])
    polygons = (index.gte(lowest_ndwi).And(nir.lte(highest_nir)).selfMask()
                .reduceToVectors(geometry=region, crs=green_band.projection(), scale=scale,
                                 geometryType="polygon", eightConnected=False,
                                 labelProperty="water", maxPixels=1e9)
                .filter(ee.Filter.gte("count", smallest_km2 * 1e6 / scale ** 2))
                .limit(MOST_POLYGONS + 1, "count", False).getInfo()["features"])
    features = []
    for polygon in polygons[:MOST_POLYGONS]:
        shape = geometry.polygons_only(geometry.shape(polygon["geometry"]))
        features.append({"type": "Feature", "geometry": geometry.to_geojson(shape, 6),
                         "properties": {"area_km2": round(geometry.area_km2(shape), 4)}})
    return features, len(polygons) > MOST_POLYGONS


def this_year():
    return datetime.now(timezone.utc).year
