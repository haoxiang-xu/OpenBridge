/* The search helpers rooms.db uses (#592). OpenBridge has no chats, so
   PuPu's chats.db cells (BC-592-01) are not here; room search is covered
   in room_store.test.cjs and room_ipc.test.cjs. */
const {
  normalizeSearchRequest,
  buildExcerpt,
  likeContains,
  likeContainsJson,
  matchesAllTerms,
} = require("../../main/services/message_search/message_search");

describe("message search helpers (#592)", () => {
  test("terms are lower-cased, de-duplicated and whitespace-split", () => {
    expect(normalizeSearchRequest({ query: "  Foo bar FOO " })).toEqual({
      terms: ["foo", "bar"],
      limit: 50,
    });
    expect(normalizeSearchRequest({ query: "   " }).terms).toEqual([]);
  });

  test("the request is closed: unknown keys, wrong types and bad limits fail", () => {
    const bad = [
      null,
      "hello",
      [],
      { query: "a", extra: 1 },
      { query: 3 },
      { query: "x".repeat(201) },
      { query: "a", limit: 0 },
      { query: "a", limit: 101 },
      { query: "a", limit: 1.5 },
    ];
    for (const request of bad) {
      expect(() => normalizeSearchRequest(request)).toThrow(
        expect.objectContaining({ code: "invalid_search_request" }),
      );
    }
  });

  test("LIKE patterns take % _ and \\ literally, and match the JSON encoding", () => {
    expect(likeContains("50%_a\\b")).toBe("%50\\%\\_a\\\\b%");
    expect(likeContainsJson('say "hi"')).toBe('%say \\\\"hi\\\\"%');
  });

  test("every term must be present, case-insensitively, including non-ASCII", () => {
    expect(matchesAllTerms("Hello World", ["world", "hello"])).toBe(true);
    expect(matchesAllTerms("Hello World", ["world", "nope"])).toBe(false);
    expect(matchesAllTerms("ÉCOLE", ["école"])).toBe(true);
    expect(matchesAllTerms("", ["a"])).toBe(false);
  });

  test("the excerpt is one line around the first match", () => {
    const text = `${"a ".repeat(100)}\n\nneedle here\n${"b ".repeat(200)}`;
    const excerpt = buildExcerpt(text, ["needle"]);
    expect(excerpt.startsWith("…")).toBe(true);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(excerpt).toContain("needle here");
    expect(excerpt).not.toMatch(/\n/);
    expect(excerpt.length).toBeLessThanOrEqual(202);
    expect(buildExcerpt("short needle", ["needle"])).toBe("short needle");
  });
});
