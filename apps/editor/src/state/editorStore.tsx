import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type Dispatch,
  type ReactNode,
} from "react";
import {
  loadAndMigrateProject,
  migrateLoadedProject,
  linkWorldToClip,
} from "../application/services";
import { serializeProject, writeAtomicLocalStorage } from "../infrastructure/persistence";
import { invalidateCachesForNodeChange } from "../core/cache/invalidation";
import type { RenderCacheEntry } from "../core/cache/types";
import type { LyraJobState, LyraVideoRenderJobState } from "../core/lyra/types";
import { lyraAdapter } from "../core/lyra/cloudAdapter";
import { buildVideoRenderInput } from "../core/lyra/videoRenderInput";
import {
  defaultPorts,
  type GraphEdge,
  type NodeBase,
  type NodeCategory,
  type NodeKind,
} from "../core/nodes/types";
import { syncClipCacheFields } from "../core/project/clipCacheStatus";
import type {
  ExternalConnector,
  PerformanceMetrics,
  Project,
  Sequence,
  TimelineClip,
} from "../core/project/types";
import type { NodeReference, ReferenceType } from "../core/references/types";
import { buildDependencyMap } from "../core/clipgraph/dependency";
import { createEmptyRenderQueue } from "../core/render/queue";
import type { WorldMode } from "../core/world/types";
import { assetFromWorld } from "../domain/assets";
import { projectWithShots } from "../domain/project/migrateToShot";
import { PHASE1_SHOT_ID } from "../domain/sceneAuthoring/phase1Demo";
import { applyCommand } from "../application/commands/apply";
import type { ShotCommand } from "../domain/shot";
import { environmentFromWorld } from "../application/services/shotEnvironment";
import { startShotRender, type ShotRenderJobView } from "../application/services/runShotRender";
import { sampleViewportWorlds } from "../domain/worlds";
import { applyDirtyEventToNodes } from "../domain/graph/dependencyService";
import { collectAllEdges, markDirty } from "../domain/graph/dirty";
import { computeNodeContentHash } from "../domain/graph/cacheKey";
import { cameraPathParamsFromNode } from "../domain/graph/cameraPath";
import { clipStartFrame } from "../domain/timeline/timing";
import {
  emptyCommandBusState,
  executeCommand,
  redoCommand,
  undoCommand,
  type CommandBusState,
  type DomainCommand,
} from "../application/commands";
import {
  persistWorldGeneration,
  registerSourceImageAsset,
} from "../application/services/worldGeneration";
import { parseWorldGenerationArtifacts } from "../application/services/worldGenerationRequest";
import { cameraPathNodeIdForClip as cameraPathNodeIdFromClip } from "../application/services/viewportCommit";
import { WorkspaceFocus } from "../application/services/workspaceFocus";
import type { OverlayKind } from "../domain/worlds/viewportRepresentation";
import {
  DEFAULT_OUTPUT_ASPECT,
  parseOutputAspectPreset,
  type OutputAspectPreset,
} from "../domain/rendering";
import { parseViewportWorkspace, type ViewportWorkspace } from "./viewportWorkspace";
import {
  createEmptyJobQueue,
  type RenderJobQueue,
} from "../domain/rendering/jobQueue";
import {
  createPerformancePlanNode,
  performancePlanNodeIdForClip,
} from "../domain/performance";
import type { DirectionChannelInvalidation } from "../domain/direction";

const STORAGE_KEY = "sceneforge-editor-state-v3";

/** User-facing left panel tabs. Graph/Library/Inspector are backend-only structures. */
export type PanelTab = "viewport" | "world-generation" | "direction";

/** Main content area (center pane) selection. */
export type MainPanel = "playback" | "graph";

const normalizePanelTab = (value: unknown): PanelTab =>
  value === "world-generation" || value === "direction" ? value : "viewport";

export interface AssistantMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: string;
}

export interface EditorUiState {
  selectedClipId: string;
  selectedNodeId: string;
  selectedLibraryNodeId?: string;
  panelTab: PanelTab;
  /** Which main (center) panel is visible — playback or graph */
  mainPanel: MainPanel;
  playback: "stopped" | "playing";
  workflowLog: string[];
  assistantMessages: AssistantMessage[];
  highlightedNodeIds: string[];
  lyraJob?: LyraJobState;
  videoRenderJob?: LyraVideoRenderJobState;
  shotRenderJob?: ShotRenderJobView;
  worldGenDraft: {
    imageName: string;
    imageAssetId: string;
    imageThumbnailUri: string;
    prompt: string;
    trajectoryLabel: string;
    seed: string;
  };
  worldGenJob?: WorldGenJobView;
  previewWorldId?: string;
  viewportTool: ViewportTool;
  viewportWorkspace: ViewportWorkspace;
  outputAspect: OutputAspectPreset;
  viewportOverlays: Record<OverlayKind, boolean>;
  cameraViz: CameraVizState;
  pendingRerender?: {
    /** Pre-queue partial rerender gate: affected clips and current selection */
    nodeId: string;
    affectedClipIds: string[];
    impactSentence: string;
    selectedClipIds: string[];
  };
  renderQueue: ReturnType<typeof createEmptyRenderQueue>;
  commandBus: CommandBusState;
  showWorldOverlay: boolean;
  domainJobQueue: RenderJobQueue;
}

export type ViewportTool = "navigate" | "select" | "translate" | "rotate" | "scale" | "camera";
export type { ViewportWorkspace } from "./viewportWorkspace";

