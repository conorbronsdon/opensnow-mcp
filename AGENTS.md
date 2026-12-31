# opensnow-mcp

Unofficial, read-only MCP server for ski snow forecasts. TypeScript, stdio only. The `snow_` tools use free public sources and need no key. The `opensnow_` tools need an OpenSnow partner key and are listed only when one is set.

`npm test` builds and runs everything. `npm run lint` type-checks. Tests never use the network. After `npm test`, `node scripts/check-install.mjs` packs the build and installs it with npx, which does use the network. CI runs both on Linux, Windows and Mac.

## Layout

- `src/client.ts`: OpenSnow HTTP, retries, error mapping. The only file that is given the key.
- `src/public-client.ts`: HTTP for the free sources. The only other file that touches the network.
- `src/public-shape.ts`, `src/public-tools.ts`: results and tools for the free sources.
- `src/hourly.ts`: the 6-hour blocks in `snow_forecast`.
- `src/discussion.ts`: splits a National Weather Service forecast discussion into sections and shapes the result.
- `src/change.ts`: how much the forecast moved since about a day ago.
- `src/ski-areas.ts`: finds a resort by name in `data/ski-areas.json`, which `scripts/build-ski-areas.mjs` generates. Don't edit the list by hand.
- `src/schemas.ts`: the documented response fields this server uses.
- `src/shape.ts`: API response to tool result.
- `src/tools.ts`: tool names, descriptions, inputs.
- `src/settings.ts`: reads the saved resort lists.
- `src/demo.ts`: made-up data for `--demo`, served in place of the network.
- `src/check.ts`: `--check`, which tests a real key against every route.

## Rules

| Rule | Checked by |
|---|---|
| The API key never reaches tool output, logs or errors | `client.test.ts` "never exposes the key", `tools.test.ts` "hides unexpected errors", `stdio.test.ts` |
| The OpenSnow key is never sent to another host | `public.test.ts` "sends the OpenSnow key to none of the free sources" |
| Every result carries `credit` for its real source | `tools.test.ts` "credits OpenSnow in every result", `public.test.ts` "credits the real source" |
| A weather model missing any hour is left out of that total | `public.test.ts` "drops a model from any total" |
| A forecast change compares each model with its own earlier run over the same hours. Never use `previous_day1` as yesterday's forecast: beyond 1 to 2 days ahead it equals the latest one | `change.test.ts` "compares each model with itself", "asks for one named run" |
| A place that can't be compared is `unknown`, never "no change" | `change.test.ts` "never reads a missing hour as no change" |
| A place whose alerts weren't checked never looks alert-free | `public.test.ts` "never lets an unchecked place look alert-free" |
| A Canadian alert that is over is left out, and a point that may not be in Canada never looks alert-free | `public.test.ts` "alerts in Canada" |
| A name that fits two ski areas is an error, not a guess | `public.test.ts` "asks instead of guessing between two", "a short name" |
| Only a point the weather service doesn't cover is reported as outside the US; other failures say what failed | `discussion.test.ts` "never mistakes a failure" |
| `storms_only` never says there is nothing to send when a check failed | `public.test.ts` "never stays quiet about a place it could not check", `tools.test.ts` "never stays quiet when the alerts could not be checked" |
| Every tool refuses unknown arguments before any request | `arguments.test.ts` |
| Every tool is read-only and sets all four hints | `tools.test.ts` "lists exactly these tools" |
| `null` stays `null`; it is never turned into 0 | `tools.test.ts` "keeps missing numbers as null", "keeps zero and null apart" |
| Demo data is marked as made up in every result, and never credited to OpenSnow | `demo.test.ts` "marks every result as made up" |
| `server.json` matches `package.json`, description at most 100 characters | `stdio.test.ts` "keeps the registry metadata in step" |
| Use only routes documented at https://opensnow.com/api/. No scraping, no private endpoints, no list of OpenSnow's locations (its terms forbid scraping). The bundled ski-area list comes from OpenStreetMap | Not enforced: review |
| Fixtures are synthetic. Never commit a real API response or post text | Not enforced: review |
| No HTTP transport and no shared key: the API terms forbid redistributing raw data | Not enforced: review |
