import { describe, expect, test } from "bun:test";

import {
  BUG_REPORT_MAX_BYTES,
  bugReportFileKind,
  bugReportFilesLabel,
  pickBugReportFiles,
} from "./files";

const f = (name: string, type: string, size = 1000) => ({ name, type, size });

describe("вложения сообщения об ошибке", () => {
  test("вид файла — по типу, без типа — по расширению", () => {
    expect(bugReportFileKind("image/png", "a.png")).toBe("image");
    expect(bugReportFileKind("video/quicktime", "a.mov")).toBe("video");
    expect(bugReportFileKind("", "Запись экрана.MOV")).toBe("video");
    expect(bugReportFileKind("application/octet-stream", "IMG_1.HEIC")).toBe("image");
    expect(bugReportFileKind("application/pdf", "a.pdf")).toBeNull();
    expect(bugReportFileKind("", "a.txt")).toBeNull();
  });

  test("берёт картинки и видео, не больше 5 и 200 МБ", () => {
    const { accepted, problems } = pickBugReportFiles(3, [
      f("a.png", "image/png"),
      f("doc.pdf", "application/pdf"),
      f("big.mp4", "video/mp4", BUG_REPORT_MAX_BYTES + 1),
      f("b.mp4", "video/mp4"),
      f("c.jpg", "image/jpeg"),
    ]);
    expect(accepted.map((x) => x.name)).toEqual(["a.png", "b.mp4"]);
    expect(problems).toEqual([
      "«doc.pdf» — не картинка и не видео",
      "«big.mp4» — больше 200 МБ",
      "Можно приложить не больше 5 файлов",
    ]);
  });

  test("подпись числа", () => {
    expect(bugReportFilesLabel(1)).toBe("1 файл");
    expect(bugReportFilesLabel(3)).toBe("3 файла");
    expect(bugReportFilesLabel(5)).toBe("5 файлов");
    expect(bugReportFilesLabel(11)).toBe("11 файлов");
  });
});
