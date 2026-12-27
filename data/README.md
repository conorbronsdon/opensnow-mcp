# Ski-area list

`ski-areas.json` lists ski areas with at least one lift. It lets the server turn a resort name into a point on the mountain without calling a geocoding service.

© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). If you change the list and share it, share it under the same license.

Each row is `[name, other names, state or province, region code, latitude, longitude, lowest lift station in m, highest lift station in m, SNOTEL station]`. The station is `[id, name, height in m, distance in km]`, or `null`.

- Heights come from the [Mapzen terrain tiles](https://github.com/tilezen/joerd/blob/master/docs/attribution.md), through [OpenTopoData](https://www.opentopodata.org/datasets/mapzen/).
- Stations are the USDA's SNOTEL sites within 15 km, no more than 300 m above or below the lifts.

A resort is missing or wrong? Fix it in OpenStreetMap, then run `node scripts/build-ski-areas.mjs`. It takes about 20 minutes, because the height service allows one request a second.
