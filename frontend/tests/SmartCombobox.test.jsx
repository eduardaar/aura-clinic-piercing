import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SmartCombobox } from "../src/components/common/SmartCombobox";
import { Modal } from "../src/components/common/Crud";
import userEvent from "@testing-library/user-event";

const options = [
  { id: 1, name: "Argola coração", category: "Argolas", material: "Titânio", sku: "ARG-001", quantity: 3 },
  { id: 2, name: "Labret azul", category: "Labrets", material: "Aço", sku: "LAB-002", quantity: 0 }
];

describe("SmartCombobox", () => {
  it("SKU exato encontra a joia correta e Enter imediato não seleciona o resultado anterior", () => {
    const onSelect = vi.fn();
    const products = [
      { id: 1, name: "Joia anterior", sku: "JOIA-001", quantity: 2 },
      { id: 2, name: "Joia correta", sku: "JOIA-002", quantity: 2 },
    ];
    render(<SmartCombobox label="Joia" value="" onChange={() => {}} onSelect={onSelect} options={products} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "joia-002" } });
    expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(products[1]);
  });

  it("código inexistente não retorna uma joia de SKU semelhante", () => {
    const onSelect = vi.fn();
    render(<SmartCombobox label="Joia" value="" onChange={() => {}} onSelect={onSelect} options={options} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "ARG-009" } });
    expect(screen.getByText("Nenhuma joia encontrada")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("busca pelo SKU da variação seleciona essa variação, mesmo que outra venha primeiro", () => {
    const onSelect = vi.fn();
    const product = {
      ...options[0],
      variants: [
        { id: 10, sku: "VAR-001", quantity: 2 },
        { id: 11, sku: "VAR-002", quantity: 3 },
      ],
    };
    render(<SmartCombobox label="Joia" value="" onChange={() => {}} onSelect={onSelect} options={[product]} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "VAR-002" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(product, product.variants[1]);
  });

  it("SKU de variação esgotada não permite reservar outra variação da mesma joia", () => {
    const onSelect = vi.fn();
    const product = {
      ...options[0],
      variants: [
        { id: 10, sku: "VAR-001", quantity: 2 },
        { id: 11, sku: "VAR-002", quantity: 0 },
      ],
    };
    render(<SmartCombobox label="Joia" value="" onChange={() => {}} onSelect={onSelect} options={[product]} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "VAR-002" } });
    expect(within(screen.getByRole("listbox")).getByRole("option")).toBeDisabled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("filtros dentro do modal combinam categoria, material e estoque", async () => {
    render(
      <Modal open title="Agendamento" onClose={() => {}}>
        <SmartCombobox label="Joia" value="" onChange={() => {}} options={options} />
      </Modal>,
    );
    fireEvent.focus(screen.getByRole("combobox"));
    expect(screen.getByLabelText("Categoria").closest("[role=dialog]")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Categoria"));
    await userEvent.click(await screen.findByRole("option", { name: "Labrets" }));
    await userEvent.click(screen.getByLabelText("Material"));
    await userEvent.click(await screen.findByRole("option", { name: "Aço" }));
    expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(1);
    await userEvent.click(screen.getByLabelText("Estoque"));
    await userEvent.click(await screen.findByRole("option", { name: "Com estoque" }));
    expect(screen.getByText("Nenhuma joia encontrada")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(2);
  });
  it("busca sem acento por múltiplos atributos e seleciona com teclado", () => {
    const onChange = vi.fn();
    render(<SmartCombobox label="Joia" value="" onChange={onChange} options={options} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "coracao titânio" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("1");
  });

  it("exibe produto esgotado desabilitado", () => {
    render(<SmartCombobox label="Joia" value="" onChange={() => {}} options={options} />);
    fireEvent.focus(screen.getByRole("combobox"));
    expect(screen.getByRole("option", { name: /Labret azul/ })).toBeDisabled();
  });

  it("mostra identificação, preço e estoque e fecha ao selecionar", () => {
    const onChange = vi.fn();
    render(<SmartCombobox label="Joia" value="" onChange={onChange} options={[{ ...options[0], sale_value: 197.31, variation_name: "Prata 1,2 × 8 mm" }]} />);
    fireEvent.focus(screen.getByRole("combobox"));
    const option = screen.getByRole("option", { name: /Argola coração/ });
    expect(option).toHaveTextContent("SKU: ARG-001");
    expect(option).toHaveTextContent("R$ 197,31");
    expect(option).toHaveTextContent("Estoque: 3 unidades");
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledWith("1");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it.each([
    ["imagem", (option) => option.querySelector("img")],
    ["nome", () => screen.getByText("Argola coração")],
    ["informações", (option) => within(option).getByText(/Argolas/)],
    ["preço", () => screen.getByText("R$ 197,31")],
    ["estoque", () => screen.getByText("Estoque: 3 unidades")],
    ["área do card", (option) => option]
  ])("seleciona com um único clique em %s", (_, targetFor) => {
    const onChange = vi.fn();
    const onSelect = vi.fn();
    render(<SmartCombobox label="Joia" value="" onChange={onChange} onSelect={onSelect} options={[{ ...options[0], photo_url: "https://example.test/jewel.jpg", sale_value: 197.31 }]} />);
    fireEvent.focus(screen.getByRole("combobox"));
    const option = screen.getByRole("option", { name: /Argola coração/ });
    fireEvent.click(targetFor(option));
    expect(onChange).toHaveBeenCalledWith("1");
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 1, sku: "ARG-001" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("carrega progressivamente sem passar de 200 resultados", () => {
    const many = Array.from({ length: 230 }, (_, index) => ({ id: index + 1, name: `Joia ${index + 1}`, sku: `SKU-${index + 1}`, quantity: 1 }));
    render(<SmartCombobox label="Joia" value="" onChange={() => {}} options={many} />);
    fireEvent.focus(screen.getByRole("combobox"));
    expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(40);
    for (let page = 0; page < 4; page += 1) fireEvent.click(screen.getByRole("button", { name: "Mostrar mais resultados" }));
    expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(200);
    expect(screen.queryByText("Joia 201")).not.toBeInTheDocument();
    expect(screen.getByText(/Refine a busca/)).toBeInTheDocument();
  });

  // O caso real do atendimento: o seletor vive dentro de um modal, mas a lista
  // é um portal no body. Tocar numa joia era lido como "clique fora" e fechava
  // o modal inteiro — e o toque nem chegava a selecionar.
  it("dentro de um modal, o clique na joia seleciona sem fechar o modal", async () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    render(
      <Modal open title="Novo Agendamento" onClose={onClose}>
        <form><SmartCombobox label="Joia" value="" onChange={onChange} options={options} /></form>
      </Modal>
    );
    // O Radix só passa a ouvir cliques fora depois de um tick.
    await new Promise((resolve) => setTimeout(resolve, 10));
    fireEvent.focus(screen.getByRole("combobox"));
    const option = screen.getByRole("option", { name: /Argola coração/ });
    expect(option.closest(".smart-combobox-list")).toHaveAttribute("data-modal-floating");
    fireEvent.pointerDown(option);
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledWith("1");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Novo Agendamento" })).toBeInTheDocument();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  // No computador a lista pode cobrir o campo (perto do rodapé da tela): a
  // busca precisa estar no topo da lista, antes dos filtros, como no celular.
  it("no computador a busca aparece no topo da lista, antes dos filtros, e filtra", async () => {
    const width = window.innerWidth;
    window.innerWidth = 1366;
    try {
      render(<SmartCombobox label="Joia" value="" onChange={() => {}} options={options} />);
      fireEvent.focus(screen.getByRole("combobox"));
      const popupSearch = screen.getByRole("textbox", { name: "Buscar joia" });
      const list = popupSearch.closest(".smart-combobox-list");
      const filters = within(list).getByLabelText("Filtros de joias");
      expect(popupSearch.compareDocumentPosition(filters) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await waitFor(() => expect(popupSearch).toHaveFocus());
      fireEvent.change(popupSearch, { target: { value: "LAB-002" } });
      expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(1);
      fireEvent.keyDown(popupSearch, { key: "Escape" });
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
      expect(screen.getByRole("combobox")).toHaveFocus();
    } finally {
      window.innerWidth = width;
    }
  });

  it("a lista só fecha por toque fora dela e do campo", async () => {
    render(<SmartCombobox label="Joia" value="" onChange={() => {}} options={options} />);
    fireEvent.focus(screen.getByRole("combobox"));
    fireEvent.pointerDown(screen.getByRole("listbox"));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});

describe("Busca por combinações de joias", () => {
  const item = {
    id: 32, name: "Labret titânio com cristal", category: "Labret", subcategory: "Topo decorativo",
    description: "Joia para aba nasal com rosca interna", material: "Titânio", quantity: 4,
    photo_url: "/uploads/gold.jpg", sku: "LAB-CRISTAL",
    variants: [
      { id: 321, sku: "LAB-CRISTAL-08", color: "Dourado", material: "Titânio", thickness: "1,2 mm", length: "8 mm", quantity: 3,
        sale_value: 82, variation_name: "Dourado curto", images: [{ image_url: "/uploads/variant-gold.jpg", fallback_image_url: "https://assets.example.test/variant-gold.jpg" }] },
      { id: 322, sku: "LAB-CRISTAL-10", color: "Prata", material: "Aço", thickness: "1,6 mm", length: "10 mm", quantity: 1,
        sale_value: 99, variation_name: "Prata longa", images: [] },
    ],
  };

  it("encontra pelo sinônimo e nome parcial e seleciona imagem, preço e SKU da variação", async () => {
    const selected = vi.fn();
    render(<SmartCombobox label="Joia" showVariants value="" options={[item]} onSelect={selected} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "ponto de luz dourada" } });
    const row = within(screen.getByRole("listbox")).getByRole("option");
    expect(row).toHaveTextContent("LAB-CRISTAL-08");
    expect(row).toHaveTextContent("R$ 82,00");
    const image = within(row).getByAltText("Labret titânio com cristal");
    expect(image.getAttribute("src")).toMatch(/variant-gold.jpg$/);
    expect(image).toHaveAttribute("loading", "lazy");
    fireEvent.error(image);
    expect(image).toHaveAttribute("src", "https://assets.example.test/variant-gold.jpg");
    await userEvent.click(image);
    expect(selected).toHaveBeenCalledWith(item, item.variants[0]);

    fireEvent.change(input, { target: { value: "rosca interna prata" } });
    const silver = within(screen.getByRole("listbox")).getByRole("option");
    expect(within(silver).getByRole("img")).toHaveAttribute("src",expect.stringMatching(/gold.jpg$/));
    expect(silver).toHaveTextContent("R$ 99,00");
  });

  it("filtros respeitam a mesma variação, refletem o primeiro clique e limpam juntos", async () => {
    const user = userEvent.setup();
    render(<Modal open title="Venda" onClose={() => {}}><SmartCombobox label="Joia" showVariants options={[item]} /></Modal>);
    fireEvent.focus(screen.getByRole("combobox", { name: "Joia" }));
    await user.click(screen.getByLabelText("Material"));
    await user.click(await screen.findByRole("option", { name: "Titânio", exact: true }));
    expect(within(screen.getByRole("listbox")).getByRole("option")).toHaveTextContent("LAB-CRISTAL-08");
    await user.click(screen.getByRole("button", { name: "Mais filtros" }));
    await user.click(screen.getByLabelText("Espessura"));
    await user.click(await screen.findByRole("option", { name: "1,6 mm", exact: true }));
    expect(screen.getByText("Nenhuma joia encontrada")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(2);
  });
});

it("mantém uma linha por SKU legítimo mesmo com produto repetido e IDs em formatos distintos",()=>{
  const item={id:1,name:"LABRET PONTO DE LUZ",quantity:4,variants:[{id:21,sku:"ARG-21",quantity:2},{id:22,sku:"ARG-22",quantity:2}]};
  render(<SmartCombobox label="Joia" showVariants options={[item,{...item,id:"1"}]} />);
  const input=screen.getByRole("combobox");
  fireEvent.focus(input);
  expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(2);
  fireEvent.change(input,{target:{value:"ARG-22"}});
  expect(within(screen.getByRole("listbox")).getByRole("option")).toHaveTextContent("Labret ponto de luz");
});
