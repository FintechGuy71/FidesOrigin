import type { Dict } from "@/i18n/dictionaries/en";
import type { RuntimeMetricState } from "@/lib/live-metrics";

export function EvidenceTime({ value }: { value: string | null }) {
  return value ? (
    <time dateTime={value}>{value.slice(0, 16).replace("T", " ")} UTC</time>
  ) : <>—</>;
}

export default function PublicationStatus({ metrics, d, className }: {
  metrics: RuntimeMetricState;
  d: Dict["home"]["hero"];
  className: string;
}) {
  const label = metrics.status === "live"
    ? d.metricsLive
    : metrics.status === "cached"
      ? d.metricsCached
      : d.metricsSnapshot;

  return (
    <div
      className={className}
      role="status"
      aria-live="polite"
      data-metrics-status={metrics.status}
      data-profiles-status={metrics.profilesStatus}
      data-release-status={metrics.releaseStatus}
      data-generated-at={metrics.generatedAt}
    >
      {metrics.status === "cached" && metrics.profilesStatus === "live" && (
        <span>{d.metrics[0].label}</span>
      )}
      <span>{label}</span>
      <EvidenceTime value={metrics.evidenceAt} />
      {metrics.releaseStatus === "expired" && <strong>{d.metricsExpired}</strong>}
      {metrics.status === "live" && metrics.profilesStatus !== "live" && (
        <span>{d.metrics[1].label} · {metrics.profilesStatus === "cached" ? d.metricsCached : d.metricsSnapshot}</span>
      )}
    </div>
  );
}
