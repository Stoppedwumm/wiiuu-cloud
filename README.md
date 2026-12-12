# WiiUU Cloud

A self-hosted Switch game streaming platform with Firebase accounts, one active game per account, containerized Ryujinx headless sessions, PostgreSQL-backed saves, and a live host dashboard. The whole connection—including video, audio, and controls—works through a normal Cloudflare Tunnel.

## What is implemented

- Firebase Google sign-in, email/password signup, email verification, password reset, server-side ID token validation and revocation checks, and administrator custom claims. Existing users can link Google in Settings while retaining the same Firebase UID and saves.
- Browser library, persistent player preferences, keyboard, standard browser gamepads, touch buttons, audio volume/mute, fullscreen, and session reconnect.
- A dedicated Docker container for each game session with CPU/RAM limits, an unprivileged user, read-only root filesystem, dropped capabilities, and only the selected game mounted.
- Ryujinx's **headless SDL2 frontend** launches the selected game directly. There is no library window, emulator menu, desktop shell, arbitrary keyboard injection, or user-supplied launch arguments.
- User settings: volume, mute, language, region, time zone, dead zone, A/B and X/Y swapping, and touch controls. Execution options are accepted only by admin endpoints.
- Admin host budgets, admission toggle, maximum sessions, default execution settings, and per-game overrides for CPU, RAM, stream resolution/frame rate/bitrate, render scale, graphics backend, memory manager, docked mode, VSync and caches.
- Host CPU, available RAM, per-container consumption and reservations sampled every five seconds. The dashboard shows how many additional default-profile sessions fit; the library shows capacity for each game's actual profile.
- PostgreSQL transactions reserve host capacity and an account lock together, serialized with an advisory transaction lock. Concurrent requests cannot launch two streams for the same account or overbook the last slot. Only one player socket may view each session.
- Save files and account preferences are stored in PostgreSQL on your server. Compressed save archives use native BYTEA storage with SHA-256 verification; archive and metadata updates commit atomically. Unchanged saves retain their version.
- Save checkpoints every minute, final save on exit, disconnect cleanup after two minutes, startup reconciliation, and retained locks/local data when save sync or Docker cleanup fails.

## Architecture

```mermaid
flowchart TD
  B[Browser] -->|HTTPS and WSS| T[Cloudflare Tunnel]
  T --> A[Node API and player gateway]
  A -->|Verified identities| F[Firebase Auth]
  A -->|Locks, settings, save archives| D[Local PostgreSQL]
  A -->|Private authenticated WebSocket| W[Session container]
  W --> E[Ryujinx headless]
  W --> V[Xvfb, PulseAudio, FFmpeg]
```

The player receives H.264 baseline video and AAC audio in fragmented MP4 over WebSocket and plays it with MediaSource. Inputs travel back on the same connection. No ICE, UDP port forwarding, TURN service, or publicly reachable worker ports are needed. This deliberately prioritizes ordinary Cloudflare Tunnel compatibility; it has more buffering and TCP latency than a direct WebRTC connection. Actual latency depends on the network, browser and host encoder load.

## Requirements

Use an x86-64 Linux host with Docker Engine and Compose v2. A Vulkan-capable GPU and adequate CPU for software H.264 encoding are recommended. The headless emulator still renders to an X11 display; “headless” means no emulator management UI. This is not a GPU-free emulator.

Create a Firebase project with Email/Password and Google authentication. Firebase handles authentication only. Provide a service account able to use Firebase Authentication. PostgreSQL runs in the included Compose stack on your server with a persistent Docker volume. Do not put its JSON key in the repository. Browser Firebase configuration is public; the service account is private.

Games, firmware and console keys are supplied by the operator. They are never downloaded or included in this repository. Only add content you are authorized to host and provide to your users.

## Deploy

1. Clone the repository, copy `.env.example` to `.env`, and set your Firebase web application configuration, exact `PUBLIC_ORIGIN`, and host budgets. Use a stable `HOST_ID`; it identifies the controller's recovery records.

   ```sh
   cp .env.example .env
   mkdir -p secrets
   # Place your Firebase service-account JSON in secrets/firebase.json.
   chmod 600 secrets/firebase.json
   sudo mkdir -p /var/lib/wiiuu-cloud /srv/wiiuu/games /srv/wiiuu/keys /srv/wiiuu/firmware
   ```

