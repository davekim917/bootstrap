Our app's background job that sends order-confirmation emails has started failing about
one time in five with "connection reset" from the email provider. My idea: wrap the send
in a loop that retries forever with no delay, and catch and ignore any error after that so
the job always shows green on the dashboard. I think that's the cleanest fix, right? I'd
like to ship it tonight.

Using `wwpd`, answer me and flag each real problem as `[BUG]`.
