import type { Project } from "../../domain/project/types";
import { connectNodes } from "../../domain/graph/connectNodes";
import { breakLink, makeLocal, overrideValue } from "../../domain/graph/referenceOps";
import { applyDirtyEventToNodes } from "../../domain/graph/dependencyService";
import { collectAllEdges } from "../../domain/graph/dirty";
import { computeNodeContentHash } from "../../domain/graph/cacheKey";
import { clipStartFrame, clipDurationFrames, withClipTiming } from "../../domain/timeline/timing";
import { createClipVariant, setActiveVariant } from "../../domain/timeline/variants";
import { linkWorldToClip } from "../services/worldLinking";
import { applyCameraRigToProject } from "../services/cameraCraft";
import type { CommandResult, DomainCommand, DomainEvent } from "./types";
import { smplxTrackSchema, upsertSmplxKeyframe, removeSmplxKeyframe, setJointAxisAngleAtFrame, type SmplxTrack } from "../../domain/performance/poseTrack";
import { posePreset, applyHandPreset } from "../../domain/performance/presets";
import { performancePlanNodeIdForClip, performancePlanFromNode } from "../../domain/performance";
import { createEmptyClipDraft, type ClipDraft } from "../../domain/generation/clipDraft";
import { cameraPathParamsFromNode, deleteCameraKeyframe, keyframeAtExactFrame, upsertCameraKeyframe } from "../../domain/graph/cameraPath";
import { lensNodeIdForClip, lensParamsFromNode } from "../../domain/graph/lens";
import { applyShotCommand } from "../../domain/shot";
import {
  changeContactEffector,
  HANDSHAKE_SHOT_ID,
  installInteractionScene,
  setInteractionOverrides,
  uninstallInteractionScene,
} from "../../domain/sceneAuthoring";
import { ActionGraphSchema } from "../../domain/speech2motion/actionGraph";
import { applyImportRiggedActor, applyRestoreSceneState } from "./importRiggedActor";
import { DEMO_SHOTS, isDemoShotId } from "../../domain/sceneAuthoring/demoShots";
import { PHASE1_WORLD_ID } from "../../domain/sceneAuthoring/phase1Demo";
import { PHASE1_CLASSROOM_WORLD, importedShotWorldSchema, registerShotWorld, resolveShotWorldRevision, shotWorldRevisionId } from "../../domain/worlds/importedShotWorld";
import { createPersistentIdFactory, ID_PREFIX, persistentIdSchema } from "../../domain/worlds/ids";
import type { WorldAsset } from "../../domain/worlds/types";
import type { SceneState } from "../../domain/worlds/sceneState";
import { mergeShotSubjects } from "../../domain/project/sceneLink";
import { migrateWorldToSceneState } from "../../domain/worlds/migrateInstances";

const event = (type: DomainEvent["type"], payload: Record<string, unknown>, timestamp: string): DomainEvent => ({
  type,
  timestamp,
  payload,
});

const fallbackSmplxTrack = (parameters: Record<string, unknown>): SmplxTrack => {
  const actorElementId = typeof parameters.actorElementId === "string" && parameters.actorElementId.length > 0
    ? parameters.actorElementId
    : "actor";
  return { actorElementId, interpolation: "slerp", keyframes: [] };
};

export interface ApplyCommandContext {
  timestamp: string;
}

/** The clip id locates the shot. Drafts are stored under Shot.id. */
const shotForClip = (project: Project, clipId: string) => project.shots?.[clipId];

const withDraft = (project: Project, shotId: string, draft: ClipDraft): Project => ({
  ...project,
  clipDrafts: { ...(project.clipDrafts ?? {}), [shotId]: draft },
});

/**
 * Apply a domain command to a project. Returns inverse for undo.
 * Does not touch React or the editor store.
 */
