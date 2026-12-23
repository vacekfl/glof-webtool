"""The local web server: receives requests of the page and calls the other modules.

    account.py    Google sign-in and Earth Engine project
    lakes.py      lake outlines from a GeoPackage
    scenes.py     satellite images from Earth Engine
    outlines.py   saved outlines and export

The server is made for one person on their own computer. It must not be opened
to a network: everyone who can reach it can use the stored Earth Engine login.
"""

import html
import re
import sqlite3
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__, account, geometry, lakes, outlines, scenes, settings

WEB = Path(__file__).parent / "web"
LARGEST_UPLOAD = 1024 ** 3      # bytes


@asynccontextmanager
async def lifespan(_):
    try:
        lakes.reopen()
    except Exception as problem:      # moved or damaged: start without it
        print(f"The last lake file could not be opened: {problem}")
    # Connecting takes a few seconds; the page can be shown meanwhile.
    threading.Thread(target=_connect_quietly, daemon=True).start()
    yield


def _connect_quietly():
    try:
        account.connect()
    except account.AccountProblem:
        pass        # the page asks for the status and shows the problem


app = FastAPI(title="GLOF webtool", version=__version__, lifespan=lifespan,
              docs_url=None, redoc_url=None, openapi_url=None)


# ------------------------------------------------------- safety and errors
@app.middleware("http")
async def only_this_computer(request: Request, call_next):
    """Refuse other websites that try to reach the server through the browser."""
    host = request.headers.get("host", "")
    origin = request.headers.get("origin")
    if (urlsplit(f"//{host}").hostname not in ("localhost", "127.0.0.1")
            or (origin and origin != f"http://{host}")):
        return JSONResponse({"message": "Only reachable from this computer."}, 403)
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self' https://unpkg.com; "
        "style-src 'self' 'unsafe-inline' https://unpkg.com; "
        "img-src 'self' data: https://unpkg.com https://server.arcgisonline.com "
        "https://*.googleapis.com; frame-ancestors 'none'")
    response.headers["Cache-Control"] = "no-cache"      # updates arrive with a reload
    return response


@app.exception_handler(ValueError)
async def wrong_input(_, problem):
    return JSONResponse({"message": str(problem)}, 422)


@app.exception_handler(RequestValidationError)
async def wrong_request(_, problem):
    first = problem.errors()[0]
    return JSONResponse({"message": f"{first['loc'][-1]}: {first['msg']}"}, 422)


@app.exception_handler(HTTPException)
async def refused(_, problem):
    return JSONResponse({"message": problem.detail}, problem.status_code)


@app.exception_handler(sqlite3.Error)
@app.exception_handler(OSError)
async def folder_problem(_, problem):
    return JSONResponse({"message": f"The data folder {settings.DATA} cannot be used. Is it "
                         f"read-only or open in another program? ({problem})"}, 500)


@app.exception_handler(account.AccountProblem)
async def account_problem(_, problem):
    return JSONResponse({"code": problem.code, "message": problem.message,
                         "link": problem.link}, 401 if problem.code in ("signin", "project") else 502)


def earth_engine(work, *values):
    """Run a function that uses Earth Engine and translate its errors."""
    account.connect()
    try:
        return work(*values)
    except ValueError:
        raise
    except Exception as problem:
        problem = account.explain(problem)
        if problem.code == "signin":
            account.disconnect()
        raise problem from None


# --------------------------------------------------- what the page may send
class Site(BaseModel):
    """A lake of the open file or a picked point.

    For a lake, the ID is enough to choose it. Later requests also send its position:
    another file or ID column can give the same ID to another lake.
    """
    kind: Literal["lake", "point"]
    id: str = Field("", max_length=200)
    lon: float = Field(0, ge=-180, le=180)
    lat: float = Field(0, ge=-90, le=90)
    radius_km: float = Field(2, gt=0, le=50)

    def resolve(self):
        """Dictionary with position and shape, used by all other modules."""
        if self.kind == "point":
            name = self.id.strip() or f"{self.lat:.4f}_{self.lon:.4f}"
            return {"kind": "point", "id": name, "name": "", "region": "", "file": "",
                    "lon": self.lon, "lat": self.lat, "radius_km": self.radius_km,
                    "shape": geometry.circle(self.lon, self.lat, self.radius_km)}
        lake = lakes.current and lakes.current.lakes.get(self.id)
        if not lake:
            raise HTTPException(404, f"Lake {self.id} is not in the open file.")
        if "lon" in self.model_fields_set and (self.lon, self.lat) != (lake["lon"], lake["lat"]):
            raise HTTPException(409, "The lake file has changed. Please choose the lake again.")
        west, south, east, north = lake["geometry"].bounds
        return {"kind": "lake", **{k: lake[k] for k in ("id", "name", "region", "lon", "lat")},
                "file": lakes.current.name,
                "radius_km": geometry.distance_km(west, south, east, north) / 2,
                "shape": lake["geometry"]}


