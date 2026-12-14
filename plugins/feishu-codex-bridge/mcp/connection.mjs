import path from "node:path";
import os from "node:os";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { byName, catalog } from "./catalog.mjs";
import {
  profileArgs,
  only,
  check,
  Problem,
  parse,
  runProcess,
  VERSION,
  failure,
} from "./runtime.mjs";
export const READ_SCOPES = [
  "docx:document:readonly",
  "sheets:spreadsheet:read",
];
export function selectScopes(args) {
  for (const key of ["commands", "scopes", "domains", "exclude"])
    if (args[key] !== undefined)
      check(
        Array.isArray(args[key]) &&
          args[key].length <= 128 &&
          args[key].every((k) => typeof k === "string"),
        "Use an array of strings for " + key,
      );
  const scopes = new Set(args.scopes || []);
  for (const name of args.commands || []) {
    const c = byName(name);
    check(c.identities?.includes("user"), "Not a user command: " + name);
    const s = c.scopes || {};
    const required = s.user || s.common || s.required || [];
    for (const sc of required) scopes.add(sc);
    if (s.alternatives?.length && !s.alternatives.some((x) => scopes.has(x))) {
      const one = s.alternatives.length === 1 ? s.alternatives[0] : undefined;
      check(
        one,
        "Choose one explicit scope from describe_feishu_command for " + name,
      );
      scopes.add(one);
    }
    check(
      required.length || s.alternatives?.length || scopes.size,
      "No unconditional scopes. Select an exact scope or domain.",
    );
  }
  const domains = [...new Set(args.domains || [])];
  check(
    domains.every(
      (n) =>
        catalog.domains.includes(n) ||
        (n === "all" && args.all_domains_confirmed === true),
    ),
    "Unknown domain or all domains not explicitly requested",
  );
  check(
    [...scopes, ...(args.exclude || [])].every((s) =>
      /^[a-zA-Z][\w.:-]{1,150}$/.test(s),
    ),
    "Invalid scope",
  );
  if (!scopes.size && !domains.length)
    READ_SCOPES.forEach((s) => scopes.add(s));
  const exclude = args.exclude || [];
  for (const k of exclude) scopes.delete(k);
  check(scopes.size || domains.length, "Empty authorization is not allowed.");
  return { scopes: [...scopes].sort(), domains: domains.sort(), exclude };
}
export function officialURL(value) {
  check(
    typeof value === "string" && value.length < 5000 && !/[\s\\]/.test(value),
    "Invalid authorization link",
  );
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new Problem("INVALID_URL", "Invalid authorization link");
  }
  check(
    u.protocol === "https:" &&
      !u.port &&
      !u.username &&
      !u.password &&
      /^(?:open|accounts|passport|applink|auth)\.(?:feishu\.cn|larksuite\.com|larkoffice\.com)$/.test(
        u.hostname,
      ),
    "Expected an official Feishu or Lark authentication host",
  );
  return value;
}
async function open(url) {
  const [exe, ...args] =
    process.platform === "darwin"
      ? ["/usr/bin/open", url]
      : process.platform === "win32"
        ? ["rundll32.exe", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  await runProcess(exe, args, { timeoutMs: 8000, hide: true });
}
export async function qr(invoke, url) {
  officialURL(url);
  const dir = await mkdtemp(path.join(os.tmpdir(), "feishu-qr-"));
  try {
    await invoke(["auth", "qrcode", url, "--output=scan.png", "--size=360"], {
      cwd: dir,
      hide: true,
      timeoutMs: 12000,
    });
    const data = await readFile(path.join(dir, "scan.png"));
    check(
      data.length > 40 && data.toString("ascii", 1, 4) === "PNG",
      "Invalid QR image",
    );
    return {
      type: "image",
      mimeType: "image/png",
      data: data.toString("base64"),
    };
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
function identity(v = {}) {
  return {
    available: v.available === true,
    status: v.status || "missing",
    verified: v.verified === true,
    token_status: v.tokenStatus,
  };
}
// The CLI owns tokens and refresh rotation. Read only its diagnostic envelope.
async function snapshot(invoke, profile, verify) {
  const raw = parse(
    (
      await invoke(
        [
          ...profileArgs(profile),
          "auth",
          "status",
          "--json",
          ...(verify ? ["--verify"] : []),
        ],
        { timeoutMs: 35000 },
      )
    ).stdout,
  );
  check(raw?.identities, "Unexpected auth status", "AUTH_STATUS_ERROR");
  return raw;
}

function renewable(user) {
  const access = Date.parse(user?.expiresAt);
  const refresh = Date.parse(user?.refreshExpiresAt);
  // v1.0.101 exposes refreshExpiresAt only when a refresh token was actually
  // issued. The offline_access scope alone is not proof.
  return {
    auto_refresh: Number.isFinite(refresh)
      ? refresh > Date.now() && user.available === true
      : Number.isFinite(access)
        ? false
        : null,
    expires_at: Number.isFinite(access) ? user.expiresAt : undefined,
    refresh_expires_at: Number.isFinite(refresh)
      ? user.refreshExpiresAt
      : undefined,
  };
}

export async function status(invoke, profile, verify = false) {
  let raw = await snapshot(invoke, profile, verify);
  const before = raw.identities.user;
  // auth status --verify may return the pre-refresh freshness fields after
  // successful verification. Recheck once, never resubmit a business request.
  const recheck =
    verify &&
    before?.verified === true &&
    (before.status === "needs_refresh" ||
      before.tokenStatus === "needs_refresh");
  if (recheck) {
    const updated = await snapshot(invoke, profile, true);
    check(
      raw.appId === updated.appId &&
        before.openId === updated.identities.user?.openId,
      "The active profile changed during renewal. Check the chosen profile.",
      "IDENTITY_CHANGED",
    );
    raw = updated;
  }
  const { user, bot } = raw.identities;
  const grants = [
    ...new Set(
      String(user?.scope || "")
        .split(/[,\s]+/)
        .filter(Boolean),
    ),
  ];
  return {
    identity: raw.identity,
    brand: raw.brand,
    verified: raw.verified === true,
    user: { ...identity(user), ...renewable(user), renewal_rechecked: recheck },
    bot: identity(bot),
    grants,
    business_scope_count: grants.filter((k) => k !== "offline_access").length,
  };
}

function scopeReview(selection, grants) {
  if (selection.domains.length) return {};
  const requested = new Set(
    selection.scopes.filter((k) => k !== "offline_access"),
  );
  const extra = grants.filter(
    (k) => k !== "offline_access" && !requested.has(k),
  ).length;
  return {
    requested_business_scope_count: requested.size,
    additional_business_scope_count: extra,
    ...(extra
      ? {
          scope_notice:
            "Feishu returned additional grants. Consent can accumulate across logins. Use only the permissions needed for the user request.",
        }
      : {}),
  };
}
export function connection({
  invoke,
  prepare,
  openBrowser = open,
  makeQR = (url) => qr(invoke, url),
  now = Date.now,
}) {
  let session,
    starting = false;
  function clear(s) {
    delete s.secret;
    delete s.url;
    delete s.qr;
    clearTimeout(s.timer);
  }
  function finish(s, phase, extra = {}) {
    if (!["cancelled", "expired", "failed", "ready"].includes(s.phase)) {
      s.phase = phase;
      s.result = extra;
      clear(s);
    }
  }
  function view(s) {
    return {
      session_id: s.id,
      phase: s.phase,
      identity: s.identity,
      profile: s.profile,
      requested: s.identity === "user" ? s.selection : undefined,
      cli: VERSION,
      ...s.result,
      ...(s.url
        ? {
            verification_url: s.url,
            _image: s.qr,
            browser_opened: s.browserOpened,
            expires_in: Math.max(0, Math.floor((s.expires - now()) / 1000)),
            next: "Show the exact link and QR image. Wait for the user to confirm the scan, then get_feishu_connection with user_completed=true. Do not start a second login.",
          }
        : {}),
    };
  }
  function expire(s) {
    if (s.expires && now() >= s.expires && pending(s)) {
      finish(s, "expired");
      s.controller.abort();
    }
  }
  function pending(s) {
    return ![
      "cancelled",
      "expired",
      "failed",
      "ready",
      "permissions_missing",
    ].includes(s.phase);
  }
  function arm(s, ms) {
    clearTimeout(s.timer);
    s.expires = now() + ms;
    s.timer = setTimeout(() => expire(s), ms + 10);
    s.timer.unref();
  }
  async function present(s, url, phase, ttl) {
    officialURL(url);
    const image = await makeQR(url);
    if (!pending(s)) return;
    s.url = url;
    s.qr = image;
    s.phase = phase;
    arm(s, ttl);
    s.browserOpened =
      s.browser &&
      (await openBrowser(url).then(
        () => true,
        () => false,
      ));
  }
  async function verify(s, after) {
    const a = await status(invoke, s.profile, true);
    const id = a[s.identity],
      missing = s.selection.scopes.filter((k) => !a.grants.includes(k));
    if (
      id.verified &&
      id.available &&
      id.status === "ready" &&
      (s.identity === "bot" ||
        (id.token_status === "valid" && a.identity === "user" && a.verified))
    ) {
      if (
        s.identity === "bot" ||
        (!missing.length && (!s.selection.domains.length || after))
      ) {
        finish(s, "ready", {
          verified: true,
          reused: !after,
          ...(s.identity === "user"
            ? {
                granted_count: a.grants.length,
                business_scope_count: a.business_scope_count,
                ...scopeReview(s.selection, a.grants),
                auto_refresh: id.auto_refresh,
                expires_at: id.expires_at,
                refresh_expires_at: id.refresh_expires_at,
                renewal_rechecked: id.renewal_rechecked,
              }
            : {}),
          ...s.warning,
        });
        return true;
      }
      if (after) {
        finish(s, "permissions_missing", {
          missing_scopes: missing,
          ...s.warning,
        });
        return true;
      }
    } else if (
      after ||
      s.identity === "bot" ||
      ["error", "verify_failed", "needs_refresh"].includes(id.status) ||
      id.token_status === "needs_refresh" ||
      id.renewal_rechecked
    ) {
      finish(s, "failed", {
        error: {
          code:
            id.status === "needs_refresh" || id.token_status === "needs_refresh"
              ? "RENEWAL_PENDING"
              : "IDENTITY_NOT_VERIFIED",
          status: id.status,
          identity: s.identity,
        },
      });
      return true;
    }
    return false;
  }
  async function beginLogin(s) {
    const { scopes, domains, exclude } = s.selection;
    const args = [
      ...profileArgs(s.profile),
      "auth",
      "login",
      "--no-wait",
      "--json",
    ];
    if (scopes.length) args.push("--scope=" + scopes.join(" "));
    if (domains.length) args.push("--domain=" + domains.join(","));
    if (exclude.length) args.push("--exclude=" + exclude.join(","));
    const res = parse(
      (
        await invoke(args, {
          hide: true,
          timeoutMs: 45000,
          signal: s.controller.signal,
        })
      ).stdout,
    );
    check(
      typeof res?.device_code === "string" && res.device_code.length > 0,
      "Authorization did not return a session",
      "LOGIN_FAILED",
    );
    if (!pending(s)) return;
    s.secret = res.device_code;
    await present(
      s,
      res.verification_url,
      "awaiting_user",
      Math.min(Math.max(1, Number(res.expires_in) || 600), 900) * 1000,
    );
  }
  function problem(s, e) {
    finish(s, "failed", { error: failure(e) });
  }
  async function configure(s) {
    s.phase = "preparing_app";
    let seen = false,
      show;
    const onStderr = (text) => {
      const link = text.match(/^\s*(https:\/\/\S+)\s*$/m)?.[1];
      if (!seen && link && text.includes(link + "\n")) {
        seen = true;
        show = present(s, link, "awaiting_app", 600000).catch((e) => {
          problem(s, e);
          s.controller.abort();
        });
      }
    };
    await invoke(
      [
        "config",
        "init",
        "--new",
        ...(s.profile ? ["--name=" + s.profile] : []),
      ],
      { onStderr, timeoutMs: 610000, signal: s.controller.signal, hide: true },
    );
    await show;
    if (!pending(s)) return;
    clear(s);
    s.phase = "checking";
    if (s.identity === "bot") await verify(s, true);
    else await beginLogin(s);
  }
  async function complete(s) {
    const secret = s.secret;
    clear(s);
    s.phase = "verifying";
    const args = [
      ...profileArgs(s.profile),
      "auth",
      "login",
      "--device-code=" + secret,
      "--json",
    ];
    const out = parse(
      (
        await invoke(args, {
          signal: s.controller.signal,
          timeoutMs: Math.max(10000, s.expires - now() + 5000),
          hide: true,
        })
      ).stdout,
    );
    if (!pending(s)) return;
    if (out?.refresh_token_issued === false)
      s.warning = { auto_refresh: false, warning: out.no_refresh_token };
    if (out?.missing?.length) {
      finish(s, "permissions_missing", { missing_scopes: out.missing });
      return;
    }
    await verify(s, true);
  }
  async function start(a) {
    only(a, [
      "profile",
      "identity",
      "commands",
      "scopes",
      "domains",
      "exclude",
      "all_domains_confirmed",
      "open_browser",
      "reauthorize",
      "setup_only",
    ]);
    const identity = a.identity ?? "user";
    check(["user", "bot"].includes(identity), "Invalid identity");
    profileArgs(a.profile);
    for (const k of [
      "open_browser",
      "reauthorize",
      "setup_only",
      "all_domains_confirmed",
    ])
      check(
        a[k] === undefined || typeof a[k] === "boolean",
        k + " must be boolean",
      );
    if (identity === "bot")
      check(
        !a.scopes && !a.commands && !a.domains && !a.reauthorize,
        "Bot permissions must be configured in the developer console",
      );
    const selection =
      identity === "user" ? selectScopes(a) : { scopes: [], domains: [] };
    const key = JSON.stringify([a.profile, identity, selection]);
    check(!starting, "Connection setup already in progress.", "BUSY");
    starting = true;
    try {
      await prepare();
      if (a.setup_only) return { phase: "installed", cli: VERSION };
      if (session) {
        expire(session);
        if (pending(session)) {
          check(
            key === session.key,
            "Another login is pending. Finish or cancel it first.",
            "BUSY",
          );
          return view(session);
        }
      }
      const s = (session = {
        id: randomUUID(),
        key,
        identity,
        profile: a.profile,
        selection,
        browser: a.open_browser !== false,
        phase: "checking",
        controller: new AbortController(),
      });
      try {
        const state = await status(invoke, s.profile);
        if (
          !a.reauthorize &&
          (state[identity].available ||
            state[identity].status === "needs_refresh" ||
            identity === "bot")
        ) {
          if (await verify(s, false)) return view(s);
        }
        check(
          identity === "user" &&
            !["error", "not_configured"].includes(state.user.status),
          "Cannot read the local user configuration. Check the keychain and profile.",
          "AUTH_STATUS_ERROR",
        );
        await beginLogin(s);
      } catch (e) {
        if (e.code === "NOT_CONFIGURED") {
          const profiles = parse((await invoke(["profile", "list"])).stdout);
          check(
            Array.isArray(profiles) && profiles.length === 0 && !a.profile,
            "Choose an existing profile or initialize the intended profile explicitly.",
            "PROFILE_REQUIRED",
          );
          configure(s).catch((err) => problem(s, err));
        } else {
          problem(s, e);
          throw e;
        }
      }
      return view(s);
    } catch (e) {
      if (session?.phase === "checking") problem(session, e);
      throw e;
    } finally {
      starting = false;
    }
  }
  async function call(tool, a) {
    if (tool === "connect_feishu") return start(a);
    only(
      a,
      tool === "get_feishu_connection"
        ? ["session_id", "user_completed", "reopen_browser"]
        : ["session_id"],
    );
    const s = session;
    check(
      s && a.session_id === s.id,
      "Unknown session. Check login status and start a fresh connection if needed.",
      "SESSION_NOT_FOUND",
    );
    expire(s);
    if (tool === "cancel_feishu_connection") {
      if (pending(s)) {
        finish(s, "cancelled");
        s.controller.abort();
      }
    } else if (s.phase === "awaiting_user" && a.user_completed === true)
      complete(s).catch((e) => problem(s, e));
    else if (a.reopen_browser === true && s.url)
      s.browserOpened = await openBrowser(s.url).then(
        () => true,
        () => false,
      );
    return view(s);
  }
  function close() {
    if (session && pending(session)) {
      finish(session, "cancelled");
      session.controller.abort();
    }
  }
  return { call, close };
}
