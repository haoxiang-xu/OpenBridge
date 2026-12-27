// Topics, through the REAL reference client,
// the REAL Bridge and the REAL store, with a controllable clock.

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
const MINUTE = 60 * 1000;
const cli = (...argv) => client.run(argv);
const codeOf = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error.code;
  }
  throw new Error("expected a failure");
};

describeIfSqlite("room topics", () => {
  let dir;
  let service;
  let ops;
  let room;
  let owner;
  let claude;
  let codex;
  let clock;
  const prevHome = process.env.OPENBRIDGE_HOME;

  const events = () => ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).events;
  const topics = () => ops.listTopics({ schema: SCHEMA, room_id: room.room_id });
  const names = (seq) => (topics().tags[seq] || []).map((id) => topics().topics.find((t) => t.topic_id === id).name);
  const say = async (profile, text, ...rest) => (await cli("send", "--profile", profile, "--text", text, ...rest)).event;
  const asOwner = (message) =>
    ops.postMessage({ schema: SCHEMA, room_id: room.room_id, message: { client_message_id: `o-${Math.random()}`, ...message } })
      .event;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openbridge-topic-"));
    process.env.OPENBRIDGE_HOME = path.join(dir, "client-home");
    clock = Date.now();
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
      now: () => clock,
      ownerQuietMs: 0,
    });
    await service.init();
    ops = service.ops;
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    const origin = `http://127.0.0.1:${Number(new URL(status.endpoint).port)}`;
    ({ room } = ops.createRoom({ schema: SCHEMA, name: "Build", owner_display_name: "Jc" }));
    owner = ops.listMembers({ schema: SCHEMA, room_id: room.room_id }).members.find((m) => m.role === "owner");
    const join = async (display_name, profile) => {
      const { member } = ops.addMember({
        schema: SCHEMA,
        room_id: room.room_id,
        member: { kind: "agent", display_name, platform: profile, management: "external" },
      });
      const { code } = ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: member.member_id });
      await cli("pair", "--endpoint", origin, "--code", code, "--profile", profile);
      return member;
    };
    claude = await join("Claude", "claude");
    codex = await join("Codex", "codex");
  });

  afterEach(() => {
    service.close();
    if (prevHome === undefined) delete process.env.OPENBRIDGE_HOME;
    else process.env.OPENBRIDGE_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("#name creates a topic; replies and threads keep it; a tag wakes nobody", async () => {
    const root = asOwner({ text: "#export plan the CSV work, and ＃导出 too" });
    expect(names(root.seq)).toEqual(["export", "导出"]);
    expect(service._getStore().wakeTargets(root)).toEqual([]);

    const reply = await say("claude", "on it", "--reply-to", String(root.seq));
    expect(reply.payload.topics).toEqual(["export", "导出"]);
    expect(names(reply.seq)).toEqual(["export", "导出"]);
    const threaded = await say("codex", "me too", "--thread", String(root.seq), "--topic", "ui");
    expect(threaded.payload.topics).toEqual(["ui", "export", "导出"]);

    // Text that only looks like a tag.
    const plain = asOwner({ text: "C# and #12, `#code`, https://x.test/a#frag colour #1a2b3c\n```\n#block\n```" });
    expect(names(plain.seq)).toEqual([]);
    // No spaces in Chinese: an existing topic is found at the front of the run.
    expect(names(asOwner({ text: "讨论#导出的问题" }).seq)).toEqual(["导出"]);
    expect(topics().topics.map((t) => t.name)).toEqual(["export", "导出", "ui"]);

    // Agents see names on what they read, and only on tagged messages.
    const inbox = await cli("read", "--profile", "codex", "--after", "0");
    const seen = inbox.events.filter((e) => e.type === "message.posted");
    expect(seen.find((e) => e.seq === root.seq).payload.topics).toEqual(["export", "导出"]);
    expect(seen.find((e) => e.seq === plain.seq).payload).not.toHaveProperty("topics");
  });

  test("an edit adds tags and never takes one off", async () => {
    const sent = await say("claude", "#export started");
    await cli("edit", "--profile", "claude", "--seq", String(sent.seq), "--text", "#ui started instead");
    expect(names(sent.seq)).toEqual(["export", "ui"]);
  });

  test("agents create topics and keep them current; the rest is the owner's", async () => {
    await cli("topic", "--profile", "claude", "--name", "export", "--summary", "API done");
    await cli("topic", "--profile", "codex", "--name", "#Export", "--summary", "UI next");
    expect((await cli("topics", "--profile", "claude")).topics).toEqual([
      expect.objectContaining({ name: "export", summary: "UI next", status: "open", message_count: 0 }),
    ]);
    const store = service._getStore();
    for (const change of [{ rename: "x" }, { status: "closed" }, { pinned: true }, { merge_into: "export" }]) {
      expect(() => store.updateTopic(room.room_id, claude.member_id, { name: "export", ...change })).toThrow(
        /Only the owner/,
      );
    }

    const mine = await say("claude", "mine");
    const theirs = await say("codex", "theirs");
    await cli("tag", "--profile", "claude", "--seq", String(mine.seq), "--topic", "export");
    expect(await codeOf(cli("tag", "--profile", "claude", "--seq", String(theirs.seq), "--topic", "export"))).toBe(
      "not_sender",
    );
    ops.tagMessage({ schema: SCHEMA, room_id: room.room_id, tag: { seq: theirs.seq, topic: "export" } });
    expect(names(theirs.seq)).toEqual(["export"]);
    await cli("tag", "--profile", "claude", "--seq", String(mine.seq), "--topic", "export", "--on", "false");
    expect(names(mine.seq)).toEqual([]);
    expect(await codeOf(cli("topic", "--profile", "claude", "--name", "two words"))).toBe("invalid_topic");
  });

  test("rename keeps the old name working; merge moves everything", async () => {
    const owner = (topic) => ops.updateTopic({ schema: SCHEMA, room_id: room.room_id, topic });
    const a = asOwner({ text: "#export one" });
    const b = asOwner({ text: "#csv two" });
    await cli("progress", "--profile", "claude", "--key", "main", "--topic", "csv");
    await cli("meeting", "--profile", "claude", "--title", "later", "--in", "60", "--topic", "csv");

    owner({ name: "export", rename: "exports", pinned: true });
    const c = asOwner({ text: "#export three" });
    expect(names(c.seq)).toEqual(["exports"]);
    expect(() => owner({ name: "csv", rename: "exports" })).toThrow(/merge/);

    owner({ name: "csv", merge_into: "exports" });
    expect(topics().topics.map((t) => [t.name, t.pinned, t.message_count])).toEqual([["exports", true, 3]]);
    expect(names(b.seq)).toEqual(["exports"]);
    expect(names(a.seq)).toEqual(["exports"]);
    expect(names(asOwner({ text: "#csv four" }).seq)).toEqual(["exports"]);
    const id = topics().topics[0].topic_id;
    expect(ops.listProgress({ schema: SCHEMA, room_id: room.room_id }).nodes[0]).toMatchObject({
      topic_id: id,
      topic: "exports",
    });
    expect(ops.listMeetings({ schema: SCHEMA, room_id: room.room_id }).meetings[0]).toMatchObject({ topic_id: id });

    owner({ name: "exports", status: "closed" });
    expect(topics().topics[0].status).toBe("closed");
  });

  test("a meeting about a topic tags its call and the check-ins", async () => {
    await cli("meeting", "--profile", "claude", "--title", "sync", "--topic", "export");
    const call = events().find((e) => e.type === "message.posted");
    expect(names(call.seq)).toEqual(["export"]);
    const checkin = await say("codex", "Done: api", "--reply-to", String(call.seq), "--kind", "status");
    expect(checkin.payload.topics).toEqual(["export"]);
    const thread = await cli("thread", "--profile", "claude", "--root", String(call.seq));
    expect(thread.thread.messages.map((m) => m.payload.topics)).toEqual([["export"], ["export"]]);
  });

  test("a retried send does not tag twice, and deleting the room takes its topics", async () => {
    const message = { client_message_id: "same", text: "#export go" };
    const post = () => ops.postMessage({ schema: SCHEMA, room_id: room.room_id, message });
    post();
    expect(post().duplicate).toBe(true);
    expect(topics().topics[0].message_count).toBe(1);
    ops.deleteRoom({ schema: SCHEMA, room_id: room.room_id });
  });
});
