// Team meetings, through the REAL reference client,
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

describeIfSqlite("team meetings", () => {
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
  const tick = () => service._getStore().tickMeetings();
  const meetings = () => ops.listMeetings({ schema: SCHEMA, room_id: room.room_id }).meetings;
  const posted = () => events().filter((e) => e.type === "message.posted");

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "openbridge-meet-"));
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

  test("a meeting @s the agents from no one, collects check-ins, syncs them and ends", async () => {
    const { meeting } = await cli("meeting", "--profile", "claude", "--title", "Sync", "--in", "10");
    expect(meeting).toMatchObject({ status: "scheduled", all_agents: true });
    tick();
    expect(posted()).toHaveLength(0);

    clock += 10 * MINUTE;
    tick();
    const [start] = posted();
    expect(start.sender_member_id).toBeNull();
    expect(start.payload.kind).toBe("meeting");
    // The organizer is woken too: the message is not its own.
    expect(start.payload.mentions.sort()).toEqual([claude.member_id, codex.member_id].sort());
    expect(service._getStore().wakeTargets(start).map((t) => t.member_id).sort()).toEqual(
      [claude.member_id, codex.member_id].sort(),
    );
    expect(meetings()[0]).toMatchObject({ status: "live", root_seq: start.seq, checked_in: [] });

    // A plain reply to the meeting message lands in its thread.
    const first = await cli("send", "--profile", "claude", "--reply-to", String(start.seq), "--kind", "status", "--text", "Done: api");
    expect(first.event.payload.thread_root).toBe(start.seq);
    tick();
    expect(meetings()[0]).toMatchObject({ status: "live", checked_in: [claude.member_id] });

    await cli("send", "--profile", "codex", "--reply-to", String(start.seq), "--kind", "status", "--text", "Next: ui");
    tick();
    const wrap = posted().at(-1);
    expect(wrap.payload).toMatchObject({
      kind: "meeting",
      thread_root: start.seq,
      meeting: { wrap: true, facilitator_member_id: claude.member_id },
    });
    expect(wrap.sender_member_id).toBeNull();
    expect(meetings()[0].status).toBe("ended");
    expect(events().at(-1)).toMatchObject({ type: "meeting.changed", payload: { status: "ended", missing: [] } });
    // Meeting events are not fed to agents.
    const inbox = await cli("read", "--profile", "codex", "--after", "0");
    expect(inbox.events.some((e) => e.type === "meeting.changed")).toBe(false);
  });

  test("time up: it ends with who is missing; a repeat schedules the next and skips missed ones", () => {
    ops.createMeeting({
      schema: SCHEMA,
      room_id: room.room_id,
      meeting: { title: "Standup", repeat_minutes: 30, duration_minutes: 5 },
    });
    expect(meetings().map((m) => m.status)).toEqual(["live", "scheduled"]);
    clock += 6 * MINUTE;
    tick();
    const ended = events().filter((e) => e.type === "meeting.changed" && e.payload.status === "ended");
    expect(ended[0].payload.missing.sort()).toEqual([claude.member_id, codex.member_id].sort());
    expect(posted()).toHaveLength(1); // nobody to sync: no second round

    // OpenBridge was off for five hours: one miss, then the next future slot.
    clock += 300 * MINUTE;
    tick();
    const all = meetings();
    expect(all.map((m) => m.status)).toEqual(["ended", "missed", "scheduled"]);
    expect(all[2].starts_at).toBeGreaterThan(clock);

    // Cancelling the scheduled one ends the series.
    ops.cancelMeeting({ schema: SCHEMA, room_id: room.room_id, meeting_id: all[2].meeting_id });
    clock += 120 * MINUTE;
    tick();
    expect(meetings().map((m) => m.status)).toEqual(["ended", "missed", "cancelled"]);
  });

  test("the owner controls what agents may schedule", async () => {
    expect(await codeOf(cli("meeting", "--profile", "claude", "--title", "x", "--repeat", "10"))).toBe("invalid_field");
    const { meeting } = await cli("meeting", "--profile", "claude", "--title", "mine", "--in", "60");
    expect(
      await codeOf(cli("meeting-cancel", "--profile", "codex", "--id", meeting.meeting_id)),
    ).toBe("not_organizer");
    for (let i = 0; i < 4; i += 1) await cli("meeting", "--profile", "claude", "--title", `m${i}`, "--in", "60");
    expect(await codeOf(cli("meeting", "--profile", "claude", "--title", "six", "--in", "60"))).toBe("meeting_limit");
    ops.setRoomSettings({ schema: SCHEMA, room_id: room.room_id, settings: { agent_meetings: false } });
    expect(await codeOf(cli("meeting", "--profile", "codex", "--title", "no"))).toBe("meetings_off");
    expect(owner.role).toBe("owner");
  });

  test("deleting the room takes its meetings", async () => {
    await cli("meeting", "--profile", "claude", "--title", "x", "--in", "5");
    ops.deleteRoom({ schema: SCHEMA, room_id: room.room_id });
    clock += 10 * MINUTE;
    expect(() => tick()).not.toThrow();
  });
});
