// Agent-defined progress, and what the owner lets a room show.
//
// An agent (or any sub-agent working under its credential) keeps a small tree
// of progress nodes per room. A node is current state, not history: a report
// upserts it, nothing is appended to room_events, so reporting every few
// seconds wakes nobody, marks nothing unread and does not grow the log.
//
// The contract is deliberately small. Only `key` is required. What a node
// looks like is the agent's business (`html`); what the room can add up is
// the numbers and the state. The renderer draws `html` in a frame with no
// scripts and no network, and the owner can turn custom views off.

const { invalid, forbidden, conflict } = require("./errors");
const v = require("./validate");

const PROGRESS_STATES = Object.freeze(["working", "blocked", "done", "failed", "idle"]);
const PROGRESS_LIMITS = Object.freeze({
  NODES_PER_MEMBER: 32,
  TITLE_CHARS: 120,
  NOTE_CHARS: 200,
  HTML_BYTES: 16 * 1024,
  HEIGHT_MIN: 24,
  HEIGHT_MAX: 240,
  TOTAL: 100000,
});
const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

const PROGRESS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS progress_nodes (
  room_id    TEXT NOT NULL,
  member_id  TEXT NOT NULL,
  node_key   TEXT NOT NULL,
  parent_key TEXT,
  title      TEXT NOT NULL,
  state      TEXT NOT NULL,
  done       INTEGER,
  total      INTEGER,
  note       TEXT,
  html       TEXT,
  height     INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, member_id, node_key)
);

