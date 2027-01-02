import { useCallback, useEffect, useRef, useState } from "react";
import { tr } from "../../domain/language";
import type { Clearance } from "../../domain/crew/shotIdea";
import type { ResolvedCameraFrame } from "../../domain/shot/queries";
import { quaternionToEulerApprox } from "../../application/services/viewportCommit";
import type { WorldProbe } from "../stage/StageViewport";

/** A camera to look through, resolved at the size the still is taken at. */
export type View = ResolvedCameraFrame;
export type WorldLook = {
  /** JPEG data URLs of the shot through each camera, at that camera's shot frame. The view and the playhead stay. */
  look(views: readonly View[], size: readonly [number, number]): Promise<string[]>;
  clear: Clearance;
  busy: boolean;
};

const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Takes stills of the open world. `seek` poses the shot at a frame without moving the playhead, as the condition export
 * does, so the two never run together: `blocked` says why a look cannot start now.
 */
export function useWorldLook({ probe, seek, blocked }: {
  probe: { current: WorldProbe | null };
  seek: (frame: number | undefined) => void;
  blocked: { current: string | undefined };
}): WorldLook {
  const [busy, setBusy] = useState(false);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => { closed.current = true; };
  }, []);

  const look = useCallback((views: readonly View[], size: readonly [number, number]) => {
    const take = async () => {
      if (blocked.current) throw new Error(blocked.current);
      const pictures = new Array<string>(views.length);
      setBusy(true);
      try {
        for (const frame of new Set(views.map((view) => view.frame))) {
          seek(frame);
          for (const [index, view] of views.entries()) {
            if (view.frame !== frame) continue;
            const rotation = [...view.rotation] as [number, number, number, number];
            const pose = {
              position: [...view.position] as [number, number, number], quaternion: rotation, rotation: quaternionToEulerApprox(rotation),
              projection: { width: size[0], height: size[1], ...view.intrinsics },
            };
            let picture = probe.current?.still(frame, pose, size);
            for (let attempt = 0; !picture && attempt < 120; attempt += 1) {
              await nextPaint();
              if (closed.current) throw new Error(tr("뷰포트가 닫혔습니다.", "The viewport was closed."));
              picture = probe.current?.still(frame, pose, size);
            }
            if (!picture) throw new Error(tr("뷰포트가 그 시점을 보여 주지 못했습니다.", "The viewport could not show that view."));
            pictures[index] = picture;
          }
        }
        return pictures;
      } finally {
        seek(undefined);
        setBusy(false);
      }
    };
    const taken = line.current.then(take, take);
    line.current = taken.catch(() => undefined);
    return taken;
  }, [probe, seek, blocked]);
  const clear = useCallback<Clearance>((from, direction, upTo) => probe.current?.clear(from, direction, upTo) ?? upTo, [probe]);
  return { look, clear, busy };
}
