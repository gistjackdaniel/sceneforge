---------------------------- MODULE PhonePairing ----------------------------
(***************************************************************************)
(* How phone camera takes travel from the phone to the editor's shot.      *)
(*                                                                         *)
(*   editor   apps/editor/src/panels/stage/usePhoneSession.ts              *)
(*   server   apps/editor/server/mobileCamera.ts (+ mobileCameraRelay.ts)  *)
(*   phone    apps/editor/src/mobile-camera/main.ts + link.ts              *)
(*            apps/ios/SceneForgeCamera/PhoneTake.swift (legacy route)     *)
(*                                                                         *)
(* One session code, one phone, two takes shot one after the other. The    *)
(* server holds each take until the editor acknowledges it, and the web    *)
(* phone shows "received" only from a receipt that says so. Each action is *)
(* one step that runs without an await in between in the code it names.   *)
(* Time is not modeled: expiry and polls can fire between any two steps.   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANT Faults, \* subset of {"expiry", "tunnel", "restart", "pollError", "phoneNetwork", "repeatCommit"}
         Phone   \* "web": the phone page; "ios": the installed app on the legacy route (204 = "Take sent")

Takes == {1, 2}

VARIABLES
  transport, \* "usb" | "qr"
  session,   \* "none" | "open" | "closed"         sessions.get(code) on the server
  relay,     \* "up" | "lost"                      session.relay; lost = the QR tunnel exited
  held,      \* takes the server holds, unacknowledged  session.takes
  acked,     \* takes the editor acknowledged           session.received
  editor,    \* "idle" | "live" | "ended"          PhoneSession.kind
  endReason, \* "none" | "user" | "sessionGone"
  poll,      \* "idle" | "sent" | "answered" | "error" | "gone"   the editor's GET /pair
  seen,      \* pending ids in the last poll answer
  work,      \* takes of that answer the editor has not delivered yet
  commits,   \* how many times each take was put in the shot
  acking,    \* takes whose DELETE /pair/takes/<id> is in flight
  deleting,  \* the editor's DELETE /pair is in flight
  phone,     \* "off" | "ready" | "sending" | "received" | "unconfirmed" | "ended"
  cur,       \* the take the phone is on (0 = none yet)
  upload,    \* "none" | "arrived" | "reading" | "held" | "received" | "404"   POST /take and its answer
  receipt,   \* "none" | "sent" | "held" | "received" | "missing" | "404"     GET /take/<id> and its answer
  claimed,   \* ghost: takes the phone has shown as received ("Take sent" on iOS)
  everAcked, \* ghost: takes the server ever marked received
  atEnd      \* ghost: commits when you ended the session

vars == <<transport, session, relay, held, acked, editor, endReason, poll, seen, work, commits, acking, deleting,
          phone, cur, upload, receipt, claimed, everAcked, atEnd>>
editorVars == <<editor, endReason, poll, seen, work, commits, acking, deleting, atEnd>>
phoneVars == <<phone, cur, upload, receipt, claimed>>
serverVars == <<transport, session, relay, held, acked, everAcked>>

TypeOK ==
  /\ transport \in {"usb", "qr"}
  /\ session \in {"none", "open", "closed"}
  /\ relay \in {"up", "lost"}
  /\ held \subseteq Takes /\ acked \subseteq Takes /\ everAcked \subseteq Takes
  /\ editor \in {"idle", "live", "ended"}
  /\ endReason \in {"none", "user", "sessionGone"}
  /\ poll \in {"idle", "sent", "answered", "error", "gone"}
  /\ seen \subseteq Takes /\ work \subseteq Takes /\ acking \subseteq Takes
  /\ commits \in [Takes -> 0..2]
  /\ deleting \in BOOLEAN
  /\ phone \in {"off", "ready", "sending", "received", "unconfirmed", "ended"}
  /\ cur \in 0..2
  /\ upload \in {"none", "arrived", "reading", "held", "received", "404"}
  /\ receipt \in {"none", "sent", "held", "received", "missing", "404"}
  /\ claimed \subseteq Takes
  /\ atEnd \in [Takes -> 0..2]

Init ==
  /\ transport \in {"usb", "qr"}
  /\ session = "none" /\ relay = "up" /\ held = {} /\ acked = {} /\ everAcked = {}
  /\ editor = "idle" /\ endReason = "none" /\ poll = "idle" /\ seen = {} /\ work = {}
  /\ commits = [t \in Takes |-> 0] /\ acking = {} /\ deleting = FALSE
  /\ phone = "off" /\ cur = 0 /\ upload = "none" /\ receipt = "none" /\ claimed = {}
  /\ atEnd = [t \in Takes |-> 0]

\* The phone can reach the server: always over USB, over QR only while the tunnel runs.
Reachable == transport = "usb" \/ relay = "up"

(* ---------------- editor ---------------- *)

\* connect(): POST /pair streams its progress, then the pair -> live.
YouConnectPhone ==
  /\ editor = "idle" /\ session = "none"
  /\ session' = "open" /\ editor' = "live"
  /\ UNCHANGED <<transport, relay, held, acked, everAcked, endReason, poll, seen, work, commits, acking, deleting, atEnd>>
  /\ UNCHANGED phoneVars

\* poll(): GET /pair. The loop polls again only after it delivered and acknowledged the last answer.
EditorPolls ==
  /\ editor = "live" /\ poll = "idle" /\ work = {} /\ acking = {}
  /\ poll' = "sent"
  /\ UNCHANGED <<editor, endReason, seen, work, commits, acking, deleting, atEnd>>
  /\ UNCHANGED serverVars /\ UNCHANGED phoneVars

\* handleEditor GET: no session -> 404; else the complete held takes.
ServerAnswersPoll ==
  /\ poll = "sent"
  /\ IF session = "open" THEN poll' = "answered" /\ seen' = held ELSE poll' = "gone" /\ UNCHANGED seen
  /\ UNCHANGED <<editor, endReason, work, commits, acking, deleting, atEnd>>
  /\ UNCHANGED serverVars /\ UNCHANGED phoneVars

\* fetch(route) rejects. The loop catches it, counts a failed poll, and polls again.
PollFailsInNetwork ==
  /\ "pollError" \in Faults /\ poll = "sent"
  /\ poll' = "error"
  /\ UNCHANGED <<editor, endReason, seen, work, commits, acking, deleting, atEnd>>
  /\ UNCHANGED serverVars /\ UNCHANGED phoneVars

\* poll() after the answer, guarded by abort.signal.aborted. 404 ends the session; an error is retried.
EditorHandlesPoll ==
  /\ editor = "live" /\ poll \in {"answered", "error", "gone"}
  /\ CASE poll = "answered" -> work' = seen /\ poll' = "idle" /\ UNCHANGED <<editor, endReason>>
       [] poll = "error" -> poll' = "idle" /\ UNCHANGED <<work, editor, endReason>>
       [] poll = "gone" -> poll' = "idle" /\ editor' = "ended" /\ endReason' = "sessionGone" /\ UNCHANGED work
  /\ UNCHANGED <<seen, commits, acking, deleting, atEnd>>
  /\ UNCHANGED serverVars /\ UNCHANGED phoneVars

\* deliver(takeId): GET the take (404 unless held), commit it, then DELETE it as the acknowledgement.
\* Commit and the start of the DELETE run without an await between. applyShotCommand ignores a capture id
\* already in the shot; the "repeatCommit" fault removes that check to show why it is there.
EditorDelivers(t) ==
  /\ editor = "live" /\ t \in work /\ acking = {}
  /\ work' = work \ {t}
  /\ IF session = "open" /\ t \in held
       THEN /\ commits' = [commits EXCEPT ![t] = IF @ = 0 \/ ("repeatCommit" \in Faults /\ @ < 2) THEN @ + 1 ELSE @]
            /\ acking' = {t}
       ELSE UNCHANGED <<commits, acking>>
  /\ UNCHANGED <<editor, endReason, poll, seen, deleting, atEnd>>
  /\ UNCHANGED serverVars /\ UNCHANGED phoneVars

\* The GET of a take fails in the network: the loop drops the rest of this answer and polls again.
EditorFetchFails ==
  /\ "pollError" \in Faults /\ editor = "live" /\ work # {} /\ acking = {}
  /\ work' = {}
  /\ UNCHANGED <<editor, endReason, poll, seen, commits, acking, deleting, atEnd>>
  /\ UNCHANGED serverVars /\ UNCHANGED phoneVars

\* handleEditor DELETE /pair/takes/<id>: the take leaves the queue and its receipt says received.
ServerHandlesAck(t) ==
  /\ t \in acking
  /\ acking' = acking \ {t}
  /\ IF session = "open" /\ t \in held
       THEN held' = held \ {t} /\ acked' = acked \union {t} /\ everAcked' = everAcked \union {t}
       ELSE UNCHANGED <<held, acked, everAcked>>
  /\ UNCHANGED <<transport, session, relay>>
  /\ UNCHANGED <<editor, endReason, poll, seen, work, commits, deleting, atEnd>> /\ UNCHANGED phoneVars

\* The acknowledgement is lost before the server reads it. The next poll lists the take again.
AckLost(t) ==
  /\ "pollError" \in Faults /\ t \in acking
  /\ acking' = acking \ {t}
  /\ UNCHANGED <<editor, endReason, poll, seen, work, commits, deleting, atEnd>>
  /\ UNCHANGED serverVars /\ UNCHANGED phoneVars

\* end(): End session, or the page goes away. DELETE /pair; the poll effect aborts.
YouEndSession ==
  /\ editor = "live"
  /\ editor' = "ended" /\ endReason' = "user" /\ deleting' = TRUE /\ work' = {} /\ poll' = "idle"
  /\ atEnd' = commits
  /\ UNCHANGED <<seen, commits, acking>>
  /\ UNCHANGED serverVars /\ UNCHANGED phoneVars

\* handleEditor DELETE /pair -> closeSession(code, true). Unacknowledged takes go with it.
ServerHandlesDelete ==
  /\ deleting
  /\ deleting' = FALSE
  /\ session' = IF session = "open" THEN "closed" ELSE session
  /\ held' = {}
  /\ UNCHANGED <<transport, relay, acked, everAcked>>
  /\ UNCHANGED <<editor, endReason, poll, seen, work, commits, acking, atEnd>> /\ UNCHANGED phoneVars

(* ---------------- server-side events ---------------- *)

\* touch(): the idle timer closes a session only when it holds no take.
SessionExpires ==
  /\ "expiry" \in Faults /\ session = "open" /\ held = {}
  /\ session' = "closed"
  /\ UNCHANGED <<transport, relay, held, acked, everAcked>> /\ UNCHANGED editorVars /\ UNCHANGED phoneVars

\* launchTunnel(): cloudflared exits after it was ready -> onDisconnect marks the relay lost. The session stays.
TunnelExits ==
  /\ "tunnel" \in Faults /\ transport = "qr" /\ relay = "up" /\ session = "open"
  /\ relay' = "lost"
  /\ UNCHANGED <<transport, session, held, acked, everAcked>> /\ UNCHANGED editorVars /\ UNCHANGED phoneVars

\* Vite restarts: httpServer close -> closeSessions(); the new plugin has no sessions and no held takes.
DevServerRestarts ==
  /\ "restart" \in Faults /\ session = "open"
  /\ session' = "closed" /\ held' = {} /\ acked' = {}
  /\ UNCHANGED <<transport, relay, everAcked>> /\ UNCHANGED editorVars /\ UNCHANGED phoneVars

(* ---------------- phone ---------------- *)

\* connect(): GET /session while the editor shows the link; 404 -> "This pairing ended."
PhoneOpensLink ==
  /\ phone = "off" /\ editor = "live" /\ Reachable
  /\ phone' = IF session = "open" THEN "ready" ELSE "ended"
  /\ UNCHANGED <<cur, upload, receipt, claimed>> /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* Roll, record, cut (or the shot length cuts), then send(): POST /take with a new take id.
PhoneShoots ==
  /\ phone = "ready" /\ cur < 2 /\ upload = "none" /\ receipt = "none"
  /\ cur' = cur + 1 /\ phone' = "sending" /\ upload' = "arrived"
  /\ UNCHANGED <<receipt, claimed>> /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* "Retry" on an unconfirmed take: POST the same take id again.
PhoneRetries ==
  /\ Phone = "web" /\ phone = "unconfirmed" /\ upload = "none"
  /\ phone' = "sending" /\ upload' = "arrived" /\ receipt' = "none"
  /\ UNCHANGED <<cur, claimed>> /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* The iOS app's "Retry send" after a failed upload.
IOSRetries ==
  /\ Phone = "ios" /\ phone = "unconfirmed" /\ upload = "none"
  /\ phone' = "sending" /\ upload' = "arrived"
  /\ UNCHANGED <<cur, receipt, claimed>> /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* handlePhone POST /take: no session -> 404; else await the body.
ServerStartsTake ==
  /\ upload = "arrived" /\ Reachable
  /\ upload' = IF session # "open" THEN "404" ELSE "reading"
  /\ UNCHANGED <<phone, cur, receipt, claimed>> /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* After the body: if the session is gone, 404; holdTake() is idempotent by take id; the receipt says where it is.
ServerFinishesTake ==
  /\ upload = "reading"
  /\ IF session = "open"
       THEN /\ held' = IF cur \in held \union acked THEN held ELSE held \union {cur}
            /\ upload' = IF cur \in acked THEN "received" ELSE "held"
       ELSE /\ upload' = "404" /\ UNCHANGED held
  /\ UNCHANGED <<transport, session, relay, acked, everAcked>>
  /\ UNCHANGED <<phone, cur, receipt, claimed>> /\ UNCHANGED editorVars

\* The upload or its answer is lost (phone network, or the QR tunnel is gone). The take stays on the phone.
PhoneUploadLost ==
  /\ ("phoneNetwork" \in Faults \/ ~Reachable)
  /\ phone = "sending" /\ upload \in {"arrived", "reading", "held", "received", "404"}
  /\ phone' = "unconfirmed" /\ upload' = "none"
  /\ UNCHANGED <<cur, receipt, claimed>> /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* deliver(): the web phone polls its receipt after "held"; the iOS app reads a 204 as "Take sent".
PhoneGetsUploadAnswer ==
  /\ phone = "sending" /\ upload \in {"held", "received", "404"}
  /\ upload' = "none"
  /\ CASE upload = "404" -> phone' = "ended" /\ UNCHANGED <<receipt, claimed>>
       [] upload = "received" \/ Phone = "ios" -> phone' = "received" /\ claimed' = claimed \union {cur} /\ UNCHANGED receipt
       [] OTHER -> receipt' = "sent" /\ UNCHANGED <<phone, claimed>>
  /\ UNCHANGED cur /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* handlePhone GET /take/<id>: 404 without a session, 409 (missing) for an unknown take, else the receipt.
ServerAnswersReceipt ==
  /\ receipt = "sent" /\ Reachable
  /\ receipt' = IF session # "open" THEN "404" ELSE IF cur \in acked THEN "received" ELSE IF cur \in held THEN "held" ELSE "missing"
  /\ UNCHANGED <<phone, cur, upload, claimed>> /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* A receipt poll is lost. deliver() gives up and calls the take unconfirmed; watch() keeps polling.
PhoneReceiptLost ==
  /\ ("phoneNetwork" \in Faults \/ ~Reachable)
  /\ receipt \in {"sent", "held", "received", "missing", "404"}
  /\ receipt' = "sent"
  /\ phone' = IF phone = "sending" THEN "unconfirmed" ELSE phone
  /\ UNCHANGED <<cur, upload, claimed>> /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* The phone reads its receipt. Only "received" lets it say so. "held" keeps it waiting; the 8 s wait may run out.
PhoneGetsReceipt ==
  /\ phone \in {"sending", "unconfirmed"} /\ receipt \in {"held", "received", "missing", "404"}
  /\ CASE receipt = "received" -> phone' = "received" /\ claimed' = claimed \union {cur} /\ receipt' = "none"
       [] receipt = "held" -> phone' \in {phone, "unconfirmed"} /\ receipt' = "sent" /\ UNCHANGED claimed
       [] receipt = "missing" -> phone' = "unconfirmed" /\ receipt' = "none" /\ UNCHANGED claimed
       [] receipt = "404" -> phone' = "ended" /\ receipt' = "none" /\ UNCHANGED claimed
  /\ UNCHANGED <<cur, upload>> /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* After "received" the phone returns to ready for the next take.
PhoneBackToReady ==
  /\ phone = "received" /\ upload = "none" /\ receipt = "none" /\ cur < 2
  /\ phone' = "ready"
  /\ UNCHANGED <<cur, upload, receipt, claimed>> /\ UNCHANGED serverVars /\ UNCHANGED editorVars

\* Nothing left to happen.
Done ==
  /\ editor = "ended" /\ ~deleting /\ acking = {}
  /\ UNCHANGED vars

Next ==
  \/ YouConnectPhone \/ EditorPolls \/ ServerAnswersPoll \/ PollFailsInNetwork \/ EditorHandlesPoll
  \/ \E t \in Takes : EditorDelivers(t) \/ ServerHandlesAck(t) \/ AckLost(t)
  \/ EditorFetchFails \/ YouEndSession \/ ServerHandlesDelete
  \/ SessionExpires \/ TunnelExits \/ DevServerRestarts
  \/ PhoneOpensLink \/ PhoneShoots \/ PhoneRetries \/ IOSRetries \/ ServerStartsTake \/ ServerFinishesTake
  \/ PhoneUploadLost \/ PhoneGetsUploadAnswer \/ ServerAnswersReceipt \/ PhoneReceiptLost \/ PhoneGetsReceipt
  \/ PhoneBackToReady
  \/ Done

Spec == Init /\ [][Next]_vars

(* ---------------- rules ---------------- *)

\* A take the web phone showed as received is in the shot. The iOS app shows "Take sent" on a 204, which
\* only means "held": for it the rule is the old one. The take is in the shot or still held by an open
\* session, unless the user ended the session first.
TakeSentReachesEditor ==
  \A t \in claimed : commits[t] >= 1 \/ (Phone = "ios" /\ ((session = "open" /\ t \in held) \/ endReason = "user"))

\* The web phone says received only for a take the server marked received.
ReceivedOnlyAfterAck ==
  Phone = "web" => claimed \subseteq everAcked

\* The server marks a take received only after the editor put it in the shot.
AckOnlyAfterCommit ==
  \A t \in everAcked : commits[t] >= 1

\* A repeated poll or a lost acknowledgement never puts a take in the shot twice.
TakeLandsOnce ==
  \A t \in Takes : commits[t] <= 1

\* After you end the session, no take lands in the shot.
NoTakeAfterYouCancel ==
  endReason = "user" => commits = atEnd
=============================================================================
