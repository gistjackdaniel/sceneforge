---------------------------- MODULE PhonePairing ----------------------------
(***************************************************************************)
(* How one phone camera take travels from the phone to the editor's shot. *)
(*                                                                         *)
(*   editor   apps/editor/src/panels/stage/PhoneCameraControls.tsx         *)
(*   server   apps/editor/server/mobileCamera.ts (+ mobileCameraRelay.ts)  *)
(*   phone    apps/editor/src/mobile-camera/main.ts                        *)
(*            apps/ios/SceneForgeCamera/PhoneTake.swift (same HTTP rules)  *)
(*                                                                         *)
(* One pairing code, one phone, one take. Each action is one step that    *)
(* runs without an await in between in the code it names. Time is not     *)
(* modeled: the 30-minute expiry and the 750 ms poll can fire between any  *)
(* two steps, which the real clock only allows at those times.             *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Faults \* subset of {"expiry", "tunnel", "restart", "pollError", "phoneNetwork"}

VARIABLES
  transport, \* "usb" | "qr"                 createLink(transport)
  pair,      \* "none" | "open" | "closed"   pairs.get(code) on the server
  stored,    \* "no" | "live" | "dead"       pair.take; dead = written after the pair left the map
  editor,    \* "idle" | "waiting" | "ended" Connection.kind; ended = the waiting effect cleaned up
  poll,      \* "idle" | "sent" | "204" | "200" | "404" | "error"   the editor's GET /pair
  saved,     \* the take is in the shot (onTake dispatched)
  endReason, \* "none" | "saved" | "user" | "clock" | "pairingEnded" | "pollFailed"
  deleting,  \* the editor's DELETE /pair is in flight
  clock,     \* "same" | "changed"           shot fps/duration vs pair.settings
  phone,     \* "off" | "ready" | "uploading" | "retry" | "sent" | "ended"   phone screen
  upload     \* "none" | "arrived" | "reading" | "204" | "404"   the phone's POST /take

vars == <<transport, pair, stored, editor, poll, saved, endReason, deleting, clock, phone, upload>>

TypeOK ==
  /\ transport \in {"usb", "qr"}
  /\ pair \in {"none", "open", "closed"}
  /\ stored \in {"no", "live", "dead"}
  /\ editor \in {"idle", "waiting", "ended"}
  /\ poll \in {"idle", "sent", "204", "200", "404", "error"}
  /\ saved \in BOOLEAN
  /\ endReason \in {"none", "saved", "user", "clock", "pairingEnded", "pollFailed"}
  /\ deleting \in BOOLEAN
  /\ clock \in {"same", "changed"}
  /\ phone \in {"off", "ready", "uploading", "retry", "sent", "ended"}
  /\ upload \in {"none", "arrived", "reading", "204", "404"}

Init ==
  /\ transport \in {"usb", "qr"}
  /\ pair = "none" /\ stored = "no"
  /\ editor = "idle" /\ poll = "idle" /\ saved = FALSE /\ endReason = "none" /\ deleting = FALSE
  /\ clock = "same"
  /\ phone = "off" /\ upload = "none"

\* Editor cleanup: setConnection idle -> effect cleanup -> abort() + release() -> DELETE.
EditorEnds(reason) ==
  /\ editor' = "ended" /\ endReason' = reason /\ deleting' = TRUE /\ poll' = "idle"

(* ---------------- editor ---------------- *)

\* createLink(): POST /pair -> createPair() adds the pair -> 201 -> setConnection waiting.
YouConnectPhone ==
  /\ editor = "idle" /\ pair = "none"
  /\ pair' = "open" /\ editor' = "waiting"
  /\ UNCHANGED <<transport, stored, poll, saved, endReason, deleting, clock, phone, upload>>

\* poll(): fetch(route) with the editor key.
EditorPolls ==
  /\ editor = "waiting" /\ poll = "idle"
  /\ poll' = "sent"
  /\ UNCHANGED <<transport, pair, stored, editor, saved, endReason, deleting, clock, phone, upload>>

\* middleware GET /pair: no pair -> 404; pair.take ? 200 : 204.
ServerAnswersPoll ==
  /\ poll = "sent"
  /\ poll' = IF pair # "open" THEN "404" ELSE IF stored = "live" THEN "200" ELSE "204"
  /\ UNCHANGED <<transport, pair, stored, editor, saved, endReason, deleting, clock, phone, upload>>

\* fetch(route) rejects: connection reset, server restarting.
PollFailsInNetwork ==
  /\ "pollError" \in Faults
  /\ poll = "sent"
  /\ poll' = "error"
  /\ UNCHANGED <<transport, pair, stored, editor, saved, endReason, deleting, clock, phone, upload>>

\* poll() after the response, guarded by `if (!abort.signal.aborted)`.
EditorHandlesPoll ==
  /\ editor = "waiting"
  /\ poll \in {"204", "200", "404", "error"}
  /\ CASE poll = "204" -> poll' = "idle" /\ UNCHANGED <<editor, saved, endReason, deleting>>
       [] poll = "200" /\ clock = "same" -> saved' = TRUE /\ EditorEnds("saved")
       [] poll = "200" /\ clock = "changed" -> UNCHANGED saved /\ EditorEnds("clock")
       [] poll = "404" -> UNCHANGED saved /\ EditorEnds("pairingEnded")
       [] poll = "error" -> UNCHANGED saved /\ EditorEnds("pollFailed")
  /\ UNCHANGED <<transport, pair, stored, clock, phone, upload>>

\* cancel(), closing the Camera trajectory panel, or pagehide.
YouCancelOrClosePanel ==
  /\ editor = "waiting"
  /\ EditorEnds("user")
  /\ UNCHANGED <<transport, pair, stored, saved, clock, phone, upload>>

\* The shot's fps or duration changes while the phone records; acceptTake() then throws.
YouChangeShotClock ==
  /\ editor = "waiting" /\ clock = "same"
  /\ clock' = "changed"
  /\ UNCHANGED <<transport, pair, stored, editor, poll, saved, endReason, deleting, phone, upload>>

\* middleware DELETE /pair -> closePair(code, true).
ServerHandlesDelete ==
  /\ deleting
  /\ deleting' = FALSE
  /\ pair' = IF pair = "open" THEN "closed" ELSE pair
  /\ UNCHANGED <<transport, stored, editor, poll, saved, endReason, clock, phone, upload>>

(* ---------------- server-side endings ---------------- *)

\* setTimeout(() => closePair(code), 30 * 60_000).
PairExpires ==
  /\ "expiry" \in Faults /\ pair = "open"
  /\ pair' = "closed"
  /\ UNCHANGED <<transport, stored, editor, poll, saved, endReason, deleting, clock, phone, upload>>

\* launchTunnel(): cloudflared exits after it was ready -> onDisconnect -> closePair(code).
TunnelExits ==
  /\ "tunnel" \in Faults /\ transport = "qr" /\ pair = "open"
  /\ pair' = "closed"
  /\ UNCHANGED <<transport, stored, editor, poll, saved, endReason, deleting, clock, phone, upload>>

\* Vite restarts (a config dependency was saved): httpServer close -> closePairs(); the new plugin has no pairs.
DevServerRestarts ==
  /\ "restart" \in Faults /\ pair = "open"
  /\ pair' = "closed"
  /\ UNCHANGED <<transport, stored, editor, poll, saved, endReason, deleting, clock, phone, upload>>

(* ---------------- phone ---------------- *)

\* connect(): GET /take while the editor shows the link; 404 -> "This pairing ended."
PhoneOpensLink ==
  /\ phone = "off" /\ editor = "waiting"
  /\ phone' = IF pair = "open" THEN "ready" ELSE "ended"
  /\ UNCHANGED <<transport, pair, stored, editor, poll, saved, endReason, deleting, clock, upload>>

\* Start AR / Start camera, record, then uploadTake(): POST /take.
PhoneRecordsAndSends ==
  /\ phone = "ready" /\ upload = "none"
  /\ phone' = "uploading" /\ upload' = "arrived"
  /\ UNCHANGED <<transport, pair, stored, editor, poll, saved, endReason, deleting, clock>>

\* "Retry send".
PhoneRetries ==
  /\ phone = "retry" /\ upload = "none"
  /\ phone' = "uploading" /\ upload' = "arrived"
  /\ UNCHANGED <<transport, pair, stored, editor, poll, saved, endReason, deleting, clock>>

\* handlePhone(): no pair -> 404; pair.take -> 204; else await readJson(request).
ServerStartsTake ==
  /\ upload = "arrived"
  /\ upload' = IF pair # "open" THEN "404" ELSE IF stored # "no" THEN "204" ELSE "reading"
  /\ UNCHANGED <<transport, pair, stored, editor, poll, saved, endReason, deleting, clock, phone>>

\* After readJson: if (pairs.get(pair.code) !== pair) 404; pair.take ??= take; 204.
ServerFinishesTake ==
  /\ upload = "reading"
  /\ IF pair = "open"
       THEN /\ stored' = IF stored = "no" THEN "live" ELSE stored
            /\ upload' = "204"
       ELSE /\ upload' = "404"
            /\ UNCHANGED stored
  /\ UNCHANGED <<transport, pair, editor, poll, saved, endReason, deleting, clock, phone>>

\* The request or its response is lost; the phone shows "Retry send".
PhoneUploadLost ==
  /\ "phoneNetwork" \in Faults
  /\ phone = "uploading" /\ upload \in {"arrived", "reading", "204", "404"}
  /\ phone' = "retry" /\ upload' = "none"
  /\ UNCHANGED <<transport, pair, stored, editor, poll, saved, endReason, deleting, clock>>

\* uploadTake(): 404 -> "Pairing ended"; ok -> "Take sent".
PhoneGetsAnswer ==
  /\ phone = "uploading" /\ upload \in {"204", "404"}
  /\ phone' = IF upload = "204" THEN "sent" ELSE "ended"
  /\ upload' = "none"
  /\ UNCHANGED <<transport, pair, stored, editor, poll, saved, endReason, deleting, clock>>

\* Nothing left to happen: the editor stopped waiting and the phone shows a final screen.
Done ==
  /\ editor = "ended" /\ ~deleting /\ upload = "none" /\ phone \in {"off", "sent", "ended"}
  /\ UNCHANGED vars

Next ==
  \/ YouConnectPhone \/ EditorPolls \/ ServerAnswersPoll \/ PollFailsInNetwork \/ EditorHandlesPoll
  \/ YouCancelOrClosePanel \/ YouChangeShotClock \/ ServerHandlesDelete
  \/ PairExpires \/ TunnelExits \/ DevServerRestarts
  \/ PhoneOpensLink \/ PhoneRecordsAndSends \/ PhoneRetries \/ ServerStartsTake \/ ServerFinishesTake
  \/ PhoneUploadLost \/ PhoneGetsAnswer
  \/ Done

Spec == Init /\ [][Next]_vars

(* ---------------- rules ---------------- *)

\* "Take sent" on the phone means the take reaches the shot, unless the editor user
\* ended the pairing or changed the shot clock first. A closed pair can never deliver it.
TakeSentReachesEditor ==
  (phone = "sent" /\ pair = "closed") => (saved \/ endReason \in {"user", "clock"})

\* After you cancel or close the panel, no take lands in the shot.
NoTakeAfterYouCancel ==
  endReason = "user" => ~saved

\* The phone shows "Take sent" only for a take the server holds on a live pairing.
TakeSentOnlyForLivePairing ==
  phone = "sent" => stored = "live"
=============================================================================
