A teammate wants sign-off on this plan for the nightly partner export:

- Today the export takes four manual steps each morning: run a SQL query, paste the result
  into a spreadsheet, reformat three columns, and upload the file to a partner's SFTP.
- Step 2 and step 3 exist because "the partner wanted a spreadsheet layout" in a kickoff
  call two years ago. Nobody on the team knows who asked, and the partner's current
  contact has not mentioned the file in a year.
- The plan: build a bot that runs all four steps on a schedule, add automatic retries and
  a Slack alert on failure, then tune the SQL so the bot runs faster.

Using `wwed`, review the plan. Flag each problem as `[BUG]` and give your one call.
