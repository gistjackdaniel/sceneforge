import {
  MOBILE_CAMERA_API,
  phoneSessionViewSchema,
  takeReceiptSchema,
  type PhoneSessionView,
  type PhoneStatus,
  type TakeUpload,
} from "../domain/shot/mobileCaptureProtocol";

/** The session is gone on the server. Nothing sent from now on can reach the editor. */
export class SessionEndedError extends Error {}

/** A take finished on the phone, kept until the editor confirms it. */
export type FinishedTake = { upload: TakeUpload; audio?: Blob };

const RECEIPT_POLL_MS = 300;

export function createPhoneLink(code: string) {
  const authorization = `Bearer ${code}`;
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${MOBILE_CAMERA_API}${path}`, { ...init, headers: { Authorization: authorization, ...init.headers } });
    if (response.status === 404) throw new SessionEndedError("This pairing ended.");
    return response;
  };
  const view = async (response: Response): Promise<PhoneSessionView> => {
    if (!response.ok) throw new Error(`The editor server answered ${response.status}.`);
    return phoneSessionViewSchema.parse(await response.json());
  };

  return {
    session: async (signal?: AbortSignal) => view(await call("/session", { signal })),
    /** `missing` means the server never got the take; only a resend can deliver it. */
    receipt: async (takeId: string): Promise<"held" | "received" | "missing"> => {
      const response = await call(`/take/${takeId}`);
      if (response.status === 409) return "missing";
      if (!response.ok) throw new Error(`The editor server answered ${response.status}.`);
      return takeReceiptSchema.parse(await response.json()).state;
    },
    status: async (status: PhoneStatus) => view(await call("/status", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(status),
    })),
    /**
     * Send the take (again, if needed) and wait for the editor to confirm it.
     * Resolves `received` only when the server's receipt says the editor put it in a shot.
     */
    async deliver(take: FinishedTake, waitMs: number): Promise<"received" | "held"> {
      const { takeId } = take.upload;
      const posted = await call("/take", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(take.upload) });
      if (!posted.ok) throw new Error(posted.status === 413 ? "The take is too large to send." : `The editor server answered ${posted.status}.`);
      let receipt = takeReceiptSchema.parse(await posted.json());
      if (receipt.state !== "received" && take.audio) {
        const audio = await call(`/take/${takeId}/audio`, { method: "PUT", headers: { "Content-Type": take.audio.type }, body: take.audio });
        if (!audio.ok) throw new Error(`The editor server answered ${audio.status} to the take audio.`);
        receipt = takeReceiptSchema.parse(await audio.json());
      }
      const deadline = performance.now() + waitMs;
      while (receipt.state !== "received" && performance.now() < deadline) {
        await new Promise((done) => setTimeout(done, RECEIPT_POLL_MS));
        const polled = await call(`/take/${takeId}`);
        if (!polled.ok) throw new Error(`The editor server answered ${polled.status}.`);
        receipt = takeReceiptSchema.parse(await polled.json());
      }
      return receipt.state;
    },
  };
}

export type PhoneLink = ReturnType<typeof createPhoneLink>;
