// Agent-defined progress, through the REAL reference client,
// the REAL Bridge and the REAL store.

const path = require("path");
const os = require("os");
const fs = require("fs");
const http = require("http");
const { spawn } = require("child_process");

let sqlite = null;
try {
  sqlite = require("node:sqlite");
} catch (_error) {
  sqlite = process.getBuiltinModule?.("node:sqlite") || null;
}
const describeIfSqlite = sqlite ? describe : describe.skip;

const { createRoomService } = require("../../main/services/room/service");
const client = require("../../../scripts/agent-bridge/openbridge-room.cjs");

const SCHEMA = "openbridge.room.v1";
const cli = (...argv) => client.run(argv);
const codeOf = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error.code;
  }
  throw new Error("expected a failure");
};

describeIfSqlite("agent progress", () => {
  let dir;
  let service;
  let ops;
  let room;
  const prevHome = process.env.OPENBRIDGE_HOME;

  const events = () => ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).events;
  const progress = () => ops.listProgress({ schema: SCHEMA, room_id: room.room_id });

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openbridge-progress-"));
    process.env.OPENBRIDGE_HOME = path.join(dir, "client-home");
    service = createRoomService({
      app: {
        getPath: () => dir,
        getAppPath: () => path.resolve(__dirname, "../../.."),
        getVersion: () => "0.0.0-test",
      },
      fs,
      path,
      sqlite,
      http,
      ownerQuietMs: 0,
    });
    await service.init();
    ops = service.ops;
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    const origin = `http://127.0.0.1:${Number(new URL(status.endpoint).port)}`;
    ({ room } = ops.createRoom({ schema: SCHEMA, name: "Build", owner_display_name: "Jc" }));
    const join = async (display_name, profile) => {
      const { member } = ops.addMember({
        schema: SCHEMA,
        room_id: room.room_id,
        member: { kind: "agent", display_name, platform: profile, management: "external" },
      });
      const { code } = ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: member.member_id });
      await cli("pair", "--endpoint", origin, "--code", code, "--profile", profile);
    };
    await join("Claude", "claude");
    await join("Codex", "codex");
  });

  afterEach(() => {
    service.close();
    if (prevHome === undefined) delete process.env.OPENBRIDGE_HOME;
    else process.env.OPENBRIDGE_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("a tree of progress nodes is upserted without touching the log", async () => {
    // A report is a sign of life (presence.changed), and nothing else.
    const logged = () => events().filter((e) => e.type !== "presence.changed").length;
    const before = logged();
    await cli("progress", "--profile", "claude", "--key", "tests", "--parent", "main", "--done", "1", "--total", "4");
    await cli("progress", "--profile", "claude", "--key", "main", "--title", "Export", "--html", "<b>hi</b>");
    await cli("progress", "--profile", "claude", "--key", "tests", "--percent", "50", "--note", "half");
    expect(logged()).toBe(before);
    expect(progress().nodes).toEqual([
      expect.objectContaining({ key: "tests", parent_key: "main", done: 50, total: 100, note: "half", title: "tests" }),
      expect.objectContaining({ key: "main", title: "Export", html: "<b>hi</b>", done: null, state: "working" }),
    ]);
    // Agents see the numbers, never each other's markup.
    const seen = await cli("progress-show", "--profile", "codex");
    expect(seen.nodes[1]).not.toHaveProperty("html");

    // The owner turns custom views off; the node stays.
    ops.setRoomSettings({ schema: SCHEMA, room_id: room.room_id, settings: { custom_views: false } });
    expect(progress().nodes[1]).not.toHaveProperty("html");

    // Removing a node takes its subtree.
    expect(await cli("progress", "--profile", "claude", "--key", "main", "--remove", "true")).toMatchObject({
      removed: 2,
    });
    expect(progress().nodes).toEqual([]);
  });

  test("progress refuses loops, half a count and other agents' rooms of markup", async () => {
    await cli("progress", "--profile", "claude", "--key", "a", "--parent", "b");
    expect(await codeOf(cli("progress", "--profile", "claude", "--key", "b", "--parent", "a"))).toBe("invalid_field");
    expect(await codeOf(cli("progress", "--profile", "claude", "--key", "c", "--done", "1"))).toBe("invalid_field");
    expect(await codeOf(cli("progress", "--profile", "claude", "--key", "c", "--done", "3", "--total", "2"))).toBe(
      "invalid_field",
    );
    expect(await codeOf(cli("progress", "--profile", "claude", "--key", "c", "--html", "x".repeat(17 * 1024)))).toBe(
      "payload_too_large",
    );
  });

  test("deleting the room takes its progress", async () => {
    await cli("progress", "--profile", "claude", "--key", "main");
    expect(() => ops.deleteRoom({ schema: SCHEMA, room_id: room.room_id })).not.toThrow();
  });

  test("the mcp subcommand serves report_progress over stdio", async () => {
    const child = spawn(
      process.execPath,
      [path.resolve(__dirname, "../../../scripts/agent-bridge/openbridge-room.cjs"), "mcp", "--profile", "claude",
        "--key", "sub", "--parent", "main"],
      { env: process.env, stdio: ["pipe", "pipe", "pipe"] },
    );
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "report_progress", arguments: { percent: 40 } } });
    child.stdin.end();
    await new Promise((resolve) => child.on("close", resolve));
    const replies = out.trim().split("\n").map((line) => JSON.parse(line));
    expect(replies.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(replies[1].result.tools.map((t) => t.name)).toContain("report_progress");
    expect(replies[2].result.isError).toBeUndefined();
    expect(progress().nodes).toEqual([expect.objectContaining({ key: "sub", parent_key: "main", done: 40 })]);
  });
});
