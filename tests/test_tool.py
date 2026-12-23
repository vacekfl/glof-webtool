"""Tests of everything that works without Earth Engine.

    python -m pip install pytest
    python -m pytest

They start the tool in the same way as a user, with an empty data folder and without a login.
"""

import ast
import importlib
import os
import re
import socket
import subprocess
import sys
import time
from pathlib import Path

import geopandas as gpd
import pytest
import requests
from shapely.geometry import MultiPolygon, box, mapping

PROGRAM = Path(__file__).parents[1]
sys.path.insert(0, str(PROGRAM))

from glof_webtool import geometry, scenes

LAKE_A = box(-50.50, 68.75, -50.40, 68.80)
LAKE_B = box(-50.30, 68.75, -50.25, 68.80)
ISLET = box(-50.60, 68.75, -50.59, 68.76)
IMAGE = "COPERNICUS/S2_HARMONIZED/20200903T152301_example"
TAKEN = 1599146581000       # 2020-09-03 15:23:01 UTC


@pytest.fixture(scope="module")
def tool(tmp_path_factory):
    """Start the tool and return a function that sends requests to it."""
    home = tmp_path_factory.mktemp("home")
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    environment = {k: v for k, v in os.environ.items() if not k.startswith(("GOOGLE_", "EARTHENGINE_"))}
    environment |= {"HOME": str(home), "USERPROFILE": str(home), "APPDATA": str(home)}
    process = subprocess.Popen(
        [sys.executable, "start.py", "--no-browser", "--port", str(port), "--data", str(home / "data")],
        cwd=PROGRAM, env=environment)
    address = f"http://127.0.0.1:{port}"     # "localhost" is slow on Windows

    def send(method, path, **options):
        return requests.request(method, address + path, timeout=60, **options)

    try:
        for _ in range(120):
            try:
                send("GET", "/api/ping")
                break
            except requests.ConnectionError:
                assert process.poll() is None, "The tool stopped."
                time.sleep(0.5)
        yield send
    finally:
        process.terminate()
        process.wait(20)


@pytest.fixture(scope="module")
def lakes(tool, tmp_path_factory):
    """Open a GeoPackage in a projected coordinate system; lake 7 has two polygons."""
    path = tmp_path_factory.mktemp("lakes") / "lakes.gpkg"
    gpd.GeoDataFrame({"Lake_ID": [7, 7, 8], "NAME": ["Lake A", "Lake A", None]},
                     geometry=[LAKE_A, ISLET, LAKE_B], crs=4326).to_crs(3413).to_file(path)
    answer = tool("POST", "/api/lakes/open?name=lakes.gpkg", data=path.read_bytes())
    assert answer.status_code == 200, answer.text
    return answer.json()


def outline(shape=LAKE_A, **changes):
    return {"site": {"kind": "point", "id": "Test lake", "lon": -50.45, "lat": 68.775, "radius_km": 5},
            "scene": {"ids": [IMAGE], "sat": "S2", "ts": TAKEN},
            "outline": {"geometry": mapping(shape), "label": "pre-drainage", "source": "manual"}, **changes}


# ------------------------------------------------------------------- page
def test_page_and_its_files(tool):
    page = tool("GET", "/")
    assert page.status_code == 200 and "GLOF webtool" in page.text
    names = re.findall(r'(?:href|src)="((?!http|/)[^"#]+)"', page.text)
    names += [f"js/{file.name}" for file in (PROGRAM / "glof_webtool/web/js").glob("*.js")]
    assert "js/main.js" in names and "style.css" in names
    for name in names:
        assert tool("GET", f"/{name}").status_code == 200, name


def test_asks_for_sign_in(tool):
    assert tool("GET", "/api/account").json()["problem"]["code"] == "signin"


def test_refuses_other_websites(tool):
    assert tool("GET", "/api/ping", headers={"Origin": "https://example.com"}).status_code == 403
    assert tool("GET", "/api/ping", headers={"Host": "example.com"}).status_code == 403


