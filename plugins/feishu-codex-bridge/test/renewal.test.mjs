import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { connection, READ_SCOPES, status } from "../mcp/connection.mjs";
import { bridgeStatus } from "../mcp/workspace.mjs";
import { TOOL_DEFINITIONS, handleMessage } from "../mcp/server.mjs";

function mock(snapshots) {
  const calls = [];
  const invoke = async (args) => {
    if (args[0] === "--version") return { stdout: "lark-cli version 1.0.101" };
    assert(
      args.includes("status") && !args.includes("login"),
      "No new QR flow should start",
    );
    calls.push(args);
    const next = snapshots.shift();
    assert(next, "No extra checks");
    const user = {
      openId: "private-user",
      available: true,
      status: "ready",
      verified: args.includes("--verify"),
      tokenStatus: "valid",
      expiresAt: "2090-01-01T00:30:00Z",
      refreshExpiresAt: "2090-01-08T00:00:00Z",
      scope: [...READ_SCOPES, "offline_access"].join(" "),
      ...next,
    };
    return {
      stdout: JSON.stringify({
        appId: "private-app",
        identity: "user",
        verified: user.verified,
        identities: { user, bot: {} },
      }),
    };
  };
  const flow = connection({
    invoke,
    prepare: async () => {},
    openBrowser: async () => assert.fail("Unexpected browser"),
  });
  return {
    calls,
    invoke,
    connect: () =>
      flow.call("connect_feishu", { identity: "user", profile: "work" }),
  };
}
const stale = { status: "needs_refresh", tokenStatus: "needs_refresh" };
test("renewal keeps the selected user without extra authorization or replay", async () => {
  const m = mock([stale, stale, {}]);
  const r = await m.connect();
  assert.equal(r.phase, "ready");
  assert(r.reused && r.verified && r.auto_refresh && r.renewal_rechecked);
  assert.equal(r.refresh_expires_at, "2090-01-08T00:00:00Z");
  assert.equal(m.calls.length, 3);
  assert(m.calls.every((args) => args[0] === "--profile=work"));
  assert.deepEqual(
    m.calls.map((args) => args.includes("--verify")),
    [false, true, true],
  );
  assert(!JSON.stringify(r).includes("private-"));
});
test("stale status after bounded recheck never triggers a fresh login", async () => {
  const m = mock([stale, stale, stale]);
  const r = await m.connect();
  assert.equal(r.phase, "failed");
  assert.equal(r.error.code, "RENEWAL_PENDING");
  assert.equal(m.calls.length, 3);
});
test("renewal refuses an identity switch", async () => {
  const m = mock([stale, stale, { openId: "different-user" }]);
  await assert.rejects(m.connect(), (e) => e.code === "IDENTITY_CHANGED");
});
test("offline_access is insufficient without an issued and unexpired refresh grant", async () => {
  for (const refreshExpiresAt of [undefined, "2000-01-01T00:00:00Z"]) {
    const m = mock([{ refreshExpiresAt }]);
    const r = await status(m.invoke, undefined, false);
    assert.equal(r.user.auto_refresh, false);
    assert.equal(r.user.verified, false);
    assert.equal(m.calls.length, 1);
  }
});
test("existing broader grants are reported separately from requested scopes", async () => {
  const m = mock([
    {},
    {
      scope: [
        ...READ_SCOPES,
        "offline_access",
        "test:extra",
        "test:extra",
      ].join(" "),
    },
  ]);
  const r = await m.connect();
  assert.equal(r.requested_business_scope_count, 2);
  assert.equal(r.business_scope_count, 3);
  assert.equal(r.additional_business_scope_count, 1);
  assert(r.scope_notice);
  assert(!JSON.stringify(r).includes("test:extra"));
});
test("offline status reports expiry without verification or identity details", async () => {
  const m = mock([stale]);
  const r = await bridgeStatus({}, m.invoke);
  assert(r.auth.user.auto_refresh);
  assert(!r.auth.user.renewal_rechecked);
  assert.equal(r.auth.user.status, "needs_refresh");
  assert.equal(m.calls.length, 1);
  assert.equal(r.auth.business_scope_count, 2);
  assert(!JSON.stringify(r).includes("private-"));
});
test("message diagnostics distinguish personal token scopes from bot availability", async () => {
  for (const [user, expected] of [
    [{ available: false }, null],
    [{ scope: "im:message" }, ["im:message.send_as_user"]],
    [{ scope: "im:message.send_as_user im:message" }, []],
  ]) {
    const m = mock([user]);
    const r = await bridgeStatus({ profile: "work", verify: true }, m.invoke);
    assert.deepEqual(r.message_send.user.missing_token_scopes, expected);
    assert.deepEqual(r.message_send.bot.required_scopes, [
      "im:message:send_as_bot",
    ]);
    assert.equal(r.message_send.bot.recipient_access, "not_checked");
    assert.equal(r.message_send.delivery_verified, false);
    assert.equal(m.calls.length, 1);
  }
});
test("plugin and composer resolve the same 512px mark, versions agree", async () => {
  const load = async (path) =>
    JSON.parse(await readFile(new URL("../" + path, import.meta.url), "utf8"));
  const meta = await load(".codex-plugin/plugin.json");
  assert.equal(meta.version, (await load("package.json")).version);
  const init = await handleMessage({
    id: 1,
    jsonrpc: "2.0",
    method: "initialize",
    params: {},
  });
  assert.equal(init.result.serverInfo.version, meta.version);
  assert.equal(meta.interface.composerIcon, meta.interface.logo);
  const asset = await readFile(
    new URL("../" + meta.interface.logo, import.meta.url),
  );
  assert.equal(asset.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.equal(asset.readUInt32BE(16), 512);
  assert.equal(asset.readUInt32BE(20), 512);
  assert.equal(TOOL_DEFINITIONS.length, 18);
});
