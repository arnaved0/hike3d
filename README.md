# Hike3D

Search a hike or a mountain, or draw an area on the map, and get a 3D terrain model with trails highlighted. Export it for 3D printing as STL, 3MF or STEP.

## What it does

- **Search a mountain.** Hike3D finds the peak, marks the area around it (2–20 km, adjustable) and shows it in 3D. Trails near the peak are listed closest first; tick any you want highlighted.
- **Search a hike.** Hike3D loads the whole mapped trail, fits the area to it, and highlights it.
- **Draw an area.** Drag a box on the map (on a phone, tap two corners). You get the terrain plus every trail inside it.
- **Highlight trails** in any colour, or turn on *Plain* for no highlight.
- **Print models**
  - *Terrain*: one solid.
  - *Colour trail*: terrain and trail as two parts of one object, for multi-colour printers. The trail is inlaid 1.5 mm into the terrain and stands proud by the "raised by" amount.
  - *Puzzle*: the trail is a flat-bottomed strip; the mountain has a matching slot cut through it with the fit clearance you set. Push the trail up into the slot from underneath.
- **Export**: STL (a zip of parts when there are two), 3MF (coloured parts; one object for colour mode, side by side for puzzle), STEP (coloured B-rep solids; reduced detail because STEP files get large).

## Run it

It's a static site with no build step and no API keys. All libraries are in `vendor/`.

```bash
cd hike3d
python3 -m http.server 8000
# open http://localhost:8000
```

It has to be served over http(s); opening `index.html` as a file won't work, because the model builder runs in a module Web Worker.

To publish on GitHub Pages: push the folder to a repo, then Settings → Pages → deploy from branch, root folder.

## Data sources

| What | Source |
|---|---|
| Place search | [Nominatim](https://nominatim.org) (OpenStreetMap). Please keep to light, interactive use. |
| Trails and peaks | [Overpass API](https://overpass-api.de), with two mirrors as fallback |
| Elevation | [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), terrarium encoding, up to zoom 15 (about 5 m pixels; true resolution depends on the source data for that region) |
| Imagery | Esri World Imagery |
| Map | OpenTopoMap, OpenStreetMap, Esri |

## Code layout

- `js/app.js`: UI, map, search flow, trails list
- `js/osm.js`: Nominatim and Overpass queries, joining trail ways into lines
- `js/terrain.js`: elevation grid and imagery for a region
- `js/viewer.js`: three.js terrain view and print preview
- `js/model.js`: printable solids (terrain grid solid, trail strip, slot) using [manifold-3d](https://github.com/elalish/manifold)
- `js/export.js`: STL, 3MF and STEP writers
- `js/worker.js`: runs model building and exports off the main thread
- `test/`: Node and Playwright tests using saved Brunswick Mountain data
