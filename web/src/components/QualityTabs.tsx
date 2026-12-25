import {
  setDefaultQuality,
  useDefaultQuality,
  VIDEO_QUALITIES,
  type VideoQualityScope,
} from '../utils/videoQuality';

/** Default streaming quality of a network, or of the desktop app. */
export function QualityTabs({
  scope,
  label,
  testIdPrefix,
}: {
  scope: VideoQualityScope;
  label: string;
  testIdPrefix: string;
}) {
  const current = useDefaultQuality(scope);
  return (
    <div className="quality-tabs" role="group" aria-label={label}>
      {VIDEO_QUALITIES.map((quality) => (
        <button
          key={quality.id}
          type="button"
          className={`filter-tab ${quality.id === current ? 'active' : ''}`}
          aria-pressed={quality.id === current}
          data-testid={`${testIdPrefix}-${quality.id}`}
          onClick={() => setDefaultQuality(scope, quality.id)}
        >
          {quality.label}
        </button>
      ))}
    </div>
  );
}
