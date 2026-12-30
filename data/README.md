# Ski-area list

`ski-areas.json` lists ski areas with at least one lift. It lets the server turn a resort name into a point on the mountain without calling a geocoding service.

The names, places and lifts are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), and the list is available under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). If you change the list and share it, share it under the same license.

Each row is `[name, other names, state or province, region code, latitude, longitude, lowest lift station in m, highest lift station in m, SNOTEL station, website]`. The station is `[id, name, height in m, distance in km]`, or `null`. The website is a link, or `null`.

- Heights come from the Mapzen terrain tiles, through [OpenTopoData](https://www.opentopodata.org/datasets/mapzen/). See the credits below.
- Stations are the USDA's SNOTEL sites within 15 km, no more than 300 m above or below the lifts.
- Websites come from the area's own `website`, `contact:website` or `url` tag, or from a second mapped copy of the same resort. Broken links, social networks and directories are left out. Nobody checks that a link still works. To add a missing one, add the tag in OpenStreetMap.

A resort is missing or wrong? Fix it in OpenStreetMap, then run `node scripts/build-ski-areas.mjs`. It takes about 20 minutes, mostly fetching heights.

An outline with no name in OpenStreetMap is skipped. `NAMES` in the script names the few that matter, such as Hunter Mountain in New York, from another OpenStreetMap object at the same resort.

## Height data credits

From the [Mapzen terrain tiles attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md):

- ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691, and 1542736
- Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017
- Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich
- Canada terrain data contains information licensed under the Open Government Licence – Canada
- Europe terrain data produced using Copernicus data and information funded by the European Union - EU-DEM layers
- Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration
- Mexico terrain data source: INEGI, Continental relief, 2016
- New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved)
- Norway terrain data © Kartverket
- United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All rights reserved
- United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey
