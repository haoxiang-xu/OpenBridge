// Topics: subjects a room is carrying, as tags on its messages.
//
// Writing "#name" in a message creates the topic. A reply, and everything in
// a tagged thread, takes the tags along. A tag is a view and not a wall: the
// message stays in the room's one timeline, and a tag never wakes anyone.
//
// Tags live beside the log, not in it, so they can be added and taken off
// later. A topic that was renamed or merged away stays as an alias: its old
// name keeps resolving to the topic that replaced it.

const { invalid, forbidden, notFound, conflict } = require("./errors");
const v = require("./validate");

const TOPIC_STATUSES = Object.freeze(["open", "closed"]);
const TOPIC_LIMITS = Object.freeze({
  NAME_CHARS: 32,
  SUMMARY_CHARS: 200,
  OPEN_PER_ROOM: 100,
  PER_MESSAGE: 5,
});

const TOPIC_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS topics (
  topic_id    TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  name_key    TEXT NOT NULL,
  summary     TEXT,
  status      TEXT NOT NULL,
  pinned      INTEGER NOT NULL,
  merged_into TEXT,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_topics_name ON topics(room_id, name_key);

CREATE TABLE IF NOT EXISTS message_topics (
  room_id  TEXT NOT NULL,
  seq      INTEGER NOT NULL,
  topic_id TEXT NOT NULL,
  PRIMARY KEY (room_id, seq, topic_id)
);
CREATE INDEX IF NOT EXISTS idx_message_topics_topic ON message_topics(topic_id);
`;

const NAME_PATTERN = /^[\p{L}\p{M}\p{N}_-]+$/u;
const HAS_LETTER = /\p{L}/u;
/* "#fff" or "#1a2b3c" in a message is a colour, not a subject. */
const HEX_COLOUR = /^(?=.*\d)(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/* "#" or the full-width "＃", not inside a word, a path or "C#". */
const HASHTAG = /(?<![A-Za-z0-9_/&#＃=?.\\-])[#＃]([\p{L}\p{M}\p{N}_-]+)/gu;

const nameKey = (name) => name.normalize("NFKC").trim().toLowerCase();
const fits = (name) => [...name].length <= TOPIC_LIMITS.NAME_CHARS && HAS_LETTER.test(name);

/* A name given as such (a field, a command), with or without its "#". */
const topicName = (value) => {
  const name = typeof value === "string" ? value.normalize("NFKC").trim().replace(/^#/, "") : "";
  if (!NAME_PATTERN.test(name) || !fits(name)) {
    throw invalid(
      "invalid_topic",
      `a topic name is 1-${TOPIC_LIMITS.NAME_CHARS} letters, digits, "_" or "-", with at least one letter`,
    );
  }
  return name;
};

/* The "#words" of a message, outside code and links. */
const hashtags = (text) => {
  const prose = String(text || "")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\]\([^)\s]*\)/g, "] ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi, " ");
  const found = [];
  for (const match of prose.matchAll(HASHTAG)) {
    const word = match[1].normalize("NFKC").replace(/-+$/, "");
    if (word && !HEX_COLOUR.test(word)) found.push(word);
  }
  return [...new Set(found)];
};

const createTopicStore = ({ db, now, newId, requireRoom, requireActiveMember }) => {
  const rowById = (topicId) => db.prepare("SELECT * FROM topics WHERE topic_id = ?").get(topicId);
  /* The topic a name stands for, through a rename or a merge. */
  const lookup = (roomId, name) => {
    const row = db.prepare("SELECT * FROM topics WHERE room_id = ? AND name_key = ?").get(roomId, nameKey(name));
    if (!row) return null;
    return row.status === "merged" ? rowById(row.merged_into) || null : row;
  };

  const insert = (roomId, memberId, name, { status = "open", mergedInto = null } = {}) => {
    const topicId = newId("top");
    const at = now();
    db.prepare(
      `INSERT INTO topics(topic_id, room_id, name, name_key, summary, status, pinned, merged_into,
         created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, ?, 0, ?, ?, ?, ?)`,
    ).run(topicId, roomId, name, nameKey(name), status, mergedInto, memberId, at, at);
    return rowById(topicId);
  };

  /* A room holds only so many open topics; past that, null. */
  const create = (roomId, memberId, name) => {
    const open = db.prepare("SELECT COUNT(*) AS n FROM topics WHERE room_id = ? AND status = 'open'").get(roomId).n;
    return Number(open) >= TOPIC_LIMITS.OPEN_PER_ROOM ? null : insert(roomId, memberId, name);
  };

  const limitError = () =>
    conflict("topic_limit", `At most ${TOPIC_LIMITS.OPEN_PER_ROOM} open topics in a room: close finished ones`);

  /* The id a named topic has, made if it is new. */
  const resolveId = (roomId, memberId, value) => {
    const name = topicName(value);
    const row = lookup(roomId, name) || create(roomId, memberId, name);
    if (!row) throw limitError();
    return row.topic_id;
  };

  /* Chinese and Japanese are written without spaces: "#导出的问题" means the
     topic "导出" when there is one. */
  const prefixOf = (roomId, word) => {
    const key = nameKey(word);
    const rows = db.prepare("SELECT name FROM topics WHERE room_id = ?").all(roomId);
    const [best] = rows
      .map((row) => nameKey(row.name))
      .filter((each) => each.length < key.length && key.startsWith(each) && CJK.test(key[each.length]))
      .sort((a, b) => b.length - a.length);
    return best ? lookup(roomId, best) : null;
  };

  const idsInText = (roomId, memberId, text) => {
    const ids = [];
    for (const word of hashtags(text)) {
      if (ids.length >= TOPIC_LIMITS.PER_MESSAGE) break;
      const row =
        lookup(roomId, word) || prefixOf(roomId, word) || (fits(word) ? create(roomId, memberId, word) : null);
      if (row) ids.push(row.topic_id);
    }
    return ids;
  };

  const idsOfSeq = (roomId, seq) =>
    db
      .prepare("SELECT topic_id FROM message_topics WHERE room_id = ? AND seq = ? ORDER BY rowid")
      .all(roomId, seq)
      .map((r) => r.topic_id);

  const tagSeq = (roomId, seq, topicIds) => {
    const have = new Set(idsOfSeq(roomId, seq));
    for (const topicId of topicIds) {
      if (!topicId || have.has(topicId) || have.size >= TOPIC_LIMITS.PER_MESSAGE) continue;
      db.prepare("INSERT INTO message_topics(room_id, seq, topic_id) VALUES (?, ?, ?)").run(roomId, seq, topicId);
      have.add(topicId);
    }
  };

  /* A new message's tags: the ones asked for, the "#words" in it, then those
     of what it replies to and of its thread. */
  const tagMessageAt = (roomId, seq, { memberId, names = [], text = "", from = [] }) => {
    tagSeq(roomId, seq, [
      ...names.map((name) => resolveId(roomId, memberId, name)),
      ...idsInText(roomId, memberId, text),
      ...from.filter(Number.isInteger).flatMap((each) => idsOfSeq(roomId, each)),
    ]);
  };

  const nameOfId = (topicId) => (topicId ? rowById(topicId)?.name ?? null : null);

  /* Topic names of those messages that have any: Map(seq -> [name]). */
  const topicNamesBySeq = (roomId, seqs) => {
    const out = new Map();
    if (!seqs.length) return out;
    const rows = db
      .prepare(
        `SELECT mt.seq, t.name FROM message_topics mt JOIN topics t ON t.topic_id = mt.topic_id
          WHERE mt.room_id = ? AND mt.seq IN (${seqs.map(() => "?").join(",")}) ORDER BY mt.rowid`,
      )
      .all(roomId, ...seqs);
    for (const row of rows) {
      if (!out.has(row.seq)) out.set(row.seq, []);
      out.get(row.seq).push(row.name);
    }
    return out;
  };

  const projection = (row, stats = {}) => ({
    topic_id: row.topic_id,
    name: row.name,
    summary: row.summary,
    status: row.status,
    pinned: row.pinned === 1,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    message_count: Number(stats.message_count || 0),
    last_activity_at: stats.last_activity_at ?? row.created_at,
  });

  /* The room's topics (not the aliases), and which messages carry which. */
  const listTopics = (roomId) => {
    const room = requireRoom(roomId);
    const rows = db
      .prepare(
        `SELECT t.*, COUNT(mt.seq) AS message_count, MAX(e.created_at) AS last_activity_at
           FROM topics t
           LEFT JOIN message_topics mt ON mt.topic_id = t.topic_id
           LEFT JOIN room_events e ON e.room_id = mt.room_id AND e.seq = mt.seq
          WHERE t.room_id = ? AND t.status != 'merged'
          GROUP BY t.topic_id ORDER BY t.created_at, t.rowid`,
      )
      .all(room.room_id);
    const tags = {};
    for (const row of db
      .prepare("SELECT seq, topic_id FROM message_topics WHERE room_id = ? ORDER BY rowid")
      .all(room.room_id)) {
      (tags[row.seq] ||= []).push(row.topic_id);
    }
    return { topics: rows.map((row) => projection(row, row)), tags };
  };

  const merge = (roomId, source, target) => {
    db.tx(() => {
      db.prepare(
        `INSERT OR IGNORE INTO message_topics(room_id, seq, topic_id)
           SELECT room_id, seq, ? FROM message_topics WHERE topic_id = ?`,
      ).run(target.topic_id, source.topic_id);
      db.prepare("DELETE FROM message_topics WHERE topic_id = ?").run(source.topic_id);
      for (const table of ["progress_nodes", "meetings"]) {
        db.prepare(`UPDATE ${table} SET topic_id = ? WHERE room_id = ? AND topic_id = ?`).run(
          target.topic_id,
          roomId,
          source.topic_id,
        );
      }
      db.prepare(
        `UPDATE topics SET status = 'merged', merged_into = ?, pinned = 0, updated_at = ?
          WHERE topic_id = ? OR merged_into = ?`,
      ).run(target.topic_id, now(), source.topic_id, source.topic_id);
      db.prepare("UPDATE topics SET summary = COALESCE(summary, ?), updated_at = ? WHERE topic_id = ?").run(
        source.summary,
        now(),
        target.topic_id,
      );
    });
  };

  const rename = (roomId, memberId, row, value) => {
    const name = topicName(value);
    const clash = db.prepare("SELECT * FROM topics WHERE room_id = ? AND name_key = ?").get(roomId, nameKey(name));
    if (clash && clash.topic_id !== row.topic_id) {
      // Taking back a name this topic had before is not a clash.
      if (!(clash.status === "merged" && clash.merged_into === row.topic_id)) {
        throw conflict("topic_exists", "Another topic has that name: merge into it instead");
      }
      db.prepare("DELETE FROM topics WHERE topic_id = ?").run(clash.topic_id);
    }
    db.prepare("UPDATE topics SET name = ?, name_key = ? WHERE topic_id = ?").run(name, nameKey(name), row.topic_id);
    if (nameKey(name) !== row.name_key) {
      insert(roomId, memberId, row.name, { status: "merged", mergedInto: row.topic_id });
    }
  };

  /* Creating a topic and keeping its line of where it stands is for any
     member. Renaming, merging, closing and pinning are the owner's. */
  const updateTopic = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    v.closedObject(input, "topic", ["name", "summary", "rename", "status", "pinned", "merge_into"], ["name"]);
    const name = topicName(input.name);
    const ownersOnly = ["rename", "status", "pinned", "merge_into"].some((key) => input[key] !== undefined);
    if (ownersOnly && member.role !== "owner") {
      throw forbidden("not_owner", "Only the owner renames, merges, closes or pins a topic");
    }
    const summary =
      input.summary === undefined
        ? undefined
        : input.summary === null || input.summary === ""
          ? null
          : v.text(input.summary, "summary", { maxChars: TOPIC_LIMITS.SUMMARY_CHARS }).trim();
    const status = input.status === undefined ? undefined : v.oneOf(input.status, "status", TOPIC_STATUSES);
    if (input.pinned !== undefined && typeof input.pinned !== "boolean") {
      throw invalid("invalid_field", "pinned must be a boolean");
    }
    let row = lookup(room.room_id, name);
    if (!row) {
      if (ownersOnly) throw notFound("topic_not_found", "No such topic in this room");
      row = create(room.room_id, member.member_id, name);
      if (!row) throw limitError();
    }
    if (input.merge_into !== undefined) {
      const target = lookup(room.room_id, topicName(input.merge_into));
      if (!target) throw notFound("topic_not_found", "No such topic to merge into");
      if (target.topic_id === row.topic_id) throw invalid("invalid_field", "a topic cannot merge into itself");
      merge(room.room_id, row, target);
      return { topic: projection(rowById(target.topic_id)) };
    }
    if (input.rename !== undefined) rename(room.room_id, member.member_id, row, input.rename);
    const next = rowById(row.topic_id);
    db.prepare("UPDATE topics SET summary = ?, status = ?, pinned = ?, updated_at = ? WHERE topic_id = ?").run(
      summary === undefined ? next.summary : summary,
      status ?? next.status,
      input.pinned === undefined ? next.pinned : input.pinned ? 1 : 0,
      now(),
      next.topic_id,
    );
    return { topic: projection(rowById(next.topic_id)) };
  };

  /* Putting a tag on a message, or taking it off. An agent does it to its
     own messages; the owner to any. */
  const tagMessage = (roomId, memberId, input) => {
    const room = requireRoom(roomId);
    const member = requireActiveMember(room.room_id, memberId);
    v.closedObject(input, "tag", ["seq", "topic", "on"], ["seq", "topic"]);
    const seq = v.integer(input.seq, "seq", { min: 1 });
    if (input.on !== undefined && typeof input.on !== "boolean") throw invalid("invalid_field", "on must be a boolean");
    const target = db
      .prepare("SELECT * FROM room_events WHERE room_id = ? AND seq = ? AND type = 'message.posted'")
      .get(room.room_id, seq);
    if (!target) throw invalid("invalid_target", "seq must name a message in this room");
    if (member.role !== "owner" && target.sender_member_id !== member.member_id) {
      throw forbidden("not_sender", "Only the sender or the owner tags a message");
    }
    const name = topicName(input.topic);
    if (input.on === false) {
      const row = lookup(room.room_id, name);
      if (!row) throw notFound("topic_not_found", "No such topic in this room");
      db.prepare("DELETE FROM message_topics WHERE room_id = ? AND seq = ? AND topic_id = ?").run(
        room.room_id,
        seq,
        row.topic_id,
      );
    } else {
      const topicId = resolveId(room.room_id, member.member_id, name);
      const have = idsOfSeq(room.room_id, seq);
      if (!have.includes(topicId) && have.length >= TOPIC_LIMITS.PER_MESSAGE) {
        throw conflict("topic_limit", `A message carries at most ${TOPIC_LIMITS.PER_MESSAGE} topics`);
      }
      tagSeq(room.room_id, seq, [topicId]);
    }
    return { seq, topics: topicNamesBySeq(room.room_id, [seq]).get(seq) || [] };
  };

  return { listTopics, updateTopic, tagMessage, topicNamesBySeq, tagSeq, tagMessageAt, resolveId, nameOfId };
};

module.exports = { createTopicStore, topicName, hashtags, TOPIC_SCHEMA_SQL, TOPIC_LIMITS };
