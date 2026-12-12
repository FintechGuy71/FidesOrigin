# Monitoring

## prometheus.yml

- Scrapes the publisher pods directly through the Kubernetes pod SD
  (`prometheus.io/scrape` annotation on `k8s/deployment.yaml`).
- Loads the alert rules from `oracle-deferred-alerts.yml`.
- `alerting.alertmanagers` points at
  `alertmanager.monitoring.svc.cluster.local:9093`.

**Operator must provide the Alertmanager address.** Prometheus does not
expand environment variables in its configuration file, so the target above
has to be edited (or the whole file replaced) and the configuration reloaded.
Without an Alertmanager target the rules in `oracle-deferred-alerts.yml`
(`OracleDeferredQueueBacklog`, `OracleDeferredQueueCritical`) are evaluated
but never delivered to anybody.

## Metric name

`fidesorigin_oracle_deferred_count` is the name the publisher registers
(`data-publisher/src/monitor.ts`, gauge `oracleDeferredCount`). The alert
expressions already use it - no rename needed.

## Scrape ingress

The publisher only accepts metrics scraping from a namespace labelled
`name=monitoring` (see `k8s/networkpolicy.yaml`). Make sure the monitoring
namespace carries that label.
