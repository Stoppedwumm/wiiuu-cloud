import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { initializeApp } from "firebase/app";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
} from "firebase/auth";
import { GoogleButton } from "./GoogleButton.jsx";
import { signInGoogle, linkGoogle, authErrorMessage } from "./google-auth.js";
import "./style.css";
const config = await (await fetch("/api/config")).json();
const auth = getAuth(initializeApp(config));
async function api(url, method = "GET", body) {
  const token = await auth.currentUser?.getIdToken();
  const r = await fetch("/api" + url, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token || ""}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || "Request failed");
  return data;
}
function App() {
  const [user, setUser] = useState(undefined),
    [me, setMe] = useState(null),
    [games, setGames] = useState([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [tab, setTab] = useState("library"),
    [settings, setSettings] = useState(false),
    [saves, setSaves] = useState([]);
  const run = async (fn) => {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(authErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  async function refresh() {
    const [m, g, s] = await Promise.all([
      api("/me"),
      api("/games"),
      api("/saves"),
    ]);
    setMe(m);
    setGames(g);
    setSaves(s);
  }
  useEffect(
    () =>
      onAuthStateChanged(auth, (u) => {
        setUser(u);
        setMe(null);
      }),
    [],
  );
  useEffect(() => {
    if (!user?.emailVerified) return;
    run(refresh);
    const t = setInterval(
      () => refresh().catch((e) => setError(e.message)),
      10000,
    );
    return () => clearInterval(t);
  }, [user]);
  if (user === undefined)
    return <div className="loading">Connecting to WiiUU Cloud…</div>;
  if (!user) return <Auth error={error} run={run} busy={busy} />;
  if (!user.emailVerified)
    return (
      <main className="auth">
        <Brand />
        <h1>Check your inbox.</h1>
        <p>Verify {user.email} to start playing.</p>
        <button
          onClick={() =>
            run(async () => {
              await auth.currentUser.reload();
              await auth.currentUser.getIdToken(true);
              setUser({
                ...auth.currentUser,
                emailVerified: auth.currentUser.emailVerified,
              });
            })
          }
        >
          I verified my email
        </button>
        <button
          className="secondary"
          onClick={() => run(() => sendEmailVerification(auth.currentUser))}
        >
          Resend verification
        </button>
        <button className="quiet" onClick={() => signOut(auth)}>
          Sign out
        </button>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </main>
    );
  return (
    <>
      <header>
        <Brand />
        <nav>
          <button
            className={tab === "library" ? "active" : "quiet"}
            onClick={() => setTab("library")}
          >
            Library
          </button>
          {me?.admin && (
            <button
              className={tab === "admin" ? "active" : "quiet"}
              onClick={() => setTab("admin")}
            >
              Admin
            </button>
          )}
        </nav>
        <span className="account">{user.email}</span>
        <button className="secondary" onClick={() => setSettings(true)}>
          Settings
        </button>
        <button
          className="quiet"
          onClick={() =>
            run(async () => {
              await api("/sessions/current", "DELETE");
              await signOut(auth);
            })
          }
        >
          Sign out
        </button>
      </header>
      <main>
        {error && (
          <div role="alert" className="error">
            {error}
            <button className="quiet" onClick={() => setError("")}>
              Dismiss
            </button>
          </div>
        )}
        {me?.session && (
          <Player
            session={me.session}
            settings={me.settings}
            stop={() =>
              run(async () => {
                await api("/sessions/current", "DELETE");
                await refresh();
              })
            }
            busy={busy}
          />
        )}
        {tab === "library" ? (
          <>
            <div className="intro">
              <div className="eyebrow">YOUR CONSOLE. ANYWHERE.</div>
              <h1>
                Pick up where
                <br />
                you left off.
              </h1>
              <p>Your games and saves, ready on any screen.</p>
            </div>
            <div className="section-title">
              <h2>Your library</h2>
              <span>{games.length} games · One stream per account</span>
            </div>
            <div className="games">
              {games.map((g, i) => {
                const save = saves.find((s) => s.gameId === g.id);
                return (
                  <article
                    className="game"
                    key={g.id}
                    style={{ "--accent": g.accent }}
                  >
                    <div className="cover">
                      <span className="game-index">
                        {String(i + 1).padStart(2, "0")}
                      </span>
                      <div className="cover-title">{g.title}</div>
                      <span className="tag">CLOUD PLAY</span>
                    </div>
                    <div className="game-info">
                      <h3>{g.title}</h3>
                      <p>{g.description || "Ready for your next session."}</p>
                      <small>
                        {save
                          ? "Saved " + new Date(save.updatedAt).toLocaleString()
                          : "No cloud save yet"}
                      </small>
                      <div className="game-footer">
                        <span
                          className={g.capacity ? "available" : "unavailable"}
                        >
                          {g.capacity
                            ? `${g.capacity} slots available`
                            : "Host at capacity"}
                        </span>
                        <button
                          disabled={busy || !!me?.session || !g.capacity}
                          onClick={() =>
                            run(async () => {
                              await api("/sessions", "POST", { gameId: g.id });
                              await refresh();
                            })
                          }
                        >
                          Play
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
            {!games.length && (
              <div className="empty">
                <h3>Your library is waiting.</h3>
                <p>
                  An administrator can add installed games from the Admin
                  dashboard.
                </p>
              </div>
            )}
          </>
        ) : (
          <Admin run={run} busy={busy} />
        )}
      </main>
      {settings && me && (
        <Settings
          value={me.settings}
          user={user}
          linkGoogle={async () => {
            const result = await linkGoogle(auth);
            await result.user.getIdToken(true);
            setUser({ ...result.user });
          }}
          close={() => setSettings(false)}
          save={(s) =>
            run(async () => {
              const value = await api("/settings", "PUT", s);
              setMe({ ...me, settings: value });
              setSettings(false);
            })
          }
          busy={busy}
        />
      )}
      <footer>
        WiiUU Cloud <span>Saves travel with you.</span>
      </footer>
    </>
  );
}
function Brand() {
  return (
    <div className="brand">
      <span className="brand-icon">W</span>
      <strong>
        WiiUU<span>Cloud</span>
      </strong>
    </div>
  );
}
function Auth({ error, run, busy }) {
  const [register, setRegister] = useState(false),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [notice, setNotice] = useState("");
  return (
    <div className="auth-layout">
      <div className="auth-art">
        <div className="eyebrow">WIIUU CLOUD</div>
        <h1>
          A little less
          <br />
          hardware.
          <br />
          <em>A lot more play.</em>
        </h1>
        <p>Your library. Your progress. Wherever you are.</p>
        <div className="orb" />
      </div>
      <main className="auth">
        <Brand />
        <h1>{register ? "Make yourself at home." : "Welcome back."}</h1>
        <p>
          {register
            ? "Create an account to keep your progress in sync."
            : "Sign in and get back to your next adventure."}
        </p>
        <GoogleButton
          disabled={busy}
          onClick={() => run(() => signInGoogle(auth))}
        />
        <div className="auth-divider">
          <span>or use email</span>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              if (register) {
                const c = await createUserWithEmailAndPassword(
                  auth,
                  email,
                  password,
                );
                await sendEmailVerification(c.user);
              } else await signInWithEmailAndPassword(auth, email, password);
            });
          }}
        >
          <label>
            Email
            <input
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete={register ? "new-password" : "current-password"}
              minLength={8}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <button disabled={busy}>
            {busy ? "Please wait…" : register ? "Create account" : "Sign in"}
          </button>
        </form>
        <button
          className="quiet"
          disabled={busy}
          onClick={() => setRegister(!register)}
        >
          {register
            ? "Already have an account? Sign in"
            : "New here? Create an account"}
        </button>
        <button
          className="quiet"
          onClick={() =>
            run(async () => {
              await sendPasswordResetEmail(auth, email);
              setNotice("If an account exists, a reset email is on its way.");
            })
          }
        >
          Forgot password?
        </button>
        {notice && <p role="status">{notice}</p>}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </main>
    </div>
  );
}
function Settings({ value, user, linkGoogle, close, save, busy }) {
  const [s, setS] = useState({ ...value });
  const [linking, setLinking] = useState(false);
  const [accountError, setAccountError] = useState("");
  const googleLinked = user?.providerData?.some(
    (provider) => provider.providerId === "google.com",
  );
  const set = (key, v) => setS({ ...s, [key]: v });
  return (
    <div className="modal-backdrop">
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Player settings"
      >
        <div className="section-title">
          <h2>Your preferences</h2>
          <button className="quiet" onClick={close}>
            Close
          </button>
        </div>
        <p>
          Preferences sync with your account. Language and region apply to your
          next session.
        </p>
        <label>
          Volume{" "}
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={s.volume}
            onChange={(e) => set("volume", +e.target.value)}
          />
        </label>
        <Check
          title="Mute audio"
          value={s.muted}
          change={(v) => set("muted", v)}
        />
        <label>
          Game language
          <select
            value={s.language}
            onChange={(e) => set("language", e.target.value)}
          >
            {[
              "AmericanEnglish",
              "BritishEnglish",
              "German",
              "French",
              "Spanish",
              "Italian",
              "Japanese",
              "Dutch",
              "Portuguese",
            ].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
        <label>
          Region
          <select
            value={s.region}
            onChange={(e) => set("region", e.target.value)}
          >
            {["Europe", "USA", "Japan"].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
        <label>
          Time zone
          <input
            value={s.timezone}
            onChange={(e) => set("timezone", e.target.value)}
          />
        </label>
        <label>
          Stick dead zone
          <input
            type="range"
            min="0.05"
            max="0.5"
            step="0.01"
            value={s.deadzone}
            onChange={(e) => set("deadzone", +e.target.value)}
          />
        </label>
        <Check
          title="Swap A / B"
          value={s.swapAB}
          change={(v) => set("swapAB", v)}
        />
        <Check
          title="Swap X / Y"
          value={s.swapXY}
          change={(v) => set("swapXY", v)}
        />
        <Check
          title="Show touch controls"
          value={s.showControls}
          change={(v) => set("showControls", v)}
        />
        <button disabled={busy || linking} onClick={() => save(s)}>
          Save preferences
        </button>
        <section
          className="account-settings"
          aria-label="Account sign-in methods"
        >
          <h3>Sign-in methods</h3>
          <p>
            Link Google to this account to keep your saves and preferences when
            signing in with either method.
          </p>
          {googleLinked ? (
            <p role="status">Google account connected</p>
          ) : (
            <GoogleButton
              disabled={busy || linking}
              onClick={async () => {
                setAccountError("");
                setLinking(true);
                try {
                  await linkGoogle();
                } catch (error) {
                  setAccountError(authErrorMessage(error));
                } finally {
                  setLinking(false);
                }
              }}
            >
              {linking ? "Connecting…" : "Link Google account"}
            </GoogleButton>
          )}
          {accountError && (
            <p className="error" role="alert">
              {accountError}
            </p>
          )}
        </section>
      </section>
    </div>
  );
}
function Check({ title, value, change }) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={!!value}
        onChange={(e) => change(e.target.checked)}
      />
      {title}
    </label>
  );
}
const keyboard = {
  KeyX: 0,
  KeyZ: 1,
  KeyV: 2,
  KeyC: 3,
  KeyE: 4,
  KeyU: 5,
  KeyQ: 6,
  KeyO: 7,
  Minus: 8,
  Enter: 9,
  KeyF: 10,
  KeyH: 11,
  ArrowUp: 12,
  ArrowDown: 13,
  ArrowLeft: 14,
  ArrowRight: 15,
};
function Player({ session, settings, stop, busy }) {
  const video = useRef(),
    box = useRef(),
    controls = useRef({ keys: new Set(), touch: new Set() }),
    settingRef = useRef(settings);
  const [message, setMessage] = useState("Connecting…"),
    [retry, setRetry] = useState(0),
    [audioBlocked, setAudioBlocked] = useState(false);
  settingRef.current = settings;
  useEffect(() => {
    if (video.current) {
      video.current.volume = settings.volume;
      video.current.muted = settings.muted;
    }
  }, [settings]);
  useEffect(() => {
    if (session.status !== "running") return;
    let ws,
      ms,
      sb,
      url,
      closed = false,
      failure = "",
      queue = [],
      queuedBytes = 0,
      frame,
      timer;
    const v = video.current;
    function append() {
      if (closed || !sb || sb.updating || !queue.length) return;
      try {
        const b = queue.shift();
        queuedBytes -= b.byteLength;
        sb.appendBuffer(b);
      } catch {
        failure = "Playback buffer failed. Reconnect to continue.";
        setMessage(failure);
        ws?.close();
      }
    }
    async function connect() {
      try {
        if (!window.MediaSource)
          throw new Error(
            "This browser needs MediaSource support. Try Chrome, Edge, or Safari on macOS.",
          );
        ms = new MediaSource();
        url = URL.createObjectURL(ms);
        v.src = url;
        const token = await auth.currentUser.getIdToken(true);
        if (closed) return;
        ws = new WebSocket(
          `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/play`,
        );
        ws.binaryType = "arraybuffer";
        ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token }));
        ws.onmessage = (e) => {
          if (typeof e.data === "string") {
            const m = JSON.parse(e.data);
            if (m.type === "error") {
              failure = m.message;
              setMessage(failure);
              return;
            }
            if (m.type === "ready") {
              const attach = () => {
                try {
                  if (!MediaSource.isTypeSupported(m.codec))
                    throw new Error("Unsupported H.264 / AAC playback");
                  sb = ms.addSourceBuffer(m.codec);
                  sb.addEventListener("updateend", () => {
                    if (closed) return;
                    const end = sb.buffered.length
                      ? sb.buffered.end(sb.buffered.length - 1)
                      : 0;
                    if (end - v.currentTime > 0.8)
                      v.currentTime = Math.max(0, end - 0.25);
                    if (
                      v.currentTime > 15 &&
                      sb.buffered.length &&
                      sb.buffered.start(0) < v.currentTime - 10
                    ) {
                      sb.remove(0, v.currentTime - 5);
                      return;
                    }
                    append();
                  });
                  append();
                  setMessage("Live · Cloud connection");
                  v.play().catch(() => setAudioBlocked(true));
                } catch (err) {
                  failure = err.message;
                  setMessage(failure);
                  ws.close();
                }
              };
              if (ms.readyState === "open") attach();
              else ms.addEventListener("sourceopen", attach, { once: true });
            }
          } else {
            queue.push(e.data);
            queuedBytes += e.data.byteLength;
            if (queuedBytes > 8 * 1024 * 1024) {
              setMessage("Connection is too slow. Reconnect to continue.");
              ws.close();
              return;
            }
            append();
          }
        };
        ws.onclose = (e) => {
          if (!closed)
            setMessage(
              failure || e.reason || "Disconnected. Reconnect to continue.",
            );
        };
        ws.onerror = () =>
          setMessage("Connection failed. Reconnect to continue.");
        timer = setInterval(() => {
          if (ws.readyState === 1) ws.send(JSON.stringify({ type: "ping" }));
        }, 15000);
        let previous = 0;
        function poll(now) {
          frame = requestAnimationFrame(poll);
          if (now - previous < 33 || ws.readyState !== 1 || document.hidden)
            return;
          previous = now;
          const buttons = Array(16).fill(false),
            axes = [0, 0, 0, 0],
            c = controls.current;
          for (const key of c.keys)
            if (keyboard[key] !== undefined) buttons[keyboard[key]] = true;
          for (const b of c.touch) buttons[b] = true;
          axes[0] = (c.keys.has("KeyD") ? 1 : 0) - (c.keys.has("KeyA") ? 1 : 0);
          axes[1] = (c.keys.has("KeyS") ? 1 : 0) - (c.keys.has("KeyW") ? 1 : 0);
          axes[2] = (c.keys.has("KeyL") ? 1 : 0) - (c.keys.has("KeyJ") ? 1 : 0);
          axes[3] = (c.keys.has("KeyK") ? 1 : 0) - (c.keys.has("KeyI") ? 1 : 0);
          const pad = Array.from(navigator.getGamepads?.() || []).find(
            (p) => p?.connected && p.mapping === "standard",
          );
          if (pad) {
            for (let i = 0; i < 16; i++)
              buttons[i] ||= !!pad.buttons[i]?.pressed;
            for (let i = 0; i < 4; i++) {
              const a = pad.axes[i] || 0;
              if (Math.abs(a) > settingRef.current.deadzone) axes[i] = a;
            }
          }
          if (settingRef.current.swapAB)
            [buttons[0], buttons[1]] = [buttons[1], buttons[0]];
          if (settingRef.current.swapXY)
            [buttons[2], buttons[3]] = [buttons[3], buttons[2]];
          ws.send(JSON.stringify({ type: "input", state: { buttons, axes } }));
        }
        frame = requestAnimationFrame(poll);
      } catch (e) {
        setMessage(e.message);
      }
    }
    connect();
    const down = (e) => {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextArea
      )
        return;
      if (
        keyboard[e.code] !== undefined ||
        [
          "KeyW",
          "KeyA",
          "KeyS",
          "KeyD",
          "KeyI",
          "KeyJ",
          "KeyK",
          "KeyL",
        ].includes(e.code)
      ) {
        e.preventDefault();
        controls.current.keys.add(e.code);
      }
    };
    const up = (e) => controls.current.keys.delete(e.code),
      clear = () => {
        controls.current.keys.clear();
        controls.current.touch.clear();
        if (ws?.readyState === 1)
          ws.send(
            JSON.stringify({
              type: "input",
              state: { buttons: Array(16).fill(false), axes: [0, 0, 0, 0] },
            }),
          );
      };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      closed = true;
      cancelAnimationFrame(frame);
      clearInterval(timer);
      clear();
      ws?.close();
      if (url) URL.revokeObjectURL(url);
      v.removeAttribute("src");
      v.load();
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [session.id, session.status, retry]);
  function touch(button, pressed) {
    if (pressed) controls.current.touch.add(button);
    else controls.current.touch.delete(button);
  }
  return (
    <section className="player" ref={box}>
      <div className="player-title">
        <div>
          <span className="eyebrow">NOW PLAYING</span>
          <h2>{session.title}</h2>
        </div>
        <div className="actions">
          <button
            className="secondary"
            onClick={() => {
              setMessage("Reconnecting…");
              setRetry(retry + 1);
            }}
          >
            Reconnect
          </button>
          <button
            className="secondary"
            onClick={() =>
              box.current
                .requestFullscreen?.()
                .catch(() => setMessage("Fullscreen is unavailable"))
            }
          >
            Fullscreen
          </button>
          <button className="danger" disabled={busy} onClick={stop}>
            {busy ? "Saving…" : "Save & exit"}
          </button>
        </div>
      </div>
      <div className="screen">
        <video ref={video} playsInline autoPlay muted={settings.muted} />
        {audioBlocked && (
          <button
            className="audio-unlock"
            onClick={() =>
              video.current.play().then(() => setAudioBlocked(false))
            }
          >
            Enable playback
          </button>
        )}
        {settings.showControls && (
          <div className="touch-controls">
            {[
              ["L", 4],
              ["ZL", 6],
              ["↑", 12],
              ["←", 14],
              ["↓", 13],
              ["→", 15],
              ["−", 8],
              ["+", 9],
              ["Y", 2],
              ["X", 3],
              ["B", 0],
              ["A", 1],
              ["R", 5],
              ["ZR", 7],
            ].map(([label, b]) => (
              <button
                key={b}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  touch(b, true);
                }}
                onPointerUp={() => touch(b, false)}
                onPointerCancel={() => touch(b, false)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="player-status">
        <span>
          {session.status === "running"
            ? message
            : session.status.replaceAll("_", " ")}
        </span>
        <span>
          Gamepad or keyboard · WASD / IJKL sticks · Z X C V actions · Enter
          start
        </span>
      </div>
      {session.syncError && <p className="error">{session.syncError}</p>}
    </section>
  );
}
const profileDefaults = {
  cpu: 4,
  ramMiB: 6144,
  width: 1280,
  fps: 60,
  bitrateKbps: 6000,
  resolutionScale: 1,
  graphicsBackend: "Vulkan",
  memoryManager: "HostMapped",
  docked: true,
  vsync: true,
  ptc: true,
  shaderCache: true,
  textureRecompression: false,
  expandRam: false,
};
const fields = {
  cpu: ["CPU cores", "number"],
  ramMiB: ["RAM (MiB)", "number"],
  width: ["Stream width", [1280, 1920]],
  fps: ["Frame rate", [30, 60]],
  bitrateKbps: ["Bitrate (kbps)", "number"],
  resolutionScale: ["Render scale", "number"],
  graphicsBackend: ["Graphics backend", ["Vulkan", "OpenGl"]],
  memoryManager: [
    "Memory manager",
    ["SoftwarePageTable", "HostMapped", "HostMappedUnsafe"],
  ],
  docked: ["Docked mode", "bool"],
  vsync: ["VSync", "bool"],
  ptc: ["Translation cache", "bool"],
  shaderCache: ["Shader cache", "bool"],
  textureRecompression: ["Texture recompression", "bool"],
  expandRam: ["Expand guest RAM", "bool"],
};
function ProfileForm({ value, onChange, overrides = false }) {
  return (
    <div className="form-grid">
      {Object.entries(fields).map(([k, [label, type]]) => {
        const enabled = !overrides || k in value,
          v = value[k] ?? profileDefaults[k];
        return (
          <div key={k} className="profile-field">
            {overrides && (
              <Check
                title="Override"
                value={enabled}
                change={(yes) => {
                  const next = { ...value };
                  if (yes) next[k] = profileDefaults[k];
                  else delete next[k];
                  onChange(next);
                }}
              />
            )}
            {type === "bool" ? (
              <Check
                title={label}
                value={v}
                change={(v) => enabled && onChange({ ...value, [k]: v })}
              />
            ) : (
              <label>
                {label}
                {Array.isArray(type) ? (
                  <select
                    disabled={!enabled}
                    value={v}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        [k]:
                          typeof profileDefaults[k] === "number"
                            ? +e.target.value
                            : e.target.value,
                      })
                    }
                  >
                    {type.map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    disabled={!enabled}
                    type="number"
                    step="any"
                    value={v}
                    onChange={(e) =>
                      onChange({ ...value, [k]: +e.target.value })
                    }
                  />
                )}
              </label>
            )}
          </div>
        );
      })}
    </div>
  );
}
function Admin({ run, busy }) {
  const [host, setHost] = useState(null),
    [policy, setPolicy] = useState(null),
    [games, setGames] = useState([]),
    [edit, setEdit] = useState(null),
    [gameId, setGameId] = useState("");
  async function refresh() {
    const [h, g] = await Promise.all([api("/admin/host"), api("/admin/games")]);
    setHost(h);
    setPolicy((p) => p || h.policy);
    setGames(g);
  }
  useEffect(() => {
    refresh().catch(() => {});
    const t = setInterval(() => refresh().catch(() => {}), 5000);
    return () => clearInterval(t);
  }, []);
  if (!host || !policy) return <p>Loading host telemetry…</p>;
  const set = (k, v) => setPolicy({ ...policy, [k]: v });
  return (
    <>
      <div className="section-title">
        <div>
          <span className="eyebrow">CONTROL ROOM</span>
          <h1>Host overview</h1>
        </div>
        <span>Updated {new Date(host.sample.at).toLocaleTimeString()}</span>
      </div>
      <div className="metrics">
        <Metric
          title="CPU"
          value={`${host.sample.cpuUsed.toFixed(1)} / ${host.sample.cpuTotal} cores`}
          ratio={host.sample.cpuUsed / host.sample.cpuTotal}
        />
        <Metric
          title="Memory"
          value={`${(host.sample.ramUsedMiB / 1024).toFixed(1)} / ${(host.sample.ramTotalMiB / 1024).toFixed(1)} GiB`}
          ratio={host.sample.ramUsedMiB / host.sample.ramTotalMiB}
        />
        <Metric
          title="Additional sessions"
          value={host.capacity.available}
          detail="At the default game profile"
        />
      </div>
      <section className="panel">
        <h2>Active sessions</h2>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {[
                  "Game / account",
                  "Status",
                  "CPU / reserved",
                  "RAM / reserved",
                  "Action",
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {host.sessions.map((s) => (
                <tr key={s.id}>
                  <td>
                    {s.title}
                    <small>{s.uid}</small>
                  </td>
                  <td>
                    {s.status}
                    {s.syncError && <small>{s.syncError}</small>}
                  </td>
                  <td>
                    {(s.usage?.cpu || 0).toFixed(2)} / {s.profile.cpu}
                  </td>
                  <td>
                    {Math.round(s.usage?.ramMiB || 0)} / {s.profile.ramMiB} MiB
                  </td>
                  <td>
                    <button
                      className="danger"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await api("/admin/sessions/" + s.id, "DELETE");
                          await refresh();
                        })
                      }
                    >
                      Stop & sync
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!host.sessions.length && <p>No sessions running.</p>}
      </section>
      <section className="panel">
        <h2>Admission & default execution profile</h2>
        <p>
          Capacity keeps full reservations and a safety margin. Profile changes
          apply to new sessions.
        </p>
        <div className="form-grid">
          <label>
            Host CPU budget
            <input
              type="number"
              step="0.5"
              value={policy.cpu}
              onChange={(e) => set("cpu", +e.target.value)}
            />
          </label>
          <label>
            Host RAM budget (MiB)
            <input
              type="number"
              value={policy.ramMiB}
              onChange={(e) => set("ramMiB", +e.target.value)}
            />
          </label>
          <label>
            Safety margin
            <input
              type="number"
              min="0.05"
              max="0.5"
              step="0.01"
              value={policy.headroom}
              onChange={(e) => set("headroom", +e.target.value)}
            />
          </label>
          <label>
            Maximum sessions
            <input
              type="number"
              value={policy.maxSessions}
              onChange={(e) => set("maxSessions", +e.target.value)}
            />
          </label>
          <Check
            title="Accept new sessions"
            value={policy.accepting}
            change={(v) => set("accepting", v)}
          />
        </div>
        <ProfileForm
          value={policy.defaults}
          onChange={(v) => set("defaults", v)}
        />
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              await api("/admin/policy", "PUT", policy);
              await refresh();
            })
          }
        >
          Save host policy
        </button>
      </section>
      <section className="panel">
        <div className="section-title">
          <h2>Game profiles</h2>
          <button
            onClick={() => {
              setGameId("");
              setEdit({
                title: "",
                description: "",
                rom: "",
                enabled: true,
                accent: "#8d7cff",
                overrides: {},
              });
            }}
          >
            Add game
          </button>
        </div>
        <div className="game-list">
          {games.map((g) => (
            <button
              className="secondary"
              key={g.id}
              onClick={() => {
                const { id, ...rest } = g;
                setGameId(id);
                setEdit(rest);
              }}
            >
              {g.title}
              {g.enabled ? "" : " (disabled)"}
            </button>
          ))}
        </div>
        {edit && (
          <div className="editor">
            <div className="form-grid">
              <label>
                Game ID
                <input
                  value={gameId}
                  onChange={(e) => setGameId(e.target.value)}
                />
              </label>
              <label>
                Title
                <input
                  value={edit.title}
                  onChange={(e) => setEdit({ ...edit, title: e.target.value })}
                />
              </label>
              <label>
                Installed ROM filename
                <input
                  placeholder="game.nsp"
                  value={edit.rom}
                  onChange={(e) => setEdit({ ...edit, rom: e.target.value })}
                />
              </label>
              <label>
                Accent
                <input
                  type="color"
                  value={edit.accent}
                  onChange={(e) => setEdit({ ...edit, accent: e.target.value })}
                />
              </label>
            </div>
            <label>
              Description
              <textarea
                value={edit.description}
                onChange={(e) =>
                  setEdit({ ...edit, description: e.target.value })
                }
              />
            </label>
            <Check
              title="Available to users"
              value={edit.enabled}
              change={(v) => setEdit({ ...edit, enabled: v })}
            />
            <h3>Per-game overrides</h3>
            <p>Unchecked fields inherit the host defaults.</p>
            <ProfileForm
              overrides
              value={edit.overrides}
              onChange={(overrides) => setEdit({ ...edit, overrides })}
            />
            <button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api(
                    "/admin/games/" + encodeURIComponent(gameId),
                    "PUT",
                    edit,
                  );
                  setEdit(null);
                  await refresh();
                })
              }
            >
              Save game
            </button>
          </div>
        )}
      </section>
    </>
  );
}
function Metric({ title, value, ratio, detail }) {
  return (
    <div className="metric">
      <span>{title}</span>
      <strong>{value}</strong>
      {ratio !== undefined && <progress value={ratio} max="1" />}
      {detail && <small>{detail}</small>}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
