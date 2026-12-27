# Other ski and snow MCP servers

Checked on 2026-12-26 by listing each server's tools and reading its public docs. Counts and features may have changed since.

We found no MCP server run by OpenSnow itself. Its site, API docs and support pages don't mention one, and the official MCP registry has no entry for it.

## For OpenSnow

**[opensnow-pp-mcp](https://github.com/mvanhorn/printing-press-library)** by Dave Morin, part of the Printing Press library (Go, Apache-2.0). It also needs an OpenSnow partner key. It comes with a command-line tool and adds local features such as a powder score. Choose it if you want a CLI, or its scoring.

This project shares no code with it. It returns labeled, trimmed results instead of raw API responses, credits OpenSnow in each result, and shows snowfall ranges instead of a score.

## Servers that need no OpenSnow key

None of these say they use OpenSnow's data. All of them listed their tools without a key when checked.

| Server | Tools | Good for |
|---|---|---|
| [SnowSure](https://www.snowsure.ai/mcp) | 51 | The widest range: forecasts, snow history, passes, roads, lodging |
| [EM Snow](https://snow.extreme-media.co.uk/mcp) | 32 | Planning a day on the mountain: routes, sun, webcams |
| [Powder to the People](https://powdertothepeople.org/api/mcp) | 11 | Snowfall rankings across about 400 US and Canadian resorts |
| [status.live ski](https://status.live/ski/mcp) | 7 | Which resorts and lifts are open now |
| [Snow Stake](https://mcp.powcall.com/mcp) | 4 | Forecast ranges out to 15 days, with a published accuracy record |

These links are MCP endpoints. Add them to an MCP client instead of opening them in a browser.

## What this server took from them

| Idea | Seen in | Here |
|---|---|---|
| Few tools, so the model picks the right one | Snow Stake, status.live | 3 tools without a key, 7 more with one |
| Descriptions that say when to use the tool | Snow Stake, Powder to the People | Every tool |
| Ranges, not one confident number | Snow Stake | `low` and `high` beside every expected amount, from four weather models when there is no key |
| Say how old the data is | status.live | `report_age_hours` |
| Tell "nothing to report" from "could not check" | status.live | `not_checked` for alerts, `failed` for comparisons, `null` for missing numbers |
| A source link in the result | Powder to the People | `credit` in every result |
