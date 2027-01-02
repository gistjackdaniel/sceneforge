import { useEffect, useState } from "react";
import { DEFAULT_LAB_BACKEND, LAB_BACKENDS, labBackendSchema, type H3Availability, type LabBackend } from "../domain/render/h3LabJob";
import { hasSelectedTake, selectedTake } from "../domain/shot";
import { fetchLabOptions } from "../infrastructure/connectors/video/createVideoConnector";
import { editAnchor } from "../domain/shot/editScope";
import { editReceiptLine } from "../domain/shot/editReceipt";
import { proxyReviewLine } from "../domain/shot/proxyReview";
import { useEditorStore } from "../state/editorStore";
import { labFile } from "./labFiles";
import { LAB_BACKEND_KEY } from "./labChoice";

const REVIEW_KEY = "sceneforge.labReview";

const storedBackend = (): LabBackend => {
  const parsed = labBackendSchema.safeParse(globalThis.localStorage?.getItem(LAB_BACKEND_KEY));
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
  // The independent review of that render against its proxy, when the lab ran one.
  const reviewed = latest?.status === "succeeded" && latest.review ? proxyReviewLine(latest.review) : undefined;
  // The lab's renderer. The scene is the source; H3 and the video APIs are swappable renderers of it.
  const [backend, setBackend] = useState<LabBackend>(storedBackend);
  const [options, setOptions] = useState<Pick<H3Availability, "backends" | "review"> | undefined>();
  // Review each clip against its proxy and regenerate it with the reviewer's corrections (after AuraWorld).
  const [review, setReview] = useState(() => globalThis.localStorage?.getItem(REVIEW_KEY) === "on");
  useEffect(() => {
    let live = true;
    void fetchLabOptions().then((found) => { if (live) setOptions(found); });
    return () => { live = false; };
  }, []);
  const choose = (next: LabBackend) => {
    setBackend(next);
    globalThis.localStorage?.setItem(LAB_BACKEND_KEY, next);
  };
  const toggleReview = (next: boolean) => {
    setReview(next);
    globalThis.localStorage?.setItem(REVIEW_KEY, next ? "on" : "off");
  };
  const reviewOption = options?.review;
  const generate = (anchorJobId?: string) => {
    if (shot) dispatch({ type: "request-shot-render", shotId: shot.id, outputAspect: ui.outputAspect, anchorJobId, backend, review });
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
            const found = options?.backends?.find((item) => item.id === id);
            return (
              <option key={id} value={id} title={found?.reason}>
                {LAB_BACKENDS[id].label}{found && !found.available ? " · unavailable" : ""}
              </option>
            );
          })}
        </select>
        <label
          className="top-bar-check"
          title={reviewOption && !reviewOption.available
            ? reviewOption.reason
            : `An independent vision model compares the clip with the world view's preview at fixed frames and checks. A clip that fails is made again with its correction, ${reviewOption?.attempts ?? 2} generations at most.`}
        >
          <input type="checkbox" checked={review} disabled={busy} onChange={(event) => toggleReview(event.target.checked)} />
          Review vs proxy{reviewOption && !reviewOption.available ? " · unavailable" : ""}
        </label>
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
          <a href={labFile(job.artifactUri)} target="_blank" rel="noreferrer">Open clip</a>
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
        {reviewed && (
          <span
            className="muted"
            data-testid="proxy-review"
            title={`${reviewed}\n\nAn independent vision model compared this clip with the world view's preview of the shot: camera, layout, performance, identity, photoreal look and continuity.`}
          >
            {reviewed}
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
        <span title={shot?.name}>{shot?.name}</span>
        <span title={take?.name}>
          {take ? `${take.name} · ${take.keys.length} keys` : "No camera take"}
        </span>
      </div>
    </header>
  );
};
