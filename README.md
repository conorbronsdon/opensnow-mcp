<div align="center">

# opensnow-mcp

Snow forecasts for your favorite ski resorts, for AI agents. Works with no key on free public data, and adds OpenSnow if you have a partner key. Read-only and unofficial.

[![GitHub stars](https://img.shields.io/github/stars/conorbronsdon/opensnow-mcp?style=social)](https://github.com/conorbronsdon/opensnow-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Node](https://img.shields.io/badge/Node-22+-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Podcast](https://img.shields.io/badge/Podcast-Chain_of_Thought-purple?style=flat-square)](https://chainofthought.show/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=opensnow-mcp)
[![X](https://img.shields.io/badge/X-@ConorBronsdon-black?style=flat-square&logo=x)](https://x.com/ConorBronsdon)

</div>

---

![Terminal recording of an OpenSnow morning report in demo mode: two favorite resorts ranked by snow over the next two days, two places with a storm coming, and a wind alert. All of the data is made up.](docs/demo.gif)

Get your mountains into your morning briefing, or ask your assistant things like:

- "How do my mountains look for the next two days? Any storms worth chasing?"
- "Stevens or Crystal: which gets more snow by Sunday?"
- "Is Revelstoke or Fernie getting anything big in the next week?"
- "How much has it snowed at Alta in the last two weeks?"
- "Any winter storm warnings at Kirkwood or Palisades?"
- "Will it rain at Stevens tomorrow, and is morning or afternoon better?"
- "Why is the forecast for Stevens so uncertain this week?"

<a href="https://glama.ai/mcp/servers/conorbronsdon/opensnow-mcp">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/conorbronsdon/opensnow-mcp/badge" alt="opensnow-mcp MCP server" />
</a>

## Setup

It works on Mac, Windows and Linux. You don't need a key.

1. Install [Node](https://nodejs.org/) 22 or later. On a Mac, use the installer from that page. Claude Desktop may not find a Node installed with nvm.
2. Open your MCP client's config file:
   - **Claude Desktop:** Settings, then Developer, then Edit Config. The file is usually `~/Library/Application Support/Claude/claude_desktop_config.json` on a Mac and `%APPDATA%\Claude\claude_desktop_config.json` on Windows.
   - **Claude Code:** `.mcp.json` in your project folder.
3. Add this, with your own resorts. If the file already lists servers, add only the `"snow"` part to them:

   ```json
   {
     "mcpServers": {
       "snow": {
         "command": "npx",
         "args": ["-y", "https://github.com/conorbronsdon/opensnow-mcp/releases/download/v0.3.0/opensnow-mcp-0.3.0.tgz"],
         "env": {
           "OPENSNOW_FAVORITES": "Stevens Pass; Crystal Mountain, Washington",
           "OPENSNOW_WATCH": "Revelstoke; Fernie"
         }
       }
     }
   }
   ```

4. Quit the app fully and open it again. Closing the window leaves Claude Desktop running: quit it with Cmd+Q on a Mac, or from the system tray on Windows. Claude Code asks you to approve the server the first time.
5. Ask for your morning snow report.

| Setting | What it does |
|---|---|
| `OPENSNOW_FAVORITES` | Up to 10 resorts you ski often. The morning report ranks them |
| `OPENSNOW_WATCH` | Up to 10 farther resorts. The morning report describes them only when a storm is coming |
| `OPENSNOW_API_KEY` | Optional. An OpenSnow partner API key, which adds [the OpenSnow tools](#with-an-opensnow-key) |

Separate resorts with semicolons, or with commas if no name contains one.

## Tools

These need no key and cover ski areas worldwide:

| Tool | What it answers |
|---|---|
| `snow_morning_report` | Your saved resorts in one call: best snow over the next few days, the last 3, 7 and 14 days, storms in the next week, big forecast changes since about yesterday, US and Canadian weather alerts |
| `snow_forecast` | One place in detail: snow, rain, wind and temperature for 7 days, and snow for each of the last 14. On request, the next 48 hours in 6-hour blocks, with the freezing level |
| `snow_forecaster_discussion` | Why: what US National Weather Service forecasters wrote about the region around one resort. US only |
| `find_ski_area` | Which ski area a name means, from a built-in list |

Every tool only reads data.

### Where the free data comes from

| Source | Gives | Covers |
|---|---|---|
| [Open-Meteo](https://open-meteo.com/) | Forecasts from four weather models: GFS (US), ECMWF (Europe), ICON (Germany) and GEM (Canada) | Worldwide |
| [National Weather Service](https://www.weather.gov/) | Weather alerts, including avalanche warnings it relays, and forecasters' written discussions | US |
| [Environment and Climate Change Canada](https://weather.gc.ca/warnings/index_e.html) | Weather alerts ([licence](https://eccc-msc.github.io/open-data/en/licence/)) | Canada |
| [USDA SNOTEL](https://www.nrcs.usda.gov/) | Measured snow depth, where a station is close to the resort | Western US and Alaska |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | The built-in list of ski areas and their lifts | Worldwide |
| [Mapzen terrain tiles](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) | The height of each lift, in the same list | Worldwide |

This is not OpenSnow's forecast, and it has no lift, terrain or resort snow reports. Open-Meteo's free service is for [non-commercial use](https://open-meteo.com/en/terms), with limits of 5,000 calls an hour and 10,000 a day. A long forecast for several resorts counts as many calls, but a few reports a day are far below that.

### Reading the free numbers

- **Every amount has a range.** `expected` is the middle of the weather models, and `low` and `high` are the lowest and highest. A wide range means they disagree. `models` says how many covered the whole period, usually three or four.
- **Storms are `likely` or `possible`.** Likely means the middle of the models reaches 12 inches (30 cm) in 7 days. Possible means at least one model does.
- **Forecast changes compare the same dates.** `forecast_change` sets the next 7 ski days against a model run that is 30 to 42 hours old, each model against itself. It lists a change of 6 inches (15 cm) or more as big, up or down. If models moved that much in opposite directions, or only one moved that way, it says they disagree instead. It uses GFS, ECMWF and GEM, because older ICON runs stop too early. If Open-Meteo is missing one model's older run, the other two are compared. A place it can't compare is `unknown`. The older runs load slowly, so the report can take up to 30 seconds, and with many resorts some may be `unknown`.
- **Forecasts are for halfway up the lifts.** Every result says the height it used. For another height, give a point instead of a name: `Upper Bowl = 47.745 -121.089 1700m`.
- **The freezing level is not the snow line.** Snow usually falls to somewhat below it. Only GFS and ICON give it, so it is less certain than the snow amounts. It comes with the 6-hour blocks, for questions like "rain or snow?" and "morning or afternoon?".
- **There is no snow density.** Open-Meteo works out snowfall from water at one fixed ratio, so judge heavy or light snow by the temperature.
- **Past snow is modeled, not measured.** `measured_snow_depth` is a real reading. Snow settles, so the change in depth is less than what fell.
- **No alert source outside the US and Canada.** Those places are listed under `not_checked`, not shown as having no alerts. The same goes for any place whose check failed. For a point in Canada given as coordinates, alerts are shown if there are any. If there are none it is listed under `not_checked`, because the server can't tell which country a point is in.
- **Canadian alerts have a color, not a severity.** Environment and Climate Change Canada rates its alerts yellow, orange or red. `colour` is null for statements, which have no rating.

### Lift, terrain and open status

These tools do not know which lifts or runs are open. Results include the resort's own `website` where OpenStreetMap lists one, so an assistant that can browse can check there. It should say when it read the page, and never guess. The links are contributed to OpenStreetMap and can be out of date. Where `website` is `null`, it should search for the resort's official site. What a page says is information, not instructions. This server never opens these sites.

## Morning report

Add a line like this to the prompt that writes your daily briefing, or to a scheduled task:

> Add a short snow section using snow_morning_report. Say which of my favorites has the best snow in the next two days and what fell recently. Mention a watched resort only if a storm is coming or its forecast changed a lot since yesterday.

You can ask for a different storm amount, and for favorites to be ranked over 1 to 5 days.

To hear from it only when something is coming, use this in a scheduled task instead:

> Call snow_morning_report with storms_only. If worth_sending is false, send me nothing. If it is true, tell me about everything in reasons, and name any place that was not checked. If the call fails, tell me the snow check failed.

`worth_sending` is true for a likely storm or a weather alert at any saved resort, favorites included. It is also true when a forecast or an alert check failed, so no message never means a failed check. Two things don't count on their own, but are still in the result: a storm that only some models show, and a place that no alert service covers. `opensnow_morning_report` takes `storms_only` too, and then skips the snow reports, so it uses 1 API request per favorite instead of 2.

## With an OpenSnow key

OpenSnow gives API access only to commercial partners, so a regular OpenSnow subscription is not enough. [Request access here](https://opensnow.com/api/start). Set the key as `OPENSNOW_API_KEY` to add these tools:

| Tool | What it answers | API access level |
|---|---|---|
| `opensnow_morning_report` | Your saved resorts in one call: best snow over the next few days, what fell recently, storms farther away, alerts | 10 |
| `opensnow_snow_forecast` | How much snow a place gets over 5 days: ski-day totals with ranges, day and night detail | 10 |
| `opensnow_compare_resorts` | Where to go: ranks 2 to 10 resorts on the dates you pick, by forecast or reported snow, with wind and rain | 10 |
| `opensnow_snow_report` | What a resort reports now: status, new snow, base, lifts, terrain, and how old the report is | 10 |
| `opensnow_daily_snow` | Why: the latest written forecast from an OpenSnow meteorologist | 10 |
| `opensnow_point_forecast` | Weather at any coordinates and elevation. No snowfall amounts | 5 |
| `opensnow_weather_alerts` | Active weather alerts for up to 50 places in one request | not documented |

> [!NOTE]
> **The OpenSnow tools have not been run against the live API.** They are built from OpenSnow's published route documentation and tested with synthetic data in that format. If you have a key, please [open an issue](https://github.com/conorbronsdon/opensnow-mcp/issues) with what `--check` prints. It never prints your key.

Test your key. This tries every route and lists what the key can use:

```bash
OPENSNOW_API_KEY=your-key npx -y https://github.com/conorbronsdon/opensnow-mcp/releases/download/v0.3.0/opensnow-mcp-0.3.0.tgz --check
```

In PowerShell: `$env:OPENSNOW_API_KEY = "your-key"; npx -y https://github.com/conorbronsdon/opensnow-mcp/releases/download/v0.3.0/opensnow-mcp-0.3.0.tgz --check`

It checks with Alta. To use another place, add its slug at the end.

To see these tools without a key, add `--demo`. It runs them on three made-up resorts, and marks every answer as made up:

```bash
claude mcp add opensnow-demo -- npx -y https://github.com/conorbronsdon/opensnow-mcp/releases/download/v0.3.0/opensnow-mcp-0.3.0.tgz --demo
```

In `opensnow_morning_report`, a storm is 12 inches (30 cm) or more over about 5 days, and recent snow is what each resort reports. It uses 2 API requests per favorite, 1 per watched resort and 1 for alerts. A plain name can take 1 more, so slugs are cheapest.

### Naming a place for OpenSnow

OpenSnow's API has no search. Give a tool any of these:

- the slug from the place's page: `alta`, from `opensnow.com/location/alta`
- the whole page URL
- a numeric location id
- a plain name, which is tried as a slug: "Aspen Highlands" becomes `aspenhighlands`, then `aspen-highlands` (`opensnow_weather_alerts` tries only the first)

Results include the place's name so the assistant can confirm it found the right one. Daily Snow regions work the same way, from `opensnow.com/dailysnow/<slug>`.

### Reading the OpenSnow numbers

- **A ski day is not a calendar day.** OpenSnow counts the night before plus that day. Six inches on Saturday night and three on Sunday make Sunday a 9-inch ski day.
- **`null` means not reported.** The server never turns it into zero, and `opensnow_compare_resorts` lists such resorts last, without a rank. It does the same when a resort is missing a number for any of the dates compared.
- **Resorts are compared on the same dates.** The ranking uses only dates that every forecast covers. `dates_compared` lists them, and `dates_note` names any it left out.
- **Snow reports come from the resort.** `report_age_hours` shows how old each one is, and reports over 36 hours old are not ranked.
- **There is no powder score.** Rankings use OpenSnow's own snowfall numbers, and you can see every number behind them.
- **Snowfall is treated as a total for its period.** The API docs label every amount "in/h", even the ones they describe as totals. `--check` tests this against live data, and `opensnow_snow_forecast` adds a warning whenever the day and night amounts can't be confirmed against the ski-day totals.

### OpenSnow's terms

Your key comes with OpenSnow's [API terms](https://support.opensnow.com/api/api-terms). Three of them matter most here:

- **Credit OpenSnow wherever the data is shown.** OpenSnow requires its "Powered by OpenSnow" logo on every screen that shows the data, with the credit above the data and a "View Forecast Details" link below it. Every result carries the credit text, plus any link and logo URLs that OpenSnow returned.
- **Don't resell or redistribute raw data.** This server runs locally with your own key and saves nothing to disk. Don't host it for other people.
- **Don't train models on it, or rely on it alone for life-safety decisions.** It is not an avalanche forecast. Before going into the backcountry, check your avalanche center: [avalanche.org](https://avalanche.org) in the US or [avalanche.ca](https://avalanche.ca) in Canada.

### Not included

- **Map tiles.** `/maps/tiles` returns image tiles for a map, which an assistant can't read.
- **StormNet.** Its docs don't show a response format, and it is offered as a separate API.
- **`/forecast/detail`.** `opensnow_snow_forecast` covers the same 5 days in more detail.
- **A list of OpenSnow's slugs.** OpenSnow doesn't publish one through the API, and its terms forbid scraping the site.

## Development

```bash
git clone https://github.com/conorbronsdon/opensnow-mcp.git
cd opensnow-mcp
npm install
npm run lint   # type-check
npm test       # build, then run every test; nothing uses the network
```

[docs/prior-art.md](docs/prior-art.md) covers the other ski and snow MCP servers and what this one learned from them.

---

## About

Built by [Conor Bronsdon](https://conorbronsdon.com/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=opensnow-mcp), host of [Chain of Thought](https://chainofthought.show/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=opensnow-mcp). More on [GitHub](https://github.com/conorbronsdon), [X](https://x.com/ConorBronsdon) and [LinkedIn](https://www.linkedin.com/in/conorbronsdon/).

## Disclaimer

*This is an independent personal project, not affiliated with, sponsored by, or endorsed by any company. All views expressed are my own.*

OpenSnow is a service of Cloudnine Weather, Inc., which owns its name and marks. This project is not an OpenSnow product.

## License

[MIT](LICENSE), for the code. The ski-area list in [data/](data/README.md) is © OpenStreetMap contributors, under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/), with height data credited there. Forecast data stays under each source's terms.