-- What the owner lets agents do in a room. A room without a row has the
-- defaults (both on).
CREATE TABLE IF NOT EXISTS room_settings (
  room_id        TEXT PRIMARY KEY,
  custom_views   INTEGER NOT NULL,
  agent_meetings INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
`;

const nodeKey = (value, name) => {
  if (typeof value !== "string" || !KEY_PATTERN.test(value)) {
    throw invalid("invalid_field", `${name} must be 1-64 chars of [A-Za-z0-9._:-]`);
  }
  return value;
};

const createProgressStore = ({ db, now, requireRoom, requireActiveMember, topics }) => {
  const getSettings = (roomId) => {
    const room = requireRoom(roomId);
    const row = db.prepare("SELECT * FROM room_settings WHERE room_id = ?").get(room.room_id);
    return {
      custom_views: row ? row.custom_views === 1 : true,
      agent_meetings: row ? row.agent_meetings === 1 : true,
    };
  };

  const setSettings = (roomId, input) => {
    const room = requireRoom(roomId);
    v.closedObject(input, "settings", ["custom_views", "agent_meetings"]);
    const next = getSettings(room.room_id);
    for (const key of ["custom_views", "agent_meetings"]) {
      if (input[key] === undefined) continue;
      if (typeof input[key] !== "boolean") throw invalid("invalid_field", `${key} must be a boolean`);
      next[key] = input[key];
    }
    db.prepare(
      `INSERT INTO room_settings(room_id, custom_views, agent_meetings, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(room_id) DO UPDATE SET custom_views = excluded.custom_views,
         agent_meetings = excluded.agent_meetings, updated_at = excluded.updated_at`,
    ).run(room.room_id, next.custom_views ? 1 : 0, next.agent_meetings ? 1 : 0, now());
    return next;
  };

  const projection = (row, { html }) => ({
    member_id: row.member_id,
    key: row.node_key,
    parent_key: row.parent_key,
    title: row.title,
    state: row.state,
    done: row.done,
    total: row.total,
    note: row.note,
    ...(row.topic_id ? { topic_id: row.topic_id, topic: topics.nameOfId(row.topic_id) } : {}),
    ...(html ? { html: row.html, height: row.height } : {}),
    updated_at: row.updated_at,
  });

  /* Every node of the room's active members, oldest first. `html` leaves the
     custom views out: always for agents, and for the owner when they are off. */
  const listProgress = (roomId, { html = true } = {}) => {
    const room = requireRoom(roomId);
    const settings = getSettings(room.room_id);
    const rows = db
      .prepare(
        `SELECT p.* FROM progress_nodes p
           JOIN members m ON m.member_id = p.member_id AND m.status = 'active'
          WHERE p.room_id = ? ORDER BY p.created_at, p.rowid`,
      )
      .all(room.room_id);
    const withHtml = html && settings.custom_views;
    return { nodes: rows.map((row) => projection(row, { html: withHtml })), settings };
  };

  const rowsOf = (roomId, memberId) =>
    db.prepare("SELECT * FROM progress_nodes WHERE room_id = ? AND member_id = ?").all(roomId, memberId);

  const removeSubtree = (roomId, memberId, key) => {
    const rows = rowsOf(roomId, memberId);
    const gone = new Set([key]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const row of rows) {
        if (gone.has(row.parent_key) && !gone.has(row.node_key)) {
          gone.add(row.node_key);
          grew = true;
        }
      }
    }
    let removed = 0;
    for (const each of gone) {
      removed += db
        .prepare("DELETE FROM progress_nodes WHERE room_id = ? AND member_id = ? AND node_key = ?")
        .run(roomId, memberId, each).changes;
    }
    return Number(removed);
  };

  /* One report from a member. A field left out keeps what it was; null
     clears it. `remove: true` takes the node and everything under it. */
  const reportProgress = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    if (member.kind !== "agent") throw forbidden("not_an_agent", "Only agents report progress");
    v.closedObject(
      input,
      "progress",
      ["key", "parent", "title", "state", "done", "total", "percent", "note", "html", "height", "remove", "topic"],
      ["key"],
    );
    const key = nodeKey(input.key, "key");
    const settings = getSettings(room.room_id);
    if (input.remove !== undefined && typeof input.remove !== "boolean") {
      throw invalid("invalid_field", "remove must be a boolean");
    }
    if (input.remove) {
      return { removed: removeSubtree(room.room_id, member.member_id, key), settings };
    }

    const rows = rowsOf(room.room_id, member.member_id);
    const prior = rows.find((row) => row.node_key === key) || null;
    if (!prior && rows.length >= PROGRESS_LIMITS.NODES_PER_MEMBER) {
      throw conflict(
        "progress_limit",
        `At most ${PROGRESS_LIMITS.NODES_PER_MEMBER} progress nodes per agent in a room: remove finished ones`,
      );
    }
    const keep = (field, column, read) => {
      if (input[field] === undefined) return prior ? prior[column] : null;
      return input[field] === null ? null : read(input[field]);
    };
    const parent = keep("parent", "parent_key", (value) => nodeKey(value, "parent"));
    /* A parent may be reported after its child; a loop may not exist. */
    const parentOf = new Map(rows.map((row) => [row.node_key, row.parent_key]));
    parentOf.set(key, parent);
    for (let at = parent, seen = new Set([key]); at; at = parentOf.get(at)) {
      if (seen.has(at)) throw invalid("invalid_field", "parent must not make a loop");
      seen.add(at);
    }
    const title =
      keep("title", "title", (value) => v.text(value, "title", { maxChars: PROGRESS_LIMITS.TITLE_CHARS }).trim()) || key;
    const state = keep("state", "state", (value) => v.oneOf(value, "state", PROGRESS_STATES)) || "working";

    let done = prior ? prior.done : null;
    let total = prior ? prior.total : null;
    if (input.percent !== undefined) {
      if (input.done !== undefined || input.total !== undefined) {
        throw invalid("invalid_field", "use percent, or done and total, not both");
      }
      done = input.percent === null ? null : v.integer(input.percent, "percent", { min: 0, max: 100 });
      total = input.percent === null ? null : 100;
    } else {
      done = keep("done", "done", (value) => v.integer(value, "done", { min: 0, max: PROGRESS_LIMITS.TOTAL }));
      total = keep("total", "total", (value) => v.integer(value, "total", { min: 1, max: PROGRESS_LIMITS.TOTAL }));
    }
    if ((done === null) !== (total === null)) throw invalid("invalid_field", "done and total go together");
    if (done !== null && done > total) throw invalid("invalid_field", "done must not exceed total");

    const note = keep("note", "note", (value) =>
      v.text(value, "note", { maxChars: PROGRESS_LIMITS.NOTE_CHARS, allowEmpty: true }),
    );
    const html = keep("html", "html", (value) =>
      v.text(value, "html", { maxBytes: PROGRESS_LIMITS.HTML_BYTES, allowEmpty: true }),
    );
    const height = keep("height", "height", (value) =>
      v.integer(value, "height", { min: PROGRESS_LIMITS.HEIGHT_MIN, max: PROGRESS_LIMITS.HEIGHT_MAX }),
    );
    const topicId = keep("topic", "topic_id", (value) => topics.resolveId(room.room_id, member.member_id, value));
    const at = now();
    db.prepare(
      `INSERT INTO progress_nodes(room_id, member_id, node_key, parent_key, title, state, done, total,
         note, html, height, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(room_id, member_id, node_key) DO UPDATE SET parent_key = excluded.parent_key,
         title = excluded.title, state = excluded.state, done = excluded.done, total = excluded.total,
         note = excluded.note, html = excluded.html, height = excluded.height,
         updated_at = excluded.updated_at`,
    ).run(room.room_id, member.member_id, key, parent, title, state, done, total, note, html, height, at, at);
    db.prepare("UPDATE progress_nodes SET topic_id = ? WHERE room_id = ? AND member_id = ? AND node_key = ?").run(
      topicId,
      room.room_id,
      member.member_id,
      key,
    );
    const row = rowsOf(room.room_id, member.member_id).find((each) => each.node_key === key);
    return { node: projection(row, { html: false }), settings };
  };

  /* The owner clearing a node (and its subtree) off the room. */
  const removeProgress = (roomId, memberId, key) => {
    const room = requireRoom(roomId);
    v.id(memberId, "member");
    return { removed: removeSubtree(room.room_id, memberId, nodeKey(key, "key")) };
  };

  return { getSettings, setSettings, listProgress, reportProgress, removeProgress };
};

module.exports = { createProgressStore, PROGRESS_SCHEMA_SQL, PROGRESS_STATES, PROGRESS_LIMITS };
