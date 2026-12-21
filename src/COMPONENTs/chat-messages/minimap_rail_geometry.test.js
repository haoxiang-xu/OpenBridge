import { capCount } from "./minimap_rail_geometry";

describe("capCount", () => {
  test("counts past 999 read 1.2k, 1m, not 999+", () => {
    expect(capCount(999)).toBe("999");
    expect(capCount(1000)).toBe("1k");
    expect(capCount(1234)).toBe("1.2k");
    expect(capCount(1999)).toBe("1.9k");
    expect(capCount(12345)).toBe("12.3k");
    expect(capCount(999950)).toBe("999.9k");
    expect(capCount(1000000)).toBe("1m");
    expect(capCount(1250000)).toBe("1.2m");
    expect(capCount(2500000000)).toBe("2.5b");
  });
});