Satellite = Literal["S2", "S1", "L9", "L8", "L7", "L5", "L4", "MSS", "AST"]


class Filters(BaseModel):
    from_year: int
    to_year: int
    from_month: int = Field(ge=1, le=12)
    to_month: int = Field(ge=1, le=12)
    cloud: float = Field(ge=0, le=100)
    s1_months: bool = True
    s1_mode: Literal["", "IW", "EW"] = ""
    tier2: bool = False


class ImageSearch(BaseModel):
    site: Site
    satellites: list[Satellite] = Field(min_length=1)
    filters: Filters


class ImageRequest(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=100)
    sat: Satellite
    pols: list[str] | None = None
    layer: Literal["image", "ndwi"] = "image"


class WaterRequest(BaseModel):
    site: Site
    ids: list[str] = Field(min_length=1, max_length=100)
    sat: Satellite
    ndwi: float
    nir: float


class Scene(BaseModel):
    ids: list[str] = Field(min_length=1)
    sat: Satellite
    ts: int


class Outline(BaseModel):
    geometry: dict
    label: Literal["pre-drainage", "post-drainage"]
    source: Literal["manual", "manual_ndwi_guided", "ndwi_extract"]
    edited: bool = False
    ndwi: float | None = None
    nir: float | None = None
    notes: str = Field("", max_length=2000)


class OutlineToSave(BaseModel):
    site: Site
    scene: Scene
    outline: Outline
    replace: bool = False


class SiteOnly(BaseModel):
    site: Site


class ExportRequest(BaseModel):
    site: Site | None = None
    format: Literal["geojson", "gpkg"]


class Columns(BaseModel):
    layer: str | None = None
    columns: dict[Literal["id", "name", "region"], str | None] | None = None


class Project(BaseModel):
    project: str


# ---------------------------------------------------------------- account
@app.get("/api/ping")
def ping():
    return {"glof_webtool_data": str(settings.DATA)}


@app.get("/api/account")
def account_status():
    status = {"version": __version__, "first_year": scenes.FIRST_YEAR,
              "this_year": scenes.this_year(), "data_folder": str(settings.DATA),
              "own_login": account.TOKEN_FILE.exists(),
              "project": settings.load().get("project"), "problem": None}
    try:
        account.connect()
    except account.AccountProblem as problem:
        status["problem"] = {"code": problem.code, "message": problem.message,
                             "link": problem.link}
    return status


@app.post("/api/account/project")
def choose_project(body: Project):
    account.connect(body.project.strip())
    return account_status()


@app.post("/api/account/signout")
def sign_out():
    account.sign_out()
    return account_status()


@app.get("/signin")
def sign_in(request: Request):
    return RedirectResponse(account.signin_url(f"http://{request.headers['host']}/signin/done"))


@app.get("/signin/done")
def signed_in(state: str = "", code: str | None = None, error: str | None = None):
    try:
        account.finish_signin(state, code, error)
        title, text = "You are signed in", "You can close this tab and go back to the tool."
    except account.AccountProblem as problem:
        title, text = "The sign-in did not work", problem.message
    return HTMLResponse(f"<!DOCTYPE html><meta charset=utf-8><title>GLOF webtool</title>"
                        f"<link rel=stylesheet href=/style.css><script src=/js/theme.js></script>"
                        f"<main class=message>"
                        f"<h1>{html.escape(title)}</h1><p>{html.escape(text)}</p></main>")


# -------------------------------------------------------------- lake file
def _lake_summary():
    return lakes.current.summary() if lakes.current else None


