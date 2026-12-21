import {
  buildExcerpt,
  isSearchableQuery,
  parseRoomSearchReply,
  searchRoomMessages,
  splitExcerpt,
  toSearchTerms,
} from "./message_search";
import { isRoomsAvailable, roomsClient } from "./rooms_store";

jest.mock("./rooms_store", () => ({
  isRoomsAvailable: jest.fn(() => true),
  roomsClient: { searchMessages: jest.fn() },
}));

const roomHit = (over = {}) => ({
  room_id: "room_1",
  seq: 4,
  thread_root: null,
  sender_member_id: "mem_1",
  sender_name: "Codex",
  excerpt: "qdrant rebuilt",
  created_at: 70,
  ...over,
});

beforeEach(() => {
  // react-scripts resets mock implementations before every test.
  isRoomsAvailable.mockReturnValue(true);
});

afterEach(() => {
  jest.clearAllMocks();
});

describe("message search helpers (#592)", () => {
  test("terms and searchable queries", () => {
    expect(toSearchTerms("  Foo bar FOO ")).toEqual(["foo", "bar"]);
    expect(isSearchableQuery("a")).toBe(false);
    expect(isSearchableQuery("ab")).toBe(true);
    expect(isSearchableQuery("猫")).toBe(true);
    expect(isSearchableQuery("   ")).toBe(false);
    expect(isSearchableQuery("x".repeat(201))).toBe(false);
  });

  test("excerpt matches Main's: one line around the first match", () => {
    const text = `${"a ".repeat(100)}\nneedle\n${"b ".repeat(200)}`;
    const excerpt = buildExcerpt(text, ["needle"]);
    expect(excerpt.startsWith("…")).toBe(true);
    expect(excerpt).toContain("needle");
    expect(excerpt).not.toMatch(/\n/);
  });

  test("splitExcerpt marks every match, overlapping terms merged", () => {
    expect(splitExcerpt("Qdrant and qdrant", ["qdrant"])).toEqual([
      { text: "Qdrant", match: true },
      { text: " and ", match: false },
      { text: "qdrant", match: true },
    ]);
    expect(splitExcerpt("abcdef", ["abc", "bcd"])).toEqual([
      { text: "abcd", match: true },
      { text: "ef", match: false },
    ]);
  });
});

describe("strict consumer of Main's reply (BC-592-02)", () => {
  test("accept the exact shapes", () => {
    expect(parseRoomSearchReply({ hits: [roomHit(), roomHit({ thread_root: 2, sender_name: null })], truncated: true }).hits).toHaveLength(2);
  });

  test.each([
    ["extra reply key", { hits: [], truncated: false, more: 1 }],
    ["missing truncated", { hits: [] }],
  ])("room reply with %s fails closed", (_name, reply) => {
    expect(() => parseRoomSearchReply(reply)).toThrow(
      expect.objectContaining({ code: "message_search_invalid_reply" }),
    );
  });

  test.each([
    ["extra hit key", roomHit({ payload: {} })],
    ["missing thread_root", (() => { const { thread_root, ...rest } = roomHit(); return rest; })()],
    ["seq 0", roomHit({ seq: 0 })],
    ["fractional thread_root", roomHit({ thread_root: 1.5 })],
    ["numeric sender name", roomHit({ sender_name: 3 })],
  ])("room hit with %s fails closed", (_name, hit) => {
    expect(() => parseRoomSearchReply({ hits: [hit], truncated: false })).toThrow(
      expect.objectContaining({ code: "message_search_invalid_reply" }),
    );
  });
});

describe("searchRoomMessages", () => {
  test("passes the trimmed query and validates the reply", async () => {
    roomsClient.searchMessages.mockResolvedValue({ hits: [roomHit()], truncated: false });
    await expect(searchRoomMessages(" qdrant ")).resolves.toEqual({ hits: [roomHit()], truncated: false });
    expect(roomsClient.searchMessages).toHaveBeenCalledWith("qdrant", { limit: 50 });
    roomsClient.searchMessages.mockResolvedValue({ hits: [roomHit({ seq: "4" })], truncated: false });
    await expect(searchRoomMessages("qdrant")).rejects.toMatchObject({ code: "message_search_invalid_reply" });
  });

  test("no rooms, no call", async () => {
    isRoomsAvailable.mockReturnValueOnce(false);
    await expect(searchRoomMessages("qdrant")).resolves.toEqual({ hits: [], truncated: false });
    expect(roomsClient.searchMessages).not.toHaveBeenCalled();
  });
});