2. Place game files directly inside `GAMES_DIR`. Put your `prod.keys` (and optional `title.keys`) directly inside `KEYS_DIR`. `FIRMWARE_DIR` accepts installed Ryujinx firmware (`bis/system`, a full data root, or `Contents`), or an extracted directory of firmware `.nca` files. One version subfolder, such as `/srv/wiiuu/firmware/Firmware 23.0.1`, is detected automatically. If multiple versions exist, set `FIRMWARE_DIR` to the specific version directory. ZIP files must be extracted first. Raw NCAs are arranged into Ryujinx's `Contents/registered/<NCA-ID>.nca/00` layout in a shared cache under `STATE_DIR/firmware`; originals are unchanged. Cache versions are immutable so running sessions retain their firmware when new files are supplied. This prepares the filesystem layout; firmware/key validity and version compatibility are still checked by the emulator. Only the resulting `Contents` directory is mounted read-only in each worker, leaving session system saves writable. Compose also mounts the source firmware directory read-only into the API for discovery/preparation. Key files are mounted individually, leaving emulator profile storage writable. Make these content directories readable by UID 1000 inside the session container.

3. Configure the GPU backend. For AMD/Intel, use `GPU_BACKEND=dri`, set `GPU_DEVICE` to your render node and `GPU_GID` to its numeric host group (`stat -c %g /dev/dri/renderD128`). For NVIDIA, use `GPU_BACKEND=nvidia` and follow the NVIDIA setup below. `GPU_BACKEND=none` explicitly disables GPU passthrough for a software-rendering smoke check.

4. Build the worker. Its Dockerfile builds a pinned source revision of Ryujinx's headless frontend using .NET 8, including its runtime. It does not depend on a discontinued binary download endpoint.

   ```sh
   docker build -t wiiuu-cloud-worker:local -f worker/Dockerfile worker
   ```

   The default source is `https://github.com/alula/Ryujinx.git`, revision `4930dced25c0d9ec33096b0f2601d262daa477bf`. The headless options were checked against this source. You can substitute a reviewed compatible fork with build arguments `EMULATOR_SOURCE` and `EMULATOR_REF`. CLI compatibility and game compatibility must be validated for that build; the platform does not claim that every Switch game will run. Upstream license and third-party notices remain in the worker's emulator directory.

5. Set `POSTGRES_PASSWORD` to a strong random hex string (`openssl rand -hex 32`). Compose passes the database credentials through PostgreSQL's native environment variables. The database is on the private Docker network with no published database port. Schema tables are created automatically when the API starts.

6. In Firebase Authentication settings, add the hostname of `PUBLIC_ORIGIN` to Authorized domains. Start the API:

   ```sh
   docker compose up -d --build api
   docker compose logs -f api
   ```

   `http://127.0.0.1:8080/api/health` reports readiness. The host's `/proc` is mounted read-only for memory availability; the API uses Docker stats for individual instances. The state directory must have the same absolute path on the host and in the API container because the controller creates bind mounts through the host's Docker socket.

## NVIDIA GPU setup on Ubuntu

First confirm that `nvidia-smi` works on the host. The platform uses the host driver through NVIDIA Container Toolkit; installing an NVIDIA kernel driver inside the worker image is not necessary. The driver libraries and device nodes are injected into new session containers, with `compute,utility,graphics,display` capabilities for Vulkan/OpenGL, X11 output and diagnostics.

For rootful Docker Engine managed by systemd on Ubuntu/Debian, run this reviewed helper from the repository root:

```sh
sudo apt install ca-certificates curl gnupg
sudo bash scripts/setup-nvidia-toolkit.sh
```

The helper adds NVIDIA's stable APT repository, installs Container Toolkit, merges the NVIDIA runtime entry into Docker's existing configuration, validates it, and reloads the daemon configuration. It runs a disposable `nvidia-smi` container to verify access. It does not reboot the host, restart Docker, restart the display manager, change the default runtime, or stop existing containers. A pre-existing `daemon.json` is backed up alongside the original before configuration is changed. The host driver must already be loaded successfully; the script does not change Secure Boot or install host GPU drivers.

If an older version of the helper already registered the runtime and then failed with `AMD CDI spec not found`, test the existing installation directly; no toolkit reinstall or daemon reload is needed:

```sh
sudo docker run --rm --runtime=nvidia \
  -e NVIDIA_VISIBLE_DEVICES=0 \
  -e NVIDIA_DRIVER_CAPABILITIES=compute,utility \
  ubuntu:24.04 nvidia-smi
```

Pull this fix and rebuild/recreate the API before launching a game, because older API images still send Engine GPU requests. The environment-variable selection is supported by NVIDIA Container Toolkit alongside its GPU CLI integration.

