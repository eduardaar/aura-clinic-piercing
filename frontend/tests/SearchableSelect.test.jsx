import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { Modal } from "../src/components/common/Crud";
import { Select } from "../src/components/common/Ui";

it("seletores longos têm busca; limpar o termo preserva valor e navegar mantém o modal aberto", async () => {
  const user = userEvent.setup();
  function Example() {
    const [value, setValue] = useState("1");
    return (
      <Modal open title="Agendamento" onClose={() => {}}>
        <Select label="Serviço" value={value} onChange={setValue}>
          <option value="">Selecione</option>
          {Array.from({ length: 11 }, (_, index) => (
            <option key={String(index + 1)} value={index + 1}>
              Serviço {index + 1} · Lóbulo
            </option>
          ))}
          <option value="42">Anodização de titânio</option>
        </Select>
      </Modal>
    );
  }
  render(<Example />);
  const select = screen.getByRole("combobox", { name: "Serviço" });
  await user.click(select);
  await user.type(await screen.findByRole("searchbox", { name: "Buscar serviço" }), "metal inexistente");
  expect(screen.getByText("Nenhuma opção encontrada.")).toBeInTheDocument();
  const search = screen.getByRole("searchbox", { name: "Buscar serviço" });
  await user.clear(search);
  await user.type(search, "anodizacao");
  await user.click(await screen.findByRole("option", { name: "Anodização de titânio" }));
  expect(select).toHaveTextContent("Anodização de titânio");
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});