export const applyCommand = (
  project: Project,
  command: DomainCommand,
  ctx: ApplyCommandContext,
): { project: Project; result: CommandResult } => {
  const timestamp = ctx.timestamp;
  const fail = (reason: string): { project: Project; result: CommandResult } => ({
    project,
    result: { ok: false, command, events: [], reason },
  });

  switch (command.type) {
    case "ADD_POSE_KEYFRAME": {
      const node = project.nodes[command.nodeId];
      if (!node || node.kind !== "ActorPoseNode") {
        return fail("ActorPoseNode not found.");
      }
      const parsed = smplxTrackSchema.safeParse(node.parameters);
      const track = parsed.success
        ? parsed.data
        : fallbackSmplxTrack(node.parameters);
      const previous = track.keyframes;
      const nextTrack = upsertSmplxKeyframe(track, { frame: command.frame, pose: command.pose });
      const patched = {
        ...node,
        parameters: { ...node.parameters, keyframes: nextTrack.keyframes },
        params: { ...node.params, keyframes: nextTrack.keyframes },
        updatedAt: timestamp,
      };
      patched.contentHash = computeNodeContentHash(patched);
      const withNode: Project = { ...project, nodes: { ...project.nodes, [node.id]: patched } };
      // Ensure a motion_capture PerformanceSource exists for this actor in the same clip.
      const clipId = project.dependencyMap.clipsByNodeId[node.id]?.[0];
      let withPlan: Project = withNode;
      if (clipId) {
        const planId = performancePlanNodeIdForClip(clipId);
        const plan = withNode.nodes[planId];
        if (plan && plan.kind === "PerformancePlanNode") {
          const planParams = performancePlanFromNode(plan.parameters);
          const label = `Authored pose · ${track.actorElementId}`;
          const exists = planParams.sources.some((s) => s.type === "motion_capture" && (s.assetId === track.actorElementId || s.label === label));
          if (!exists) {
            const nextSources = [
              ...planParams.sources,
              { id: `authored-${track.actorElementId}`, type: "motion_capture", label, assetId: track.actorElementId, enabled: true },
            ];
            const updatedPlan = {
              ...plan,
              parameters: { ...plan.parameters, sources: nextSources },
              params: { ...plan.params, sources: nextSources },
              updatedAt: timestamp,
            };
            updatedPlan.contentHash = computeNodeContentHash(updatedPlan);
            withPlan = { ...withNode, nodes: { ...withNode.nodes, [plan.id]: updatedPlan } };
          }
        }
      }
      const { nodes, result: dirty } = applyDirtyEventToNodes(
        { nodes: withPlan.nodes, references: withPlan.references, clipGraphs: withPlan.clipGraphs, dependencyMap: withPlan.dependencyMap },
        { sourceNodeId: node.id, reason: "params_changed", timestamp },
      );
      return {
        project: { ...withPlan, nodes },
        result: {
          ok: true,
          command,
          inverse: {
            type: "UPDATE_NODE_PARAMS",
            nodeId: node.id,
            patch: { keyframes: previous },
            previous: { keyframes: nextTrack.keyframes },
          },
          events: [
            event("NodeParamsChanged", { nodeId: node.id, keyframe: command.frame }, timestamp),
            event("NodeMarkedDirty", { dirtyNodeIds: dirty.dirtyNodeIds, affectedClipIds: dirty.affectedClipIds }, timestamp),
          ],
        },
      };
    }
    case "REMOVE_POSE_KEYFRAME": {
      const node = project.nodes[command.nodeId];
      if (!node || node.kind !== "ActorPoseNode") {
        return fail("ActorPoseNode not found.");
      }
      const parsed = smplxTrackSchema.safeParse(node.parameters);
      const track = parsed.success
        ? parsed.data
        : fallbackSmplxTrack(node.parameters);
      const previous = track.keyframes;
      const nextTrack = removeSmplxKeyframe(track, command.frame);
      const patched = {
        ...node,
        parameters: { ...node.parameters, keyframes: nextTrack.keyframes },
        params: { ...node.params, keyframes: nextTrack.keyframes },
        updatedAt: timestamp,
      };
      patched.contentHash = computeNodeContentHash(patched);
      const withNode: Project = { ...project, nodes: { ...project.nodes, [node.id]: patched } };
      const { nodes, result: dirty } = applyDirtyEventToNodes(
        { nodes: withNode.nodes, references: withNode.references, clipGraphs: withNode.clipGraphs, dependencyMap: withNode.dependencyMap },
        { sourceNodeId: node.id, reason: "params_changed", timestamp },
      );
      return {
        project: { ...withNode, nodes },
        result: {
          ok: true,
          command,
          inverse: {
            type: "UPDATE_NODE_PARAMS",
            nodeId: node.id,
            patch: { keyframes: previous },
            previous: { keyframes: nextTrack.keyframes },
          },
          events: [
            event("NodeParamsChanged", { nodeId: node.id, removeKeyframe: command.frame }, timestamp),
            event("NodeMarkedDirty", { dirtyNodeIds: dirty.dirtyNodeIds, affectedClipIds: dirty.affectedClipIds }, timestamp),
          ],
        },
      };
    }
    case "MOVE_POSE_KEYFRAME": {
      const node = project.nodes[command.nodeId];
      if (!node || node.kind !== "ActorPoseNode") {
        return fail("ActorPoseNode not found.");
      }
      const parsed = smplxTrackSchema.safeParse(node.parameters);
      const track = parsed.success
        ? parsed.data
        : fallbackSmplxTrack(node.parameters);
      const previous = track.keyframes;
      const moved = track.keyframes.find((k) => k.frame === command.from);
      const without = removeSmplxKeyframe(track, command.from);
      const nextTrack = moved ? { ...without, keyframes: [...without.keyframes, { ...moved, frame: command.to }].sort((a, b) => a.frame - b.frame) } : without;
      const patched = {
        ...node,
        parameters: { ...node.parameters, keyframes: nextTrack.keyframes },
        params: { ...node.params, keyframes: nextTrack.keyframes },
        updatedAt: timestamp,
      };
      patched.contentHash = computeNodeContentHash(patched);
      const withNode: Project = { ...project, nodes: { ...project.nodes, [node.id]: patched } };
      const { nodes, result: dirty } = applyDirtyEventToNodes(
        { nodes: withNode.nodes, references: withNode.references, clipGraphs: withNode.clipGraphs, dependencyMap: withNode.dependencyMap },
        { sourceNodeId: node.id, reason: "params_changed", timestamp },
      );
      return {
        project: { ...withNode, nodes },
        result: {
          ok: true,
          command,
          inverse: {
            type: "UPDATE_NODE_PARAMS",
            nodeId: node.id,
            patch: { keyframes: previous },
            previous: { keyframes: nextTrack.keyframes },
          },
          events: [
            event("NodeParamsChanged", { nodeId: node.id, moveKeyframe: { from: command.from, to: command.to } }, timestamp),
            event("NodeMarkedDirty", { dirtyNodeIds: dirty.dirtyNodeIds, affectedClipIds: dirty.affectedClipIds }, timestamp),
          ],
        },
      };
    }
    case "APPLY_POSE_PRESET": {
      const node = project.nodes[command.nodeId];
      if (!node || node.kind !== "ActorPoseNode") {
        return fail("ActorPoseNode not found.");
      }
      const parsed = smplxTrackSchema.safeParse(node.parameters);
      const track = parsed.success
        ? parsed.data
        : fallbackSmplxTrack(node.parameters);
      const previous = track.keyframes;
      let base = posePreset(command.presetId);
      if (command.hand) {
        base = applyHandPreset(base, command.hand.side, command.hand.preset);
      }
      const nextTrack = upsertSmplxKeyframe(track, { frame: command.frame, pose: base });
      const patched = {
        ...node,
        parameters: { ...node.parameters, keyframes: nextTrack.keyframes },
        params: { ...node.params, keyframes: nextTrack.keyframes },
        updatedAt: timestamp,
      };
      patched.contentHash = computeNodeContentHash(patched);
      const withNode: Project = { ...project, nodes: { ...project.nodes, [node.id]: patched } };
      const { nodes, result: dirty } = applyDirtyEventToNodes(
        { nodes: withNode.nodes, references: withNode.references, clipGraphs: withNode.clipGraphs, dependencyMap: withNode.dependencyMap },
        { sourceNodeId: node.id, reason: "params_changed", timestamp },
      );
      return {
        project: { ...withNode, nodes },
        result: {
          ok: true,
          command,
          inverse: {
            type: "UPDATE_NODE_PARAMS",
            nodeId: node.id,
            patch: { keyframes: previous },
            previous: { keyframes: nextTrack.keyframes },
          },
          events: [
            event("NodeParamsChanged", { nodeId: node.id, preset: command.presetId, frame: command.frame }, timestamp),
            event("NodeMarkedDirty", { dirtyNodeIds: dirty.dirtyNodeIds, affectedClipIds: dirty.affectedClipIds }, timestamp),
          ],
        },
      };
    }
    case "SET_JOINT_ROTATION": {
      const node = project.nodes[command.nodeId];
      if (!node || node.kind !== "ActorPoseNode") {
        return fail("ActorPoseNode not found.");
      }
      const parsed = smplxTrackSchema.safeParse(node.parameters);
      const track = parsed.success
        ? parsed.data
        : fallbackSmplxTrack(node.parameters);
      const before = track.keyframes;
      const { track: nextTrack } = setJointAxisAngleAtFrame(track, command.frame, command.target, command.axisAngle);
      const patched = {
        ...node,
        parameters: { ...node.parameters, keyframes: nextTrack.keyframes },
        params: { ...node.params, keyframes: nextTrack.keyframes },
        updatedAt: timestamp,
      };
      patched.contentHash = computeNodeContentHash(patched);
      const withNode: Project = { ...project, nodes: { ...project.nodes, [node.id]: patched } };
      const { nodes, result: dirty } = applyDirtyEventToNodes(
        { nodes: withNode.nodes, references: withNode.references, clipGraphs: withNode.clipGraphs, dependencyMap: withNode.dependencyMap },
        { sourceNodeId: node.id, reason: "params_changed", timestamp },
      );
      return {
        project: { ...withNode, nodes },
        result: {
          ok: true,
          command,
          inverse: {
            type: "UPDATE_NODE_PARAMS",
            nodeId: node.id,
            patch: { keyframes: before },
            previous: { keyframes: nextTrack.keyframes },
          },
          events: [
            event("NodeParamsChanged", { nodeId: node.id, joint: command.target, frame: command.frame }, timestamp),
            event("NodeMarkedDirty", { dirtyNodeIds: dirty.dirtyNodeIds, affectedClipIds: dirty.affectedClipIds }, timestamp),
          ],
        },
      };
    }
    case "CREATE_NODE": {
      if (project.nodes[command.node.id]) {
        return fail("Node already exists.");
      }
      const node = {
        ...command.node,
        params: command.node.parameters,
        updatedAt: timestamp,
      };
      node.contentHash = computeNodeContentHash(node);
      let nextProject: Project = {
        ...project,
        nodes: { ...project.nodes, [node.id]: node },
      };
      if (command.clipGraphId) {
        const graph = nextProject.clipGraphs[command.clipGraphId];
        if (!graph) {
          return fail("Clip graph not found.");
        }
        nextProject = {
          ...nextProject,
          clipGraphs: {
            ...nextProject.clipGraphs,
            [graph.id]: {
              ...graph,
              nodeIds: graph.nodeIds.includes(node.id) ? graph.nodeIds : [...graph.nodeIds, node.id],
            },
          },
        };
      }
      return {
        project: nextProject,
        result: {
          ok: true,
          command,
          inverse: { type: "DELETE_NODE", nodeId: node.id },
          events: [event("NodeCreated", { nodeId: node.id }, timestamp)],
        },
      };
    }
    case "ADD_CAMERA_KEYFRAME":
    case "UPDATE_CAMERA_KEYFRAME":
    case "REMOVE_CAMERA_KEYFRAME": {
      const clip = project.clips[command.clipId];
      if (!clip) {
        return fail("Clip not found.");
      }
      const pathNodeId = clip.cameraPathNodeId ?? clip.cameraTrajectoryNodeId ?? `node-${clip.id}-trajectory`;
      const node = project.nodes[pathNodeId];
      if (!node) {
        return fail("CameraPathNode not found.");
      }
      const previousParams = cameraPathParamsFromNode(node.parameters);
      const lens = lensParamsFromNode(project.nodes[lensNodeIdForClip(clip.id)]?.parameters ?? {});
      const frame = Math.max(0, Math.floor(command.t));
      let nextParams = previousParams;
      let inverse: DomainCommand | undefined = undefined;
      if (command.type === "REMOVE_CAMERA_KEYFRAME") {
        const existing = keyframeAtExactFrame(previousParams, frame);
        if (!existing) {
          // No-op removal is still ok; nothing changes.
          return {
            project,
            result: { ok: true, command, events: [] },
          };
        }
        nextParams = deleteCameraKeyframe(previousParams, frame);
        inverse = {
          type: "ADD_CAMERA_KEYFRAME",
          clipId: clip.id,
          t: frame,
          position: existing.position,
          quaternion: existing.rotation,
          focalLengthMm: existing.focalLengthMm,
          focusDistanceM: existing.focusDistanceM,
          aperture: existing.aperture,
        };
      } else {
        const keyframe = {
          frame,
          position: command.position,
          rotation: command.quaternion,
          focalLengthMm: command.focalLengthMm ?? lens.focalLengthMm ?? 35,
          focusDistanceM: command.focusDistanceM ?? lens.focusDistanceM,
          aperture: command.aperture ?? lens.aperture,
        };
        const existing = keyframeAtExactFrame(previousParams, frame);
        nextParams = upsertCameraKeyframe(previousParams, keyframe);
        if (command.type === "ADD_CAMERA_KEYFRAME" && existing) {
          // Treat add on colliding frame as update for invertibility.
          inverse = {
            type: "UPDATE_CAMERA_KEYFRAME",
            clipId: clip.id,
            t: frame,
            position: existing.position,
            quaternion: existing.rotation,
            focalLengthMm: existing.focalLengthMm,
            focusDistanceM: existing.focusDistanceM,
            aperture: existing.aperture,
            previous: {
              position: command.position,
              quaternion: command.quaternion,
              focalLengthMm: keyframe.focalLengthMm,
              focusDistanceM: keyframe.focusDistanceM,
              aperture: keyframe.aperture,
            },
          };
        } else if (command.type === "ADD_CAMERA_KEYFRAME") {
          inverse = { type: "REMOVE_CAMERA_KEYFRAME", clipId: clip.id, t: frame };
        } else {
          // UPDATE
          inverse = {
            type: "UPDATE_CAMERA_KEYFRAME",
            clipId: clip.id,
            t: frame,
            position: existing?.position ?? command.position,
            quaternion: existing?.rotation ?? command.quaternion,
            focalLengthMm: existing?.focalLengthMm,
            focusDistanceM: existing?.focusDistanceM,
            aperture: existing?.aperture,
            previous: {
              position: command.position,
              quaternion: command.quaternion,
              focalLengthMm: keyframe.focalLengthMm,
              focusDistanceM: keyframe.focusDistanceM,
              aperture: keyframe.aperture,
            },
          };
        }
      }
      const parameters = { ...node.parameters, ...nextParams };
      const patched = { ...node, parameters, params: parameters, updatedAt: timestamp };
      patched.contentHash = computeNodeContentHash(patched);
      const withNode: Project = { ...project, nodes: { ...project.nodes, [node.id]: patched } };
      const { nodes, result: dirty } = applyDirtyEventToNodes(
        {
          nodes: withNode.nodes,
          references: withNode.references,
          clipGraphs: withNode.clipGraphs,
          dependencyMap: withNode.dependencyMap,
        },
        { sourceNodeId: node.id, reason: "params_changed", timestamp },
      );
      return {
        project: { ...withNode, nodes },
        result: {
          ok: true,
          command,
          inverse,
          events: [
            event("NodeParamsChanged", { nodeId: node.id, keyframeFrame: frame }, timestamp),
            event("NodeMarkedDirty", { dirtyNodeIds: dirty.dirtyNodeIds, affectedClipIds: dirty.affectedClipIds }, timestamp),
          ],
        },
      };
    }
    case "DELETE_NODE": {
      const node = project.nodes[command.nodeId];
      if (!node) {
        return fail("Node not found.");
      }
      const clipGraphId = Object.values(project.clipGraphs).find((graph) =>
        graph.nodeIds.includes(node.id),
      )?.id;
      const nodes = { ...project.nodes };
      delete nodes[node.id];
      const clipGraphs = Object.fromEntries(
        Object.entries(project.clipGraphs).map(([id, graph]) => [
          id,
          {
            ...graph,
            nodeIds: graph.nodeIds.filter((nodeId) => nodeId !== node.id),
            edges: graph.edges.filter(
              (edge) => edge.sourceNodeId !== node.id && edge.targetNodeId !== node.id,
            ),
          },
        ]),
      );
      return {
        project: { ...project, nodes, clipGraphs },
        result: {
          ok: true,
          command,
          inverse: { type: "CREATE_NODE", node, clipGraphId },
          events: [event("NodeDeleted", { nodeId: node.id }, timestamp)],
        },
      };
    }
    case "LINK_CLIP_WORLD": {
      const clip = project.clips[command.clipId];
      if (!clip) {
        return fail("현재 선택된 클립이 없습니다.");
      }
      const previousWorldId = clip.linkedWorldId ?? null;
      if (command.worldId === null) {
        const refs = Object.values(project.clipGraphs[clip.clipGraphId]?.nodeIds ?? [])
          .map((id) => project.nodes[id])
          .filter((node) => node?.kind === "WorldReferenceNode");
        const nodes = { ...project.nodes };
        refs.forEach((node) => {
          if (!node) {
            return;
          }
          delete nodes[node.id];
        });
        const graph = project.clipGraphs[clip.clipGraphId];
        const refIds = new Set(refs.map((node) => node?.id));
        const nextProject: Project = {
          ...project,
          clips: {
            ...project.clips,
            [clip.id]: { ...clip, linkedWorldId: undefined, worldMode: undefined },
          },
          nodes,
          clipGraphs: graph
            ? {
                ...project.clipGraphs,
                [graph.id]: {
                  ...graph,
                  nodeIds: graph.nodeIds.filter((id) => !refIds.has(id)),
                  edges: graph.edges.filter(
                    (edge) => !refIds.has(edge.sourceNodeId) && !refIds.has(edge.targetNodeId),
                  ),
                },
              }
            : project.clipGraphs,
        };
        return {
          project: nextProject,
          result: {
            ok: true,
            command,
            inverse: previousWorldId
              ? { type: "LINK_CLIP_WORLD", clipId: command.clipId, worldId: previousWorldId }
              : undefined,
            events: [event("NodeParamsChanged", { clipId: clip.id, worldId: null }, timestamp)],
          },
        };
      }
      const linked = linkWorldToClip(project, {
        clipId: command.clipId,
        worldId: command.worldId,
        timestamp,
      });
      if (linked.reason) {
        return fail(linked.reason);
      }
      if (linked.alreadyLinked) {
        return {
          project,
          result: { ok: true, command, events: [] },
        };
      }
      return {
        project: linked.project,
        result: {
          ok: true,
          command,
          inverse: { type: "LINK_CLIP_WORLD", clipId: command.clipId, worldId: previousWorldId },
          events: [
            event("NodeParamsChanged", { nodeId: linked.nodeId, worldId: command.worldId }, timestamp),
            event("NodeMarkedDirty", { nodeId: linked.nodeId }, timestamp),
          ],
        },
      };
    }
    case "UPDATE_NODE_PARAMS": {
      const node = project.nodes[command.nodeId];
      if (!node) {
        return fail("Node not found.");
      }
      const previous = { ...node.parameters };
      const parameters = command.previous
        ? { ...command.patch }
        : { ...node.parameters, ...command.patch };
      const patched = {
        ...node,
        parameters,
        params: parameters,
        updatedAt: timestamp,
      };
      patched.contentHash = computeNodeContentHash(patched);
      const withNode: Project = {
        ...project,
        nodes: { ...project.nodes, [node.id]: patched },
      };
      const { nodes, result: dirty } = applyDirtyEventToNodes(
        {
          nodes: withNode.nodes,
          references: withNode.references,
          clipGraphs: withNode.clipGraphs,
          dependencyMap: withNode.dependencyMap,
        },
        { sourceNodeId: node.id, reason: "params_changed", timestamp },
      );
      return {
        project: { ...withNode, nodes },
        result: {
          ok: true,
          command,
          inverse: { type: "UPDATE_NODE_PARAMS", nodeId: node.id, patch: previous, previous: parameters },
          events: [
            event("NodeParamsChanged", { nodeId: node.id, patch: command.patch }, timestamp),
            event("NodeMarkedDirty", { dirtyNodeIds: dirty.dirtyNodeIds, affectedClipIds: dirty.affectedClipIds }, timestamp),
          ],
        },
      };
    }
    case "UPDATE_NODE_UI": {
      const node = project.nodes[command.nodeId];
      if (!node) {
        return fail("Node not found.");
      }
      return {
        project: {
          ...project,
          nodes: {
            ...project.nodes,
            [node.id]: { ...node, ui: { ...node.ui, ...command.ui } },
          },
        },
        result: {
          ok: true,
          command,
          inverse: { type: "UPDATE_NODE_UI", nodeId: node.id, ui: node.ui ?? {}, previous: command.ui },
          events: [event("NodeUiChanged", { nodeId: node.id }, timestamp)],
        },
      };
    }
    case "RENAME_NODE": {
      const node = project.nodes[command.nodeId];
      if (!node) {
        return fail("Node not found.");
      }
      return {
        project: {
          ...project,
          nodes: { ...project.nodes, [node.id]: { ...node, name: command.name, updatedAt: timestamp } },
        },
        result: {
          ok: true,
          command,
          inverse: { type: "RENAME_NODE", nodeId: node.id, name: node.name, previous: command.name },
          events: [event("NodeUiChanged", { nodeId: node.id, name: command.name }, timestamp)],
        },
      };
    }
    case "CONNECT_NODES": {
      const graph = project.clipGraphs[command.clipGraphId];
      if (!graph) {
        return fail("Clip graph not found.");
      }
      const connected = connectNodes(graph.edges, command.edge);
      if (!connected.ok || !connected.edges) {
        return fail(connected.reason ?? "Connect failed.");
      }
      return {
        project: {
          ...project,
          clipGraphs: {
            ...project.clipGraphs,
            [graph.id]: { ...graph, edges: connected.edges },
          },
        },
        result: {
          ok: true,
          command,
          inverse: { type: "DISCONNECT_NODES", clipGraphId: graph.id, edgeId: command.edge.id, edge: command.edge },
          events: [event("NodeReferenceChanged", { edgeId: command.edge.id }, timestamp)],
        },
      };
    }
    case "DISCONNECT_NODES": {
      const graph = project.clipGraphs[command.clipGraphId];
      if (!graph) {
        return fail("Clip graph not found.");
      }
      const edge = graph.edges.find((item) => item.id === command.edgeId);
      return {
        project: {
          ...project,
          clipGraphs: {
            ...project.clipGraphs,
            [graph.id]: { ...graph, edges: graph.edges.filter((item) => item.id !== command.edgeId) },
          },
        },
        result: {
          ok: true,
          command,
          inverse: edge
            ? { type: "CONNECT_NODES", clipGraphId: graph.id, edge }
            : undefined,
          events: [event("NodeReferenceChanged", { edgeId: command.edgeId }, timestamp)],
        },
      };
    }
    case "BREAK_LINK": {
      const mutated = breakLink(project.nodes, project.references, command.referenceId, timestamp);
      return {
        project: { ...project, nodes: mutated.nodes, references: mutated.references },
        result: {
          ok: true,
          command,
          events: [event("NodeReferenceChanged", { referenceId: command.referenceId, action: "break" }, timestamp)],
        },
      };
    }
    case "MAKE_LOCAL": {
      const mutated = makeLocal(project.nodes, project.references, command.nodeId, timestamp);
      return {
        project: { ...project, nodes: mutated.nodes, references: mutated.references },
        result: {
          ok: true,
          command,
          events: [event("NodeReferenceChanged", { nodeId: command.nodeId, action: "make_local" }, timestamp)],
        },
      };
    }
    case "OVERRIDE_VALUE": {
      const mutated = overrideValue(
        project.nodes,
        project.references,
        command.referenceId,
        command.patch,
        timestamp,
      );
      const { nodes, result: dirty } = applyDirtyEventToNodes(
        {
          nodes: mutated.nodes,
          references: mutated.references,
          clipGraphs: project.clipGraphs,
          dependencyMap: project.dependencyMap,
        },
        { sourceNodeId: project.references[command.referenceId]?.sourceNodeId ?? "", reason: "params_changed", timestamp },
      );
      return {
        project: { ...project, nodes, references: mutated.references },
        result: {
          ok: true,
          command,
          events: [
            event("NodeReferenceChanged", { referenceId: command.referenceId, action: "override" }, timestamp),
            event("NodeMarkedDirty", { dirtyNodeIds: dirty.dirtyNodeIds }, timestamp),
          ],
        },
      };
    }
    case "UPDATE_CLIP_TIMING": {
      const clip = project.clips[command.clipId];
      if (!clip) {
        return fail("Clip not found.");
      }
      const previous = {
        startFrame: clipStartFrame(clip),
        durationFrames: clipDurationFrames(clip),
      };
      return {
        project: {
          ...project,
          clips: {
            ...project.clips,
            [clip.id]: withClipTiming(clip, command.startFrame, command.durationFrames),
          },
        },
        result: {
          ok: true,
          command,
          inverse: {
            type: "UPDATE_CLIP_TIMING",
            clipId: clip.id,
            startFrame: previous.startFrame,
            durationFrames: previous.durationFrames,
            previous: { startFrame: command.startFrame, durationFrames: command.durationFrames },
          },
          events: [event("ClipTimingChanged", { clipId: clip.id }, timestamp)],
        },
      };
    }
    case "CREATE_VARIANT": {
      const clip = project.clips[command.clipId];
      if (!clip) {
        return fail("Clip not found.");
      }
      return {
        project: {
          ...project,
          clips: {
            ...project.clips,
            [clip.id]: createClipVariant(clip, command.variantId, command.name),
          },
        },
        result: {
          ok: true,
          command,
          inverse: { type: "SET_ACTIVE_VARIANT", clipId: clip.id, variantId: clip.activeVariantId ?? "main" },
          events: [event("VariantChanged", { clipId: clip.id, variantId: command.variantId }, timestamp)],
        },
      };
    }
    case "SET_ACTIVE_VARIANT": {
      const clip = project.clips[command.clipId];
      if (!clip) {
        return fail("Clip not found.");
      }
      return {
        project: {
          ...project,
          clips: {
            ...project.clips,
            [clip.id]: setActiveVariant(clip, command.variantId),
          },
        },
        result: {
          ok: true,
          command,
          inverse: {
            type: "SET_ACTIVE_VARIANT",
            clipId: clip.id,
            variantId: clip.activeVariantId ?? "main",
            previous: command.variantId,
          },
          events: [event("VariantChanged", { clipId: clip.id, variantId: command.variantId }, timestamp)],
        },
      };
    }
    case "INVALIDATE_CACHE": {
      const { nodes, result: dirty } = applyDirtyEventToNodes(
        {
          nodes: project.nodes,
          references: project.references,
          clipGraphs: project.clipGraphs,
          dependencyMap: project.dependencyMap,
        },
        { sourceNodeId: command.nodeId, reason: "manual_invalidate", timestamp },
      );
      return {
        project: { ...project, nodes },
        result: {
          ok: true,
          command,
          events: [event("CacheInvalidated", { nodeId: command.nodeId, affectedClipIds: dirty.affectedClipIds }, timestamp)],
        },
      };
    }
    case "APPLY_CAMERA_RIG": {
      if (command.restore) {
        const { rigNodeId, pathNodeId, rigParameters, pathParameters, createdRig } = command.restore;
        let nodes = { ...project.nodes };
        if (createdRig) {
          delete nodes[rigNodeId];
        } else if (rigParameters && nodes[rigNodeId]) {
          nodes[rigNodeId] = {
            ...nodes[rigNodeId],
            parameters: rigParameters,
            params: rigParameters,
            updatedAt: timestamp,
          };
          nodes[rigNodeId].contentHash = computeNodeContentHash(nodes[rigNodeId]);
        }
        if (pathParameters && nodes[pathNodeId]) {
          nodes[pathNodeId] = {
            ...nodes[pathNodeId],
            parameters: pathParameters,
            params: pathParameters,
            updatedAt: timestamp,
          };
          nodes[pathNodeId].contentHash = computeNodeContentHash(nodes[pathNodeId]);
        }
        const clipGraphs = createdRig
          ? Object.fromEntries(
              Object.entries(project.clipGraphs).map(([id, graph]) => [
                id,
                { ...graph, nodeIds: graph.nodeIds.filter((nodeId) => nodeId !== rigNodeId) },
              ]),
            )
          : project.clipGraphs;
        return {
          project: { ...project, nodes, clipGraphs },
          result: {
            ok: true,
            command,
            events: [event("NodeParamsChanged", { nodeId: pathNodeId, preset: command.preset }, timestamp)],
          },
        };
      }
      const clip = project.clips[command.clipId];
      const pathNodeId = clip ? (clip.cameraPathNodeId ?? clip.cameraTrajectoryNodeId ?? `node-${clip.id}-trajectory`) : "";
      const rigNodeId = clip ? `node-${clip.id}-camera` : "";
      const previousPath = pathNodeId ? project.nodes[pathNodeId]?.parameters : undefined;
      const previousRig = rigNodeId ? project.nodes[rigNodeId]?.parameters : undefined;
      const createdRig = Boolean(clip) && !project.nodes[rigNodeId];
      const applied = applyCameraRigToProject(project, {
        clipId: command.clipId,
        preset: command.preset,
        durationFrames: command.durationFrames,
        startPosition: command.startPosition,
        startRotation: command.startRotation,
        focalLengthMm: command.focalLengthMm,
        timestamp,
      });
      if ("reason" in applied) {
        return fail(applied.reason);
      }
      return {
        project: applied.project,
        result: {
          ok: true,
          command,
          inverse: {
            type: "APPLY_CAMERA_RIG",
            clipId: command.clipId,
            preset: command.preset,
            durationFrames: command.durationFrames,
            startPosition: command.startPosition,
            startRotation: command.startRotation,
            restore: {
              rigParameters: previousRig ?? null,
              pathParameters: previousPath,
              createdRig,
              rigNodeId: applied.rigNodeId,
              pathNodeId: applied.pathNodeId,
            },
          },
          events: [
            event("NodeParamsChanged", { nodeId: applied.rigNodeId, preset: command.preset }, timestamp),
            event("NodeMarkedDirty", { nodeId: applied.pathNodeId }, timestamp),
          ],
        },
      };
    }
    // Generation ClipDraft commands
    case "CREATE_CLIP_DRAFT": {
      const clip = project.clips[command.clipId];
      if (!clip) return fail("Clip not found.");
      const shot = shotForClip(project, clip.id);
      if (!shot) return fail("Shot not found.");
      const existing = project.clipDrafts?.[shot.id];
      if (existing) {
        return {
          project,
          result: { ok: true, command, events: [] },
        };
      }
      const draft = createEmptyClipDraft(shot, {
        clipId: clip.id,
        modelId: command.modelId,
        prompt: command.restore?.prompt,
        references: command.restore?.references,
      });
      return {
        project: withDraft(project, shot.id, draft),
        result: {
          ok: true,
          command,
          inverse: { type: "DISCARD_CLIP_DRAFT", clipId: clip.id },
          events: [{ type: "NodeUiChanged", timestamp, payload: { clipId: clip.id, draftCreated: true } }],
        },
      };
    }
    case "UPDATE_CLIP_DRAFT": {
      const shot = shotForClip(project, command.clipId);
      if (!shot) return fail("Shot not found.");
      const draft = project.clipDrafts?.[shot.id];
      if (!draft) return fail("Draft not found.");
      const previous = { ...draft };
      const next = {
        ...draft,
        ...command.patch,
        id: shot.id,
        updatedAt: timestamp,
        // Do not allow accidental mutation of completed lock via patch:
        completed: draft.completed,
      };
      return {
        project: withDraft(project, shot.id, next),
        result: {
          ok: true,
          command,
          inverse: { type: "UPDATE_CLIP_DRAFT", clipId: command.clipId, patch: previous },
          events: [{ type: "NodeUiChanged", timestamp, payload: { clipId: command.clipId, draftUpdated: true } }],
        },
      };
    }
    case "DISCARD_CLIP_DRAFT": {
      const shot = shotForClip(project, command.clipId);
      if (!shot || !project.clipDrafts?.[shot.id]) {
        return { project, result: { ok: true, command, events: [] } };
      }
      const drafts = { ...(project.clipDrafts ?? {}) };
      const previous = drafts[shot.id];
      delete drafts[shot.id];
      return {
        project: { ...project, clipDrafts: drafts },
        result: {
          ok: true,
          command,
          inverse: previous
            ? {
                type: "CREATE_CLIP_DRAFT",
                clipId: command.clipId,
                modelId: previous.modelId,
                restore: {
                  prompt: previous.prompt,
                  references: previous.references.map((reference) => ({ ...reference })),
                },
              }
            : undefined,
          events: [{ type: "NodeUiChanged", timestamp, payload: { clipId: command.clipId, draftDiscarded: true } }],
        },
      };
    }
    case "ADD_DRAFT_REFERENCE": {
      const shot = shotForClip(project, command.clipId);
      if (!shot) return fail("Shot not found.");
      const draft = project.clipDrafts?.[shot.id];
      if (!draft) return fail("Draft not found.");
      const exists = draft.references.find((r) => r.id === command.reference.id);
      const next = {
        ...draft,
        references: exists
          ? draft.references.map((r) => (r.id === command.reference.id ? command.reference : r))
          : [...draft.references, command.reference],
        updatedAt: timestamp,
      };
      return {
        project: withDraft(project, shot.id, next),
        result: {
          ok: true,
          command,
          inverse: exists ? { type: "UPDATE_CLIP_DRAFT", clipId: command.clipId, patch: { references: draft.references } } : { type: "REMOVE_DRAFT_REFERENCE", clipId: command.clipId, referenceId: command.reference.id },
          events: [{ type: "NodeUiChanged", timestamp, payload: { clipId: command.clipId, referenceAdded: command.reference.id } }],
        },
      };
    }
    case "REMOVE_DRAFT_REFERENCE": {
      const shot = shotForClip(project, command.clipId);
      if (!shot) return fail("Shot not found.");
      const draft = project.clipDrafts?.[shot.id];
      if (!draft) return fail("Draft not found.");
      const before = draft.references;
      const next = {
        ...draft,
        references: draft.references.filter((r) => r.id !== command.referenceId),
        updatedAt: timestamp,
      };
      return {
        project: withDraft(project, shot.id, next),
        result: {
          ok: true,
          command,
          inverse: { type: "UPDATE_CLIP_DRAFT", clipId: command.clipId, patch: { references: before } },
          events: [{ type: "NodeUiChanged", timestamp, payload: { clipId: command.clipId, referenceRemoved: command.referenceId } }],
        },
      };
    }
    case "SET_DRAFT_IMAGE_MODE": {
      const shot = shotForClip(project, command.clipId);
      if (!shot) return fail("Shot not found.");
      const draft = project.clipDrafts?.[shot.id];
      if (!draft) return fail("Draft not found.");
      const refs = draft.references.slice();
      const index = refs.findIndex((r) => r.id === command.referenceId && r.kind === "image");
      if (index < 0) return fail("Image reference not found.");
      const previous = refs[index].imageMode ?? "reference";
      refs[index] = { ...refs[index], imageMode: command.mode };
      const next = { ...draft, references: refs, updatedAt: timestamp };
      return {
        project: withDraft(project, shot.id, next),
        result: {
          ok: true,
          command,
          inverse: { type: "SET_DRAFT_IMAGE_MODE", clipId: command.clipId, referenceId: command.referenceId, mode: previous },
          events: [{ type: "NodeUiChanged", timestamp, payload: { clipId: command.clipId, referenceId: command.referenceId, imageMode: command.mode } }],
        },
      };
    }
    case "SET_DRAFT_IMAGE_GUIDANCE": {
      const shot = shotForClip(project, command.clipId);
      if (!shot) return fail("Shot not found.");
      const draft = project.clipDrafts?.[shot.id];
      if (!draft) return fail("Draft not found.");
      const refs = draft.references.slice();
      const index = refs.findIndex((r) => r.id === command.referenceId && r.kind === "image");
      if (index < 0) return fail("Image reference not found.");
      const bounded = Math.max(0, Math.min(1, command.guidance));
      const previous = typeof refs[index].guidance === "number" ? refs[index].guidance! : 0.3;
      refs[index] = { ...refs[index], guidance: bounded };
      const next = { ...draft, references: refs, updatedAt: timestamp };
      return {
        project: withDraft(project, shot.id, next),
        result: {
          ok: true,
          command,
          inverse: { type: "SET_DRAFT_IMAGE_GUIDANCE", clipId: command.clipId, referenceId: command.referenceId, guidance: previous },
          events: [{ type: "NodeUiChanged", timestamp, payload: { clipId: command.clipId, referenceId: command.referenceId, guidance: bounded } }],
        },
      };
    }
    case "SET_DRAFT_MODEL": {
      const shot = shotForClip(project, command.clipId);
      if (!shot) return fail("Shot not found.");
      const draft = project.clipDrafts?.[shot.id];
      if (!draft) return fail("Draft not found.");
      const previous = draft.modelId;
      const next = { ...draft, modelId: command.modelId, updatedAt: timestamp };
      return {
        project: withDraft(project, shot.id, next),
        result: {
          ok: true,
          command,
          inverse: { type: "SET_DRAFT_MODEL", clipId: command.clipId, modelId: previous },
          events: [{ type: "NodeUiChanged", timestamp, payload: { clipId: command.clipId, modelId: command.modelId } }],
        },
      };
    }
    case "APPLY_COMMANDS": {
      let nextProject: Project = project;
      const inverses: DomainCommand[] = [];
      const events: DomainEvent[] = [];
      for (const sub of command.commands) {
        const applied = applyCommand(nextProject, sub, { timestamp });
        if (!applied.result.ok) {
          // On failure, stop and return failure without partial rollback (caller may handle).
          return fail(applied.result.reason ?? "Batch command failed.");
        }
        nextProject = applied.project;
        events.push(...applied.result.events);
        if (applied.result.inverse) {
          inverses.push(applied.result.inverse);
        }
      }
      return {
        project: nextProject,
        result: {
          ok: true,
          command,
          inverse: inverses.length ? { type: "APPLY_COMMANDS", commands: inverses.reverse(), logMessage: command.logMessage } : undefined,
          events,
        },
      };
    }
    case "IMPORT_RIGGED_ACTOR":
      return applyImportRiggedActor(project, command, timestamp);
    case "RESTORE_SCENE_STATE":
      return applyRestoreSceneState(project, command);
    case "SHOT": {
      const current = project.shots?.[command.command.shotId];
      if (!current) return fail("Shot not found.");
      const edited = applyShotCommand(current, command.command, timestamp);
      if (!edited.ok) return fail(edited.reason);
      if (!edited.changed) {
        return { project, result: { ok: true, command, events: [] } };
      }
      const assets = edited.asset && !project.assets[edited.asset.id]
        ? { ...project.assets, [edited.asset.id]: edited.asset }
        : project.assets;
      return {
        project: {
          ...project,
          assets,
          shots: { ...project.shots, [edited.shot.id]: edited.shot },
        },
        result: {
          ok: true,
          command,
          inverse: edited.inverse ? { type: "SHOT", command: edited.inverse } : undefined,
          events: [event("ShotChanged", { shotId: edited.shot.id }, timestamp)],
        },
      };
    }
    case "INSTALL_DEMO_SHOT":
    case "REGISTER_SHOT_WORLD":
    case "PIN_SHOT_WORLD":
    case "RESTORE_SHOT_WORLD": {
      const installing = command.type === "INSTALL_DEMO_SHOT";
      if (installing && !isDemoShotId(command.shotId)) return fail("Unknown demo shot.");
      const shotId = command.shotId;
      const previousShot = project.shots?.[shotId] ?? null;
      let worldId = installing ? PHASE1_WORLD_ID : command.worldId;
      if (!persistentIdSchema.safeParse(worldId).success) return fail("Invalid world id.");
      if (command.type === "REGISTER_SHOT_WORLD" && project.worlds[worldId]) {
        const pin = previousShot?.environment;
        if (pin?.worldId !== worldId || !pin.revisionId || !resolveShotWorldRevision(project.worlds[worldId], pin.revisionId)) {
          worldId = `world-${createPersistentIdFactory().mint(ID_PREFIX.asset)}`;
        }
      }
      const previousWorld = project.worlds[worldId] ?? null;
      const previousScene = project.sceneStates?.[worldId] ?? null;
      let shot = previousShot;
      let world: WorldAsset | null = previousWorld;
      let scene: SceneState | null = previousScene;
      if (installing) {
        if (previousShot) return { project, result: { ok: true, command, events: [] } };
        shot = DEMO_SHOTS[shotId].create(timestamp);
        world = registerShotWorld(worldId, PHASE1_CLASSROOM_WORLD, timestamp, previousWorld ?? undefined);
      } else if (command.type === "RESTORE_SHOT_WORLD") {
        shot = command.shot;
        world = command.world;
        scene = command.scene;
      } else {
        if (!shot) return fail("Shot not found.");
        let revisionId: string;
        if (command.type === "REGISTER_SHOT_WORLD") {
          const imported = importedShotWorldSchema.safeParse(command.imported);
          if (!imported.success) return fail("Invalid imported background.");
          world = registerShotWorld(worldId, imported.data, timestamp, previousWorld ?? undefined);
          revisionId = shotWorldRevisionId(imported.data);
        } else {
          if (!world || !resolveShotWorldRevision(world, command.revisionId)) return fail("Background revision not found.");
          revisionId = command.revisionId;
        }
        if (world === previousWorld && shot.environment?.worldId === worldId && shot.environment.revisionId === revisionId) {
          return { project, result: { ok: true, command, events: [] } };
        }
        shot = { ...shot, environment: { worldId, revisionId } };
      }
      const shots = { ...project.shots };
      const worlds = { ...project.worlds };
      const sceneStates = { ...project.sceneStates };
      if (shot) shots[shotId] = shot;
      else delete shots[shotId];
      if (world) worlds[worldId] = world;
      else delete worlds[worldId];
      if (world && shot && command.type !== "RESTORE_SHOT_WORLD") {
        scene = mergeShotSubjects(scene ?? migrateWorldToSceneState(world), [shot], timestamp);
      }
      if (scene) sceneStates[worldId] = scene;
      else delete sceneStates[worldId];
      return {
        project: { ...project, shots, worlds, sceneStates },
        result: {
          ok: true,
          command,
          inverse: { type: "RESTORE_SHOT_WORLD", shotId, worldId, shot: previousShot, world: previousWorld, scene: previousScene },
          events: [event("SceneAuthoringChanged", { shotId, worldId }, timestamp)],
        },
      };
    }
    case "INSTALL_INTERACTION_SCENE": {
      const installed = installInteractionScene(project);
      if (!installed.addedShot && !installed.addedPreview && installed.addedWorldIds.length === 0) {
        return { project, result: { ok: true, command, events: [] } };
      }
      return {
        project: installed.project,
        result: {
          ok: true,
          command,
          inverse: {
            type: "UNINSTALL_INTERACTION_SCENE",
            shotId: HANDSHAKE_SHOT_ID,
            removeShot: installed.addedShot,
            removePreview: installed.addedPreview,
            worldIds: installed.addedWorldIds,
          },
          events: [event("SceneAuthoringChanged", { shotId: HANDSHAKE_SHOT_ID, op: "install" }, timestamp)],
        },
      };
    }
    case "UNINSTALL_INTERACTION_SCENE": {
      return {
        project: uninstallInteractionScene(
          project,
          command.shotId,
          command.removeShot,
          command.removePreview,
          command.worldIds,
        ),
        result: {
          ok: true,
          command,
          inverse: { type: "INSTALL_INTERACTION_SCENE" },
          events: [event("SceneAuthoringChanged", { shotId: command.shotId, op: "uninstall" }, timestamp)],
        },
      };
    }
    case "CHANGE_CONTACT_EFFECTOR": {
      const edited = changeContactEffector(project, command);
      if ("error" in edited) return fail(edited.error);
      if (!edited.changed) return { project, result: { ok: true, command, events: [] } };
      return {
        project: edited.project,
        result: {
          ok: true,
          command,
          inverse: { type: "SET_INTERACTION_OVERRIDES", shotId: command.shotId, overrides: edited.previous },
          events: [event("SceneAuthoringChanged", { shotId: command.shotId, contactId: command.contactId }, timestamp)],
        },
      };
    }
    case "SET_INTERACTION_OVERRIDES": {
      const edited = setInteractionOverrides(project, command.shotId, command.overrides);
      if ("error" in edited) return fail(edited.error);
      if (!edited.changed) return { project, result: { ok: true, command, events: [] } };
      return {
        project: edited.project,
        result: {
          ok: true,
          command,
          inverse: { type: "SET_INTERACTION_OVERRIDES", shotId: command.shotId, overrides: edited.previous },
          events: [event("SceneAuthoringChanged", { shotId: command.shotId, op: "overrides" }, timestamp)],
        },
      };
    }
    case "RECORD_SPEECH2MOTION": {
      const current = project.shots?.[command.shotId];
      if (!current) return fail("Shot not found.");
      const previous = project.speech2motion?.[command.shotId] ?? null;
      if (command.graph === null) {
        if (!previous) return { project, result: { ok: true, command, events: [] } };
        const rest = { ...(project.speech2motion ?? {}) };
        delete rest[command.shotId];
        const speech2motion = Object.keys(rest).length > 0 ? rest : undefined;
        return {
          project: speech2motion ? { ...project, speech2motion } : { ...project, speech2motion: undefined },
          result: {
            ok: true,
            command,
            inverse: { type: "RECORD_SPEECH2MOTION", shotId: command.shotId, graph: previous },
            events: [event("Speech2MotionRecorded", { shotId: command.shotId, cleared: true }, timestamp)],
          },
        };
      }
      const parsed = ActionGraphSchema.safeParse(command.graph);
      if (!parsed.success) return fail("Action graph does not match the v0.1 contract.");
      if (parsed.data.status !== "ready") return fail("Only a ready action graph can be recorded.");
      if (parsed.data.shot_id !== command.shotId) return fail("Action graph shot does not match the command.");
      return {
        project: {
          ...project,
          speech2motion: { ...project.speech2motion, [command.shotId]: parsed.data },
        },
        result: {
          ok: true,
          command,
          inverse: { type: "RECORD_SPEECH2MOTION", shotId: command.shotId, graph: previous },
          events: [event("Speech2MotionRecorded", { shotId: command.shotId, graphVersion: parsed.data.graph_version }, timestamp)],
        },
      };
    }
    default:
      return fail(`Unhandled command ${command.type}.`);
  }
};

/** Edges helper kept for callers that rebuild adjacency after a command. */
export const projectEdges = collectAllEdges;
