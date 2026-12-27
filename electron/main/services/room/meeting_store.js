// Team meetings: a time at which the agents of a room sync with each other.
//
// The owner schedules them from the room's calendar; agents schedule them
// themselves (unless the owner turned that off). When one starts, OpenBridge
// posts a meeting message that @s every attendee, so the waiters and the wake
// service that answer any @ bring them in. The meeting is that message's
// thread: each attendee checks in there. When all have (or time is up),
// OpenBridge asks them to read each other's check-ins, then ends the meeting.
//
// The meeting messages have NO sender. Their title and agenda may be an
// agent's words, so they must never read as something the owner said.

const { invalid, forbidden, notFound, conflict } = require("./errors");
const v = require("./validate");

const MEETING_STATUSES = Object.freeze(["scheduled", "live", "ended", "cancelled", "missed"]);
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MEETING_LIMITS = Object.freeze({
  TITLE_CHARS: 120,
  AGENDA_CHARS: 2000,
  DURATION_MIN: 5,
  DURATION_MAX: 240,
  DURATION_DEFAULT: 15,
  REPEAT_MAX: 7 * 24 * 60,
  /* Agents pay a model call per wake: what they schedule by themselves is
     bounded, so a long unattended run cannot loop on meetings. */
  REPEAT_MIN_OWNER: 5,
  REPEAT_MIN_AGENT: 30,
  AGENT_PENDING: 5,
  AGENT_PER_DAY: 12,
  AGENT_SERIES: 24,
});

