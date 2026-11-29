-- pg_cron logs every run in cron.job_run_details and never deletes one: three
-- jobs every five minutes through market hours is ~450 rows a day, 21k by
-- 2026-11-29. A week is plenty to debug a failed run.

delete from cron.job_run_details where end_time < now() - interval '7 days';

select cron.unschedule(jobname) from cron.job where jobname = 'cron-log-purge';

select cron.schedule(
  'cron-log-purge', '15 0 * * *',
  $$ delete from cron.job_run_details where end_time < now() - interval '7 days'; $$
);
