/**
 * Pure decorative GPU-composited motion layers for stage backdrops (`starfield`,
 * `aurora`, `blueprint`). Driven by `<html data-backdrop>` and
 * `<html data-backdrop-motion>` in `index.css`; hidden automatically for `plain`.
 */
export function StageBackdropFx() {
  return (
    <div aria-hidden="true" className="stage-fx-host">
      <div className="stage-fx-a" />
      <div className="stage-fx-b" />
      <div className="stage-fx-c" />
      <div className="stage-fx-d" />
    </div>
  );
}