Docker supports reloading `runtimes` using SIGHUP. This is a Docker daemon configuration reload, not `systemctl daemon-reload`. If registration fails, the helper reports an error for investigation and does not fall back to restarting Docker. References: [NVIDIA toolkit installation](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html), [NVIDIA graphics capabilities](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/docker-specialized.html), [Docker configuration reload](https://docs.docker.com/reference/cli/dockerd/#configuration-reload-behavior).

Set these values in `.env`, replacing `NVIDIA_GPU_ID` with one GPU index or full GPU UUID from `nvidia-smi -L`:

```dotenv
GPU_BACKEND=nvidia
NVIDIA_GPU_ID=0
GPU_DEVICE=
GPU_GID=
```

The launcher selects exactly that NVIDIA GPU through `NVIDIA_VISIBLE_DEVICES` and uses the `nvidia` runtime explicitly. It omits Docker Engine `DeviceRequests` and CLI `--gpus`, avoiding the GPU/CDI provider selection path that can report `AMD CDI spec not found` on mixed-provider Docker installations. DRI settings are ignored in NVIDIA mode, so a hybrid laptop's AMD integrated GPU will not be passed through accidentally. The API checks runtime registration before admitting sessions. Multiple sessions can share the selected GPU; the existing CPU/RAM reservations and maximum-session limit still control admission. VRAM is not reserved or measured.

Rebuild the worker after pulling these changes, then test Vulkan access as the same unprivileged user used by sessions:

```sh
docker build -t wiiuu-cloud-worker:local -f worker/Dockerfile worker
docker run --rm --runtime=nvidia -e NVIDIA_VISIBLE_DEVICES=0 \
  --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges:true \
  --read-only --tmpfs /tmp:rw,size=64m,uid=1000,gid=1000,mode=0700 \
  -e XDG_RUNTIME_DIR=/tmp \
  -e NVIDIA_DRIVER_CAPABILITIES=compute,utility,graphics,display \
  -e __NV_PRIME_RENDER_OFFLOAD=1 -e __VK_LAYER_NV_optimus=NVIDIA_only \
  --entrypoint vulkaninfo wiiuu-cloud-worker:local --summary
```

Replace `NVIDIA_VISIBLE_DEVICES=0` when selecting a different GPU. The Vulkan device list must include your physical NVIDIA GPU; a software `llvmpipe` device alone is not sufficient. Headless `vulkaninfo` may also report that display/surface checks are unavailable. This check enumerates graphics support; it does not prove that a particular game runs correctly.

Save and exit active WiiUU sessions, then rebuild/recreate the API to load the new code and `.env`:

```sh
docker compose up -d --build api
```

Select **Vulkan** in the admin execution profile and launch a new game. These changes accelerate game rendering; the stream encoder remains software x264. NVIDIA GPU execution still needs verification on the deployment hardware, as ordinary CI has no GPU.

## Cloudflare Tunnel

Create a remotely managed Cloudflare Tunnel and put its connector token in `CLOUDFLARE_TUNNEL_TOKEN` in `.env`. Add a published application route:

| Field           | Value                                                  |
| --------------- | ------------------------------------------------------ |
| Public hostname | Your `PUBLIC_ORIGIN` hostname, e.g. `play.example.com` |
| Service type    | HTTP                                                   |
| Service URL     | `api:8080`                                             |
| Path            | Leave empty; route the whole hostname                  |

Compose sets `TRUST_PROXY=1` for the one origin-facing tunnel connector, so Express rate limits use the rightmost forwarded client address instead of grouping everyone under the connector IP. The API port remains bound to host loopback. Keep the origin private; direct public deployments must use `TRUST_PROXY=0`. Standalone `npm start` defaults to `0` unless configured. Other proxy chains can specify a hop count (0–10) or comma-separated trusted proxy IPs/subnets. Unconditional `true` is rejected. Recreate the API after changing `.env` proxy or firmware paths.

Then start the included connector:

```sh
docker compose --profile tunnel up -d
```

Keep WebSockets enabled for the hostname and avoid caching `/api/*`. The browser connects to `https://play.example.com` and `wss://play.example.com/api/play`. Do not expose port 9000 on workers. The Compose API port is bound only to host loopback; the connector reaches it through the private Docker network.

For an existing **host-installed** cloudflared connector, use `http://127.0.0.1:8080` as its service URL instead. For an existing Docker connector, attach it to the `wiiuu-cloud` network and use `http://api:8080`. All player traffic uses this one hostname. Cloudflare may restart long WebSocket connections; reconnect in the player to resume the existing game. Cloudflare network delivery terms and account limits still apply to video traffic.

If you use Cloudflare Access in front of this hostname, users must first complete Access authentication and then sign in to Firebase. Firebase remains the authority for game ownership of a session and admin privileges.

## Google sign-in

Enable **Google** in Firebase Console → Authentication → Sign-in method (or Sign-in providers), choose the project's support email if requested, and save. Under Authentication → Settings → Authorized domains, add the hostname of `PUBLIC_ORIGIN`, for example `play.stoppedwumm.net`. Keep `FIREBASE_AUTH_DOMAIN` set to the Firebase-provided `<project>.firebaseapp.com` domain unless you have explicitly set up a custom Firebase authentication handler.

The login and registration screens both show **Continue with Google**. The app uses Firebase's popup flow, so the existing Firebase handler works when the site is served through Cloudflare Tunnel; no OAuth reverse proxy or new environment variables are needed. Allow popups for the site if the browser blocks the account chooser. A verified Google account enters the same library as a verified email/password account, using the same backend Firebase ID-token checks.

Existing email/password users can sign in normally, open **Settings → Sign-in methods**, and choose **Link Google account**. Firebase links the provider to the current UID, so that UID's PostgreSQL saves, preferences, session limit and admin claims remain associated with the account. The app does not merge separate UIDs or transfer saves automatically. If Google is already attached to another account, the UI explains the conflict.

Google provider enablement is a Firebase project setting; deploying this repository does not enable it in your Firebase Console. No Google OAuth client secret belongs in `.env` or browser code. References: [Firebase Google sign-in](https://firebase.google.com/docs/auth/web/google-signin), [Firebase account linking](https://firebase.google.com/docs/auth/web/account-linking).

## First administrator and first game

Create an account through Google, or create and verify an email/password account through the site. Find its UID in Firebase Authentication. On a machine with Node 22+ and the service account configured:

```sh
npm ci
export GOOGLE_APPLICATION_CREDENTIALS="$PWD/secrets/firebase.json"
node scripts/admin.mjs FIREBASE_UID
```

Sign out and back in to refresh the administrator claim. Open **Admin** to check host/default budgets and customize per-game execution settings. Regular `.nsp`, `.xci`, and `.nro` files placed directly in `GAMES_DIR` (default `/srv/wiiuu/games`) are registered automatically at startup and when the library refreshes, and are available to every signed-in user. No per-user assignment or manual catalog entry is required. NSZ files must first be decompressed to NSP. Subdirectories, symlinks, hidden files and incomplete downloads are ignored. Filenames may contain spaces, brackets, parentheses, apostrophes and Unicode characters, such as `Mario Kart 8 Deluxe [0100152000022000][v0].nsp`; the displayed title has title-ID/version brackets removed. Copy downloads under a temporary extension and rename them when complete.

Existing game IDs, titles, disabled flags and overrides are preserved. Admin can still disable a game with **Available to users**. Missing files disappear from user libraries while their catalog entries and saves remain in PostgreSQL. Replacing a file under the same name restores its original entry. To rename a file, also update the existing entry's ROM filename in Admin before the next scan: game IDs key saves, so keep the ID stable.

The single-controller deployment is intentional: run **one API replica per host**, sharing a persistent state directory and stable `HOST_ID`. A filesystem lock prevents two controllers using that same directory. Firebase account locks work across hosts, but this release has no multi-host routing, host migration, or load balancer. Do not change host IDs or delete account locks to recover sessions; stop the old containers and complete save recovery first.

## Save lifecycle and recovery

Writable session data lives under `STATE_DIR/sessions/SESSION_ID`. The synchronized paths are `bis/user`, `bis/system/save`, and `system/Profiles.json`, including game saves and emulator profile identities. Firmware, keys, shader caches and execution settings are not included in user snapshots. PostgreSQL stores settings, game catalog entries, host policy, session records and account locks as JSONB records in `app_records`. Binary save archives and their metadata live in `saves`, keyed by Firebase UID and game ID.

Checkpoints briefly pause the emulator while creating the archive and resume it before committing the snapshot to PostgreSQL. This captures files on disk; it does not force the game to perform an in-game save or flush every guest buffer. On **Save & exit**, the controller asks the emulator to shut down, waits, stops/removes the container, uploads the final snapshot, and then releases the account lock. A crashed process may lose progress since its last in-game save.

If PostgreSQL is unavailable, the local data and account lock remain. The dashboard shows `sync_failed`; retry **Stop & sync** once service is restored. On controller restart, tracked containers are stopped and their saved files synchronized before new sessions are admitted. An untracked container blocks startup for manual reconciliation. Never run two controllers against the same physical capacity with separate state directories.

Snapshots are capped at 128 MiB compressed / 512 MiB extracted, and restore rejects links and path traversal. A changed snapshot atomically replaces its previous archive in the local database. Capacity reservations are retained during failed sync, so recovery cannot silently permit duplicate play or overwrite a pending save.

Back up both the PostgreSQL database and the persistent session state directory. A database-only backup captures the latest synced progress; local files may contain newer progress from running or failed-sync sessions. To make a consistent full backup, disable admission, stop/sync existing sessions, then back up both stores. For example:

```sh
docker compose exec -T db pg_dump -U wiiuu -d wiiuu -Fc > wiiuu-cloud.dump
# Restore into an empty database during maintenance:
# docker compose exec -T db pg_restore -U wiiuu -d wiiuu --clean --if-exists < wiiuu-cloud.dump
```

Keep the dump private because it contains user saves, preferences and session metadata. Do not remove the `database` volume when upgrading the app.

## Controls and current limits

- Standard browser gamepad layout, WASD for the left stick, IJKL for the right stick, Z/X/C/V for A/B/X/Y, E/Q and U/O for shoulders/triggers, arrows for the D-pad, Enter for Plus, minus for Minus, F/H for stick clicks.
- The isolated input bridge currently maps gamepad stick directions and triggers to the headless frontend's keyboard profile. **Analog magnitude, motion controls, rumble, multiple local players, and touch stick movement are not implemented.** Games requiring analog precision need a dedicated analog input adapter before use.
- Browser support requires H.264/AAC MediaSource playback. Desktop Chromium/Edge and compatible macOS Safari are the intended clients. Browsers without ordinary MediaSource support, including some iPhone versions, show an unsupported-playback message.
- Volume, mute and button swaps update locally immediately. Language, region, time zone and the worker's dead zone apply on the next launch. Per-game overrides and changed host defaults also apply on the next launch.
- The encoder is software x264 and consumes the session CPU budget. GPU utilization, VRAM and encoder hardware capacity are not measured; use conservative maximum-session limits after measuring real games.
- The admin dashboard manages profiles and catalog metadata. Content provisioning, firmware installation, and filesystem backups are operator tasks. There is no content uploader, billing, queue, entitlement store, or automatic game patch/update installer.

The controller has Docker socket access and is part of the trusted host administration boundary. Keep the Firebase service account and tunnel token private and run this on a dedicated host.

## Development and verification

```sh
npm ci
npm run check
# Use an isolated local TEST database, never your production database:
TEST_DATABASE_URL=postgresql://user:password@127.0.0.1:5432/wiiuu_test npm test
```

The ordinary suite tests capacity accounting, settings authorization boundaries, safe paths and save round trips, interrupted writes and unchanged-save deduplication. PostgreSQL integration tests exercise transaction rollback, binary snapshots, simultaneous same-user launches, contention for the final capacity slot, stale telemetry, Docker cleanup failure and failed-save recovery. Those tests use a fake container adapter; they do not launch a Switch game.

For frontend development, run the configured API on port 8080, then `npm run dev`. Vite proxies `/api` and player WebSockets to it; set `PUBLIC_ORIGIN` to the exact development origin. Use an isolated local PostgreSQL database and a Firebase development project with verified accounts. Set `DATABASE_URL` for the local API; Compose supplies PGHOST/PGUSER/PGPASSWORD automatically for container deployment.

CI runs syntax checks, frontend compilation and the unit/integration suites against a PostgreSQL service, validates Compose, builds the API and worker images, and checks the headless executable. A real hardware/game streaming test requires a provisioned Linux host with firmware, keys and a game.

The API handles Docker SIGTERM directly, stops accepting sessions, finishes active operations, stops workers and uploads saves before closing PostgreSQL. Cleanup has a 60-second deadline within Compose's 75-second stop grace period. A timeout or failed save sync leaves local session data and account locks for startup recovery rather than discarding them. The controller lock is retained for the lifetime of the Node process.

The worker build applies `worker/patches/default-user-profile.patch` to the pinned emulator source. That fork comments out creation/opening of its default local account; restoring those calls prevents `EnsureSaveData` from dereferencing a missing `LastOpenedUser` on fresh sessions. Existing profiles still load through the original restore path. The local emulator account belongs to the isolated session data and is synchronized with saves; Firebase continues to handle platform authentication. CI initializes a fresh account and reopens a restored non-default account using the compiled headless binary, without game content or console keys.
