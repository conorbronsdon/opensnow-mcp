# Security

This server only reads data. The thing to protect is your `OPENSNOW_API_KEY`, if you have one. It is sent only to `api.opensnow.com`.

OpenSnow takes the key in the query string, so the server never puts a request URL, or an error that might contain one, in tool output or logs. It also removes the key from any error text OpenSnow sends back, and refuses redirects. Tests in `src/__tests__/client.test.ts` and `src/__tests__/stdio.test.ts` cover this.

The key is read from the environment and sent only to `https://api.opensnow.com`. Nothing is written to disk.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: open the **Security** tab on this repo and click **Report a vulnerability**. Please don't open a public issue for a security problem.