@app.get("/api/lakes")
def lake_file():
    return _lake_summary()


@app.post("/api/lakes/open")
async def open_lake_file(request: Request, name: str):
    name = lakes.safe_name(name)
    temporary = settings.LAKES / f"upload_{time.time_ns()}{Path(name).suffix.lower()}"
    try:
        size = 0
        with open(temporary, "wb") as file:
            async for part in request.stream():
                size += len(part)
                if size > LARGEST_UPLOAD:
                    raise HTTPException(413, "The file is larger than 1 GB.")
                file.write(part)
        await run_in_threadpool(lakes.open_file, temporary, name)
    finally:
        temporary.unlink(missing_ok=True)
    return _lake_summary()


@app.post("/api/lakes/columns")
def choose_columns(body: Columns):
    lakes.reopen(body.layer, body.columns)
    return _lake_summary()


@app.delete("/api/lakes")
def close_lake_file():
    lakes.close()


@app.post("/api/site")
def choose_site(body: SiteOnly):
    """The chosen lake or point with its polygon, for the map."""
    site = body.site.resolve()
    return {**site, "shape": geometry.to_geojson(site["shape"])}


# ----------------------------------------------------------------- images
@app.post("/api/images")
def find_images(body: ImageSearch):
    filters = body.filters
    if not scenes.FIRST_YEAR <= filters.from_year <= filters.to_year <= scenes.this_year():
        raise ValueError(f"Please choose years from {scenes.FIRST_YEAR} to {scenes.this_year()}, "
                         "the earlier one first.")
    return earth_engine(scenes.find, body.site.resolve(), body.satellites, filters.model_dump())


@app.post("/api/tiles")
def image_tiles(body: ImageRequest):
    return {"url": earth_engine(scenes.tile_url, body.ids, body.sat, body.layer, body.pols or ())}


@app.post("/api/water")
def water(body: WaterRequest):
    features, more = earth_engine(scenes.extract_water, body.site.resolve(), body.ids, body.sat,
                                  body.ndwi, body.nir, outlines.SMALLEST_KM2)
    return {"type": "FeatureCollection", "features": features, "more": more}


# --------------------------------------------------------------- outlines
@app.get("/api/outlines/sites")
def sites_with_outlines():
    """Number of outlines per lake of the open file, and all picked points."""
    counts, points = {}, []
    for site in outlines.sites():
        if site["kind"] == "point":
            points.append(site)
        elif lakes.current and (lake := lakes.current.lakes.get(site["id"])):
            if outlines.is_near(site, lake["lon"], lake["lat"]):
                counts[site["id"]] = counts.get(site["id"], 0) + site["n"]
    return {"lakes": counts, "points": points}


@app.post("/api/outlines/list")
def outlines_of_site(body: SiteOnly):
    return outlines.of_site(body.site.resolve())


@app.post("/api/outlines")
def save_outline(body: OutlineToSave):
    saved, existing = outlines.save(body.site.resolve(), body.scene.model_dump(),
                                    body.outline.model_dump(), body.replace)
    if existing:
        return JSONResponse({"code": "exists", "message":
                             f"This lake already has a {existing['label']} outline of "
                             f"{existing['date']} ({existing['area_km2']:.2f} km²)."}, 409)
    return saved


@app.delete("/api/outlines/{outline_id}")
def delete_outline(outline_id: int):
    if not outlines.delete(outline_id):
        raise HTTPException(404, "This outline no longer exists.")


@app.post("/api/export")
def export(body: ExportRequest):
    if body.site:
        site = body.site.resolve()
        rows = outlines.of_site(site)
        name = ("ID" if site["kind"] == "lake" else "point_") + site["id"]
    else:
        rows, name = outlines.everything(), "all"
    if not rows:
        raise HTTPException(404, "There are no saved outlines to export.")
    name = re.sub(r"[^\w.-]", "_", name, flags=re.ASCII) + "_outlines"
    if body.format == "geojson":
        content, kind = outlines.to_geojson(rows, name), "application/geo+json"
    else:
        content, kind = outlines.to_geopackage(rows), "application/geopackage+sqlite3"
    return Response(content, media_type=kind, headers={"X-File-Name": f"{name}.{body.format}"})


app.mount("/", StaticFiles(directory=WEB, html=True), name="web")
