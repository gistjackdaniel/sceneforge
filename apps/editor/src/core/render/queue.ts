export type RenderQueueKind = "proxy" | "final";

export type RenderQueueItemStatus = "queued" | "rendering" | "done" | "failed";

export interface RenderQueueItem {
  id: string;
  clipId: string;
  kind: RenderQueueKind;
  priority: number;
  triggeredByNodeId?: string;
  status: RenderQueueItemStatus;
  enqueuedAt: string;
}

export interface RenderQueueState {
  proxy: RenderQueueItem[];
  final: RenderQueueItem[];
}

const emptyQueue = (): RenderQueueState => ({ proxy: [], final: [] });

export const dequeueNext = (
  queue: RenderQueueState,
  kind: RenderQueueKind,
): { item: RenderQueueItem | undefined; queue: RenderQueueState } => {
  const items = queue[kind];
  const index = items.findIndex((item) => item.status === "queued");
  if (index === -1) {
    return { item: undefined, queue };
  }
  const item = { ...items[index], status: "rendering" as const };
  const nextItems = [...items];
  nextItems[index] = item;
  return { item, queue: { ...queue, [kind]: nextItems } };
};

export const createEmptyRenderQueue = (): RenderQueueState => emptyQueue();

export const queueLength = (queue: RenderQueueState): number =>
  queue.proxy.filter((item) => item.status === "queued" || item.status === "rendering").length +
  queue.final.filter((item) => item.status === "queued" || item.status === "rendering").length;
