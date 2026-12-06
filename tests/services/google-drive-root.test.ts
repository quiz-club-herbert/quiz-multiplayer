import { afterEach, describe, expect, it, vi } from "vitest";
import { GoogleDriveDriver } from "../../src/services/google-drive.js";

afterEach(() => vi.unstubAllGlobals());

describe("Google Drive root folder", () => {
  it("can switch to the folder selected in Google Picker", () => {
    const driver = new GoogleDriveDriver(() => "token", "initial-folder");
    driver.setRootFolderId("picked-folder");
    expect(driver.rootFolderId).toBe("picked-folder");
  });

  it("rejects an empty root folder ID", () => {
    const driver = new GoogleDriveDriver(() => "token", "initial-folder");
    expect(() => driver.setRootFolderId(" ")).toThrow(/pasta raiz/i);
  });

  it("reads a question file selected through Google Picker", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response("{\"packId\":\"demo\"}", { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    const driver = new GoogleDriveDriver(() => "token", "group-folder");

    await expect(driver.readSelectedFile("picker-file-id")).resolves.toContain("demo");
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://www.googleapis.com/drive/v3/files/picker-file-id?alt=media"
    );
  });
});
