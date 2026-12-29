import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Environment } from "@bindings";

import { ConfirmProvider, useConfirm } from "../../components/ConfirmDialog";
import { ProductionContext } from "../../lib/production";

const answer = vi.fn();
function Delete() {
  const confirm = useConfirm();
  return (
    <button onClick={() => void confirm({ title: "Delete?", typeName: "ORDERS", confirmLabel: "Delete stream" }).then(answer)}>
      open
    </button>
  );
}

async function open(environment?: Environment) {
  answer.mockClear();
  const user = userEvent.setup();
  render(
    <ConfirmProvider>
      <ProductionContext.Provider value={environment === Environment.Production}>
        <Delete />
      </ProductionContext.Provider>
    </ConfirmProvider>,
  );
  await user.click(screen.getByRole("button", { name: "open" }));
  return user;
}

describe("deleting on a production connection", () => {
  it("needs the exact name typed first", async () => {
    const user = await open(Environment.Production);
    const go = screen.getByRole("button", { name: "Delete stream" });
    expect(go).toBeDisabled();
    const box = screen.getByRole("textbox", { name: "Type ORDERS to continue" });
    await user.type(box, "orders{Enter}");
    expect(go).toBeDisabled();
    expect(answer).not.toHaveBeenCalled();
    await user.clear(box);
    await user.type(box, "ORDERS");
    await user.click(go);
    expect(answer).toHaveBeenCalledWith(true);
  });

  it.each([undefined, Environment.Development, Environment.Staging])("asks nothing extra for %s", async (environment) => {
    const user = await open(environment);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Delete stream" }));
    expect(answer).toHaveBeenCalledWith(true);
  });
});