const MEETING_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meetings (
  meeting_id          TEXT PRIMARY KEY,
  series_id           TEXT NOT NULL,
  room_id             TEXT NOT NULL,
  organizer_member_id TEXT NOT NULL,
  title               TEXT NOT NULL,
  agenda              TEXT,
  attendees           TEXT,
  starts_at           INTEGER NOT NULL,
  duration_min        INTEGER NOT NULL,
  repeat_min          INTEGER,
  occurrence          INTEGER NOT NULL,
  status              TEXT NOT NULL,
  root_seq            INTEGER,
  started_at          INTEGER,
  ended_at            INTEGER,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meetings_room ON meetings(room_id, starts_at);
`;

const createMeetingStore = ({
  db,
  now,
  newId,
  requireRoom,
  requireActiveMember,
  writeTx,
  appendEvent,
  getSettings,
  topics,
}) => {
  const activeMembers = (roomId) =>
    db.prepare("SELECT * FROM members WHERE room_id = ? AND status = 'active' ORDER BY created_at, member_id").all(roomId);
  const activeAgents = (roomId) => activeMembers(roomId).filter((m) => m.kind === "agent");

  /* Who is expected now. A meeting with no list is for every agent in the
     room, so one added later is in the next occurrence. */
  const attendeesOf = (row) => {
    const agents = activeAgents(row.room_id);
    if (!row.attendees) return agents;
    const named = new Set(JSON.parse(row.attendees));
    return agents.filter((m) => named.has(m.member_id));
  };

  const repliesIn = (roomId, rootSeq) =>
    db
      .prepare(
        `SELECT DISTINCT sender_member_id AS id FROM room_events
          WHERE room_id = ? AND type = 'message.posted' AND sender_member_id IS NOT NULL
            AND json_extract(payload, '$.thread_root') = ?`,
      )
      .all(roomId, rootSeq)
      .map((r) => r.id);

  const projection = (row) => {
    const expected = attendeesOf(row).map((m) => m.member_id);
    const replied = row.root_seq === null ? [] : repliesIn(row.room_id, row.root_seq);
    return {
      meeting_id: row.meeting_id,
      series_id: row.series_id,
      organizer_member_id: row.organizer_member_id,
      title: row.title,
      agenda: row.agenda,
      ...(row.topic_id ? { topic_id: row.topic_id, topic: topics.nameOfId(row.topic_id) } : {}),
      attendees: expected,
      all_agents: !row.attendees,
      checked_in: expected.filter((id) => replied.includes(id)),
      starts_at: row.starts_at,
      duration_minutes: row.duration_min,
      repeat_minutes: row.repeat_min,
      status: row.status,
      root_seq: row.root_seq,
      started_at: row.started_at,
      ended_at: row.ended_at,
    };
  };

  const meetingRow = (meetingId) => db.prepare("SELECT * FROM meetings WHERE meeting_id = ?").get(meetingId);

  const insert = (row) => {
    db.prepare(
      `INSERT INTO meetings(meeting_id, series_id, room_id, organizer_member_id, title, agenda, attendees,
         starts_at, duration_min, repeat_min, occurrence, status, root_seq, started_at, ended_at,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', NULL, NULL, NULL, ?, ?)`,
    ).run(
      row.meeting_id,
      row.series_id,
      row.room_id,
      row.organizer_member_id,
      row.title,
      row.agenda,
      row.attendees,
      row.starts_at,
      row.duration_min,
      row.repeat_min,
      row.occurrence,
      now(),
      now(),
    );
    db.prepare("UPDATE meetings SET topic_id = ? WHERE meeting_id = ?").run(row.topic_id ?? null, row.meeting_id);
  };

  const setStatus = (row, status, extra = {}) => {
    const next = { root_seq: row.root_seq, started_at: row.started_at, ended_at: row.ended_at, ...extra };
    db.prepare(
      "UPDATE meetings SET status = ?, root_seq = ?, started_at = ?, ended_at = ?, updated_at = ? WHERE meeting_id = ?",
    ).run(status, next.root_seq, next.started_at, next.ended_at, now(), row.meeting_id);
  };

  /* What the room's timeline says about a meeting. Agents never read these. */
  const announce = (row, status, extra = {}) =>
    appendEvent(row.room_id, {
      type: "meeting.changed",
      sender: null,
      payload: {
        meeting_id: row.meeting_id,
        status,
        title: row.title,
        organizer_member_id: row.organizer_member_id,
        starts_at: row.starts_at,
        ...extra,
      },
    });

  const listMeetings = (roomId) => {
    const room = requireRoom(roomId);
    const rows = db
      .prepare(
        `SELECT * FROM (SELECT * FROM meetings WHERE room_id = ? ORDER BY starts_at DESC LIMIT 500)
          ORDER BY starts_at ASC`,
      )
      .all(room.room_id);
    return { meetings: rows.map(projection), settings: getSettings(room.room_id) };
  };

  const createMeeting = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    v.closedObject(
      input,
      "meeting",
      ["title", "agenda", "starts_at", "in_minutes", "duration_minutes", "repeat_minutes", "attendees", "topic"],
      ["title"],
    );
    const isAgent = member.kind === "agent";
    if (isAgent && !getSettings(room.room_id).agent_meetings) {
      throw forbidden("meetings_off", "The owner does not let agents schedule meetings in this room");
    }
    const at = now();
    const title = v.text(input.title, "title", { maxChars: MEETING_LIMITS.TITLE_CHARS }).trim();
    const agenda =
      input.agenda === undefined || input.agenda === null || input.agenda === ""
        ? null
        : v.text(input.agenda, "agenda", { maxChars: MEETING_LIMITS.AGENDA_CHARS }).trim();
    if (input.starts_at !== undefined && input.in_minutes !== undefined) {
      throw invalid("invalid_field", "use starts_at or in_minutes, not both");
    }
    let startsAt = at;
    if (input.starts_at !== undefined) {
      startsAt = v.integer(input.starts_at, "starts_at", { min: 0 });
      if (startsAt < at - 5 * MINUTE_MS) throw invalid("invalid_field", "starts_at is in the past");
      if (startsAt > at + 366 * DAY_MS) throw invalid("invalid_field", "starts_at is more than a year away");
    } else if (input.in_minutes !== undefined) {
      startsAt = at + v.integer(input.in_minutes, "in_minutes", { min: 0, max: 30 * 24 * 60 }) * MINUTE_MS;
    }
    const duration =
      input.duration_minutes === undefined
        ? MEETING_LIMITS.DURATION_DEFAULT
        : v.integer(input.duration_minutes, "duration_minutes", {
            min: MEETING_LIMITS.DURATION_MIN,
            max: MEETING_LIMITS.DURATION_MAX,
          });
    const repeat =
      input.repeat_minutes === undefined || input.repeat_minutes === null
        ? null
        : v.integer(input.repeat_minutes, "repeat_minutes", {
            min: isAgent ? MEETING_LIMITS.REPEAT_MIN_AGENT : MEETING_LIMITS.REPEAT_MIN_OWNER,
            max: MEETING_LIMITS.REPEAT_MAX,
          });
    const agents = activeAgents(room.room_id);
    let attendees = null;
    if (input.attendees !== undefined && input.attendees !== null) {
      if (!Array.isArray(input.attendees) || input.attendees.length < 1 || input.attendees.length > v.LIMITS.MENTIONS) {
        throw invalid("invalid_field", `attendees must be an array of 1-${v.LIMITS.MENTIONS} member ids`);
      }
      const ids = [...new Set(input.attendees.map((each) => v.id(each, "member", "attendees[]")))];
      if (ids.some((each) => !agents.some((m) => m.member_id === each))) {
        throw invalid("invalid_field", "attendees must be agents in this room");
      }
      attendees = JSON.stringify(ids);
    }
    if (!agents.length) throw conflict("no_attendees", "A meeting needs at least one agent in the room");
    if (isAgent) {
      const count = (sql, ...args) => Number(db.prepare(sql).get(...args).n);
      const pending = count(
        "SELECT COUNT(*) AS n FROM meetings WHERE room_id = ? AND organizer_member_id = ? AND status = 'scheduled'",
        room.room_id,
        member.member_id,
      );
      const today = count(
        `SELECT COUNT(*) AS n FROM meetings WHERE room_id = ? AND organizer_member_id = ?
           AND occurrence = 1 AND created_at > ?`,
        room.room_id,
        member.member_id,
        at - DAY_MS,
      );
      if (pending >= MEETING_LIMITS.AGENT_PENDING || today >= MEETING_LIMITS.AGENT_PER_DAY) {
        throw conflict("meeting_limit", "Too many meetings from you: reuse or cancel one (meetings)");
      }
    }
    const meetingId = newId("mtg");
    writeTx(room.room_id, () => {
      const topicId =
        input.topic === undefined || input.topic === null || input.topic === ""
          ? null
          : topics.resolveId(room.room_id, member.member_id, input.topic);
      insert({
        topic_id: topicId,
        meeting_id: meetingId,
        series_id: meetingId,
        room_id: room.room_id,
        organizer_member_id: member.member_id,
        title,
        agenda,
        attendees,
        starts_at: startsAt,
        duration_min: duration,
        repeat_min: repeat,
        occurrence: 1,
      });
      announce(meetingRow(meetingId), "scheduled", { repeat_minutes: repeat });
    });
    if (startsAt <= at) start(meetingRow(meetingId));
    return { meeting: projection(meetingRow(meetingId)) };
  };

  /* Cancelling a scheduled meeting ends its series; cancelling a live one
     closes it now. The organizer or the owner may. */
  const cancelMeeting = (roomId, memberId, meetingId) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    const row = typeof meetingId === "string" ? meetingRow(meetingId) : null;
    if (!row || row.room_id !== room.room_id) throw notFound("meeting_not_found", "No such meeting in this room");
    if (member.role !== "owner" && member.member_id !== row.organizer_member_id) {
      throw forbidden("not_organizer", "Only the organizer or the owner can cancel a meeting");
    }
    if (row.status === "scheduled" || row.status === "live") {
      writeTx(room.room_id, () => {
        setStatus(row, row.status === "live" ? "ended" : "cancelled", { ended_at: now() });
        announce(row, "cancelled");
      });
    }
    return { meeting: projection(meetingRow(row.meeting_id)) };
  };

  const scheduleNext = (row) => {
    if (row.repeat_min === null) return;
    const organizer = db.prepare("SELECT kind FROM members WHERE member_id = ?").get(row.organizer_member_id);
    if (organizer?.kind === "agent" && row.occurrence >= MEETING_LIMITS.AGENT_SERIES) return;
    const step = row.repeat_min * MINUTE_MS;
    /* Occurrences missed while OpenBridge was closed are skipped, not run
       one after another. */
    let startsAt = row.starts_at + step;
    if (startsAt <= now()) startsAt += Math.ceil((now() - startsAt + 1) / step) * step;
    insert({ ...row, meeting_id: newId("mtg"), starts_at: startsAt, occurrence: row.occurrence + 1 });
  };

  const namesLine = (members) => members.map((m) => `@${m.display_name}`).join(" ");

  /* A meeting message: from no one, @ing whoever is expected. */
  const say = (row, { text, mentions, threadRoot = null, meeting }) => {
    const seq = appendEvent(row.room_id, {
      type: "message.posted",
      sender: null,
      payload: {
        kind: "meeting",
        text,
        reply_to: null,
        mentions,
        ...(threadRoot === null ? {} : { thread_root: threadRoot }),
        meeting,
      },
    });
    // The meeting's thread is about the meeting's topic.
    topics.tagSeq(row.room_id, seq, [row.topic_id]);
    return seq;
  };

  const start = (row) => {
    writeTx(row.room_id, () => {
      if (meetingRow(row.meeting_id)?.status !== "scheduled") return;
      const organizer = activeMembers(row.room_id).find((m) => m.member_id === row.organizer_member_id);
      const expected = attendeesOf(row);
      if (!organizer || !expected.length) {
        setStatus(row, "cancelled", { ended_at: now() });
        announce(row, "cancelled");
        return;
      }
      if (now() >= row.starts_at + row.duration_min * MINUTE_MS) {
        setStatus(row, "missed", { ended_at: now() });
        announce(row, "missed");
        scheduleNext(row);
        return;
      }
      const endsAt = now() + row.duration_min * MINUTE_MS;
      const rootSeq = say(row, {
        text: [
          `${namesLine(expected)} Team meeting: ${row.title}`,
          ...(row.agenda ? ["", row.agenda] : []),
          "",
          "Check in in this thread: done, next, blockers.",
        ].join("\n"),
        mentions: expected.map((m) => m.member_id),
        meeting: {
          meeting_id: row.meeting_id,
          organizer_member_id: row.organizer_member_id,
          attendees: expected.map((m) => m.member_id),
          duration_minutes: row.duration_min,
          ends_at: endsAt,
        },
      });
      setStatus(row, "live", { root_seq: rootSeq, started_at: now() });
      scheduleNext(row);
    });
  };

  const finish = (row) => {
    const expected = attendeesOf(row);
    const replied = repliesIn(row.room_id, row.root_seq);
    const present = expected.filter((m) => replied.includes(m.member_id));
    const missing = expected.filter((m) => !replied.includes(m.member_id));
    const due = now() >= (row.started_at || row.starts_at) + row.duration_min * MINUTE_MS;
    if (missing.length && !due) return;
    writeTx(row.room_id, () => {
      if (meetingRow(row.meeting_id)?.status !== "live") return;
      /* The sync itself: everyone who checked in is told to read the
         others. One person alone has nobody to read. */
      if (present.length >= 2) {
        const lead = present.find((m) => m.member_id === row.organizer_member_id) || present[0];
        say(row, {
          text: [
            `${namesLine(present)} All check-ins are in. Read this thread and adjust your plan to what the others said.`,
            `@${lead.display_name}: post a short recap here and @ the owner.`,
          ].join("\n"),
          mentions: present.map((m) => m.member_id),
          threadRoot: row.root_seq,
          meeting: { meeting_id: row.meeting_id, wrap: true, facilitator_member_id: lead.member_id },
        });
      }
      setStatus(row, "ended", { ended_at: now() });
      announce(row, "ended", {
        checked_in: present.map((m) => m.member_id),
        missing: missing.map((m) => m.member_id),
      });
    });
  };

  /* Start what is due, close what is complete. Safe to call at any time. */
  const tickMeetings = () => {
    const due = db
      .prepare("SELECT * FROM meetings WHERE status = 'scheduled' AND starts_at <= ? ORDER BY starts_at")
      .all(now());
    for (const row of due) start(row);
    for (const row of db.prepare("SELECT * FROM meetings WHERE status = 'live'").all()) finish(row);
  };

  return { listMeetings, createMeeting, cancelMeeting, tickMeetings };
};

module.exports = { createMeetingStore, MEETING_SCHEMA_SQL, MEETING_STATUSES, MEETING_LIMITS };