# ------------------------------------------------------------------ lakes
def test_lake_file(lakes):
    assert lakes["columns"] == {"id": "Lake_ID", "name": "NAME", "region": None}
    first, second = lakes["lakes"]
    assert (first["id"], first["name"]) == ("7", "Lake A")
    assert (second["id"], second["name"]) == ("8", "")
    assert first["area_km2"] == pytest.approx(
        geometry.area_km2(MultiPolygon([LAKE_A, ISLET])), rel=1e-3)


def test_lake_must_be_at_the_same_place(tool, lakes):
    lake = lakes["lakes"][0]
    site = {"kind": "lake", "id": "7", "lon": lake["lon"], "lat": lake["lat"]}
    assert tool("POST", "/api/site", json={"site": site}).status_code == 200
    assert tool("POST", "/api/site", json={"site": {**site, "lon": 0}}).status_code == 409


def test_damaged_lake_file_keeps_the_open_one(tool, lakes):
    answer = tool("POST", "/api/lakes/open?name=broken.gpkg", data=b"no GeoPackage")
    assert answer.status_code == 422
    assert tool("GET", "/api/lakes").json()["file"] == "lakes.gpkg"


# --------------------------------------------------------------- outlines
def test_save_replace_export_delete(tool, tmp_path):
    first = tool("POST", "/api/outlines", json=outline())
    assert first.status_code == 200, first.text
    assert first.json()["area_km2"] == pytest.approx(geometry.area_km2(LAKE_A), rel=1e-4)

    assert tool("POST", "/api/outlines", json=outline(LAKE_B)).status_code == 409
    second = tool("POST", "/api/outlines", json=outline(LAKE_B, replace=True)).json()

    for kind in ("geojson", "gpkg"):
        file = tmp_path / f"outlines.{kind}"
        file.write_bytes(tool("POST", "/api/export", json={"format": kind}).content)
        table = gpd.read_file(file)
        assert len(table) == 1
        row = table.iloc[0]
        assert row["lake_id"] == "Test lake" and row["Label"] == "pre-drainage"
        assert str(row["Date"])[:10] == "2020-09-03" and row["ImagePath"] == IMAGE
        assert row.geometry.symmetric_difference(LAKE_B).area < 1e-9

    assert tool("DELETE", f"/api/outlines/{second['id']}").status_code == 200
    assert tool("POST", "/api/export", json={"format": "gpkg"}).status_code == 404


# ----------------------------------------------------------------- images
def image(second, name, covers=True, satellite="S2"):
    return {"ids": [name], "ts": second * 1000, "sat": satellite, "cloud": 5, "mode": None,
            "pols": None, "tier": "", "covers": covers}


def test_tiles_of_one_overpass_are_one_image():
    found = scenes._one_per_overpass([
        image(0, "a"), image(20, "b", covers=False),            # one tile is enough
        image(90000, "c", covers=False), image(90020, "d", covers=False),   # mosaic
        image(90600, "e"),                                      # next overpass
        image(90610, "f", satellite="L8")])
    assert [i["ids"] for i in found] == [["a"], ["c", "d"], ["e"], ["f"]]
    assert [i["partial"] for i in found] == [False, True, False, False]


def test_area_subtracts_islands():
    lake = box(0, 0, 0.1, 0.1).difference(box(0.04, 0.04, 0.06, 0.06))
    expected = geometry.area_km2(box(0, 0, 0.1, 0.1)) - geometry.area_km2(box(0.04, 0.04, 0.06, 0.06))
    assert geometry.area_km2(lake) == pytest.approx(expected)


def test_modules_only_use_names_that_exist():
    """The water extraction needs Earth Engine; check at least what the modules use of each other."""
    checked = 0
    for file in (PROGRAM / "glof_webtool").glob("*.py"):
        tree = list(ast.walk(ast.parse(file.read_text("utf-8"))))
        modules = {name.name: importlib.import_module(f"glof_webtool.{name.name}") for node in tree
                   if isinstance(node, ast.ImportFrom) and node.level == 1 and not node.module
                   for name in node.names if not name.name.startswith("_")}
        for node in tree:
            if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id in modules:
                assert hasattr(modules[node.value.id], node.attr), f"{file.name}, line {node.lineno}"
                checked += 1
    assert checked > 50
