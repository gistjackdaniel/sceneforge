import { hasSelectedTake, selectedTake } from "../domain/shot";
import { editAnchor } from "../domain/shot/editScope";
import { editReceiptLine } from "../domain/shot/editReceipt";
import { useEditorStore } from "../state/editorStore";

export const TopBar = () => {
  const {
    state: { project, ui },
    dispatch,
  } = useEditorStore();

  const shot = project.shots?.[ui.selectedClipId];
  const take = shot ? selectedTake(shot) : undefined;
  const ready = Boolean(shot && hasSelectedTake(shot));
  const job = ui.shotRenderJob;
  const busy = job?.status === "queued" || job?.status === "running";
  // The latest lab clip, when the shot changed since it: the anchor of "Regenerate changes only".
  const anchor = shot ? editAnchor(shot) : undefined;
  // The preservation receipt of the shot's latest render, when it regenerated only the changes.
  const latest = shot?.renders[shot.renders.length - 1];
  const receipt = latest?.status === "succeeded" && latest.edit ? editReceiptLine(latest.edit) : undefined;
  const generate = (anchorJobId?: string) => {
    if (shot) dispatch({ type: "request-shot-render", shotId: shot.id, outputAspect: ui.outputAspect, anchorJobId });
  };

  return (
    <header className="top-bar">
      <div className="top-bar-brand">
        <span className="brand-mark">◆</span>
        <strong>SceneForge</strong>
      </div>
      <div className="top-bar-prompt">
        <button
          type="button"
          className="btn-primary"
          onClick={() => generate()}
          disabled={!ready || busy}
          title={
            ready
              ? `Render the H3 conditions of ${take?.name ?? "the selected take"} from the world view and make a clip on the lab's H3.`
              : "Record a take or press K in Motion, then Generate."
          }
        >
          {busy ? "Generating…" : "Generate video"}
        </button>
        {anchor && (
          <button
            type="button"
            onClick={() => generate(anchor.jobId)}
            disabled={!ready || busy}
            title="Regenerate only the subjects changed since the last lab clip. The rest of the frame keeps that clip's pixels, and the receipt says how many changed."
          >
            Regenerate changes only
          </button>
        )}
        {job?.message && <span className="muted" role="status">{job.message}</span>}
        {job?.status === "succeeded" && job.artifactUri && (
          <a href={job.artifactUri} target="_blank" rel="noreferrer">Open clip</a>
        )}
        {receipt && (
          <span
            className="muted"
            data-testid="edit-receipt"
            title="Outside the regenerated region the clip keeps the anchor clip's pixels. The mp4 encoding loss alone leaves about 0.02%."
          >
            {receipt}
          </span>
        )}
      </div>
      <div className="top-bar-meta">
        <button type="button" onClick={() => dispatch({ type: "undo" })} disabled={ui.commandBus.undoStack.length === 0}>
          Undo
        </button>
        <button type="button" onClick={() => dispatch({ type: "redo" })} disabled={ui.commandBus.redoStack.length === 0}>
          Redo
        </button>
        <span>{shot?.name}</span>
        <span>
          {take ? `${take.name} · ${take.keys.length} keys` : "No camera take"}
        </span>
      </div>
    </header>
  );
};
