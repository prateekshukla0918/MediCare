export function MetricStrip({ values }: { values: readonly (readonly [string, number | string])[] }) {
  return (
    <dl className="metric-strip">
      {values.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}