export interface CameraVizState {
  frustum: boolean;
  path: boolean;
  lookAtLine: boolean;
  keyframeMarkers: boolean;
}

const defaultCameraViz = (): CameraVizState => ({
  frustum: true,
  path: true,
  lookAtLine: true,
  keyframeMarkers: true,
});

export type WorldGenJobStatus =
  | "idle"
  | "validating"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface WorldGenJobView {
  requestId: string;
  status: WorldGenJobStatus;
  progress: number;
  message: string;
  error?: string;
  worldId?: string;
  executionId?: string;
}

const defaultViewportOverlays = (): Record<OverlayKind, boolean> => ({
  actorMarks: true,
  cameraAnchors: true,
  lightSockets: true,
  propSockets: true,
  walkableZones: true,
});

export interface EditorState {
  project: Project;
  ui: EditorUiState;
}

type EditorAction =
  | { type: "open-phase1-demo" }
  | { type: "select-stage-shot"; clipId: string }
  | { type: "set-panel-tab"; tab: PanelTab }
  | { type: "scrub-playhead"; playhead: number }
  | { type: "set-world"; clipId: string; worldId: string; worldMode: WorldMode }
  | {
      type: "set-world-gen-draft";
      draft: Partial<EditorUiState["worldGenDraft"]>;
    }
  | { type: "set-world-gen-job"; job?: WorldGenJobView }
  | {
      type: "register-source-image";
      input: { id: string; name: string; uri: string; thumbnailUri?: string };
    }
  | { type: "clear-source-image" }
  | { type: "preview-world"; worldId?: string }
  | { type: "complete-world-generation"; job: LyraJobState; imageAssetId: string }
  | { type: "set-viewport-tool"; tool: ViewportTool }
  | { type: "set-viewport-workspace"; workspace: ViewportWorkspace }
  | { type: "set-output-aspect"; aspect: OutputAspectPreset }
  | { type: "submit-video-render"; clipId: string }
  | { type: "shot"; command: ShotCommand; logMessage?: string }
  | { type: "request-shot-render"; shotId: string; outputAspect: string }
  | { type: "set-shot-render-job"; job?: ShotRenderJobView }
  | { type: "set-video-render-job"; job?: LyraVideoRenderJobState }
  | { type: "complete-video-render"; clipId: string; job: LyraVideoRenderJobState }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "agent-execute-commands"; commands: DomainCommand[]; logMessage?: string }
  | { type: "load"; state: EditorState };

interface EditorContextValue {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
}

const EditorContext = createContext<EditorContextValue | null>(null);

const now = () => new Date().toISOString();

const makeId = (prefix: string) =>
  `${prefix}-${Math.random().toString(36).slice(2, 8)}-${Date.now().toString(36)}`;

const createMetrics = (): PerformanceMetrics => ({
  editLatencyMs: 38,
  regenerationCount: 0,
  nodeReuseRate: 0.64,
  cacheHitRate: 0.71,
});

const createLibraryNodes = (): NodeBase[] => [
  createNode(
    "lib-lens-50mm",
    "Standard 50mm Lens",
    "LensNode",
    "library",
    { focalLength: 50, sensorPreset: "full-frame", dof: "medium" },
    "shared",
    "project",
  ),
  createNode(
    "lib-light-sunset",
    "Sunset Lighting Rig",
    "LightingRigNode",
    "library",
    { preset: "sunset", intensity: 0.76, direction: "window" },
    "shared",
    "project",
  ),
  createNode(
    "lib-look-cool",
    "Cool Interior Look",
    "ColorGradeNode",
    "library",
    { temperature: -8, contrast: 0.16, saturation: 0.9 },
    "shared",
    "project",
  ),
];

