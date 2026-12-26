# uptime

Tells you when a live product is down. `uptime.mjs` opens the public addresses in a settings file. An address
that gives the wrong answer three times in a row, with 30 seconds between tries, makes the run fail (exit 1). It
signs in nowhere and changes nothing.

It needs a clock outside the agents' host that runs it every few minutes and posts a failed run to the room
where the product's alerts land.

## Settings

| What | Where |
|---|---|
| Addresses | the product's repository, `ops/uptime/settings.json` |
| How often | the clock |
| Room | where the clock posts failed runs |
| Who is woken | the agent that listens to the clock's posts in that room |

```json
{
  "checks": [
    { "name": "website", "url": "https://example.com/", "contains": "<div id=\"root\">" },
    { "name": "api and database", "url": "https://api.example.com/health", "contains": "\"ok\":true" }
  ]
}
```

`status` is the expected answer, 200 unless set. Redirects are not followed. Use `contains` where an address
answers 200 even when something behind it is broken.

## Set up for a product

1. In the product's repository, add `ops/uptime/settings.json` and an `ops/uptime/build.sh` that fetches the
   script at one commit of this repository, so a change here reaches the product only when that line moves:

   ```sh
   #!/bin/sh
   set -eu
   commit=<full commit id>
   curl -fsSL "https://raw.githubusercontent.com/davekim917/bootstrap/$commit/uptime/uptime.mjs" -o uptime.mjs
   ```

2. Add the clock. On Render: a cron job on that repository, root directory `ops/uptime`, build command
   `sh build.sh`, command `node uptime.mjs settings.json`, schedule `*/10 * * * *`, failure notifications on.
   Render charges at least $1 a month for a cron job.
3. Run the drill, and check that the post reaches the room and wakes the right agent:
   `node uptime.mjs settings.json --drill`. On Render, start it as a one-off job of the cron job.

A GitHub Actions schedule is not enough by itself: GitHub can delay or drop scheduled runs.

## Limits

- While a product stays down, every run fails, so the room gets one post per run. There is no "it is back" post:
  the posts stop.
- It opens addresses, it doesn't run the page: a website whose files arrive but whose code fails to start counts as
  up.
- A clock that stops says nothing, and neither does one that is down together with the product. Look at the
  time of the last run now and then.
