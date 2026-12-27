<div align="center">

# opensnow-mcp

Snow forecasts, resort snow reports and Daily Snow posts from the OpenSnow API, for AI agents. Read-only and unofficial.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Node](https://img.shields.io/badge/Node-22+-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Podcast](https://img.shields.io/badge/Podcast-Chain_of_Thought-purple?style=flat-square)](https://chainofthought.show/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=opensnow-mcp)
[![X](https://img.shields.io/badge/X-@ConorBronsdon-black?style=flat-square&logo=x)](https://x.com/ConorBronsdon)

</div>

---

An MCP server for the [OpenSnow API](https://opensnow.com/api/). Ask your assistant things like:

- "Alta, Snowbird or Brighton this weekend?"
- "How much snow is Steamboat getting, and will it be windy?"
- "What does the Colorado forecaster say about the next storm?"
- "Any winter storm warnings at Kirkwood or Palisades?"

> [!IMPORTANT]
> **You need your own OpenSnow API key.** OpenSnow gives API access only to commercial partners, so a regular OpenSnow subscription is not enough. [Request access here](https://opensnow.com/api/start). Without a key, see [servers that need no key](docs/prior-art.md#servers-that-need-no-opensnow-key).

> [!NOTE]
> **Version 0.1 has not been run against the live API.** It is built from OpenSnow's published route documentation and tested with synthetic data in that format. If you have a key, `--check` (below) tests every route this server uses. Please [open an issue](https://github.com/conorbronsdon/opensnow-mcp/issues) with what it prints. It never prints your key.

## Tools

| Tool | What it answers | API access level |
|---|---|---|
| `opensnow_snow_forecast` | How much snow a place gets over 5 days: ski-day totals with ranges, day and night detail | 10 |
| `opensnow_compare_resorts` | Where to go: ranks 2 to 10 resorts by forecast or reported snow, with wind and rain | 10 |
| `opensnow_snow_report` | What a resort reports now: status, new snow, base, lifts, terrain, and how old the report is | 10 |
| `opensnow_daily_snow` | Why: the latest written forecast from an OpenSnow meteorologist | 10 |
| `opensnow_point_forecast` | Weather at any coordinates and elevation. No snowfall amounts | 5 |
| `opensnow_weather_alerts` | Active weather alerts for up to 50 places in one request | not documented |

Every tool only reads data.

## Setup

The package is not on npm yet, so build it from source. You need Node 22 or later.

```bash
git clone https://github.com/conorbronsdon/opensnow-mcp.git
cd opensnow-mcp
npm install
npm run build
```

Test your key. The command tries every route and lists what the key can use:

```bash
OPENSNOW_API_KEY=your-key npm run check
```

In PowerShell: `$env:OPENSNOW_API_KEY = "your-key"; npm run check`

To check with a place other than Alta, add its slug: `npm run check -- <slug>`

Then add the server to your MCP client. This is the format for Claude Desktop (`claude_desktop_config.json`) and Claude Code (`.mcp.json`):

```json
{
  "mcpServers": {
    "opensnow": {
      "command": "node",
      "args": ["/path/to/opensnow-mcp/dist/index.js"],
      "env": {
        "OPENSNOW_API_KEY": "your-key"
      }
    }
  }
}
```

## Naming a place

OpenSnow's API has no search. Give a tool any of these:

- the slug from the place's page: `alta`, from `opensnow.com/location/alta`
- the whole page URL
- a numeric location id
- a plain name, which is tried as a slug: "Aspen Highlands" becomes `aspenhighlands`, then `aspen-highlands` (`opensnow_weather_alerts` tries only the first)

Results include the place's name so the assistant can confirm it found the right one. Daily Snow regions work the same way, from `opensnow.com/dailysnow/<slug>`.

## Reading the numbers

- **A ski day is not a calendar day.** OpenSnow counts the night before plus that day. Six inches on Saturday night and three on Sunday make Sunday a 9-inch ski day.
- **`null` means not reported.** The server never turns it into zero, and `opensnow_compare_resorts` lists such resorts last, without a rank. It does the same when a resort is missing forecast days that the others have, and says how many ski days the ranking covers.
- **Snow reports come from the resort.** `report_age_hours` shows how old each one is, and reports over 36 hours old are not ranked.
- **There is no powder score.** Rankings use OpenSnow's own snowfall numbers, and you can see every number behind them.
- **Snowfall is treated as a total for its period.** The API docs label every amount "in/h", even the ones they describe as totals. `--check` tests this against live data, and `opensnow_snow_forecast` adds a warning whenever the day and night amounts can't be confirmed against the ski-day totals.

## Terms of use

Your key comes with OpenSnow's [API terms](https://support.opensnow.com/api/api-terms). Three of them matter most here:

- **Credit OpenSnow wherever the data is shown.** OpenSnow requires its "Powered by OpenSnow" logo on every screen that shows the data, with the credit above the data and a "View Forecast Details" link below it. Every result carries the credit text, plus any link and logo URLs that OpenSnow returned.
- **Don't resell or redistribute raw data.** This server runs locally with your own key and saves nothing to disk. Don't host it for other people.
- **Don't train models on it, or rely on it alone for life-safety decisions.** It is not an avalanche forecast. Before going into the backcountry, check your avalanche center: [avalanche.org](https://avalanche.org) in the US or [avalanche.ca](https://avalanche.ca) in Canada.

## Not included

- **Map tiles.** `/maps/tiles` returns image tiles for a map, which an assistant can't read.
- **StormNet.** Its docs don't show a response format, and it is offered as a separate API.
- **`/forecast/detail`.** `opensnow_snow_forecast` covers the same 5 days in more detail.
- **A built-in resort list.** OpenSnow doesn't publish one through the API, and its terms forbid scraping the site.

## Development

```bash
npm run lint   # type-check
npm test       # build, then run every test; nothing calls OpenSnow
```

[docs/prior-art.md](docs/prior-art.md) covers the other ski and snow MCP servers and what this one learned from them.

---

## About

Built by [Conor Bronsdon](https://conorbronsdon.com/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=opensnow-mcp), host of [Chain of Thought](https://chainofthought.show/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=opensnow-mcp). More on [GitHub](https://github.com/conorbronsdon), [X](https://x.com/ConorBronsdon) and [LinkedIn](https://www.linkedin.com/in/conorbronsdon/).

## Disclaimer

*This is an independent personal project, not affiliated with, sponsored by, or endorsed by any company. All views expressed are my own.*

OpenSnow is a service of Cloudnine Weather, Inc., which owns its name and marks. This project is not an OpenSnow product.

## License

[MIT](LICENSE), for the code. OpenSnow's data stays under OpenSnow's terms.
