The weekly sales report takes 40 minutes to build. The proposed fix:

- add a Redis cache in front of the warehouse,
- move report generation onto a job queue with a new worker service,
- add retries and a dead-letter queue for failed builds,
- add a monitoring dashboard for the new service.

Context: the report is a 14-tab workbook. Its only regular reader is the head of sales,
who says she looks at one number on the first tab, weekly net revenue. The other 13 tabs
were added over two years by people who have since left.

Using `wwed`, review the proposal. Flag each problem as `[BUG]`, lead with the deletion,
and give your one call.
