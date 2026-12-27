import { startOfWeek, weekBlocks } from "./room_calendar";
import { buildTranscript } from "./room_transcript";

test("a week places meetings by day, side by side when they overlap, and previews repeats", () => {
  const week = startOfWeek(new Date(2026, 11, 23, 12).getTime());
  const at = (day, hour, minute = 0) => new Date(2026, 11, 21 + day, hour, minute).getTime();
  const meeting = (id, starts_at, extra = {}) => ({
    meeting_id: id,
    starts_at,
    duration_minutes: 30,
    repeat_minutes: null,
    status: "scheduled",
    ...extra,
  });
  const days = weekBlocks(
    [meeting("a", at(0, 9)), meeting("b", at(0, 9, 15)), meeting("c", at(5, 10), { repeat_minutes: 1440 })],
    week,
  );
  expect(days[0].blocks.map((b) => [b.meeting.meeting_id, b.lane, b.lanes])).toEqual([
    ["a", 0, 2],
    ["b", 1, 2],
  ]);
  expect(days[5].blocks.map((b) => b.preview)).toEqual([false]);
  expect(days[6].blocks.map((b) => b.preview)).toEqual([true]);
});

test("a meeting reads as OpenBridge's card, with each reply as a check-in", () => {
  const members = [
    { member_id: "o", role: "owner", kind: "human", display_name: "Jc", status: "active" },
    { member_id: "c", role: "member", kind: "agent", display_name: "Claude", status: "active" },
  ];
  const posted = (seq, sender, payload) => ({
    type: "message.posted",
    seq,
    sender_member_id: sender,
    created_at: seq,
    payload: { mentions: [], ...payload },
  });
  const items = buildTranscript({
    members,
    events: [
      posted(1, null, { kind: "meeting", text: "@Claude Team meeting: Sync", meeting: { attendees: ["c"] } }),
      posted(2, "c", { kind: "status", text: "Done: api", thread_root: 1 }),
      posted(3, "o", { kind: "message", text: "thanks", thread_root: 1 }),
    ],
  });
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ kind: "meeting", senderName: "rooms.meeting.sender", meeting: { attendees: ["c"] } });
  expect(items[0].lanes.map((lane) => lane.memberId)).toEqual(["c"]);
  expect(items[0].thread.count).toBe(2);
});
