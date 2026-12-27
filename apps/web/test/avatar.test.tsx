import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { Avatar } from "../src/components/ui/Avatar.tsx";

function look(name: string, email: string) {
  const { container } = render(<Avatar name={name} email={email} />);
  const { style, textContent } = container.firstElementChild as HTMLElement;
  return { color: style.backgroundColor, image: style.backgroundImage, textContent };
}

it("gives an account one flat colour, whatever its name", () => {
  const ada = look("Ada", "ada@example.com");
  expect(ada).toMatchObject({ image: "", textContent: "A" });
  expect(ada.color).toMatch(/^rgb\(/);
  expect(look("Countess", "Ada@Example.com").color).toBe(ada.color);
});

it("spreads accounts over all ten colours", () => {
  const colors = Array.from({ length: 200 }, (_, i) => look("X", `user${String(i)}@example.com`).color);
  expect(new Set(colors).size).toBe(10);
});