const createNode = (
  id: string,
  name: string,
  kind: NodeKind,
  category: NodeCategory,
  parameters: Record<string, unknown>,
  referenceType: ReferenceType = "local",
  scope: NodeBase["scope"] = "clip",
): NodeBase => {
  const ports = defaultPorts();
  const timestamp = now();
  return {
    id,
    name,
    kind,
    type: kind,
    category,
    scope,
    enabled: true,
    tags: [],
    version: 1,
    referenceType,
    parameters,
    params: parameters,
    downstreamNodeIds: [],
    status: "clean",
    inputPorts: ports.inputPorts,
    outputPorts: ports.outputPorts,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
};

const cameraPathNodeIdForClip = (clipId: string) => `node-${clipId}-trajectory`;

const createClipNodes = (clipId: string, worldId?: string): NodeBase[] => [
  createNode(
    `node-${clipId}-clip`,
    "Timeline Clip Root",
    "TimelineClipNode",
    "capture",
    { clipId, linkedWorldId: worldId, worldMode: worldId ? "referenced" : undefined },
  ),
  createNode(
    cameraPathNodeIdForClip(clipId),
    "Camera Path",
    "CameraPathNode",
    "cinematic",
    { path: "default", frameCount: 120, interpolation: "linear", keyframes: [] },
  ),
  createNode(`node-${clipId}-source`, "Source Stub", "ImageSourceNode", "source", {
    sourceType: "empty",
    label: "Empty clip stub",
  }),
  createNode(`node-${clipId}-render`, "Render Stub", "RenderSettingsNode", "render", {
    quality: "proxy",
    renderer: "SceneForge Preview",
  }),
  createNode(`node-${clipId}-overlay`, "World Overlay", "WorldElementRefNode", "scene", {
    visible: true,
    elementKinds: ["actor_mark", "camera_anchor", "light_socket"],
  }),
  createPerformancePlanNode(clipId, now()),
];

const makeEdge = (
  id: string,
  sourceNodeId: string,
  targetNodeId: string,
  label: string,
): GraphEdge => ({
  id,
  sourceNodeId,
  sourcePort: "out",
  targetNodeId,
  targetPort: "in",
  kind: "data",
  label,
});

const createClipEdges = (clipId: string): GraphEdge[] => [
  makeEdge(
    `edge-${clipId}-source-to-render`,
    `node-${clipId}-source`,
    `node-${clipId}-render`,
    "feeds",
  ),
  makeEdge(
    `edge-${clipId}-trajectory-to-render`,
    cameraPathNodeIdForClip(clipId),
    `node-${clipId}-render`,
    "path",
  ),
  makeEdge(
    `edge-${clipId}-clip-to-render`,
    `node-${clipId}-clip`,
    `node-${clipId}-render`,
    "contains",
  ),
  {
    ...makeEdge(
      `edge-${clipId}-performance-to-render`,
      performancePlanNodeIdForClip(clipId),
      `node-${clipId}-render`,
      "performance direction",
    ),
    sourcePort: "direction",
  },
];

const createCacheEntry = (
  label: string,
  kind: RenderCacheEntry["kind"],
  clipId: string,
  previewText: string,
): RenderCacheEntry => ({
  id: makeId(`cache-${kind}`),
  clipId,
  label,
  kind,
  status: "valid",
  updatedAt: now(),
  invalidatedByNodeIds: [],
  previewText,
});

const createInitialProject = (): Project => {
  const sampleWorlds = sampleViewportWorlds();
  const world = sampleWorlds[0];
  const libraryNodes = createLibraryNodes();
  const clipId = "clip-001";
  const graphId = "graph-001";
  const clipNodes = createClipNodes(clipId, world.id);
  const allNodes = [...libraryNodes, ...clipNodes];
  const nodeMap = Object.fromEntries(allNodes.map((node) => [node.id, node]));
  const clip: TimelineClip = {
    id: clipId,
    name: "Empty Clip 01",
    trackId: "V1",
    start: 0,
    end: 120,
    duration: 120,
    startFrame: 0,
    durationFrames: 120,
    sourceInFrame: 0,
    playbackRate: 1,
    sourceType: "empty",
    linkedWorldId: world.id,
    clipGraphId: graphId,
    cameraPathNodeId: cameraPathNodeIdForClip(clipId),
    performancePlanNodeId: performancePlanNodeIdForClip(clipId),
    cameraTrajectoryNodeId: cameraPathNodeIdForClip(clipId),
    graphSnapshotId: graphId,
    cacheStatus: "invalid",
    worldMode: "referenced",
    variant: "main",
    activeVariantId: "main",
    variants: [{ id: "main", name: "Main", overridePatch: {} }],
  };
  const sequence: Sequence = {
    id: "sequence-001",
    name: "Main Sequence",
    clipIds: [clipId],
    playhead: 0,
    visibleRange: [0, 300],
  };
  const graph = {
    id: graphId,
    clipId,
    rootNodeId: `node-${clipId}-clip`,
    nodeIds: clipNodes.map((node) => node.id),
    edges: createClipEdges(clipId),
    previewFrames: ["Stage idle", "Proxy pending"],
    finalFrames: [],
    keyframeNodeIds: [],
  };
  const proxyCache = createCacheEntry(
    "Initial proxy preview",
    "proxy",
    clipId,
    "Source Stub -> Render Stub",
  );
  clip.proxyCacheId = proxyCache.id;
  clip.renderCacheNodeId = proxyCache.id;
  clip.cacheStatus = "valid";

  const connector: ExternalConnector = {
    id: "connector-preview-model",
    name: "Preview Model Connector",
    description: "외부 모델 커넥터 스텁. 프록시 결과를 생성 워크플로우 예제로 표시한다.",
    outputKinds: ["proxy", "look"],
  };

  const references: Record<string, NodeReference> = {
    "ref-world-root": {
      id: "ref-world-root",
      sourceNodeId: `node-${clipId}-clip`,
      targetNodeId: "lib-look-cool",
      scope: "project",
      referenceType: "instance",
      overridePatch: { clipId },
    },
  };

  const seeded = sampleWorlds.map((item) => {
    const asset = assetFromWorld(item);
    return {
      world: {
        ...item,
        sourceAssetIds: item.sourceAssetIds.includes(asset.id) ? item.sourceAssetIds : [...item.sourceAssetIds, asset.id],
      },
      asset,
    };
  });
  const worlds = Object.fromEntries(seeded.map((item) => [item.world.id, item.world]));
  const worldAssets = Object.fromEntries(seeded.map((item) => [item.asset.id, item.asset]));

  const project: Project = {
    id: "project-sceneforge-editor",
    name: "SceneForge MVP",
    createdAt: now(),
    updatedAt: now(),
    metrics: createMetrics(),
    activeSequenceId: sequence.id,
    sequences: { [sequence.id]: sequence },
    clips: { [clip.id]: clip },
    clipGraphs: { [graph.id]: graph },
    nodes: nodeMap,
    references,
    dependencyMap: {
      downstreamByNodeId: {},
      clipsByNodeId: {},
      referencesByNodeId: {},
      cacheHashesByClipId: {},
    },
    worlds,
    assets: worldAssets,
    caches: { [proxyCache.id]: proxyCache },
    connectors: { [connector.id]: connector },
    libraryNodeIds: libraryNodes.map((node) => node.id),
  };

  project.dependencyMap = buildDependencyMap(project.nodes, project.clips, project.references, project.clipGraphs);
  return project;
};

const createInitialState = (): EditorState => {
  const project = projectWithShots(createInitialProject());
  return {
    project,
    ui: {
      selectedClipId: "clip-001",
      selectedNodeId: "node-clip-001-clip",
      mainPanel: "playback",
      panelTab: "viewport",
      playback: "stopped",
      workflowLog: [
        "Timeline-first editor shell initialized.",
        "Color-block mesh / splat / point-cloud sample worlds loaded.",
      ],
      assistantMessages: [],
      highlightedNodeIds: [],
      worldGenDraft: {
        imageName: "",
        imageAssetId: "",
        imageThumbnailUri: "",
        prompt: "",
        trajectoryLabel: "generation-explore",
        seed: "",
      },
      viewportTool: "navigate",
      viewportWorkspace: "build",
      outputAspect: DEFAULT_OUTPUT_ASPECT,
      viewportOverlays: defaultViewportOverlays(),
      cameraViz: defaultCameraViz(),
      renderQueue: createEmptyRenderQueue(),
      commandBus: emptyCommandBusState(),
      showWorldOverlay: true,
      domainJobQueue: createEmptyJobQueue(),
    },
  };
};


const invalidateCachesForNode = (
  project: Project,
  nodeId: string,
  directionInvalidations?: DirectionChannelInvalidation[],
): Project => {
  const node = project.nodes[nodeId];
  if (!node) {
    return project;
  }
  const timestamp = now();
  const edges = collectAllEdges(project.clipGraphs);
  const dirty = markDirty(
    { sourceNodeId: nodeId, reason: "params_changed", timestamp },
    project.nodes,
    project.dependencyMap,
    edges,
  );
  const { nodes } = applyDirtyEventToNodes(
    {
      nodes: project.nodes,
      references: project.references,
      clipGraphs: project.clipGraphs,
      dependencyMap: project.dependencyMap,
    },
    { sourceNodeId: nodeId, reason: "params_changed", timestamp },
  );
  const hashed = Object.fromEntries(
    Object.entries(nodes).map(([id, item]) => [
      id,
      dirty.dirtyNodeIds.includes(id)
        ? { ...item, contentHash: computeNodeContentHash(item) }
        : item,
    ]),
  );
  const caches = invalidateCachesForNodeChange(
    project.caches,
    project.dependencyMap,
    node,
    timestamp,
    directionInvalidations,
  );
  const clips = Object.fromEntries(
    Object.entries(project.clips).map(([id, clip]) => [
      id,
      syncClipCacheFields(clip, caches),
    ]),
  );
  return {
    ...project,
    nodes: hashed,
    caches,
    clips,
    metrics: {
      ...project.metrics,
      regenerationCount: project.metrics.regenerationCount + 1,
    },
  };
};

const runDomainCommand = (
  state: EditorState,
  command: DomainCommand,
  logMessage?: string | false,
  directionInvalidations?: DirectionChannelInvalidation[],
): EditorState => {
  const executed = executeCommand(state.project, state.ui.commandBus, command, now());
  if (!executed.result.ok) {
    return {
      ...state,
      ui: appendWorkflowLog(state.ui, executed.result.reason ?? "Command failed."),
    };
  }
  let project = updateProjectMetadata(executed.project);
  let sourceNodeId =
    "nodeId" in command && typeof command.nodeId === "string"
      ? command.nodeId
      : command.type === "OVERRIDE_VALUE"
        ? project.references[command.referenceId]?.sourceNodeId
        : undefined;
  if (!sourceNodeId) {
    const marked = executed.result.events.find((item) => item.type === "NodeMarkedDirty");
    if (typeof marked?.payload.nodeId === "string") {
      sourceNodeId = marked.payload.nodeId;
    }
  }
  if (sourceNodeId && executed.result.events.some((item) => item.type === "NodeMarkedDirty")) {
    project = invalidateCachesForNode(project, sourceNodeId, directionInvalidations);
  }
  return {
    project,
    ui:
      logMessage === false
        ? { ...state.ui, commandBus: executed.bus }
        : appendWorkflowLog(
            { ...state.ui, commandBus: executed.bus },
            logMessage ?? `${command.type} applied.`,
          ),
  };
};

const updateProjectMetadata = (project: Project): Project => {
  const dependencyMap = buildDependencyMap(
    project.nodes,
    project.clips,
    project.references,
    project.clipGraphs,
  );
  const clips = Object.fromEntries(
    Object.entries(project.clips).map(([id, clip]) => [
      id,
      syncClipCacheFields(clip, project.caches),
    ]),
  );
  return {
    ...project,
    assets: project.assets ?? {},
    clips,
    updatedAt: now(),
    dependencyMap,
  };
};


const appendWorkflowLog = (ui: EditorUiState, message: string): EditorUiState => ({
  ...ui,
  workflowLog: [message, ...ui.workflowLog].slice(0, 12),
  assistantMessages: [
    {
      id: makeId("assistant"),
      role: "assistant" as const,
      text: message,
      createdAt: now(),
    },
    ...ui.assistantMessages,
  ].slice(0, 24),
});

const reducer = (state: EditorState, action: EditorAction): EditorState => {
  if (action.type === "load") {
    return action.state;
  }

  const project = state.project;
  const activeSequence = project.sequences[project.activeSequenceId];

  switch (action.type) {
    case "open-phase1-demo": {
      const demo = action.type === "open-phase1-demo";
      const clipId = demo ? PHASE1_SHOT_ID : makeId("clip");
      if (demo && project.clips[clipId]) return reducer(state, { type: "select-stage-shot", clipId });
      const installed = demo ? applyCommand(project, { type: "INSTALL_PHASE1_DEMO" }, { timestamp: now() }) : undefined;
      if (installed && !installed.result.ok) return { ...state, ui: appendWorkflowLog(state.ui, "검증 샷을 열 수 없습니다.") };
      const base = installed?.project ?? project;
      const demoShot = demo ? base.shots?.[clipId] : undefined;
      const graphId = makeId("graph");
      const sourceClip = project.clips[state.ui.selectedClipId];
      const inheritedWorldId =
        sourceClip?.linkedWorldId && project.worlds[sourceClip.linkedWorldId]
          ? sourceClip.linkedWorldId
          : undefined;
      const linkedWorldId = demo ? demoShot?.environment?.worldId : inheritedWorldId;
      const clipNodes = createClipNodes(clipId, linkedWorldId);
      const nodes = { ...base.nodes };
      clipNodes.forEach((node) => {
        nodes[node.id] = node;
      });
      const clipStart = activeSequence.visibleRange[1] + 12;
      const clipDuration = demoShot?.time.durationFrames ?? 120;
      const clip: TimelineClip = {
        id: clipId,
        name: demoShot?.name ?? `Empty Clip ${activeSequence.clipIds.length + 1}`,
        trackId: "V1",
        start: clipStart,
        end: clipStart + clipDuration,
        duration: clipDuration,
        startFrame: clipStart,
        durationFrames: clipDuration,
        sourceInFrame: 0,
        playbackRate: 1,
        sourceType: "empty",
        linkedWorldId,
        worldMode: linkedWorldId ? "referenced" : undefined,
        clipGraphId: graphId,
        cameraPathNodeId: cameraPathNodeIdForClip(clipId),
        performancePlanNodeId: performancePlanNodeIdForClip(clipId),
        cameraTrajectoryNodeId: cameraPathNodeIdForClip(clipId),
        graphSnapshotId: graphId,
        cacheStatus: "invalid",
        variant: "main",
        activeVariantId: "main",
        variants: [{ id: "main", name: "Main", overridePatch: {} }],
      };
      const clipGraphs = {
        ...base.clipGraphs,
        [graphId]: {
          id: graphId,
          clipId,
          rootNodeId: `node-${clipId}-clip`,
          nodeIds: clipNodes.map((node) => node.id),
          edges: createClipEdges(clipId),
          previewFrames: demo ? [] : ["Empty clip ready"],
          finalFrames: [],
          keyframeNodeIds: [],
        },
      };
      let nextProject: Project = {
        ...base,
        clips: { ...base.clips, [clipId]: clip },
        clipGraphs,
        nodes,
        sequences: {
          ...base.sequences,
          [activeSequence.id]: {
            ...activeSequence,
            clipIds: [...activeSequence.clipIds, clipId],
            visibleRange: [activeSequence.visibleRange[0], clip.end + 24],
          },
        },
      };
      if (!demo && inheritedWorldId) {
        nextProject = linkWorldToClip(nextProject, {
          clipId,
          worldId: inheritedWorldId,
          timestamp: now(),
        }).project;
      }
      nextProject = updateProjectMetadata(nextProject);
      if (demo) return reducer({ ...state, project: nextProject }, { type: "select-stage-shot", clipId });
      const worldName = inheritedWorldId ? nextProject.worlds[inheritedWorldId]?.name : undefined;
      return {
        project: nextProject,
        ui: appendWorkflowLog(
          { ...state.ui, selectedClipId: clipId, selectedNodeId: `node-${clipId}-clip` },
          inheritedWorldId
            ? `${clip.name} created and linked to shared world ${worldName ?? inheritedWorldId}.`
            : `${clip.name} created with local ClipGraph stub.`,
        ),
      };
    }
    case "select-stage-shot": {
      const clip = project.clips[action.clipId];
      if (!clip) return state;
      const owner = activeSequence.clipIds.includes(clip.id) ? activeSequence
        : Object.values(project.sequences).find((sequence) => sequence.clipIds.includes(clip.id));
      if (!owner) return state;
      const ui = WorkspaceFocus.focusClipGraph(project, state.ui, clip.id);
      return reducer({ ...state, project: { ...project, activeSequenceId: owner.id }, ui: { ...ui, mainPanel: state.ui.mainPanel } }, {
        type: "scrub-playhead", playhead: clipStartFrame(clip),
      });
    }
    case "set-panel-tab":
      return { ...state, ui: { ...state.ui, panelTab: action.tab } };
    case "scrub-playhead": {
      if (activeSequence.playhead === action.playhead) {
        return state;
      }
      // Playhead moves many times per second during Play/Record — never log each tick.
      return {
        ...state,
        project: updateProjectMetadata({
          ...project,
          sequences: {
            ...project.sequences,
            [activeSequence.id]: { ...activeSequence, playhead: action.playhead },
          },
        }),
      };
    }
    case "set-world": {
      const clip = project.clips[action.clipId];
      if (!clip) {
        return { ...state, ui: appendWorkflowLog(state.ui, "현재 선택된 클립이 없습니다.") };
      }
      const world = project.worlds[action.worldId];
      if (!world) {
        return {
          ...state,
          ui: appendWorkflowLog(state.ui, "연결된 월드를 찾을 수 없습니다."),
        };
      }
      return runDomainCommand(
        {
          ...state,
          ui: { ...state.ui, previewWorldId: world.id, panelTab: "viewport" },
        },
        { type: "LINK_CLIP_WORLD", clipId: clip.id, worldId: world.id },
        `${clip.name} linked to ${world.name}.`,
      );
    }
    case "set-world-gen-draft":
      return {
        ...state,
        ui: {
          ...state.ui,
          worldGenDraft: { ...state.ui.worldGenDraft, ...action.draft },
        },
      };
    case "set-world-gen-job":
      return {
        ...state,
        ui: { ...state.ui, worldGenJob: action.job },
      };
    case "register-source-image": {
      const assets = registerSourceImageAsset(project.assets ?? {}, action.input);
      return {
        project: updateProjectMetadata({ ...project, assets }),
        ui: {
          ...state.ui,
          worldGenDraft: {
            ...state.ui.worldGenDraft,
            imageName: action.input.name,
            imageAssetId: action.input.id,
            imageThumbnailUri: action.input.thumbnailUri ?? action.input.uri,
          },
        },
      };
    }
    case "clear-source-image":
      return {
        ...state,
        ui: {
          ...state.ui,
          worldGenDraft: {
            ...state.ui.worldGenDraft,
            imageName: "",
            imageAssetId: "",
            imageThumbnailUri: "",
          },
        },
      };
    case "preview-world":
      return {
        ...state,
        ui: {
          ...state.ui,
          previewWorldId: action.worldId,
          panelTab: action.worldId ? "viewport" : state.ui.panelTab,
        },
      };
    case "set-viewport-tool":
      return { ...state, ui: { ...state.ui, viewportTool: action.tool } };
    case "set-viewport-workspace":
      return {
        ...state,
        ui: {
          ...state.ui,
          viewportWorkspace: action.workspace,
          viewportTool: action.workspace === "record" ? "camera" : "navigate",
        },
      };
    case "set-output-aspect":
      return { ...state, ui: { ...state.ui, outputAspect: parseOutputAspectPreset(action.aspect) } };
    case "complete-world-generation": {
      const parsed = parseWorldGenerationArtifacts(action.job.output);
      if (!parsed.ok) {
        return {
          ...state,
          ui: appendWorkflowLog(
            {
              ...state.ui,
              lyraJob: action.job,
              worldGenJob: {
                requestId: action.job.jobId,
                status: "failed",
                progress: 0,
                message: "커넥터 응답을 해석할 수 없습니다.",
                error: parsed.issues[0],
              },
            },
            "커넥터 응답을 해석할 수 없습니다. 프로젝트는 변경되지 않았습니다.",
          ),
        };
      }

      const draft = state.ui.worldGenDraft;
      const imageAssetId = action.imageAssetId || draft.imageAssetId;
      const worldId = makeId("world");
      const worldName = draft.imageName
        ? `${draft.imageName.replace(/\.[^.]+$/, "")} World`
        : `Generated World ${Object.keys(project.worlds).length + 1}`;
      const executionId = `exec-${action.job.jobId}`;
      const packagedProject = persistWorldGeneration(project, {
        worldId,
        name: worldName,
        description: draft.prompt || "Generated world",
        execution: {
          id: executionId,
          connectorId: "lyra-2.0",
          task: "image_to_world",
          modelVersion: "stub",
          seed: draft.seed ? Number(draft.seed) : undefined,
          inputAssetIds: imageAssetId ? [imageAssetId] : [],
          outputAssetIds: [],
          parameters: {
            jobId: action.job.jobId,
            prompt: draft.prompt,
            explorationTrajectory: true,
          },
          startedAt: now(),
          completedAt: now(),
          status: "completed",
        },
        artifacts: parsed.artifacts,
      });

      return {
        project: updateProjectMetadata(packagedProject),
        ui: appendWorkflowLog(
          {
            ...state.ui,
            lyraJob: action.job,
            worldGenJob: {
              requestId: action.job.jobId,
              status: "completed",
              progress: 1,
              message: `World "${worldName}" registered.`,
              worldId,
              executionId,
            },
          },
          `World "${worldName}" registered. Clip graph was not changed.`,
        ),
      };
    }
    case "shot":
      return runDomainCommand(state, { type: "SHOT", command: action.command }, action.logMessage ?? false);
    case "set-shot-render-job":
      return { ...state, ui: { ...state.ui, shotRenderJob: action.job } };
    case "set-video-render-job":
      return {
        ...state,
        ui: {
          ...state.ui,
          videoRenderJob: action.job,
        },
      };
    case "complete-video-render": {
      const clip = project.clips[action.clipId];
      const output = action.job.output;
      if (!output) {
        return {
          ...state,
          ui: appendWorkflowLog(
            { ...state.ui, videoRenderJob: action.job },
            action.job.error ?? "Video render failed.",
          ),
        };
      }
      const cacheEntry = createCacheEntry(`${clip.name} Final Video`, "final", clip.id, output.renderedVideoPath);
      cacheEntry.status = "valid";
      cacheEntry.artifactPath = output.renderedVideoPath;
      cacheEntry.dependencyHash = project.dependencyMap.cacheHashesByClipId[clip.id];
      const nextProject = updateProjectMetadata({
        ...project,
        clips: {
          ...project.clips,
          [clip.id]: syncClipCacheFields(
            {
              ...clip,
              finalCacheId: cacheEntry.id,
            },
            { ...project.caches, [cacheEntry.id]: cacheEntry },
          ),
        },
        caches: { ...project.caches, [cacheEntry.id]: cacheEntry },
        clipGraphs: {
          ...project.clipGraphs,
          [clip.clipGraphId]: {
            ...project.clipGraphs[clip.clipGraphId],
            finalFrames: [output.renderedVideoPath, ...project.clipGraphs[clip.clipGraphId].finalFrames],
            renderedVideoCacheId: cacheEntry.id,
          },
        },
      });
      return {
        project: nextProject,
        ui: appendWorkflowLog(
          { ...state.ui, videoRenderJob: action.job },
          `Generative video ready (consistency ${Math.round(output.consistencyScore * 100)}%).`,
        ),
      };
    }
    case "undo": {
      const undone = undoCommand(project, state.ui.commandBus, now());
      if (!undone.result.ok) {
        return { ...state, ui: appendWorkflowLog(state.ui, undone.result.reason ?? "Nothing to undo.") };
      }
      return {
        project: updateProjectMetadata(undone.project),
        ui: appendWorkflowLog({ ...state.ui, commandBus: undone.bus }, "Undo."),
      };
    }
    case "redo": {
      const redone = redoCommand(project, state.ui.commandBus, now());
      if (!redone.result.ok) {
        return { ...state, ui: appendWorkflowLog(state.ui, redone.result.reason ?? "Nothing to redo.") };
      }
      return {
        project: updateProjectMetadata(redone.project),
        ui: appendWorkflowLog({ ...state.ui, commandBus: redone.bus }, "Redo."),
      };
    }
    case "agent-execute-commands": {
      const commands = action.commands ?? [];
      if (commands.length === 0) {
        return state;
      }
      let nextState: EditorState = state;
      commands.forEach((cmd, index) => {
        const isLast = index === commands.length - 1;
        nextState = runDomainCommand(nextState, cmd, isLast ? action.logMessage ?? `${cmd.type} applied.` : false);
      });
      return nextState;
    }
    default:
      return state;
  }
};

const runVideoRenderJob = async (
  state: EditorState,
  clipId: string,
  dispatch: Dispatch<EditorAction>,
) => {
  const clip = state.project.clips[clipId];
  const graph = state.project.clipGraphs[clip.clipGraphId];
  const world = clip.linkedWorldId ? state.project.worlds[clip.linkedWorldId] : undefined;
  const sequence = state.project.sequences[state.project.activeSequenceId];
  const previousFinalCache = clip.finalCacheId
    ? state.project.caches[clip.finalCacheId]
    : undefined;
  const input = buildVideoRenderInput(
    clip,
    graph,
    state.project.nodes,
    world,
    sequence.playhead,
    state.ui.worldGenDraft.prompt,
    { rerenderScope: previousFinalCache?.directionInvalidations },
  );
  const cameraParams = cameraPathParamsFromNode(
    state.project.nodes[cameraPathNodeIdFromClip(clip)]?.parameters ?? {},
  );
  if (cameraParams.keyframes.length === 0) {
    dispatch({
      type: "set-video-render-job",
      job: {
        jobId: "camera-trajectory-missing",
        status: "failed",
        progress: 0,
        message: "Record a camera trajectory.",
        input,
        error: "Record a camera trajectory.",
      },
    });
    return;
  }

  dispatch({
    type: "set-video-render-job",
    job: {
      jobId: "pending",
      status: "queued",
      progress: 0,
      message: `Submitting render for ${clip.name}…`,
      input,
    },
  });

  try {
    let job = await lyraAdapter.submitVideoRenderJob(input);
    dispatch({ type: "set-video-render-job", job });

    while (job.status === "queued" || job.status === "running") {
      job = await lyraAdapter.pollVideoRenderJob(job.jobId);
      dispatch({ type: "set-video-render-job", job });
    }

    dispatch({ type: "complete-video-render", clipId, job });
  } catch (error) {
    dispatch({
      type: "complete-video-render",
      clipId,
      job: {
        jobId: "failed",
        status: "failed",
        progress: 0,
        message: "Video render failed",
        input,
        error: error instanceof Error ? error.message : "Video render failed",
      },
    });
  }
};

const composePersistedEditor = (state: EditorState): string =>
  JSON.stringify({
    project: serializeProject(projectWithShots(migrateLoadedProject(state.project))),
    ui: {
      selectedClipId: state.ui.selectedClipId,
      selectedNodeId: state.ui.selectedNodeId,
      selectedLibraryNodeId: state.ui.selectedLibraryNodeId,
      panelTab: state.ui.panelTab,
      mainPanel: state.ui.mainPanel,
      playback: "stopped",
      workflowLog: state.ui.workflowLog,
      assistantMessages: state.ui.assistantMessages,
      highlightedNodeIds: [],
      worldGenDraft: state.ui.worldGenDraft,
      renderQueue: state.ui.renderQueue,
      commandBus: emptyCommandBusState(),
      showWorldOverlay: state.ui.showWorldOverlay,
      domainJobQueue: createEmptyJobQueue(),
      viewportTool: state.ui.viewportTool,
      viewportWorkspace: state.ui.viewportWorkspace,
      outputAspect: state.ui.outputAspect,
      previewWorldId: state.ui.previewWorldId,
      viewportOverlays: state.ui.viewportOverlays,
      cameraViz: state.ui.cameraViz,
    },
  });

const parsePersistedEditor = (raw: string): EditorState | undefined => {
  try {
    const parsed = JSON.parse(raw) as { project: string | Project; ui: Partial<EditorUiState> };
    const projectRaw =
      typeof parsed.project === "string"
        ? parsed.project
        : JSON.stringify({ version: 2, project: parsed.project });
    return {
      ui: {
        ...createInitialState().ui,
        ...parsed.ui,
        mainPanel: parsed.ui?.mainPanel === "graph" ? "graph" : "playback",
        worldGenDraft: {
          ...createInitialState().ui.worldGenDraft,
          ...parsed.ui?.worldGenDraft,
        },
        renderQueue: parsed.ui?.renderQueue ?? createEmptyRenderQueue(),
        assistantMessages: parsed.ui?.assistantMessages ?? [],
        panelTab: normalizePanelTab(parsed.ui?.panelTab),
        commandBus: emptyCommandBusState(),
        showWorldOverlay: parsed.ui?.showWorldOverlay ?? true,
        domainJobQueue: createEmptyJobQueue(),
        previewWorldId: parsed.ui?.previewWorldId,
        viewportTool: parsed.ui?.viewportTool ?? "navigate",
        viewportWorkspace: parseViewportWorkspace(parsed.ui ?? {}),
        outputAspect: parseOutputAspectPreset(parsed.ui?.outputAspect),
        viewportOverlays: {
          ...defaultViewportOverlays(),
          ...parsed.ui?.viewportOverlays,
        },
        cameraViz: { ...defaultCameraViz(), ...parsed.ui?.cameraViz },
        lyraJob: undefined,
        worldGenJob: undefined,
      },
      project: projectWithShots(loadAndMigrateProject(projectRaw)),
    };
  } catch {
    return undefined;
  }
};

export const EditorStoreProvider = ({ children }: { children: ReactNode }) => {
  const [state, baseDispatch] = useReducer(reducer, undefined, () => {
    if (typeof window === "undefined") {
      return createInitialState();
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return createInitialState();
    }
    return parsePersistedEditor(raw) ?? createInitialState();
  });

  const stateRef = useRef(state);
  stateRef.current = state;
  const applyingRemoteRef = useRef(false);
  const syncOriginRef = useRef(
    typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `sf-${Date.now()}`,
  );

  const renderAbortRef = useRef<AbortController | null>(null);
  const dispatch = useCallback((action: EditorAction) => {
    if (action.type === "submit-video-render") {
      void runVideoRenderJob(stateRef.current, action.clipId, baseDispatch);
      return;
    }
    if (action.type === "request-shot-render") {
      renderAbortRef.current?.abort();
      const controller = new AbortController();
      renderAbortRef.current = controller;
      const current = stateRef.current;
      const shot = current.project.shots?.[action.shotId];
      const world = shot?.environment?.worldId ? current.project.worlds[shot.environment.worldId] : undefined;
      void startShotRender({
        shot,
        environment: environmentFromWorld(world, shot?.environment?.revisionId),
        outputAspect: action.outputAspect,
        lyraCloudUrl: import.meta.env.VITE_LYRA_CLOUD_URL,
        signal: controller.signal,
        listener: {
          onJob: (job) => baseDispatch({ type: "set-shot-render-job", job }),
          onReceipt: (command) => baseDispatch({ type: "shot", command }),
        },
      });
      return;
    }
    baseDispatch(action);
  }, []);

  useEffect(() => {
    if (applyingRemoteRef.current) {
      applyingRemoteRef.current = false;
      return;
    }
    const composed = composePersistedEditor(state);
    writeAtomicLocalStorage(STORAGE_KEY, composed);
    const channel = new BroadcastChannel("sceneforge-editor-sync");
    channel.postMessage({ origin: syncOriginRef.current, body: composed });
    channel.close();
  }, [state]);

  useEffect(() => {
    const applyRemote = (raw: string) => {
      const next = parsePersistedEditor(raw);
      if (!next) {
        return;
      }
      applyingRemoteRef.current = true;
      baseDispatch({ type: "load", state: next });
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || !event.newValue) {
        return;
      }
      applyRemote(event.newValue);
    };
    const channel = new BroadcastChannel("sceneforge-editor-sync");
    const onMessage = (event: MessageEvent<{ origin?: string; body?: string }>) => {
      if (!event.data?.body || event.data.origin === syncOriginRef.current) {
        return;
      }
      applyRemote(event.data.body);
    };
    window.addEventListener("storage", onStorage);
    channel.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("storage", onStorage);
      channel.removeEventListener("message", onMessage);
      channel.close();
    };
  }, []);

  const value = useMemo(() => ({ state, dispatch }), [state, dispatch]);
  return <EditorContext.Provider value={value}>{children}</EditorContext.Provider>;
};

export const useEditorStore = () => {
  const context = useContext(EditorContext);
  if (!context) {
    throw new Error("useEditorStore must be used within EditorStoreProvider");
  }
  return context;
};
