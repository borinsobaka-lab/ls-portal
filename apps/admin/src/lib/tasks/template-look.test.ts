import { expect, test } from "bun:test";

import { templateLook } from "./template-look";

test("вид шаблона: выбранный, а без своего — чек-лист на цвете от id", () => {
  expect(templateLook({ id: "a", icon: "palette", color: "mint" })).toEqual({
    icon: "palette",
    color: "mint",
  });
  expect(templateLook({ id: "a", icon: "folder", color: "pink" }).icon).toBe("folder");
  const plain = templateLook({ id: "a", icon: null, color: null });
  expect(plain.icon).toBe("clipboard-check");
  expect(templateLook({ id: "a", icon: null, color: "нет" })).toEqual(plain);
  // У соседних шаблонов цвет разный, у одного всегда тот же.
  expect(templateLook({ id: "b", icon: null, color: null }).color).not.toBe(plain.color);
});
