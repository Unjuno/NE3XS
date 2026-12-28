# NE3XS — WebRTC P2P Media Protocol

> **2026-12-28 reconciliation:** This document retains the legacy engineering reference and its safety/release gates. For current product scope and known implementation divergences, read [PRODUCT_BASELINE](PRODUCT_BASELINE-2026-12-27.md) and [SPEC_RECONCILIATION](SPEC_RECONCILIATION-2026-12-28.md). A legacy feature description is not authorization to revive it; unresolved safety/economy conflicts remain release blockers.

**Owner clarification, 2026-12-28.** P2P is a server-load optimization option. Evaluate usable delivery of images and audio, including offline-peer behavior and total server work. The WebRTC mechanics below describe that option. The independent zero-persistent-storage constraint and unverified release checks have no waiver.

**Governing Spec:** `docs/MASTER_SPEC.md` (Decisions #11, #19)  
**Core Rule:** **Zero server-side persistent media storage.** All images, files, voice clips, video clips, live audio/video calls, and screen shares travel **peer-to-peer over WebRTC** (`RTCDataChannel` / `MediaStream`) and are rolled out incrementally via **Feature Flags**.

---

## 1. Live-Session Scope & Feature Flag Staged Rollout Matrix

Because NE3XS text chat is asynchronous while WebRTC P2P requires direct peer connectivity, **P2P media transfer is live-session-only** (available only when both asker and responder are concurrently online on the same active prompt and explicitly accept the connection). Text responses always continue to function fully asynchronously even when a peer is offline or all media flags are `false`.

All media capabilities are engineered in the codebase from Day 1, independently gated by server-controlled feature flags (`GET /api/config/flags`):

| Feature Flag | Capability | Transport | Default at Launch |
|---|---|---|---|
| `FF_MEDIA_IMAGE_P2P` | Static images (PNG/JPEG/WebP/AVIF, max 10 MiB) | `RTCDataChannel` (chunked binary) | `false` (enable after PoC #5–#7 pass) |
| `FF_MEDIA_FILE_P2P` | Arbitrary files (max 10 MiB, allowlist/MIME check) | `RTCDataChannel` (chunked binary) | `false` |
| `FF_MEDIA_AUDIO_CLIP_P2P` | Recorded voice messages (Opus/WebM, max 10 MiB) | `RTCDataChannel` (chunked binary) | `false` |
| `FF_MEDIA_VIDEO_CLIP_P2P` | Recorded short video clips (WebM/MP4, max 10 MiB) | `RTCDataChannel` (chunked binary) | `false` |
| `FF_MEDIA_LIVE_AUDIO_CALL` | Real-time P2P voice call | `MediaStream` (DTLS-SRTP) | `false` |
| `FF_MEDIA_LIVE_VIDEO_CALL` | Real-time P2P video call | `MediaStream` (DTLS-SRTP) | `false` |
| `FF_MEDIA_SCREEN_SHARE` | Real-time P2P screen share (`getDisplayMedia`) | `MediaStream` (DTLS-SRTP) | `false` |

When any flag is `false`:
- UI hides/disables that media control cleanly.
- Server rejects signaling requests for disabled capabilities with `403 FEATURE_DISABLED`.

---

## 2. Signaling Architecture, Caps & Privacy Isolation

Because NE3XS uses **per-prompt ephemeral IDs**, WebRTC signaling NEVER exposes persistent `user_id`s:
1. Both peers must share an active `(prompt_id, assignment_id)` relationship verified by the server.
2. Peers negotiate using ephemeral `peer_session_id` (UUIDv4) tied to `(prompt_id, sender_alias, target_alias)`.
3. **Ephemeral Signaling Table & Abuse Caps:** `signaling_messages` stores SDP `offer`, `answer`, `ice_candidate`, and `hangup` payloads with a strict **60-second TTL**, hard **`16 KiB` JSON payload cap** (`octet_length(payload::text) <= 16384`), and **30 signals/minute** per-user rate limit (`rate_limit_buckets`).
4. **Transport Agnostic:** Signaling flows over WebSocket/SSE if supported, or automatically over `POST /api/rtc/signal` + `GET /api/sync/events` when running in HTTP polling fallback mode.
5. **Consent Gate:** A peer MUST explicitly click **"Accept Media / Connect P2P"** before `RTCPeerConnection` gathers ICE candidates or opens a channel, preventing unsolicited IP discovery or drive-by media floods.

---

## 3. IP Privacy Protection (`TURN-Only` Mode)

Standard WebRTC ICE gathering exchanges `host` and `srflx` (STUN) candidates, which can reveal a user's public IP address to the remote peer.
- **User Setting (`user_settings.webrtc_relay_only`):**
  - When enabled (`iceTransportPolicy: 'relay'`), the browser restricts ICE candidates strictly to **TURN relay candidates**, hiding both peers' real IP addresses from each other.
  - If `WEBRTC_TURN_URLS` is not configured on the server, the UI MUST display a clear, plain-language warning before the user accepts a P2P connection: *"Direct P2P connection may expose your IP address to the peer because TURN relay is currently unavailable."*
- **Ephemeral TURN Credentials:** Server generates short-lived HMAC-SHA1 TURN REST credentials (`ttl = 600s`) via `GET /api/rtc/ice-servers` using `WEBRTC_TURN_SHARED_SECRET`. Static TURN passwords are never shipped to browsers.

---

## 4. `RTCDataChannel` Binary Transfer Protocol

For images, files, audio clips, and video clips, peers open an ordered, reliable `RTCDataChannel` labeled `ne3xs-media-v1`:

### 4.1 Framing & Chunking
- **Max Payload Size:** `10 MiB` (`10,485,760` bytes) default (configurable via `WEBRTC_MAX_FILE_BYTES`).
- **Chunk Size:** `16 KiB` (`16,384` bytes) — safe across all WebRTC SCTP implementations without fragmentation errors.
- **Control Messages (JSON text frames):**
  1. `transfer_meta`: `{ type: "meta", transferId, kind: "image"|"file"|"audio_clip"|"video_clip", mimeType, fileName, totalBytes, totalChunks, sha256Hex }`
  2. `transfer_ack`: `{ type: "ack", transferId, status: "accepted"|"rejected"|"completed"|"hash_mismatch" }`
- **Binary Frames:** Each `ArrayBuffer` carries a `16-byte` binary header (`transferId` hash prefix + `uint32` chunk index) followed by up to `16,384` bytes of payload.

### 4.2 Backpressure & Integrity
- Sender MUST set `dataChannel.bufferedAmountLowThreshold = 262144` (256 KiB) and pause sending whenever `dataChannel.bufferedAmount > 1048576` (1 MiB), resuming on `onbufferedamountlow`.
- Receiver reassembles chunks in memory or directly into an **OPFS** temporary file, computes `crypto.subtle.digest('SHA-256', ...)`, and verifies exact match with `sha256Hex` before rendering or saving to local OPFS.
- **Sanitization:** Received images are decoded via `createImageBitmap` / `<img src="blob:...">` (allowed by `img-src 'self' blob:` CSP; never injecting raw SVG into DOM to prevent XSS). Received files are offered as sandboxed downloads (`download` attribute), never auto-executed.

---

## 5. Separated Report-Evidence Flow

Because the server stores zero P2P media, if a user receives abusive P2P media and submits a formal report (`POST /api/reports`):
1. The reporter's client may optionally attach a **single user-selected evidence snapshot** (capped at `2 MiB`, re-encoded JPEG/WebP or metadata hash) explicitly marked `user_submitted_evidence = true`.
2. That evidence is stored strictly isolated in `report_evidence` (not in chat tables), access-restricted to authorized moderators, and automatically purged once the report is resolved + statutory retention window (max 30 days).
3. If no evidence is attached, the report still records prompt metadata, ephemeral aliases, and timestamp for abuse pattern correlation.
