import { expect, test } from "bun:test";

import { TEMPLATE_ICONS } from "@/components/tasks/template-icons";

import {
  findTemplateIcons,
  TEMPLATE_ICON_GROUPS,
  TEMPLATE_ICON_KEYS,
  templateLook,
} from "./template-look";

test("100 разных иконок, у каждой — рисунок и своя подпись", () => {
  expect(TEMPLATE_ICON_KEYS.length).toBe(100);
  expect(new Set(TEMPLATE_ICON_KEYS).size).toBe(100);
  expect(Object.keys(TEMPLATE_ICONS).sort()).toEqual([...TEMPLATE_ICON_KEYS].sort());
  const labels = TEMPLATE_ICON_GROUPS.flatMap((g) => g.icons.map(([, l]) => l));
  expect(new Set(labels).size).toBe(100);
  // Такие ключи принимает база (task_templates_icon_check).
  for (const k of TEMPLATE_ICON_KEYS) expect(k).toMatch(/^[a-z][a-z0-9-]{0,39}$/);
});

test("вид шаблона: выбранный; без своего или с незнакомым ключом — запасной", () => {
  expect(templateLook({ id: "a", icon: "palette", color: "pink" })).toEqual({
    icon: "palette",
    color: "pink",
  });
  const plain = templateLook({ id: "a", icon: null, color: null });
  expect(plain.icon).toBe("clipboard-check");
  expect(templateLook({ id: "a", icon: "нет", color: "нет" })).toEqual(plain);
  // Цвет — от id: у соседних шаблонов разный, у одного всегда тот же.
  expect(templateLook({ id: "b", icon: null, color: null }).color).not.toBe(plain.color);
});

test("поиск иконки — по словам подписи, «ё» как «е»", () => {
  const keys = (q: string) => findTemplateIcons(q).flatMap((g) => g.icons.map(([k]) => k));
  expect(keys("краски")).toEqual(["palette"]);
  expect(keys("расчет")).toEqual(["calculator"]);
  expect(keys("")).toHaveLength(100);
  expect(keys("ремонт")).toEqual(["paint-roller", "sledgehammer"]);
  expect(keys("абвгд")).toEqual([]);
});
