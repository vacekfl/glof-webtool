# <img src="glof_webtool/web/icon.svg" width="30" alt=""> GLOF webtool

[![DOI](https://img.shields.io/badge/DOI-10.5281%2Fzenodo.25579260-0b5cad)](https://doi.org/10.5281/zenodo.25579260)
[![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-0b5cad)](#install)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-0b5cad)](LICENSE)

A tool to quickly and easily step through satellite images of a glacial lake, detect glacial lake outburst
floods (GLOFs), and map the lake extent before and after the drainage. It runs locally and gets the images
from Google Earth Engine.

![Stepping through the images, extracting the water and saving the outlines](docs/images/demo.gif)

*The drainage of an ice-dammed lake in South Greenland between 6 and 13 September 2021.
Blue: outline before the drainage. Orange: open water left after it.*

- **No input data required.** Click a lake on the map, or open your own GeoPackage with lake outlines.
- **Select images fast on a timeline.** Sentinel-1 and -2, Landsat 1–9 and ASTER, since 1972.
- **Fast.** Move between images with the arrow keys, or compare the same date in different years.
- **Outlines in a few clicks.** Extract the water and click the lake, or draw an outline by hand.
- **Google Earth Engine (GEE).** Works with images from the GEE catalogue. Earth Engine project required (free for research).

[Install](#install) · [Start](#start) · [Connect to Earth Engine](#connect-to-earth-engine-once) ·
[Use](#use) · [Results](#results) · [Good to know](#good-to-know) · [Cite](#cite)

## Install

You need Python 3.10 or newer. Download the tool with **Code → Download ZIP** at the top of this page and
unpack it, or run `git clone https://github.com/vacekfl/glof-webtool.git`. Then open a terminal in the
folder.

The tool has been tested on Windows. It should also work on macOS and Linux, but this has not been tested
yet. Please [report a problem](https://github.com/vacekfl/glof-webtool/issues) if you find one.

With conda (recommended; on Windows, use the *Anaconda Prompt*):

```
conda create -n glof-webtool python=3.12
conda activate glof-webtool
python -m pip install -r requirements.txt
```

Without conda, on macOS and Linux:

```
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

Without conda, on Windows:

```
py -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

## Start

In a new terminal, activate the environment again first (`conda activate glof-webtool`, or
`source .venv/bin/activate`). Then run

```
python start.py
```

On Windows without conda, run `.venv\Scripts\python start.py` instead.

The tool opens in your browser. Keep the terminal open while you work, and stop the tool with Ctrl+C.

## Connect to Earth Engine (once)

At the first start, the tool asks for two things:

<img src="docs/images/connect.jpg" width="420" alt="The window for the sign-in and the Earth Engine project">

1. **Sign in with your Google account.** If you already use Earth Engine with Python on this
   computer, that login is used and you can skip this step. If you work at a public university or a
   government body, Google requires your institutional account.
2. **Enter the ID of your Earth Engine project**, for example `ee-yourname`. If you have none, the
   tool shows where to create and register one. This is free for research and other non-commercial use.
   Google verifies such projects and gives them a
   [monthly computing limit](https://developers.google.com/earth-engine/guides/noncommercial_tiers);
   above it, images load more slowly.

Work with your own account and project. If you use the GEE project of a colleague, you need the roles *Service Usage Consumer* and *Earth Engine
Resource Writer* in it.

The tool uses the sign-in of the official Earth Engine Python package, so Google shows the name *Earth
Engine Authenticator*. The login is stored in `.config/glof-webtool/login.json` in your home folder, and
**Sign out** deletes it.

If the sign-in in the browser does not work, click **Sign out** if it is shown, run
`earthengine authenticate` in the terminal (on Windows without conda:
`.venv\Scripts\earthengine authenticate`) and start the tool again.

## Use

![The tool with the outlines of an ice-dammed lake before and after a drainage](docs/images/overview.jpg)

The panel on the left follows the order of the work. The **i** buttons explain each part.

1. **Point**: click **Pick on map** and then the centre of a lake, or type its coordinates and click
   **Use coordinates**.
2. **Lake outlines** (instead of a point): open a GeoPackage with lake polygons and choose a lake from
   the list or on the map.
3. **Satellites**: Sentinel-1 and -2, Landsat 1–9 and ASTER.
4. **Filters**: years, months and cloud cover. Then click **Load images**.

Step through the images with the arrow keys or the timeline. *Page up* and *Page down* go to the same
date in the previous or next year.

To map an outline, press **D** and draw it, or press **E** to extract all water areas and click the
lake. Water can be extracted from Sentinel-2 and Landsat 4–9 images; on the others, draw by hand.
Points can be dragged, and a right click removes a point. Choose *Pre* or *Post* (drainage) and
save. The outline is saved with the date of the image on which you set the first point, also if you look
at another image later. Press **?** for all keyboard shortcuts.

The tool uses the light or dark design of your computer. The **◐** button at the top switches it.

### Your own GeoPackage

![A lake chosen from the list of a GeoPackage](docs/images/lakes.jpg)

Any GeoPackage or GeoJSON with polygons works, in any coordinate system. These column names are
recognised, in upper or lower case. You can also choose the columns in the tool.

| Content | Recognised names | Without it |
|---|---|---|
| Lake ID | `comb_id`, `lake_id`, `lakeid`, `id`, `gl_id`, `glake_id`, `objectid` | lakes are numbered |
| Name | `name`, `lake_name`, `lakename`, `gl_name` | no names |
| Region | `region`, `lake_region`, `basin`, `area_name`, `country` | no choice of regions |

Polygons with the same ID are joined to one lake.

## Results

**Export** writes the outlines of one lake or of all lakes as GeoJSON or GeoPackage (WGS84), with these
attributes:

| Attribute | Meaning |
|---|---|
| `lake_id`, `Name`, `Region` | from your GeoPackage; for points the name or the coordinates |
| `Label` | `pre-drainage` or `post-drainage` |
| `Date`, `Time`, `system:time_start` | time of the image (UTC); the last one in milliseconds since 1970. geopandas skips `Time` in GeoJSON files |
| `Area_km2` | area on the WGS84 ellipsoid |
| `Satellite`, `ImagePath` | satellite and Earth Engine ID of the image |
| `ImageCount`, `AllImages` | number and IDs of all tiles, if several tiles were shown together |
| `Source` | `manual`: drawn; `manual_ndwi_guided`: drawn over extracted water; `ndwi_extract`: extracted |
| `Edited` | whether the outline was changed afterwards (points moved or removed, holes filled) |
| `NDWI_threshold`, `NIR_ceiling` | limits of the water extraction, if it was used |
| `Notes`, `LakeFile` | your notes and the name of the GeoPackage |

Water is extracted where NDWI = (green − near infrared) / (green + near infrared) is at least 0.3 and the
near-infrared reflectance is at most 0.15. The ⚙ button next to **Extract water** changes these limits. Sentinel-2 Level-1C and Landsat
top-of-atmosphere reflectance are used. The search covers the lake and 4 km around it. Areas smaller than
0.001 km² are left out, and at most the 1000 largest are shown.

Your outlines are stored in the folder `glof-webtool-data` in your home folder, not in the program
folder. You can therefore replace the program with a new version without losing them. Use
`python start.py --data FOLDER` to keep them somewhere else.

## Good to know

- The tool is made for one person on their own computer. Do not make it reachable from a network.
- Lakes that cross the 180° meridian are not supported.
- Several tiles of one overpass are listed as one image. If no single tile covers the lake, the tiles
  are shown together.
- The search lists all images that touch the lake. The cloud cover is that of the whole image.
- The background map (Esri World Imagery) is only for orientation. Do not draw outlines on it.

## Files

```
start.py            starts the tool
requirements.txt    Python packages
glof_webtool/       the program
    server.py         receives the requests of the page
    account.py        Google sign-in and Earth Engine project
    lakes.py          reads the GeoPackage
    scenes.py         images and water extraction in Earth Engine
    outlines.py       saved outlines and export
    geometry.py, settings.py
    web/              the page (HTML, CSS and JavaScript, no build step)
tests/              automatic tests
docs/               pictures of this page
```

## Problems and ideas

Please open an [issue](https://github.com/vacekfl/glof-webtool/issues). Changes to the code are welcome as
a pull request. The tests need no Earth Engine account:

```
python -m pip install pytest
python -m pytest
```

All versions are listed in the [changelog](CHANGELOG.md).

## Cite

If the tool helps your research, please cite it:

> Vacek, F. (2026). *GLOF webtool* (version 1.0.0) [Computer software]. Zenodo.
> https://doi.org/10.5281/zenodo.25579261

This DOI stands for version 1.0.0. The DOI
[10.5281/zenodo.25579260](https://doi.org/10.5281/zenodo.25579260) always leads to the newest version.
**Cite this repository** on the right side of this page gives the reference as BibTeX.

## Licence and credits

The code is published under the [MIT licence](LICENSE). Images: contains modified Copernicus Sentinel
data; Landsat images courtesy of the U.S. Geological Survey; ASTER data courtesy of NASA/METI. The map
uses [Leaflet](https://leafletjs.com) and [Leaflet-Geoman](https://geoman.io). Background map: Esri World
Imagery (Esri, Vantor, Earthstar Geographics and the GIS User Community), under Esri's own terms.
