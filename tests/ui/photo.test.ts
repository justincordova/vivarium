import { describe, expect, it } from "vitest";
import { photoName, savePhoto } from "../../src/ui/photo";

describe("photo", () => {
  it("names the file after the tick it shows", () => {
    expect(photoName(12345)).toBe("vivarium-tick-12345.png");
    expect(photoName(7.9)).toBe("vivarium-tick-7.png");
    expect(photoName(-3)).toBe("vivarium-tick-0.png");
  });

  it("reports nothing saved when no canvas is mounted", async () => {
    await expect(savePhoto(1)).resolves.toBe(false);
  });
});
