import { useEffect, useState } from "react";
import { DEFAULT_LAB_BACKEND, LAB_BACKENDS, labBackendSchema, type LabBackend, type LabBackendAvailability } from "../domain/render/h3LabJob";
import { hasSelectedTake, selectedTake } from "../domain/shot";
import { fetchLabBackends } from "../infrastructure/connectors/video/createVideoConnector";
import { editAnchor } from "../domain/shot/editScope";
import { editReceiptLine } from "../domain/shot/editReceipt";
import { useEditorStore } from "../state/editorStore";

const BACKEND_KEY = "sceneforge.labBackend";

const storedBackend = (): LabBackend => {
  const parsed = labBackendSchema.safeParse(globalThis.localStorage?.getItem(BACKEND_KEY));
  return parsed.success ? parsed.data : DEFAULT_LAB_BACKEND;
};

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
  // The lab's renderer. The scene is the source; H3 and the video APIs are swappable renderers of it.
  const [backend, setBackend] = useState<LabBackend>(storedBackend);
  const [backends, setBackends] = useState<LabBackendAvailability[] | undefined>();
  useEffect(() => {
    let live = true;
    void fetchLabBackends().then((found) => { if (live) setBackends(found); });
    return () => { live = false; };
  }, []);
  const choose = (next: LabBackend) => {
    setBackend(next);
    globalThis.localStorage?.setItem(BACKEND_KEY, next);
  };
  const generate = (anchorJobId?: string) => {
    if (shot) dispatch({ type: "request-shot-render", shotId: shot.id, outputAspect: ui.outputAspect, anchorJobId, backend });
  };
  const label = LAB_BACKENDS[backend].label;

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
              ? `Render the conditions of ${take?.name ?? "the selected take"} from the world view and make a clip with ${label}.`
              : "Record a take or press K in Motion, then Generate."
          }
        >
          {busy ? "Generating…" : "Generate video"}
        </button>
        <select
          aria-label="Renderer"
          value={backend}
          onChange={(event) => choose(event.target.value as LabBackend)}
          disabled={busy}
          title="The renderer of Generate video. Regenerate changes only keeps the anchor's pixels outside the edit with any of them."
        >
          {labBackendSchema.options.map((id) => {
            const found = backends?.find((item) => item.id === id);
            return (
              <option key={id} value={id} title={found?.reason}>
                {LAB_BACKENDS[id].label}{found && !found.available ? " · unavailable" : ""}
              </option>
            );
          })}
        </select>
        {anchor && (
          <button
            type="button"
            onClick={() => generate(anchor.jobId)}
            disabled={!ready || busy}
            title={`Regenerate only the subjects changed since the last lab clip, with ${label}. The rest of the frame keeps that clip's pixels, and the receipt says how many changed.${LAB_BACKENDS[backend].masks ? "" : " This renderer takes no mask, so it regenerates the whole shot and only the changed region is pasted."}`}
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
