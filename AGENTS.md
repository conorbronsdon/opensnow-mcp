# opensnow-mcp

Unofficial, read-only MCP server for the OpenSnow partner API. TypeScript, stdio only.

`npm test` builds and runs everything. `npm run lint` type-checks. Tests never call OpenSnow.

## Layout

- `src/client.ts`: HTTP, retries, error mapping. The only file that touches the network.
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
| Every result carries `credit` (OpenSnow's API terms require it) | `tools.test.ts` "credits OpenSnow in every result" |
| Every tool is read-only and sets all four hints | `tools.test.ts` "lists exactly these tools" |
| `null` stays `null`; it is never turned into 0 | `tools.test.ts` "keeps missing numbers as null", "keeps zero and null apart" |
| Demo data is marked as made up in every result, and never credited to OpenSnow | `demo.test.ts` "marks every result as made up" |
| `server.json` matches `package.json`, description at most 100 characters | `stdio.test.ts` "keeps the registry metadata in step" |
| Use only routes documented at https://opensnow.com/api/. No scraping, no private endpoints, no bundled location list (OpenSnow's terms forbid scraping) | Not enforced: review |
| Fixtures are synthetic. Never commit a real API response or post text | Not enforced: review |
| No HTTP transport and no shared key: the API terms forbid redistributing raw data | Not enforced: review |
